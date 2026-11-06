/**
 * The northernaut-pi permission gate (extensions/permission-gate.ts) as a pure decision, for DurableEngine's
 * `beforeTool` hook. Same order, minus Jev: anything the gate would ask Jev about is blocked, since a crew step
 * has no UI to confirm. Every reason matches crew's GATE_BLOCK (src/engine.ts). First, for every tool, crew's own state
 * (the panel token, settings, job files, where a one-time grant lives, ADR 0013), as permission-gate.ts does.
 */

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

/** A character a person cannot see on screen: every control but newline and tab, format characters (bidi, zero width), line and paragraph separators, and any space but a plain one. */
const HIDDEN = /[^\P{Cc}\n\t]|[\p{Cf}\p{Zl}\p{Zp}]|[^\P{Zs} ]/u;

/**
 * The refusal as a request a person may grant once (#101, ADR 0013), or undefined. Only the gate's Jev asks are grantable: an allowed
 * command unlocks nothing else (outbound, crew state, dangerous and Tier 2 come first in the gate). The command is kept as the gate
 * compares it (trimmed only), so a multi-line command matches its grant. Not grantable:
 * - one longer than MAX_ASK_CHARS (`tooLong`: the caller measured the whole command before it kept a part), since a cut command is not what the step ran;
 * - one with a character the person cannot see (HIDDEN);
 * - one word alone, or one that ends with an option: the gate also allows the entry followed by plain words, and those would be
 *   the program's arguments, or the option's value (`-c`, `-e`, `--eval` take code).
 */
export function grantableAsk(command: string, reason: string, tooLong = false): { command: string; reason: string } | undefined {
	const title = GRANTABLE.exec(reason)?.[1];
	const raw = command.trim();
	const words = raw.split(/\s+/);
	if (!title || !raw || tooLong || raw.length > MAX_ASK_CHARS || HIDDEN.test(raw) || words.length < 2 || words.at(-1)!.startsWith("-")) return undefined;
	return { command: raw, reason: title };
}

/** A command as a person reads it: newline and tab shown as `\n` and `\t`, so every character is on screen. */
export const shownCommand = (command: string): string => command.replace(/\n/g, "\\n").replace(/\t/g, "\\t");
