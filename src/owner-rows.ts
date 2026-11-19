import { type EnvReader, jobRepo } from "./decisions.ts";
import { testsLocally } from "./flow-steps.ts";
import { loadRowsApi, type RowsApi } from "./gate-rows-api.ts";
import { deleterProblem, type OutsideRow, RESERVED_PREFIX } from "./owner-row-keys.ts";
import { ownerCommandsFor } from "./owner-job.ts";
import { ownerRulesFor } from "./owner-rules.ts";
import { isListId, warnOnce } from "./pi-markers.ts";
import { sandboxWidens } from "./sandbox.ts";
import { readSettings, repoEntry } from "./settings.ts";
import type { Job } from "./types.ts";
import type { CommandRow } from "./owner-row-keys.ts";

/**
 * The owner's command rows for one step, as CREW_COMMAND_RULES v1 (northernaut-pi ADR 0008 decision 4, ADR 0029), built only from the new settings keys:
 *   `commandRows` (block, ask)  -> `rows` with the same `do`
 *   `outsideRows`               -> `outside`
 *   `turnedOff`                 -> `off`, only ids the installed gate marks `locked: false`, never a folder deleter (`FOLDER_DELETERS`); an allow-list id (`list:<name>`, a `GATE_ROWS` row of kind `list`) only in the `list: 1` value
 * `allowedCommands` and `askOnly` are NOT mapped: they keep their behaviour on every engine (grants, CREW_ALLOWED_COMMANDS, crew's own list mode).
 * No new key set: no variable and no gate rules loaded, so a step behaves as before. `exposes` and `runsCode` are never sent (northernaut-pi #101).
 * `gateList` on (ADR 0008 phase 3, #299 item 3): a second value, `list`, for Pi steps only, with `list: 1` and the owner's exact allowed commands as `allow` rows
 * (ids `crew.allow.<n>`), so the gate allows a compound command whose every part is plainly read-only or one of them. The first value stays as it is, with `list: 0`.
 */

/** `run: 1` only where crew already accepts running worker code without a person (`allowedFor`, ADR 0008 decision 4.5): a sandbox with no network, or crew's own test run; never CI, fix or board jobs. */
export const runsWorkerCode = (job: Job): boolean => !job.ci && !job.pushTo && !job.plain && (sandboxWidens(job) || testsLocally(job));

/** The values to send. */
export interface BuiltRules {
	/** The owner's rows (`list: 0`), for every engine; absent when none applies. */
	json?: string;
	/** With `gateList` on: the value a Pi step sends in place of `json` (`list: 1`, and the owner's exact allowed commands as allow rows). */
	list?: string;
	/** With `list`: 0 when the owner turned off every allow-list row of the installed gate (absent otherwise). For the job-page line; the gate does not read it. */
	listLeft?: number;
}

/** The gate's limit on `rows` (ADR 0008 decision 4). */
const MAX_ROWS = 60;

/** The id the gate's own parser would refuse, so the owner's row is named in the park text. */
export const unreadable = (why: string): Error => new Error(`crew refuses this step: northernaut-pi's parser cannot read the command rules crew built (${why}). This is a crew bug or a bad row in settings.json: fix the row, then run the step again.`);

/** A row command with a `\\`: the gate's parser reads none (northernaut-pi 8db78da), and its own reason names several causes at once, so crew says which row and what to write. */
export const backslashProblem = (rows: readonly CommandRow[]): string | undefined => {
	const row = rows.find((r) => r.cmd.includes("\\"));
	return row && `row ${JSON.stringify(row.id.slice(0, 64))}: its command holds a \\, which the gate does not read in a row. Write the path with / (for example C:/tools/x.exe)`;
};

/**
 * The values for `job`'s next step, validated by the installed gate's own `parseCommandRules`; undefined when none of `commandRows`, `outsideRows`, `turnedOff` and `gateList` applies. A value the parser
 * calls unreadable throws (the step does not start, loud) and is never sent. Crew that cannot load the gate's rules when there is something to send fails closed too.
 * A CI, fix or plain job gets block and ask rows only (and, but for a plain job, which has no gate, `list`). `reads`: the environment readers of the job's folder, for the allow rows (`ownerCommandsFor`: none without it). `api`: tests only.
 */
export async function commandRulesFor(job: Job, home: string, api?: RowsApi, env: NodeJS.ProcessEnv = process.env, reads?: EnvReader): Promise<BuiltRules | undefined> {
	const settings = readSettings(home);
	const mine = ownerRulesFor(settings, repoEntry(settings, jobRepo(job)));
	const own = !job.ci && !job.pushTo && !job.plain; // off and outside allow lower a refusal: only for the person's own local job (as `ownerCommandsFor`)
	const rows = mine.commandRows.map((r: CommandRow) => ({ ...r }));
	const outside = mine.outsideRows.filter((r: OutsideRow) => own || r.do !== "allow");
	const listed = mine.gateList && !job.plain;
	const wantOff = own ? mine.turnedOff.filter((id) => listed || !isListId(id)) : []; // an allow-list id is sent only with `list: 1`: without it, it is no reason to load the gate's rules
	if (!rows.length && !outside.length && !wantOff.length && !listed) return undefined;
	const slash = backslashProblem(rows); // before loading the gate: the reason is crew's own and needs no gate
	if (slash) throw unreadable(slash);
	const gate = api ?? (await loadRowsApi().catch((e: unknown) => {
		throw new Error(`crew refuses this step: crew could not load the installed gate's rules to check your command rows (${e instanceof Error ? e.message : String(e)})`);
	}));
	const unlocked = new Set(gate.GATE_ROWS.filter((r) => !r.locked).map((r) => r.id));
	const listIds = new Set(gate.GATE_ROWS.filter((r) => r.kind === "list").map((r) => r.id));
	const usable = mine.turnedOff.filter((id) => unlocked.has(id) && !deleterProblem(id));
	const off = usable.filter((id) => own && !listIds.has(id));
	// An allow-list row (`list:<name>`) applies only with `list: 1`, and turning it off only asks more: it goes with that value alone, for every job that sends it.
	const offFor = (list: 0 | 1) => (list ? [...off, ...usable.filter((id) => listIds.has(id))] : off);
	const value = (list: 0 | 1, all: object[]) => JSON.stringify({ v: 1, list, run: runsWorkerCode(job) ? 1 : 0, ...(all.length ? { rows: all } : {}), ...(offFor(list).length ? { off: offFor(list) } : {}), ...(outside.length ? { outside } : {}) });
	const read = (json: string) => gate.parseCommandRules(json, env);
	const checked = (json: string): string => {
		const parsed = read(json);
		if (parsed.status !== "ok") throw unreadable(parsed.status === "unreadable" ? parsed.why : "the gate reads it as absent");
		return json;
	};
	const json = rows.length || outside.length || off.length ? checked(value(0, rows)) : undefined;
	if (!listed) return json === undefined ? undefined : { json };
	// An allow row the gate cannot take (a quoted empty word, or past its limits) is left out: the command still runs alone, as the grant it also is.
	const row = (cmd: string, n: number) => ({ id: `${RESERVED_PREFIX}allow.${n}`, do: "allow", cmd });
	const exact = ownerCommandsFor(job, home, reads).exact;
	const taken = exact.filter((cmd) => read(value(1, [...rows, row(cmd, 0)])).status === "ok").slice(0, MAX_ROWS - rows.length).map(row);
	const allow = read(value(1, [...rows, ...taken])).status === "ok" ? taken : [];
	if (allow.length < exact.length) warnOnce(`crew: ${exact.length - allow.length} of your allowed commands ${exact.length - allow.length === 1 ? "is" : "are"} not matched inside a compound command (the gate's limits on rows); each still runs alone.`);
	return { ...(json === undefined ? {} : { json }), list: checked(value(1, [...rows, ...allow])), ...([...listIds].every((id) => usable.includes(id)) ? { listLeft: 0 } : {}) };
}

/**
 * The save-time check of the rows a scope holds (both scopes together, as a step gets them): the gate's own parser reads them, and a `turnedOff` id must be a
 * built-in row the installed gate lets an owner turn off. A reason in words, or undefined. Fails closed: gate rules that do not load refuse the rows. `api`: tests only.
 */
export async function rowsProblem(rows: { commandRows: CommandRow[]; outsideRows: OutsideRow[]; turnedOff: string[] }, api?: RowsApi, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
	if (!rows.commandRows.length && !rows.outsideRows.length && !rows.turnedOff.length) return undefined;
	const slash = backslashProblem(rows.commandRows); // before loading the gate, so the owner learns this one even when the gate is missing
	if (slash) return slash;
	const gate = api ?? (await loadRowsApi().catch((e: unknown) => e instanceof Error ? e : new Error(String(e))));
	if (gate instanceof Error) return `crew could not load the installed gate's rules to check them (${gate.message})`;
	const unlocked = new Set(gate.GATE_ROWS.filter((r) => !r.locked).map((r) => r.id));
	const bad = rows.turnedOff.find((id) => !unlocked.has(id));
	if (bad !== undefined) return `turnedOff: ${JSON.stringify(bad.slice(0, 64))} is not a built-in row the installed gate lets you turn off`;
	const value = JSON.stringify({ v: 1, ...(rows.commandRows.length ? { rows: rows.commandRows } : {}), ...(rows.turnedOff.length ? { off: rows.turnedOff } : {}), ...(rows.outsideRows.length ? { outside: rows.outsideRows } : {}) });
	const parsed = gate.parseCommandRules(value, env);
	return parsed.status === "unreadable" ? parsed.why : undefined;
}
