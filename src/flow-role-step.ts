import { dirname } from "node:path";
import type { CrewConfig } from "./config.ts";
import { beforeGrantsFor, envReaderFor, secretReaderFor } from "./decisions.ts";
import { markEnvReaders, warnUnchecked } from "./flow-asks.ts";
import { usePrecedents } from "./flow-auto.ts";
import { runWithFallback } from "./flow-fallback.ts";
import { allowedFor } from "./flow-steps.ts";
import { fileEnhancementsNow } from "./issues.ts";
import { cancelRequested } from "./job-lock.ts";
import { stepModel } from "./review-model.ts";
import { type DockerCli, prepareSandbox } from "./sandbox.ts";
import type { Store } from "./store.ts";
import type { Actions, Engine, Job, Role, Step } from "./types.ts";

/** What one role step needs from the dispatcher. */
export interface RoleStepDeps {
	engine: Engine;
	store: Store;
	actions: Actions;
	docker: DockerCli;
}

/**
 * Runs one role step of `job`, or continues it if the logbook shows it was cut off. Moved here from src/flow.ts for its file limit. At a
 * new step's start: its model (a reviewer on the model that wrote the code gets another, #181), and for a worker or reviewer the person's
 * precedents in the repo (#180) and every local branch's tip, so a step that leaves the job branch can be put back only when it moved
 * nothing (#179). `followUp`: the step of this round is done, and this message goes on in its session (the plan-shape answer, #231).
 */
export async function roleStep(d: RoleStepDeps, job: Job, role: Role, cfg: CrewConfig, prompt: string, followUp?: string): Promise<Step> {
	const existing = job.steps.find((s) => s.role === role && s.round === job.round);
	const again = existing?.status === "done" ? followUp : undefined;
	if (existing?.status === "done" && followUp === undefined) return existing;
	await prepareSandbox(job, cfg, d.docker, d.engine);
	warnUnchecked(job, allowedFor(job), d.engine.jev !== false); // #69: now that the sandbox settings are known
	const resume = existing?.status === "running";
	const step: Step = existing ?? {
		role, round: job.round, sessionId: `${job.id}-${role}-r${job.round}`, ...stepModel(job, role, cfg),
		status: "running", startedAt: new Date().toISOString(), cost: 0,
	};
	if (!existing) {
		if (role === "worker" || role === "reproducer") step.headBefore = (await d.actions.head(job.repo)).sha;
		job.steps.push(step);
	}
	if (!resume && (role === "worker" || role === "reviewer")) job.branchTips = await d.actions.branchTips?.(job.repo).catch(() => undefined);
	step.status = "running";
	usePrecedents(job, step, dirname(d.store.dir), await envReaderFor(job.repo)); // the gate's environment readers too (#217)
	d.store.save(job);
	await runWithFallback(d.engine, d.store, job, step, cfg, prompt, resume, again); // once more on the role's fallback when its model cannot serve (#117)
	markEnvReaders(step, await beforeGrantsFor(job.repo), await secretReaderFor(job.repo)); // refused before any grant (59840fb): none to offer; other readers: a warning
	await fileEnhancementsNow(d.actions, job, () => d.store.save(job), cancelRequested(d.store.dir, job.id)); // the step ended cleanly: its ideas go out now, with `fileEnhancements` (#118)
	return step;
}
