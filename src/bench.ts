import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spendingLeftUsd } from "./budget.ts";
import { settingsTier2Globs } from "./ci-checks.ts";
import { applyPicks, type CrewConfig } from "./config.ts";
import { envReaderFor, jobRepo, precedentsFor } from "./decisions.ts";
import { allowedFor, MAX_TEST_FIXES, runTestsTidy, skipsPlan, skipsPush, testsLocally } from "./flow-steps.ts";
import { isFinished, RealRepoTouched } from "./improve/index.ts";
import { BudgetExceeded, STEP_RESERVE_USD, TrialRunner, trialRules, type TrialSpend } from "./improve/trial.ts";
import type { TrialEnv } from "./improve/types.ts";
import { withoutFindings } from "./issues.ts";
import { stopCause, type TouchCause } from "./job-events.ts";
import { listPlanStop, stopListPush } from "./list-stops.ts";
import { jobMetrics } from "./metrics.ts";
import { cameBack, factsFor, nextPicks } from "./flow-pick.ts";
import { laterPick, parsePicks, readPickFacts, routableChoices } from "./model-picks.ts";
import { pickerPrompt, plannerPrompt, reviewerPrompt, reviewVerdict, workerPrompt } from "./prompts.ts";
import { stepModel } from "./review-model.ts";
import { inSandboxNoNetwork, nestedGitDirs, removeSandbox, sandboxCfgOf, testRunnerFor, whyNoSandbox, type DockerCli } from "./sandbox.ts";
import { alive } from "./panel/proc.ts";
import { newJobId, type Store } from "./store.ts";
import { GitActions } from "./actions.ts";
import { formatBench } from "./bench-format.ts";
import type { Actions, Engine, Job, Role, StepResult, TestRunner } from "./types.ts";
import { firstWorker } from "./work-base.ts";

/**
 * `crew bench` (#178, ADR 0025): past finished jobs again, with today's skills, prompts and models, each on the engine it saved (#195), to measure a change before it
 * ships. Each job runs in a scratch worktree at its start commit (crew improve's trial worktrees, in `<CREW_HOME>/trials`): planner,
 * worker, crew's commit, the job's tests when it ran them, reviewer, up to `maxReviewRounds`. Each with the job's own sandbox decision
 * (its saved `sandboxCfg`, else the host); one that ran in the sandbox and cannot now is "not comparable" and left out (#186 review I5). Under crew improve's cap rules
 * (src/improve/trial.ts). It never pushes or opens a PR (it has no git or GitHub actions but the trial's), never writes a job file or
 * `decisions.jsonl`, stops when the person's checkout changed, and removes its worktrees and branches, also after a failure. A job that
 * skipped an approval counts a touch where crew's stop list (src/list-stops.ts, #188) would still call a person; it never auto merges.
 */

export const BENCH_LAST = 5;

/** The trial work crew bench needs: improve's, and the removal of a trial's worktree and branch. */
export type BenchEnv = Pick<TrialEnv, "worktree" | "headOf" | "fingerprint" | "branchOf" | "commitAll"> & { removeWorktree(repo: string, name: string, branch: string, tip: string): Promise<void> };

/** A job's trial as its run records it, before the worktree exists: only these are ever removed, by the run or by a later sweep. */
export interface BenchTrial {
	repo: string;
	name: string;
	branch: string;
	/** The branch's last commit the run saw (its start commit, then after each round): the branch goes only at this tip. */
	tip: string;
	removed?: true;
}

/** One side of a comparison: the job as it ran, or its replay. `testsPassed` absent: no tests ran. `touches` absent: unknown. */
export interface BenchSide {
	verdict?: string;
	testsPassed?: boolean;
	rounds: number;
	touches?: number;
	cost: number;
	/** The model picker's step (`--picker`, #354): its cost, also in `cost`. */
	pickerCost?: number;
}

export interface BenchJob {
	jobId: string;
	task: string;
	base: string;
	models: Partial<Record<Role, string>>;
	/** The engine it ran on: the job's own (#195), else today's for a job saved before #194. */
	engine: string;
	/** `stopped`: the replay stopped where a job would wait for a person (`stop`); `error`: a step or git failed. */
	status: "ok" | "stopped" | "error";
	stop?: TouchCause;
	/** The person touches the replay would have needed, by cause (the judge is not asked: every park counts). */
	touches: Partial<Record<TouchCause, number>>;
	bench: BenchSide;
	original: BenchSide;
	error?: string;
	trial?: BenchTrial;
	/** The job ran in the sandbox and its replay cannot ("not comparable: no sandbox (why)"): not replayed, and left out of the totals. */
	notComparable?: string;
	/** Why its worktree or branch could not be removed. */
	cleanup?: string;
	/** With `--picker`: the picker's answers, merged as a job saves them (`problem`: why the last one picked nothing or less). */
	picks?: Job["picks"];
	/** With `--picker` (#373): each pick as it came, the first one and each later one (after the plan, after a round that came back). */
	pickLog?: BenchPick[];
}

/** One picker answer of a replay (#373): when it ran, and what it picked or why it picked nothing. */
export interface BenchPick {
	/** Undefined: the first pick, before the planner. */
	after?: "plan" | "review";
	round: number;
	models: Partial<Record<Role, string>>;
	why: Partial<Record<Role, string>>;
	problem?: string;
	cost: number;
}

export interface BenchTotals {
	jobs: number;
	approved: number;
	testsRun: number;
	testsPassed: number;
	rounds: number;
	/** Over the jobs whose own touches are known, on both sides (`touchesKnown`). */
	touches: number;
	touchesKnown: number;
	cost: number;
	pickerCost: number;
}

export interface BenchRun extends TrialSpend {
	id: string;
	/** The process that runs it: a run whose process is gone left its worktrees, and the next run removes them. */
	pid: number;
	createdAt: string;
	status: "running" | "done" | "over_budget" | "failed";
	engine: string;
	/** `crew bench --picker` (#354): each job asked the model picker first, where it has lists. */
	picker?: true;
	/** The jobs' own cost, printed before the run. */
	estimateUsd: number;
	jobs: BenchJob[];
	totals?: { bench: BenchTotals; original: BenchTotals };
	note?: string;
}

const plan = (j: Job) => j.steps.find((s) => s.role === "planner" && s.status === "done")?.output;
/** The commit a job started from, as crew improve takes it. */
export const startCommit = firstWorker;
/** A fix job (`fix-pr`, its conflicts or review comments) is left out: its replay would lack the PR, the merge or the threads. */
const benchable = (j: Job) => isFinished(j) && !j.ci && !j.pushTo && !j.mergeBase && !j.reviewComments && j.fixPr === undefined && !!plan(j) && !!startCommit(j);

/** The jobs to replay: `ids` in that order, each a finished local job with a plan and a start commit, or the newest `last` of them. */
export function pickBenchJobs(store: Store, ids?: string[], last = BENCH_LAST): Job[] {
	if (ids?.length) {
		return ids.map((id) => {
			const j = store.load(id);
			if (!benchable(j)) throw new Error(`job ${id} is ${j.status}: crew bench replays only finished, approved local jobs with a plan and a start commit`);
			return j;
		});
	}
	return store.list().filter(benchable).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-last);
}

const spent = (run: BenchRun) => Math.round((run.jobs.reduce((a, j) => a + j.bench.cost, 0) + run.failedStepCost) * 10_000) / 10_000;
const sum = (xs: BenchSide[], f: (s: BenchSide) => number) => xs.reduce((a, s) => a + f(s), 0);

/** The totals of one side; the touches only over `known`, the same jobs on both sides (those whose own touches are known). */
export function benchTotals(sides: BenchSide[], known: BenchSide[]): BenchTotals {
	return {
		jobs: sides.length, approved: sides.filter((s) => s.verdict === "APPROVE").length, testsRun: sides.filter((s) => s.testsPassed !== undefined).length,
		testsPassed: sides.filter((s) => s.testsPassed).length, rounds: sum(sides, (s) => s.rounds), touches: sum(known, (s) => s.touches!), touchesKnown: known.length,
		cost: Math.round(sum(sides, (s) => s.cost) * 10_000) / 10_000, pickerCost: Math.round(sum(sides, (s) => s.pickerCost ?? 0) * 10_000) / 10_000,
	};
}

/** The job as it ran: the facts its file holds. Rounds: its worker rounds, as the replay counts them (`round` also counts a reviewer's re-run). */
function originalSide(j: Job): BenchSide {
	const touches = jobMetrics(j).touchTotal;
	return { ...(j.verdict ? { verdict: j.verdict } : {}), ...(j.tested ? { testsPassed: j.tested.exitCode === 0 } : {}), rounds: new Set(j.steps.filter((s) => s.role === "worker").map((s) => s.round)).size, ...(touches !== undefined ? { touches } : {}), cost: j.costTotal };
}

/**
 * Where the replay runs the job's tests: as the job flow ran them for that job (`testsLocally`, `testRunnerFor`). Only a job a person let run
 * them (`runTests`); in the sandbox container when the job ran in one (its `sandboxCfg`), else on the host. Undefined: no tests, as the flow.
 */
export function testsWhere(job: Job): "host" | "sandbox" | undefined {
	if (!testsLocally(job)) return undefined;
	return sandboxCfgOf(job) ? "sandbox" : "host";
}

/** The role models a replay runs; the reviewer's as a job step gets it (#181, `stepModel`): off the worker's, unless `allowSameModelReview`. */
const rolesOf = (c: CrewConfig): BenchJob["models"] => ({ planner: c.models.planner, worker: c.models.worker, reviewer: stepModel({ steps: [{ role: "worker", round: 1, sessionId: "", model: c.models.worker, status: "done", startedAt: "", cost: 0 }] }, "reviewer", c).model });

/** A new job record for the replay's prompts: the task and what crew read at the job's start, none of the person's later answers. */
function replayJob(j: Job, cwd: string, branch: string, base: string, cap: number, tests: boolean): Job {
	const box = sandboxCfgOf(j);
	return {
		id: j.id, task: j.task, repo: cwd, branch, status: "working", round: 1, steps: [], costTotal: 0, costCap: cap, createdAt: j.createdAt, updatedAt: j.updatedAt, syncedSha: base, ...(j.engine ? { engine: j.engine } : {}),
		...(tests ? { testCommand: j.testCommand, runTests: true, ...(j.testsBefore !== undefined ? { testsBefore: j.testsBefore } : {}) } : {}), ...(j.allowedCommands ? { allowedCommands: j.allowedCommands } : {}), ...(j.repoCommands ? { repoCommands: j.repoCommands } : {}),
		...(j.riskMap ? { riskMap: j.riskMap } : {}), ...(box ? { sandboxCfg: box } : {}), ...(j.sandboxFrom ? { sandboxFrom: j.sandboxFrom } : {}), ...(j.issue !== undefined ? { issue: j.issue } : {}),
	};
}

export class Bench {
	private readonly store: Store;
	private readonly env: BenchEnv;
	private readonly configFor: (repo: string, base?: string) => CrewConfig;
	private readonly runTests: TestRunner;
	/** The current job's trial steps; a run's end removes what its last step left. */
	private trials?: TrialRunner;
	private readonly engineName: string;
	private readonly dir: string;

	private readonly docker: DockerCli;
	private readonly engineFor: (job: Job) => Promise<Engine>;
	private readonly tidy: Pick<Actions, "statusEntries" | "discardNew" | "diffChanges" | "ignoredPaths" | "hooksGlob">;

	/** `engineFor`: each job's own engine (`jobEngine`); `engineName`: the engine of a job that saved none. */
	constructor(store: Store, engineFor: (job: Job) => Promise<Engine>, env: BenchEnv, configFor: (repo: string, base?: string) => CrewConfig, runTests: TestRunner, docker: DockerCli, engineName = "pi", tidy: Pick<Actions, "statusEntries" | "discardNew" | "diffChanges" | "ignoredPaths" | "hooksGlob"> = new GitActions()) {
		this.store = store;
		this.docker = docker;
		this.tidy = tidy;
		this.env = env;
		this.configFor = configFor;
		this.runTests = runTests;
		this.engineFor = engineFor;
		this.engineName = engineName;
		this.dir = join(store.dir, "..", "bench");
	}

	/** Replays `jobs` under `cap`; the run is saved after each job, in `<CREW_HOME>/bench/<id>.json`. `picker`: ask the model picker first (#354). */
	async run(jobs: Job[], cap: number, o: { picker?: boolean } = {}): Promise<BenchRun> {
		const run: BenchRun = { id: `b${newJobId().slice(1)}`, createdAt: new Date().toISOString(), status: "running", pid: process.pid, engine: this.engineName, ...(o.picker ? { picker: true as const } : {}), estimateUsd: sum(jobs.map(originalSide), (s) => s.cost), jobs: [], costTotal: 0, costCap: cap, failedStepCost: 0 };
		this.save(run);
		await this.sweep(run);
		try {
			for (const job of jobs) {
				if (run.costTotal + STEP_RESERVE_USD > run.costCap) throw new BudgetExceeded(run);
				await this.replay(run, job, !!o.picker);
				this.save(run);
			}
			run.status = "done";
		} catch (e) {
			run.status = e instanceof BudgetExceeded ? "over_budget" : "failed";
			run.note = e instanceof Error ? e.message : String(e);
		} finally {
			await this.trials?.removeContainers().catch((e) => (run.note = `${run.note ? `${run.note}; ` : ""}${e instanceof Error ? e.message : e}`));
			run.costTotal = spent(run);
			const compared = run.jobs.filter((j) => !j.notComparable); // host results are never compared with sandbox results (review I5)
			const known = compared.filter((j) => j.original.touches !== undefined);
			run.totals = { bench: benchTotals(compared.map((j) => j.bench), known.map((j) => j.bench)), original: benchTotals(compared.map((j) => j.original), known.map((j) => j.original)) };
			this.save(run);
		}
		return run;
	}

	/** One job's replay, pushed to `run.jobs` before its first step. A cap or a changed checkout ends the whole run (thrown, after the cleanup). */
	private async replay(run: BenchRun, job: Job, picker: boolean): Promise<void> {
		const repo = jobRepo(job);
		const base = startCommit(job)!;
		const cfg = this.configFor(repo, repo);
		let use = cfg; // the role models: the picks laid on, with --picker
		const r: BenchJob = { jobId: job.id, task: job.task.split("\n")[0].slice(0, 120), base, models: rolesOf(cfg), engine: job.engine ?? this.engineName, status: "ok", touches: {}, bench: { rounds: 0, cost: 0 }, original: originalSide(job) };
		run.jobs.push(r);
		const engine = await this.engineFor(job);
		const sandbox = sandboxCfgOf(job); // the job's own decision: in its container, or on the host
		const noBox = sandbox ? await whyNoSandbox(engine, jobRepo(job), this.docker) : undefined;
		if (noBox) return void (r.notComparable = `not comparable: no sandbox (${noBox})`); // before any step: nothing spent
		const name = `${run.id}-${job.id}`;
		const branch = `bench/${name}`;
		const touch = (c: TouchCause) => (r.touches[c] = (r.touches[c] ?? 0) + 1);
		let before: string | undefined;
		let trialDir: string | undefined;
		const verify = async () => {
			if ((await this.env.fingerprint(repo)) !== before) throw new RealRepoTouched(repo);
		};
		try {
			before = await this.env.fingerprint(repo); // a job whose folder is gone is that job's error, not the run's
			const trial: BenchTrial = (r.trial = { repo, name, branch, tip: base });
			this.save(run); // recorded before the worktree exists: a killed run's trial is found by the next run's sweep
			const cwd = (trialDir = await this.env.worktree(repo, base, branch, name));
			const tests = testsWhere(job) !== undefined;
			const t = replayJob(job, cwd, branch, base, run.costCap, tests);
			const trials = (this.trials = new TrialRunner(engine, this.docker, () => spendingLeftUsd(this.store)));
			const box: Job = { ...t, id: name }; // the tests' own container, `crew-<trial>`, removed after each run
			const runner = testRunnerFor(box, this.runTests, this.docker);
			const home = dirname(this.store.dir);
			// The step's lists as the job flow builds them (#245): the replay's own sandbox state decides, so a host replay, or a sandbox with a network, gets no allowed list.
			const view: Job = { ...t, ...(sandbox ? { sandbox: box.id } : {}) };
			const allowed = allowedFor(view);
			const repoScripts = allowed ? (job.repoCommands ?? []) : [];
			const granted = [...repoScripts, ...precedentsFor(home, job, await envReaderFor(cwd), inSandboxNoNetwork(view)).granted]; // sandbox grants with no network only (N3)
			const tier2 = settingsTier2Globs(repo, home);
			const rows = await trialRules(view, home, repo); // the owner's command rows, as a job step gets them (#313)
			/** `pick`: a later picker step's own session (`-plan`, `-review`), as the job flow names it (src/flow-role-step.ts): the first pick and the one after the plan share a round. */
			const step = async (role: "picker" | "planner" | "worker" | "reviewer", prompt: string, pick?: "plan" | "review"): Promise<StepResult> => {
				const model = role === "picker" ? cfg.models.picker : rolesOf(use)[role]!;
				const startedAt = new Date().toISOString();
				const sessionId = `${name}-${role}-r${t.round}${pick ? `-${pick}` : ""}`;
				const res = await trials.step(run, () => spent(run), {
					role, sessionId, model, tools: cfg.tools[role], prompt, cwd, resume: false,
					...(allowed?.length ? { allowedCommands: allowed } : {}), ...(granted.length ? { grantedCommands: granted } : {}), ...(repoScripts.length ? { scriptShell: true } : {}), ...(tier2.length ? { tier2Globs: tier2 } : {}), ...rows,
				}, sandbox);
				// The replay's own record, as a job keeps it: what a later pick reads (the plan, the rounds, the review that came back, #373).
				t.steps.push({ role, round: t.round, sessionId, model, status: "done", startedAt, endedAt: new Date().toISOString(), output: res.text, cost: res.cost });
				r.bench.cost += res.cost;
				run.costTotal = spent(run);
				if (res.asks?.length || res.ungrantable?.length) touch("park");
				await verify();
				return res;
			};
			const stop = (c: TouchCause) => ((r.status = "stopped"), (r.stop = c), touch(c));
			/**
			 * A picker step as the job flow's (src/flow-pick.ts `pickModels`), but the cap and a changed checkout still end the run: the first pick
			 * before the planner (`routableChoices`), then the later picks before a worker step (`laterPick`, #373): once the plan exists, and each
			 * round that came back, with the same facts. Past lines: jobs of the replayed job's folder, before it; cost rank: jobs of any date; never its own result.
			 */
			const pick = async (): Promise<void> => {
				const first = picker ? routableChoices(cfg, t) : {};
				const later = Object.keys(first).length || !picker ? undefined : laterPick(t, cameBack(t));
				const choices = later?.choices ?? first;
				const asked = Object.keys(choices) as Role[];
				if (!asked.length) return;
				const { ranks, ...facts } = readPickFacts(() => this.store.list(), job, choices);
				const tried = later?.after === "review" ? t.steps.findLast((x) => x.role === "worker" && x.status === "done")?.model : undefined;
				let [answer, cost]: [Omit<NonNullable<Job["picks"]>, "asked">, number] = [{ models: {}, why: {} }, 0];
				try {
					const res = await step("picker", pickerPrompt(t, choices, cfg.allowSameModelReview, { ...(later ? factsFor(t, later.after, home, ranks) : {}), ...facts }), later?.after);
					[answer, cost] = [parsePicks(res.text, choices, tried), res.cost];
				} catch (e) {
					if (e instanceof BudgetExceeded || e instanceof RealRepoTouched) throw e;
					answer = { models: {}, why: {}, problem: `the picker step failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` };
				}
				if (cost) r.bench.pickerCost = (r.bench.pickerCost ?? 0) + cost; // a failed pick leaves it as it was
				t.picks = nextPicks(t.picks, asked, choices, answer, later?.after, t.round);
				(r.pickLog ??= []).push({ ...(later ? { after: later.after } : {}), round: t.round, models: answer.models, why: answer.why, ...(answer.problem ? { problem: answer.problem } : {}), cost });
				[r.picks, use] = [t.picks, applyPicks(cfg, t)];
				r.models = rolesOf(use);
			};
			await pick();
			const thePlan = (await step("planner", plannerPrompt(t))).text;
			const planStop = skipsPlan(job) ? listPlanStop(t, thePlan, home, true) : undefined; // the stop list on a plan no person reads (#188)
			if (!skipsPlan(job) || planStop) touch(planStop ? stopCause({ status: "awaiting_plan_approval", note: planStop }) : "plan");
			let feedback: string | undefined;
			let [fixes, reviews] = [0, 0];
			while (true) {
				await pick(); // after the plan, then each round that came back (#373)
				const head0 = await this.env.headOf(cwd);
				await step("worker", workerPrompt(t, thePlan, feedback, true));
				r.bench.rounds = t.round;
				// Before the commit: the worktree shares its branches with your repo, so a commit on another branch would land on yours.
				if ((await this.env.branchOf(cwd)) !== branch) throw (touch("branch"), new Error(`the worker left ${branch}: nothing committed`));
				if (sandbox && nestedGitDirs(cwd).length) throw new Error("the worker made a git repository inside the trial: nothing committed (its config could run commands on the host)"); // as the job flow and improve
				await this.env.commitAll(cwd, `bench: worker round ${t.round} (crew)`);
				const head = (trial.tip = await this.env.headOf(cwd));
				this.save(run);
				if (head === head0) return void stop("commit");
				if (tests) {
					const res = await runTestsTidy(this.tidy, cwd, t.testCommand!, runner).finally(() => (box.sandbox ? removeSandbox(box.sandbox, this.docker).catch(() => undefined) : undefined));
					t.tested = { sha: head, exitCode: res.exitCode, ...(res.exitCode && res.output ? { output: res.output.slice(-4000) } : {}) };
					r.bench.testsPassed = res.exitCode === 0;
					await verify();
					if (res.exitCode !== 0) {
						if (fixes >= MAX_TEST_FIXES) return void stop("tests");
						[fixes, feedback] = [fixes + 1, undefined];
						t.round++;
						continue;
					}
					fixes = 0;
				}
				const report = withoutFindings((await step("reviewer", reviewerPrompt(t, thePlan))).text);
				reviews++;
				const verdict = reviewVerdict(report);
				if (verdict) r.bench.verdict = verdict;
				if (verdict === "APPROVE") {
					const pushStop = skipsPush(job) ? await stopListPush(this.tidy, t, base, head, home, thePlan) : undefined; // its diff, as before an unattended push
					if (!skipsPush(job) || pushStop) touch(pushStop ? stopCause({ status: "awaiting_push_approval", note: pushStop }) : "push");
					return;
				}
				if (verdict === "NEEDS HUMAN") return void stop("tier2");
				if (verdict === undefined) return void stop("verdict");
				if (reviews >= cfg.maxReviewRounds) return void stop("rounds");
				feedback = report;
				t.round++;
			}
		} catch (e) {
			r.status = "error"; // also a job the cap or a changed checkout cut off: its numbers are not a whole replay
			r.error = e instanceof Error ? e.message.slice(0, 500) : String(e);
			if (e instanceof BudgetExceeded || e instanceof RealRepoTouched) throw e;
		} finally {
			r.bench.touches = Object.values(r.touches).reduce((a, n) => a + (n ?? 0), 0);
			r.bench.cost = Math.round(r.bench.cost * 10_000) / 10_000;
			if (r.bench.pickerCost !== undefined) r.bench.pickerCost = Math.round(r.bench.pickerCost * 10_000) / 10_000; // the sum of each pick (#373)
			if (trialDir && r.trial && (await this.env.branchOf(trialDir).catch(() => "")) === branch) r.trial.tip = await this.env.headOf(trialDir).catch(() => r.trial!.tip); // the trial's own commits; unreadable: the last one recorded
			if (r.trial) await this.removeTrial(r.trial).catch((e: Error) => (r.cleanup = e.message.slice(0, 300)));
		}
	}

	private async removeTrial(t: BenchTrial): Promise<void> {
		await this.env.removeWorktree(t.repo, t.name, t.branch, t.tip);
		t.removed = true;
	}

	/**
	 * A killed run (Ctrl-C, a crash) never got to its cleanup: its trials stay, and its file says running. Before a run, each trial that a
	 * run whose process is gone recorded in its own file loses its worktree and branch (only at the tip it recorded), and that run is marked
	 * failed. Never a branch found by its name alone. Best effort: a failure goes in the notes.
	 */
	private async sweep(run: BenchRun): Promise<void> {
		const ids = existsSync(this.dir) ? readdirSync(this.dir).filter((f) => /^b[a-z0-9]+\.json$/.test(f)).map((f) => f.slice(0, -5)) : [];
		for (const id of ids) {
			const dead = id === run.id ? undefined : this.load(id);
			if (dead?.status !== "running" || alive(dead.pid, dead.createdAt)) continue;
			for (const j of dead.jobs ?? []) {
				if (j.trial && !j.trial.removed) await this.removeTrial(j.trial).catch((e: Error) => (j.cleanup = run.note = `${run.note ? `${run.note}; ` : ""}${dead.id}: ${e.message.slice(0, 200)}`));
			}
			this.save({ ...dead, status: "failed", note: "its process ended before the run did; the next run removed the trials it recorded" });
		}
	}

	private load(id: string): BenchRun | undefined {
		try {
			return /^b[a-z0-9]+$/.test(id) ? (JSON.parse(readFileSync(join(this.dir, `${id}.json`), "utf8")) as BenchRun) : undefined;
		} catch {
			return undefined; // no file, or a broken one: no live run owns it
		}
	}

	private save(run: BenchRun): void {
		mkdirSync(this.dir, { recursive: true });
		writeFileSync(join(this.dir, `${run.id}.json`), JSON.stringify(run, null, 2), { mode: 0o600 });
	}
}

export { formatBench };
