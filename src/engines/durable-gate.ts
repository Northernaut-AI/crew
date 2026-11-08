/**
 * The northernaut-pi permission gate (extensions/permission-gate.ts) as a pure decision, for DurableEngine's `beforeTool` hook.
 * Same order and the same rules as the gate for a crew role (northernaut-pi ab2a368, #22), minus Jev: anything the gate would
 * ask Jev about is refused as "Unchecked command" (`needsJev`), and the engine asks Jev after it (`jevDecision`, #205), since a
 * crew step has no UI to confirm. Every reason matches crew's GATE_BLOCK (src/engine.ts).
 * First, for every tool, crew's own state by resolved path (the panel token, settings, job files, where a one-time grant
 * lives, ADR 0014); then, for a shell command, outbound, dangerous, read-only, Tier 2 and outside paths, the exact grants and
 * the allowed list; for a file change, Tier 2. Crew's Tier 2 globs (the job's risk map and the settings, #159) are added to the gate's list, as CREW_TIER2_GLOBS,
 * and the settings' excludes (#143) leave built-in entries out, as CREW_TIER2_EXCLUDE, when the rules take them (`takesTier2Exclude`).
 */

import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { CommandAsk, NotGrantable } from "../types.ts";

/** Crew's changes to the gate's Tier 2 list (northernaut-pi `Tier2Extra`, ADR 0004): a plain list adds globs; `{ add, exclude }` also leaves built-in entries out. */
export type Tier2Extra = string[] | { add: string[]; exclude: string[] };

/** The parts of northernaut-pi `extensions/lib/gate-rules.ts` the gate uses. DurableEngine refuses to start a step with rules that lack one. */
export interface GateRules {
	isOutbound(command: string): boolean;
	isDangerous(command: string): boolean;
	isReadOnly(command: string): boolean;
	isAllowedCommand(command: string, allowed: string[]): boolean;
	parseAllowedCommands(raw: string | undefined): string[];
	/** The rules below are northernaut-pi ab2a368 (#22) and later. `fsr`: one RealPaths per tool call, as the gate makes it. */
	tier2PathsInCommand(cwd: string, command: string, extraGlobs: Tier2Extra, crew: boolean, fsr: unknown): string[];
	isTier2Path(cwd: string, raw: string, extraGlobs: Tier2Extra, fsr: unknown): string | undefined;
	outsidePathsInCommand(cwd: string, command: string, fsr: unknown): string[];
	crewStateHit(cwd: string, tool: string, input: unknown, crewHome: string | undefined, fsr: unknown): string | undefined;
	parseTier2Globs(raw: string | undefined): string[];
	/** A command's words as the shell reads them, quotes honoured (the Claude Code gate's nested-agent check, #172). */
	shellWords(command: string): string[];
	RealPaths: new (budget: number) => unknown;
	FS_BUDGET: number;
	/** The gate's list for `cwd`; only `takesTier2Exclude` calls it. */
	tier2Globs?(cwd: string, extra: Tier2Extra): string[];
}

/** A folder with no risk-map.yml in it, so `tier2Globs` gives the built-in list. */
const NO_MAP = join(tmpdir(), "crew-no-such-folder", String(process.pid));

/**
 * Do these rules take `{ add, exclude }` (northernaut-pi ADR 0004)? Rules from before read the object as no added globs at all, which
 * would drop crew's globs, so with them crew passes the plain list and no excludes: the excludes do nothing, which fails safe.
 */
export function takesTier2Exclude(rules: GateRules): boolean {
	try {
		return typeof rules.tier2Globs === "function" && !rules.tier2Globs(NO_MAP, { add: [], exclude: ["package.json"] }).includes("package.json");
	} catch {
		return false;
	}
}

/** The functions and the class DurableEngine checks for before it trusts a gate-rules file (and FS_BUDGET, a number). */
export const GATE_RULE_NAMES = ["isOutbound", "isDangerous", "isReadOnly", "isAllowedCommand", "parseAllowedCommands", "tier2PathsInCommand", "isTier2Path", "outsidePathsInCommand", "crewStateHit", "parseTier2Globs", "shellWords", "RealPaths"] as const;

/** What a loaded gate-rules module lacks of the ab2a368 contract (#22), by name; empty when it has all. DurableEngine and the panel's health check use it. */
export const missingGateRules = (rules: Record<string, unknown>): string[] => [...GATE_RULE_NAMES.filter((n) => typeof rules[n] !== "function"), ...(typeof rules.FS_BUDGET === "number" ? [] : ["FS_BUDGET"])];

/**
 * The gate's rules from a northernaut-pi `extensions/lib/gate-rules.ts`, for DurableEngine and for judging a repo's scripts (#176).
 * Throws when the file is missing or lacks the ab2a368 contract (fails closed: without the crew-state rule by resolved path, the exact
 * grants and the added Tier 2 globs, a step could read the panel token through `../..`, run a granted command with more words, or change
 * a file a settings glob protects, #145).
 */
export async function loadGateRules(file: string): Promise<GateRules> {
	if (!existsSync(file)) throw new Error(`gate rules ${file} not found (set CREW_PI_REPO to your northernaut-pi checkout)`);
	const rules = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
	const missing = missingGateRules(rules);
	if (missing.length) throw new Error(`gate rules ${file} have no ${missing.join(", ")}: update your northernaut-pi checkout (ab2a368 or later)`);
	return rules as unknown as GateRules;
}

export interface GateInput {
	tool: string;
	command?: string;
	path?: string;
	cwd: string;
	role: string;
	allowedCommands?: string[];
	/** A person's one-time grants (ADR 0014), as CREW_GRANTED_COMMANDS: only the exact command, trimmed. */
	grantedCommands?: string[];
	/** Crew's Tier 2 globs (the job's risk map and the settings, #159), as CREW_TIER2_GLOBS: added to the gate's list. */
	tier2Globs?: string[];
	/** Built-in entries the settings leave out (#143), as CREW_TIER2_EXCLUDE: only with no risk-map.yml, never the gate's own. */
	tier2Exclude?: string[];
	/** The tool call's whole input, checked for crew's state, and `<CREW_HOME>`. */
	input?: unknown;
	crewHome?: string;
}

const ask = (title: string, detail: string) => ({ block: true as const, reason: `${title} (blocked: no UI to confirm): ${detail}` });
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The gate's decision on one tool call. Fails closed: an error in the rules blocks the call, never allows it. */
export function gateDecision(input: GateInput, rules: GateRules): { block: true; reason: string } | undefined {
	try {
		return decide(input, rules);
	} catch (e) {
		return ask(`Tool call could not be checked (${message(e)})`, input.tool);
	}
}

function decide(input: GateInput, rules: GateRules): { block: true; reason: string } | undefined {
	const { tool, cwd, role } = input;
	// One resolver per tool call, with the gate's file-system budget: each folder is read once for all checks.
	const fsr = new rules.RealPaths(rules.FS_BUDGET);
	// Any tool, not only bash: a read of the panel token is enough to approve or merge through the panel.
	const state = rules.crewStateHit(cwd, tool, input.input ?? {}, input.crewHome, fsr);
	if (state) return { block: true, reason: `crew ${role} may not read or change crew's own state (the panel token, settings, job and run files): ${tool}: ${state}` };
	// The gate parses CREW_TIER2_GLOBS, CREW_TIER2_EXCLUDE and CREW_GRANTED_COMMANDS; the same parse here keeps its rules (trimmed; globs: at most 100, each at most 200 characters).
	const add = rules.parseTier2Globs(JSON.stringify(input.tier2Globs ?? []));
	const exclude = rules.parseTier2Globs(JSON.stringify(input.tier2Exclude ?? []));
	const extraTier2: Tier2Extra = exclude.length && takesTier2Exclude(rules) ? { add, exclude } : add;
	if (tool === "bash" || tool === "powershell") {
		const command = input.command ?? "";
		if (rules.isOutbound(command)) return { block: true, reason: `crew ${role} may not send work outside (the crew pushes after a human approves): ${command}` };
		if (rules.isDangerous(command)) return ask("Dangerous command", command);
		let outside: string[];
		let tier2: string[];
		try {
			outside = rules.outsidePathsInCommand(cwd, command, fsr);
			tier2 = rules.isReadOnly(command) && !outside.length ? [] : [...new Set([...outside, ...rules.tier2PathsInCommand(cwd, command, extraTier2, true, fsr)])];
		} catch (e) {
			return ask(`Command could not be checked (${message(e)})`, command);
		}
		if (rules.isReadOnly(command) && !outside.length) return undefined;
		if (tier2.length) return ask(`Command touches Tier 2 or unchecked path(s): ${tier2.join(", ")}`, command);
		if (rules.parseAllowedCommands(JSON.stringify(input.grantedCommands ?? [])).includes(command.trim())) return undefined;
		if (rules.isAllowedCommand(command, input.allowedCommands ?? [])) return undefined;
		return ask("Unchecked command", command);
	}
	if (tool === "edit" || tool === "write") {
		if (!input.path) return ask("File change with no path", tool);
		let hit: string | undefined;
		try {
			hit = rules.isTier2Path(cwd, input.path, extraTier2, fsr);
		} catch (e) {
			return ask(`File change could not be checked (${message(e)})`, input.path);
		}
		if (hit) return ask("Tier 2 file", hit);
	}
	return undefined;
}

/** northernaut-pi permission-gate.ts: Jev's rating at or above which a command is refused, and how much of a command Jev gets (#205). */
export const JEV_THRESHOLD = 0.3;
export const JEV_MAX_CHARS = 4000;

/** Shells, and interpreters that run a here-string or here-document (`tclsh <<< ...`, `python3 <<EOF`). */
const SHELLS = /^(sh|bash|zsh|dash|ksh|fish|pwsh|powershell|cmd)(\.exe)?$/;
const INTERPRETERS = /^(tclsh|wish|python\d*(\.\d+)?|node|perl|ruby|php|lua|rscript|deno|bun|awk|gawk)(\.exe)?$/;

/**
 * Whether a command reads the process environment (#205): Jev's question is about damage only, so it rates printing a secret as safe.
 * A second net: since #205 a step's environment holds no secret (`withoutSecrets`), and a built name (`'e'+'nv'`) passes this check
 * (ADR 0022 says why only a sandbox closes that). Words are read with quotes and backslashes dropped (`e'nv'`), per shell segment:
 * - `env`, `printenv` and `compgen` as a word anywhere (`bash -c env`, `/usr/bin/env`, `env.exe`);
 * - `set` not followed by an option (`set > f`, `{ set; }`, `bash -c set`; `set -e` is fine), `export`, `declare` and `typeset` not
 *   followed by a name (`export -p`, bare `declare`, `bash -lc 'declare -px'`; `export FOO=1` is fine);
 * - `ps` with any word after it that has an `e` or `E` (BSD `axe`, `eww`, `-E`; when in doubt it refuses);
 * - a shell fed on stdin (`| sh`, `sh -s`, `<<<` or `<<` into a shell or an interpreter), and `cmake -E environment`;
 * - `jq` with `env` or `$ENV`; PowerShell's `env:`; a `/proc/` path naming `env` or a glob (`/proc/self/environ`, `/proc/1/env*`);
 * - an interpreter's own: `process.env` (also `process["env"]`, `require("process").env`, `{ env } = process`), `environ` as a word
 *   (`os.environ`, awk's `ENVIRON`), `getenv`, `ENV` (Perl, Ruby, jq), `$_ENV`, `$_SERVER`, `Deno.env`.
 * Wider than needed on purpose: such a command is refused, and a person may grant it.
 */
export function readsEnv(command: string): boolean {
	const segments = command.replace(/['"]/g, "").split(/\n|;|&&?|\|\|?|\(|\)|\{|\}/);
	const named = (w: string | undefined) => w !== undefined && /^[A-Za-z_]\w*(=|$)/.test(w);
	const bySegment = segments.some((seg) => {
		// Backslashes as the shell drops them (`pr\intenv`), and as path separators (`C:\bin\env.exe`).
		const words = seg.trim().split(/[\s<>`]+/).filter(Boolean);
		const names = words.map((w) => w.replace(/\\/g, "").toLowerCase()).concat(words.map((w) => w.replace(/^.*[\\/]/, "").toLowerCase()));
		if (names.some((w) => /^(env|printenv|compgen)(\.exe)?$/.test(w))) return true;
		return words.some((raw, i) => {
			const w = raw.replace(/\\/g, "").toLowerCase();
			const next = words[i + 1]?.replace(/\\/g, "");
			if (w === "set") return !next || !/^[-+]/.test(next);
			if (w === "export" || w === "declare" || w === "typeset") return !named(next);
			if (w.replace(/^.*\//, "") === "ps") return words.slice(i + 1).some((a) => /e/i.test(a));
			const program = w.replace(/^.*[\\/]/, "");
			if (SHELLS.test(program)) return words.slice(i + 1).some((a) => a === "-s") || /<</.test(seg);
			if (INTERPRETERS.test(program)) return /<</.test(seg);
			if (program === "cmake") return words.slice(i + 1).some((a) => a.toLowerCase() === "environment");
			if (w === "jq") return /\benv\b|\$ENV\b/.test(seg);
			return false;
		});
	});
	const pipedShell = command.replace(/['"]/g, "").split(/\|(?!\|)/).slice(1).some((seg) => SHELLS.test((seg.trim().split(/\s+/)[0] ?? "").replace(/^.*[\\/]/, "").toLowerCase()));
	return bySegment || pipedShell
		|| /\benv:/i.test(command)
		|| /\/proc\/\S*(env|[*?[])/i.test(command)
		|| /process\s*(\.\s*env\b|\[\s*["'`]?env)|\)\s*\.\s*env\b|\{\s*env\s*[:},]|\benvironb?\b|getenv|\$_(ENV|SERVER)\b|Deno\s*\.\s*env/i.test(command)
		|| /\bENV\b/.test(command);
}

/**
 * The gate's refusal of a command its rules leave unchecked: the one command the Pi gate asks Jev about, after every other rule (#205).
 * A command that reads the environment (`readsEnv`) stays refused: Jev would rate it safe.
 */
export const needsJev = (reason: string | undefined, command: string): boolean => reason === ask("Unchecked command", command).reason && !readsEnv(command);

/** Jev's answer as a probability: a number from 0 to 1. Anything else (NaN too) is no answer, which refuses: fail closed. */
export const jevProbability = (v: unknown): number | undefined => (typeof v === "number" && v >= 0 && v <= 1 ? v : undefined);

/** The Pi gate's decision from Jev's rating (#205): below the threshold it runs; at or above, or with no answer, the gate's refusal. */
export function jevDecision(probability: number | undefined, command: string): string | undefined {
	if (probability === undefined) return ask("Unchecked command (Jev unavailable)", command).reason;
	return probability >= JEV_THRESHOLD ? ask(`Jev: possibly destructive (${Math.round(probability * 100)}%)`, command).reason : undefined;
}

/**
 * The Tier 2 paths in the gate's refusal (#99): the path of a refused file change, or the plain paths a refused command
 * names. A path outside the project or built from a variable is refused too, but it is no Tier 2 file, so it is left out.
 */
export function tier2Refused(reason: string): string[] {
	const file = /^Tier 2 file \(blocked: no UI to confirm\): ([^\n]+)/.exec(reason);
	if (file) return [file[1].trim().slice(0, 120)];
	const command = /^Command touches Tier 2 or unchecked path\(s\): (.*?) \(blocked: no UI to confirm\): /.exec(reason);
	return command ? command[1].split(/, (?![^(]*\))/).filter((p) => p && !/\((outside the project|built from a variable[^)]*)\)$/.test(p)).map((p) => p.slice(0, 120)) : [];
}

/** A command the gate refused only because no one could check it (#101): no Jev answer, or Jev rated it possibly destructive. */
const GRANTABLE = /^(Unchecked command(?: \(Jev unavailable\))?|Jev: possibly destructive \(\d+%\)) \(blocked: no UI to confirm\): /;
export const MAX_ASKS = 10;
export const MAX_ASK_CHARS = 2000;

/** A character a person cannot see on screen: every control but newline, tab and carriage return, format characters (bidi, zero width), line and paragraph separators, and any space but a plain one. */
const HIDDEN = /[^\P{Cc}\n\t\r]|[\p{Cf}\p{Zl}\p{Zp}]|[^\P{Zs} ]/u;


/**
 * The refusal as a Jev ask (#101, ADR 0014), or undefined when the gate refused it for another reason. Only the gate's Jev asks
 * count: an allowed command unlocks nothing else (outbound, crew state, dangerous and Tier 2 come first in the gate). The command
 * is kept as the gate compares it (trimmed only), so a multi-line command matches its grant. `why` says it cannot be granted:
 * - "too long": over MAX_ASK_CHARS (`tooLong`: the caller measured the trimmed command before it kept a part); a cut command is not
 *   what the step ran, so only the cut is kept, to show;
 * - "hidden character": one the person cannot see (HIDDEN).
 * One word alone (`make`) and a command that ends with an option (`npm test --ci`) are grantable since #158: grants match exactly
 * (CREW_GRANTED_COMMANDS, northernaut-pi ab2a368), so no plain words can follow them.
 */
export function jevAsk(command: string, reason: string, tooLong = false): CommandAsk | undefined {
	const title = GRANTABLE.exec(reason)?.[1];
	const raw = command.trim();
	if (!title || !raw) return undefined;
	const why: NotGrantable | undefined = tooLong || raw.length > MAX_ASK_CHARS ? "too long" : HIDDEN.test(raw) ? "hidden character" : undefined;
	return why ? { command: raw.slice(0, MAX_ASK_CHARS), reason: title, why } : { command: raw, reason: title };
}

/** A refused command a person may grant once, or undefined. */
export function grantableAsk(command: string, reason: string, tooLong = false): { command: string; reason: string } | undefined {
	const ask = jevAsk(command, reason, tooLong);
	return ask && !ask.why ? ask : undefined;
}

/**
 * A command as a person reads it, every character on screen: a backslash as `\\`, newline, tab and carriage return as `\n`, `\t`
 * and `\r`, and anything else outside printable ASCII as `\u{hex}` (a combining mark, an invisible letter such as U+3164, any letter
 * of another script). So `echo a` + newline + `node x.js` and `echo 'a\nnode x.js'` look different.
 */
export const shownCommand = (command: string): string =>
	[...command].map((c) => (c === "\\" ? "\\\\" : c === "\n" ? "\\n" : c === "\t" ? "\\t" : c === "\r" ? "\\r" : c >= " " && c <= "~" ? c : `\\u{${c.codePointAt(0)!.toString(16)}}`)).join("");

const MAX_BLOCKED = 20;
const CREW_STATE = /^crew \S+ may not read or change crew's own state/;
const oneLine = (command: string) => command.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 120);

/**
 * What the gate refused in one step, for both engines: the shell commands (one line, 120 chars), the Tier 2 paths (#99), the Jev
 * asks a person may grant and the ones they cannot (#101), and what touched crew's own state (a command, else the tool's name).
 */
export class Refusals {
	private blocked = new Set<string>();
	private tier2 = new Set<string>();
	private asks = new Map<string, CommandAsk>();
	private ungrantable = new Map<string, CommandAsk>();
	private crewState = new Set<string>();

	/** One refused tool call. `command`: a shell command, trimmed and cut to at most MAX_ASK_CHARS + 1; `tooLong`: measured before the cut. */
	add(tool: string, reason: string, command?: string, tooLong = false): void {
		for (const p of tier2Refused(reason)) if (this.tier2.size < MAX_BLOCKED) this.tier2.add(p);
		if (CREW_STATE.test(reason) && this.crewState.size < MAX_BLOCKED) this.crewState.add(command === undefined ? tool : oneLine(command));
		if (command === undefined) return;
		if (this.blocked.size < MAX_BLOCKED) this.blocked.add(oneLine(command));
		const ask = jevAsk(command, reason, tooLong);
		const into = ask?.why ? this.ungrantable : this.asks;
		if (ask && into.size < MAX_ASKS) into.set(ask.command, ask);
	}

	result(): { blocked: string[]; tier2Blocked?: string[]; asks?: CommandAsk[]; ungrantable?: CommandAsk[]; crewStateBlocked?: string[] } {
		const list = <T>(name: string, xs: Iterable<T>) => {
			const all = [...xs];
			return all.length ? { [name]: all } : {};
		};
		return { blocked: [...this.blocked], ...list("tier2Blocked", this.tier2), ...list("asks", this.asks.values()), ...list("ungrantable", this.ungrantable.values()), ...list("crewStateBlocked", this.crewState) };
	}
}
