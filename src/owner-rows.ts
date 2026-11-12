import { jobRepo } from "./decisions.ts";
import { testsLocally } from "./flow-steps.ts";
import { loadRowsApi, type RowsApi } from "./gate-rows-api.ts";
import { deleterProblem, type OutsideRow } from "./owner-row-keys.ts";
import { ownerRulesFor } from "./owner-rules.ts";
import { sandboxWidens } from "./sandbox.ts";
import { readSettings, repoEntry } from "./settings.ts";
import type { Job } from "./types.ts";
import type { CommandRow } from "./owner-row-keys.ts";

/**
 * The owner's command rows for one step, as CREW_COMMAND_RULES v1 (northernaut-pi ADR 0008 decision 4, ADR 0029), built only from the new settings keys:
 *   `commandRows` (block, ask)  -> `rows` with the same `do`
 *   `outsideRows`               -> `outside`
 *   `turnedOff`                 -> `off`, only ids the installed gate marks `locked: false`, never a folder deleter (`FOLDER_DELETERS`)
 * `allowedCommands` and `askOnly` are NOT mapped: they keep their behaviour on every engine (grants, CREW_ALLOWED_COMMANDS, crew's own list mode).
 * No new key set: no variable and no gate rules loaded, so a step behaves as before. `list` stays 0 (phase 3); `exposes` and `runsCode` are never sent (northernaut-pi #101).
 */

/** `run: 1` only where crew already accepts running worker code without a person (`allowedFor`, ADR 0008 decision 4.5): a sandbox with no network, or crew's own test run; never CI, fix or board jobs. */
export const runsWorkerCode = (job: Job): boolean => !job.ci && !job.pushTo && !job.plain && (sandboxWidens(job) || testsLocally(job));

/** The value to send. */
export interface BuiltRules {
	json: string;
}

/** The id the gate's own parser would refuse, so the owner's row is named in the park text. */
export const unreadable = (why: string): Error => new Error(`crew refuses this step: northernaut-pi's parser cannot read the command rules crew built (${why}). This is a crew bug or a bad row in settings.json: fix the row, then run the step again.`);

/** A row command with a `\\`: the gate's parser reads none (northernaut-pi 8db78da), and its own reason names several causes at once, so crew says which row and what to write. */
export const backslashProblem = (rows: readonly CommandRow[]): string | undefined => {
	const row = rows.find((r) => r.cmd.includes("\\"));
	return row && `row ${JSON.stringify(row.id.slice(0, 64))}: its command holds a \\, which the gate does not read in a row. Write the path with / (for example C:/tools/x.exe)`;
};

/**
 * The value for `job`'s next step, validated by the installed gate's own `parseCommandRules`; undefined when none of `commandRows`, `outsideRows` and `turnedOff` applies. A value the parser
 * calls unreadable throws (the step does not start, loud) and is never sent. Crew that cannot load the gate's rules when there is something to send fails closed too.
 * A CI, fix or plain job gets block and ask rows only. `api`: tests only.
 */
export async function commandRulesFor(job: Job, home: string, api?: RowsApi, env: NodeJS.ProcessEnv = process.env): Promise<BuiltRules | undefined> {
	const settings = readSettings(home);
	const mine = ownerRulesFor(settings, repoEntry(settings, jobRepo(job)));
	const own = !job.ci && !job.pushTo && !job.plain; // off and outside allow lower a refusal: only for the person's own local job (as `ownerCommandsFor`)
	const rows = mine.commandRows.map((r: CommandRow) => ({ ...r }));
	const outside = mine.outsideRows.filter((r: OutsideRow) => own || r.do !== "allow");
	const wantOff = own ? mine.turnedOff : [];
	if (!rows.length && !outside.length && !wantOff.length) return undefined;
	const slash = backslashProblem(rows); // before loading the gate: the reason is crew's own and needs no gate
	if (slash) throw unreadable(slash);
	const gate = api ?? (await loadRowsApi().catch((e: unknown) => {
		throw new Error(`crew refuses this step: crew could not load the installed gate's rules to check your command rows (${e instanceof Error ? e.message : String(e)})`);
	}));
	const unlocked = new Set(gate.GATE_ROWS.filter((r) => !r.locked).map((r) => r.id));
	const off = wantOff.filter((id) => unlocked.has(id) && !deleterProblem(id));
	if (!rows.length && !outside.length && !off.length) return undefined;
	const json = JSON.stringify({ v: 1, list: 0, run: runsWorkerCode(job) ? 1 : 0, ...(rows.length ? { rows } : {}), ...(off.length ? { off } : {}), ...(outside.length ? { outside } : {}) });
	const parsed = gate.parseCommandRules(json, env);
	if (parsed.status !== "ok") throw unreadable(parsed.status === "unreadable" ? parsed.why : "the gate reads it as absent");
	return { json };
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
