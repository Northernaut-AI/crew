import type { CrewConfig } from "./config.ts";
import { lastOutput, testsFail } from "./flow-steps.ts";
import { withoutFindings } from "./issues.ts";
import { laterPick, parsePicks, pastResults, routableChoices } from "./model-picks.ts";
import { type PickFacts, pickerPrompt, reviewVerdict } from "./prompts.ts";
import type { Job, Role, Step } from "./types.ts";

type Picks = NonNullable<Job["picks"]>;

/**
 * The last round came back to the worker: its tests failed, or its review asked for changes. Read from the review step itself: a
 * person's approve, or a go-on, clears `job.verdict` before the next round (`fromHuman`).
 */
const cameBack = (job: Job) =>
	testsFail(job) || job.steps.some((s) => s.role === "reviewer" && s.round === job.round - 1 && s.status === "done" && reviewVerdict(withoutFindings(s.output ?? "")) === "REQUEST CHANGES");

/** What a later pick knows besides the task (ADR 0037, update of 2026-11-16): the plan, and what the worker got back, as the worker gets it. */
function factsFor(job: Job, after: "plan" | "review"): PickFacts {
	const plan = lastOutput(job, "planner");
	if (after === "plan") return { plan };
	const feedback = testsFail(job) ? `\`${job.testCommand}\` failed (exit ${job.tested!.exitCode}):\n${job.tested!.output ?? ""}` : (lastOutput(job, "reviewer") ?? "");
	const done = job.steps.filter((s) => s.status === "done");
	const triedWorkers = [...new Set(done.filter((s) => s.role === "worker").map((s) => `${s.model} (round ${s.round})`))];
	return { plan, sentBack: { feedback, triedWorkers, reviewer: done.findLast((s) => s.role === "reviewer")?.model } };
}

/**
 * The model picker's steps (ADR 0037), run by `roleStep` before a new planner, worker or reviewer step. The first pick: before the job's
 * first such step, from the task, for every list left (`routableChoices`). A later pick, before a new worker step only (`laterPick`):
 * once the plan exists, then each round that came back from the tests or the review, from the first pick's lists. With none due it
 * runs nothing. Each pick is saved on the job before the next step, so a resume never asks again. A failed step or an unusable answer
 * never stops the job: `problem` says why, the roles keep the models they had, and each step's `modelWhy` says so. Every pick also gets
 * each entry's past results in this folder (#374), from the job files `pastJobs` reads: job files it cannot read make that line say so,
 * and the pick goes on. True when a picker step ran.
 */
export async function pickModels(job: Job, cfg: CrewConfig, role: Role, runStep: (prompt: string, pick?: Step["pick"]) => Promise<Step>, save: () => void, pastJobs: () => Job[]): Promise<boolean> {
	const first = routableChoices(cfg, job);
	const later = Object.keys(first).length || role !== "worker" ? undefined : laterPick(job, cameBack(job));
	const choices = later?.choices ?? first;
	const asked = Object.keys(choices) as Role[];
	if (!asked.length) return false;
	let past: string[];
	try {
		past = pastResults(pastJobs(), job, choices);
	} catch (e) {
		past = [`past results unknown: crew could not read its job files (${(e instanceof Error ? e.message : String(e)).slice(0, 200)})`];
	}
	let answer: Omit<Picks, "asked">;
	try {
		const step = await runStep(pickerPrompt(job, choices, cfg.allowSameModelReview, { ...(later ? factsFor(job, later.after) : {}), past }), later?.after);
		answer = step.status === "done" ? parsePicks(step.output ?? "", choices) : { models: {}, why: {}, problem: `the picker step ended ${step.status}` };
	} catch (e) {
		answer = { models: {}, why: {}, problem: `the picker step failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` };
		const cut = job.steps.findLast((s) => s.role === "picker" && s.status === "running");
		if (cut) cut.status = "failed"; // the job goes on without it: never left as a running step (the panel lists those as live)
	}
	const was = job.picks;
	job.picks = {
		asked: [...new Set([...(was?.asked ?? []), ...asked])],
		models: { ...was?.models, ...answer.models }, // a role this pick missed keeps the model it had
		why: { ...was?.why, ...answer.why },
		...(answer.problem ? { problem: answer.problem } : {}),
		lists: was?.lists ?? choices,
		...(later ? { after: later.after } : {}),
		round: job.round,
	};
	save();
	return true;
}
