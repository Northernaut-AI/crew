/** Shared types for `crew improve`. */

/** A proposed change to one shared skill file in northernaut-pi. */
export interface Edit {
	file: string;
	find: string;
	replace: string;
	reason: string;
}

/** Where an edit acts, which decides how it is tested. */
export type EditKind = "worker" | "planner" | "reviewer";

/** A runnable, objective check derived from past must-fix items ("setup.sh exits 0 on a fresh clone"). */
export interface Check {
	name: string;
	command: string;
}

/** One worker run (planner too, for planner edits) graded by objective checks and the fixed judge. */
export interface Sample {
	n: number;
	checksPassed: number;
	checksTotal: number;
	verdict?: string;
	musts: number;
	cost: number;
	error?: string;
	/** The test check counted as failed without a run: the trial changed these test-setup files (#187, #81). */
	setupChanged?: string[];
}

/** One reviewer run on a known-bad or known-good commit (reviewer edits). */
export interface ReviewSample {
	target: "bad" | "good";
	n: number;
	verdict?: string;
	cost: number;
	error?: string;
}

export interface Arm {
	label: string;
	kind: EditKind;
	/** Index into candidates; undefined for a baseline arm. */
	edit?: number;
	samples: Sample[];
	reviews: ReviewSample[];
	wins: boolean;
	why: string;
}

export interface ReplayResult {
	jobId: string;
	edit: number;
	baseline?: string;
	withEdit?: string;
	worse: boolean;
	/** Errors or missing verdicts: the edit is not committed. */
	inconclusive: boolean;
	cost: number;
	error?: string;
}

export interface ImproveRun {
	id: string;
	jobId: string;
	repo: string;
	piRepo: string;
	baseSha: string;
	status: "running" | "proposed" | "no_winner" | "no_candidates" | "over_budget" | "failed";
	candidates: Edit[];
	checks: Check[];
	rejected: { item: unknown; why: string }[];
	arms: Arm[];
	replay: ReplayResult[];
	winners: number[];
	/** The most runs any arm gets: SMALL_EDIT_SAMPLES for a small edit, else SAMPLES (#187). */
	samplesPerArm: number;
	/** The repo's test command behind TEST_CHECK: set only for a sandboxed run (#187). */
	testCommand?: string;
	/** Merge and cut (#187): the skill file the coach shortened. */
	compact?: string;
	/** Failed and many-round jobs the coach read besides `jobId` (#187). */
	lessons?: string[];
	/** The process that runs it: a later run removes the containers of a run whose process is gone (#187). */
	pid?: number;
	branch?: string;
	coachCost: number;
	/** Estimate for steps that failed or timed out (their real cost is unknown), counted toward the cap. */
	failedStepCost: number;
	costTotal: number;
	costCap: number;
	note?: string;
	createdAt: string;
}

/** Git, file and check work for trials. Swappable in tests. */
export interface TrialEnv {
	/** New worktree of `repo` at `sha` on a new branch; returns its path. */
	worktree(repo: string, sha: string, branch: string, name: string): Promise<string>;
	headOf(path: string): Promise<string>;
	/** HEAD plus working-tree status of a repo: used to prove trials never touch the real repo. */
	fingerprint(path: string): Promise<string>;
	/** Checked-out branch of a worktree. */
	branchOf(path: string): Promise<string>;
	/** Copy of piRepo/skills with `edit` applied (if any); returns the skills folder. */
	skillsCopy(piRepo: string, name: string, edit?: Edit): Promise<string>;
	/** Files changed from `from` to `to` in a trial worktree (no renames: a moved file is its old and its new path). */
	changedFiles(path: string, from: string, to: string): Promise<string[]>;
	/** Runs a validated check in `cwd`; never through a shell. */
	runCheck(cwd: string, check: Check): Promise<boolean>;
	/** Sandbox trials: commits everything the worker left (no repo hooks); true if it committed. */
	commitAll(path: string, message: string): Promise<boolean>;
	/** Commits `edits` to a new LOCAL branch of piRepo in a separate worktree. Never touches the user's checkout, never pulls or pushes. */
	commitEdits(piRepo: string, branch: string, edits: Edit[], message: string): Promise<void>;
}
