/**
 * A list run (#96, ADR 0012): issues a person picked, in their order, fixed at the start, one at a time. Crew plans, pushes and
 * merges each with no person, unless a stop in src/list-stops.ts applies. The next issue starts only when the previous PR is
 * resolved (merged, or closed as rejected), and always from the latest base (#131).
 *
 *   start (no job) -> job runs -> done (PR open) -> PR checks, every LIST_POLL_MS:
 *     merged -> next issue; closed -> rejected, next issue; failing checks -> Fix checks job; changes requested -> review fix job;
 *     checks running, a review or protection pending -> wait (at most LIST_MAX_WAIT_MS); all green and no stop -> squash merge
 *   any job stop, a stop row, a cap, or LIST_MAX_ERRORS gh errors in a row -> paused, with a note; a person resumes, skips or cancels.
 *
 * State: `<CREW_HOME>/lists/<id>.json`. One process drives a run, holding `<lists>/<id>.lock` (src/job-lock.ts) for as long as it
 * runs, so a restart picks it up without a second driver. A run's jobs carry `listRun`, so a restart follows them instead of
 * starting new ones, and `withClaim` refuses a second job anyway. The board pass lock is taken only around each start.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BoardJobOptions, type GhBoard, holdsSlot, issueJob, runsAlone, startListIssue } from "./board.ts";
import { tier2Globs } from "./ci-checks.ts";
import { extensionArgs } from "./engine.ts";
import { readFixablePr, startFixJob } from "./fix-pr.ts";
import { readReviewFix } from "./fix-review.ts";
import type { Crew } from "./flow.ts";
import { isRunning } from "./flow-steps.ts";
import { cancelRequested, clearCancel, lockHolder, requestStop, withJobLock } from "./job-lock.ts";
import { behindBy, changesRequested, prFiles, readListPr } from "./list-pr.ts";
import { LIST_PAUSE_STATUSES, listMergeJobStop, listStopNote } from "./list-stops.ts";
import { type GhExec, mergePr, originRepo } from "./pr.ts";
import type { Store } from "./store.ts";
import type { Job } from "./types.ts";

/** How often a run looks at its PR while it waits. */
export const LIST_POLL_MS = 120_000;
/** Fix checks and review fix jobs a run starts on one PR, together, before it pauses. */
export const MAX_LIST_FIXES = 2;
/** How long a run waits on one PR (or for its issue to start) before it pauses. */
export const LIST_MAX_WAIT_MS = 24 * 3_600_000;
/** gh or git errors in a row before a run pauses. */
const LIST_MAX_ERRORS = 3;
const MAX_ISSUES = 20;
export const LIST_ID = /^l\d{12}[a-z0-9]{4}$/;

export interface ListEntry {
	number: number;
	title: string;
	/** merged: its PR merged. rejected: its PR closed with no merge. skipped: closed, taken, blocked, or a person chose Skip. */
	outcome?: "merged" | "rejected" | "skipped";
	note?: string;
	pr?: number;
	prUrl?: string;
	/** Fix checks and review fix jobs the run started on this PR. */
	fixes: number;
	/** Since when the run waits on this entry. */
	waitingSince?: string;
	/** The id of the latest change request crew started a review fix for. */
	reviewSeen?: number;
	/** A cancelled job of this entry a person resumed past: the run no longer stops on it. */
	acked?: string;
}

export interface ListRun {
	id: string;
	repo: string;
	status: "running" | "paused" | "done" | "cancelled";
	note?: string;
	/** The current issue; equal to `issues.length` when every issue is resolved. */
	index: number;
	issues: ListEntry[];
	errors?: number;
	createdAt: string;
	updatedAt: string;
}

export interface ListDeps {
	crew: Pick<Crew, "start" | "resume" | "reject">;
	store: Store;
	github: GhBoard;
	/** gh for PR reads and the merge, run from `cwd` (CREW_HOME, never the repo). */
	exec: GhExec;
	cwd: string;
	home: string;
	jobOptions: BoardJobOptions;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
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

/**
 * Checks and saves a new run; `driveList` runs it. Refuses with every reason at once: no permission gate, an empty, long or
 * repeated list, another running list in the folder, an issue that is closed, already has a job, or is blocked by an issue that
 * is not earlier in the list.
 */
export async function createList(d: ListDeps, repo: string, numbers: number[]): Promise<ListRun> {
	if (extensionArgs().length) throw new Error("a list run approves plans, pushes and merges with no person, so it needs the permission gate: not with crew-plain");
	if (!numbers.length || numbers.length > MAX_ISSUES) throw new Error(`a list run takes 1 to ${MAX_ISSUES} issues`);
	if (new Set(numbers).size !== numbers.length) throw new Error("an issue is in the list twice");
	const busy = listRuns(d.home, repo).find((r) => r.status === "running");
	if (busy) throw new Error(`list run ${busy.id} is running in this folder: cancel it or wait for it to end`);
	const reasons: string[] = [];
	const entries: ListEntry[] = [];
	for (const [i, n] of numbers.entries()) {
		const issue = await d.github.issue(repo, n);
		if (!issue) {
			reasons.push(`#${n} is closed, or not an issue of this repo`);
			continue;
		}
		const job = issueJob(d.store, repo, n);
		if (job) reasons.push(`#${n} already has job ${job.id} (${job.status})`);
		const outside = issue.blockers.filter((b) => b.open && !numbers.slice(0, i).includes(b.number)).map((b) => `#${b.number}`);
		if (outside.length) reasons.push(`#${n} is blocked by ${outside.join(", ")}, which ${outside.length === 1 ? "is" : "are"} not earlier in the list`);
		entries.push({ number: n, title: issue.title, fixes: 0 });
	}
	if (reasons.length) throw new Error(`cannot start the list: ${reasons.join("; ")}`);
	const now = new Date();
	const run: ListRun = { id: `l${now.toISOString().replace(/[-:T]/g, "").slice(0, 12)}${Math.random().toString(36).slice(2, 6).padEnd(4, "0")}`, repo, status: "running", index: 0, issues: entries, createdAt: now.toISOString(), updatedAt: now.toISOString() };
	saveList(d.home, run);
	return run;
}

/** The run's newest job for the entry: its issue job, or a fix job on its PR. A cancelled job a person resumed past does not count. */
export function currentJob(store: Store, run: ListRun, entry = run.issues[run.index]): Job | undefined {
	if (!entry) return undefined;
	return store.list().filter((j) => j.listRun === run.id && j.id !== entry.acked && ((j.issue === entry.number && !j.fixPr) || (entry.pr !== undefined && j.fixPr === entry.pr))).at(-1);
}

/**
 * Drives the run until it ends or pauses. `skip`: the current issue is left as it is, and the run goes on with the next. A paused
 * run resumes with fresh caps (fix jobs, wait). Throws when another process drives it.
 */
export async function driveList(d: ListDeps, id: string, action: "resume" | "skip" = "resume"): Promise<ListRun> {
	const dir = listsDir(d.home);
	return withJobLock(dir, id, async () => {
		const run = loadList(d.home, id);
		if (run.status === "done" || run.status === "cancelled") return run;
		const entry = run.issues[run.index];
		if (entry && action === "skip") {
			Object.assign(entry, { outcome: "skipped", note: "skipped by a person" });
			run.index++;
		} else if (entry && run.status === "paused") {
			const job = currentJob(d.store, run, entry);
			Object.assign(entry, { fixes: 0, note: undefined, ...(entry.waitingSince ? { waitingSince: new Date(now(d)).toISOString() } : {}), ...(job?.status === "cancelled" ? { acked: job.id } : {}) });
		}
		Object.assign(run, { status: "running", note: undefined, errors: 0 });
		saveList(d.home, run);
		for (;;) {
			if (cancelRequested(dir, id)) return finishCancel(d, run);
			let next: "again" | "wait";
			try {
				next = await tick(d, run);
				run.errors = 0;
			} catch (e) {
				run.errors = (run.errors ?? 0) + 1;
				const message = e instanceof Error ? e.message : String(e);
				if (run.errors >= LIST_MAX_ERRORS) next = pause(run, `${run.errors} errors in a row, the last: ${message}`);
				else [run.note, next] = [`error (${run.errors} of ${LIST_MAX_ERRORS}, trying again): ${message}`, "wait"];
			}
			saveList(d.home, run);
			if (run.status !== "running") return run;
			if (next === "wait") await nap(d, dir, id);
		}
	});
}

/**
 * Cancel: stops the current job (a reject), then the run. The issues not started stay as they are; an open PR stays open.
 * When another process drives the run, it is asked to stop and ends the run itself at its next check.
 */
export async function cancelList(d: ListDeps, id: string): Promise<ListRun> {
	const dir = listsDir(d.home);
	const run = loadList(d.home, id);
	if (run.status === "done" || run.status === "cancelled") return run;
	const stopped = requestStop(dir, id, 60_000); // asks the driver now, before the reject wakes it
	const job = currentJob(d.store, run);
	if (job && job.status !== "done" && job.status !== "cancelled") await d.crew.reject(job.id, `list run ${id} cancelled`);
	if (!(await stopped)) return { ...loadList(d.home, id), note: "asked the process that drives this run to stop: it ends the run at its next check" };
	return withJobLock(dir, id, async () => finishCancel(d, loadList(d.home, id)));
}

async function finishCancel(d: ListDeps, run: ListRun): Promise<ListRun> {
	const job = currentJob(d.store, run);
	if (job && job.status !== "done" && job.status !== "cancelled") await d.crew.reject(job.id, `list run ${run.id} cancelled`);
	if (run.status !== "done" && run.status !== "cancelled") Object.assign(run, { status: "cancelled", note: "cancelled by a person: the current job was stopped, the issues not started stay as they were" });
	saveList(d.home, run);
	clearCancel(listsDir(d.home), run.id);
	return run;
}

const now = (d: ListDeps) => (d.now ?? Date.now)();

/** Sleeps LIST_POLL_MS, waking early for a cancel. */
async function nap(d: ListDeps, dir: string, id: string): Promise<void> {
	if (d.sleep) return d.sleep(LIST_POLL_MS);
	for (let t = 0; t < LIST_POLL_MS && !cancelRequested(dir, id); t += 1000) await new Promise((r) => setTimeout(r, 1000));
}

function pause(run: ListRun, note: string): "again" {
	Object.assign(run, { status: "paused", note });
	return "again";
}

function skip(run: ListRun, entry: ListEntry, note: string): "again" {
	Object.assign(entry, { outcome: "skipped", note });
	run.index++;
	return "again";
}

/** Waits with a note; past LIST_MAX_WAIT_MS on this entry, pauses. */
function waited(d: ListDeps, run: ListRun, entry: ListEntry, why: string): "again" | "wait" {
	entry.note = why;
	entry.waitingSince ??= new Date(now(d)).toISOString();
	if (now(d) - Date.parse(entry.waitingSince) > LIST_MAX_WAIT_MS) return pause(run, `#${entry.number}: waited ${LIST_MAX_WAIT_MS / 3_600_000} hours: ${why}`);
	return "wait";
}

/** One step of the run. "again": look again now. "wait": look again after LIST_POLL_MS. */
async function tick(d: ListDeps, run: ListRun): Promise<"again" | "wait"> {
	const entry = run.issues[run.index];
	if (!entry) {
		const count = (o: ListEntry["outcome"]) => run.issues.filter((e) => e.outcome === o).length;
		Object.assign(run, { status: "done", note: `${count("merged")} merged, ${count("rejected")} rejected, ${count("skipped")} skipped` });
		return "again";
	}
	const job = currentJob(d.store, run, entry);
	if (job && job.status !== "done") {
		// A fix job that stopped does not hold the run once its PR is merged or closed.
		if (entry.pr === undefined || isRunning(job)) return followJob(d, run, entry, job);
		return (await openPr(d, run, entry)) ? followJob(d, run, entry, job) : "again";
	}
	if (entry.pr !== undefined) {
		const pr = await openPr(d, run, entry);
		return pr ? checkPr(d, run, entry, job, pr) : "again";
	}
	if (!job) return startNext(d, run, entry);
	const pr = Number(/\/pull\/(\d+)$/.exec(job.prUrl ?? "")?.[1]);
	if (!pr) return pause(run, `#${entry.number}: job ${job.id} is done, but crew saved no PR for it`);
	Object.assign(entry, { pr, prUrl: job.prUrl, note: undefined, waitingSince: new Date(now(d)).toISOString() });
	return "again";
}

/** A job of the run that is not done: one a crashed process left is resumed here; one waiting for a person pauses the run. */
async function followJob(d: ListDeps, run: ListRun, entry: ListEntry, job: Job): Promise<"again" | "wait"> {
	if (isRunning(job)) {
		if (lockHolder(d.store.dir, job.id)) return (entry.note = `job ${job.id} is ${job.status} in another crew process`), "wait";
		await d.crew.resume(job.id);
		return "again";
	}
	if (job.status === "cancelled") return pause(run, `#${entry.number}: job ${job.id} was cancelled. Resume starts ${entry.pr ? "again on the PR" : "a new job"}; Skip goes on with the next issue`);
	if (!LIST_PAUSE_STATUSES.includes(job.status)) throw new Error(`job ${job.id} has an unknown status ${job.status}`);
	return pause(run, `#${entry.number}: job ${job.id} is ${job.status}${job.note ? `: ${job.note}` : ""}`);
}

/** The entry's issue, as it is now: closed, taken or blocked skips it; a blocker merged earlier in this run waits for GitHub to close it. */
async function startNext(d: ListDeps, run: ListRun, entry: ListEntry): Promise<"again" | "wait"> {
	const n = entry.number;
	const issue = await d.github.issue(run.repo, n);
	if (!issue) return skip(run, entry, `#${n} was closed after the run started: skipped`);
	const other = issueJob(d.store, run.repo, n);
	if (other) return skip(run, entry, `#${n} got job ${other.id} outside this run: skipped`);
	const open = issue.blockers.filter((b) => b.open).map((b) => b.number);
	if (open.length) {
		const merged = new Set(run.issues.slice(0, run.index).filter((e) => e.outcome === "merged").map((e) => e.number));
		if (open.every((b) => merged.has(b))) return waited(d, run, entry, `blocked by ${open.map((b) => `#${b}`).join(", ")}, merged in this run: waiting for GitHub to close it`);
		return skip(run, entry, `#${n} is blocked by ${open.map((b) => `#${b}`).join(", ")}, not merged in this run: skipped`);
	}
	if (runsAlone(issue) && d.store.list().some((j) => (j.baseRepo ?? j.repo) === run.repo && holdsSlot(j))) return waited(d, run, entry, "risk:tier2 runs alone: waiting until no other job holds a slot");
	let started: Awaited<ReturnType<typeof startListIssue>>;
	try {
		started = await startListIssue(d.crew as Crew, d.store, d.github, run.repo, n, d.jobOptions, run.id);
	} catch (e) {
		const message = e instanceof Error ? e.message : String(e);
		if (/another crew board pass is running/.test(message)) return waited(d, run, entry, "a board pass is running in this folder: crew starts this issue after it");
		if (/already has a job|is not open|is blocked by/.test(message)) return skip(run, entry, `${message}: skipped`);
		throw e;
	}
	Object.assign(entry, { note: undefined, waitingSince: undefined });
	saveList(d.home, run); // the board shows the job during the hours it runs
	if (cancelRequested(listsDir(d.home), run.id)) return "again"; // the loop rejects the new job
	await started.job;
	entry.note = started.warnings.join("; ") || undefined;
	return "again";
}

type PrNow = Awaited<ReturnType<typeof readListPr>>;

/** The entry's PR while it is open. Merged or closed resolves the entry, and the run goes on with the next issue: undefined. */
async function openPr(d: ListDeps, run: ListRun, entry: ListEntry): Promise<PrNow | undefined> {
	const n = entry.pr!;
	const pr = await readListPr(await originRepo(run.repo, d.exec), n, d.exec, d.cwd);
	if (pr.state === "OPEN") return pr;
	Object.assign(entry, pr.state === "MERGED" ? { outcome: "merged", note: entry.note?.startsWith("crew merged") ? entry.note : `PR #${n} merged` } : { outcome: "rejected", note: `PR #${n} was closed without a merge: taken as rejected, not fixed` });
	run.index++;
	return undefined;
}

/** The entry's open PR: failing checks or a new change request start a fix job; else wait, or merge. */
async function checkPr(d: ListDeps, run: ListRun, entry: ListEntry, job: Job | undefined, pr: PrNow): Promise<"again" | "wait"> {
	const n = entry.pr!;
	const origin = await originRepo(run.repo, d.exec);
	if (pr.ci.state === "failing") return startFix(d, run, entry, pr.head, "checks");
	const reviews = await changesRequested(origin, n, d.exec, d.cwd, entry.reviewSeen);
	if (reviews.newest !== undefined) return startFix(d, run, entry, pr.head, "reviews", reviews.newest);
	if (pr.ci.state !== "passing") return waited(d, run, entry, pr.ci.state === "none" ? "no checks on the PR's head commit yet" : "checks running");
	if (reviews.standing) return waited(d, run, entry, "a reviewer still asks for changes: waiting for them to review crew's fix");
	if (pr.isDraft) return waited(d, run, entry, "the PR is a draft: waiting for a person to mark it ready");
	if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") return pause(run, `#${entry.number}: PR #${n} conflicts with ${pr.base}: a person resolves it, then resumes`);
	if (pr.mergeable === "UNKNOWN" || pr.mergeStateStatus === "UNKNOWN") return waited(d, run, entry, "GitHub is still checking whether the PR can merge");
	const behind = await behindBy(origin, pr.base, pr.head, d.exec, d.cwd);
	if (behind > 0) return pause(run, `#${entry.number}: PR #${n} is ${behind} commit${behind === 1 ? "" : "s"} behind ${pr.base}: a person updates or merges it, then resumes`);
	if (!job) throw new Error(`no job of this run for PR #${n}`);
	const stop = listMergeJobStop(job, pr.head) ?? listStopNote(await prFiles(origin, n, d.exec, d.cwd), tier2Globs(run.repo));
	if (stop) return pause(run, `#${entry.number}: crew does not merge PR #${n}: ${stop}`);
	if (pr.mergeStateStatus === "BLOCKED") return waited(d, run, entry, pr.reviewDecision === "REVIEW_REQUIRED" ? "branch protection requires a person's approval: crew cannot merge, waiting for that person" : "branch protection blocks the merge: waiting");
	if (!["CLEAN", "HAS_HOOKS"].includes(pr.mergeStateStatus)) return waited(d, run, entry, `GitHub says ${pr.mergeStateStatus}`);
	await mergePr(run.repo, n, pr.head, "squash", d.exec, d.cwd);
	entry.note = `crew merged PR #${n} (squash, ${pr.head.slice(0, 7)})`;
	return "again";
}

/** A Fix checks or review fix job on the entry's PR, with the run's skips, at the commit crew looked at. Past MAX_LIST_FIXES, pauses. */
async function startFix(d: ListDeps, run: ListRun, entry: ListEntry, head: string, kind: "checks" | "reviews", review?: number): Promise<"again"> {
	const n = entry.pr!;
	const what = kind === "checks" ? "failing checks" : "changes requested";
	if (entry.fixes >= MAX_LIST_FIXES) return pause(run, `#${entry.number}: PR #${n} has ${what} after ${MAX_LIST_FIXES} fix jobs: a person decides`);
	let fix: Awaited<ReturnType<typeof readFixablePr>>;
	try {
		fix = await (kind === "checks" ? readFixablePr : readReviewFix)(run.repo, n, d.exec, d.cwd, head);
	} catch (e) {
		return pause(run, `#${entry.number}: crew could not start a fix job for the ${what} on PR #${n}: ${e instanceof Error ? e.message : e}`);
	}
	Object.assign(entry, { fixes: entry.fixes + 1, note: `fix job for the ${what} on PR #${n}`, ...(review !== undefined ? { reviewSeen: review } : {}) });
	saveList(d.home, run); // counted before the start: a crash cannot start one more
	const opts = { worktree: true, fixBranch: fix.branch, fixSha: fix.sha, fixPr: n, ...(fix.comments ? { reviewComments: fix.comments, ...(fix.note ? { reviewNote: fix.note } : {}) } : {}), ...(d.jobOptions.noIssues ? { noIssues: true } : {}), listRun: run.id, skipPlanApproval: true, skipPushApproval: true };
	try {
		await startFixJob(d.store, d.home, run.repo, n, fix.branch, () => d.crew.start(fix.task, run.repo, opts)); // ends when the job stops
	} catch (e) {
		if (/already has a fix job/.test(e instanceof Error ? e.message : "")) return pause(run, `#${entry.number}: ${(e as Error).message}`);
		throw e;
	}
	return "again";
}
