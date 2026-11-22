import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Job, JobStatus } from "./types.ts";

/** Stopped, with no decision waiting on a human to approve. Kept equal to `DELETABLE` in src/panel/ui/render.js by a test. */
export const DELETABLE: JobStatus[] = ["done", "cancelled", "proposal", "ready", "failed", "over_budget"];

const JOB_ID = /^j\d{12}[a-z0-9]{4}$/;

/**
 * A job gives its issue back when it is rejected (cancelled), or when a person accepted its proposal (#137): the proposal is on the
 * issue, and a person starts the next job by hand. Kept equal to `givesBack` in src/panel/ui/render.js by a test.
 */
export const givesBack = (job: Pick<Job, "status" | "proposalUrl">): boolean => job.status === "cancelled" || !!job.proposalUrl;

/**
 * A job file is the only record that a board issue is taken (#79): deleting a done, failed or over-budget job that holds one
 * would let the next board pass start a second job and a second PR for it. A job that gave it back (`givesBack`) does not hold it.
 */
/**
 * Other people wrote the issue this job works from: a board or issue job (#90). Not an issue crew opened for your own New job task
 * after the duplicate check (`issueOpened`, #114), nor one you wrote yourself (`issueByOwner`, ADR 0034): that job is yours, and every
 * check that trusts your own job trusts it (#317).
 */
export const fromOthersIssue = (job: Pick<Job, "issue" | "issueOpened" | "issueByOwner">): boolean => job.issue !== undefined && !job.issueOpened && !job.issueByOwner;

export const holdsIssue = (job: Pick<Job, "issue" | "ci" | "status" | "proposalUrl">): boolean => (job.issue !== undefined || !!job.ci?.issue) && !givesBack(job);

/** crew's home: `$CREW_HOME`, else `~/.crew`. */
export const crewHome = (): string => process.env.CREW_HOME ?? join(homedir(), ".crew");

/** The logbook: one JSON file per job, written atomically after every change. */
export class Store {
	readonly dir: string;

	constructor(dir = crewHome()) {
		this.dir = join(dir, "jobs");
		mkdirSync(this.dir, { recursive: true });
	}

	save(job: Job): void {
		job.updatedAt = new Date().toISOString();
		const file = join(this.dir, `${job.id}.json`);
		const tmp = `${file}.tmp`;
		writeFileSync(tmp, JSON.stringify(job, null, 2));
		renameSync(tmp, file);
	}

	load(id: string): Job {
		const file = join(this.dir, `${id}.json`);
		if (!existsSync(file)) throw new Error(`No job ${id}`);
		return readJob(file);
	}

	/** Removes the job file only. The CLI removes its worktree first; its branch stays. */
	remove(id: string): Job {
		// The id is part of a file path: `../x` would reach a file outside the jobs folder.
		if (!JOB_ID.test(id)) throw new Error(`No job ${id}`);
		const job = this.load(id);
		if (!DELETABLE.includes(job.status)) throw new Error(`Job ${id} is ${job.status}; only a stopped job can be deleted (reject it first)`);
		if (holdsIssue(job)) throw new Error(`Job ${id} holds issue #${job.issue ?? job.ci?.issue}; reject it first, so crew gives the issue back and a board pass does not start it twice`);
		rmSync(join(this.dir, `${id}.json`));
		rmSync(join(this.dir, id), { recursive: true, force: true }); // the job's gate log folder (src/gate-log.ts)
		return job;
	}

	list(): Job[] {
		return readdirSync(this.dir)
			.filter((f) => f.endsWith(".json"))
			.map((f) => readJob(join(this.dir, f)))
			.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	}
}

/**
 * One job file, with the fields every caller reads checked (#420): `id`, `status` and `createdAt` strings and a `steps` list. A bad file
 * throws one error that names it. It is not skipped: a job file is the only record that a board issue is taken (#79), so a job that
 * `list()` left out could start a second job for its issue.
 */
export function readJob(file: string): Job {
	let job: unknown;
	try {
		job = JSON.parse(readFileSync(file, "utf8"));
	} catch (e) {
		throw new Error(`crew cannot read the job file ${file}: ${e instanceof Error ? e.message : String(e)}. Fix it, or move it out of the jobs folder.`);
	}
	const j = (typeof job === "object" && job !== null ? job : {}) as Record<string, unknown>;
	const bad = [...(["id", "status", "createdAt"] as const).filter((k) => typeof j[k] !== "string"), ...(Array.isArray(j.steps) ? [] : ["steps"])];
	if (bad.length) throw new Error(`the job file ${file} is not a crew job: no ${bad.join(", ")}. Fix it, or move it out of the jobs folder.`);
	return job as Job;
}

export function newJobId(now = new Date()): string {
	const stamp = now.toISOString().replace(/[-:T]/g, "").slice(0, 12);
	return `j${stamp}${Math.random().toString(36).slice(2, 6)}`;
}
