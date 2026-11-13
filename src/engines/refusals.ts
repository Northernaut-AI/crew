import type { CommandAsk, NotGrantable } from "../types.ts";

const SUFFIX = / \[rule ([A-Za-z0-9._:-]{1,64})\]$/;

/** The gate's refusal note without its ` [rule <id>]` suffix (northernaut-pi c189c06, ADR 0008 decision 7), and the rule id. Only the end of the note counts: a command that holds the text in the middle names no rule. Lives here, not in src/gate-log.ts, because the Claude Code hook's copy of durable-gate.ts imports it (`GATE_FILES`). */
export function splitRule(note: string): { note: string; rule?: string } {
	const hit = SUFFIX.exec(note);
	return hit ? { note: note.slice(0, hit.index), rule: hit[1] } : { note };
}

/** The gate's refusals as data, for both engines: the Tier 2 paths, the Jev asks and what touched crew's own state. Moved from durable-gate.ts, which re-exports it. */

/** The gate's refusal of a file tool's change to a Tier 2 file; group 1 is the path. */
const TIER2_FILE = /^Tier 2 file \(blocked: no UI to confirm\): ([^\n]+)/;

/**
 * The Tier 2 paths in the gate's refusal (#99): the path of a refused file change, or the plain paths a refused command
 * names. A path outside the project or built from a variable is refused too, but it is no Tier 2 file, so it is left out.
 */
export function tier2Refused(refusal: string, own = false): string[] {
	const reason = own ? refusal : splitRule(refusal).note; // `own`: crew's own text has no suffix to strip (`OwnRule`)
	const file = TIER2_FILE.exec(reason);
	if (file) return [file[1].trim().slice(0, 120)];
	const command = /^Command touches Tier 2 or unchecked path\(s\): (.*?) \(blocked: no UI to confirm\): /.exec(reason);
	return command ? command[1].split(/, (?![^(]*\))/).filter((p) => p && !/\((outside the project|built from a variable[^)]*)\)$/.test(p)).map((p) => p.slice(0, 120)) : [];
}

/**
 * A refusal crew's own gate made (the durable and Claude Code engines, #311): its text ends with the worker's command, so no rule is read from it
 * (a command that ends with ` [rule x]` names none); `rule` is the one of crew's own decision. Absent: the Pi gate's note, whose own suffix is the last thing in it.
 */
export interface OwnRule {
	rule?: string;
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
 * (CREW_GRANTED_COMMANDS, northernaut-pi ab2a368), so no plain words can follow them. `own`: see `OwnRule`.
 */
export function jevAsk(command: string, refusal: string, tooLong = false, rating?: number | "unavailable", own?: OwnRule): CommandAsk | undefined {
	const { note: reason, rule } = own ? { note: refusal, rule: own.rule } : splitRule(refusal);
	const title = GRANTABLE.exec(reason)?.[1];
	const raw = command.trim();
	if (!title || !raw) return undefined;
	const why: NotGrantable | undefined = tooLong || raw.length > MAX_ASK_CHARS ? "too long" : HIDDEN.test(raw) ? "hidden character" : undefined;
	// Jev's rating (#208's judge): the gate log's, else the refusal's rounded percent, else "unavailable" by its text; none for "Unchecked command".
	const pct = /\((\d+)%\)$/.exec(title)?.[1];
	const jev = rating ?? (pct !== undefined ? Number(pct) / 100 : title.endsWith("(Jev unavailable)") ? "unavailable" : undefined);
	const ask: CommandAsk = why ? { command: raw.slice(0, MAX_ASK_CHARS), reason: title, why } : { command: raw, reason: title };
	return { ...ask, ...(jev === undefined ? {} : { jev }), ...(rule ? { rule } : {}) };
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
	/** The paths of `tier2` that a file tool (Edit, Write) was refused. A refused command names a Tier 2 path too, but may only list or read it. */
	private tier2Files = new Set<string>();
	private asks = new Map<string, CommandAsk>();
	private ungrantable = new Map<string, CommandAsk>();
	private crewState = new Set<string>();
	/** The gate's rule id of each kept line, path and ask (its note's ` [rule <id>]`), by that text. */
	private rules = new Map<string, string>();
	/** Refusals that are no whole ask in `asks` (#221): another reason, no command, an ungrantable ask, or one past MAX_ASKS. */
	private others = 0;

	/** One refused tool call. `command`: a shell command, trimmed and cut to at most MAX_ASK_CHARS + 1; `tooLong`: measured before the cut; `jev`: the gate log's rating; `own`: see `OwnRule`. */
	add(tool: string, refusal: string, command?: string, tooLong = false, jev?: number | "unavailable", own?: OwnRule): void {
		const { note: reason, rule } = own ? { note: refusal, rule: own.rule } : splitRule(refusal);
		const keep = (text: string) => {
			if (rule && this.rules.size < 3 * MAX_BLOCKED) this.rules.set(text, rule);
		};
		const fileChange = TIER2_FILE.test(reason);
		for (const p of tier2Refused(refusal, !!own)) {
			if (this.tier2.size >= MAX_BLOCKED) continue;
			this.tier2.add(p);
			if (fileChange) this.tier2Files.add(p);
			keep(p);
		}
		if (CREW_STATE.test(reason) && this.crewState.size < MAX_BLOCKED) {
			const line = command === undefined ? tool : blockedLine(command);
			this.crewState.add(line);
			keep(line);
		}
		if (command === undefined) {
			this.others++;
			return;
		}
		if (this.blocked.size < MAX_BLOCKED) {
			this.blocked.add(blockedLine(command));
			keep(blockedLine(command));
		}
		const ask = jevAsk(command, refusal, tooLong, jev, own);
		const into = ask?.why ? this.ungrantable : this.asks;
		if (ask && (into.has(ask.command) || into.size < MAX_ASKS)) into.set(ask.command, ask);
		if (!ask || ask.why || into.get(ask.command) !== ask) this.others++;
	}

	result(): { blocked: string[]; tier2Blocked?: string[]; tier2Files?: string[]; asks?: CommandAsk[]; ungrantable?: CommandAsk[]; crewStateBlocked?: string[]; otherRefusals?: number; refusalRules?: Record<string, string> } {
		const list = <T>(name: string, xs: Iterable<T>) => {
			const all = [...xs];
			return all.length ? { [name]: all } : {};
		};
		return { blocked: [...this.blocked], ...list("tier2Blocked", this.tier2), ...(this.tier2.size ? { tier2Files: [...this.tier2Files] } : {}), ...list("asks", this.asks.values()), ...list("ungrantable", this.ungrantable.values()), ...list("crewStateBlocked", this.crewState), ...(this.others ? { otherRefusals: this.others } : {}), ...(this.rules.size ? { refusalRules: Object.fromEntries(this.rules) } : {}) };
	}
}
