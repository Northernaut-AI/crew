import { plannedTier2, tier2Globs } from "./ci-checks.ts";
import { extensionArgs } from "./engine.ts";
import { skipsPlan } from "./flow-steps.ts";
import type { Job, Step } from "./types.ts";

/**
 * Where a local job stops after its plan (#99, #100). A plan that touches Tier 2 is never passed by a skip: the gate refuses
 * Tier 2 changes in a crew step, so the worker would spend every round on work that cannot land. With `tier2: proposal` the
 * job ends with the plan as its proposal. Undefined: go on to the worker.
 */
export function localPlanStop(job: Job, plan: string): { status: Job["status"]; note?: string } | undefined {
	const tier2 = plannedTier2(plan, tier2Globs(job.baseRepo ?? job.repo));
	const list = tier2.slice(0, 5).join(", ");
	if (tier2.length && job.tier2 === "proposal") return { status: "proposal", note: `plan touches Tier 2 (${list}): no code written (tier2: proposal). The plan is the proposal; a person makes this change` };
	const note = tier2.length ? `plan touches Tier 2 (${list}): a crew step cannot change Tier 2 files. Approve only if a person makes those changes, or reject` : undefined;
	if (!skipsPlan(job) || note) return { status: "awaiting_plan_approval", ...(note ? { note } : {}) };
	if (extensionArgs().length) return { status: "awaiting_plan_approval", note: "plan approval is skipped, but this run has no permission gate: a person decides" }; // also on approve or resume (#77)
	return undefined;
}

/** A worker round the gate stopped from changing Tier 2 files: stop now, not after more review rounds on work that cannot land (#99). */
export function tier2BlockNote(step: Step): string | undefined {
	const paths = step.tier2Blocked ?? [];
	if (!paths.length) return undefined;
	return `the permission gate refused the worker's change to, or command on, Tier 2 file${paths.length === 1 ? "" : "s"} (${paths.slice(0, 5).join(", ")}): a crew step cannot change Tier 2 files. Make those changes yourself, then approve; or reject`;
}

/**
 * Why a worker round left nothing to commit (#68). When the permission gate blocked the worker's commands (with no answer
 * from Jev it blocks every unchecked command), that is the likely cause, so the note says so and names the first ones.
 */
export function noCommitsNote(job: Job, step: Step): string {
	const base = `worker made no new commits in round ${job.round}`;
	const blocked = step.blocked ?? [];
	if (!blocked.length) return base;
	const shown = blocked.slice(0, 3).map((c) => `\`${c}\``).join(", ");
	return `${base}: the permission gate blocked ${blocked.length} of its command${blocked.length === 1 ? "" : "s"} (${shown}${blocked.length > 3 ? ", ..." : ""}). With no answer from Jev the gate blocks every command it cannot check: see the step's log, then approve to let the worker try again`;
}
