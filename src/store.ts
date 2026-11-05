import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Job, JobStatus } from "./types.ts";

/** Stopped, with no decision waiting on a human to approve. Kept equal to `DELETABLE` in src/panel/ui/render.js by a test. */
export const DELETABLE: JobStatus[] = ["done", "cancelled", "proposal", "ready", "failed", "over_budget"];

/** The logbook: one JSON file per job, written atomically after every change. */
export class Store {
	readonly dir: string;

	constructor(dir = process.env.CREW_HOME ?? join(homedir(), ".crew")) {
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
		return JSON.parse(readFileSync(file, "utf8")) as Job;
	}

	/** Removes the job file only. Its worktree and branch stay: `crew board` cleans those. */
	remove(id: string): Job {
		const job = this.load(id);
		if (!DELETABLE.includes(job.status)) throw new Error(`Job ${id} is ${job.status}; only a stopped job can be deleted (reject it first)`);
		rmSync(join(this.dir, `${id}.json`));
		return job;
	}

	list(): Job[] {
		return readdirSync(this.dir)
			.filter((f) => f.endsWith(".json"))
			.map((f) => JSON.parse(readFileSync(join(this.dir, f), "utf8")) as Job)
			.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	}
}

export function newJobId(now = new Date()): string {
	const stamp = now.toISOString().replace(/[-:T]/g, "").slice(0, 12);
	return `j${stamp}${Math.random().toString(36).slice(2, 6)}`;
}
