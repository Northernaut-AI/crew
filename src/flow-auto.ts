import { createHash } from "node:crypto";
import { afterSyncStop, mergeRoundMessage } from "./base-sync.ts";
import { recordCall, stopCallText, waitingCall } from "./calls.ts";
export { filedCall } from "./calls.ts";
import { jobTier2Globs, tier2Hits } from "./ci-checks.ts";
import { envReaderFor, type EnvReader, jobRepo, personOnly, precedentsFor, recordOutcome } from "./decisions.ts";
import { extensionArgs } from "./engine.ts";
import { MAX_ASKS, shownCommand } from "./engines/durable-gate.ts";
import { lockHolder, sendUndeny, takeUndenies, withJobLock } from "./job-lock.ts";
import { withoutFindings } from "./issues.ts";
import { undoEvent } from "./job-events.ts";
import { testsFail } from "./flow-steps.ts";
import { firstWorker, workBase } from "./work-base.ts";
import { PUSH_GUARD_GLOBS, stopListPush } from "./list-stops.ts";
import { inSandboxNoNetwork } from "./sandbox.ts";
import { autoAnswerFor, readSettings } from "./settings.ts";
import { asks } from "./stops.ts";
import { closeOnStop } from "./auto-merge.ts";
import { fromOthersIssue, type Store } from "./store.ts";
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
	const s = readSettings(home);
	return (!(job.plain || extensionArgs().length) || !asks(s, "noGate")) && autoAnswerFor(s, jobRepo(job)); // no gate: only with that row off (ADR 0036)
}

/** Precedents (#180): the person's own grants for their own repo. Never a CI job (no person) or a fix job (it runs someone else's PR). */
export const precedentsApply = (home: string, job: Pick<Job, "ci" | "pushTo" | "plain" | "repo" | "baseRepo">): boolean => !job.ci && !job.pushTo && autoAnswerOn(home, job);

/** The judge (#208): never for work other people chose: a CI job, a fix job, or a board or issue job (the judge would read a stranger's text). */
/** Never in the list mode (ADR 0029): what `askOnly` names reaches a person, not a judge. */
export const judgeApplies = (home: string, job: Pick<Job, "ci" | "pushTo" | "issue" | "issueOpened" | "issueByOwner" | "plain" | "repo" | "baseRepo" | "askOnly">): boolean => !fromOthersIssue(job) && !job.askOnly && precedentsApply(home, job);

/** One line in the job's log of answers. `call`: it also goes into the summary of calls that can wait (#182). */
export function logAnswer(home: string, job: Job, kind: "precedent" | "judge" | "auto", text: string, cause?: AutoCause, call = false): void {
	(job.answers ??= []).push({ kind, ...(cause ? { cause } : {}), round: job.round, time: new Date().toISOString(), text });
	if (call) recordCall(home, job, kind === "auto" ? "auto" : "judge", text);
}

/**
 * At each worker or reviewer step start: the person's precedents for the job's repo, read fresh (a Remove reaches the next step). The
 * granted ones go to the gate as exact grants (stepRequest), and the step keeps the list for the record. Nothing when the layers are off.
 */
export function usePrecedents(job: Job, step: Step, home: string, readsEnvironment: EnvReader): void {
	if (step.role !== "worker" && step.role !== "reviewer") return;
	if (!precedentsApply(home, job)) {
		delete job.precedents;
		delete step.precedents; // a resumed step too: nothing passes to the gate once the layers are off
		return;
	}
	job.precedents = precedentsFor(home, job, readsEnvironment, inSandboxNoNetwork(job));
	if (job.precedents.granted.length) step.precedents = job.precedents.granted;
	else delete step.precedents;
}

/**
 * Whether crew answers `cause` itself now: the layers apply and the cause was not tried since a person last answered. Once a cause was
 * tried, its next stop goes to the person, and the earlier answer is marked failed.
 */
export function tryAuto(home: string, job: Job, cause: AutoCause, text: string): boolean {
	if (!autoAnswerOn(home, job)) return false;
	if (job.autoTried?.includes(cause) && asks(readSettings(home), "retries")) { // once per cause, unless that row is off (ADR 0036)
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

/** The job reached a push approval or its end: the automatic answers still open worked, and go into the summary (#182); a deny is there already (#221). */
export function answersWorked(home: string, job: Job): void {
	for (const a of job.answers ?? []) {
		if (a.kind !== "auto" || a.result) continue;
		a.result = "worked";
		if (a.cause !== "deny") recordCall(home, job, "auto", `worked: ${a.text}`);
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
 * A worker round that stops for a person (`held`, not a park): no commit (#68) gets one more worker round. When the worker says the task
 * is done and the job branch has its work since the base, not yet reviewed at this commit, the review is next instead (#221), but not
 * in a test-fix round (the review would not run on a commit whose tests fail). A
 * base-branch merge round or a park is never answered here. True: the job goes on.
 */
export async function workerAgain(actions: Actions, home: string, job: Job, step: Step, held: string, head: string, advanced: boolean, save: () => void): Promise<boolean> {
	if (advanced || mergeRoundMessage(job) || job.pendingCommands?.length) return false;
	if (autoAnswerOn(home, job) && !testsFail(job) && workerSaysDone(step.output) && !job.steps.some((s) => s.role === "reviewer" && s.status === "done" && s.headAfter === head) && (await hasWork(actions, job, head))) {
		logAnswer(home, job, "auto", `the worker made no commit in round ${job.round} and said the task is done, and ${job.branch} has the job's work: crew went on to the review`, "done");
		return toReview(job, step, head, save);
	}
	if (workerStuck(job, head)) return false; // even with the `retries` row off: the same round again changes nothing (ADR 0043)
	return tryAuto(home, job, "commit", `the worker made no commit in round ${job.round}: crew asked it again, once (${held.slice(0, 200)})`) && again(job, "working", save);
}

const MAX_NO_COMMIT_ROUNDS = 3; // worker rounds in a row that start at the same head and add no commit, before a person decides

/**
 * The last worker rounds all started at `head`, which is still the head: another round changes nothing, whatever the `retries` row or
 * headless mode say (ADR 0043). Crew goes on from such a stop only when a person approves it.
 */
export function workerStuck(job: Job, head: string): boolean {
	let n = 0;
	for (const s of job.steps.filter((s) => s.role === "worker").reverse()) {
		if (s.headBefore !== head) break;
		n++;
	}
	return n >= MAX_NO_COMMIT_ROUNDS;
}

/**
 * The worker's own word on its task (#221): the last non-empty line of its report, without its crew-issues block, when it is `Task: done`
 * or `Task: not done` (markdown around it is fine), else undefined. A `Task:` line anywhere else (a quoted file, a log) is no word.
 */
export function workerSaysDone(output: string | undefined): boolean | undefined {
	const last = withoutFindings(output ?? "").split(/\r?\n/).filter((l) => l.trim()).at(-1) ?? "";
	const said = /^[ \t*_`>#-]*task:[ \t*_`]*(not done|done)[ \t*_`.!]*$/i.exec(last)?.[1];
	return said === undefined ? undefined : said.toLowerCase() === "done";
}

/** The job branch has changes since `workBase`; a fix job's since its first worker, so the PR author's commits are not its work. */
async function hasWork(actions: Actions, job: Job, head: string): Promise<boolean> {
	const base = job.pushTo ? firstWorker(job) : workBase(job);
	return !!base && (await actions.changedFiles(job.repo, base, head).catch(() => [])).length > 0; // a diff crew cannot read: no work, a person decides
}

/** The worker round goes to the review at `head`, saved. */
export function toReview(job: Job, step: Step, head: string, save: () => void): true {
	step.headAfter = head;
	job.status = "reviewing";
	save();
	return true;
}

/** The id of a deny without you (#221): `crew approve <job> --asks <id>` undoes it. The form of an asks hash. */
export const denyId = (command: string): string => createHash("sha256").update(`deny\0${command}`).digest("hex").slice(0, 12);
const UNCHECKED = ["Unchecked command", "Unchecked command (Jev unavailable)"];

/**
 * Deny and continue (#221, layer 2): a worker round parked only on commands the gate refused as unchecked (UNCHECKED: not Tier 2,
 * outbound, dangerous, crew state or a Jev rating; nor an environment reader or a crew command for a person), the worker does not say
 * the task is not done, the round has a commit (or the worker says done and the branch has the job's work), and the stop list needs no
 * person on the diff. Crew then denies those commands for this job, as a person's reject does (later steps are told not to run them; no
 * precedent), once per command, and the review is next. Only where the judge may run (ADR 0023's table). True: the job goes on.
 */
export async function denyAndGo(actions: Actions, home: string, job: Job, step: Step, head: string, advanced: boolean, save: () => void): Promise<boolean> {
	const pending = job.pendingCommands ?? [];
	if (!pending.length || step.role !== "worker" || mergeRoundMessage(job) || !judgeApplies(home, job)) return false;
	const done = workerSaysDone(step.output);
	// Every refusal is one of the asks, by its whole command: `Refusals` counts the others (another reason, no command, ungrantable,
	// past MAX_ASKS). A step's attempts merge their asks under the same cap, so a full list may have lost one.
	if (done === false || step.otherRefusals || step.tier2Blocked?.length || step.crewStateBlocked?.length || step.ungrantable?.length || (step.asks?.length ?? 0) >= MAX_ASKS) return false;
	if (pending.some((p) => p.why || !UNCHECKED.includes(p.reason) || personOnly(p.command) || job.answers?.some((a) => a.cause === "deny" && a.command === p.command))) return false;
	if (!advanced && !(done && (await hasWork(actions, job, head)))) return false;
	const env = await envReaderFor(job.repo);
	if (pending.some((p) => env(p.command))) return false;
	if (await stopListPush(actions, job, workBase(job), head, home, job.steps.findLast((s) => s.role === "planner")?.output ?? "")) return false;
	const commands = pending.map((p) => p.command);
	job.deniedCommands = [...new Set([...(job.deniedCommands ?? []), ...commands])];
	delete job.pendingCommands;
	const why = done ? "the worker said the task is done" : `round ${job.round} has a commit for the task`;
	for (const command of commands) {
		logAnswer(home, job, "auto", `denied without you: ${shownCommand(command)} (refused as unchecked; ${why}; undo while the job runs: crew approve ${job.id} --asks ${denyId(command)})`, "deny", true);
		job.answers!.at(-1)!.command = command;
	}
	return toReview(job, step, head, save);
}

/** The undos a person sent for `job` while this process runs it (`sendUndeny`), saved. One that cannot be read is dropped and said: it never stops the job. */
export function takeUndos(job: Job, store: Store): void {
	try {
		if (takeUndenies(store.dir, job.id).filter((id) => undoDeny(job, id)).length) store.save(job);
	} catch (e) {
		console.error(`crew: dropped the undo sent for job ${job.id}: ${e instanceof Error ? e.message : e}`);
	}
}

const UNDO_SENT = "the undo is sent: the process that runs this job takes it before its next step (or the next run does); the deny stands until then";

/**
 * `crew approve <job> --asks <id>` with the id of a deny without you (#221): undone now when no process runs the job (the job, saved),
 * else sent to the one that does, which takes it before its next step (the job with a note that says so, not saved). Undefined: `id`
 * names no deny of this job, and approve goes on as before.
 */
export async function undoDenyOf(store: Store, id: string, deny: string): Promise<Job | undefined> {
	const job = store.load(id);
	if (!job.answers?.some((a) => a.cause === "deny" && a.command !== undefined && denyId(a.command) === deny)) return undefined;
	if (job.status === "done" || job.status === "cancelled") throw new Error(`Job ${id} is ${job.status}: no step runs again, so there is no deny to undo`);
	sendUndeny(store.dir, id, deny);
	const sent = () => ({ ...store.load(id), note: UNDO_SENT });
	if (lockHolder(store.dir, id)) return sent();
	try {
		await withJobLock(store.dir, id, async () => takeUndos(store.load(id), store));
	} catch (e) {
		if (!lockHolder(store.dir, id)) throw e;
		return sent(); // a run took the job first: it takes the undo
	}
	return store.load(id);
}

/** A person's undo of a deny without them (#221): the command is no longer denied for later steps, and its answer failed. True when `id` names one still denied. */
export function undoDeny(job: Job, id: string): boolean {
	const answer = job.answers?.find((a) => a.cause === "deny" && a.command !== undefined && denyId(a.command) === id && job.deniedCommands?.includes(a.command));
	if (!answer) return false;
	job.deniedCommands = job.deniedCommands!.filter((c) => c !== answer.command);
	undoEvent(job); // a person touch of its own cause when the job waits for one (#177); a running job's undo is none
	answer.result = "failed";
	answer.text += "; undone by you";
	return true;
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
