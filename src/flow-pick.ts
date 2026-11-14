import type { CrewConfig } from "./config.ts";
import { parsePicks, routableChoices } from "./model-picks.ts";
import { pickerPrompt } from "./prompts.ts";
import type { Job, Role, Step } from "./types.ts";

/**
 * The model picker's one step (ADR 0037), run by `roleStep` before a job's first planner, worker or reviewer step. With no list left
 * to pick (`routableChoices`) it runs nothing. Else it runs the picker step and saves its picks on the job before the next step, so a
 * resume or a later round never asks again. A failed step or an unusable answer never stops the job: `problem` says why, the roles
 * keep their own models, and each step's `modelWhy` says so. True when a picker step ran.
 */
export async function pickModels(job: Job, cfg: CrewConfig, runStep: (prompt: string) => Promise<Step>, save: () => void): Promise<boolean> {
	const choices = routableChoices(cfg, job);
	const asked = Object.keys(choices) as Role[];
	if (!asked.length) return false;
	try {
		const step = await runStep(pickerPrompt(job, choices, cfg.allowSameModelReview));
		job.picks = step.status === "done" ? { asked, ...parsePicks(step.output ?? "", choices) } : { asked, models: {}, why: {}, problem: `the picker step ended ${step.status}` };
	} catch (e) {
		job.picks = { asked, models: {}, why: {}, problem: `the picker step failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` };
		const cut = job.steps.findLast((s) => s.role === "picker" && s.status === "running");
		if (cut) cut.status = "failed"; // the job goes on without it: never left as a running step (the panel lists those as live)
	}
	save();
	return true;
}
