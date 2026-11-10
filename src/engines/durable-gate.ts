/**
 * The northernaut-pi permission gate (extensions/permission-gate.ts) as a pure decision, for DurableEngine's `beforeTool` hook.
 * Same order and the same rules as the gate for a crew role (northernaut-pi ab2a368, #22), minus Jev: anything the gate would
 * ask Jev about is refused as "Unchecked command" (`needsJev`), and the engine asks Jev after it (`jevDecision`, #205), since a
 * crew step has no UI to confirm. Every reason matches crew's GATE_BLOCK (src/engine.ts).
 * First, for every tool, crew's own state by resolved path (the panel token, settings, job files, where a one-time grant
 * lives, ADR 0014); then, for a shell command, outbound, dangerous, read-only, Tier 2 and outside paths, the exact grants and
 * the allowed list; for a file change, Tier 2. A read-only command may be compound, as for the Pi gate's bash tool, with rules that read it
 * with the gate's resolver for links to an environment file (`takesResolver`, northernaut-pi 3edf66f; older rules: no read-only shortcut). Crew's Tier 2 globs (the job's risk map and the settings, #159) are added to the gate's list, as CREW_TIER2_GLOBS,
 * and the settings' excludes (#143) leave built-in entries out, as CREW_TIER2_EXCLUDE, when the rules take them (`takesTier2Exclude`).
 */

import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { CommandAsk, NotGrantable } from "../types.ts";
import { readsEnv } from "./env-readers.ts";
import { checksCredentialLeaks, CREDENTIAL_RULE_NAMES, takesBash, takesCrew, takesResolver, takesTier2Exclude } from "./gate-probes.ts";

export { checksCredentialLeaks, takesBash, takesCrew, takesResolver, takesTier2Exclude };

/** Crew's changes to the gate's Tier 2 list (northernaut-pi `Tier2Extra`, ADR 0004): a plain list adds globs; `{ add, exclude }` also leaves built-in entries out. */
export type Tier2Extra = string[] | { add: string[]; exclude: string[] };

/** The parts of northernaut-pi `extensions/lib/gate-rules.ts` the gate uses. DurableEngine refuses to start a step with rules that lack one. */
export interface GateRules {
	isOutbound(command: string): boolean;
	isDangerous(command: string): boolean;
	/**
	 * `cwd` and `bash`: northernaut-pi bfd6f12 and later (ADR 0007). `platform` and `fsr`, the gate's resolver: 3edf66f and later (#43: a
	 * link to an environment file, a recursive read from `/` or `/proc`; `takesResolver`). `crew`: 6438b4f and later (#48: a recursive read
	 * that reaches a credential file in the project is not read-only; `takesCrew`). Older rules ignore the arguments.
	 */
	isReadOnly(command: string, cwd?: string, bash?: boolean, platform?: NodeJS.Platform, fsr?: unknown, crew?: boolean): boolean;
	isAllowedCommand(command: string, allowed: string[]): boolean;
	parseAllowedCommands(raw: string | undefined): string[];
	/**
	 * The rules below are northernaut-pi ab2a368 (#22) and later. `fsr`: one RealPaths per tool call, as the gate makes it. `bash`, of the
	 * path scanners: 59840fb and later (`takesBash`: for the bash tool, `2>/dev/null` and `>/dev/null` name no path); older rules ignore it.
	 */
	tier2PathsInCommand(cwd: string, command: string, extraGlobs: Tier2Extra, crew: boolean, fsr: unknown, bash?: boolean): string[];
	isTier2Path(cwd: string, raw: string, extraGlobs: Tier2Extra, fsr: unknown): string | undefined;
	outsidePathsInCommand(cwd: string, command: string, fsr: unknown, bash?: boolean): string[];
	crewStateHit(cwd: string, tool: string, input: unknown, crewHome: string | undefined, fsr: unknown): string | undefined;
	parseTier2Globs(raw: string | undefined): string[];
	/** A command's words as the shell reads them, quotes honoured (the Claude Code gate's nested-agent check, #172). */
	shellWords(command: string): string[];
	RealPaths: new (budget: number) => unknown;
	FS_BUDGET: number;
	/** Whether a command reads the process environment: northernaut-pi bfd6f12 and later (ADR 0007), crew's `readsEnv` ported. `needsJev` asks both. */
	readsEnvironment?(command: string): boolean;
	/**
	 * The gate's step 6 with the file system in view (northernaut-pi 3edf66f, #43): a command's simple commands, a word that leads to an
	 * environment file (through a link, a dangling link, a `..` after a link), and a recursive read from `/` or `/proc` or below.
	 */
	shellSegments?(command: string): string[][];
	environFileLink?(cwd: string, words: string[], fsr: unknown): string | undefined;
	recursiveEnvironReader?(cwd: string | undefined, words: string[], fsr: unknown): string | undefined;
	/**
	 * northernaut-pi 59840fb (crew#221): whether a simple command (its words, the command word first) reads the files it names; a reader's
	 * operands that are credential files or links out of the project or to Tier 2; and a command that only prints the environment.
	 */
	readsFileOperands?(words: string[], platform?: NodeJS.Platform): boolean;
	readerLinkHits?(cwd: string, words: string[], fsr: unknown): string[];
	printsEnvironment?(command: string): boolean;
	/**
	 * northernaut-pi 6438b4f (#48): the first credential file a recursive read (`grep -r`, `rg -uu`...) reaches below its starts, or `unchecked`.
	 * From 3d637f0 (#53) also a git diff/show/log that may print a tracked one; `moved`: a `cd` came before (`changesFolder`), so no pathspec counts.
	 */
	recursiveCredentialRead?(cwd: string, words: string[], fsr: unknown, budget?: { left: number }, moved?: boolean): string | undefined;
	/** northernaut-pi 3d637f0 (#53), in every session: a remote URL listing or a git config read whose URL holds a token; words naming a credential file in the home folder; Pi's read/grep/find/ls on one. */
	changesFolder?(words: string[]): boolean;
	printsRemoteUrl?(cwd: string, command: string): boolean;
	gitConfigReads?(cwd: string, words: string[], fsr: unknown): string | undefined;
	homeCredentialPaths?(command: string, cwd?: string): string[];
	toolReadsCredential?(cwd: string, tool: string, input: Record<string, unknown>, fsr: unknown, crew?: boolean): string | undefined;
	/** The gate's list for `cwd`; only `takesTier2Exclude` calls it. */
	tier2Globs?(cwd: string, extra: Tier2Extra): string[];
}

/**
 * `isReadOnly` as the Pi gate calls it for a crew role: with `cwd`, `bash` (true for the bash tool, false for PowerShell), the platform,
 * this call's resolver `fsr` and `crew`. Rules with no resolver check (`takesResolver`), no `crew` (`takesCrew`) or no #53 checks
 * (`checksCredentialLeaks`) give no read-only shortcut at all: they cannot see a link to an environment file, a recursive read of a `.env`,
 * a home credential file or a token in a remote URL, so the command goes on (fails closed).
 */
export const readOnlyCommand = (rules: Pick<GateRules, "isReadOnly" | "RealPaths" | "FS_BUDGET">, command: string, cwd: string, bash: boolean, fsr: unknown = new rules.RealPaths(rules.FS_BUDGET)): boolean =>
	takesResolver(rules) && takesCrew(rules) && checksCredentialLeaks(rules) && rules.isReadOnly(command, cwd, bash, process.platform, fsr, true);

/** A reader's operands that the gate's step 4 refuses (northernaut-pi 59840fb, `readerLinkHits`): none with older rules, which have no such check. */
function readerLinks(rules: GateRules, command: string, cwd: string, fsr: unknown): string[] {
	const { shellSegments, readsFileOperands, readerLinkHits } = rules;
	if (typeof shellSegments !== "function" || typeof readsFileOperands !== "function" || typeof readerLinkHits !== "function") return [];
	return shellSegments(command).flatMap((w) => (readsFileOperands(w, process.platform) ? readerLinkHits(cwd, w, fsr) : []));
}

/**
 * The gate's step 5 (northernaut-pi 59840fb): refused before any grant, so no person's grant lets it through. A word that leads to an
 * environment file through a link, a reader's file operand that is any link the resolver cannot clear, a recursive read from `/` or
 * `/proc`, or a command that only prints the environment (`printsEnvironment`); from 6438b4f a recursive read that reaches a credential
 * file in the project (`recursiveCredentialRead`, crew roles only); from 3d637f0 (#53) also a git diff/show/log that may print a tracked
 * one, and a remote URL listing or git config read whose URL holds a token (`credentialLeak`). False with rules that have no step 5: their order stays.
 */
export function refusedBeforeGrants(rules: JevRules & Pick<GateRules, "readsFileOperands" | "printsEnvironment">, command: string, cwd: string, fsr: unknown): boolean {
	const { shellSegments, environFileLink, recursiveEnvironReader, readsFileOperands, printsEnvironment } = rules;
	if (typeof shellSegments !== "function" || typeof environFileLink !== "function" || typeof recursiveEnvironReader !== "function" || typeof readsFileOperands !== "function" || typeof printsEnvironment !== "function") return false;
	const segments = shellSegments(command);
	if (environFileLink(cwd, segments.flatMap((w) => w.slice(1)), fsr) === "environ") return true;
	if (environFileLink(cwd, segments.filter((w) => readsFileOperands(w, process.platform)).flatMap((w) => w.slice(1)), fsr) !== undefined) return true;
	if (credentialLeak(rules, command, cwd, fsr, segments)) return true;
	return segments.some((w) => ![undefined, "follows"].includes(recursiveEnvironReader(cwd, w, fsr))) || printsEnvironment(command);
}

/**
 * The Pi gate's step 5 credential checks, those the rules have: a recursive read or git output that reaches a credential file in the project
 * (`recursiveCredentialRead`, after a `cd` with no pathspec, `changesFolder`), and a remote URL listing or git config read whose URL holds a
 * token (`printsRemoteUrl`, `gitConfigReads`, 3d637f0).
 */
function credentialLeak(rules: JevRules, command: string, cwd: string, fsr: unknown, segments: string[][]): boolean {
	const { recursiveCredentialRead, changesFolder, printsRemoteUrl, gitConfigReads } = rules;
	const moved = (n: number) => typeof changesFolder === "function" && segments.slice(0, n).some(changesFolder);
	if (typeof recursiveCredentialRead === "function" && segments.some((w, n) => recursiveCredentialRead(cwd, w, fsr, undefined, moved(n)) !== undefined)) return true;
	return typeof printsRemoteUrl === "function" && typeof gitConfigReads === "function" && (printsRemoteUrl(cwd, command) || segments.some((w) => gitConfigReads(cwd, w, fsr) !== undefined));
}

/** The functions and the class DurableEngine checks for before it trusts a gate-rules file (and FS_BUDGET, a number). */
export const GATE_RULE_NAMES = ["isOutbound", "isDangerous", "isReadOnly", "isAllowedCommand", "parseAllowedCommands", "tier2PathsInCommand", "isTier2Path", "outsidePathsInCommand", "crewStateHit", "parseTier2Globs", "shellWords", "RealPaths"] as const;

/** What crew's layers and Jev need of the rules beyond `GATE_RULE_NAMES` (northernaut-pi 3d637f0): without one, they allow nothing (fail closed). */
export const LAYER_RULE_NAMES = ["readsEnvironment", "shellSegments", "environFileLink", "recursiveEnvironReader", "readsFileOperands", "readerLinkHits", "printsEnvironment", "recursiveCredentialRead", ...CREDENTIAL_RULE_NAMES] as const;
export const missingLayerRules = (rules: Record<string, unknown>): string[] => LAYER_RULE_NAMES.filter((n) => typeof rules[n] !== "function");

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

/**
 * The gate's decision on one tool call. Fails closed: an error in the rules blocks the call, never allows it. `fsr`: the tool call's
 * resolver, when the caller checks more of the same call with it (Claude Code's Grep glob walk).
 */
export function gateDecision(input: GateInput, rules: GateRules, fsr?: unknown): { block: true; reason: string } | undefined {
	try {
		// One resolver per tool call, with the gate's file-system budget: each folder is read once for all checks.
		return decide(input, rules, fsr ?? new rules.RealPaths(rules.FS_BUDGET));
	} catch (e) {
		return ask(`Tool call could not be checked (${message(e)})`, input.tool);
	}
}

function decide(input: GateInput, rules: GateRules, fsr: unknown): { block: true; reason: string } | undefined {
	const { tool, cwd, role } = input;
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
		let readOnly: boolean;
		let tier2: string[];
		let beforeGrants: boolean;
		try {
			const bash = tool === "bash" && takesBash(rules); // false for PowerShell, and for rules that cannot take it (fails closed)
			outside = rules.outsidePathsInCommand(cwd, command, fsr, bash);
			readOnly = !outside.length && readOnlyCommand(rules, command, cwd, tool === "bash", fsr);
			// A credential file in the home folder (`~/.git-credentials`) is the gate's step 4 too (3d637f0, #53).
			const home = readOnly || typeof rules.homeCredentialPaths !== "function" ? [] : rules.homeCredentialPaths(command, cwd);
			tier2 = readOnly ? [] : [...new Set([...outside, ...rules.tier2PathsInCommand(cwd, command, extraTier2, true, fsr, bash), ...readerLinks(rules, command, cwd, fsr), ...home])];
			beforeGrants = !readOnly && !tier2.length && refusedBeforeGrants(rules, command, cwd, fsr);
		} catch (e) {
			return ask(`Command could not be checked (${message(e)})`, command);
		}
		if (readOnly) return undefined;
		if (tier2.length) return ask(`Command touches Tier 2 or unchecked path(s): ${tier2.join(", ")}`, command);
		if (beforeGrants) return ask("Unchecked command", command); // northernaut-pi 59840fb's step 5: no grant lets an environment reader through
		if (rules.parseAllowedCommands(JSON.stringify(input.grantedCommands ?? [])).includes(command.trim())) return undefined;
		if (rules.isAllowedCommand(command, input.allowedCommands ?? [])) return undefined;
		return ask("Unchecked command", command);
	}
	// Pi's read, grep, find and ls (and Claude Code's Read, Grep, Glob): a home credential file, a git config file with a token URL, a grep
	// that reaches a credential file in the project (3d637f0, #53). Rules with no such check refuse these tools (fails closed).
	if (["read", "grep", "find", "ls"].includes(tool)) {
		if (typeof rules.toolReadsCredential !== "function") return ask("Gate rules too old for read tools", `${tool}: update northernaut-pi to 3d637f0 or later`);
		let hit: string | undefined;
		try {
			hit = rules.toolReadsCredential(cwd, tool, input.input && typeof input.input === "object" ? (input.input as Record<string, unknown>) : {}, fsr, true);
		} catch (e) {
			return ask(`Path could not be checked (${message(e)})`, tool);
		}
		if (hit) return ask("Credential file", hit);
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

/** The rules `needsJev` reads: the environment readers, and the gate's step 6 with the file system in view. */
export type JevRules = Partial<Pick<GateRules, "readsEnvironment" | "shellSegments" | "environFileLink" | "recursiveEnvironReader" | "RealPaths" | "FS_BUDGET" | "readsFileOperands" | "readerLinkHits" | "printsEnvironment" | "recursiveCredentialRead" | (typeof CREDENTIAL_RULE_NAMES)[number]>>; // each one checked before use

/**
 * The gate's refusal of a command its rules leave unchecked: the one command the Pi gate asks Jev about, after every other rule (#205).
 * A command that reads the environment stays refused: Jev would rate it safe. Crew's `readsEnv`, the gate's `readsEnvironment`
 * (northernaut-pi bfd6f12), and the gate's step 6 in the step's folder `cwd` (`readsEnvironFiles`, 3edf66f) all decide, so a reader any
 * one knows never reaches Jev. Rules without step 6, or a check that cannot run, never reach Jev either (fails closed).
 */
export function needsJev(reason: string | undefined, command: string, rules: JevRules | undefined, cwd: string): boolean {
	if (reason !== ask("Unchecked command", command).reason) return false;
	try {
		return !readsEnv(command) && !(typeof rules?.readsEnvironment === "function" && rules.readsEnvironment(command)) && !readsEnvironFiles(rules, command, cwd);
	} catch {
		return false; // a command crew cannot read is no command for Jev: it stays refused
	}
}

/**
 * The Pi gate's step 6 with the file system in view (northernaut-pi 3edf66f, permission-gate.ts): a word that leads to an environment file
 * through a link (also a dangling one, or a `..` after one, `environFileLink`), or a recursive read from `/`, `/proc` or below
 * (`recursiveEnvironReader`; one that only follows links goes to Jev, as there); from northernaut-pi 59840fb also a command that only prints
 * the environment (`printsEnvironment`) and a reader's operand that is a credential file or a link out of the project or to Tier 2
 * (`readerLinkHits`); from 6438b4f a recursive read that reaches a credential file in the project (`recursiveCredentialRead`); from 3d637f0
 * (#53) git output that may print a tracked one, a remote URL or git config with a token, and a home credential file (`homeCredentialPaths`).
 * With one resolver for the call. Rules without these functions: true, so the command is refused before Jev, and the
 * judge and the precedents allow nothing (fails closed).
 */
export function readsEnvironFiles(rules: JevRules | undefined, command: string, cwd: string): boolean {
	const { shellSegments, environFileLink, recursiveEnvironReader, readsFileOperands, readerLinkHits, printsEnvironment, recursiveCredentialRead, homeCredentialPaths } = rules ?? {};
	if (!rules || typeof shellSegments !== "function" || typeof environFileLink !== "function" || typeof recursiveEnvironReader !== "function" || typeof rules.RealPaths !== "function" || typeof rules.FS_BUDGET !== "number") return true;
	if (typeof readsFileOperands !== "function" || typeof readerLinkHits !== "function" || typeof printsEnvironment !== "function" || typeof recursiveCredentialRead !== "function" || !checksCredentialLeaks(rules)) return true;
	const fsr = new rules.RealPaths(rules.FS_BUDGET);
	const segments = shellSegments(command);
	if (printsEnvironment(command) || homeCredentialPaths!(command, cwd).length > 0 || credentialLeak(rules, command, cwd, fsr, segments)) return true;
	if (segments.some((w) => readsFileOperands(w, process.platform) && readerLinkHits(cwd, w, fsr).length > 0)) return true;
	return environFileLink(cwd, segments.flatMap((w) => w.slice(1)), fsr) !== undefined || segments.some((w) => ![undefined, "follows"].includes(recursiveEnvironReader(cwd, w, fsr)));
}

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
export function jevAsk(command: string, reason: string, tooLong = false, rating?: number | "unavailable"): CommandAsk | undefined {
	const title = GRANTABLE.exec(reason)?.[1];
	const raw = command.trim();
	if (!title || !raw) return undefined;
	const why: NotGrantable | undefined = tooLong || raw.length > MAX_ASK_CHARS ? "too long" : HIDDEN.test(raw) ? "hidden character" : undefined;
	// Jev's rating (#208's judge): the gate log's, else the refusal's rounded percent, else "unavailable" by its text; none for "Unchecked command".
	const pct = /\((\d+)%\)$/.exec(title)?.[1];
	const jev = rating ?? (pct !== undefined ? Number(pct) / 100 : title.endsWith("(Jev unavailable)") ? "unavailable" : undefined);
	const ask: CommandAsk = why ? { command: raw.slice(0, MAX_ASK_CHARS), reason: title, why } : { command: raw, reason: title };
	return jev === undefined ? ask : { ...ask, jev };
}

/** A refused command a person may grant once, or undefined. */
export function grantableAsk(command: string, reason: string, tooLong = false): { command: string; reason: string } | undefined {
	const ask = jevAsk(command, reason, tooLong);
	return ask && !ask.why ? { command: ask.command, reason: ask.reason } : undefined;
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
const blockedLine = (command: string) => command.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 120);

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
	/** Refusals that are no whole ask in `asks` (#221): another reason, no command, an ungrantable ask, or one past MAX_ASKS. */
	private others = 0;

	/** One refused tool call. `command`: a shell command, trimmed and cut to at most MAX_ASK_CHARS + 1; `tooLong`: measured before the cut; `jev`: the gate log's rating. */
	add(tool: string, reason: string, command?: string, tooLong = false, jev?: number | "unavailable"): void {
		for (const p of tier2Refused(reason)) if (this.tier2.size < MAX_BLOCKED) this.tier2.add(p);
		if (CREW_STATE.test(reason) && this.crewState.size < MAX_BLOCKED) this.crewState.add(command === undefined ? tool : blockedLine(command));
		if (command === undefined) {
			this.others++;
			return;
		}
		if (this.blocked.size < MAX_BLOCKED) this.blocked.add(blockedLine(command));
		const ask = jevAsk(command, reason, tooLong, jev);
		const into = ask?.why ? this.ungrantable : this.asks;
		if (ask && (into.has(ask.command) || into.size < MAX_ASKS)) into.set(ask.command, ask);
		if (!ask || ask.why || into.get(ask.command) !== ask) this.others++;
	}

	result(): { blocked: string[]; tier2Blocked?: string[]; asks?: CommandAsk[]; ungrantable?: CommandAsk[]; crewStateBlocked?: string[]; otherRefusals?: number } {
		const list = <T>(name: string, xs: Iterable<T>) => {
			const all = [...xs];
			return all.length ? { [name]: all } : {};
		};
		return { blocked: [...this.blocked], ...list("tier2Blocked", this.tier2), ...list("asks", this.asks.values()), ...list("ungrantable", this.ungrantable.values()), ...list("crewStateBlocked", this.crewState), ...(this.others ? { otherRefusals: this.others } : {}) };
	}
}
