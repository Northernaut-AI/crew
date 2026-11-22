import type { Handoff } from "./ci-types.ts";
import type { StartAt } from "./git-base.ts";
import type { IssueRef } from "./issues.ts";
import type { FileChange } from "./list-stops.ts";
import type { Job } from "./types.ts";

/** Side effects outside the model: git and GitHub. Swappable in tests. */
export interface Actions {
	/** A new branch in your checkout, on `base` (else origin's default branch) with origin's latest commits; else, changing nothing, where its worktree starts (#115, `startAt`). */
	prepareBranch(repo: string, branch: string, base?: string): Promise<StartAt | void>;
	/**
	 * A new worktree on `branch` from origin's default branch, set up per .crew.json; returns its path. Your checkout is untouched. `fix`: a PR fix job: start
	 * from that branch, at `sha` if given, with no setup and no copied files (the PR's code is not trusted yet). `checkMap` (#163) gets the Tier 2 globs of the
	 * risk-map.yml the worktree will have (undefined: no file), before the add, then of the tree (`afterSetup` once a setup ran); it throws to refuse. `start`: what `prepareBranch` returned (#115), already fetched.
	 */
	prepareWorktree(repo: string, branch: string, fix?: { from: string; sha?: string }, checkMap?: (globs: string[] | undefined, afterSetup?: boolean) => void, start?: StartAt): Promise<string>;
	/** Removes the assignment crew made on the job's issue. */
	releaseIssue?(job: Job): Promise<void>;
	/** A comment on issue `n` with the person's gh login, unless theirs already ends with `mark`; its URL either way (#137). `slug`: the issue's repo; none: gh's default repo, as GhBoard. */
	commentIssueOnce?(repo: string, n: number, body: string, mark: string, slug?: string): Promise<string>;
	/** Removes a job's worktree (only after its branch is pushed). */
	removeWorktree(repo: string, dir: string): Promise<void>;
	/** Checked-out branch and its head commit. */
	head(repo: string): Promise<{ branch: string; sha: string }>;
	/** True if `older` is an ancestor of `newer` (fast-forward history). */
	isAncestor(repo: string, older: string, newer: string): Promise<boolean>;
	/** `git status --porcelain` entries (tracked changes and untracked files); empty when clean. */
	uncommitted(repo: string): Promise<string[]>;
	/**
	 * `git add -A` and commit with `message` as the fixed crew identity, no repo hooks; false when there was
	 * nothing to commit. The permission gate can block git add/commit for agents, so crew commits their work.
	 */
	commitAll?(repo: string, message: string, runHooks?: boolean, trackedOnly?: boolean): Promise<boolean>;
	/** Each untracked, not ignored folder that holds no tracked file, with its files (repo-relative, forward slashes): for `strayCopyNote` (#388). */
	untrackedFolders?(repo: string): Promise<{ dir: string; files: string[] }[]>;
	/** Paths changed between two commits (repo-relative, forward slashes). */
	changedFiles(repo: string, from: string, to: string): Promise<string[]>;
	/** Each file changed between two commits, with its status and the lines it lost: for a list run's stops (#96). */
	diffChanges?(repo: string, from: string, to: string): Promise<FileChange[]>;
	/** Which of `paths` the checkout's ignore rules ignore (#188: a force-added git-ignored file stops an unattended push). */
	ignoredPaths?(repo: string, paths: string[]): Promise<string[]>;
	/** The folder `core.hooksPath` names in the checkout, as a glob: a change there stops an unattended push (#188). */
	hooksGlob?(repo: string): Promise<string[]>;
	/** CI: `git diff -U0` between two commits, only for `paths` (empty `paths`: empty diff). */
	diff?(repo: string, from: string, to: string, paths: string[]): Promise<string>;
	/** Commit the remote branch points at, or undefined if it does not exist. `url`: the job's saved push URL instead of `origin`. */
	remoteSha(repo: string, branch: string, url?: string): Promise<string | undefined>;
	/** Push exactly `sha` to the branch. `url`: the job's saved push URL, pushed to without the checkout's config. */
	push(repo: string, branch: string, sha: string, url?: string): Promise<void>;
	/** Local jobs: where `origin` pushes, read before any step. */
	pushUrl?(repo: string): Promise<string | undefined>;
	/** origin's push and fetch URLs as git reads them now, raw (#223: whether origin is a GitHub host, also for a Git LFS job, which saves no push URL). */
	originUrls?(repo: string): Promise<string[]>;
	/** The hosts gh is logged in to, once per process (#223); undefined when gh cannot say. */
	githubHosts?(): Promise<string[] | undefined>;
	/** The real host behind an ssh host or alias (`ssh -G`, review I2); undefined when ssh cannot say. */
	sshHost?(host: string): Promise<string | undefined>;
	/** The open PR of `branch`. With `base`, an open PR into another branch is refused (#40). */
	findPr(repo: string, branch: string, base?: string): Promise<string | undefined>;
	/** The URL of PR `n` when it is open, from this repo (not a fork) and from `branch`. */
	openPr?(repo: string, n: number, branch: string): Promise<string | undefined>;
	/** A reply on review thread `commentId` of PR `n` (#132). */
	replyToReview?(repo: string, pr: number, commentId: number, body: string): Promise<void>;
	/** The bodies of the replies in review thread `commentId` of PR `n` (#132). */
	threadReplies?(repo: string, pr: number, commentId: number): Promise<string[]>;
	/** Whether `branch` on origin still contains commit `sha` (#132: a reply names the pushed commit). */
	branchHas?(repo: string, branch: string, sha: string): Promise<boolean>;
	/** Resolves a review thread by its GraphQL id (#132; off by default). */
	resolveReviewThread?(repo: string, thread: string): Promise<void>;
	/** For a host test run: the tree's changes, and undoing only those that came after (#76). */
	statusEntries?(repo: string): Promise<string[]>;
	discardNew?(repo: string, before: string[], since?: number): Promise<void>;
	/** `draft`: no person approved the push. */
	createPr(repo: string, branch: string, title: string, body: string, base?: string, draft?: boolean): Promise<string>;
	/** URL of an issue, open or closed, with exactly this title. */
	findIssue(repo: string, title: string): Promise<string | undefined>;
	/** Opens an issue with one label or none, in origin's repo, or in `slug` (`host/owner/name`); returns its URL. */
	createIssue(repo: string, title: string, body: string, label?: string, slug?: string): Promise<string>;
	/** (#327) Marks the issue at `issueUrl` as blocked by issue `blocker` of the same repo, with GitHub's own dependency link. A gh failure rejects. */
	blockIssue?(repo: string, issueUrl: string, blocker: number): Promise<void>;
	/** Issues or PRs of origin's repo, or of `slug`, newest first, for crew's own duplicate checks (#114, #118): `gh issue list` / `gh pr list`, with `search` as GitHub's search text. */
	searchIssues?(repo: string, o: { kind: "issue" | "pr"; state: "open" | "all"; limit: number; search?: string; slug?: string }): Promise<IssueRef[]>;
	/** Assigns issue `n` of origin's repo, or of `slug`, to the logged-in user (GhBoard.assign); false when they were assigned already. */
	assignIssue?(repo: string, n: number, slug?: string): Promise<boolean>;
	/** `host/owner/name` of the repo `gh pr create` opens a PR in from this checkout: gh's default repo, which in a fork clone can be upstream (#114). */
	prRepo?(repo: string): Promise<string>;
	/** Local jobs (#131): fetches `base` (else origin's default branch) into origin/<base>; its name and commit. A failed fetch throws. */
	fetchBase?(repo: string, base?: string): Promise<{ base: string; sha: string }>;
	/** The files that conflict when `sha` merges into HEAD, from `git merge-tree` (no file is touched); empty: it merges cleanly. */
	mergeConflicts?(repo: string, sha: string): Promise<string[]>;
	/** Merges `sha` into the checked-out branch as a merge commit, as crew (identity, no repo hooks). `noCommit`: stops before the commit, conflicts left in the files. */
	merge?(repo: string, sha: string, message: string, noCommit?: boolean): Promise<void>;
	/** `git merge-base a b`. */
	mergeBase?(repo: string, a: string, b: string): Promise<string>;
	/** Aborts crew's own merge of `sha` if it is in progress (a rejected job); true if it did. */
	abortMerge?(repo: string, sha: string): Promise<boolean>;
	/** The first merge commit in `sha..head` that descends from `sha`: the merge of `sha` (#94). */
	firstMerge?(repo: string, sha: string, head: string): Promise<string | undefined>;
	/** The commit a merge in the tree waits to conclude (MERGE_HEAD), if any. */
	mergeInProgress?(repo: string): Promise<string | undefined>;
	/** Paths with unmerged entries in the index: a merge whose conflicts are not resolved yet. */
	unmergedFiles?(repo: string): Promise<string[]>;
	/** `git log` of from..to for `paths`, one `<short sha> <subject>` line per commit, at most 10. */
	commitsTouching?(repo: string, from: string, to: string, paths: string[]): Promise<string[]>;
	/** The judge's checkpoint (#208, src/git-checkpoint.ts): the tree as a commit on `ref`, branch and index untouched; its sha. */
	checkpoint?(repo: string, ref: string, message: string): Promise<string>;
	/** The tree back to checkpoint `sha` and the job `branch` to its parent `head`, only while HEAD is that branch; `clean`: also remove untracked files it does not hold. */
	restoreCheckpoint?(repo: string, sha: string, head: string, clean: boolean, branch: string): Promise<void>;
	/** Checks out `branch` again (#179: a worker left the job branch). */
	checkout?(repo: string, branch: string): Promise<void>;
	/** Deletes crew's checkpoint refs (`refs/crew/checkpoints/...`) when the job ends (#208). */
	dropRefs?(repo: string, refs: string[]): Promise<void>;
	/** Every local branch and its tip (`git for-each-ref refs/heads`), at a worker or reviewer step's start (#179: a left branch is put back only when it moved nothing). */
	branchTips?(repo: string): Promise<Record<string, string>>;
	/** The judge's diff: `git diff --stat` and the diff from `from` to the tree, cut to `max` characters. */
	diffSummary?(repo: string, from: string, max: number): Promise<string>;
	/** CI: the branch the job started from, known after prepareBranch; the job saves it as `prBase`. */
	base?: string;
	/** CI hand-off: writes the branch as a bundle plus handoff.json to `dir`; nothing is pushed. */
	handoff?(repo: string, dir: string, h: Omit<Handoff, "base">): Promise<void>;
}
