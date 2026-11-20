import type { PickMode } from "./types.ts";

/** The pick modes of the model picker (#381, ADR 0037), the cheapest first. */
export const PICK_MODES: readonly PickMode[] = ["cost", "moderate", "best"];

/** Each mode's name in the panel and in a step's `modelWhy`. */
export const PICK_MODE_LABELS: Record<PickMode, string> = { cost: "Cost effective", moderate: "Moderate", best: "The best" };

/** `v` as a pick mode, or an error that names `where` (a settings key or a flag). */
export function checkPickMode(v: unknown, where: string): PickMode {
	if (typeof v === "string" && (PICK_MODES as readonly string[]).includes(v)) return v as PickMode;
	throw new Error(`${where} must be one of ${PICK_MODES.join(", ")}`);
}

/** The mode after `--pick-mode` in `args`, undefined when the flag is not there. A missing or wrong value throws. */
export function pickModeArg(args: string[]): PickMode | undefined {
	const i = args.indexOf("--pick-mode");
	return i < 0 ? undefined : checkPickMode(args[i + 1], "--pick-mode");
}

/** #411: an entry with no history never got a first job, so it never got history. */
const NO_PAST_JOBS = "No past jobs is no evidence: it is not a reason to skip an entry. Judge it from the task.";

/** The picker's rule for each mode, three lines. `best` is the rule of ADR 0037's update of 2026-11-16, word for word. */
const RULES: Record<PickMode, string[]> = {
	best: [
		"For each role below, pick the entry that will do this task best.",
		"Best means right the first time: a plan that covers the whole task, code that passes the tests and the review in its first round, a review that finds the real problems. An extra round costs more than a stronger entry.",
		"Cost is never a reason to pick a weaker entry. An entry is one model at one reasoning level (the part after the colon). Only when two entries will do the task equally well, pick the one at the lower level.",
	],
	cost: [
		"For each role below, pick the cheapest entry that can do this task: the owner set this job to cost effective.",
		"An entry is one model at one reasoning level (the part after the colon). A smaller model, or the same model at a lower level, costs less. Each entry shows its cost rank (1 is the cheapest); \"cost unknown\" means crew has no data, so do not assume the entry is cheap.",
		`Pick a stronger entry only when the task clearly needs it, for example a change across many files, a security or data risk, or work that the cheaper entries cannot do. When in doubt, pick the cheaper entry. ${NO_PAST_JOBS}`,
	],
	moderate: [
		"For each role below, pick the cheapest entry that will very likely do this task right the first time: the owner set this job to moderate.",
		"Right the first time means a plan that covers the whole task, code that passes the tests and the review in its first round, a review that finds the real problems. An entry is one model at one reasoning level (the part after the colon). Each entry shows its cost rank (1 is the cheapest); \"cost unknown\" means crew has no data, so do not assume the entry is cheap.",
		`Lean stronger for a step that touches Tier 2 files, a plan that changes 6 files or more, or a round that came back. Before the plan exists, judge the size from the task. Otherwise, of the entries that will very likely do it right, pick the cheapest. ${NO_PAST_JOBS}`,
	],
};

/** The picker prompt's rule for a job's mode. No mode is `best`. */
export function pickRule(mode?: PickMode): string {
	return RULES[mode ?? "best"].join("\n");
}

/** The picker step's `modelWhy`: the mode it picked in. */
export function pickModeWhy(mode?: PickMode): string {
	return `mode: ${PICK_MODE_LABELS[mode ?? "best"].toLowerCase()} (ADR 0037)`;
}
