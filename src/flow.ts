import { loadConfig, type CrewConfig } from "./config.ts";
import { parseVerdict, plannerPrompt, RESUME_PROMPT, reviewerPrompt, workerPrompt } from "./prompts.ts";
import { newJobId, type Store } from "./store.ts";
import type { Actions, Engine, Job, Role, Step } from "./types.ts";

/**
 * The dispatcher. Every change to a job is saved before and after each step,
 * so `resume` can always pick up from the logbook.
 *
 *   planning -> awaiting_plan_approval -(approve)-> working <-> reviewing (max N rounds)
 *     -> awaiting_push_approval -(approve)-> pushing -> done
 *   any point: over_budget | needs_human | failed | cancelled
 */
export class Crew {
	private readonly store: Store;
	private readonly engine: Engine;
	private readonly actions: Actions;
	private readonly configFor: (repo: string) => CrewConfig;

	constructor(store: Store, engine: Engine, actions: Actions, configFor: (repo: string) => CrewConfig = loadConfig) {
		this.store = store;
		this.engine = engine;
		this.actions = actions;
		this.configFor = configFor;
	}

	async start(task: string, repo: string): Promise<Job> {
		const cfg = this.configFor(repo);
		const id = newJobId();
		const now = new Date().toISOString();
		const job: Job = {
			id, task, repo, branch: `${cfg.branchPrefix}${id}`, status: "planning", round: 1,
			steps: [], costTotal: 0, costCap: cfg.costCapUsd, createdAt: now, updatedAt: now,
		};
		this.store.save(job);
		await this.actions.prepareBranch(repo, job.branch);
		return this.advance(job);
	}

	/** Human approval: of the plan, or of pushing the reviewed branch. */
	async approve(id: string): Promise<Job> {
		const job = this.store.load(id);
		if (job.status === "awaiting_plan_approval") {
			job.status = "working";
			this.store.save(job);
			return this.advance(job);
		}
		if (job.status === "awaiting_push_approval" || job.status === "needs_human") {
			job.status = "pushing";
			this.store.save(job);
			return this.advance(job);
		}
		throw new Error(`Job ${id} is ${job.status}; nothing to approve`);
	}

	async reject(id: string, note = "rejected by human"): Promise<Job> {
		const job = this.store.load(id);
		job.status = "cancelled";
		job.note = note;
		this.store.save(job);
		return job;
	}

	/** Continue a job after a crash or restart, from the last saved point. */
	async resume(id: string): Promise<Job> {
		return this.advance(this.store.load(id));
	}

	private async advance(job: Job): Promise<Job> {
		const cfg = this.configFor(job.repo);
		try {
			while (true) {
				if (job.costTotal > job.costCap) return this.stop(job, "over_budget", `cost $${job.costTotal.toFixed(2)} > cap $${job.costCap}`);
				switch (job.status) {
					case "planning": {
						await this.step(job, "planner", cfg, plannerPrompt(job));
						job.status = "awaiting_plan_approval";
						this.store.save(job);
						return job;
					}
					case "working": {
						const feedback = job.round > 1 ? this.lastOutput(job, "reviewer", job.round - 1) : undefined;
						await this.step(job, "worker", cfg, workerPrompt(job, this.lastOutput(job, "planner") ?? "", feedback));
						if (!(await this.actions.hasCommits(job.repo, job.branch))) return this.stop(job, "needs_human", "worker made no commits");
						job.status = "reviewing";
						this.store.save(job);
						break;
					}
					case "reviewing": {
						const out = await this.step(job, "reviewer", cfg, reviewerPrompt(job));
						const verdict = parseVerdict(out);
						job.verdict = verdict;
						if (verdict === "APPROVE") return this.stop(job, "awaiting_push_approval");
						if (verdict === "NEEDS HUMAN") return this.stop(job, "awaiting_push_approval", "reviewer: needs human (Tier 2)");
						if (verdict === undefined) return this.stop(job, "needs_human", "reviewer gave no verdict");
						if (job.round >= cfg.maxReviewRounds) return this.stop(job, "needs_human", `still REQUEST CHANGES after ${job.round} rounds`);
						job.round += 1;
						job.status = "working";
						this.store.save(job);
						break;
					}
					case "pushing": {
						job.prUrl = await this.actions.pushAndOpenPr(job.repo, job.branch, `crew: ${job.task.slice(0, 60)}`, this.prBody(job));
						return this.stop(job, "done");
					}
					default:
						return job;
				}
			}
		} catch (err) {
			job.resumeFrom = job.status;
			return this.stop(job, "failed", err instanceof Error ? err.message : String(err));
		}
	}

	/** Runs one role step, or continues it if the logbook shows it was cut off. */
	private async step(job: Job, role: Role, cfg: CrewConfig, prompt: string): Promise<string> {
		const existing = job.steps.find((s) => s.role === role && s.round === job.round);
		if (existing?.status === "done") return existing.output ?? "";
		const resume = existing?.status === "running";
		const step: Step = existing ?? {
			role, round: job.round, sessionId: `${job.id}-${role}-r${job.round}`, model: cfg.models[role],
			status: "running", startedAt: new Date().toISOString(), cost: 0,
		};
		if (!existing) job.steps.push(step);
		step.status = "running";
		this.store.save(job);
		const result = await this.engine.runStep({
			role, sessionId: step.sessionId, model: step.model, tools: cfg.tools[role],
			prompt: resume ? RESUME_PROMPT : prompt, cwd: job.repo, resume,
		});
		step.status = "done";
		step.output = result.text;
		step.cost += result.cost;
		step.endedAt = new Date().toISOString();
		job.costTotal += result.cost;
		this.store.save(job);
		return result.text;
	}

	private lastOutput(job: Job, role: Role, round?: number): string | undefined {
		return job.steps.filter((s) => s.role === role && s.status === "done" && (round === undefined || s.round === round)).at(-1)?.output;
	}

	/** Sets the new status. The note always describes the latest stop, so an old error never lingers. */
	private stop(job: Job, status: Job["status"], note?: string): Job {
		job.status = status;
		job.note = note;
		if (status !== "failed") delete job.resumeFrom;
		this.store.save(job);
		return job;
	}

	private prBody(job: Job): string {
		return [
			`Crew job \`${job.id}\`: ${job.task}`,
			"",
			`Review rounds: ${job.round}. Verdict: ${job.verdict ?? "n/a"}. Cost: $${job.costTotal.toFixed(2)}.`,
			...(job.note ? [`Note: ${job.note}`] : []),
			"",
			"<details><summary>Plan</summary>",
			"",
			this.lastOutput(job, "planner") ?? "",
			"",
			"</details>",
		].join("\n");
	}
}
