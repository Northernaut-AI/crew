/** The two phase skips (ADR 0045): no planner step, no reviewer step. A setting is the default for new local jobs; a job's own flag beats it. Never read from a repo. */
export interface PhaseSkips {
	skipPlan?: boolean;
	skipReview?: boolean;
	/** ADR 0046: the model picker decides the two skips for each new job. Global only, never `.crew.json`; a job's `--pick-skips` beats it. */
	pickSkips?: boolean;
}

/** What a start prints for the phases it skips. With the push approval skipped too, no person and no model reads the code before the PR opens: the owner chose to allow that, with this warning. */
export function phaseSkipNotes(o: PhaseSkips & { skipPushApproval?: boolean }): string[] {
	return [
		...(o.skipPlan ? ["Plan is skipped: no planner step runs, and the worker gets the task."] : []),
		...(o.skipReview && o.skipPushApproval ? ["Review is skipped: no reviewer reads the diff.", "WARNING: review and push approval are both skipped: nobody reads this code before the PR opens."] : o.skipReview ? ["Review is skipped: no reviewer reads the diff. Push approval still waits for a person."] : []),
	];
}
