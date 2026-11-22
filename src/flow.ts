import { dirname } from "node:path";
import { approveJob, resumeJob, type ResumeDeps } from "./flow-resume.ts";
import { reviewingRound, workingRound, type RoundDeps } from "./flow-rounds.ts";
import { abortSyncMerge, startSync, syncBase } from "./base-sync.ts";
import { plannedTier2, planScenarios, shellTestRunner } from "./ci.ts";
import { budgetStop, refuseNewJob } from "./budget.ts";
import { takeSentChanges } from "./job-change.ts";
import { type CostCap, jobConfig, loadConfig, type CrewConfig, withJobModels } from "./config.ts";
import { denyFirst, fromHuman, tidyAsks } from "./flow-asks.ts";
import { afterBranch, newJob, prepareTree, type StartOptions } from "./flow-new-job.ts";
import { skillsRulesNote } from "./skills-age.ts";
import { markProposed } from "./flow-proposal.ts";
import { fileTaskIssue, runTriage } from "./flow-triage.ts";
import { doneNote, measureTestsBefore, shapedPlanStop, pushUrlChange, withPushUrlNote } from "./flow-stops.ts";
import { filesOnStop, handOff, isRunning, lastOutput, MAX_TEST_FIXES, pushOnce, releaseIssue, skipsPlanStep, testsLocally } from "./flow-steps.ts";
import { pickFirst, roleStep, type RoleStepDeps } from "./flow-role-step.ts";
import { baseAgain, filedCall, stopped, takeUndos } from "./flow-auto.ts";
import { dropCheckpoints, type LayerCtx } from "./flow-judge.ts";
import { afterReproducer } from "./flow-repro.ts";
import { configModels } from "./gate-proof.ts";
import { personEvent, stopEvent } from "./job-events.ts";
import { fileAll, needsFiling } from "./issues.ts";
import { plannerPrompt, reproducerPrompt } from "./prompts.ts";
import { cancelRequested, requestStop, withJobLock } from "./job-lock.ts";
import { dockerCli, prepareSandbox, ranWork, releaseSandbox, testRunnerFor, type DockerCli } from "./sandbox.ts";
import type { Store } from "./store.ts";
import type { Actions, CiState, Engine, Job, PickMode, Role, Step, TestRunner } from "./types.ts";
import { goesOnBy, goOnWhileOff, type StopId } from "./flow-go-on.ts";

/**
 * The dispatcher. Every change to a job is saved before and after each step,
 * so `resume` can always pick up from the logbook.
 *
 *   planning -> awaiting_plan_approval -(approve)-> working <-> reviewing (max N rounds)
 *     -> awaiting_push_approval -(approve)-> pushing -> done
 *   needs_human -(approve)-> reviewing if the code changed since the last review, else working with the last review   (never straight to push)
 *   parked (a step's commands the gate could not check, src/flow-asks.ts): needs_human -(approve)-> that step again, those commands allowed once
 *   Before a person (#208, #179, ADR 0023): the person's precedents (src/decisions.ts), the judge (src/flow-judge.ts), one automatic answer per cause (src/flow-auto.ts)
 *   New job with triage (#114, src/flow-triage.ts), before any branch: triager -> cancelled (a duplicate) | needs_human (approve: file the issue) | the issue filed, then planning
 *   any point: over_budget | failed | cancelled
 *   over_budget -(resume with a higher cap from a human, or under crew's spending cap again)-> where it stopped. A push is never stopped: it costs no model money.
 *   A person may change a job's cap at any status but done, cancelled and failed for good (#113); a running job takes it at its next check.
 *
 * Only a completed review with verdict APPROVE or NEEDS HUMAN (Tier 2) reaches awaiting_push_approval, and only a human `approve` from there pushes.
 * `job.skipPlan` and `job.skipReview` (ADR 0045, local jobs) drop the planner step (planning -> working) and the reviewer step (tests, then on to the push with no verdict).
 *
 * `job.skipPlanApproval` and `job.skipPushApproval` (local jobs; set at the start from flags or the settings, never from the repo) skip one wait each:
 *   planning -> working, and a review with verdict APPROVE -> pushing. It opens a PR and never merges. NEEDS HUMAN, no verdict, the last round, a moved branch and the cost cap all still stop the job.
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
 * Local jobs: the permission gate can block git add/commit, so crew commits what each worker round leaves, also with repo hooks off. They keep up with their base branch at each sync point (src/base-sync.ts, #131).
 * Crew runs the test command before the planner step (#184) and on each new commit before a review. A failure this job caused
 * goes back to the worker (MAX_TEST_FIXES), before any paid review. maxReviewRounds counts finished reviews, not rounds.
 *
 * Steps report bugs and ideas outside their task in a `crew-issues` block; crew files them when the job stops
 * (a local job unless `noIssues`, once its plan passed; a CI job only after its push, with `ci.fileIssues`), or on request at any status but a running one (`fileIssues`). With `fileEnhancements` a New job's ideas go out after each step (#118).
 */
export class Crew {
	readonly store: Store; // public: `crew run --ci` checks crew's spending cap with it before it assigns the issue (#112)
	/** An engine for every job, or each job's own (`createEngine` from its saved `engine`, #194, #195): never one per process. */
	private readonly engine: Engine | ((job: Job) => Promise<Engine>);
	private readonly actions: Actions;
	private readonly configFor: (repo: string, base?: string) => CrewConfig;
	private readonly runTests: TestRunner;
	private readonly docker: DockerCli;

	constructor(store: Store, engine: Engine | ((job: Job) => Promise<Engine>), actions: Actions, configFor: (repo: string, base?: string) => CrewConfig = (repo) => loadConfig(repo), runTests: TestRunner = shellTestRunner, docker: DockerCli = dockerCli) {
		this.store = store;
		this.engine = engine;
		this.actions = actions;
		this.configFor = configFor;
		this.runTests = runTests;
		this.docker = docker;
	}

	/**
	 * `worktree`: run in a new git worktree (crew board), so jobs never share or touch your checkout.
	 * `fixBranch` (with `worktree`): start from that branch on origin and push back to it, to fix an open PR; `mergeBase`: merge that base in first (#94).
	 * `ci`: headless CI job; test command, budget and Tier 2 globs are read from the repo now, before any step.
	 */
	async start(task: string, repo: string, opts: StartOptions = {}): Promise<Job> {
		refuseNewJob(this.store); // crew's spending cap (#112): before the job file, a branch or a worktree exists
		const job = newJob(task, repo, withJobModels(this.configFor(repo, repo), opts.models), opts, dirname(this.store.dir));
		this.store.save(job);
		// From the first save, before any await (#55): a reject during setup waits. With triage (#114) the triager runs first, before any branch exists.
		return withJobLock(this.store.dir, job.id, async () => { const at = (opts.triage && (await this.triage(job))) || (await this.setUp(job, repo, opts)); return goesOnBy(dirname(this.store.dir), at) ? this.advance(at) : at; }); // a triage or setup stop whose row is off goes on too (ADR 0036)
	}

	/** The branch or worktree, then the loop. Also once a person approved a triage stop (#114), from what the job saved. */
	private async setUp(job: Job, repo: string, opts: StartOptions): Promise<Job> {
		if (!opts.ci && (job.pushUrl = await this.actions.pushUrl?.(repo).catch(() => undefined))) { job.pushUrlWas = pushUrlChange(this.store.dir, repo, job.pushUrl); this.store.save(job); } // before any step; CI pushes with its checkout's credentials (#80)
		const cancel = await prepareTree(this.actions, job, repo, opts, dirname(this.store.dir), () => this.store.save(job), (note) => this.stop(job, "cancelled", note));
		if (cancel) return this.stop(job, "cancelled", cancel); // cancelled, not failed: a resume must never fall back to your checkout
		job.startNote = [job.startNote, skillsRulesNote()].filter(Boolean).join("; ") || undefined; // #246: a warning for the first stop, not a stop
		const ciStop = await afterBranch(this.actions, job, dirname(this.store.dir), configModels(jobConfig(this.configFor(job.repo, job.baseRepo ?? job.repo), job))); // the start commit's scripts (#176), a conflict fix's merge (#94), CI's base
		return ciStop ? this.stop(job, "needs_human", ciStop) : this.advance(job);
	}

	/** A person approved a triage stop (#114): crew files and assigns the issue, then sets the job up as `start` would have. */
	private async triaged(job: Job, person = true): Promise<Job> {
		if (person) personEvent(job, "approve"); // crew going on by itself is no person touch (ADR 0036)
		const held = await fileTaskIssue(this.actions, job, () => this.store.save(job));
		return held ? this.stop(job, held.status, held.note) : this.setUp(Object.assign(job, { status: "planning", note: undefined }), job.baseRepo ?? job.repo, job.startOptions ?? {});
	}

	/** New job's duplicate check (#114, src/flow-triage.ts): the stopped job, or undefined once crew filed and assigned the issue. */
	private triage(job: Job): Promise<Job | undefined> {
		const cfg = jobConfig(this.configFor(job.repo, job.repo), job);
		return runTriage({ actions: this.actions, job, save: () => this.store.save(job), step: (prompt) => this.step(job, "triager", cfg, prompt), stop: (status, note) => this.stop(job, status, note), cancelled: () => cancelRequested(this.store.dir, job.id) });
	}

	/**
	 * Human approval: of the plan, of pushing a reviewed branch (with its PR into `base`), of a board job's proposal (`post`: posted on its
	 * issue; without it, shown and refused; src/flow-proposal.ts), or of going on from needs_human (`fromHuman`:
	 * a parked job runs the refused step again with its grant, or goes on when nothing was grantable). `asks`: the hash of the refused
	 * commands the person saw (#101). `result`: what the person did or found, for the next worker or reviewer prompt.
	 */
	async approve(id: string, base?: string, asks?: string, result?: string, post = false, once = false): Promise<Job> {
		return approveJob(this.hooks(), id, base, asks, result, post, once);
	}

	/**
	 * Asks the process that runs the job to stop it first (#55): it would go on spending, and its next save would undo the reject.
	 * `deny` (a person's `crew reject`): a parked job's commands are denied instead (`denyFirst`, #101). A list run's Cancel passes none.
	 */
	async reject(id: string, note?: string, deny: boolean | string = false): Promise<Job> {
		const denied = await denyFirst(this.store, id, note, deny); // runs no step
		if (denied) return denied;
		if (!(await requestStop(this.store.dir, id))) throw new Error(`Job ${id}: another crew process still runs it; it was asked to stop at its next check. Reject again in a minute.`);
		return withJobLock(this.store.dir, id, async () => {
			const job = await this.settle(this.stop(personEvent(this.store.load(id), "reject"), "cancelled", note ?? "rejected by human"));
			await abortSyncMerge(this.actions, job, () => this.store.save(job)); // the checkout is not left mid-merge
			await releaseIssue(this.actions, job, () => this.store.save(job));
			return job;
		});
	}

	/** Files what the steps reported, at any status but a running one: another process would be saving this job too. */
	async fileIssues(id: string): Promise<Job> {
		return withJobLock(this.store.dir, id, async () => { // under the lock: an auto merge look saves this job too (#116)
			const job = this.store.load(id);
			if (isRunning(job)) throw new Error(`Job ${id} is ${job.status}; file its issues when it stops`);
			await fileAll(this.actions, job, () => this.store.save(job));
			return job;
		});
	}

	/**
	 * Continue a job after a crash or restart, from the last saved point.
	 * `costCap`, `pickMode`: a human's new cap (#113) and pick mode (#381). Never re-read from .crew.json here: the worker can write that file. `capOnly` (the panel): only save them, never run the job.
	 */
	async resume(id: string, costCap?: CostCap, capOnly = false, pickMode?: PickMode): Promise<Job> {
		return resumeJob(this.hooks(), id, costCap, capOnly, pickMode);
	}

	private async advance(job: Job): Promise<Job> {
		return withJobLock(this.store.dir, job.id, async () => {
			try { // a stop whose row is off goes on with no person (ADR 0036)
				return await goOnWhileOff(await this.loop(job), { actions: this.actions, home: dirname(this.store.dir), save: (j) => this.store.save(j), loop: (j) => this.loop(j), triaged: (j) => this.triaged(j, false), fail: (j, note) => this.stop(j, "failed", note), stopAsked: (j) => cancelRequested(this.store.dir, j.id) });
			} finally {
				await this.settle(job); // also when loop throws (a step made .crew.json invalid): the container still goes
			}
		});
	}

	/** A stopped job gives up its sandbox, also while it waits for a human (src/sandbox.ts releaseSandbox), and files what its steps reported. */
	private async settle(job: Job): Promise<Job> {
		if (job.sandbox) {
			await releaseSandbox(job, this.docker);
			this.store.save(job);
		}
		await dropCheckpoints(this.actions, job, () => this.store.save(job)); // a job that ended keeps no checkpoint ref (#208)
		if (filesOnStop(job) && needsFiling(job)) await filedCall(dirname(this.store.dir), job, () => fileAll(this.actions, job, () => this.store.save(job), true)); // a call for the summary (#182)
		return job;
	}

	private async loop(job: Job): Promise<Job> {
		if (job.autoMerge?.revert) return job; // its PR is merged and reverted: nothing runs again (#189)
		if (job.baseRepo !== undefined && job.repo === job.baseRepo) {
			return this.stop(job, "cancelled", "worktree setup never finished; refusing to run in your checkout");
		}
		const cfg = jobConfig(this.configFor(job.repo, job.baseRepo ?? job.repo), { models: job.models, startModels: job.startModels }); // no picks: they change during the job, so each step lays them on (src/flow-role-step.ts)
		const [home, save] = [dirname(this.store.dir), () => this.store.save(job)];
		try {
			const engine = await this.engineOf(job);
			while (true) {
				if (cancelRequested(this.store.dir, job.id)) return job; // rejected from another process: it sets the status
				takeUndos(job, this.store); // a person's undo of a deny without them, sent while this process runs the job (#221)
				const over = budgetStop(job, this.store); // this job's cap, then crew's spending cap (#112); never at pushing, which spends nothing
				if (over) return this.stop(Object.assign(job, { resumeFrom: job.status }), "over_budget", over);
				switch (job.status) {
					case "planning": {
						// No step yet, so setup may never have finished: a crash, or a job from before setup failures cancelled it.
						if (!ranWork(job)) {
							const { branch } = await this.actions.head(job.repo);
							if (branch !== job.branch) return this.stop(job, "cancelled", `branch setup never finished (on ${branch || "a detached HEAD"}); refusing to plan here`);
							const merge = job.mergeBase && !job.syncMerge ? await startSync(this.actions, job, job.mergeBase, dirname(this.store.dir)) : undefined; // a conflict fix starts its merge (#94), also after a crash: never planned without it
							if (merge) return this.stop(job, "cancelled", merge);
						}
						if (testsLocally(job) && job.testsBefore === undefined) await prepareSandbox(job, cfg, this.docker, engine).then(() => measureTestsBefore(this.actions, job, testRunnerFor(job, this.runTests, this.docker), cfg.worktreeSetup, save)); // the planner sees them (#184); a sandbox job's in its container
						if (job.pickSkips) await pickFirst(await this.deps(job), job, "planner", cfg); // ADR 0046: the picker decides the skips before the plan is skipped
						if (skipsPlanStep(job)) { job.status = "working"; this.store.save(job); break; } // ADR 0045: no planner step
						await this.step(job, "planner", cfg, plannerPrompt(job, home));
						const local = job.ci ? undefined : await shapedPlanStop(job, home, () => this.step(job, "planner", cfg, plannerPrompt(job, home)), () => budgetStop(job, this.store), save); // #231
						if (local) return this.stop(job, local.status, local.note, local.cause);
						if (!job.ci) {
							job.status = "working";
							this.store.save(job);
							break;
						}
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
						const step = await this.step(job, "reproducer", cfg, reproducerPrompt(job, lastOutput(job, "planner") ?? ""));
						const held = await afterReproducer(this.actions, job, job.ci!, step, this.runTests, () => this.store.save(job));
						if (held) return this.stop(job, "needs_human", held);
						job.status = "working"; this.store.save(job); break;
					}
					case "working": {
							const out = await workingRound(this.rd(job, cfg), job, cfg, engine);
							if (out) return out;
							break;
					}
					case "reviewing": {
							const out = await reviewingRound(this.rd(job, cfg), job, cfg, engine);
							if (out) return out;
							break;
					}
					case "pushing": {
						const head = await this.actions.head(job.repo);
						if (job.reviewedSha && head.sha !== job.reviewedSha) return this.stop(job, "needs_human", `branch moved since the review (reviewed ${job.reviewedSha.slice(0, 7)}, now ${head.sha.slice(0, 7)}): approve to review again`, "branch");
						if (await syncBase(this.actions, job, "push", () => this.store.save(job))) break; // also an approved or unattended push: never onto an old base
						if (job.ci?.handoff) return (await handOff(this.actions, job, job.ci, job.ci.handoff), this.stop(job, "ready"));
						const held = await pushOnce(this.actions, job, () => this.store.save(job), this.store.dir);
						return held ? this.stop(job, "awaiting_push_approval", withPushUrlNote(job, held)) : this.stop(job, "done", doneNote(job));
					}
					default:
						if (job.status === "needs_human" && (await baseAgain(this.actions, home, job, save))) break; // held on its base branch: crew answers once, as a person's approve would (#179)
						return job;
				}
			}
		} catch (err) {
			if (cancelRequested(this.store.dir, job.id)) return job; // the step was stopped for a reject
			job.resumeFrom = job.status;
			return this.stop(job, (err as { overBudget?: true }).overBudget ? "over_budget" : "failed", err instanceof Error ? err.message : String(err)); // an engine that stopped the step at its budget: the job waits for a new cap
		}
	}

	/** Runs one role step, or continues it if the logbook shows it was cut off (src/flow-role-step.ts). */
	private async step(job: Job, role: Role, cfg: CrewConfig, prompt: string): Promise<Step> { return roleStep(await this.deps(job), job, role, cfg, prompt); }
	private async deps(job: Job): Promise<RoleStepDeps> { return { engine: await this.engineOf(job), store: this.store, actions: this.actions, docker: this.docker }; }

	private hooks(): ResumeDeps { return { store: this.store, actions: this.actions, triaged: (job) => this.triaged(job), advance: (job) => this.advance(job) }; }
	private rd(job: Job, cfg: CrewConfig): RoundDeps { return { actions: this.actions, store: this.store, runTests: this.runTests, docker: this.docker, step: (job, role, cfg, prompt) => this.step(job, role, cfg, prompt), stop: (job, status, note, cause) => this.stop(job, status, note, cause), propose: (job, ci, proposal, note) => this.propose(job, ci, proposal, note), ctx: (engine): LayerCtx => ({ actions: this.actions, engine, store: this.store, cfg, runTests: testRunnerFor(job, this.runTests, this.docker) }) }; } // the judge (#208); }

	private engineOf(job: Job): Promise<Engine> {
		return typeof this.engine === "function" ? this.engine(job) : Promise.resolve(this.engine);
	}

	/** Sets the new status. The note always describes the latest stop, so an old error never lingers. */
	private stop(job: Job, status: Job["status"], note?: string, cause?: StopId): Job {
		takeSentChanges(job, this.store.dir); // a cap (#113) or a mode (#381) a person sent while it ran, before the status changes; a refused one never fails a stop
		const left = markProposed(job, status, dirname(this.store.dir)); // a proposal, or a reject of one: a board pass leaves its issue (#137)
		Object.assign(job, { status, stopCause: cause, note: [note, left].filter(Boolean).join("; ") || undefined }); // `cause`: the stop's row in the list of stops (ADR 0036)
		if (status !== "failed" && status !== "over_budget") delete job.resumeFrom;
		tidyAsks(job);
		stopEvent(job); // for the outcome metrics (#177)
		job.note = [job.startNote, job.note].filter(Boolean).join("; ") || undefined; // where its base came from (#115), once; after the event, which reads the stop's own words
		delete job.startNote;
		stopped(dirname(this.store.dir), job); // the outcome of its decisions, a call for the summary (#208, #182)
		this.store.save(job);
		return job;
	}

	private propose(job: Job, ci: CiState, proposal: string, note: string): Job {
		ci.proposal = proposal;
		return this.stop(job, "proposal", note);
	}
}
