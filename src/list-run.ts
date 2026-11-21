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
import { type BoardIssue, type BoardJobOptions, changedSince, type GhBoard, giveBack, holdsSlot, issueJob, runsAlone, startListIssue, type Seen } from "./board.ts";
import { storeCapReached } from "./budget.ts";
import { jobTier2Sources } from "./ci-checks.ts";
import { extensionArgs } from "./engine.ts";
import { readFixablePr, startFixJob } from "./fix-pr.ts";
import { readReviewFix } from "./fix-review.ts";
import type { Crew } from "./flow.ts";
import { isRunning } from "./flow-steps.ts";
import { askToStop, cancelRequested, clearCancel, lockHolder, requestStop, withJobLock } from "./job-lock.ts";
import { behindBy, changesRequested, defaultBranch, prFiles, readListPr } from "./list-pr.ts";
import { claimAll, releaseClaims, takenNote } from "./list-claims.ts";
import { type ListEntry, type ListRun, listRuns, listsDir, loadList, saveList } from "./list-state.ts";
import { type FileChange, LIST_PAUSE_STATUSES, listMergeJobStop, listPauseGoesOn, listStopNote } from "./list-stops.ts";
import { diffChanges, fetchOrigin } from "./git-base.ts";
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
	/** The PR's change in the main checkout, from the base on origin to its head: what GitHub's file list cannot say (gitlinks, binary files). */
	diff?: (repo: string, base: string, head: string) => Promise<FileChange[]>;
}

/** The base is fetched first; the head is the commit crew pushed from this checkout, and the PR is not behind its base. */
const localDiff = async (repo: string, base: string, head: string) => diffChanges(repo, (await fetchOrigin(repo, base)).sha, head);

/**
 * Checks and saves a new run; `driveList` runs it. Refuses with every reason at once: no permission gate, an empty, long or
 * repeated list, another running list in the folder, an issue that is closed, already has a job, or is blocked by an issue that
 * is not earlier in the list.
 */
export async function createList(d: ListDeps, repo: string, numbers: number[], seen: Seen = {}): Promise<ListRun> {
	if (extensionArgs().length) throw new Error("a list run approves plans, pushes and merges with no person, so it needs the permission gate: not with crew-plain");
	if (!numbers.length || numbers.length > MAX_ISSUES) throw new Error(`a list run takes 1 to ${MAX_ISSUES} issues`);
	if (new Set(numbers).size !== numbers.length) throw new Error("an issue is in the list twice");
	const busy = otherRun(d, repo);
	if (busy) throw new Error(`list run ${busy.id} is ${busy.status} in this folder: one list run at a time; cancel it or wait for it to end`);
	const reasons: string[] = [];
	const entries: ListEntry[] = [];
	const read: BoardIssue[] = [];
	for (const [i, n] of numbers.entries()) {
		const issue = await d.github.issue(repo, n);
		if (!issue) {
			reasons.push(`#${n} is closed, or not an issue of this repo`);
			continue;
		}
		const job = issueJob(d.store, repo, n);
		if (job) reasons.push(`#${n} already has job ${job.id} (${job.status})`);
		const changed = changedSince(issue, seen[n]);
		if (changed) reasons.push(changed);
		const outside = issue.blockers.filter((b) => b.open && !numbers.slice(0, i).includes(b.number)).map((b) => `#${b.number}`);
		if (outside.length) reasons.push(`#${n} is blocked by ${outside.join(", ")}, which ${outside.length === 1 ? "is" : "are"} not earlier in the list`);
		read.push(issue);
		entries.push({ number: n, title: issue.title, body: issue.body, fixes: 0 }); // the text the person read
	}
	if (reasons.length) throw new Error(`cannot start the list: ${reasons.join("; ")}`);
	const now = new Date();
	const run: ListRun = { id: `l${now.toISOString().replace(/[-:T]/g, "").slice(0, 12)}${Math.random().toString(36).slice(2, 6).padEnd(4, "0")}`, repo, status: "running", index: 0, issues: entries, createdAt: now.toISOString(), updatedAt: now.toISOString(), ...(d.jobOptions.pickMode ? { pickMode: d.jobOptions.pickMode } : {}), ...(d.jobOptions.pickSkips ? { pickSkips: true } : {}) };
	saveList(d.home, run);
	await claimAll(d, run, read, () => saveList(d.home, run)); // #275: every picked issue is the user's from the start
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
export async function driveList(d: ListDeps, id: string, action: "resume" | "skip" = "resume", seen: Seen = {}): Promise<ListRun> {
	const dir = listsDir(d.home);
	return withJobLock(dir, id, async () => {
		const run = loadList(d.home, id);
		if (run.status === "done" || run.status === "cancelled") return run;
		const busy = otherRun(d, run.repo, id);
		if (busy) throw new Error(`list run ${busy.id} is ${busy.status} in this folder: one list run at a time; cancel it first`);
		const entry = run.issues[run.index];
		const skipEntry = async (e: ListEntry, note: string) => void (await dropSkips(d, currentJob(d.store, run, e)), Object.assign(e, { outcome: "skipped", note }), run.index++);
		if (entry && action === "skip") await skipEntry(entry, "skipped by a person");
		else if (entry && run.status === "paused") {
			if (entry.edited) await takeText(d, run, entry, seen[entry.number]);
			const job = currentJob(d.store, run, entry);
			Object.assign(entry, { fixes: 0, note: undefined, ...(entry.waitingSince ? { waitingSince: new Date(now(d)).toISOString() } : {}), ...(job?.status === "cancelled" ? { acked: job.id } : {}) });
		}
		Object.assign(run, { status: "running", note: undefined, errors: 0 });
		saveList(d.home, run);
		for (;;) {
			if (cancelAsked(d, id)) return finishCancel(d, run);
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
			await releaseClaims(d, run);
			saveList(d.home, run);
			if (run.status === "paused" && run.issues[run.index] && listPauseGoesOn(d.home, run.note)) { await skipEntry(run.issues[run.index], `skipped with no person (listRun is off in the list of stops): ${run.note}`); Object.assign(run, { status: "running", note: undefined }); saveList(d.home, run); continue; }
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

/** A cancel request, or a run file another process marked cancelled: re-read, never the copy in memory (#138). */
const cancelAsked = (d: ListDeps, id: string) => cancelRequested(listsDir(d.home), id) || loadList(d.home, id).status === "cancelled";

/**
 * Ends a cancelled run: rejects its current job, then marks the run cancelled. Only the process that holds the run's lock runs it:
 * the driver, or `cancelList` once the driver let go (its wait is the guard, #138), so no other process is creating a job then.
 */
async function finishCancel(d: ListDeps, run: ListRun): Promise<ListRun> {
	const job = currentJob(d.store, run);
	if (job && job.status !== "done" && job.status !== "cancelled") await d.crew.reject(job.id, `list run ${run.id} cancelled`);
	if (run.status !== "done" && run.status !== "cancelled") Object.assign(run, { status: "cancelled", note: "cancelled by a person: the current job was stopped, the issues not started stay as they were" });
	await releaseClaims(d, run);
	saveList(d.home, run);
	await dropSkips(d, currentJob(d.store, run), true);
	clearCancel(listsDir(d.home), run.id);
	return run;
}

const now = (d: ListDeps) => (d.now ?? Date.now)();

/** Another list run in the folder that is running or paused: one list run at a time per folder. */
const otherRun = (d: ListDeps, repo: string, id?: string) => listRuns(d.home, repo).find((r) => r.id !== id && (r.status === "running" || r.status === "paused"));

/**
 * A job the run leaves behind (Skip, Cancel) loses the run's skips: a person approves whatever it does next. `cancelled`: the run
 * is cancelled, so `maySkip` already refuses the skips; a job another process still holds (it stops after the reject) is fine.
 */
async function dropSkips(d: ListDeps, job: Job | undefined, cancelled = false): Promise<void> {
	if (!job || job.status === "done" || (!job.skipPlanApproval && !job.skipPushApproval)) return;
	await withJobLock(d.store.dir, job.id, async () => {
		const saved = d.store.load(job.id);
		delete saved.skipPlanApproval;
		delete saved.skipPushApproval;
		d.store.save(saved);
	}).catch((e: Error) => {
		if (!(cancelled && /is being run by another crew process/.test(e.message))) throw e;
	});
}

/** A person resumed after an edit: the issue's text now is what the run works from, if it is what they saw. A closed issue is skipped by the next step. */
async function takeText(d: ListDeps, run: ListRun, entry: ListEntry, seen: string | undefined): Promise<void> {
	const issue = await d.github.issue(run.repo, entry.number);
	const changed = issue && changedSince(issue, seen);
	if (changed) throw new Error(`the run stays paused: ${changed}, then Resume`);
	if (issue) Object.assign(entry, { title: issue.title, body: issue.body });
	delete entry.edited;
}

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
	if (entry.outcome === "skipped") return skip(run, entry, entry.note ?? "skipped"); // skipped when the run claimed its issues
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
	if (job.proposalUrl) return skip(run, entry, `#${entry.number}: a person accepted job ${job.id}'s proposal and it is on the issue (${job.proposalUrl}): skipped`); // #137
	const pr = Number(/\/pull\/(\d+)$/.exec(job.prUrl ?? "")?.[1]);
	if (!pr) return pause(run, `#${entry.number}: job ${job.id} is done, but crew saved no PR for it`);
	const base = job.prBase ?? (await defaultBranch(await originRepo(run.repo, d.exec), d.exec, d.cwd));
	Object.assign(entry, { pr, prUrl: job.prUrl, base, note: undefined, waitingSince: new Date(now(d)).toISOString() });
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
	if (issue.title !== entry.title || issue.body !== entry.body) return (entry.edited = true), pause(run, `#${n} was edited since you picked it: read it again, then Resume takes the new text, or Skip`);
	const other = issueJob(d.store, run.repo, n);
	if (other) return skip(run, entry, `#${n} got job ${other.id} outside this run: skipped`);
	const taken = await takenNote(d.github, run.repo, issue);
	if (taken) return skip(run, entry, taken);
	const open = issue.blockers.filter((b) => b.open).map((b) => b.number);
	if (open.length) {
		const merged = new Set(run.issues.slice(0, run.index).filter((e) => e.outcome === "merged").map((e) => e.number));
		if (open.every((b) => merged.has(b))) return waited(d, run, entry, `blocked by ${open.map((b) => `#${b}`).join(", ")}, merged in this run: waiting for GitHub to close it`);
		return skip(run, entry, `#${n} is blocked by ${open.map((b) => `#${b}`).join(", ")}, not merged in this run: skipped`);
	}
	if (runsAlone(issue) && d.store.list().some((j) => (j.baseRepo ?? j.repo) === run.repo && holdsSlot(j))) return waited(d, run, entry, "risk:tier2 runs alone: waiting until no other job holds a slot");
	if (cancelAsked(d, run.id)) return finishCancel(d, run).then(() => "again"); // before the start: no job at all (#138)
	let started: Awaited<ReturnType<typeof startListIssue>>;
	try {
		started = await startListIssue(d.crew as Crew, d.store, d.github, run.repo, n, { ...d.jobOptions, ...(run.pickMode ? { pickMode: run.pickMode } : {}), ...(run.pickSkips ? { pickSkips: true } : {}) }, run.id, { title: entry.title, body: entry.body });
	} catch (e) {
		const message = e instanceof Error ? e.message : String(e);
		if (/another crew board pass is running/.test(message)) return waited(d, run, entry, "a board pass is running in this folder: crew starts this issue after it");
		if (/spending cap for all jobs is reached/.test(message)) return pause(run, `#${n}: ${message}. Resume once the spend is under the cap (raise it, or wait for the next window)`);
		if (/already has a job|is not open|is blocked by|could not be assigned to you/.test(message)) return skip(run, entry, `${message}: skipped`);
		throw e;
	}
	// #138: a cancel that came while the job was being created. The job runs in this process, where a reject cannot stop it
	// (requestStop waits only for another process): it is asked to stop and waited for, so the driver never outlives a cancelled run.
	if (cancelAsked(d, run.id)) {
		const job = currentJob(d.store, run, entry);
		if (job) askToStop(d.store.dir, job.id);
		// Settled, not awaited: a start that threw still ends the run and gives the issue back; its error goes in the note.
		const failed = await started.job.then(() => undefined, (e: unknown) => `the job's start failed: ${e instanceof Error ? e.message : e}`);
		if (job) clearCancel(d.store.dir, job.id); // the request must not stop a later run of this job
		await finishCancel(d, run); // rejects the stopped job, then ends the run
		const warnings = failed ? [failed] : [];
		// The start set the issue In Progress, and its own give-back saw no cancelled job: as a reject during a start does.
		if (job) await giveBack(d.github, d.store, run.repo, issue, d.store.load(job.id), (i, s) => d.github.setStatus(run.repo, i.url, s).catch((e: Error) => warnings.push(`#${n}: board status not set to ${s} (${e.message})`)), warnings);
		entry.note = warnings.join("; ") || undefined;
		return "again";
	}
	Object.assign(entry, { note: undefined, waitingSince: undefined });
	saveList(d.home, run); // the board shows the job during the hours it runs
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
	if (!job) throw new Error(`no job of this run for PR #${n}`);
	seeChecks(entry, pr);
	// Before any fix job: a fix job reviews only its own change, so it would carry someone else's commit into the merge.
	if (pr.head !== job.pushedSha) return pause(run, `#${entry.number}: PR #${n}'s head ${pr.head.slice(0, 7)} is not the commit crew pushed (${job.pushedSha?.slice(0, 7) ?? "none"}): someone pushed to it. A person reads that commit, then merges the PR or skips the issue`);
	if (entry.base && pr.base !== entry.base) return pause(run, `#${entry.number}: PR #${n} now goes into ${pr.base}, not ${entry.base} where crew opened it: a person decides`);
	if (pr.ci.state === "failing") return startFix(d, run, entry, pr.head, "checks");
	const reviews = await changesRequested(origin, n, d.exec, d.cwd, entry.reviewSeen);
	if (reviews.newest !== undefined) return startFix(d, run, entry, pr.head, "reviews", reviews.newest);
	if (pr.ci.state !== "passing") return waited(d, run, entry, pr.ci.state === "none" ? "no checks on the PR's head commit yet" : "checks running");
	if (!pr.succeeded.length) return pause(run, `#${entry.number}: no check succeeded on PR #${n}'s head, they were skipped or neutral: nothing tested this code, a person decides`);
	const late = (entry.checks?.before ?? []).filter((c) => !pr.succeeded.includes(c));
	if (late.length) return waited(d, run, entry, `checks seen on an earlier head have not passed on this one yet: ${late.join(", ")}`);
	if (reviews.standing) return waited(d, run, entry, "a reviewer still asks for changes: waiting for them to review crew's fix");
	if (pr.isDraft) return waited(d, run, entry, "the PR is a draft: waiting for a person to mark it ready");
	if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") return pause(run, `#${entry.number}: PR #${n} conflicts with ${pr.base}: a person resolves it, then resumes`);
	if (pr.mergeable === "UNKNOWN" || pr.mergeStateStatus === "UNKNOWN") return waited(d, run, entry, "GitHub is still checking whether the PR can merge");
	const behind = await behindBy(origin, pr.base, pr.head, d.exec, d.cwd);
	if (behind > 0) return pause(run, `#${entry.number}: PR #${n} is ${behind} commit${behind === 1 ? "" : "s"} behind ${pr.base}: a person updates or merges it, then resumes`);
	// GitHub's list is what merges; the local diff adds gitlinks and binary files. Removed lines come from the local diff alone.
	const files = [...(await prFiles(origin, n, d.exec, d.cwd)).map((f) => ({ ...f, removed: 0 })), ...(await (d.diff ?? localDiff)(run.repo, pr.base, pr.head))];
	const stop = listMergeJobStop(job, pr.head) ?? listStopNote(files, jobTier2Sources(job, d.home));
	if (stop) return pause(run, `#${entry.number}: crew does not merge PR #${n}: ${stop}`);
	if (pr.mergeStateStatus === "BLOCKED") return waited(d, run, entry, pr.reviewDecision === "REVIEW_REQUIRED" ? "branch protection requires a person's approval: crew cannot merge, waiting for that person" : "branch protection blocks the merge: waiting");
	if (!["CLEAN", "HAS_HOOKS"].includes(pr.mergeStateStatus)) return waited(d, run, entry, `GitHub says ${pr.mergeStateStatus}`);
	await mergePr(run.repo, n, pr.head, "squash", d.exec, d.cwd);
	entry.note = `crew merged PR #${n} (squash, ${pr.head.slice(0, 7)})`;
	return "again";
}

/** Keeps the names of the checks seen on each head of the PR, so a check that registers late on a new head is waited for. */
function seeChecks(entry: ListEntry, pr: PrNow): void {
	const names = pr.ci.checks.map((c) => c.name);
	const seen = entry.checks;
	entry.checks = seen?.head === pr.head ? { ...seen, names: [...new Set([...seen.names, ...names])] } : { head: pr.head, names, ...(seen ? { before: [...new Set([...(seen.before ?? []), ...seen.names])] } : {}) };
}

/** A Fix checks or review fix job on the entry's PR, with the run's skips, at the commit crew looked at. Past MAX_LIST_FIXES, pauses. */
async function startFix(d: ListDeps, run: ListRun, entry: ListEntry, head: string, kind: "checks" | "reviews", review?: number): Promise<"again"> {
	const n = entry.pr!;
	const what = kind === "checks" ? "failing checks" : "changes requested";
	if (entry.fixes >= MAX_LIST_FIXES) return pause(run, `#${entry.number}: PR #${n} has ${what} after ${MAX_LIST_FIXES} fix jobs: a person decides`);
	const capped = storeCapReached(d.store); // crew's spending cap (#112): before the fix counter goes up
	if (capped) return pause(run, `#${entry.number}: no new fix job for the ${what} on PR #${n}: ${capped}. Resume once the spend is under the cap (raise it, or wait for the next window)`);
	let fix: Awaited<ReturnType<typeof readFixablePr>>;
	try {
		fix = await (kind === "checks" ? readFixablePr : readReviewFix)(run.repo, n, d.exec, d.cwd, head);
	} catch (e) {
		return pause(run, `#${entry.number}: crew could not start a fix job for the ${what} on PR #${n}: ${e instanceof Error ? e.message : e}`);
	}
	Object.assign(entry, { fixes: entry.fixes + 1, note: `fix job for the ${what} on PR #${n}`, ...(review !== undefined ? { reviewSeen: review } : {}) });
	saveList(d.home, run); // counted before the start: a crash cannot start one more
	const opts = { worktree: true, fixBranch: fix.branch, fixSha: fix.sha, fixPr: n, ...(fix.comments ? { reviewComments: fix.comments, ...(fix.note ? { reviewNote: fix.note } : {}) } : {}), ...(d.jobOptions.noIssues ? { noIssues: true } : {}), ...(run.pickMode ? { pickMode: run.pickMode } : {}), listRun: run.id, skipPlanApproval: true, skipPushApproval: true };
	try {
		await startFixJob(d.store, d.home, run.repo, n, fix.branch, () => d.crew.start(fix.task, run.repo, opts)); // ends when the job stops
	} catch (e) {
		if (/already has a fix job/.test(e instanceof Error ? e.message : "")) return pause(run, `#${entry.number}: ${(e as Error).message}`);
		throw e;
	}
	return "again";
}
