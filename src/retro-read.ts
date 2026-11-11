import { lstatSync, readdirSync, readFileSync, type Stats } from "node:fs";
import { join } from "node:path";
import type { RetroOptions } from "./retro.ts";
import { folderKey } from "./run-options.ts";
import type { Job } from "./types.ts";

/** A job file over this size is skipped unread: a real job record is far smaller, and one huge file must not take the command down. */
export const MAX_JOB_FILE = 5 * 1024 * 1024;

/** The shape of a job id (src/store.ts): it reaches an issue body, so nothing else is accepted. */
const JOB_ID = /^j\d{12}[a-z0-9]{4}$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;
const createdMs = (j: Pick<Job, "createdAt">): number => Date.parse(j.createdAt);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function readJob(path: string): Job | undefined {
	try {
		const job: unknown = JSON.parse(readFileSync(path, "utf8"));
		const ok = isObject(job) && typeof job.id === "string" && JOB_ID.test(job.id) && typeof job.createdAt === "string" && ISO_DAY.test(job.createdAt) && !Number.isNaN(Date.parse(job.createdAt)) && Array.isArray(job.steps) && job.steps.every(isObject);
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
 * no `steps`, an id that is no job id, a `createdAt` that is no date, over MAX_JOB_FILE). A missing folder is no jobs: retro only reads,
 * it never creates it. `--jobs` keeps the newest by `createdAt`. Files are read newest-modified first, one at a time, and it stops when
 * the next file is older (by mtime) than the Nth newest `createdAt` kept: a file is never changed before it was created, so none after
 * it can be newer. It never holds more than it keeps. shortcut: a job file copied with an old mtime can be missed; upgrade: read them all.
 */
export function readJobs(dir: string, o: RetroOptions): { jobs: Job[]; skipped: number } {
	let names: string[] = [];
	try {
		names = readdirSync(dir);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
	}
	const files = names
		.filter((f) => f.endsWith(".json"))
		.map((name) => ({ path: join(dir, name), name, stat: statOf(join(dir, name)) }))
		.sort((a, b) => (b.stat?.mtimeMs ?? 0) - (a.stat?.mtimeMs ?? 0) || b.name.localeCompare(a.name));
	const newestFirst = (a: Job, b: Job): number => createdMs(b) - createdMs(a);
	let jobs: Job[] = []; // with --jobs: newest createdAt first, at most N (the stop above reads the Nth); without: in file order until the end
	let skipped = 0;
	for (const f of files) {
		if (o.jobs !== undefined && jobs.length >= o.jobs && (f.stat?.mtimeMs ?? 0) < createdMs(jobs[o.jobs - 1])) break;
		const job = f.stat?.isFile() && f.stat.size <= MAX_JOB_FILE ? readJob(f.path) : undefined;
		if (!job) skipped++;
		else if (matches(job, o)) {
			jobs.push(job);
			if (o.jobs !== undefined) jobs = jobs.sort(newestFirst).slice(0, o.jobs);
		}
	}
	return { jobs: jobs.sort(newestFirst).reverse(), skipped };
}
