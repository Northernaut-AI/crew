import type { SandboxConfig } from "../config.ts";
import { removeSandbox, trialSandbox, type DockerCli } from "../sandbox.ts";
import { commandRulesFor } from "../owner-rows.ts";
import type { Engine, Job, StepRequest, StepResult } from "../types.ts";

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

/**
 * The owner's command rows for an improve or bench step (#313), built as a job step's are (`commandRulesFor`): `folder` is the checkout whose settings entry applies
 * (the job's own, or northernaut-pi for the coach). Pi sends the value; another engine refuses the step when rows apply. A value the gate's parser cannot read throws.
 */
export async function trialRules(job: Job, home: string, folder: string): Promise<{ commandRules?: string; listRules?: string; listLeft?: number }> {
	const rules = await commandRulesFor({ ...job, repo: folder, baseRepo: undefined }, home);
	return { ...(rules?.json ? { commandRules: rules.json } : {}), ...(rules?.list ? { listRules: rules.list, ...(rules.listLeft === undefined ? {} : { listLeft: rules.listLeft }) } : {}) }; // `gateList`: `list: 1` with no allow rows (no reader here)
}

export class BudgetExceeded extends Error {
	/** `spendingLeft`: crew's spending cap for all jobs, not the run's, has less than the reserve left. */
	constructor(run: Pick<TrialSpend, "costTotal" | "costCap">, spendingLeft?: number) {
		super(spendingLeft === undefined ? `next step would exceed the cap: ${run.costTotal.toFixed(2)} spent + ${STEP_RESERVE_USD} reserve > ${run.costCap}` : `next step would exceed crew's spending cap for all jobs: $${Math.max(0, spendingLeft).toFixed(2)} left, below the ${STEP_RESERVE_USD} reserve`);
	}
}

export class TrialRunner {
	private readonly engine: Engine;
	private readonly docker: DockerCli;
	/** Sandbox container of the current step; removed after each step and when a run ends. */
	private readonly containers = new Set<string>();
	/** What crew's spending cap for all jobs has left (`spendingLeftUsd`); a trial step never gets more. */
	private readonly spendingLeft: () => number;

	constructor(engine: Engine, docker: DockerCli, spendingLeft: () => number = () => Infinity) {
		this.engine = engine;
		this.docker = docker;
		this.spendingLeft = spendingLeft;
	}

	/**
	 * Runs `req` with the trial time limit and what is left of the cap (and of crew's spending cap) as its budget, in a fresh container when `sandbox` is set. Throws
	 * BudgetExceeded before it starts when less than STEP_RESERVE_USD is left. On an engine that does not hold a step to its budget (Pi),
	 * one step can still go past the cap.
	 */
	async step(spend: TrialSpend, total: () => number, req: StepRequest, sandbox?: SandboxConfig): Promise<StepResult> {
		if (spend.costTotal + STEP_RESERVE_USD > spend.costCap) throw new BudgetExceeded(spend);
		const left = this.spendingLeft();
		if (left < STEP_RESERVE_USD) throw new BudgetExceeded(spend, left);
		const box = sandbox ? await trialSandbox(req.cwd, sandbox, this.docker) : undefined;
		if (box) this.containers.add(box.name);
		try {
			// What is left of the run's cap is the step's budget: Claude Code needs one (--max-budget-usd) and holds the step to it; Pi ignores it.
			return await this.engine.runStep({ ...req, timeoutMs: TRIAL_STEP_TIMEOUT_MS, budgetUsd: Math.min(spend.costCap - spend.costTotal, left), ...(box ? { sandbox: box } : {}) });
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
