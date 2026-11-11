import { lstatSync, readdirSync, readFileSync, type Stats } from "node:fs";
import { join } from "node:path";
import type { RetroOptions } from "./retro.ts";
import { folderKey } from "./run-options.ts";
import type { Job } from "./types.ts";

/** A job file over this size is skipped unread: a real job record is far smaller, and one huge file must not take the command down. */
export const MAX_JOB_FILE = 5 * 1024 * 1024;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function readJob(path: string): Job | undefined {
	try {
		const job: unknown = JSON.parse(readFileSync(path, "utf8"));
		const ok = isObject(job) && typeof job.id === "string" && typeof job.createdAt === "string" && Array.isArray(job.steps) && job.steps.every(isObject);
		return ok ? (job as unknown as Job) : undefined;
	} catch {
		// Counted by the caller as "skipped", not hidden: the output says how many files were unreadable.
		return undefined;
	}
}

function statOf(path: string): Stats | undefined {
	try {
		return lstatSync(path);
	} catch {
		return undefined;
	}
}

// folderKey: a job saved as `C:\Work\App` is the same repo as `--repo c:/work/app` on Windows.
const sameRepo = (j: Job, folder: string): boolean => {
	const root: unknown = j.baseRepo ?? j.repo;
	return typeof root === "string" && folderKey(root) === folderKey(folder);
};
const matches = (j: Job, o: RetroOptions): boolean => (!o.repo || sameRepo(j, o.repo)) && (!o.since || new Date(j.createdAt) >= o.since);

/**
 * The jobs `--since`, `--jobs` and `--repo` pick, oldest first, and how many files were skipped (not JSON, empty, `null`, a folder,
 * no `steps` or `createdAt`, over MAX_JOB_FILE). Newest file first, one file at a time, and it stops at `--jobs`: it never holds more than it keeps.
 */
export function readJobs(dir: string, o: RetroOptions): { jobs: Job[]; skipped: number } {
	const files = readdirSync(dir)
		.filter((f) => f.endsWith(".json"))
		.map((name) => ({ path: join(dir, name), name, stat: statOf(join(dir, name)) }))
		.sort((a, b) => (b.stat?.mtimeMs ?? 0) - (a.stat?.mtimeMs ?? 0) || b.name.localeCompare(a.name));
	const jobs: Job[] = [];
	let skipped = 0;
	for (const f of files) {
		if (o.jobs !== undefined && jobs.length >= o.jobs) break;
		const job = f.stat?.isFile() && f.stat.size <= MAX_JOB_FILE ? readJob(f.path) : undefined;
		if (!job) skipped++;
		else if (matches(job, o)) jobs.push(job);
	}
	return { jobs: jobs.sort((a, b) => a.createdAt.localeCompare(b.createdAt)), skipped };
}
