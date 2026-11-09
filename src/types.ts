import type { CiState, Handoff } from "./ci-types.ts";
import type { FileChange } from "./list-stops.ts";
import type { StartSetup } from "./flow-new-job.ts";
import type { IssueRef } from "./issues.ts";
import type { ReviewComment } from "./fix-review.ts";
import type { Answer, AutoMergeState, Checkpoint, JudgeCall } from "./layers-types.ts";
import type { JobEvent } from "./job-events.ts";
import type { StartAt } from "./git-base.ts";

/** CI data, in src/ci-types.ts for the file limit. */
export type { CiState, Handoff, Scenario } from "./ci-types.ts";
/** In src/issues.ts, src/flow-new-job.ts and src/fix-review.ts for the file limit. */
export type { IssueRef } from "./issues.ts";
export type { StartSetup } from "./flow-new-job.ts";
/** The engine contract, in src/engine-types.ts for the file limit. */
export type { Engine, StepRequest, StepResult } from "./engine-types.ts";
export type { ReviewComment } from "./fix-review.ts";
export type { Answer, AutoCause, AutoMergeState, Checkpoint, JudgeCall } from "./layers-types.ts";

/** `triager` (#114): reads the repo's issues and PRs that crew lists, before a New job starts, and answers whether the work exists. */
export type Role = "planner" | "reproducer" | "worker" | "reviewer" | "coach" | "triager";

export type JobStatus =
	| "planning"
	| "awaiting_plan_approval"
	/** CI only: the reproducer adds a failing test, then crew checks it fails. */
	| "reproducing"
	| "working"
	| "reviewing"
	| "awaiting_push_approval"
	| "pushing" | "done"
	| "needs_human"
	/** Tier 2 work: a written proposal, no code pushed (CI, or `tier2: proposal`). */
	| "proposal"
	/** CI hand-off only: the reviewed, tested fix is in the hand-off folder; `crew publish` pushes it. */
	| "ready"
	| "over_budget" | "failed" | "cancelled";

export type StepStatus = "running" | "done" | "failed";
/** What CREW_ENGINE names (src/engines/select.ts). */
export type EngineKind = "pi" | "durable" | "claude";

export interface Step {
	role: Role;
	round: number;
	sessionId: string;
	model: string;
	status: StepStatus;
	startedAt: string;
	endedAt?: string;
	output?: string;
	cost: number;
	error?: string;
	/** Worker only: branch head before the step, to prove this round made new commits. */
	headBefore?: string;
	/** Worker: branch head after the step (lets crew improve replay a round's exact result). Reviewer: the commit it looked at. */
	headAfter?: string;
	/** Tool calls Pi reported, the commands the permission gate blocked (one line, at most 120 chars each), and the refusals that are no whole ask (#221). */
	toolCalls?: number;
	blocked?: string[];
	otherRefusals?: number;
	/** Tier 2 paths the permission gate refused to let the step change (#99). */
	tier2Blocked?: string[];
	/** Commands the gate refused only for want of a Jev answer, as the gate compares them (#101). A person may grant them once. */
	asks?: CommandAsk[];
	/** The same kind of refusal, but no grant is possible (`why`): a person runs them, or denies them (#101). */
	ungrantable?: CommandAsk[];
	/** What the gate refused for touching crew's own state: the command, else the tool's name. */
	crewStateBlocked?: string[];
	/** The one-time grant this step ran with (#101): kept here for the record once the job's grant is cleared. */
	granted?: string[];
	/** The step's own model could not serve it (#117): that model, and why. `model` is then the fallback the step ran on. */
	fallbackFrom?: { model: string; reason: string };
	/** Each time the fallback failed too (#117): that fallback, and the error, which names both models. The step then went back to its own model. */
	fallbackFailed?: { model: string; error: string }[];
	/** The person's earlier grants in this repo that the gate allowed this step, exactly (#180, src/decisions.ts). */
	precedents?: string[];
	/** The judge's call on what this step asked (#208, src/flow-judge.ts); its cost is in `cost`. */
	judge?: JudgeCall;
	/** Why the step runs on another model than its role's (#181: a reviewer on the model that wrote the code). */
	modelWhy?: string;
}

/** Why a refused Jev ask cannot be granted (jevAsk; "environment reader": the gate refuses it before any grant, `markEnvReaders`). "one word", "ends with an option": job files before #158. */
export type NotGrantable = "too long" | "hidden character" | "one word" | "ends with an option" | "environment reader";
/** A command the gate could not check, its reason's title ("Unchecked command (Jev unavailable)"), `why` no grant is possible, `secrets`: it reads the environment, so may print secrets (N4). */
export interface CommandAsk {
	command: string;
	reason: string;
	why?: NotGrantable;
	secrets?: true;
	/** Jev's rating, from the gate log or the refusal's percent, or "unavailable"; absent: no Jev was asked (#208's judge reads it). */
	jev?: number | "unavailable";
}

/** A refused command waiting for a person (#101, ADR 0014): which step asked. */
export interface PendingCommand extends CommandAsk {
	role: Role;
	round: number;
	/** You rejected it before in this repo (#180): asked again because the job parked for other commands; an approve replaces that answer. */
	rejectedBefore?: true;
}

export interface Job {
	id: string;
	task: string;
	repo: string;
	branch: string;
	status: JobStatus;
	round: number;
	steps: Step[];
	costTotal: number;
	costCap: number;
	createdAt: string;
	updatedAt: string;
	verdict?: "APPROVE" | "REQUEST CHANGES" | "NEEDS HUMAN";
	note?: string;
	prUrl?: string;
	/** Branch the PR targets (`crew approve --base`); unset means main. Saved, so a resume keeps it. */
	prBase?: string;
	/** Where to continue after a failure (set when status becomes "failed"). */
	resumeFrom?: JobStatus;
	/** Commit the last completed review looked at. Only this exact commit may be pushed. */
	reviewedSha?: string;
	/** Commit that was pushed (push is skipped on resume once set and still current). */
	pushedSha?: string;
	/** Fixing a failing PR (`crew fix-pr`): the PR's own branch on origin. Crew pushes here, so the open PR updates; `branch` stays the job's local branch. */
	pushTo?: string;
	/** `proposal`: a plan that touches Tier 2 ends the job as a proposal, with no code written (settings `tier2`, #100). */
	tier2?: "proposal";
	/** The job ended as `proposal` (#137). Kept after an accept or a reject, so a board pass does not pick its issue again. */
	proposed?: true;
	/** A person accepted the proposal: the URL of the comment crew posted on the issue. The job is `done` and gives its issue back. */
	proposalUrl?: string;
	/** `host/owner/name` of the repo the board issue came from (its URL), which in a fork clone is upstream, not origin (#137). */
	issueRepo?: string;
	/** Local jobs: commands the permission gate allows without Jev, as in CI: the repo's pack commands and test command (#69). */
	allowedCommands?: string[];
	/** The repo's own script commands (#176, src/repo-scripts.ts), read from the start commit once, at the start; the gate gets them as exact grants. */
	repoCommands?: string[];
	/** Started with no permission gate (crew-plain): kept on the job, so its profile outlives its pruned run records (#45). */
	plain?: boolean;
	/** The engine the job started on (CREW_ENGINE, #194): approve and resume run on it, whatever CREW_ENGINE says then. Absent: a job saved before, which follows CREW_ENGINE. */
	engine?: EngineKind;
	/** A conflict fix (#94): the PR's base branch, which crew merges into the PR's branch before the plan. Saved at once, so a job cut off before its merge started still starts it on resume. */
	mergeBase?: string;
	/** A New job with triage (#114): its start options, until the triage lets the setup run (a person may approve it in another process). */
	startOptions?: StartSetup;
	/** The number of the PR a fix job fixes: its push checks that this PR is still open. */
	fixPr?: number;
	/** A review fix (`crew fix-pr --reviews`, #132): the review threads it answers. Crew replies on each after the push. */
	reviewComments?: ReviewComment[];
	/** A fix job: what the person should know at the plan approval (a review fix: threads crew could not check; a conflict fix: Tier 2 files in the conflict, #94). */
	reviewNote?: string;
	/** GitHub issue this job works on (crew board). The PR closes it. */
	issue?: number;
	/** The list run that started this job (#96, ADR 0012): its plan and push skip only with this, and its PR opens ready to merge. */
	listRun?: string;
	/** A person started this board job for one issue they picked, and turned its skips on for this job only (#123, ADR 0008): its plan and push skip only with this. */
	handPickedSkips?: boolean;
	/** A New job with triage on (#114) waits at needs_human for a person: its triager could not decide, or a gh call failed. Approve: crew creates and assigns the issue, then starts. */
	triage?: "asks";
	/** Crew opened `issue` for this New job's task (#114): a reject says it stays open. */
	issueOpened?: true;
	/** Crew assigned the issue to the logged-in user, so a cancel removes it. Absent on an older job, and when the user was assigned already. */
	assignedByCrew?: boolean;
	/** Set when the job runs in its own git worktree: the main checkout it came from. `repo` is the worktree. */
	baseRepo?: string;
	/** Where the job's base came from when your checkout could not start it (#115, `StartAt`): said once, at its first stop. */
	startNote?: string;
	/** Local jobs: `origin`'s push URL, read from the main checkout before any step, so a step cannot redirect the push (#80). */
	pushUrl?: string;
	/** The push URL crew last pushed to from this folder, when `pushUrl` differs from it: an unattended push stops (#80). */
	pushUrlWas?: string;
	/** Local jobs (#159): risk-map.yml's Tier 2 globs, read once from the main checkout at the start (`{}`: no file, the built-in list). Crew's checks and the gate use it for the whole job. */
	riskMap?: { globs?: string[] };
	/** Local jobs: the test command, read once from the main checkout before any step. A worker can edit the job's own copy. */
	testCommand?: string;
	/** A person opted in (`runTests` or `crew run --run-tests`): crew runs `testCommand` on the host. Jobs saved without it never do (#76). */
	runTests?: boolean;
	/** Exit code of `testCommand` before the first worker step. Not 0: the suite already failed, so it cannot block this job. */
	testsBefore?: number;
	/** The last run of `testCommand` on a job commit. `output` (the end, cleaned) only when it failed. `setupChanged`: test setup files the diff changed or deleted, so a pass does not prove much (#81). */
	tested?: { sha: string; exitCode: number; output?: string; setupChanged?: string[] };
	/** Worker rounds in a row that went to fixing a failing test. */
	testFixes?: number;
	/** Set for headless CI jobs (`crew run --ci`). */
	ci?: CiState;
	/** What steps reported outside their task. Crew files these: the permission gate keeps steps from sending anything out. */
	findings?: Finding[];
	/** Issue blocks crew could not use, and why. */
	findingProblems?: string[];
	/** `--no-issues` (local jobs): pushing files nothing; `crew issues <job> --file` still does. */
	noIssues?: boolean;
	/** New job with `fileEnhancements` (#118): ideas are filed after each step that ends cleanly, not when the job stops. Read once at the start. */
	fileEnhancements?: boolean;
	/** The flags or the global settings, read once at the start, never from the repo: the plan passes with no person. */
	skipPlanApproval?: boolean;
	/** Same source: an approving review goes on to push and open a PR with no person. */
	skipPushApproval?: boolean;
	/** The skips that came from the proof of the gate alone (#188), proven again in the job's tree once it exists (fix round 4). */
	skipsByProof?: ("plan" | "push")[];
	/** Jobs saved before the two flags above: both approvals skipped. Never set on a new job. */
	autoApprove?: boolean;
	/** Crew went on to push with no person approving it (skipped push approval): the PR opens as a draft. */
	autoPushed?: boolean;
	/** `--model`: this job's models, over the settings and `.crew.json`. */
	models?: Partial<Record<Role, string>>;
	/** A Claude Code job's models and fallbacks as its config had them at the start (fix-INT1): its steps run on these, never on a later `.crew.json` in its tree. */
	startModels?: { models: Record<Role, string>; fallbacks?: Partial<Record<Role, string>> };
	/** Local sandbox container (`crew-<id>`) the job's steps run `bash` in; removed when the job ends. */
	sandbox?: string;
	/** The sandbox settings from `.crew.json` at the job's first step; every container of the job uses these. */
	sandboxCfg?: { image: string; network: "none" | "bridge" };
	/**
	 * Local jobs, not fix jobs (#131): at the start, the commit the branch starts from (HEAD after setup: origin/<base>, or your local base when it is
	 * ahead); then the newest commit of origin/<base> the branch has. A job saved before has none until its next sync point (`git merge-base HEAD origin/<base>`).
	 */
	syncedSha?: string;
	/**
	 * The last time origin/<base> moved past `syncedSha` (src/base-sync.ts): its commit, and the worker round that tests or
	 * resolves the merge. `files`: the merge conflicts there, so the job stopped at needs_human; `held`: crew merged it
	 * MAX_SYNC_MERGES times already, so the job stopped at needs_human. `round` is set once a person approved. `started`: crew
	 * started the merge for the resolve round and it is not finished: a reject aborts only that one.
	 */
	syncMerge?: { base: string; sha: string; round?: number; files?: string[]; held?: boolean; started?: boolean; /** A conflict fix (#94): the merge commit, for the reviewer's `git show --remerge-diff`. */ commit?: string };
	/** Merges of the base branch crew made in this job: past MAX_SYNC_MERGES, a person decides on each more (#131). */
	syncMerges?: number;
	/**
	 * Park and ask (#101, ADR 0014), never for a CI job. `pendingCommands`: what the job waits on at needs_human. `grants`: what
	 * `crew approve` allowed, for the one step that runs again (that role and round); cleared when that step finishes. Only crew's
	 * approve writes them, from the panel or the CLI, into the job file the gate keeps steps out of. `deniedCommands`: what a
	 * person refused; later steps are told not to run them, and they never park the job again. `denyReasons`: what the person
	 * said when they refused, for those later steps (as data). `ranByPerson`: commands no grant could allow (`why`), which a person
	 * approved going on without (they ran them, or chose not to); later steps are told so, and they never park the job again.
	 */
	pendingCommands?: PendingCommand[];
	grants?: { role: Role; round: number; commands: string[] };
	deniedCommands?: string[];
	denyReasons?: string[];
	ranByPerson?: string[];
	/** `crew approve --result` from needs_human (#101): what the person did or found, for the next worker or reviewer prompt (as data). Cleared when that step finishes. */
	personResult?: string;
	/** Worked out at each step start: every command the gate cannot check will park this job (no Jev key and no allowed list, or an engine with no Jev; #69). `crew status` and the job page show it. */
	gateWarning?: string;
	/** The layers before a person (#208, #179, ADR 0023): what crew answered without one, the causes it tried once, the person's precedents for this repo as of the last step, the judge's checkpoints. */
	answers?: Answer[];
	autoTried?: string[];
	precedents?: { granted: string[]; rejected: string[] };
	checkpoints?: Checkpoint[];
	/** Every local branch's tip at the last worker or reviewer step's start (`Actions.branchTips`, #179). */
	branchTips?: Record<string, string>;
	/** The judge's model calls in this job (#208: at most MAX_JUDGE_CALLS). */
	judgeCalls?: number;
	/** #181: a review ran on the model that wrote the code, as no other was set; the PR body says so. */
	sameModelReview?: true;
	/** A person approved something in this job (`crew approve`): crew never merges its PR on its own (#116). */
	personApproved?: true;
	/** A Claude Code step of this job failed its live hook check (#195): a tool may have run unchecked, so no proof of the gate (ADR 0024). */
	gateUnseen?: true;
	/** Auto merge and the revert net (#116, #189, src/auto-merge.ts). */
	autoMerge?: AutoMergeState;
	/** Each stop for a person and each person's answer (#177, src/job-events.ts). Absent: a job saved before, whose touches are unknown. */
	events?: JobEvent[];
}

/** One bug or idea from a step's `crew-issues` block, checked and cleaned (model text). */
export interface Finding {
	/** Also the GitHub label. */
	kind: "bug" | "enhancement";
	title: string;
	/** file:line references. */
	where: string;
	impact: string;
	fix: string;
	/** The issue it became, or the one that already had this title. */
	issueUrl?: string;
	duplicate?: boolean;
	/** Why the last attempt failed. */
	error?: string;
}

/** Runs the target repo's test command; crew's own pass/fail signal, never the model's. */
export type TestRunner = (repo: string, command: string) => Promise<{ exitCode: number; output?: string }>;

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

/** `findPr`: the open PR of a job branch goes into another branch than the job's base (#40). The job waits for a person. */
export class PrBaseMismatch extends Error {
	/** The open PR that goes into another branch. */
	readonly url: string;
	constructor(message: string, url: string) {
		super(message);
		this.url = url;
	}
}
