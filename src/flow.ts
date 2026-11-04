import {
	ciAllowedCommands, ciCostCap, plannedTier2, planScenarios, reproTestEdits, resolveTestCommand, scenarioProblems, shellTestRunner,
	TEST_FILE, tier2Globs, tier2Hits,
} from "./ci.ts";
import { loadConfig, type CrewConfig } from "./config.ts";
import { checkedPrBase, ciProposal, lastOutput, prBody, prTitle, raiseCostCap, releaseIssue } from "./flow-steps.ts";
import { addFindings, fileFindings, NOT_FILED, withoutFindings } from "./issues.ts";
import { parseVerdict, plannerPrompt, reproducerPrompt, RESUME_PROMPT, reviewerPrompt, workerPrompt } from "./prompts.ts";
import { dockerCli, nestedGitDirs, prepareSandbox, releaseSandbox, sandboxRoot, type DockerCli } from "./sandbox.ts";
import { newJobId, type Store } from "./store.ts";
import type { Actions, CiState, Engine, Job, Role, Step, TestRunner } from "./types.ts";

/**
 * The dispatcher. Every change to a job is saved before and after each step,
 * so `resume` can always pick up from the logbook.
 *
 *   planning -> awaiting_plan_approval -(approve)-> working <-> reviewing (max N rounds)
 *     -> awaiting_push_approval -(approve)-> pushing -> done
 *   needs_human -(approve, after the human fixed it)-> reviewing   (never straight to push)
 *   any point: over_budget | failed | cancelled
 *   over_budget -(resume with a higher cap from a human)-> where it stopped. A push is never stopped: it costs no model money.
 *
 * Only a completed review with verdict APPROVE or NEEDS HUMAN (Tier 2) reaches
 * awaiting_push_approval, and only a human `approve` from there pushes.
 *
 * CI jobs (`ci` set) never wait for a human, unless `ci.confirmPr` asks them to (-> awaiting_push_approval before pushing):
 *   planning -> reproducing -> working <-> reviewing -> pushing (draft PR) -> done
 *   Tier 2 (planned or made) -> proposal; no failing test before or no pass after -> needs_human.
 *   With `ci.handoff`, pushing writes a bundle + handoff.json instead (-> ready); `crew publish` pushes later.
 * Crew runs the test command itself: the model's word is never the pass/fail signal.
 * In CI the permission gate blocks git add/commit for agents, so crew commits what the reproducer and each
 * worker round leave (fixed message and identity, no repo hooks); every check then runs on crew's commits.
 * Local jobs with `.crew.json` `sandbox`: each step's bash runs in the job's container (src/sandbox.ts), started
 * before a step and removed whenever the job stops, also while it waits for a human. `.git` is read-only there,
 * so crew commits each worker round on the host, as in CI.
 *
 * Steps report bugs and ideas outside their task in a `crew-issues` block; crew files them once the push is
 * done (a local job unless `noIssues`, a CI job only with `ci.fileIssues`), or on request at any status but a running one (`fileIssues`).
 */
export class Crew {
	private readonly store: Store;
	private readonly engine: Engine;
	private readonly actions: Actions;
	private readonly configFor: (repo: string) => CrewConfig;
	private readonly runTests: TestRunner;
	private readonly docker: DockerCli;

	constructor(store: Store, engine: Engine, actions: Actions, configFor: (repo: string) => CrewConfig = loadConfig, runTests: TestRunner = shellTestRunner, docker: DockerCli = dockerCli) {
		this.store = store;
		this.engine = engine;
		this.actions = actions;
		this.configFor = configFor;
		this.runTests = runTests;
		this.docker = docker;
	}

	/**
	 * `worktree`: run in a new git worktree (crew board), so jobs never share or touch your checkout.
	 * `ci`: headless CI job; test command, budget and Tier 2 globs are read from the repo now, before any step.
	 */
	async start(task: string, repo: string, opts: { issue?: number; assignedByCrew?: boolean; worktree?: boolean; noIssues?: boolean; costCap?: number; ci?: { issue?: string; handoff?: string; costCap?: number; confirmPr?: boolean; runHooks?: boolean; fileIssues?: boolean } } = {}): Promise<Job> {
		const cfg = this.configFor(repo);
		const id = newJobId();
		const now = new Date().toISOString();
		const testCommand = opts.ci ? resolveTestCommand(repo) : undefined;
		const job: Job = {
			id, task, repo, branch: `${cfg.branchPrefix}${id}`, status: "planning", round: 1,
			steps: [], costTotal: 0, costCap: opts.ci ? ciCostCap(repo, cfg.costCapUsd, opts.ci.costCap) : (opts.costCap ?? cfg.costCapUsd), createdAt: now, updatedAt: now,
			...(opts.issue !== undefined ? { issue: opts.issue } : {}),
			...(opts.assignedByCrew ? { assignedByCrew: true } : {}),
			...(opts.noIssues ? { noIssues: true } : {}),
			// Saved before setup, so a crash mid-setup leaves repo === baseRepo, which advance() refuses to run.
			...(opts.worktree ? { baseRepo: repo } : {}),
			...(opts.ci ? { ci: { ...(opts.ci.issue ? { issue: opts.ci.issue } : {}), ...(opts.ci.handoff ? { handoff: opts.ci.handoff } : {}), ...(opts.ci.confirmPr ? { confirmPr: true } : {}), ...(opts.ci.runHooks ? { runHooks: true } : {}), ...(opts.ci.fileIssues ? { fileIssues: true } : {}), ...(testCommand ? { testCommand } : {}), tier2Globs: tier2Globs(repo), allowedCommands: ciAllowedCommands(repo, testCommand), tests: {} } } : {}),
		};
		this.store.save(job);
		if (opts.worktree) {
			try {
				job.repo = await this.actions.prepareWorktree(repo, job.branch);
			} catch (err) {
				// Cancelled, not failed: a resume must never fall back to running in your checkout.
				return this.stop(job, "cancelled", `worktree setup failed: ${err instanceof Error ? err.message : err}`);
			}
			this.store.save(job);
		} else {
			try {
				await this.actions.prepareBranch(repo, job.branch);
			} catch (err) {
				// Cancelled, not left in planning, where a resume would plan on whatever is checked out. The caller still gets the error.
				this.stop(job, "cancelled", `branch setup failed: ${err instanceof Error ? err.message : err}`);
				throw err;
			}
		}
		if (job.ci) {
			// Saved: an approval or resume in a later process has no other way to know the PR's base.
			if (this.actions.base) job.prBase = this.actions.base;
			job.ci.baseSha = (await this.actions.head(job.repo)).sha;
			if (!job.ci.testCommand) return this.stop(job, "needs_human", "no test command: set commands.test in product-pack.yml or a \"test\" script in package.json");
		}
		return this.advance(job);
	}

	/** Human approval: of the plan, of pushing a reviewed branch (with its PR into `base`), or of a human fix (re-review). */
	async approve(id: string, base?: string): Promise<Job> {
		const job = this.store.load(id);
		const next: Partial<Record<Job["status"], Job["status"]>> = {
			awaiting_plan_approval: "working",
			awaiting_push_approval: "pushing",
			needs_human: "reviewing",
		};
		const to = next[job.status];
		if (!to) throw new Error(`Job ${id} is ${job.status}; nothing to approve`);
		if (base !== undefined) job.prBase = await checkedPrBase(job, base, this.actions);
		if (job.status === "needs_human") {
			// The human fixed something by hand: review that state again in a fresh round.
			job.round += 1;
			job.verdict = undefined;
			job.reviewedSha = undefined;
		}
		job.status = to;
		this.store.save(job);
		return this.advance(job);
	}

	async reject(id: string, note = "rejected by human"): Promise<Job> {
		const job = await this.settle(this.stop(this.store.load(id), "cancelled", note));
		await releaseIssue(this.actions, job, () => this.store.save(job));
		return job;
	}

	/** Files what the steps reported, at any status but a running one: another process would be saving this job too. */
	async fileIssues(id: string): Promise<Job> {
		const job = this.store.load(id);
		if (["planning", "reproducing", "working", "reviewing", "pushing"].includes(job.status)) throw new Error(`Job ${id} is ${job.status}; file its issues when it stops`);
		const note = await fileFindings(this.actions, job, () => this.store.save(job));
		if (note || job.note?.startsWith(NOT_FILED)) job.note = note;
		this.store.save(job);
		return job;
	}

	/**
	 * Continue a job after a crash or restart, from the last saved point.
	 * `costCap`: a human's higher cap for an over-budget job. Never re-read from .crew.json here: the worker can write that file.
	 */
	async resume(id: string, costCap?: number): Promise<Job> {
		const job = this.store.load(id);
		if (costCap !== undefined) {
			raiseCostCap(job, costCap);
			this.store.save(job);
		}
		if (job.status === "failed" && job.resumeFrom) job.status = job.resumeFrom;
		return this.advance(job);
	}

	private async advance(job: Job): Promise<Job> {
		try {
			return await this.loop(job);
		} finally {
			await this.settle(job); // also when loop throws (a step made .crew.json invalid): the container still goes
		}
	}

	/** A stopped job gives up its sandbox, also while it waits for a human (src/sandbox.ts releaseSandbox). */
	private async settle(job: Job): Promise<Job> {
		if (!job.sandbox) return job;
		await releaseSandbox(job, this.docker);
		this.store.save(job);
		return job;
	}

	private async loop(job: Job): Promise<Job> {
		if (job.baseRepo !== undefined && job.repo === job.baseRepo) {
			return this.stop(job, "cancelled", "worktree setup never finished; refusing to run in your checkout");
		}
		const cfg = this.configFor(job.repo);
		try {
			while (true) {
				// Not at pushing: it spends nothing, and stopping there would throw away a reviewed change.
				if (job.status !== "pushing" && job.costTotal > job.costCap) {
					if (job.status !== "over_budget") job.resumeFrom = job.status;
					return this.stop(job, "over_budget", `cost $${job.costTotal.toFixed(2)} > cap $${job.costCap}`);
				}
				switch (job.status) {
					case "planning": {
						// No step yet, so setup may never have finished: a crash, or a job from before setup failures cancelled it.
						if (!job.steps.length) {
							const { branch } = await this.actions.head(job.repo);
							if (branch !== job.branch) return this.stop(job, "cancelled", `branch setup never finished (on ${branch || "a detached HEAD"}); refusing to plan here`);
						}
						await this.step(job, "planner", cfg, plannerPrompt(job));
						if (!job.ci) return this.stop(job, "awaiting_plan_approval");
						const plan = lastOutput(job, "planner") ?? "";
						const tier2 = plannedTier2(plan, job.ci.tier2Globs);
						if (tier2.length) return this.propose(job, job.ci, plan, `plan touches Tier 2: ${tier2.join(", ")}`);
						job.ci.scenarios = planScenarios(plan);
						if (!job.ci.scenarios.length) return this.stop(job, "needs_human", "the plan lists no test scenarios (| S1 | ... | rows)");
						job.status = "reproducing";
						this.store.save(job);
						break;
					}
					case "reproducing": {
						const ci = job.ci!;
						const step = await this.step(job, "reproducer", cfg, reproducerPrompt(job, lastOutput(job, "planner") ?? ""));
						let head = await this.actions.head(job.repo);
						if (head.branch !== job.branch) return this.stop(job, "needs_human", `reproducer left branch ${job.branch} (now on ${head.branch || "a detached HEAD"})`);
						if (await this.commitAll(job, "test: reproduce the reported bug (crew)")) head = await this.actions.head(job.repo);
						const committed = !!step.headBefore && head.sha !== step.headBefore && (await this.actions.isAncestor(job.repo, step.headBefore, head.sha));
						if (!committed) return this.stop(job, "needs_human", "could not reproduce: the reproducer made no changes");
						ci.reproSha = head.sha;
						const loose = await this.actions.uncommitted(job.repo);
						if (loose.length) return this.stop(job, "needs_human", `reproducer left uncommitted changes: ${loose.join(", ")}`);
						ci.tests.before = await this.runTests(job.repo, ci.testCommand!);
						this.store.save(job);
						if (ci.tests.before.exitCode === 0) return this.stop(job, "needs_human", `could not reproduce: \`${ci.testCommand}\` passes with the reproduction test`);
						job.status = "working";
						this.store.save(job);
						break;
					}
					case "working": {
						const feedback = job.round > 1 ? lastOutput(job, "reviewer", job.round - 1) : undefined;
						const crewCommits = !!(job.ci || job.sandboxCfg || this.engine.crewCommits);
						const step = await this.step(job, "worker", cfg, workerPrompt(job, lastOutput(job, "planner") ?? "", feedback, crewCommits));
						let head = await this.actions.head(job.repo);
						if (head.branch !== job.branch) return this.stop(job, "needs_human", `worker left branch ${job.branch} (now on ${head.branch || "a detached HEAD"})`);
						// Sandbox (.git read-only) and DurableEngine (gate blocks git commit): crew commits on the host (no repo hooks), as in CI.
						const nested = job.sandboxCfg ? nestedGitDirs(job.repo) : [];
						if (nested.length) return this.stop(job, "needs_human", `a step created a git repository inside the checkout: ${nested.slice(0, 5).join(", ")}; not committed (its config could run commands on the host): remove it, then approve`);
						const message = job.ci ? `fix: make the reproduction test pass (crew round ${job.round})` : `fix: worker round ${job.round} (crew)`;
						if (crewCommits && (await this.commitAll(job, message))) head = await this.actions.head(job.repo);
						const advanced = !!step.headBefore && head.sha !== step.headBefore && (await this.actions.isAncestor(job.repo, step.headBefore, head.sha));
						if (!advanced) return this.stop(job, "needs_human", `worker made no new commits in round ${job.round}`);
						step.headAfter = head.sha;
						job.status = "reviewing";
						this.store.save(job);
						break;
					}
					case "reviewing": {
						const head = await this.actions.head(job.repo);
						if (head.branch !== job.branch) return this.stop(job, "needs_human", `expected branch ${job.branch} checked out for review, found ${head.branch}`);
						const step = await this.step(job, "reviewer", cfg, reviewerPrompt(job, lastOutput(job, "planner") ?? ""));
						job.reviewedSha = head.sha;
						const verdict = parseVerdict(withoutFindings(step.output ?? ""));
						job.verdict = verdict;
						if (job.ci && verdict === "NEEDS HUMAN") return this.propose(job, job.ci, ciProposal(job, []), "reviewer: needs human (Tier 2)");
						if (job.ci && verdict === "APPROVE") {
							const stop = await this.ciChecks(job, job.ci, head.sha);
							if (stop) return stop;
							if (job.ci.confirmPr) return this.stop(job, "awaiting_push_approval", "every check passed; approve to push and open the draft PR");
							job.status = "pushing";
							this.store.save(job);
							break;
						}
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
						const head = await this.actions.head(job.repo);
						if (job.reviewedSha && head.sha !== job.reviewedSha) {
							return this.stop(job, "needs_human", `branch moved since the review (reviewed ${job.reviewedSha.slice(0, 7)}, now ${head.sha.slice(0, 7)}): approve to review again`);
						}
						if (job.ci?.handoff) {
							await this.handOff(job, job.ci, job.ci.handoff);
							return this.stop(job, "ready");
						}
						await this.pushOnce(job);
						// After the push: an issue that cannot be filed never costs a pushed, reviewed change its "done".
						const file = job.ci ? job.ci.fileIssues : !job.noIssues;
						return this.stop(job, "done", file ? await fileFindings(this.actions, job, () => this.store.save(job)) : undefined);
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

	/** Push and open the PR, each at most once: a resume after a crash skips what already happened. */
	private async pushOnce(job: Job): Promise<void> {
		const reviewed = await this.reviewedHead(job);
		if ((await this.actions.remoteSha(job.repo, job.branch)) !== reviewed) {
			// From the main checkout: worktrees share its commits, and Sphinx (in WSL) cannot follow a worktree's Windows gitdir path.
			await this.actions.push(job.baseRepo ?? job.repo, job.branch, reviewed);
			const now = await this.actions.remoteSha(job.repo, job.branch);
			if (now !== reviewed) throw new Error(`remote ${job.branch} is ${now?.slice(0, 7) ?? "missing"}, expected the reviewed ${reviewed.slice(0, 7)}`);
		}
		job.pushedSha = reviewed;
		this.store.save(job);
		if (!job.prUrl) {
			job.prUrl = (await this.actions.findPr(job.repo, job.branch)) ?? (await this.actions.createPr(job.repo, job.branch, prTitle(job), prBody(job), job.prBase));
			this.store.save(job);
		}
	}

	/** The reviewed commit, checked out on the job branch; anything else is refused. */
	private async reviewedHead(job: Job): Promise<string> {
		const head = await this.actions.head(job.repo);
		if (head.branch !== job.branch) throw new Error(`expected ${job.branch} checked out to push, found ${head.branch}`);
		if (!job.reviewedSha) throw new Error("no completed review; refusing to push");
		if (head.sha !== job.reviewedSha) {
			throw new Error(`branch moved since the review (reviewed ${job.reviewedSha.slice(0, 7)}, now ${head.sha.slice(0, 7)}); run crew approve on the needs_human job to review again`);
		}
		return job.reviewedSha;
	}

	/** CI hand-off: the reviewed commit and the draft PR crew would have opened go to `dir`; the publish job pushes them. */
	private async handOff(job: Job, ci: CiState, dir: string): Promise<void> {
		if (!this.actions.handoff) throw new Error("these actions cannot write a hand-off");
		const headSha = await this.reviewedHead(job);
		await this.actions.handoff(job.repo, dir, {
			jobId: job.id, branch: job.branch, baseSha: ci.baseSha!, headSha, title: prTitle(job), body: prBody(job),
			...(ci.issue ? { closes: ci.issue } : {}),
		});
	}

	/** Runs one role step, or continues it if the logbook shows it was cut off. */
	private async step(job: Job, role: Role, cfg: CrewConfig, prompt: string): Promise<Step> {
		const existing = job.steps.find((s) => s.role === role && s.round === job.round);
		if (existing?.status === "done") return existing;
		await prepareSandbox(job, cfg, this.docker, this.engine);
		const resume = existing?.status === "running";
		const step: Step = existing ?? {
			role, round: job.round, sessionId: `${job.id}-${role}-r${job.round}`, model: cfg.models[role],
			status: "running", startedAt: new Date().toISOString(), cost: 0,
		};
		if (!existing) {
			if (role === "worker" || role === "reproducer") step.headBefore = (await this.actions.head(job.repo)).sha;
			job.steps.push(step);
		}
		step.status = "running";
		this.store.save(job);
		const result = await this.engine.runStep({
			role, sessionId: step.sessionId, model: step.model, tools: cfg.tools[role],
			prompt: resume ? RESUME_PROMPT : prompt, cwd: job.repo, resume,
			...(job.ci?.allowedCommands ? { allowedCommands: job.ci.allowedCommands } : {}),
			...(job.sandbox ? { sandbox: { name: job.sandbox, root: sandboxRoot(job.repo) } } : {}),
		});
		step.status = "done";
		step.output = result.text;
		addFindings(job, result.text);
		step.cost += result.cost;
		if (result.toolCalls !== undefined) step.toolCalls = (step.toolCalls ?? 0) + result.toolCalls;
		if (result.blocked?.length) step.blocked = [...new Set([...(step.blocked ?? []), ...result.blocked])];
		step.endedAt = new Date().toISOString();
		job.costTotal += result.cost;
		this.store.save(job);
		return step;
	}

	/** CI and sandbox jobs: agents cannot commit, so crew commits what a step left (true if it committed). */
	private async commitAll(job: Job, message: string): Promise<boolean> {
		if (!this.actions.commitAll) throw new Error("these actions cannot commit");
		return this.actions.commitAll(job.repo, message, job.ci?.runHooks);
	}

	/** Sets the new status. The note always describes the latest stop, so an old error never lingers. */
	private stop(job: Job, status: Job["status"], note?: string): Job {
		job.status = status;
		job.note = note;
		if (status !== "failed" && status !== "over_budget") delete job.resumeFrom;
		this.store.save(job);
		return job;
	}

	/**
	 * CI checks after an approving review, all measured by crew on the reviewed commit: no Tier 2 file changed,
	 * nothing left uncommitted, the reproduction test untouched by the fix, and the test command passes.
	 */
	private async ciChecks(job: Job, ci: CiState, sha: string): Promise<Job | undefined> {
		ci.changed = await this.actions.changedFiles(job.repo, ci.baseSha!, sha);
		const tier2 = tier2Hits(ci.changed, ci.tier2Globs);
		if (tier2.length) return this.propose(job, ci, ciProposal(job, tier2), `change touches Tier 2: ${tier2.join(", ")}`);
		const loose = await this.actions.uncommitted(job.repo);
		if (loose.length) return this.stop(job, "needs_human", `uncommitted changes after the fix: ${loose.join(", ")}`);
		if (!this.actions.diff) throw new Error("these actions cannot diff");
		const reproFiles = await this.actions.changedFiles(job.repo, ci.baseSha!, ci.reproSha!);
		const touched = reproTestEdits(await this.actions.diff(job.repo, ci.reproSha!, sha, reproFiles));
		if (touched.length) return this.stop(job, "needs_human", `the fix changed the reproduction test: ${touched.join(", ")}`);
		const testFiles = ci.changed.filter((f) => TEST_FILE.test(f) || reproFiles.includes(f));
		const scenarios = scenarioProblems(await this.actions.diff(job.repo, ci.baseSha!, sha, testFiles), ci.scenarios ?? []);
		if (scenarios.length) return this.stop(job, "needs_human", `scenario tests: ${scenarios.join("; ")}`);
		ci.tests.after = await this.runTests(job.repo, ci.testCommand!);
		this.store.save(job);
		if (ci.tests.after.exitCode !== 0) return this.stop(job, "needs_human", `\`${ci.testCommand}\` still fails after the fix (exit ${ci.tests.after.exitCode})`);
		return undefined;
	}

	private propose(job: Job, ci: CiState, proposal: string, note: string): Job {
		ci.proposal = proposal;
		return this.stop(job, "proposal", note);
	}
}
