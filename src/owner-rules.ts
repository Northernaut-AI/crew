/**
 * The owner's rules (#273, #278, ADR 0029): the three settings that say what runs without a person and what a person is asked for.
 * `allowedCommands` (commands that run with no ask), `approvals` (`ask`, the default, or `list`) and `askOnly` (what a person is asked
 * for in `list` mode); with them the command rows (src/owner-row-keys.ts) and `gateList` (src/owner-rows.ts). Global, with a folder's own value under `repos.<folder>`; only in `<CREW_HOME>/settings.json`, never from
 * `.crew.json` or any job or worker output. Pure: the checks that need the permission gate's rules are in src/owner-check.ts.
 */

import { applyRowKeys, checkRowKeys, mergeRows, type CommandRow, type OutsideRow } from "./owner-row-keys.ts";

export const APPROVALS = ["ask", "list"] as const;
export type Approvals = (typeof APPROVALS)[number];
/** The stop-list rows (src/list-stops.ts `localStops`) that `askOnly` names; any other entry is a command pattern. */
export const ASK_ONLY_NAMES = ["tier2", "crew-always", "deleted", "secrets"] as const;
/** The approvals `askOnly` named before ADR 0033: the skip switches and Merge my PRs decide them now. An old job file's are no command patterns. */
export const RETIRED_ASK_NAMES = ["plan", "push", "merge"] as const;
const retired = (e: unknown): boolean => (RETIRED_ASK_NAMES as readonly unknown[]).includes(e);
export const MAX_OWNER_ENTRIES = 40;
export const MAX_OWNER_ENTRY_CHARS = 160;

/** The three keys, in `settings.json` and in a folder's entry under `repos`. */
export interface OwnerRules {
	/** Commands that run with no ask: an exact command, or a prefix with a trailing `*`. Both scopes apply together. */
	allowedCommands?: string[];
	/** `ask` (absent): a person is asked as before. `list`: a person is asked only for `askOnly`. A folder's own value wins. */
	approvals?: Approvals;
	/** In `list` mode: row and approval names (`ASK_ONLY_NAMES`) and command patterns a person is asked for. A folder's own list replaces the global one. */
	askOnly?: string[];
	/** ADR 0008 decision 4: the owner's block and ask rows (`id`, `cmd`, `note`), sent to the gate in CREW_COMMAND_RULES. Both scopes apply together; a folder's row with the same id wins. */
	commandRows?: CommandRow[];
	/** Rows for a path outside the project (#278): `allow`, `ask` or `block`, sent in CREW_COMMAND_RULES. */
	outsideRows?: OutsideRow[];
	/** Ids of the gate's built-in rows the owner turned off (only rows the installed gate marks `locked: false`). */
	turnedOff?: string[];
	/** ADR 0008 phase 3: the gate judges a compound command part by part (`list: 1` in CREW_COMMAND_RULES, Pi steps). Absent: off. A folder's own value wins. */
	gateList?: boolean;
}

export const OWNER_KEYS = ["allowedCommands", "approvals", "askOnly", "commandRows", "outsideRows", "turnedOff", "gateList"] as const;

/** An entry's text without its trailing `*`, and whether it had one. */
const split = (entry: string): { base: string; prefix: boolean } => (entry.endsWith("*") ? { base: entry.slice(0, -1), prefix: true } : { base: entry, prefix: false });

/** Whether `command` is `entry`: exactly, or for an entry with a trailing `*`, starts with it. Whole command only; per part is phase B (ADR 0029). */
export function matchesEntry(entry: string, command: string): boolean {
	const { base, prefix } = split(entry);
	const c = command.trim();
	return prefix ? c.startsWith(base) : c === base;
}

/** Two entries that can name one command: equal, or (with a `*`) one starts with the other. */
const overlaps = (a: string, b: string): boolean => {
	const [x, y] = [split(a), split(b)];
	return x.prefix || y.prefix ? x.base.startsWith(y.base) || y.base.startsWith(x.base) : x.base === y.base;
};

/** Whether a command-list entry is one the `askOnly` patterns of a list job name, so the list must not take it (`prefix`: the gate's allowed list reads the entry as a start). */
export const askedFor = (askOnly: readonly string[] | undefined, entry: string, prefix: boolean): boolean => askPatterns(askOnly).some((p) => overlaps(prefix ? `${entry}*` : entry, p));

export const isAskName = (entry: string): boolean => (ASK_ONLY_NAMES as readonly string[]).includes(entry) || retired(entry);

/**
 * A settings file from before ADR 0033, read so that crew never asks less: `plan` or `push` in any `askOnly` turns that skip off (the skips
 * are for all folders), `merge` turns Merge my PRs off in its scope. The names are dropped; the next save writes the file without them.
 */
export function retireAskNames(v: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = { ...v };
	const take = (scope: Record<string, unknown>): Record<string, unknown> => {
		const list = scope.askOnly;
		if (!Array.isArray(list) || !list.some(retired)) return scope;
		if (list.includes("plan")) out.skipPlanApproval = false;
		if (list.includes("push")) out.skipPushApproval = false;
		return { ...scope, askOnly: list.filter((e) => !retired(e)), ...(list.includes("merge") ? { autoMerge: false } : {}) };
	};
	const repos = out.repos && typeof out.repos === "object" && !Array.isArray(out.repos) ? Object.fromEntries(Object.entries(out.repos).map(([k, e]) => [k, e && typeof e === "object" && !Array.isArray(e) ? take(e as Record<string, unknown>) : e])) : out.repos;
	const global = take(out);
	return repos === undefined ? { ...out, ...global } : { ...out, ...global, repos };
}

/** The command patterns of an `askOnly` list: the entries that are no name. */
export const askPatterns = (askOnly: readonly string[] | undefined): string[] => (askOnly ?? []).filter((e) => !isAskName(e));

/** A row or approval the job's mode still asks a person for. A job with no `askOnly` is not in `list` mode: all of them. */
export const asked = (job: { askOnly?: string[] }, name: string): boolean => !job.askOnly || job.askOnly.includes(name);

/** The `askOnly` pattern that makes `command` park in a `list` job, or undefined. */
export const listedBy = (job: { askOnly?: string[] }, command: string): string | undefined => askPatterns(job.askOnly).find((p) => matchesEntry(p, command));

const HIDDEN = /[^\P{Cc}]|[\p{Cf}\p{Zl}\p{Zp}]|[^\P{Zs} ]|[^\x00-\x7f]/u; // non-ASCII too: a look-alike letter would pass the checks for the real word

/** The characters and words crew refuses in an allowed command, with the fix to say (the grant rules of #180 follow in src/owner-check.ts). */
const REFUSED: [RegExp, string][] = [
	[/\$|%\w+%/, "a variable ($NAME, ${NAME}, $(...)): write the command out in full"],
	[/`/, "a backtick: write the command out in full"],
	[/(^|\s)-c(=|\s|$)|\beval\b/, "-c or eval, which runs text as a program: list the program the text would run"],
	[/\b(sudo|doas)\b/, "sudo: a command that needs root is never allowed without a person"],
	[/[|;&]/, "a pipe, ; or &&: list each command on its own line"],
	[/[<>(){}\\\r\n]/, "a redirect, a bracket, a backslash or a line break: only plain words"],
];

/** First words that run any program, script or package the worker names: a prefix on them is "run anything" (ADR 0029). Exact entries are fine. */
const RUNNERS = new Set(["env", "npx", "bunx", "pnpx", "time", "nohup", "command", "exec", "nice", "timeout", "xargs", "setsid", "node", "deno", "bun", "tsx", "sh", "bash", "zsh", "dash", "ksh", "python", "python3", "perl", "ruby", "php", "make", "docker", "podman"]);
const RUNS_ANYTHING = (base: string): boolean => {
	const [first = "", second = ""] = base.trim().split(/\s+/);
	return RUNNERS.has(first) || /^[A-Za-z_]\w*=/.test(first) || /^[./~]|\//.test(first) || (["npm", "pnpm", "yarn"].includes(first) && ["exec", "x", "dlx"].includes(second));
};

/** Why one entry of `allowedCommands` or `askOnly` cannot be saved, or undefined. `strict`: the allowed-command classes too, not only the shape. */
export function entryProblem(raw: string, strict: boolean): string | undefined {
	const shown = JSON.stringify(raw.slice(0, 40));
	const { base, prefix } = split(raw.trim());
	if (!base.trim()) return `${shown}: an entry cannot be empty`;
	if (raw.trim().length > MAX_OWNER_ENTRY_CHARS) return `${shown}: an entry is at most ${MAX_OWNER_ENTRY_CHARS} characters`;
	if (HIDDEN.test(raw)) return `${shown}: has a character you cannot see (a control, a line break, a tab, an odd space or a non-ASCII letter)`;
	if (/[*?[]/.test(base)) return `${shown}: the only wildcard is one * at the very end`;
	if (!strict) return undefined;
	const hit = REFUSED.find(([re]) => re.test(base));
	if (hit) return `${shown}: refused, it has ${hit[1]}`;
	return prefix && RUNS_ANYTHING(base) ? `${shown}: refused, a start with * on a program that runs any program or script (npx, node, python, bash, env, xargs, docker, make, a path, NAME=value) allows anything: write each command out in full, or use a start such as "flutter test *"` : undefined;
}

const list = (v: unknown, where: string): string[] => {
	if (!Array.isArray(v)) throw new Error(`${where} must be a list of strings`);
	if (v.length > MAX_OWNER_ENTRIES) throw new Error(`${where}: at most ${MAX_OWNER_ENTRIES} entries: remove ${v.length - MAX_OWNER_ENTRIES}`);
	return v.map((e) => {
		if (typeof e !== "string") throw new Error(`${where}: each entry must be a string`);
		return e;
	});
};

/** The file's own values, as they stand: a bad shape is an error (a hand-edited entry is never fixed in silence). Entries must be trimmed and listed once. */
export function checkOwnerRules(v: Record<string, unknown>, where: string): void {
	if (v.approvals !== undefined && !APPROVALS.includes(v.approvals as Approvals)) throw new Error(`${where}approvals must be one of ${APPROVALS.join(", ")}`);
	if (v.gateList !== undefined && typeof v.gateList !== "boolean") throw new Error(`${where}gateList must be true or false`);
	checkRowKeys(v, where);
	for (const key of ["allowedCommands", "askOnly"] as const) {
		if (v[key] === undefined) continue;
		const entries = list(v[key], `${where}${key}`);
		for (const e of entries) {
			const problem = isAskName(e) && key === "askOnly" ? undefined : entryProblem(e, key === "allowedCommands");
			if (problem) throw new Error(`${where}${key}: ${problem}`);
			if (e !== e.trim() || entries.indexOf(e) !== entries.lastIndexOf(e)) throw new Error(`${where}${key}: entries must be trimmed and listed once`);
		}
	}
}

/**
 * A panel save onto `target` (the global settings, or a folder's entry): each key sent replaces the old value, empty clears it. `ask`
 * for all folders is the default, so it clears; a folder keeps `ask` when it must override a global `list`. `gateList` the same: off for all folders clears it.
 */
export function applyOwnerRules(target: OwnerRules, update: OwnerRules, folder: boolean): void {
	const next = target as Record<string, unknown>;
	if (update.approvals !== undefined) {
		if (!APPROVALS.includes(update.approvals)) throw new Error(`approvals must be one of ${APPROVALS.join(", ")}`);
		if (update.approvals === "ask" && !folder) delete next.approvals;
		else next.approvals = update.approvals;
	}
	if (update.gateList !== undefined) {
		if (typeof update.gateList !== "boolean") throw new Error("gateList must be true or false");
		if (!update.gateList && !folder) delete next.gateList;
		else next.gateList = update.gateList;
	}
	applyRowKeys(next, { ...update });
	for (const key of ["allowedCommands", "askOnly"] as const) {
		if (update[key] === undefined) continue;
		const entries = [...new Set(list(update[key], key).map((e) => e.trim()).filter(Boolean))];
		if (entries.length) next[key] = entries;
		else delete next[key];
	}
}

/** What applies to one folder: its own `approvals`, else the global one, else `ask` (`gateList` the same, else off); its own `askOnly` replaces the global; `allowedCommands` of both scopes. */
export function ownerRulesFor(global: OwnerRules, folder: OwnerRules | undefined): { approvals: Approvals; askOnly: string[]; allowedCommands: string[]; commandRows: CommandRow[]; outsideRows: OutsideRow[]; turnedOff: string[]; gateList: boolean } {
	return {
		gateList: folder?.gateList ?? global.gateList ?? false,
		commandRows: mergeRows(global.commandRows, folder?.commandRows),
		outsideRows: mergeRows(global.outsideRows, folder?.outsideRows),
		turnedOff: [...new Set([...(global.turnedOff ?? []), ...(folder?.turnedOff ?? [])])],
		approvals: folder?.approvals ?? global.approvals ?? "ask",
		askOnly: folder?.askOnly ?? global.askOnly ?? [],
		allowedCommands: [...new Set([...(global.allowedCommands ?? []), ...(folder?.allowedCommands ?? [])])],
	};
}

/**
 * The owner's allowed commands for one step, split by how the gate takes them (ADR 0029): `exact` go with the person's grants, which the
 * gate matches exactly, so they run on the host as a grant does; `prefix` (a trailing `*`, shown without it) go on the allowed list, which
 * takes plain words after the prefix, and only where the job has that list (`allowedFor`). Entries that overlap an `askOnly` pattern of a
 * `list` job are left out: a command the owner asked to be asked for is never allowed by another list.
 */
export function splitAllowed(entries: readonly string[], askOnly: readonly string[] | undefined): { exact: string[]; prefix: string[] } {
	const patterns = askPatterns(askOnly);
	const usable = entries.filter((e) => !patterns.some((p) => overlaps(e, p)));
	return { exact: usable.filter((e) => !e.endsWith("*")), prefix: usable.filter((e) => e.endsWith("*")).map((e) => split(e).base.trim()).filter(Boolean) };
}
