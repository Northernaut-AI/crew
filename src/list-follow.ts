import { storeCapReached } from "./budget.ts";
import { jobTier2Sources } from "./ci-checks.ts";
import { readFixablePr, startFixJob } from "./fix-pr.ts";
import { readReviewFix } from "./fix-review.ts";
import { behindBy, changesRequested, prFiles, readListPr } from "./list-pr.ts";
import { type ListEntry, type ListRun, saveList } from "./list-state.ts";
import { listMergeJobStop, listStopNote } from "./list-stops.ts";
import { diffChanges, fetchOrigin } from "./git-base.ts";
import { mergePr, originRepo } from "./pr.ts";
import type { ListDeps } from "./list-run.ts";
import type { Job } from "./types.ts";

// The PR half of a list run, moved from src/list-run.ts (#394): follow an open PR, start fix jobs, merge.

/** Fix checks and review fix jobs a run starts on one PR, together, before it pauses. */
export const MAX_LIST_FIXES = 2;
/** How long a run waits on one PR (or for its issue to start) before it pauses. */
export const LIST_MAX_WAIT_MS = 24 * 3_600_000;

/** The base is fetched first; the head is the commit crew pushed from this checkout, and the PR is not behind its base. */
const localDiff = async (repo: string, base: string, head: string) => diffChanges(repo, (await fetchOrigin(repo, base)).sha, head);


export const now = (d: ListDeps) => (d.now ?? Date.now)();


export function pause(run: ListRun, note: string): "again" {
	Object.assign(run, { status: "paused", note });
	return "again";
}

/** Waits with a note; past LIST_MAX_WAIT_MS on this entry, pauses. */
export function waited(d: ListDeps, run: ListRun, entry: ListEntry, why: string): "again" | "wait" {
	entry.note = why;
	entry.waitingSince ??= new Date(now(d)).toISOString();
	if (now(d) - Date.parse(entry.waitingSince) > LIST_MAX_WAIT_MS) return pause(run, `#${entry.number}: waited ${LIST_MAX_WAIT_MS / 3_600_000} hours: ${why}`);
	return "wait";
}

export type PrNow = Awaited<ReturnType<typeof readListPr>>;

/** The entry's PR while it is open. Merged or closed resolves the entry, and the run goes on with the next issue: undefined. */
export async function openPr(d: ListDeps, run: ListRun, entry: ListEntry): Promise<PrNow | undefined> {
	const n = entry.pr!;
	const pr = await readListPr(await originRepo(run.repo, d.exec), n, d.exec, d.cwd);
	if (pr.state === "OPEN") return pr;
	Object.assign(entry, pr.state === "MERGED" ? { outcome: "merged", note: entry.note?.startsWith("crew merged") ? entry.note : `PR #${n} merged` } : { outcome: "rejected", note: `PR #${n} was closed without a merge: taken as rejected, not fixed` });
	run.index++;
	return undefined;
}

/** The entry's open PR: failing checks or a new change request start a fix job; else wait, or merge. */
export async function checkPr(d: ListDeps, run: ListRun, entry: ListEntry, job: Job | undefined, pr: PrNow): Promise<"again" | "wait"> {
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
