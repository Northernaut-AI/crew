/** The two phase skips (ADR 0045): no planner step, no reviewer step. A setting is the default for new local jobs; a job's own flag beats it. Never read from a repo. */
export interface PhaseSkips {
	skipPlan?: boolean;
	skipReview?: boolean;
}
