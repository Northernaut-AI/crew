import type { CrewConfig } from "./config.ts";
import { jobTier2Globs } from "./ci-checks.ts";
import { lastOutput, testsFail } from "./flow-steps.ts";
import { withoutFindings } from "./issues.ts";
import { laterPick, parsePicks, readPickFacts, routableChoices } from "./model-picks.ts";
import { type PickFacts, pickerPrompt, reviewVerdict } from "./prompts.ts";
import { planSize } from "./tier2-lift.ts";
import type { Job, Role, Step } from "./types.ts";

type Picks = NonNullable<Job["picks"]>;

/**
 * The last round came back to the worker: its tests failed, or its review asked for changes. Read from the review step itself: a
 * person's approve, or a go-on, clears `job.verdict` before the next round (`fromHuman`).
 */
const cameBack = (job: Job) =>
	testsFail(job) || job.steps.some((s) => s.role === "reviewer" && s.round === job.round - 1 && s.status === "done" && reviewVerdict(withoutFindings(s.output ?? "")) === "REQUEST CHANGES");

/**
 * #413: crew's count of the plan's files, for the "6 files or more" rule of moderate mode. The Tier 2 count ignores `tier2Lifted`: a
 * person's approve already freed those globs, and the plan did touch them. Undefined when the plan has no readable row.
 */
function planSizeSentence(plan: string | undefined, job: Job, home: string): string | undefined {
	const size = plan ? planSize(plan, jobTier2Globs({ ...job, tier2Lifted: undefined }, home)) : undefined;
	return size && `The plan changes ${size.files} file${size.files === 1 ? "" : "s"} (Tier 2: ${size.tier2}).`;
}

/** What a later pick knows besides the task (ADR 0037, update of 2026-11-16): the plan, and what the worker got back, as the worker gets it. */
function factsFor(job: Job, after: "plan" | "review", home: string): PickFacts {
	const plan = lastOutput(job, "planner");
	if (after === "plan") return { plan, planSize: planSizeSentence(plan, job, home) };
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
export async function pickModels(job: Job, cfg: CrewConfig, role: Role, runStep: (prompt: string, pick?: Step["pick"]) => Promise<Step>, save: () => void, pastJobs: () => Job[], home: string): Promise<boolean> {
	const first = routableChoices(cfg, job);
	const later = Object.keys(first).length || role !== "worker" ? undefined : laterPick(job, cameBack(job));
	const choices = later?.choices ?? first;
	const asked = Object.keys(choices) as Role[];
	if (!asked.length) return false;
	const facts = readPickFacts(pastJobs, job, choices);
	let answer: Omit<Picks, "asked">;
	try {
		const step = await runStep(pickerPrompt(job, choices, cfg.allowSameModelReview, { ...(later ? factsFor(job, later.after, home) : {}), ...facts }), later?.after);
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
