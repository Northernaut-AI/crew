import { jobTier2Globs, tier2Hits } from "./ci-checks.ts";
import { noCommitsNote } from "./flow-stops.ts";
import { stopEvent } from "./job-events.ts";
import { fewFiles, testsLocally } from "./flow-steps.ts";
import type { Actions, Job, Step } from "./types.ts";

/**
 * A local job keeps up with its base branch while it runs (#131). The job saves `syncedSha`, the newest origin/<base> commit
 * its branch has. At each sync point crew fetches origin/<base>; when it moved past what the branch has:
 *
 *   no conflict (`git merge-tree`, which writes no file) -> crew merges it as a merge commit (never a rebase, so never a force
 *     push), then the merged code is tested (crew's own test run with `runTests`, else a worker round) and reviewed
 *   conflict -> needs_human, with the files and the commits on <base> that touched them
 *     crew approve -> crew starts the merge, a worker round resolves the conflicts, crew commits it, the reviewer checks it
 *     merged by hand, then approve -> the review
 *   crew merged it MAX_SYNC_MERGES times already, or the tree has uncommitted changes -> needs_human; approve goes on
 *
 * Sync points: before each worker round after the first, when a review approves (before push approval), and at the push.
 * PR fix jobs follow their PR's base (ADR 0011) and CI jobs start fresh for a short run: neither syncs.
 *
 * A conflict fix (`crew fix-pr --conflicts`, #94) is a PR fix job that merges once, at its start: crew merges origin/<base> into
 * the PR's branch (conflicts left in the files, or a merge commit when it merges cleanly), and worker round 1 is the resolve round
 * above. Then it follows its PR's base as any fix job.
 */

/** Each merge costs a round and a review: past this many in one job, a person decides on each more (a busy main). */
export const MAX_SYNC_MERGES = 2;

export const syncs = (job: Job): boolean => !job.ci && !job.pushTo;

type SyncActions = Actions & Required<Pick<Actions, "fetchBase" | "mergeConflicts" | "merge" | "mergeBase" | "commitsTouching">>;
const canSync = (a: Actions): a is SyncActions => !!(a.fetchBase && a.mergeConflicts && a.merge && a.mergeBase && a.commitsTouching);

const mergeMessage = (job: Job, base: string) => `Merge origin/${base} into ${job.pushTo ?? job.branch} (crew)`;

/** Stops the job at needs_human with `note`; true, so the dispatcher goes on from the new status. */
function hold(job: Job, note: string, save: () => void): true {
	Object.assign(job, { status: "needs_human", note, stopCause: "baseConflict" }); // its row in the list of stops (ADR 0036)
	delete job.resumeFrom;
	stopEvent(job); // a hold waits for a person as a stop does: its own cause for the answer (#177)
	save();
	return true;
}

/** `git merge` refuses, or mixes in, changes left in the tree: a person commits or removes them first. */
async function dirtyStop(actions: Actions, job: Job, save: () => void): Promise<boolean> {
	const loose = await actions.uncommitted(job.repo);
	return loose.length > 0 && hold(job, `uncommitted changes in the tree, so crew cannot merge the base branch in: ${fewFiles(loose)}: commit or remove them, then approve`, save);
}

/**
 * Files to which `from..head` added conflict markers: `<<<<<<<` or `>>>>>>>` in every file it changed, and in the files that had
 * conflicts (`conflicted`) also `|||||||` (diff3) and a line that is only `=======`, which elsewhere can be a heading underline.
 */
async function markersLeft(actions: Actions, job: Job, from: string | undefined, head: string, conflicted: string[] = []): Promise<string[]> {
	if (!actions.diff || !from) return [];
	const changed = await actions.changedFiles(job.repo, from, head);
	const diff = changed.length ? await actions.diff(job.repo, from, head, changed) : "";
	let file = "";
	const hits = new Set<string>();
	for (const line of diff.split("\n")) {
		const header = /^diff --git a\/.* b\/(.*)$/.exec(line);
		if (header) file = header[1];
		else if (/^\+(<<<<<<<|>>>>>>>)( |\r?$)/.test(line) || (conflicted.includes(file) && /^\+(\|\|\|\|\|\|\|( |\r?$)|=======\r?$)/.test(line))) hits.add(file);
	}
	return [...hits];
}

/**
 * At the start, after the branch or worktree setup fetched origin/<base>: the commit the branch starts from. A conflict fix (#94,
 * `mergeBase`): crew starts the merge of origin/<mergeBase>, so the plan already sees the conflicts. Returns why the job cannot
 * start (it is then cancelled, never failed: a resume would plan without the merge). `syncedSha` is the merged base from here, so
 * the reviewer's diff (`reviewBase`) is the PR's change on the new base, with the resolutions, not the base's own history.
 */
export async function startSync(actions: Actions, job: Job, mergeBase?: string, home?: string): Promise<string | undefined> {
	if (syncs(job) && canSync(actions)) job.syncedSha = (await actions.head(job.repo)).sha;
	if (mergeBase === undefined || !job.pushTo) return undefined;
	try {
		if (!canSync(actions)) throw new Error("these actions cannot merge");
		const { base, sha } = await actions.fetchBase(job.repo, mergeBase);
		const head = (await actions.head(job.repo)).sha;
		if (await actions.isAncestor(job.repo, sha, head)) return `${job.pushTo} already has origin/${base} (${sha.slice(0, 7)}): there is nothing to merge`;
		const files = await actions.mergeConflicts(job.repo, sha);
		await actions.merge(job.repo, sha, mergeMessage(job, base), files.length > 0); // exit 1 with this merge waiting is the conflict; anything else throws
		job.syncMerge = { base, sha, round: job.round, ...(files.length ? { files, started: true } : { commit: (await actions.head(job.repo)).sha }) };
		job.syncMerges = 1;
		job.syncedSha = sha;
		const tier2 = home === undefined ? [] : tier2Hits(files, jobTier2Globs(job, home));
		if (tier2.length) job.reviewNote = `the conflict includes Tier 2 file${tier2.length === 1 ? "" : "s"} (${fewFiles(tier2)}), which a crew step cannot change: approve only if a person resolves ${tier2.length === 1 ? "it" : "them"}, or reject`;
		return undefined;
	} catch (e) {
		return `the merge of origin/${mergeBase} could not start: ${e instanceof Error ? e.message : e}`;
	}
}

/**
 * A sync point. `at`: "worker" before a worker round, which then goes on with the merge in its prompt; "push" after an approving
 * review or at the push, where the merged code goes back to the tests or a worker round, then a review. True when the status
 * changed (the dispatcher goes on from there). A failed fetch throws: the job fails, and a resume tries again.
 */
export async function syncBase(actions: Actions, job: Job, at: "worker" | "push", save: () => void): Promise<boolean> {
	if (!syncs(job) || !canSync(actions)) return false;
	const { base, sha } = await actions.fetchBase(job.repo, job.prBase);
	const head = (await actions.head(job.repo)).sha;
	job.syncedSha ??= await actions.mergeBase(job.repo, head, sha); // a job saved before #131
	if (await actions.isAncestor(job.repo, sha, head)) {
		job.syncedSha = sha; // base did not move, or it is merged already (by hand, say)
		save();
		return false;
	}
	const merges = job.syncMerges ?? 0;
	const approved = job.syncMerge?.held && job.syncMerge.round === job.round; // a person approved one more merge
	if (merges >= MAX_SYNC_MERGES && !approved) {
		job.syncMerge = { base, sha, held: true };
		return hold(job, `${base} keeps moving: it moved again (to ${sha.slice(0, 7)}) after crew merged it ${merges} times in this job. Approve to merge it once more, then the tests and a review, and on to push approval; or merge it yourself and approve; or reject`, save);
	}
	const files = await actions.mergeConflicts(job.repo, sha);
	if (files.length) {
		const commits = (await actions.commitsTouching(job.repo, job.syncedSha, sha, files)).map((c) => c.slice(0, 90));
		job.syncMerge = { base, sha, files };
		return hold(job, `origin/${base} moved to ${sha.slice(0, 7)} and conflicts with this branch in ${fewFiles(files)}. Commits on ${base} that touched them: ${commits.join("; ") || "none listed"}. Approve to let a worker resolve the conflicts (the reviewer then checks it), or merge origin/${base} into ${job.branch} yourself, resolve, commit, then approve`, save);
	}
	if (await dirtyStop(actions, job, save)) return true;
	await actions.merge(job.repo, sha, mergeMessage(job, base));
	job.syncedSha = sha;
	job.syncMerges = merges + 1;
	if (at === "push") {
		// The approving review read other code: a new round tests and reviews the merged result.
		job.round += 1;
		job.verdict = job.reviewedSha = undefined;
		delete job.testFixes;
		job.status = testsLocally(job) ? "reviewing" : "working";
	}
	job.syncMerge = { base, sha, round: job.round };
	save();
	return at === "push";
}

/** Top of a worker round: the round that resolves a conflict starts crew's merge; any round after the first is a sync point. */
export async function beforeWorker(actions: Actions, job: Job, save: () => void): Promise<boolean> {
	if (!syncs(job) || !canSync(actions) || job.steps.some((s) => s.role === "worker" && s.round === job.round)) return false; // a cut-off round goes on as it was
	const m = job.syncMerge;
	if (m?.round === job.round && !m.held) {
		if (!m.files) return false;
		// Resumed before the worker step was saved: the merge already waits in the tree, with its conflicts.
		if (m.started && (await actions.mergeInProgress?.(job.repo)) === m.sha) return false;
		// The worker may not be able to run git (the gate, a sandbox's read-only .git): crew merges, the worker edits, crew commits.
		if (await dirtyStop(actions, job, save)) return true;
		await actions.merge(job.repo, m.sha, mergeMessage(job, m.base), true);
		m.started = true;
		job.syncMerges = (job.syncMerges ?? 0) + 1;
		save();
		return false;
	}
	if (!job.steps.some((s) => s.role === "worker" && s.status === "done")) return false; // the first round: the job just started from the latest base
	return syncBase(actions, job, "worker", save);
}

/** The commit message for the round that resolves a conflict: crew's commit concludes the merge. */
export const mergeRoundMessage = (job: Job): string | undefined => (job.syncMerge?.round === job.round && job.syncMerge.files ? mergeMessage(job, job.syncMerge.base) : undefined);

/**
 * Why a worker round stops at needs_human, after crew's commit, or undefined. A round that only checked a clean merge may leave
 * nothing to commit. A round that resolved a conflict must have concluded the merge, with no conflict marker left.
 */
export async function workerRoundStop(actions: Actions, job: Job, step: Step, head: string, advanced: boolean): Promise<string | undefined> {
	const m = job.syncMerge;
	if (m?.round !== job.round || m.held) return advanced ? undefined : noCommitsNote(job, step);
	const merged = await actions.isAncestor(job.repo, m.sha, head);
	if (merged) job.syncedSha = m.sha;
	delete m.started; // the round is over: a merge in the tree from now on is not crew's to abort
	if (!m.files) return undefined;
	if (!advanced || !merged) return `the worker round did not finish the merge of origin/${m.base} (${m.sha.slice(0, 7)}): merge it into ${job.branch} yourself, resolve, commit, then approve`;
	const markers = await markersLeft(actions, job, step.headBefore, head, m.files);
	if (markers.length) return `the merge commit still has conflict markers in ${fewFiles(markers)}: fix them by hand, commit, then approve`;
	if (job.mergeBase && step.headBefore) {
		m.commit = await actions.firstMerge?.(job.repo, m.sha, head); // the merge itself, for the reviewer's `git show --remerge-diff` (#94)
		return oneSideKept(actions, job, m.files, m.sha, step.headBefore, head);
	}
	return undefined;
}

/**
 * A conflict fix (#94): a conflicted file that ended up exactly as one side had it. Keeping one side can be right, but it can also
 * drop the other side's change to make the merge go through, which a diff from the merged base does not show. A person decides.
 */
async function oneSideKept(actions: Actions, job: Job, files: string[], base: string, pr: string, head: string): Promise<string | undefined> {
	const [fromBase, fromPr] = await Promise.all([actions.changedFiles(job.repo, base, head), actions.changedFiles(job.repo, pr, head)]);
	const kept = files.flatMap((f) => (!fromBase.includes(f) ? [`${f} (as on ${job.syncMerge?.base ?? "the base"})`] : !fromPr.includes(f) ? [`${f} (as on ${job.pushTo ?? "the PR branch"})`] : []));
	if (!kept.length) return undefined;
	return `the resolution keeps only one side of ${fewFiles(kept)}: that can be right, but it may drop the other side's change. Check it (git show --remerge-diff ${job.syncMerge?.commit?.slice(0, 12) ?? "the merge commit"}), fix it if needed and commit, then approve; or reject`;
}

/**
 * Before `crew approve` commits what a person did on a needs_human job: a merge with unresolved conflicts is never committed
 * (its markers would go to the review). True when the job stays at needs_human, with a note that says so.
 */
export async function unfinishedMerge(actions: Actions, job: Job, save: () => void): Promise<boolean> {
	const files = (await actions.unmergedFiles?.(job.repo)) ?? [];
	return files.length > 0 && hold(job, `a merge in the tree still has conflicts in ${fewFiles(files)}: finish it (resolve, git add, commit) or abort it (git merge --abort) first, then approve`, save);
}

/**
 * `crew approve` of a conflict fix (#94, #164), after crew committed the person's hand edits: its merge commit, found again as
 * `workerRoundStop` does, for the reviewer's `git show --remerge-diff`, also when a person resolved a stopped round by hand. With
 * none (the merge was aborted, never committed, or rebased or squashed away), true: the job stays at needs_human, as a branch
 * with no merge is no conflict fix to review.
 */
export async function conflictFixMerge(actions: Actions, job: Job, save: () => void): Promise<boolean> {
	const m = job.syncMerge;
	if (!job.mergeBase || !m || !actions.firstMerge) return false;
	m.commit = await actions.firstMerge(job.repo, m.sha, (await actions.head(job.repo)).sha);
	return !m.commit && hold(job, `${job.branch} has no merge commit of origin/${m.base} (${m.sha.slice(0, 7)}): the merge was aborted or not committed, or rebased or squashed away (a branch with no merge), so there is no conflict fix to review. Merge origin/${m.base} into ${job.branch} yourself, resolve, commit, then approve; or reject`, save);
}

/**
 * `crew approve` of a job stopped on a conflict or at MAX_SYNC_MERGES: merged by hand, it goes to the review; else a worker
 * round resolves the conflict, or (`held`) the next worker round's sync point merges once more. Else `to`.
 */
export async function afterSyncStop(actions: Actions, job: Job, to: "working" | "reviewing"): Promise<"working" | "reviewing"> {
	const m = job.syncMerge;
	if (!(m?.files || m?.held) || m.round !== undefined || !syncs(job)) return to;
	m.round = job.round;
	const head = (await actions.head(job.repo)).sha;
	if (!(await actions.isAncestor(job.repo, m.sha, head))) return "working";
	// Merged by hand. Refused, as a bad --base is, so the job waits as it was: its markers must not reach a review.
	const markers = await markersLeft(actions, job, job.syncedSha, head, m.files);
	if (markers.length) throw new Error(`the merge you made still has conflict markers in ${fewFiles(markers)}: fix them, commit, then approve`);
	job.syncedSha = m.sha;
	return "reviewing";
}

/**
 * `crew reject`: crew aborts the merge it started for a resolve round, so the checkout is not left in the middle of it. A merge
 * a person started (and maybe resolved, not yet committed) is theirs: it stays, and the note says so. A failure is said too.
 */
export async function abortSyncMerge(actions: Actions, job: Job, save: () => void): Promise<void> {
	const m = job.syncMerge;
	if (!syncs(job) || !actions.mergeInProgress) return;
	const inTree = await actions.mergeInProgress(job.repo);
	if (!inTree) return;
	const say = (text: string) => ((job.note = `${job.note ?? ""}; ${text}`), save());
	if (!m?.started || inTree !== m.sha || !actions.abortMerge) return say(`the checkout ${job.repo} is still in the middle of a merge, which crew left as it is: commit it, or undo it with git merge --abort`);
	await actions.abortMerge(job.repo, m.sha).then(
		() => {
			delete m.started;
			save();
		},
		(e) => say(`crew could not abort its merge of origin/${m.base} (${e instanceof Error ? e.message : e}): run git merge --abort in ${job.repo}`),
	);
}
