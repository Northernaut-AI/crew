import type { CrewConfig } from "./config.ts";
import { jobTier2Globs } from "./ci-checks.ts";
import { lastOutput, testsFail } from "./flow-steps.ts";
import { withoutFindings } from "./issues.ts";
import { type costRanks, laterPick, parsePicks, readPickFacts, routableChoices } from "./model-picks.ts";
import { envLines, ladderLines } from "./pick-back.ts";
import { applyPhases, phasesToAsk } from "./pick-phases.ts";
import { ranWork } from "./sandbox.ts";
import { routeAdvice } from "./route-advisor.ts";
import { readSettings } from "./settings.ts";
import { MUST_ITEM, type PickFacts, pickerPrompt, reviewVerdict } from "./prompts.ts";
import { planSize } from "./tier2-lift.ts";
import type { Job, Role, Step } from "./types.ts";

type Picks = NonNullable<Job["picks"]>;

/**
 * The last round came back to the worker: its tests failed, or its review asked for changes. Read from the review step itself: a
 * person's approve, or a go-on, clears `job.verdict` before the next round (`fromHuman`).
 */
export const cameBack = (job: Job) =>
	testsFail(job) || job.steps.some((s) => s.role === "reviewer" && s.round === job.round - 1 && s.status === "done" && reviewVerdict(withoutFindings(s.output ?? "")) === "REQUEST CHANGES");

/**
 * #413: crew's count of the plan's files, for the "6 files or more" rule of moderate mode. The Tier 2 count ignores `tier2Lifted`: a
 * person's approve already freed those globs, and the plan did touch them. Undefined when the plan has no readable row.
 */
function planSizeSentence(plan: string | undefined, job: Job, home: string): string | undefined {
	const size = plan ? planSize(plan, jobTier2Globs({ ...job, tier2Lifted: undefined }, home)) : undefined;
	return size && `The plan changes ${size.files} file${size.files === 1 ? "" : "s"} (Tier 2: ${size.tier2}).`;
}

/**
 * #414: crew's own facts about a round that came back. The kind (the tests, with the command and exit code, or the review, with its
 * `[must]` count), and how many rounds in a row the last worker entry ran.
 */
function cameBackFacts(job: Job, feedback: string, lastWorker: Step | undefined, workers: Step[]): string[] {
	const must = feedback.split("\n").filter((l) => MUST_ITEM.test(l)).length;
	const kind = testsFail(job) ? `the tests failed: "${job.testCommand}" exited ${job.tested!.exitCode}` : `the review asked for changes with ${must} [must] item${must === 1 ? "" : "s"}`;
	const rounds = new Set<number>();
	for (const s of workers.toReversed()) {
		if (s.model !== lastWorker?.model) break;
		rounds.add(s.round);
	}
	const repeat = lastWorker ? ` The last worker entry, ${lastWorker.model}, ran ${rounds.size} round${rounds.size === 1 ? "" : "s"} in a row.` : "";
	return [`What came back: ${kind}.${repeat}`];
}

/**
 * The review text of the round before the last one, for the same-problem check (#414): a string when that round's review asked for
 * changes, null when an earlier round came back some other way (crew keeps the test output of the last run only), undefined when no
 * earlier round came back.
 */
function previousFeedback(job: Job): string | null | undefined {
	if (job.round < 3) return undefined;
	const review = job.steps.findLast((s) => s.role === "reviewer" && s.round === job.round - 2 && s.status === "done");
	return review && reviewVerdict(withoutFindings(review.output ?? "")) === "REQUEST CHANGES" ? (review.output ?? "") : null;
}

/** What a later pick knows besides the task (ADR 0037, update of 2026-11-16): the plan, and what the worker got back, as the worker gets it, with the facts of #414. */
export function factsFor(job: Job, after: "plan" | "review", home: string, ranks?: ReturnType<typeof costRanks>): PickFacts {
	const plan = lastOutput(job, "planner");
	if (after === "plan") return { plan, planSize: planSizeSentence(plan, job, home) };
	const feedback = testsFail(job) ? `\`${job.testCommand}\` failed (exit ${job.tested!.exitCode}):\n${job.tested!.output ?? ""}` : (lastOutput(job, "reviewer") ?? "");
	const done = job.steps.filter((s) => s.status === "done");
	const workers = done.filter((s) => s.role === "worker");
	const triedWorkers = [...new Set(workers.map((s) => `${s.model} (round ${s.round})`))];
	const lastWorker = workers.at(-1);
	const list = job.picks?.lists?.worker ?? [];
	return {
		plan,
		sentBack: {
			feedback,
			triedWorkers,
			reviewer: done.findLast((s) => s.role === "reviewer")?.model,
			facts: cameBackFacts(job, feedback, lastWorker, workers),
			env: lastWorker ? envLines(lastWorker) : undefined,
			ladder: ladderLines([...new Set(workers.map((s) => s.model))], list, ranks?.worker),
			previous: previousFeedback(job),
		},
	};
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
	const ask = !job.picks && !ranWork(job) ? phasesToAsk(job) : []; // ADR 0046: the plan and review skips, at the first pick only
	const later = Object.keys(first).length || role !== "worker" ? undefined : laterPick(job, cameBack(job));
	const listed = later?.choices ?? first;
	if (!Object.keys(listed).length && !ask.length) return false;
	// ADR 0053: optional route advice; with CREW_MODEL_ORCHESTRATOR unset it returns the lists as they are and no lines
	const workerModel = job.steps.findLast((s) => s.role === "worker")?.model ?? job.picks?.models?.worker ?? job.models?.worker ?? cfg.models.worker;
	const advice = await routeAdvice(listed, { script: process.env.CREW_MODEL_ORCHESTRATOR, workerModel });
	const choices = advice.choices;
	const asked = Object.keys(choices) as Role[];
	const { ranks, ...facts } = readPickFacts(pastJobs, job, choices);
	const tried = later?.after === "review" ? job.steps.findLast((s) => s.role === "worker" && s.status === "done")?.model : undefined; // #414: the entry a named move is checked against
	let answer: Omit<Picks, "asked">;
	try {
		const step = await runStep(pickerPrompt(job, choices, cfg.allowSameModelReview, { ...(later ? factsFor(job, later.after, home, ranks) : {}), ...facts, ...(ask.length ? { phases: ask } : {}), ...(advice.lines.length ? { advice: advice.lines } : {}) }), later?.after);
		answer = step.status === "done" ? parsePicks(step.output ?? "", choices, tried, ask) : { models: {}, why: {}, problem: `the picker step ended ${step.status}` };
	} catch (e) {
		answer = { models: {}, why: {}, problem: `the picker step failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` };
		const cut = job.steps.findLast((s) => s.role === "picker" && s.status === "running");
		if (cut) cut.status = "failed"; // the job goes on without it: never left as a running step (the panel lists those as live)
	}
	const problem = [answer.problem, applyPhases(job, answer.phases, !!readSettings(home).headless)].filter(Boolean).join("; "); // crew's own rules for a phase skip (ADR 0046): a dropped one is told here
	job.picks = nextPicks(job.picks, asked, choices, { ...answer, problem }, later?.after, job.round);
	save();
	return true;
}

/**
 * The job's picks after one more picker answer (`answer`, with its whole `problem`): the roles asked so far, each role's newest pick (a
 * role this pick missed keeps the model it had), the first pick's lists, and when this pick ran (`after`, `round`). Shared by the job
 * flow and `crew bench --picker` (#373), so both keep the same record.
 */
export function nextPicks(was: Picks | undefined, asked: Role[], choices: Partial<Record<Role, string[]>>, answer: Omit<Picks, "asked">, after: "plan" | "review" | undefined, round: number): Picks {
	return {
		asked: [...new Set([...(was?.asked ?? []), ...asked])],
		models: { ...was?.models, ...answer.models },
		why: { ...was?.why, ...answer.why },
		...(answer.problem ? { problem: answer.problem } : {}),
		...(answer.move ? { move: answer.move } : {}),
		...(answer.phases ? { phases: answer.phases } : {}),
		...(was?.lists || asked.length ? { lists: was?.lists ?? choices } : {}), // a pick of the phases alone saves no lists: "Change pick mode" is for model picks
		...(after ? { after } : {}),
		round,
	};
}
