import { type CrewConfig, sameModel } from "./config.ts";
import { type ReasoningLevel, splitModel } from "./reasoning.ts";
import type { Job, Role } from "./types.ts";

/**
 * #181: a reviewer on the model that wrote the code tends to agree with itself. When the reviewer's model is the model of a worker step of
 * this job, the review runs on the reviewer's fallback, else another model the config names, and the step records why. With none, it runs
 * on the same model at a higher reasoning level (in a new session, as every review round), and the PR body says so. Nothing for a person
 * to act on. Also the judge's model (#208): the reviewer's when it differs from the worker's.
 */

const HIGHER: Record<ReasoningLevel, ReasoningLevel> = { off: "high", minimal: "high", low: "high", medium: "high", high: "xhigh", xhigh: "max", max: "max" };

/** The same model at a higher reasoning level: `:high`, or one above the level it has. */
export const higherLevel = (model: string): string => {
	const { id, level } = splitModel(model);
	return `${id}:${level ? HIGHER[level] : "high"}`;
};

/** A new step's model: its role's, but a reviewer's changes as above, with why (`modelWhy`). With no other model, the job's PR body says so (`sameModelReview`). */
export function stepModel(job: Pick<Job, "steps" | "sameModelReview">, role: Role, cfg: CrewConfig): { model: string; modelWhy?: string } {
	const model = cfg.models[role];
	if (role !== "reviewer") return { model };
	delete job.sameModelReview; // the latest review decides what the PR body says
	const writers = [...new Set(job.steps.filter((s) => s.role === "worker").map((s) => s.model))];
	const writer = writers.find((w) => sameModel(w, model));
	if (!writer) return { model };
	if (cfg.allowSameModelReview) {
		job.sameModelReview = "allowed";
		return { model, modelWhy: `the worker wrote this code on ${writer}, the reviewer's model; allowSameModelReview is on, so the review runs on it (#181 off)` };
	}
	const others: [string | undefined, string][] = [[cfg.fallbacks?.reviewer, "the reviewer's fallback"], [cfg.models.planner, "the planner's model"], [cfg.fallbacks?.planner, "the planner's fallback"], [cfg.fallbacks?.worker, "the worker's fallback"]];
	const other = others.find(([m]) => m && !writers.some((w) => sameModel(w, m)));
	if (other) return { model: other[0]!, modelWhy: `the worker wrote this code on ${writer}, the reviewer's model: this review runs on ${other[1]}, ${other[0]} (#181)` };
	job.sameModelReview = true;
	return { model: higherLevel(model), modelWhy: `the worker wrote this code on ${writer}, the reviewer's model, and no other model is set: this review runs on it at a higher reasoning level, in a fresh session (#181)` };
}
