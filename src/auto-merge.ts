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
import { jobRepo, markReverted } from "./decisions.ts";
import { gateProven } from "./engine.ts";
import { lockHolder, withJobLock } from "./job-lock.ts";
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
	try {
		await mergePr(repo, s.pr, pr.head, "squash", d.exec, d.cwd); // checks again, then exactly this head: never --admin or --auto
	} catch (e) {
		return { leave: e instanceof Error ? e.message : String(e) };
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

/** One look at a job's phase, saved: "wait" to look again later, "end" when nothing more is to do. Past the phase's time, it ends. */
export async function lookOnce(d: MergeDeps, job: Job): Promise<"wait" | "end"> {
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
	s.result = s.phase === "checks" ? `crew waits to merge PR #${s.pr}: ${look.wait}` : `${merged}; ${look.wait}`;
	d.store.save(job);
	return "wait";
}

/**
 * The process that pushed the job's PR waits, merges and watches, under the job's lock, with the backoff (`pollMs`): at most two phases
 * of AUTO_MERGE_WAIT_MS. Nothing when `autoMerge` is off or the job is not one crew merges.
 */
export async function driveAutoMerge(d: MergeDeps, id: string): Promise<Job> {
	const peek = d.store.load(id);
	if (peek.status !== "done" || peek.autoMerge?.phase === "end" || lockHolder(d.store.dir, id)) return peek; // nothing to do, or another process drives it
	return withJobLock(d.store.dir, id, async () => {
		const job = d.store.load(id);
		if (!job.autoMerge && !beginAutoMerge(d, job)) return job;
		while (job.autoMerge && job.autoMerge.phase !== "end") {
			if ((await lookOnce(d, job)) === "wait") await (d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(pollMs(job.autoMerge.polls));
		}
		return job;
	});
}

/** After a restart: the next person-only command looks once at each job whose phase is open and that no process holds. */
export async function catchUpAutoMerges(d: MergeDeps): Promise<void> {
	for (const { id } of d.store.list().filter((j) => j.autoMerge && j.autoMerge.phase !== "end")) {
		if (lockHolder(d.store.dir, id)) continue; // its own process drives it (withJobLock would refuse too, with an error line)
		await withJobLock(d.store.dir, id, async () => {
			const job = d.store.load(id);
			if (job.autoMerge && job.autoMerge.phase !== "end") await lookOnce(d, job);
		}).catch((e: Error) => console.error(`crew: auto merge of job ${id}: ${e.message}`));
	}
}
