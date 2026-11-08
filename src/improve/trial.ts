import type { SandboxConfig } from "../config.ts";
import { removeSandbox, trialSandbox, type DockerCli } from "../sandbox.ts";
import type { Engine, StepRequest, StepResult } from "../types.ts";

/**
 * One trial step under a run's own cap, shared by `crew improve` and `crew bench` (#178, ADR 0025), moved out of src/improve/index.ts:
 * a step does not start unless STEP_RESERVE_USD is left, a step that fails counts FAILED_STEP_ESTIMATE_USD (its real cost is unknown),
 * and with a sandbox each step gets a fresh container, removed after it.
 */

export const IMPROVE_CAP_USD = 5;
/** A trial step that runs longer than this is stuck (e.g. a command waiting for input) and is not scored. */
export const TRIAL_STEP_TIMEOUT_MS = 10 * 60_000;
/** Estimated cost of a step that failed or timed out (its real cost is unknown); counted toward the cap. */
export const FAILED_STEP_ESTIMATE_USD = 0.1;
/** Reserved before each step: a step does not start unless this much budget is left. */
export const STEP_RESERVE_USD = 0.25;

/** What a run spent and may spend. `costTotal` is recomputed by the run's own `total` after a failed step. */
export interface TrialSpend {
	costTotal: number;
	costCap: number;
	failedStepCost: number;
}

export class BudgetExceeded extends Error {
	constructor(run: Pick<TrialSpend, "costTotal" | "costCap">) {
		super(`next step would exceed the cap: ${run.costTotal.toFixed(2)} spent + ${STEP_RESERVE_USD} reserve > ${run.costCap}`);
	}
}

export class TrialRunner {
	private readonly engine: Engine;
	private readonly docker: DockerCli;
	/** Sandbox container of the current step; removed after each step and when a run ends. */
	private readonly containers = new Set<string>();

	constructor(engine: Engine, docker: DockerCli) {
		this.engine = engine;
		this.docker = docker;
	}

	/** Runs `req` with the trial time limit, in a fresh container when `sandbox` is set. Throws BudgetExceeded before it starts when the cap is near. */
	async step(spend: TrialSpend, total: () => number, req: StepRequest, sandbox?: SandboxConfig): Promise<StepResult> {
		if (spend.costTotal + STEP_RESERVE_USD > spend.costCap) throw new BudgetExceeded(spend);
		const box = sandbox ? await trialSandbox(req.cwd, sandbox, this.docker) : undefined;
		if (box) this.containers.add(box.name);
		try {
			return await this.engine.runStep({ ...req, timeoutMs: TRIAL_STEP_TIMEOUT_MS, ...(box ? { sandbox: box } : {}) });
		} catch (err) {
			spend.failedStepCost += FAILED_STEP_ESTIMATE_USD;
			spend.costTotal = total();
			throw err;
		} finally {
			// A fresh container per step: the next step never runs where this one may have left a background command.
			await this.removeContainers();
		}
	}

	/** A timed-out trial may leave a command running in its container: removing the container stops it. */
	async removeContainers(): Promise<void> {
		for (const name of this.containers) await removeSandbox(name, this.docker);
		this.containers.clear();
	}
}
