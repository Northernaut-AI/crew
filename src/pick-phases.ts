import { maySkip, skipsPush } from "./flow-steps.ts";
import { cleanModelText } from "./issues.ts";
import { fromOthersIssue } from "./store.ts";
import type { Job } from "./types.ts";

/** The two phases the model picker may decide to skip (ADR 0046): the planner step and the reviewer step of ADR 0045. */
export type Phase = "plan" | "review";
export type PickedPhases = Partial<Record<Phase, { skip: boolean; why: string }>>;

const oneLine = (text: string, max: number) => cleanModelText(text.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim(), max);

/**
 * The phases the picker is asked about at the job's first pick: none unless the job saved `pickSkips` and may skip at all (`maySkip`:
 * never a CI job, a `crew-plain` job, someone else's issue or a fix job). A phase that is already skipped is not asked: the picker
 * only adds skips.
 */
export function phasesToAsk(job: Job): Phase[] {
	if (!job.pickSkips || job.ci || job.plain || !maySkip(job)) return [];
	if (fromOthersIssue(job) && !job.handPickedSkips) return []; // an active list run lets its job skip, but another person's issue text must not remove the planner
	return [...(job.skipPlan ? [] : ["plan" as const]), ...(job.skipReview ? [] : ["review" as const])];
}

/**
 * The `phases` value of the picker's `crew-picks` object. A phase counts only when it was asked and has a boolean `skip` and a `why`;
 * every other case adds to `problems`, never throws (the same way `parsePicks` treats a model).
 */
export function parsePhases(raw: unknown, ask: Phase[]): { phases?: PickedPhases; problems: string[] } {
	if (raw !== undefined && (!raw || typeof raw !== "object" || Array.isArray(raw))) return { problems: ["the phases entry must be an object of plan or review: { skip, why }"] };
	const answer = (raw ?? {}) as Record<string, unknown>;
	const phases: PickedPhases = {};
	const problems = Object.keys(answer).filter((k) => !(ask as string[]).includes(k)).map((k) => `${k.slice(0, 40)} was not asked`);
	for (const phase of ask) {
		const a = answer[phase];
		const pick = a && typeof a === "object" && !Array.isArray(a) ? (a as Record<string, unknown>) : undefined;
		if (!pick) problems.push(`no answer for ${phase}`);
		else if (typeof pick.skip !== "boolean") problems.push(`${phase}: skip must be true or false`);
		else if (typeof pick.why !== "string" || !pick.why.trim()) problems.push(`${phase}: no why`);
		else phases[phase] = { skip: pick.skip, why: oneLine(pick.why, 200) };
	}
	return { ...(Object.keys(phases).length ? { phases } : {}), problems };
}

/**
 * Crew's rules for the picker's answer. A skip is only added, never turned off. A review skip is dropped when the push approval is
 * skipped too, or in headless mode (which goes on to the push with no person and no stop-list check): that pair (no reviewer, no
 * person) stays the owner's own choice (ADR 0045). Returns a note for what was dropped.
 */
export function applyPhases(job: Job, phases: PickedPhases | undefined, headless = false): string | undefined {
	if (phases?.plan?.skip) job.skipPlan = true;
	if (!phases?.review?.skip) return undefined;
	if (skipsPush(job)) return "the picker's review skip was dropped: the push approval is skipped too";
	if (headless) return "the picker's review skip was dropped: headless mode goes on to the push with no person";
	job.skipReview = true;
	return undefined;
}

const PHASE_RULES: Record<Phase, string> = {
	plan: "plan: skip the planner step (the worker then gets the task and no plan) or keep it. Skip only a small, clear, low-risk task. Keep it when the task is vague or large, or touches money, auth, data, the permission gate or Tier 2 files.",
	review: "review: skip the reviewer step (nobody reads the diff after the work) or keep it. Skip only a small, low-risk change. Keep it when the change could reach more than the task says, or touches money, auth, data, the permission gate or Tier 2 files.",
};

/** The picker's prompt lines for the phases asked. You see the task only, not the plan: a doubt means keep the phase. */
export const phasePromptLines = (ask: Phase[]): string[] => (ask.length ? ["", "Also decide, for each phase below, if this job skips it. You see only the task. When in doubt, keep the phase.", ...ask.map((p) => PHASE_RULES[p])] : []);

/** The `phases` object of the example answer. */
export const phaseExample = (ask: Phase[]): PickedPhases => Object.fromEntries(ask.map((p) => [p, { skip: false, why: "<one short sentence>" }]));

/** The refusal for a phase the person pinned to "keep" while the picker decides: one of them has to go. */
export const PINNED_PHASE = "--no-skip-plan and --no-skip-review pin a phase, so they cannot go with Pick skips: use --no-pick-skips";

/** `--pick-skips` or `--no-pick-skips` (`crew run`, `crew board`): a job's own choice beats the setting. */
export function pickSkipsArg(args: string[]): boolean | undefined {
	const [on, off] = [args.includes("--pick-skips"), args.includes("--no-pick-skips")];
	if (on && off) throw new Error("choose one of --pick-skips and --no-pick-skips");
	if (on && (args.includes("--no-skip-plan") || args.includes("--no-skip-review"))) throw new Error(PINNED_PHASE);
	return on ? true : off ? false : undefined;
}
