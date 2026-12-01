import type { CiState } from "./ci-types.ts";
import type { CostCap } from "./config.ts";
import type { StartSetup } from "./flow-new-job.ts";
import type { ReviewComment } from "./fix-review.ts";
import type { Answer, AutoMergeState, Checkpoint, JudgeCall } from "./layers-types.ts";
import type { JobEvent } from "./job-events.ts";
import type { PickedPhases } from "./pick-phases.ts";
import type { StopId } from "./stops.ts";

/** CI data, in src/ci-types.ts for the file limit. */
export type { CiState, Handoff, Scenario } from "./ci-types.ts";
/** In src/issues.ts, src/flow-new-job.ts and src/fix-review.ts for the file limit. */
export type { IssueRef } from "./issues.ts";
export type { StartSetup } from "./flow-new-job.ts";
/** The git and GitHub actions, in src/actions-types.ts for the file limit. */
export type { Actions } from "./actions-types.ts";
/** The engine contract, in src/engine-types.ts for the file limit. */
export type { Engine, StepRequest, StepResult } from "./engine-types.ts";
export type { ReviewComment } from "./fix-review.ts";
export type { Answer, AutoCause, AutoMergeState, Checkpoint, JudgeCall } from "./layers-types.ts";

/**
 * `triager` (#114): reads the repo's issues and PRs that crew lists, before a New job starts, and answers whether the work exists.
 * `picker` (ADR 0037): with `modelChoices` in the settings, picks the planner's, worker's and reviewer's models once, at the job's first such step. No tools.
 * `chat` (#265, ADR 0031): answers a person's question about a repo or a job. It has a model and tools of its own in the settings, but its step runs as the `reviewer`
 * for the gate (src/chat.ts), and it is never a job step: no job's `steps` has one.
 */
export type Role = "planner" | "reproducer" | "worker" | "reviewer" | "coach" | "triager" | "picker" | "chat";

/** How the model picker weighs cost (#381, ADR 0037): the cheapest entry that is enough, a middle way, or the best entry. */
export type PickMode = "cost" | "moderate" | "best";

/** The move a later pick names for the worker after a round that came back (#414): the same entry, one level up, one model up, or the same entry because the environment is the cause. */
export type PickMove = "same" | "level" | "model" | "env";

export type JobStatus =
	| "planning"
	| "awaiting_plan_approval"
	/** CI only: the reproducer adds a failing test, then crew checks it fails. */
	| "reproducing"
	| "working"
	| "reviewing"
	| "awaiting_push_approval"
	| "pushing"
	| "done"
	| "needs_human"
	/** Tier 2 work: a written proposal, no code pushed (CI, or `tier2: proposal`). */
	| "proposal"
	/** CI hand-off only: the reviewed, tested fix is in the hand-off folder; `crew publish` pushes it. */
	| "ready"
	| "over_budget"
	| "failed"
	| "cancelled";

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
	/** The paths of `tier2Blocked` that a file tool was refused: only these stop the job. A refused command may only list or read its path. Absent on a step from before this field: all of `tier2Blocked` stop. */
	tier2Files?: string[];
	/** The Tier 2 paths the worker round's own diff changed (#273 item 6): the step-end stop names them, and a person's approve frees their liftable globs. */
	tier2Changed?: string[];
	/** Commands crew denied after this step with no person asked, because the job skips both approvals (ADR 0034, src/skip-mode.ts). */
	skipDenied?: string[];
	/** Commands the gate refused only for want of a Jev answer, as the gate compares them (#101). A person may grant them once. */
	asks?: CommandAsk[];
	/** The same kind of refusal, but no grant is possible (`why`): a person runs them, or denies them (#101). */
	ungrantable?: CommandAsk[];
	/** What the gate refused for touching crew's own state: the command, else the tool's name. */
	crewStateBlocked?: string[];
	/** The gate's rule id of each refusal above, by its text (a `blocked` line, a `tier2Blocked` path, a `crewStateBlocked` line): the note's ` [rule <id>]` suffix (ADR 0008 phase 2a). An ask has its own `rule`. */
	refusalRules?: Record<string, string>;
	/** The step's gate marker said schema 3 or later: the gate wrote this step's commands to the job's gate log (src/gate-log.ts). Absent: an older gate or another engine. */
	gateLog?: true;
	/** A line about the step's gate setup that changed no decision (`gateList` not in force, and why, or in force, and what a part may be; `StepResult.gateNote`): the job page shows it. */
	gateNote?: string;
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
	/** A picker step that picks again (ADR 0037, update of 2026-11-16): after the plan, or after a round came back. Absent: the job's first pick. */
	pick?: "plan" | "review";
	/**
	 * The plan-shape answer (#231): the message that goes on in this planner step's session, and the first plan's stop (none: it passed).
	 * Saved with the step set running before the message is sent, so a crash or a resume goes on with both. Kept as the record.
	 */
	planFix?: { prompt: string; stop?: { status: Job["status"]; note?: string } };
	/** What the step had cost when its current session started (its fallback's, #117): a follow-up's session counted only the rest. */
	sessionCostFrom?: number;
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
	/** The gate's rule id of the refusal (` [rule <id>]` at the end of its note); absent: the gate sent none (an older gate, or crew's own copy of the rules). */
	rule?: string;
}

/** A refused command waiting for a person (#101, ADR 0014): which step asked. */
export interface PendingCommand extends CommandAsk {
	role: Role;
	round: number;
	/** You rejected it before in this repo (#180): asked again because the job parked for other commands; an approve replaces that answer. */
	rejectedBefore?: true;
	/** The `askOnly` pattern of a list mode job that made it park (ADR 0029): the job page names it. */
	askOnly?: string;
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
	costCap: CostCap;
	createdAt: string;
	updatedAt: string;
	verdict?: "APPROVE" | "REQUEST CHANGES" | "NEEDS HUMAN";
	/** Crew counted a REQUEST CHANGES with no [must] item as APPROVE (`noteRewrite`); a skipMergeApproval job is then never merged (ADR 0028). */
	verdictRewritten?: true;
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
	/** The issue's author on GitHub is the logged-in user, read by crew at the start (ADR 0034): the job is the person's own, as `issueOpened`. */
	issueByOwner?: true;
	/** Crew assigned the issue to the logged-in user, so a cancel removes it. Absent on an older job, and when the user was assigned already. */
	assignedByCrew?: boolean;
	/** Set when the job runs in its own git worktree: the main checkout it came from. `repo` is the worktree. */
	baseRepo?: string;
	/** Where the job's base came from when your checkout could not start it (#115, `StartAt`): said once, at its first stop. */
	startNote?: string;
	/** Local jobs: `origin`'s push URL, read from the main checkout before any step, so a step cannot redirect the push (#80). */
	pushUrl?: string;
	/** Crew pushes this job and opens no PR: its origin is no GitHub host (#223, `notOnGitHub` in src/gh-hosts.ts). Decided once, at the push. */
	noPr?: true;
	/** The push URL crew last pushed to from this folder, when `pushUrl` differs from it: an unattended push stops (#80). */
	pushUrlWas?: string;
	/** Local jobs (#159): risk-map.yml's Tier 2 globs, read once from the main checkout at the start (`{}`: no file, the built-in list). Crew's checks and the gate use it for the whole job. */
	riskMap?: { globs?: string[] };
	/** Tier 2 globs a person let this job change at a Tier 2 stop (ADR 0034): out of crew's checks and the gate's list for this job. */
	tier2Lifted?: string[];
	/** Skip Tier 2 rules was on at the start (ADR 0034): the built-in list and your paths are not Tier 2 for this job, secret files apart. */
	skipTier2?: true;
	/** The Tier 2 gate row was off at the start (ADR 0036): no file is Tier 2 for this job, and its steps get CREW_TIER2_OFF=1. */
	tier2Off?: true;
	/** The row of the list of stops (src/stops.ts) the job's last wait was for (ADR 0036), when the stop named one. */
	stopCause?: StopId;
	/** Crew went on from a wait by itself (ADR 0036): the status and the step count then. The same wait again with no new step, or MAX_GO_ONS of them, ends the job. */
	goneOn?: { status: Job["status"]; steps: number; count?: number };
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
	/** ADR 0045, same source: no planner step runs, and the worker gets the task. */
	skipPlan?: boolean;
	/** ADR 0045, same source: no reviewer step runs; the job goes to push with no verdict. */
	skipReview?: boolean;
	/** `crew run --skip-merge-approval` or the New job box, never settings or the repo (#267, ADR 0028): crew merges this job's PR through auto merge's checks, with no person approving. */
	skipMergeApproval?: true;
	/**
	 * The list mode (#273, ADR 0029): set at the start from the New job form or the settings, never from the repo. A person is asked only
	 * for these (`ASK_ONLY_NAMES` and command patterns); a command the gate cannot check and that matches no pattern is refused, not parked.
	 */
	askOnly?: string[];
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
	/**
	 * The model picker's answers (ADR 0037): the first at the job's first planner, worker or reviewer step, then again for the worker
	 * and the reviewer after the plan and after each round that came back. The roles it was asked (`asked`), the models it picked with
	 * why, and what it got wrong (`problem`). `lists`: the lists of the first pick; a later pick uses only these, so it never runs a
	 * model the job's gate proof did not see. `after` and `round`: the last pick's reason and round. Absent on a job from before the update.
	 */
	picks?: {
		asked: Role[];
		models: Partial<Record<Role, string>>;
		why: Partial<Record<Role, string>>;
		problem?: string;
		lists?: Partial<Record<Role, string[]>>;
		after?: "plan" | "review";
		round?: number;
		/** The worker move the last pick named after a round that came back, once crew checked it (#414). A wrong one is in `problem`. */
		move?: PickMove;
		/** ADR 0046: what the first pick decided for the plan and the review, with why, when `pickSkips` asked it. A dropped skip is in `problem`. */
		phases?: PickedPhases;
	};
	/**
	 * How the model picker weighs cost (#381, ADR 0037): set at the start from `--pick-mode`, else `settings.json`, else `best`, and only
	 * when the picker picks for the job. Every pick reads it, never Settings. Absent (also on a job from before #381) means `best`.
	 */
	pickMode?: PickMode;
	/** ADR 0046: the picker's first pick also decides `skipPlan` and `skipReview`. Set at the start from `--pick-skips` or the settings, never for a CI or `crew-plain` job. */
	pickSkips?: boolean;
	/** Local sandbox container (`crew-<id>`) the job's steps run `bash` in; removed when the job ends. */
	sandbox?: string;
	/** The sandbox settings from `.crew.json` (or the default sandbox, #186) at the job's first step; every container of the job uses these. */
	sandboxCfg?: { image: string; network: "none" | "bridge" };
	/** Why a local job runs without the default sandbox (#186: Docker down, its engine, settings `off`), decided at its first step. */
	sandboxOff?: string;
	/** Who chose `sandboxCfg` (#186): crew's default, or settings `on`. Absent: the repo's `.crew.json` (and every job saved before #186). */
	sandboxFrom?: "default" | "settings";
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
	/** #181: a review ran on the model that wrote the code: `true`, as no other was set; `"allowed"`, as `allowSameModelReview` is on (ADR 0037). The PR body says so. */
	sameModelReview?: true | "allowed";
	/** A person approved something in this job (`crew approve`): crew never merges its PR on its own (#116). */
	personApproved?: true;
	/** A Claude Code step of this job failed its live hook check (#195), or a Pi step was refused for its markers (#309): no proof of the gate (ADR 0024). */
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
	/** (#327) The issue of the finder job, which this finding waits for: it names a file that job changed, and that work is not merged yet. */
	dependsOn?: number;
	/** (#327) `dependsOn`, once GitHub marks the finding's issue as blocked by it. Unset while the link is still to make. */
	blockedBy?: number;
	/** (#330) The finder job had no issue: the branch whose PR must merge first. Its issue body holds the marker the board reads (src/branch-hold.ts). */
	dependsOnBranch?: string;
}

/** Runs the target repo's test command; crew's own pass/fail signal, never the model's. */
export type TestRunner = (repo: string, command: string) => Promise<{ exitCode: number; output?: string }>;

/** `findPr`: the open PR of a job branch goes into another branch than the job's base (#40). The job waits for a person. */
export class PrBaseMismatch extends Error {
	/** The open PR that goes into another branch. */
	readonly url: string;
	constructor(message: string, url: string) {
		super(message);
		this.url = url;
	}
}
