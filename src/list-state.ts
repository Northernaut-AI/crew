/**
 * The saved state of list runs (#96, ADR 0012): one JSON file per run in `<CREW_HOME>/lists/`. Apart from src/list-run.ts, which
 * drives a run, so the job flow can ask whether a run is running without loading the driver.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { lockHolder, withJobLock } from "./job-lock.ts";
import type { PickMode } from "./types.ts";

export const LIST_ID = /^l\d{12}[a-z0-9]{4}$/;

export interface ListEntry {
	number: number;
	/** The issue's text when the person picked it: the task is built from this, and a change pauses the run. */
	title: string;
	body: string;
	/** The run paused because the issue's text changed; a resume takes the new text. */
	edited?: true;
	/** merged: its PR merged. rejected: its PR closed with no merge. skipped: closed, taken, blocked, or a person chose Skip. */
	outcome?: "merged" | "rejected" | "skipped";
	note?: string;
	pr?: number;
	prUrl?: string;
	/** The branch crew opened the PR into: a PR moved to another base is not merged. */
	base?: string;
	/** The check names seen on the PR's head (`head`), and on the heads before it (`before`): a check seen before must pass again. */
	checks?: { head: string; names: string[]; before?: string[] };
	/** Fix checks and review fix jobs the run started on this PR. */
	fixes: number;
	/** Since when the run waits on this entry. */
	waitingSince?: string;
	/** The id of the latest change request crew started a review fix for. */
	reviewSeen?: number;
	/** Crew assigned the user to this issue for the run (#275): the run removes it when the issue is skipped, rejected or the run is cancelled. Never set when the user was assigned already. */
	assignedByCrew?: true;
	/** A cancelled job of this entry a person resumed past: the run no longer stops on it. */
	acked?: string;
}

export interface ListRun {
	id: string;
	repo: string;
	status: "running" | "paused" | "done" | "cancelled";
	note?: string;
	/** The pick mode of every job of the run (#381), from `--issues --pick-mode`: a resume of the run keeps it. Absent: each job's from Settings. */
	pickMode?: PickMode;
	/** ADR 0046: the picker decides the plan and review skips of every job of the run, from `--issues --pick-skips`: a resume of the run keeps it. */
	pickSkips?: boolean;
	/** The current issue; equal to `issues.length` when every issue is resolved. */
	index: number;
	issues: ListEntry[];
	errors?: number;
	/** A person dismissed the ended run (#138): the Board no longer shows it. Only crew writes it, from the panel or the CLI. */
	dismissed?: true;
	createdAt: string;
	updatedAt: string;
}

export const listsDir = (home: string) => join(home, "lists");
const file = (home: string, id: string) => {
	if (!LIST_ID.test(id)) throw new Error(`No list run ${id}`);
	return join(listsDir(home), `${id}.json`);
};

export function loadList(home: string, id: string): ListRun {
	if (!existsSync(file(home, id))) throw new Error(`No list run ${id}`);
	return JSON.parse(readFileSync(file(home, id), "utf8")) as ListRun;
}

export function saveList(home: string, run: ListRun): void {
	mkdirSync(listsDir(home), { recursive: true });
	run.updatedAt = new Date().toISOString();
	const tmp = `${file(home, run.id)}.tmp`;
	writeFileSync(tmp, JSON.stringify(run, null, 2));
	renameSync(tmp, file(home, run.id));
}

/** A folder's runs, newest first, each with the pid of the process that drives it now (`driver`), if any. */
export function listRuns(home: string, repo?: string): (ListRun & { driver?: number })[] {
	const dir = listsDir(home);
	if (!existsSync(dir)) return [];
	return readdirSync(dir).filter((f) => f.endsWith(".json") && LIST_ID.test(f.slice(0, -5))).flatMap((f) => {
		try {
			const run = JSON.parse(readFileSync(join(dir, f), "utf8")) as ListRun;
			const driver = lockHolder(dir, run.id);
			return !repo || run.repo === repo ? [{ ...run, ...(driver ? { driver } : {}) }] : [];
		} catch {
			return []; // half written: the next read has it
		}
	}).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Dismiss (#138, `crew board --list <run> --dismiss`): an ended run, done or cancelled, leaves the Board. Under the run's lock. */
export function dismissList(home: string, id: string): Promise<ListRun> {
	return withJobLock(listsDir(home), id, async () => {
		const run = loadList(home, id);
		if (run.status !== "done" && run.status !== "cancelled") throw new Error(`list run ${id} is ${run.status}: only a run that ended (done or cancelled) can be dismissed; cancel it first`);
		run.dismissed = true;
		saveList(home, run);
		return run;
	});
}

/**
 * Whether list run `id` is running now, read from `CREW_HOME` as the job store is. A job skips an approval for its run only then
 * (`maySkip`): a paused, skipped or cancelled run's job asks a person. A file that cannot be read counts as not running.
 */
export function listRunActive(id: string): boolean {
	try {
		return loadList(process.env.CREW_HOME ?? join(homedir(), ".crew"), id).status === "running";
	} catch {
		return false; // no run, or a bad id: the job asks a person, the safe side
	}
}
