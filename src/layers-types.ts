import type { CommandAsk, Role } from "./types.ts";

/** The data of the layers before a person (#208, #179, #181, ADR 0023), in their own file for the limit of src/types.ts. */

/** A cause that stops a job for a person, with an automatic first answer (#179); `deny` and `done`: a finished worker round (#221); `plan`: a plan of another shape (#231). */
export type AutoCause = "tests" | "base" | "verdict" | "commit" | "branch" | "deny" | "done" | "plan";

/** What crew answered without a person, for the job page and the summary (#182). */
export interface Answer {
	kind: "precedent" | "judge" | "auto";
	cause?: AutoCause;
	round: number;
	time: string;
	/** Plain text: commands are shown with every character (shownCommand). */
	text: string;
	/** An automatic answer: "failed" when the job stopped for the same cause again, "worked" when it reached a push or its end without that. */
	result?: "worked" | "failed";
	/** A deny without you (#221): the exact command, which `crew approve <job> --asks <denyId>` undoes. */
	command?: string;
}

/** The judge's one call for a parked step (#208): its model and why that one, its answer and its cost. */
export interface JudgeCall {
	model: string;
	modelWhy: string;
	commands: string[];
	decision?: "grant" | "ask";
	/** The judge's sentence, or why crew parked anyway (an error, a timeout, a malformed answer, a command it may not grant). */
	reason: string;
	cost: number;
}

/** The worktree saved before a judge's grant (`refs/crew/checkpoints/<job>/<n>`). */
export interface Checkpoint {
	n: number;
	ref: string;
	sha: string;
	/** HEAD when it was saved: the branch goes back here on a restore. */
	head: string;
	/** The step that runs with the grant. */
	role: Role;
	round: number;
	asks: CommandAsk[];
	/** The test command's exit code at the checkpoint, when crew runs the tests (`testsLocally`). */
	testsBefore?: number;
	checked?: boolean;
	restored?: boolean;
	/** The ref was deleted when the job ended (done or cancelled). */
	dropped?: boolean;
	time: string;
}

/**
 * Auto merge and the revert net of one job (#116, #189, ADR 0024, src/auto-merge.ts). `checks`: crew waits for the PR's checks, then
 * merges; `watch`: crew merged and watches the base's checks on the merge commit; `end`: nothing more. Each phase lasts at most
 * AUTO_MERGE_WAIT_MS from `since`.
 */
export interface AutoMergeState {
	phase: "checks" | "watch" | "end";
	since: string;
	/** The repo reports no checks: crew merged on its own passing test round, and the revert net cannot watch. */
	noCi?: true;
	/** Looks in this phase, for the backoff. */
	polls: number;
	/** Not before this time: the next look. One waiter per job: whoever looks first (the CLI, the panel's timer, a catch-up) moves it. */
	next?: string;
	pr: number;
	/** The PR's base branch, from its first look. */
	base?: string;
	/** The CI globs at the PR's head (`ciGlobsAt`), read once per head commit (fix round 4). */
	ciGlobs?: { sha: string; globs: string[] };
	/** After crew's merge: the merge commit, its parent, and the checks that passed on the parent. */
	merged?: { sha?: string; parent?: string; green?: string[] };
	/** The checks that failed on the merge commit and got one re-run (#189): the red run's id, and whether GitHub took the re-run. */
	reruns?: Record<string, { id: number; asked: boolean }>;
	/** The revert PR crew opened (or why it could not), and the checks that failed on the merge commit. */
	revert?: { url?: string; error?: string; failing: string[] };
	/** What happened, or what crew waits for: the job page, the summary and `crew status` show it. */
	result?: string;
}
