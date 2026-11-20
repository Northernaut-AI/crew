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
import { stopEvent } from "./job-events.ts";
import { jobRepo, markReverted, PERSON_ONLY } from "./decisions.ts";
import { jobGateProven, stepModels } from "./gate-proof.ts";
import { cancelRequested, lockHolder, withJobLock } from "./job-lock.ts";
import { defaultBranch, prFiles, readListPr } from "./list-pr.ts";
import { CI_GLOBS } from "./list-stops.ts";
import { jobTier2Globs, tier2Hits } from "./ci-checks.ts";
import { ciGlobsAt } from "./ci-refs.ts";
import { changeRequested, checkRuns, green, mergeCommit, noCiNow, onBranch, parents, red, requiredChecks, rerun, unresolvedThreads } from "./merge-gh.ts";
import { FULL_SHA, type GhExec, type GitHubRepo, HOLD_LABEL, mergePr, prOfUrl } from "./pr.ts";
import { openRevert } from "./revert-net.ts";
import { autoMergeFor, type CrewSettings, folderKey, readSettings } from "./settings.ts";
import { asks } from "./stops.ts";
import { fromOthersIssue, type Store } from "./store.ts";
import type { Actions, AutoMergeState, Job } from "./types.ts";
import { overCap } from "./config.ts";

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
const revertWaiting = (d: MergeDeps, job: Job): Job | undefined => // only while the revertHold row asks (ADR 0036)
	!asks(readSettings(d.home), "revertHold") ? undefined : d.store.list().find((j) => j.id !== job.id && j.status === "needs_human" && !!j.autoMerge?.revert && folderKey(jobRepo(j)) === folderKey(jobRepo(job)));

/** With the merge skip a person's approval of the push no longer proves the review: the reviewer itself said APPROVE on the pushed commit, and crew rewrote nothing. */
const reviewNotApproved = (job: Job, s: CrewSettings): string | undefined =>
	job.verdict !== "APPROVE" && (job.verdict !== "NEEDS HUMAN" || asks(s, "reviewerNeedsHuman")) ? `the reviewer's verdict was ${job.verdict ?? "none"}, not APPROVE`
	: job.verdictRewritten && asks(s, "verdictRewritten") ? "the reviewer asked for changes and crew counted it as APPROVE"
	: job.reviewedSha !== job.pushedSha ? "the commit crew pushed is not the one the reviewer approved"
	: undefined;

/** Why this job's PR needed a person, so crew never merges it itself (#116), or undefined. */
function personNeeded(job: Job, s: CrewSettings): string | undefined {
	if (job.skipMergeApproval) {
		const unapproved = reviewNotApproved(job, s); // skipMergeApproval (#267, ADR 0028): the person asked for the merge, so approvals do not count, the review does
		if (unapproved) return unapproved;
	} else if (job.personApproved && asks(s, "mergeAfterPerson")) return "a person approved a step of this job";
	else if (!job.autoPushed && asks(s, "mergeAfterPerson")) return "a person approved its push";
	if ((job.plain || !jobGateProven(job, stepModels(job), process.env, job.repo)) && asks(s, "noGate")) return "crew has no proof that the permission gate is loaded for this run"; // where the steps ran (fix round 3), on the job's engine
	return undefined;
}

/** Why a job is not the person's own, one text per class (#262), or undefined for a local job of the person's own. */
const notOwn = (job: Job, s: CrewSettings): string | undefined =>
	job.ci ? "a CI job: a person merges its draft PR"
	: job.pushTo && asks(s, "mergeOthers") ? "a fix job: it pushes to someone else's branch"
	: job.listRun ? "a list run's job: the list run merges its own PRs"
	: fromOthersIssue(job) && asks(s, "mergeOthers") ? "an issue job: other people write issues" : undefined;

/** Crew will merge this job's PR itself, so it opens the PR ready for review, not as a draft (owner's ruling, fix round 1). */
export const mergesItself = (home: string, job: Job, s = readSettings(home)): boolean => !notOwn(job, s) && !personNeeded(job, s) && autoMergeFor(s, jobRepo(job));

/**
 * Starts the checks phase for a done job, once, when `autoMerge` is on for its folder (on by default): true when crew may merge. A job
 * that is not the person's own, or that needed a person, never gets one: it gets the reason instead (#262).
 */
export function beginAutoMerge(d: MergeDeps, job: Job): boolean {
	if (job.status !== "done" || job.autoMerge || job.noPr || (!mergeOn(d, job) && !job.skipMergeApproval)) return false; // no GitHub origin: no PR to merge (#223)
	const [pr, s] = [prOfUrl(job.prUrl)?.n ?? 0, readSettings(d.home)];
	const why = notOwn(job, s) ?? (!mergeOn(d, job) ? "Merge my PRs (autoMerge) is off for this folder" : !pr ? "crew saved no PR for it" : personNeeded(job, s));
	job.autoMerge = { phase: why ? "end" : "checks", since: new Date(now(d)).toISOString(), polls: 0, pr, ...(why ? { result: `crew does not merge PR #${pr || "?"} itself: ${why}` } : {}) };
	if (why) recordCall(d.home, job, "merge", job.autoMerge.result!);
	d.store.save(job);
	return !why;
}

export { HOLD_LABEL }; // defined in pr.ts, where `mergePr` checks it too (#286)

type PrNow = Awaited<ReturnType<typeof readListPr>>;

/**
 * The checks the merge waits for: the base's required checks when it has any, else every check on the head, else, only when the repo has no
 * CI at all (`noCiNow`, decided fresh at this look), crew's own passing test round on this commit ("noCi": the revert net then cannot watch).
 * A reason to wait, `{ leave }`, "noCi", or undefined: green.
 */
async function checksReason(d: MergeDeps, job: Job, s: AutoMergeState, pr: PrNow, origin: GitHubRepo): Promise<string | { leave: string } | "noCi" | undefined> {
	const required = await requiredChecks(origin, s.pr, d.exec, d.cwd);
	if (required !== "none" && required.length) {
		const failed = required.filter((c) => c.bucket === "fail" || c.bucket === "cancel").map((c) => c.name);
		if (failed.length) return `required checks failed: ${few(failed)}`;
		if (required.some((c) => c.bucket === "pending")) return "required checks still run";
		if (!required.some((c) => c.bucket === "pass")) return "every required check was skipped: nothing tested this code";
	}
	if (pr.ci.state === "failing") return `checks failed: ${few(pr.ci.checks.filter((c) => c.state === "failed").map((c) => c.name))}`;
	if (pr.ci.state === "running") return "checks still run";
	if (pr.ci.checks.length) return pr.succeeded.length ? undefined : "every check was skipped: nothing tested this code";
	if (!(await noCiNow(origin, s.base!, pr.head, d.exec, d.cwd).catch(() => false))) return "no check is reported on the PR yet"; // CI there, or unknown: wait
	if (!(job.tested?.sha === job.pushedSha && job.tested?.exitCode === 0) && asks(readSettings(d.home), "mergeNoCi")) return { leave:"the repo has no CI, and crew ran no passing test round on this commit (runTests)" };
	return "noCi";
}

/**
 * Why crew does not merge now, re-validated from GitHub: a reason to wait (it may change), `{ leave }` for good, or undefined. Checked at
 * every look, the catch-up after a restart included (owner's ruling, fix round 1).
 */
async function notYet(d: MergeDeps, job: Job, s: AutoMergeState, pr: PrNow, origin: GitHubRepo): Promise<string | { leave: string } | { noCi: true } | undefined> {
	const held = revertWaiting(d, job);
	if (held) return `a revert crew opened in this folder (job ${held.id}) waits for you: crew merges nothing here until you clear it`;
	if (pr.base !== s.base) return `the PR goes into ${pr.base}, not ${s.base} where crew opened it`;
	if (pr.isDraft) return "the PR is a draft";
	if (pr.labels.includes(HOLD_LABEL)) return `a person put the ${HOLD_LABEL} label on it`;
	const checks = await checksReason(d, job, s, pr, origin);
	if (checks && checks !== "noCi") return checks;
	if (pr.reviewDecision === "CHANGES_REQUESTED" || (await changeRequested(origin, s.pr, d.exec, d.cwd))) return "a reviewer asks for changes";
	const open = await unresolvedThreads(origin, s.pr, d.exec, d.cwd);
	if (open) return `${open} review thread${open === 1 ? " is" : "s are"} not resolved`;
	if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") return `the PR conflicts with ${pr.base}`;
	if (pr.mergeable === "UNKNOWN" || pr.mergeStateStatus === "UNKNOWN") return "GitHub is still checking whether the PR can merge";
	return checks === "noCi" ? { noCi: true } : undefined;
}

/** One look of the checks phase: wait with the reason, leave the PR open for good, or merge it. */
async function mergeLook(d: MergeDeps, job: Job, s: AutoMergeState): Promise<Look> {
	if (!mergeOn(d, job)) return { leave: "Merge my PRs (autoMerge) is off now for this folder" }; // read again at each look
	if (overCap(job.costTotal, job.costCap) && asks(readSettings(d.home), "overCap")) return { leave: `its cost $${job.costTotal.toFixed(2)} is over the cap $${job.costCap}: a person decides` };
	const origin = prRepo(job);
	const pr = await readListPr(origin, s.pr, d.exec, d.cwd);
	// For good: a person closed it, someone merged it, or someone added commits.
	if (pr.state !== "OPEN") return { leave: `PR #${s.pr} is ${pr.state.toLowerCase()}, not by crew` };
	if (pr.head !== job.pushedSha) return { leave: `PR #${s.pr}'s head ${short(pr.head)} is not the commit crew pushed (${short(job.pushedSha)}): someone pushed to it` };
	if (pr.changedFiles === undefined) return { wait: "GitHub gave no count of the PR's files" }; // unknown: never a CI check on part of the list
	const files = (await prFiles(origin, s.pr, d.exec, d.cwd, pr.changedFiles)).map((f) => f.path); // GitHub's list: what would merge
	// CI config, then what the CI config at the head names as local (fix round 3): a read that fails throws, so no merge
	const known = tier2Hits(files, CI_GLOBS);
	if (!known.length && s.ciGlobs?.sha !== pr.head) s.ciGlobs = { sha: pr.head, globs: await ciGlobsAt(origin, pr.head, d.exec, d.cwd) }; // once per head
	const ci = known.length ? known : tier2Hits(files, s.ciGlobs!.globs);
	if (ci.length && asks(readSettings(d.home), "mergeCi")) return { leave:`it changes CI (${few(ci)}), so its own checks cannot be trusted: a person merges it` };
	const tier2 = tier2Hits(files, jobTier2Globs(job, d.home));
	if (tier2.length) return { leave: `it changes Tier 2 files (${few(tier2)}): a person merges it` };
	s.base ??= job.prBase ?? (await defaultBranch(origin, d.exec, d.cwd)); // where crew opened it
	const why = await notYet(d, job, s, pr, origin);
	if (typeof why === "string") return { wait: why };
	if (why && "leave" in why) return why;
	const noCi = !!why; // decided at this look, kept only with the merge
	const stop = stopNow(d, job.id) ?? (cancelRequested(d.store.dir, job.id) ? "a person asked to stop it" : !mergeOn(d, job) ? "Merge my PRs (autoMerge) is off now for this folder" : undefined); // from disk, right before the merge
	if (stop) return { leave: stop };
	try {
		await mergePr(origin, s.pr, pr.head, "squash", d.exec, d.cwd); // checks again, then exactly this head: never --admin or --auto
	} catch (e) {
		// gh can fail after GitHub merged (--delete-branch refused, a timeout): the PR's state decides, never gh's exit code.
		const merged = await mergedBy(origin, s, d).catch(() => undefined);
		if (!merged) return { wait: e instanceof Error ? e.message : String(e) };
		s.merged = merged;
	}
	if (noCi) s.noCi = true;
	return "merged";
}

/** After a gh error: the merge commit GitHub made, when it is a full commit id with one parent on the PR's base, else undefined. */
async function mergedBy(origin: GitHubRepo, s: AutoMergeState, d: MergeDeps): Promise<{ sha: string; parent: string } | undefined> {
	const sha = await mergeCommit(origin, s.pr, d.exec, d.cwd);
	if (!sha || !FULL_SHA.test(sha)) return undefined;
	const ps = await parents(origin, sha, d.exec, d.cwd);
	return ps.length === 1 && FULL_SHA.test(ps[0]) && (await onBranch(origin, s.base!, ps[0], d.exec, d.cwd)) ? { sha, parent: ps[0] } : undefined;
}

/** One look of the watch phase: the checks on crew's merge commit against those that passed on its parent. */
async function watchLook(d: MergeDeps, job: Job, s: AutoMergeState): Promise<Look> {
	const origin = prRepo(job);
	const m = (s.merged ??= {});
	if (!m.sha) {
		const sha = await mergeCommit(origin, s.pr, d.exec, d.cwd);
		if (!sha || !FULL_SHA.test(sha)) return { wait: "GitHub has not named the merge commit yet" }; // kept only once it is a commit id
		m.sha = sha;
	}
	if (!m.parent) {
		const ps = await parents(origin, m.sha, d.exec, d.cwd);
		if (ps.length !== 1) return { leave: `the merge commit ${short(m.sha)} has ${ps.length} parents, not one: crew does not revert it` };
		m.parent = ps[0];
	}
	if (!m.green) {
		const before = await checkRuns(origin, m.parent, d.exec, d.cwd);
		if (before.some((r) => r.status !== "completed")) return { wait: `${s.base}'s checks from before the merge still run` }; // never fixed while they run
		m.green = before.filter(green).map((r) => r.name);
	}
	if (!m.green.length) return { leave: `no check had passed on ${s.base} before the merge (${short(m.parent)}): no CI to compare, the revert net cannot watch` };
	const runs = new Map((await checkRuns(origin, m.sha, d.exec, d.cwd)).map((r) => [r.name, r]));
	const failing = m.green.filter((n) => runs.has(n) && red(runs.get(n)!));
	// A flaky check is not a reason to revert: each red check gets one re-run first. Red again on the re-run (a newer run), or red on a
	// second read when GitHub refused the re-run, reverts.
	const reruns = (s.reruns ??= {});
	const fresh = failing.filter((n) => reruns[n] === undefined);
	for (const n of fresh) reruns[n] = { id: runs.get(n)!.id, asked: await rerun(origin, runs.get(n)!, d.exec, d.cwd).then(() => true, () => false) };
	if (fresh.length) return { wait: `${few(fresh)} failed on the merge commit: crew asked for one re-run before it reverts` };
	const confirmed = failing.filter((n) => runs.get(n)!.id !== reruns[n].id || !reruns[n].asked);
	if (confirmed.length) return { revert: confirmed };
	if (failing.length) return { wait: `waiting for the re-run of ${few(failing)}` };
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
	stopEvent(job); // a stop for a person, not through Crew.stop: the metrics count the person's answer as a revert touch (#177)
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

/** The repo the job's PR is in, from its URL: in a fork clone gh can open it upstream, not in origin (#114). */
const prRepo = (job: Job): GitHubRepo => {
	const pr = prOfUrl(job.prUrl);
	if (!pr) throw new Error(`crew cannot read the PR URL ${job.prUrl ?? "(none)"}`);
	return pr.repo;
};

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
		if (stopNow(d, id)) return "end";
		const job = d.store.load(id);
		if (!job.autoMerge || job.autoMerge.phase === "end") return "end";
		if (cancelRequested(d.store.dir, id)) { // a reject that timed out on this look: the phase ends now, saved, so a later look cannot merge
			Object.assign(job.autoMerge, { phase: "end", result: `crew does not merge PR #${job.autoMerge.pr}: a person asked to stop the job` });
			d.store.save(job);
			return "end";
		}
		return job.autoMerge.next && now(d) < Date.parse(job.autoMerge.next) ? "wait" : look(d, job); // another waiter looked a moment ago
	});
}

async function look(d: MergeDeps, job: Job): Promise<"wait" | "end"> {
	const s = job.autoMerge!;
	const t = now(d);
	const merged = `crew merged PR #${s.pr} (squash, ${short(job.pushedSha)}${job.skipMergeApproval ? ", merged with no person approving" : ""})`;
	const done = (result: string, phase: AutoMergeState["phase"] = "end") => {
		Object.assign(s, { phase, result, polls: 0, since: new Date(t).toISOString() });
		delete s.next;
		d.store.save(job);
		return phase === "end" ? "end" : "wait";
	};
	// Past the phase's time nothing is merged or reverted, also on a catch-up days later: the PR stays as it is, in the summary.
	if (t - Date.parse(s.since) >= AUTO_MERGE_WAIT_MS) {
		const last = s.result ? ` (last look: ${s.result.replace(/^crew waits to merge PR #\d+: |^crew merged PR #\d+ \([^)]*\); /, "")})` : "";
		const result = s.phase === "checks" ? `crew left PR #${s.pr} open: ${AUTO_MERGE_WAIT_MS / 60_000} minutes passed${last}` : `${merged}; crew stopped watching ${s.base} after ${AUTO_MERGE_WAIT_MS / 60_000} minutes${last}`;
		recordCall(d.home, job, "merge", result); // the watch too: the person learns the revert net stopped, and why
		return done(result);
	}
	let look: Look;
	try {
		look = s.phase === "checks" ? await mergeLook(d, job, s) : await watchLook(d, job, s);
	} catch (e) {
		look = { wait: `a GitHub read failed (${e instanceof Error ? e.message.slice(0, 200) : e})` }; // looked at again; never merged on it
	}
	if (look === "merged") s.merged ??= {}; // crew merged: the metrics count it before the watch names the merge commit (#177)
	if (look === "merged" && s.noCi) {
		const result = `${merged}; no CI: the revert net cannot watch it (crew's own test round passed on this commit)`;
		recordCall(d.home, job, "merge", result);
		return done(result);
	}
	if (look === "merged") {
		recordCall(d.home, job, "merge", merged); // in the summary (#182)
		return done(`${merged} and watches ${s.base}'s checks on it`, "watch");
	}
	if ("revert" in look) return (await revertNow(d, job, s, look.revert), d.store.save(job), "end");
	if ("leave" in look && s.phase === "checks") {
		const result = `crew left PR #${s.pr} open: ${look.leave}`;
		recordCall(d.home, job, "merge", result);
		return done(result);
	}
	if ("leave" in look) return done(`${merged}; ${look.leave}`);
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

/** After `crew approve`: a done job goes into auto merge, as the end of a run does, with the merge skip (#267) or with the mergeAfterPerson row off (ADR 0044). */
export const mergeAfterApprove = async (d: MergeDeps, job: Job): Promise<Job> => (job.status === "done" && (job.skipMergeApproval || !asks(readSettings(d.home), "mergeAfterPerson")) ? driveAutoMerge(d, job.id) : job);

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
