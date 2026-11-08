/**
 * Opt-in auto merge (#116) and the revert net (#189), ADR 0024. With `autoMerge` on (settings.json, a folder's own value first; never
 * `.crew.json`), a local job whose PR needed no person ends in two phases, each at most AUTO_MERGE_WAIT_MS, looked at with a backoff:
 *
 *   done -> checks: required checks green, every check done and green, no change request, no open thread, GitHub can merge
 *             -> squash merge, --match-head-commit (src/pr.ts mergePr) -> watch; else the PR stays open, with the reason
 *        -> watch: a check that passed on the merge commit's parent failed on the merge commit -> revert PR (src/revert-net.ts),
 *             the job `reverted` in decisions.jsonl and back at needs_human (a call at once); green, or nothing to compare -> end
 *
 * Only crew's own process runs this, after the job's last step: the `crew run` or `crew resume` that pushed (`driveAutoMerge`, under the
 * job's lock), else the next person-only crew command, one look each (`catchUpAutoMerges`). A step cannot: `CREW_ROLE` refuses those
 * commands and the gate blocks them. Every GitHub call goes through gh from crew's home, as src/list-run.ts does.
 */
import { recordCall } from "./calls.ts";
import { jobRepo, markReverted, PERSON_ONLY } from "./decisions.ts";
import { gateProven } from "./engine.ts";
import { cancelRequested, lockHolder, withJobLock } from "./job-lock.ts";
import { changesRequested, defaultBranch, readListPr } from "./list-pr.ts";
import { checkRuns, green, mergeCommit, parents, red, requiredChecks, unresolvedThreads } from "./merge-gh.ts";
import { type GhExec, mergePr, originRepo, readyPr } from "./pr.ts";
import { openRevert } from "./revert-net.ts";
import { autoMergeFor, folderKey, readSettings } from "./settings.ts";
import type { Store } from "./store.ts";
import type { Actions, AutoMergeState, Job } from "./types.ts";

/** How long each phase waits: for the PR's checks, then for the base's checks on the merge commit. */
export const AUTO_MERGE_WAIT_MS = 30 * 60_000;
const FIRST_POLL_MS = 15_000;
const MAX_POLL_MS = 5 * 60_000;
export const pollMs = (polls: number): number => Math.min(FIRST_POLL_MS * 2 ** polls, MAX_POLL_MS);

export interface MergeDeps {
	store: Store;
	home: string;
	/** gh and git, run from `cwd` (crew's home, never the repo). */
	exec: GhExec;
	cwd: string;
	/** The revert's push and PR. */
	actions: Pick<Actions, "push" | "createPr">;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
}

type Look = { wait: string } | { leave: string } | { revert: string[] } | "merged";

const few = (xs: string[]) => `${xs.slice(0, 5).join(", ")}${xs.length > 5 ? `, and ${xs.length - 5} more` : ""}`;
const short = (sha?: string) => sha?.slice(0, 7) ?? "?";
const now = (d: MergeDeps) => (d.now ?? Date.now)();

/** A revert crew opened in the job's folder that waits for a person: crew merges nothing else there until it is cleared (#189). */
const revertWaiting = (d: MergeDeps, job: Job): Job | undefined =>
	d.store.list().find((j) => j.id !== job.id && j.status === "needs_human" && !!j.autoMerge?.revert && folderKey(jobRepo(j)) === folderKey(jobRepo(job)));

/**
 * Starts the checks phase for a done job, once, when `autoMerge` is on for its folder: true when crew may merge. A CI job, a fix job, a
 * list run's job (it merges its own) and a board job (a stranger's issue) never get one. A job a person approved anything in, or that
 * ran with no gate, gets the reason instead.
 */
export function beginAutoMerge(d: MergeDeps, job: Job): boolean {
	if (job.status !== "done" || job.autoMerge || job.ci || job.pushTo || job.listRun || (job.issue !== undefined && !job.issueOpened)) return false;
	if (!autoMergeFor(readSettings(d.home), jobRepo(job))) return false;
	const pr = Number(/\/pull\/(\d+)$/.exec(job.prUrl ?? "")?.[1]);
	const why = !pr ? "crew saved no PR for it" : job.personApproved ? "a person approved a step of this job" : !job.autoPushed ? "a person approved its push" : job.plain || !gateProven() ? "crew has no proof that the permission gate is loaded for this run" : undefined;
	job.autoMerge = { phase: why ? "end" : "checks", since: new Date(now(d)).toISOString(), polls: 0, pr, ...(why ? { result: `crew does not merge PR #${pr || "?"} itself: ${why}` } : {}) };
	if (why) recordCall(d.home, job, "merge", job.autoMerge.result!);
	d.store.save(job);
	return !why;
}

/** One look of the checks phase: wait, leave the PR open with the reason, or merge it. */
async function mergeLook(d: MergeDeps, job: Job, s: AutoMergeState): Promise<Look> {
	if (!mergeOn(d, job)) return { leave: "Merge my PRs (autoMerge) is off now for this folder" }; // read again at each look
	const held = revertWaiting(d, job);
	if (held) return { leave: `a revert crew opened in this folder (job ${held.id}) waits for you: crew merges nothing here until you clear it` };
	const repo = jobRepo(job);
	const origin = await originRepo(repo, d.exec);
	const pr = await readListPr(origin, s.pr, d.exec, d.cwd);
	if (pr.state !== "OPEN") return { leave: `PR #${s.pr} is ${pr.state.toLowerCase()}, not by crew` };
	if (pr.head !== job.pushedSha) return { leave: `PR #${s.pr}'s head ${short(pr.head)} is not the commit crew pushed (${short(job.pushedSha)}): someone pushed to it` };
	s.base ??= job.prBase ?? (await defaultBranch(origin, d.exec, d.cwd)); // where crew opened it
	if (pr.base !== s.base) return { leave: `PR #${s.pr} now goes into ${pr.base}, not ${s.base}` };
	const required = await requiredChecks(origin, s.pr, d.exec, d.cwd);
	if (required === "none") return pr.ci.state === "running" || pr.ci.state === "none" ? { wait: "the PR's checks have not started or still run" } : { leave: `${s.base} requires no checks: crew merges only behind checks that branch protection or a ruleset requires` };
	const failed = required.filter((c) => c.bucket === "fail" || c.bucket === "cancel").map((c) => c.name);
	if (failed.length) return { leave: `required checks failed: ${few(failed)}` };
	if (!required.length || required.some((c) => c.bucket === "pending")) return { wait: "required checks still run" };
	if (!required.some((c) => c.bucket === "pass")) return { leave: "every required check was skipped: nothing tested this code" };
	if (pr.ci.state === "failing") return { leave: `checks failed: ${few(pr.ci.checks.filter((c) => c.state === "failed").map((c) => c.name))}` };
	if (pr.ci.state === "running") return { wait: "checks still run" };
	if (pr.reviewDecision === "CHANGES_REQUESTED" || (await changesRequested(origin, s.pr, d.exec, d.cwd)).standing) return { leave: "a reviewer asks for changes" };
	const open = await unresolvedThreads(origin, s.pr, d.exec, d.cwd);
	if (open) return { leave: `${open} review thread${open === 1 ? " is" : "s are"} not resolved` };
	if (pr.mergeable === "UNKNOWN" || pr.mergeStateStatus === "UNKNOWN") return { wait: "GitHub is still checking whether the PR can merge" };
	if (pr.isDraft) return (await readyPr(repo, s.pr, d.exec, d.cwd), { wait: "crew marked the draft ready for review: it merges at the next look" });
	const stop = stopNow(d, job.id) ?? (cancelRequested(d.store.dir, job.id) ? "a person asked to stop it" : !mergeOn(d, job) ? "Merge my PRs (autoMerge) is off now for this folder" : undefined); // from disk, right before the merge
	if (stop) return { leave: stop };
	try {
		await mergePr(repo, s.pr, pr.head, "squash", d.exec, d.cwd); // checks again, then exactly this head: never --admin or --auto
	} catch (e) {
		// gh can fail after GitHub merged (--delete-branch refused, a timeout): the PR's state decides, never gh's exit code.
		const sha = await mergeCommit(origin, s.pr, d.exec, d.cwd).catch(() => undefined);
		if (!sha) return { leave: e instanceof Error ? e.message : String(e) };
		s.merged = { sha };
	}
	return "merged";
}

/** One look of the watch phase: the checks on crew's merge commit against those that passed on its parent. */
async function watchLook(d: MergeDeps, job: Job, s: AutoMergeState): Promise<Look> {
	const origin = await originRepo(jobRepo(job), d.exec);
	const m = (s.merged ??= {});
	m.sha ??= await mergeCommit(origin, s.pr, d.exec, d.cwd);
	if (!m.sha) return { wait: "GitHub has not named the merge commit yet" };
	if (!m.parent) {
		const ps = await parents(origin, m.sha, d.exec, d.cwd);
		if (ps.length !== 1) return { leave: `the merge commit ${short(m.sha)} has ${ps.length} parents, not one: crew does not revert it` };
		m.parent = ps[0];
	}
	m.green ??= (await checkRuns(origin, m.parent, d.exec, d.cwd)).filter(green).map((r) => r.name);
	if (!m.green.length) return { leave: `no check had passed on ${s.base} before the merge (${short(m.parent)}): nothing to compare, crew does not watch` };
	const runs = new Map((await checkRuns(origin, m.sha, d.exec, d.cwd)).map((r) => [r.name, r]));
	const failing = m.green.filter((n) => runs.has(n) && red(runs.get(n)!));
	if (failing.length) return { revert: failing };
	const waiting = m.green.filter((n) => runs.get(n)?.status !== "completed");
	if (waiting.length) return { wait: `waiting for ${few(waiting)} on the merge commit` };
	return { leave: `${s.base} stayed green after crew's merge (${short(m.sha)})` };
}

/** Crew's merge turned the base red: a revert PR, the job reverted, and the person called at once (needs_human). */
async function revertNow(d: MergeDeps, job: Job, s: AutoMergeState, failing: string[]): Promise<void> {
	const sha = s.merged!.sha!;
	s.revert = { failing };
	try {
		s.revert.url = await openRevert(d.actions, job, s.pr, sha, s.base!, failing);
	} catch (e) {
		s.revert.error = e instanceof Error ? e.message : String(e);
	}
	markReverted(d.home, job.id); // its precedents are not used again
	const opened = s.revert.url ? `Crew opened revert PR ${s.revert.url}: read it, then merge or close it (crew never merges a revert)` : `Crew could not open a revert (${s.revert.error}): revert ${short(sha)} yourself`;
	s.result = `after crew merged PR #${s.pr}, checks that passed on ${s.base} before failed on its merge commit ${short(sha)}: ${few(failing)}. ${opened}. Then reject this job: until then crew merges nothing else in this folder`;
	s.phase = "end";
	Object.assign(job, { status: "needs_human", note: s.result });
}

/**
 * Why crew must not merge or watch for this job now, re-read from disk, or undefined: it is no longer done (a person rejected or
 * cancelled it), or its file is gone (deleted).
 */
function stopNow(d: MergeDeps, id: string): string | undefined {
	let job: Job;
	try {
		job = d.store.load(id);
	} catch {
		return "the job was deleted";
	}
	return job.status === "done" ? undefined : `the job is ${job.status}`;
}

/** `autoMerge` for the job's folder, read from settings.json now (global, then the folder's own value). */
const mergeOn = (d: MergeDeps, job: Job): boolean => autoMergeFor(readSettings(d.home), jobRepo(job));

/** Ends a job's open phase when a person rejects or cancels it (#116): crew leaves the PR as it is. From `stopped` in src/flow-auto.ts. */
export function closeOnStop(job: Job): void {
	if (job.status === "cancelled" && job.autoMerge && job.autoMerge.phase !== "end") Object.assign(job.autoMerge, { phase: "end", result: `crew does not merge PR #${job.autoMerge.pr}: a person stopped the job` });
}

/**
 * One look at a job's phase, under the job's lock and on the job as it is on disk now, saved: "wait" to look again later, "end" when
 * nothing more is to do. Past the phase's time, it ends. A job that is no longer done (rejected, cancelled) or gone ends it unsaved: the
 * person's stop already saved it. A stop request (`crew reject` waits on the lock) ends it too.
 */
export async function lookOnce(d: MergeDeps, id: string): Promise<"wait" | "end"> {
	return withJobLock(d.store.dir, id, async () => {
		if (stopNow(d, id) || cancelRequested(d.store.dir, id)) return "end";
		const job = d.store.load(id);
		if (!job.autoMerge || job.autoMerge.phase === "end") return "end";
		return job.autoMerge.next && now(d) < Date.parse(job.autoMerge.next) ? "wait" : look(d, job); // another waiter looked a moment ago
	});
}

async function look(d: MergeDeps, job: Job): Promise<"wait" | "end"> {
	const s = job.autoMerge!;
	const t = now(d);
	const late = t - Date.parse(s.since) >= AUTO_MERGE_WAIT_MS;
	let look: Look;
	try {
		look = s.phase === "checks" ? await mergeLook(d, job, s) : await watchLook(d, job, s);
	} catch (e) {
		look = { wait: `a GitHub read failed (${e instanceof Error ? e.message.slice(0, 200) : e})` }; // looked at again; never merged on it
	}
	const done = (result: string, phase: AutoMergeState["phase"] = "end") => {
		Object.assign(s, { phase, result, polls: 0, since: new Date(t).toISOString() });
		d.store.save(job);
		return phase === "end" ? "end" : "wait";
	};
	if (look === "merged") {
		recordCall(d.home, job, "merge", `crew merged PR #${s.pr} (squash, ${short(job.pushedSha)})`); // in the summary (#182)
		return done(`crew merged PR #${s.pr} (squash, ${short(job.pushedSha)}) and watches ${s.base}'s checks on it`, "watch");
	}
	if ("revert" in look) return (await revertNow(d, job, s, look.revert), d.store.save(job), "end");
	if (s.phase === "checks" && ("leave" in look || late)) {
		const result = `crew left PR #${s.pr} open: ${"leave" in look ? look.leave : `${look.wait}, after ${AUTO_MERGE_WAIT_MS / 60_000} minutes`}`;
		recordCall(d.home, job, "merge", result);
		return done(result);
	}
	const merged = `crew merged PR #${s.pr} (squash, ${short(job.pushedSha)})`;
	if ("leave" in look) return done(`${merged}; ${look.leave}`);
	if (late) return done(`${merged}; crew stopped watching ${s.base} after ${AUTO_MERGE_WAIT_MS / 60_000} minutes: ${look.wait}`);
	s.polls += 1;
	s.next = new Date(t + pollMs(s.polls)).toISOString();
	s.result = s.phase === "checks" ? `crew waits to merge PR #${s.pr}: ${look.wait}` : `${merged}; ${look.wait}`;
	d.store.save(job);
	return "wait";
}

/**
 * The process that pushed the job's PR waits, merges and watches, with the backoff (`pollMs`): at most two phases of AUTO_MERGE_WAIT_MS.
 * It holds the job's lock only for each look, never while it sleeps, so `crew reject` and the panel's Reject stop it. Nothing when
 * `autoMerge` is off or the job is not one crew merges. The job as it is on disk at the end.
 */
export async function driveAutoMerge(d: MergeDeps, id: string, wait = process.env.CREW_PANEL_RUN !== "1"): Promise<Job> {
	const peek = d.store.load(id);
	if (peek.status !== "done" || peek.autoMerge?.phase === "end" || lockHolder(d.store.dir, id)) return peek; // nothing to do, or another process holds it
	const begun = (peek.autoMerge || (await withJobLock(d.store.dir, id, async () => beginAutoMerge(d, d.store.load(id))))) && wait; // a panel run ends at done: the panel's timer waits (`watchAutoMerges`)
	const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	// A look another process holds the lock for is looked at again later; a job deleted meanwhile ends the loop.
	const until = () => Math.max(1000, Date.parse(stored(d, id)?.autoMerge?.next ?? "") - now(d) || pollMs(0));
	while (begun && (await lookOnce(d, id).catch(() => "wait" as const)) === "wait") await sleep(until());
	return stored(d, id) ?? peek;
}

const stored = (d: MergeDeps, id: string): Job | undefined => {
	try {
		return d.store.load(id);
	} catch {
		return undefined;
	}
};

/** The real gh, git and push for auto merge, run from crew's home (never the repo): the CLI's and the panel's. */
export async function mergeDeps(home: string): Promise<MergeDeps> {
	const [{ realExec }, { GitActions }, { Store }] = await Promise.all([import("./panel/health.ts"), import("./actions.ts"), import("./store.ts")]);
	return { store: new Store(home), home, exec: realExec, cwd: home, actions: new GitActions() };
}

/** After a person's command (never before, never after reject, delete or cancel): one look at each open phase that no process holds. */
export async function catchUpAutoMerges(d: MergeDeps): Promise<void> {
	for (const { id } of d.store.list().filter((j) => j.autoMerge && j.autoMerge.phase !== "end")) {
		if (lockHolder(d.store.dir, id)) continue; // another process looks at it now (withJobLock would refuse too, with an error line)
		await lookOnce(d, id).catch((e: Error) => console.error(`crew: auto merge of job ${id}: ${e.message}`));
	}
}

/**
 * The panel's waiter (#116): every `everyMs` it looks at the open phases, as a person's command would, one pass at a time. A panel run
 * (`CREW_PANEL_RUN=1`) ends at done, so the wait never holds a run that blocks a new job in the folder.
 */
export function watchAutoMerges(home: string, everyMs = 15_000): NodeJS.Timeout {
	let busy = false;
	const timer = setInterval(() => {
		if (busy) return;
		busy = true;
		mergeDeps(home).then(catchUpAutoMerges).catch((e: Error) => console.error(`crew panel: auto merge: ${e.message}`)).finally(() => (busy = false));
	}, everyMs);
	timer.unref();
	return timer;
}

/** Whether a crew command looks at open merge phases after it ran: a person's command, but not one that stops a job, and never CI. */
export const catchesUp = (cmd: string | undefined, rest: string[]): boolean => !!cmd && PERSON_ONLY.has(cmd) && !["reject", "delete"].includes(cmd) && !rest.includes("--cancel") && !rest.includes("--ci");
