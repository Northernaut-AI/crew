/**
 * The northernaut-pi permission gate (extensions/permission-gate.ts) as a pure decision, for DurableEngine's
 * `beforeTool` hook. Same order, minus Jev: anything the gate would ask Jev about is blocked, since a crew step
 * has no UI to confirm. Every reason matches crew's GATE_BLOCK (src/engine.ts). First, for every tool, crew's own state
 * (the panel token, settings, job files, where a one-time grant lives, ADR 0013), as permission-gate.ts does.
 */

import type { CommandAsk, NotGrantable } from "../types.ts";

/** The parts of northernaut-pi `extensions/lib/gate-rules.ts` the gate uses. */
export interface GateRules {
	isOutbound(command: string): boolean;
	isDangerous(command: string): boolean;
	isReadOnly(command: string): boolean;
	tier2PathsInCommand(cwd: string, command: string): string[];
	isTier2Path(cwd: string, raw: string): string | undefined;
	isAllowedCommand(command: string, allowed: string[]): boolean;
	/** northernaut-pi 37cf2a1 (#20) and later. DurableEngine refuses to start a step with rules that lack it. */
	touchesCrewState(text: string, crewHome?: string): boolean;
}

export interface GateInput {
	tool: string;
	command?: string;
	path?: string;
	cwd: string;
	role: string;
	allowedCommands?: string[];
	/** The tool call's whole input, checked for crew's state, and `<CREW_HOME>`. */
	input?: unknown;
	crewHome?: string;
}

const ask = (title: string, detail: string) => ({ block: true as const, reason: `${title} (blocked: no UI to confirm): ${detail}` });

export function gateDecision(input: GateInput, rules: GateRules): { block: true; reason: string } | undefined {
	const { tool, cwd, role } = input;
	// Any tool, not only bash: a read of the panel token is enough to approve or merge through the panel.
	if (rules.touchesCrewState(JSON.stringify(input.input ?? {}), input.crewHome)) return { block: true, reason: `crew ${role} may not read or change crew's own state (the panel token, settings, job files): ${tool}` };
	if (tool === "bash" || tool === "powershell") {
		const command = input.command ?? "";
		if (rules.isOutbound(command)) return { block: true, reason: `crew ${role} may not send work outside (the crew pushes after a human approves): ${command}` };
		if (rules.isDangerous(command)) return ask("Dangerous command", command);
		if (rules.isReadOnly(command)) return undefined;
		const tier2 = rules.tier2PathsInCommand(cwd, command);
		if (tier2.length) return ask(`Command touches Tier 2 or unchecked path(s): ${tier2.join(", ")}`, command);
		if (rules.isAllowedCommand(command, input.allowedCommands ?? [])) return undefined;
		return ask("Unchecked command", command);
	}
	if (tool === "edit" || tool === "write") {
		if (!input.path) return ask("File change with no path", tool);
		const hit = rules.isTier2Path(cwd, input.path);
		if (hit) return ask("Tier 2 file", hit);
	}
	return undefined;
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
 * The refusal as a Jev ask (#101, ADR 0013), or undefined when the gate refused it for another reason. Only the gate's Jev asks
 * count: an allowed command unlocks nothing else (outbound, crew state, dangerous and Tier 2 come first in the gate). The command
 * is kept as the gate compares it (trimmed only), so a multi-line command matches its grant. `why` says it cannot be granted:
 * - "too long": over MAX_ASK_CHARS (`tooLong`: the caller measured the trimmed command before it kept a part); a cut command is not
 *   what the step ran, so only the cut is kept, to show;
 * - "hidden character": one the person cannot see (HIDDEN);
 * - "one word", "ends with an option": the gate also allows the entry followed by plain words. After one word those are the whole
 *   argument list; after an option they are its value, which can be code (`python3 -c`, `node --eval`). Other grants still take
 *   plain words, which can also be what runs: a grant of `go run x.go` allows `go run x.go y.go`, one of `env CI=1 npm test`
 *   allows `env CI=1 npm test a`. The screens say so (GRANT_RISK).
 */
export function jevAsk(command: string, reason: string, tooLong = false): CommandAsk | undefined {
	const title = GRANTABLE.exec(reason)?.[1];
	const raw = command.trim();
	if (!title || !raw) return undefined;
	const words = raw.split(/\s+/);
	const why: NotGrantable | undefined = tooLong || raw.length > MAX_ASK_CHARS ? "too long" : HIDDEN.test(raw) ? "hidden character" : words.length < 2 ? "one word" : words.at(-1)!.startsWith("-") ? "ends with an option" : undefined;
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
