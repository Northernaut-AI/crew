/**
 * Clear finished on the Jobs page (#228): the panel's own list of the job ids it hides, in `<home>/panel/archived.json`. A job file is never
 * moved, changed or deleted: `crew status`, Logs, stats and bench still see every job, and Show archived brings them back.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type JobView, listJobs } from "./data.ts";
import type { Check } from "./health.ts";
import { JOB_ID } from "./runner.ts";

const MAX_IDS = 2000;
/** POST /api/archive's body limit: MAX_IDS ids of 18 characters, quoted, with a comma and room to spare (the default 16 KB holds about 800). */
export const ARCHIVE_BODY_MAX = MAX_IDS * 24 + 1024;
/** What Clear finished may hide (fix round 1, the owner's ruling): nothing left for a person, or a failed or over-budget job, which then is not resumed or rejected. Never a job that waits on a decision (a plan, a review, a parked command). Same rule as `clearable` in ui/jobs.js. */
export const clearable = (j: Pick<JobView, "next" | "status">) => j.next === "none" || j.status === "failed" || j.status === "over_budget";
const fileOf = (home: string) => join(home, "panel", "archived.json");
const broken = (file: string) => new Error(`${file} is not a list of job ids: fix or remove it (it only hides jobs; until then the Jobs tab hides none)`);

/** The archived ids. A file that is not a list of job ids is an error that says what to do, never an empty list that shows nothing wrong. */
export function archivedIds(home: string): Set<string> {
	const file = fileOf(home);
	if (!existsSync(file)) return new Set();
	let ids: unknown;
	try {
		ids = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		throw broken(file);
	}
	if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string" && JOB_ID.test(id))) throw broken(file);
	return new Set(ids);
}

/** The jobs, each archived one marked (only while still `clearable`: a cleared job that runs again and waits for a decision shows again, N1) `archived: true`. A broken file hides nothing, so Jobs, Logs and Improve still load; `archiveChecks` says why. */
export function markArchived(home: string, jobs: JobView[]): (JobView & { archived?: true })[] {
	let ids: Set<string>;
	try {
		ids = archivedIds(home);
	} catch {
		return jobs;
	}
	return jobs.map((j) => (ids.has(j.id) && clearable(j) ? { ...j, archived: true } : j));
}

/** A System check (and so the Jobs tab's line) for a broken archived.json; none when it reads. */
export function archiveChecks(home: string): Check[] {
	try {
		archivedIds(home);
		return [];
	} catch (e) {
		return [{ id: "archive", name: "Cleared jobs list", status: "fail", detail: e instanceof Error ? e.message : String(e), hint: "Remove the file: every job shows again, and Clear finished starts a new list." }];
	}
}

/**
 * POST /api/archive `{ ids, archived }`: archive these jobs (`clearable` ones only), or put them back (`archived: false`); `{ all: true }`
 * puts every job back. Throws on a bad body or a job that cannot be cleared. Ids whose job file is gone are dropped; the file is written
 * whole, through a rename.
 */
export function setArchived(home: string, body: Record<string, unknown>): { archived: string[] } {
	const { ids, archived, all } = body;
	if (all !== undefined && (all !== true || archived !== false || ids !== undefined)) throw new Error("all must be true, with archived false and no ids");
	if (all === undefined && (!Array.isArray(ids) || !ids.length || ids.length > MAX_IDS || !ids.every((id) => typeof id === "string" && JOB_ID.test(id)))) throw new Error(`ids must be a list of 1 to ${MAX_IDS} job ids`);
	if (typeof archived !== "boolean") throw new Error("archived must be true or false");
	const now = all ? new Set<string>() : archivedIds(home);
	if (archived) {
		const jobs = new Map(listJobs(home).map((j) => [j.id, j]));
		for (const id of ids as string[]) {
			const j = jobs.get(id);
			if (!j) throw new Error(`no such job: ${id}`);
			if (!clearable(j)) throw new Error(`job ${id} is ${j.status}: it waits for your decision, so it cannot be cleared`);
			now.add(id);
		}
	} else if (!all) for (const id of ids as string[]) now.delete(id);
	const kept = [...now].filter((id) => existsSync(join(home, "jobs", `${id}.json`))).sort();
	const file = fileOf(home);
	mkdirSync(join(home, "panel"), { recursive: true });
	writeFileSync(`${file}.tmp`, JSON.stringify(kept));
	renameSync(`${file}.tmp`, file);
	return { archived: kept };
}
