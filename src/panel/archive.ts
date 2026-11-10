/**
 * Clear finished on the Jobs page (#228): the panel's own list of the job ids it hides, in `<home>/panel/archived.json`. A job file is never
 * moved, changed or deleted: `crew status`, Logs, stats and bench still see every job, and Show archived brings them back.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type JobView, listJobs } from "./data.ts";
import { JOB_ID } from "./runner.ts";

const MAX_IDS = 2000;
const fileOf = (home: string) => join(home, "panel", "archived.json");

/** The archived ids. A file that is not a list of job ids is an error that says what to do, never an empty list that shows nothing wrong. */
export function archivedIds(home: string): Set<string> {
	const file = fileOf(home);
	if (!existsSync(file)) return new Set();
	const ids: unknown = JSON.parse(readFileSync(file, "utf8"));
	if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string" && JOB_ID.test(id))) throw new Error(`${file} is not a list of job ids: fix or remove it (it only hides jobs)`);
	return new Set(ids);
}

/** The jobs, each archived one marked `archived: true`. */
export const markArchived = (home: string, jobs: JobView[]): (JobView & { archived?: true })[] => {
	const ids = archivedIds(home);
	return jobs.map((j) => (ids.has(j.id) ? { ...j, archived: true } : j));
};

/**
 * POST /api/archive `{ ids, archived }`: archive these jobs (only finished ones: nothing left for a person to do), or put them back
 * (`archived: false`). Throws on a bad body or a job that is not finished; the file is written whole, through a rename.
 */
export function setArchived(home: string, body: Record<string, unknown>): { archived: string[] } {
	const { ids, archived } = body;
	if (!Array.isArray(ids) || !ids.length || ids.length > MAX_IDS || !ids.every((id) => typeof id === "string" && JOB_ID.test(id))) throw new Error(`ids must be a list of 1 to ${MAX_IDS} job ids`);
	if (typeof archived !== "boolean") throw new Error("archived must be true or false");
	const now = archivedIds(home);
	if (archived) {
		const jobs = new Map(listJobs(home).map((j) => [j.id, j]));
		for (const id of ids as string[]) {
			const j = jobs.get(id);
			if (!j) throw new Error(`no such job: ${id}`);
			if (j.next !== "none") throw new Error(`job ${id} is ${j.status}: only a finished job can be archived`);
			now.add(id);
		}
	} else for (const id of ids as string[]) now.delete(id);
	const file = fileOf(home);
	mkdirSync(join(home, "panel"), { recursive: true });
	writeFileSync(`${file}.tmp`, JSON.stringify([...now].sort()));
	renameSync(`${file}.tmp`, file);
	return { archived: [...now].sort() };
}
