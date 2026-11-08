import type { CommandAsk, Role } from "./types.ts";

/** The data of the layers before a person (#208, #179, #181, ADR 0023), in their own file for the limit of src/types.ts. */

/** A cause that stops a job for a person, with an automatic first answer (#179). */
export type AutoCause = "tests" | "base" | "verdict" | "commit" | "branch";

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
