import { dirname } from "node:path";
import { abortSyncMerge, beforeWorker, mergeRoundMessage, startSync, syncBase, workerRoundStop } from "./base-sync.ts";
import { plannedTier2, planScenarios, shellTestRunner } from "./ci.ts";
import { budgetStop, refuseNewJob } from "./budget.ts";
import { handOverResume, takeResumeChanges, takeSentChanges } from "./job-change.ts";
import { type CostCap, jobConfig, loadConfig, type CrewConfig, overCap, withJobModels } from "./config.ts";
import { checkAsks, denyFirst, fromHuman, parkOn, tidyAsks, workerStop } from "./flow-asks.ts";
import { afterBranch, newJob, prepareTree, type StartOptions } from "./flow-new-job.ts";
import { skillsRulesNote } from "./skills-age.ts";
import { acceptProposal, markProposed } from "./flow-proposal.ts";
import { fileTaskIssue, runTriage } from "./flow-triage.ts";
import { doneNote, liftTier2, measureTestsBefore, noteRewrite, shapedPlanStop, pushUrlChange, tier2BlockNote, unattendedPushStop, withPushUrlNote } from "./flow-stops.ts";
import { checkedPrBase, ciChecks, ciProposal, commitStep, filesOnStop, handOff, isRunning, lastOutput, prTitle, pushOnce, releaseIssue, reviewCount, skipsPlanStep, skipsPush, skipsReviewStep, testOnce, testsFail, testsLocally } from "./flow-steps.ts";
import { pickFirst, roleStep, type RoleStepDeps } from "./flow-role-step.ts";
import { baseAgain, denyAndGo, filedCall, onJobBranch, reviewAgain, stopped, takeUndos, tryAuto, undoDenyOf, workerAgain } from "./flow-auto.ts";
import { checkJudged, dropCheckpoints, judgeGrant, type LayerCtx } from "./flow-judge.ts";
import { afterReproducer } from "./flow-repro.ts";
import { skipModeGoOn, skipModeNote } from "./skip-mode.ts";
import { skippedReview } from "./flow-skip-review.ts";
import { configModels } from "./gate-proof.ts";
import { personEvent, stopEvent } from "./job-events.ts";
import { fileAll, needsFiling, withoutFindings } from "./issues.ts";
import { parseVerdict, plannerPrompt, reproducerPrompt, reviewerPrompt, reviewVerdict, workerPrompt } from "./prompts.ts";
import { cancelRequested, lockHolder, requestStop, withJobLock } from "./job-lock.ts";
import { dockerCli, nestedGitDirs, prepareSandbox, ranWork, releaseSandbox, testRunnerFor, type DockerCli } from "./sandbox.ts";
import type { Store } from "./store.ts";
import type { Actions, CiState, Engine, Job, PickMode, Role, Step, TestRunner } from "./types.ts";
import { goesOnBy, goOnWhileOff, type StopId } from "./flow-go-on.ts";

const MAX_TEST_FIXES = 2; // how many worker rounds in a row may go to a failing test before a person decides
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
		const undone = asks === undefined ? undefined : await undoDenyOf(this.store, id, asks); // `--asks <deny id>`: an undo, no approve (#221)
		if (undone) return undone;
		return withJobLock(this.store.dir, id, async () => {
			const job = this.store.load(id);
			if (job.autoMerge?.revert) throw new Error(`Job ${id} waits on the revert of its merge: merge or close that PR on GitHub, then reject this job (#189)`);
			job.personApproved = true; // crew never merges this job's PR on its own (#116)
			if (job.status === "needs_human" && job.triage === "asks") return this.triaged(job); // a person says it is new work
			if (job.status === "proposal" || post) return acceptProposal(this.actions, job, () => this.store.save(job), { flags: [base, asks, result].some((v) => v !== undefined), post }, dirname(this.store.dir)); // #137
			const next: Partial<Record<Job["status"], Job["status"]>> = {
				awaiting_plan_approval: "working",
				awaiting_push_approval: "pushing",
				needs_human: "reviewing",
			};
			let to = next[job.status];
			if (!to) throw new Error(`Job ${id} is ${job.status}; nothing to approve`);
			checkAsks(job, asks);
			personEvent(liftTier2(job, dirname(this.store.dir)), "approve"); // a person touch (#177); a yes at a Tier 2 stop frees those files for this job (ADR 0034)
			if (result !== undefined && job.status !== "needs_human") throw new Error(`Job ${id} is ${job.status}; --result is for going on from needs_human`);
			if (base !== undefined) job.prBase = await checkedPrBase(job, base, this.actions);
			if (job.status === "needs_human") {
				const from = await fromHuman(this.actions, job, () => this.store.save(job), result, dirname(this.store.dir), once); // `once`: no precedent (#180)
				if (!from) return job;
				to = from;
			}
			if (to === "pushing") delete job.autoPushed; // a person approved this push: the PR is no draft for lack of one
			Object.assign(job, { status: to, stopCause: undefined, goneOn: undefined }); // a person answered: the stop's row and crew's own go-ons start again (ADR 0036)
			this.store.save(job);
			return this.advance(job);
		});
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
		if ((costCap !== undefined || pickMode !== undefined) && (capOnly || lockHolder(this.store.dir, id))) return handOverResume(this.store, id, costCap, pickMode); // to the live run, or saved under the lock: no run here
		return withJobLock(this.store.dir, id, async () => {
			const job = this.store.load(id);
			takeResumeChanges(job, this.store, costCap, pickMode); // what was sent to a run that ended first, then the new cap and mode
			personEvent(job, "resume"); // a failed or over_budget job that runs again (#177)
			if (job.resumeFrom && (job.status === "failed" || (job.status === "over_budget" && !overCap(job.costTotal, job.costCap)))) job.status = job.resumeFrom; // under its own cap: crew's spending cap stopped it, and the loop checks that again
			return this.advance(isRunning(job) ? { ...job, note: undefined, stopCause: undefined, goneOn: undefined } : job); // the old stop reason is not true while it runs (#74)
		});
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
		const ctx = (engine: Engine): LayerCtx => ({ actions: this.actions, engine, store: this.store, cfg, runTests: testRunnerFor(job, this.runTests, this.docker) }); // the judge (#208)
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
						if (await beforeWorker(this.actions, job, () => this.store.save(job))) break;
						if (testsLocally(job) && job.testsBefore === undefined) await measureTestsBefore(this.actions, job, testRunnerFor(job, this.runTests, this.docker), cfg.worktreeSetup, () => this.store.save(job));
						const feedback = testsFail(job) ? undefined : lastOutput(job, "reviewer"); // a test-fix round: only the failure, not a review already addressed (#81)
						const step = await this.step(job, "worker", cfg, workerPrompt(job, lastOutput(job, "planner") ?? "", feedback, true));
						let head = await onJobBranch(this.actions, home, job, await this.actions.head(job.repo)); // left it: back once (#179)
						if (head.branch !== job.branch) return this.stop(job, "needs_human", `worker left branch ${job.branch} (now on ${head.branch || "a detached HEAD"})`, "branch");
						const nested = job.sandboxCfg ? nestedGitDirs(job.repo) : [];
						if (nested.length) return this.stop(job, "needs_human", `a step created a git repository inside the checkout: ${nested.slice(0, 5).join(", ")}; not committed (its config could run commands on the host): remove it, then approve`, "nestedRepo");
						const message = job.ci ? `fix: make the reproduction test pass (crew round ${job.round})` : (mergeRoundMessage(job) ?? (job.round === 1 ? prTitle(job) : `fix: worker round ${job.round} (crew)`)); // one commit: its message becomes the squash title (#90)
						if (await commitStep(this.actions, job, message)) head = await this.actions.head(job.repo);
						const undone = (await checkJudged(ctx(engine), job, step)) ?? tier2BlockNote(step, job, home); // a judge's grant broke the tests: tree restored (#208)
						if (undone) return this.stop(job, "needs_human", undone);
						const advanced = !!step.headBefore && head.sha !== step.headBefore && (await this.actions.isAncestor(job.repo, step.headBefore, head.sha));
						const held = workerStop(job, step, await workerRoundStop(this.actions, job, step, head.sha, advanced), head.sha, advanced);
						if (held && ((await denyAndGo(this.actions, home, job, step, head.sha, advanced, save)) || (await judgeGrant(ctx(engine), job, step)) || (await skipModeGoOn(this.actions, home, job, step, held, head.sha, advanced, save)) || (await workerAgain(this.actions, home, job, step, held, head.sha, advanced, save)))) break; // before a person (#221, #208, ADR 0034, #179)
						if (held) return this.stop(job, "needs_human", skipModeNote(job, step, held));
						step.headAfter = head.sha;
						job.status = "reviewing";
						this.store.save(job);
						break;
					}
					case "reviewing": {
						const head = await onJobBranch(this.actions, home, job, await this.actions.head(job.repo));
						if (head.branch !== job.branch) return this.stop(job, "needs_human", `expected branch ${job.branch} checked out for review, found ${head.branch}`, "branch");
						if (testsLocally(job)) {
							await testOnce(job, head.sha, testRunnerFor(job, this.runTests, this.docker), () => this.store.save(job), this.actions);
							if (testsFail(job)) {
								if ((job.testFixes ?? 0) >= MAX_TEST_FIXES && !tryAuto(home, job, "tests", `\`${job.testCommand}\` still failed after ${MAX_TEST_FIXES} fix rounds: one more worker round with the test output`)) return this.stop(job, "needs_human", `\`${job.testCommand}\` still fails after ${MAX_TEST_FIXES} fix rounds (exit ${job.tested!.exitCode})`, "tests");
								job.testFixes = (job.testFixes ?? 0) + 1;
								job.round += 1;
								job.status = "working";
								this.store.save(job);
								break;
							}
							delete job.testFixes;
						}
						if (skipsReviewStep(job)) { const out = await skippedReview(this.actions, job, head.sha, home, save); if (out) return this.stop(job, out.status, out.note, out.cause); break; } // ADR 0045: no reviewer step
						const step = await this.step(job, "reviewer", cfg, reviewerPrompt(job, lastOutput(job, "planner") ?? ""));
						const after = await onJobBranch(this.actions, home, job, await this.actions.head(job.repo)); // before any check, restore or push (#179, #208)
						if (after.branch !== job.branch) return this.stop(job, "needs_human", `the reviewer left branch ${job.branch} (now on ${after.branch || "a detached HEAD"})`, "branch");
						step.headAfter = head.sha;
						job.reviewedSha = head.sha;
						const report = withoutFindings(step.output ?? "");
						const verdict = reviewVerdict(report);
						job.verdict = verdict;
						job.note = noteRewrite(job, verdict, report);
						const parked = (await checkJudged(ctx(engine), job, step)) ?? parkOn(job, step, job.note); // before any check or push: a person decides on the refused commands first
						if (parked && (await judgeGrant(ctx(engine), job, step))) break; // or the judge (#208)
						if (parked && !(await skipModeGoOn(this.actions, home, job, step, parked, head.sha, false, save))) return this.stop(job, "needs_human", parked); // skip mode: denied, the verdict stands (ADR 0034)
						if (job.ci && verdict === "NEEDS HUMAN") return this.propose(job, job.ci, ciProposal(job, []), "reviewer: needs human (Tier 2)");
						if (job.ci && verdict === "APPROVE") {
							const stop = await ciChecks(this.actions, job, job.ci, head.sha, this.runTests, () => this.store.save(job));
							if (stop) return stop.proposal ? this.propose(job, job.ci, stop.proposal, stop.note) : this.stop(job, "needs_human", stop.note);
							if (job.ci.confirmPr) return this.stop(job, "awaiting_push_approval", "every check passed; approve to push and open the draft PR");
							job.status = "pushing";
							this.store.save(job);
							break;
						}
						const loose = verdict === "APPROVE" ? await this.actions.uncommitted(job.repo) : []; // the push sends the reviewed commit: anything left in the tree would stay behind unreviewed
						if (loose.length) return this.stop(job, "needs_human", `uncommitted changes after the review: ${loose.slice(0, 5).join(", ")}: commit or remove them, then approve`, "branch");
						if (verdict === "APPROVE" && (await syncBase(this.actions, job, "push", () => this.store.save(job)))) break; // the base moved: tested and reviewed again first
						if (verdict === "APPROVE" && !skipsPush(job)) return this.stop(job, "awaiting_push_approval", withPushUrlNote(job, job.note));
						if (verdict === "APPROVE") {
							const guard = await unattendedPushStop(this.actions, job, head.sha, verdict !== parseVerdict(report), dirname(this.store.dir));
							if (guard) return this.stop(job, "awaiting_push_approval", guard);
							job.autoPushed = true;
							job.status = "pushing";
							this.store.save(job);
							break;
						}
						if (verdict === "NEEDS HUMAN") return this.stop(job, "awaiting_push_approval", withPushUrlNote(job, "reviewer: needs human (Tier 2)"), skipsPush(job) ? "reviewerNeedsHuman" : undefined);
						if (verdict === undefined && reviewAgain(home, job, save)) break; // once more, in a fresh session (#179)
						if (verdict === undefined) return this.stop(job, "needs_human", "reviewer gave no verdict", "reviewRounds");
						if (reviewCount(job) >= cfg.maxReviewRounds) return this.stop(job, "needs_human", `still REQUEST CHANGES after ${reviewCount(job)} rounds`, "reviewRounds");
						job.round += 1;
						job.status = "working";
						this.store.save(job);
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
