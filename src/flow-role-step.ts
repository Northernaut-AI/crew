import { dirname } from "node:path";
import { applyPicks, type CrewConfig, PICK_ROLES } from "./config.ts";
import { beforeGrantsFor, envReaderFor, secretReaderFor } from "./decisions.ts";
import { markEnvReaders, warnUnchecked } from "./flow-asks.ts";
import { usePrecedents } from "./flow-auto.ts";
import { runWithFallback } from "./flow-fallback.ts";
import { pickModels } from "./flow-pick.ts";
import { allowedFor } from "./flow-steps.ts";
import { fileEnhancementsNow } from "./issues.ts";
import { takePickMode } from "./job-change.ts";
import { cancelRequested } from "./job-lock.ts";
import { pickedWhy } from "./model-picks.ts";
import { stepModel } from "./review-model.ts";
import { type DockerCli, prepareSandbox } from "./sandbox.ts";
import type { Store } from "./store.ts";
import type { Actions, Engine, Job, Role, Step } from "./types.ts";

/**
 * A new step: its model (`stepModel`), and why, when #181 or the model picker chose it (#181's reason wins: it changed the model). A later
 * picker step (`pick`) has a session of its own: the first pick's step may be in the same round.
 */
function newStep(job: Job, role: Role, cfg: CrewConfig, pick?: Step["pick"]): Step {
	const chosen = stepModel(job, role, cfg);
	const why = chosen.modelWhy ?? pickedWhy(job, role, chosen.model);
	const sessionId = `${job.id}-${role}-r${job.round}${pick ? `-${pick}` : ""}`;
	return { role, round: job.round, sessionId, model: chosen.model, ...(why ? { modelWhy: why } : {}), ...(pick ? { pick } : {}), status: "running", startedAt: new Date().toISOString(), cost: 0 };
}

/** What one role step needs from the dispatcher. */
export interface RoleStepDeps {
	engine: Engine;
	store: Store;
	actions: Actions;
	docker: DockerCli;
}

/**
 * The model picker's steps before a new planner, worker or reviewer step: the first pick, after the plan, after a round came back
 * (ADR 0037). The flow also calls it before it reads `skipsPlanStep`, so a job with `pickSkips` knows its skips first (ADR 0046).
 */
export async function pickFirst(d: RoleStepDeps, job: Job, role: Role, cfg: CrewConfig): Promise<void> {
	takePickMode(job, d.store.dir); // a mode a person sent while it ran (#381): this pick uses it
	const picked = await pickModels(job, cfg, role, (p, again) => roleStep(d, job, "picker", cfg, p, again), () => d.store.save(job), () => d.store.list(), dirname(d.store.dir));
	if (picked && cancelRequested(d.store.dir, job.id)) throw new Error("the job was stopped while the model picker ran"); // the loop's catch returns the job
}

/**
 * Runs one role step of `job`, or continues it if the logbook shows it was cut off. Moved here from src/flow.ts for its file limit. At a
 * new step's start: its model (a reviewer on the model that wrote the code gets another, #181), and for a worker or reviewer the person's
 * precedents in the repo (#180) and every local branch's tip, so a step that leaves the job branch can be put back only when it moved
 * nothing (#179). A running step with a `planFix` (the plan-shape answer, #231) goes on in its session with that message. `cfg` has no
 * picks (src/flow.ts): the job's picks can change during the job, so each step lays the current ones on, and a picked role always
 * falls back to its own model (ADR 0037). `pick`: a later picker step.
 */
export async function roleStep(d: RoleStepDeps, job: Job, role: Role, cfg: CrewConfig, prompt: string, pick?: Step["pick"]): Promise<Step> {
	const existing = job.steps.find((s) => s.role === role && s.round === job.round && s.pick === pick);
	if (existing?.status === "done") return existing;
	if (!existing && PICK_ROLES.includes(role)) await pickFirst(d, job, role, cfg);
	cfg = applyPicks(cfg, job);
	const followUp = existing?.status === "running" ? existing.planFix?.prompt : undefined;
	if (role !== "picker") {
		// The picker has no tools: no sandbox for it, and a sandbox error must not use up the job's one pick (ADR 0037).
		await prepareSandbox(job, cfg, d.docker, d.engine);
		warnUnchecked(job, allowedFor(job), d.engine.jev !== false); // #69: now that the sandbox settings are known
	}
	const resume = existing?.status === "running";
	const step: Step = existing ?? newStep(job, role, cfg, pick);
	if (!existing) {
		if (role === "worker" || role === "reproducer") step.headBefore = (await d.actions.head(job.repo)).sha;
		job.steps.push(step);
	}
	if (!resume && (role === "worker" || role === "reviewer")) job.branchTips = await d.actions.branchTips?.(job.repo).catch(() => undefined);
	step.status = "running";
	const reads = await envReaderFor(job.repo);
	usePrecedents(job, step, dirname(d.store.dir), reads); // the gate's environment readers too (#217)
	d.store.save(job);
	await runWithFallback(d.engine, d.store, job, step, cfg, prompt, resume, followUp, reads); // once more on the role's fallback when its model cannot serve (#117)
	markEnvReaders(step, await beforeGrantsFor(job.repo), await secretReaderFor(job.repo)); // refused before any grant (59840fb): none to offer; other readers: a warning
	await fileEnhancementsNow(d.actions, job, () => d.store.save(job), cancelRequested(d.store.dir, job.id)); // the step ended cleanly: its ideas go out now, with `fileEnhancements` (#118)
	return step;
}
