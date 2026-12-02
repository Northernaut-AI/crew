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
import { type BoardIssue, type BoardJobOptions, changedSince, type GhBoard, giveBack, heldNote, holdsSlot, issueJob, runsAlone, startListIssue, type Seen } from "./board.ts";
import { strangerNote } from "./board-start.ts";
import { extensionArgs } from "./engine.ts";
import type { Crew } from "./flow.ts";
import { isRunning } from "./flow-steps.ts";
import { askToStop, cancelRequested, clearCancel, lockHolder, requestStop, withJobLock } from "./job-lock.ts";
import { defaultBranch } from "./list-pr.ts";
import { claimAll, releaseClaims, takenNote } from "./list-claims.ts";
import { type ListEntry, type ListRun, listRuns, listsDir, loadList, saveList } from "./list-state.ts";
import { type FileChange, LIST_PAUSE_STATUSES, listPauseGoesOn } from "./list-stops.ts";
import { type GhExec, originRepo } from "./pr.ts";
import { checkPr, now, openPr, pause, waited } from "./list-follow.ts";

export { LIST_MAX_WAIT_MS, MAX_LIST_FIXES } from "./list-follow.ts";
import type { Store } from "./store.ts";
import type { Job } from "./types.ts";

/** How often a run looks at its PR while it waits. */
export const LIST_POLL_MS = 120_000;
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
		const held = heldNote(issue);
		if (held) reasons.push(held);
		const stranger = strangerNote(issue); // #446: refused before claimAll assigns it
		if (stranger) reasons.push(stranger);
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

function skip(run: ListRun, entry: ListEntry, note: string): "again" {
	Object.assign(entry, { outcome: "skipped", note });
	run.index++;
	return "again";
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
	const held = heldNote(issue);
	if (held) return skip(run, entry, `${held}: skipped`);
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
		if (/already has a job|is not open|is blocked by|could not be assigned to you|without write access to the repo/.test(message)) return skip(run, entry, `${message}: skipped`);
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
