import { afterSyncStop } from "./base-sync.ts";
import { recordCall, stopCallText, waitingCall } from "./calls.ts";
export { filedCall } from "./calls.ts";
import { jobTier2Globs, tier2Hits } from "./ci-checks.ts";
import { type EnvReader, jobRepo, precedentsFor, recordOutcome } from "./decisions.ts";
import { extensionArgs } from "./engine.ts";
import { PUSH_GUARD_GLOBS } from "./list-stops.ts";
import { autoAnswerFor, readSettings } from "./settings.ts";
import { closeOnStop } from "./auto-merge.ts";
import type { Actions, AutoCause, Job, Step } from "./types.ts";

/**
 * The layers before a person (#208, #179, ADR 0023), the parts that need no model: whether they apply to a job, the log of what crew
 * answered (the job page and the summary show it), the person's precedents for a step, and one automatic first answer per cause before a
 * job stops for a person. Each answer that runs a step counts toward the caps: the dispatcher checks them before every step.
 */

/**
 * The layers apply: `autoAnswer` (settings.json, the folder's own value first; absent: on) and a permission gate (a plain run, or a job
 * started with none, has nothing that checks a step). The automatic first answers that grant no command (#179) need only this.
 */
export function autoAnswerOn(home: string, job: Pick<Job, "plain" | "repo" | "baseRepo">): boolean {
	return !job.plain && !extensionArgs().length && autoAnswerFor(readSettings(home), jobRepo(job));
}

/** Precedents (#180): the person's own grants for their own repo. Never a CI job (no person) or a fix job (it runs someone else's PR). */
export const precedentsApply = (home: string, job: Pick<Job, "ci" | "pushTo" | "plain" | "repo" | "baseRepo">): boolean => !job.ci && !job.pushTo && autoAnswerOn(home, job);

/** The judge (#208): never for work other people chose: a CI job, a fix job, or a board or issue job (the judge would read a stranger's text). */
export const judgeApplies = (home: string, job: Pick<Job, "ci" | "pushTo" | "issue" | "plain" | "repo" | "baseRepo">): boolean => job.issue === undefined && precedentsApply(home, job);

/** One line in the job's log of answers. `call`: it also goes into the summary of calls that can wait (#182). */
export function logAnswer(home: string, job: Job, kind: "precedent" | "judge" | "auto", text: string, cause?: AutoCause, call = false): void {
	(job.answers ??= []).push({ kind, ...(cause ? { cause } : {}), round: job.round, time: new Date().toISOString(), text });
	if (call) recordCall(home, job, kind === "auto" ? "auto" : "judge", text);
}

/**
 * At each worker or reviewer step start: the person's precedents for the job's repo, read fresh (a Remove reaches the next step). The
 * granted ones go to the gate as exact grants (stepRequest), and the step keeps the list for the record. Nothing when the layers are off.
 */
export function usePrecedents(job: Job, step: Step, home: string, readsEnvironment?: EnvReader): void {
	if (step.role !== "worker" && step.role !== "reviewer") return;
	if (!precedentsApply(home, job)) {
		delete job.precedents;
		delete step.precedents; // a resumed step too: nothing passes to the gate once the layers are off
		return;
	}
	job.precedents = precedentsFor(home, job, readsEnvironment);
	if (job.precedents.granted.length) step.precedents = job.precedents.granted;
	else delete step.precedents;
}

/**
 * Whether crew answers `cause` itself now: the layers apply and the cause was not tried since a person last answered. Once a cause was
 * tried, its next stop goes to the person, and the earlier answer is marked failed.
 */
export function tryAuto(home: string, job: Job, cause: AutoCause, text: string): boolean {
	if (!autoAnswerOn(home, job)) return false;
	if (job.autoTried?.includes(cause)) {
		const last = job.answers?.findLast((a) => a.kind === "auto" && a.cause === cause);
		if (last && !last.result) last.result = "failed";
		return false;
	}
	(job.autoTried ??= []).push(cause);
	logAnswer(home, job, "auto", text, cause);
	return true;
}

/** A person answered (approve from needs_human): each cause may be tried once again. */
export const personAnswered = (job: Job): void => void delete job.autoTried;

/** The job reached a push approval or its end: the automatic answers still open worked, and go into the summary (#182). */
export function answersWorked(home: string, job: Job): void {
	for (const a of job.answers ?? []) {
		if (a.kind !== "auto" || a.result) continue;
		a.result = "worked";
		recordCall(home, job, "auto", `worked: ${a.text}`);
	}
}

/** The next round runs `status` (an automatic answer), saved: no verdict carries over. */
function again(job: Job, status: "working" | "reviewing", save: () => void): true {
	job.round += 1;
	job.status = status;
	job.verdict = job.reviewedSha = undefined;
	save();
	return true;
}

/**
 * A worker round that stops for a person (`held`, not a park): no commit (#68) gets one more worker round. A base-branch merge round or a
 * park is never answered here. True: the job goes on.
 */
export function workerAgain(home: string, job: Job, held: string, advanced: boolean, mergeRound: boolean, save: () => void): boolean {
	if (advanced || mergeRound || job.pendingCommands?.length) return false;
	return tryAuto(home, job, "commit", `the worker made no commit in round ${job.round}: crew asked it again, once (${held.slice(0, 200)})`) && again(job, "working", save);
}

/** The reviewer gave no verdict: it runs again once, in a fresh session (a new round has its own). True: the job goes on. */
export const reviewAgain = (home: string, job: Job, save: () => void): boolean => tryAuto(home, job, "verdict", `the reviewer gave no verdict in round ${job.round}: crew ran it again, once, in a fresh session`) && again(job, "reviewing", save);

/**
 * Why crew may not put the job branch back after a step left it, or undefined when it may: the branch the step went to must be one that
 * existed at the step's start with the same tip (`job.branchTips`), and a detached HEAD must hold no commit beyond the job branch's tip then.
 */
async function leftMoved(actions: Actions, job: Job, head: { branch: string; sha: string }): Promise<string | undefined> {
	const tips = job.branchTips;
	if (!tips) return "crew did not record the branches at the step's start";
	if (head.branch) return tips[head.branch] === head.sha ? undefined : tips[head.branch] === undefined ? `the step created ${head.branch}` : `${head.branch} moved from ${tips[head.branch].slice(0, 7)} to ${head.sha.slice(0, 7)}`;
	const tip = tips[job.branch];
	return tip && (await actions.isAncestor(job.repo, head.sha, tip)) ? undefined : "the detached HEAD has commits that are on no branch";
}

/**
 * `head` after a worker or reviewer step: when the step left the job branch and moved nothing (`leftMoved`), crew checks the branch out
 * again, once (git refuses when that would overwrite changes). The head then, or `head` as it was: the job stops for a person.
 */
export async function onJobBranch(actions: Actions, home: string, job: Job, head: { branch: string; sha: string }): Promise<{ branch: string; sha: string }> {
	if (head.branch === job.branch || !actions.checkout || !autoAnswerOn(home, job)) return head;
	const moved = await leftMoved(actions, job, head);
	if (moved) {
		logAnswer(home, job, "auto", `crew did not check ${job.branch} out again: ${moved}`, "branch");
		job.answers!.at(-1)!.result = "failed";
		return head;
	}
	if (!tryAuto(home, job, "branch", `a step left ${job.branch} (for ${head.branch || "a detached HEAD"}) and moved nothing: crew checked ${job.branch} out again`)) return head;
	try {
		await actions.checkout(job.repo, job.branch);
		const now = await actions.head(job.repo);
		if (now.branch === job.branch) return now;
		throw new Error(`still on ${now.branch || "a detached HEAD"}`);
	} catch (e) {
		const last = job.answers!.at(-1)!;
		last.result = "failed";
		last.text += ` (it could not: ${e instanceof Error ? e.message.slice(0, 200) : e})`;
		return head;
	}
}

/** A job stopped: its decisions get the job's outcome (done: merged, cancelled: rejected), and a stop that can wait is a call for the summary (#182). */
export function stopped(home: string, job: Job): void {
	closeOnStop(job); // a rejected or cancelled job's PR is never merged (#116)
	if (job.status === "done" || job.status === "cancelled") recordOutcome(home, job.id, job.status === "done" ? "merged" : "rejected");
	const kind = waitingCall(job);
	if (kind) recordCall(home, job, kind, stopCallText(job));
	if (job.status === "awaiting_push_approval" || job.status === "done") answersWorked(home, job);
}

/**
 * A job held at needs_human on its base branch (src/base-sync.ts): conflicts, or crew merged it MAX_SYNC_MERGES times. Crew answers as a
 * person's approve would: a worker round resolves the conflicts, or the next round merges once more (#94's resolve round). A conflict in a
 * stop-list file (Tier 2, CI config, a lockfile, crew's or the gate's rules) stops at once. True: the job goes on.
 */
export async function baseAgain(actions: Actions, home: string, job: Job, save: () => void): Promise<boolean> {
	const m = job.syncMerge;
	if (job.status !== "needs_human" || !m || !(m.files || m.held) || m.round !== undefined || job.pendingCommands?.length) return false;
	if (m.files && tier2Hits(m.files, [...jobTier2Globs(job, home), ...PUSH_GUARD_GLOBS]).length) return false;
	if (!tryAuto(home, job, "base", m.files ? `origin/${m.base} conflicts with this branch: crew started the resolve round itself (a worker resolves the conflicts, the reviewer checks it)` : `origin/${m.base} kept moving: crew merges it once more itself`)) return false;
	job.round += 1;
	job.verdict = job.reviewedSha = undefined;
	delete job.testFixes;
	job.status = await afterSyncStop(actions, job, "working");
	job.note = undefined;
	save();
	return true;
}
