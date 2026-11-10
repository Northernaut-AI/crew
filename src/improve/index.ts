import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spendingLeftUsd } from "../budget.ts";
import { resolveTestCommand } from "../ci-pack.ts";
import { settingsTier2Globs } from "../ci-checks.ts";
import { loadConfig, type CrewConfig } from "../config.ts";
import { parseVerdict, plannerPrompt, workerPrompt } from "../prompts.ts";
import { assertDocker, assertSandboxEngine, dockerCli, nestedGitDirs, removeSandbox, testRunnerFor, type DockerCli } from "../sandbox.ts";
import { newJobId, type Store } from "../store.ts";
import type { Engine, Job, TestRunner } from "../types.ts";
import { TEST_CHECK } from "./checks.ts";
import { coachPrompt, compactPrompt, editKind, parseCoach, parseCompact } from "./coach.ts";
import { isFinished, isLesson, judgePrompt, knownBad, knownGood, listSkillFiles, replayable, totalCost } from "./jobs.ts";
import { countMusts, judgeReviewerArm, judgeWorkerArm } from "./score.ts";
import { BudgetExceeded, IMPROVE_CAP_USD, TrialRunner } from "./trial.ts";
import type { Arm, Check, Edit, EditKind, ImproveRun, ReplayResult, ReviewSample, Sample, TrialEnv } from "./types.ts";

// Moved out to keep this file short; re-exported so imports from "./index.ts" keep working.
export { isFinished, knownBad, knownGood, replayable, totalCost } from "./jobs.ts";
export { BudgetExceeded, FAILED_STEP_ESTIMATE_USD, IMPROVE_CAP_USD, STEP_RESERVE_USD, TRIAL_STEP_TIMEOUT_MS } from "./trial.ts";

/**
 * crew improve: learn from a finished job, with the noise designed out.
 *
 *  1. Coach (read-only) proposes up to 3 skill edits AND up to 5 objective checks from the job's must-fix items; it also reads
 *     recent failed and many-round jobs (#187). With --compact, it proposes one shorter version of one skill instead (#187).
 *  2. Each edit is tested where it acts, against its own baseline, N times (5 for a small edit, else 3; #187):
 *     - worker-skill edit: rerun the worker; planner-skill edit: rerun the planner, then the worker;
 *       every run reads the same skill files, so the edit is the only difference;
 *     - every run is graded by objective checks, then by ONE fixed judge (unchanged skills, fixed model);
 *     - reviewer-skill edit: scored on catching problems in the job's known-bad commit without
 *       flagging its known-good commit.
 *  3. Winners must be clearly better and never clearly worse (score.ts), then must not make
 *     up to 2 other past jobs worse (replay).
 *  4. Winners are committed to a LOCAL branch in northernaut-pi. Nothing is pushed or merged.
 */

/** Runs per arm for an edit larger than SMALL_EDIT_CHARS. */
export const SAMPLES = 3;
/** Runs per arm for a small edit (#187): a small edit has a small effect, so it needs more runs to show. */
export const SMALL_EDIT_SAMPLES = 5;
/** An edit is small when neither its `find` nor its `replace` is longer than this. */
export const SMALL_EDIT_CHARS = 300;
/** Failed or many-round jobs the coach reads besides the run's own job (#187). */
const LESSON_JOBS = 3;
const REPLAY_JOBS = 2;
const REPLAY_RUNS = 2;

interface Ctx {
	run: ImproveRun;
	job: Job;
	cfg: CrewConfig;
	plan: string;
	judgeSkills: string;
	mustRead: string[];
	/** HEAD + status of every real repo a trial runs against, taken before its first trial. */
	realRepos: Map<string, string>;
}

export class Improver {
	private readonly store: Store;
	private readonly engine: Engine;
	private readonly env: TrialEnv;
	private readonly configFor: (repo: string, base?: string) => CrewConfig;
	private readonly dir: string;
	/** Runs for every arm, when set (tests); otherwise by the edit's size (`samplesFor`). */
	private readonly samples?: number;
	private readonly docker: DockerCli;
	/** The trial step under the run's cap (src/improve/trial.ts), shared with crew bench. */
	private readonly trials: TrialRunner;

	constructor(store: Store, engine: Engine, env: TrialEnv, configFor: (repo: string, base?: string) => CrewConfig = (repo) => loadConfig(repo), samples?: number, docker: DockerCli = dockerCli) {
		this.store = store;
		this.engine = engine;
		this.env = env;
		this.configFor = configFor;
		this.samples = samples;
		this.docker = docker;
		this.trials = new TrialRunner(engine, docker, () => spendingLeftUsd(store));
		this.dir = join(store.dir, "..", "improve");
		mkdirSync(this.dir, { recursive: true });
	}

	/** `baseOverride`: starting commit for jobs recorded before crew saved one. `compact`: a skill name, for merge and cut (#187). */
	async run(jobId: string, piRepo: string, baseOverride?: string, compact?: string): Promise<ImproveRun> {
		const job = this.store.load(jobId);
		if (!isFinished(job)) throw new Error(`job ${jobId} is ${job.status}; improve learns only from finished, approved jobs`);
		const compactFile = compact === undefined ? undefined : `skills/${compact}/SKILL.md`;
		if (compactFile && (!/^[a-z0-9-]+$/.test(compact!) || !existsSync(join(piRepo, compactFile)))) throw new Error(`--compact: no skill ${compact} in ${piRepo} (expected ${compactFile})`);
		const cfg = this.configFor(job.repo, job.baseRepo ?? job.repo);
		const plan = job.steps.find((s) => s.role === "planner" && s.status === "done")?.output;
		if (baseOverride !== undefined && !/^[0-9a-f]{7,40}$/.test(baseOverride)) throw new Error(`invalid --base commit: ${baseOverride}`);
		const baseSha = baseOverride ?? job.steps.find((s) => s.role === "worker" && s.headBefore)?.headBefore;
		if (!plan || !baseSha) throw new Error(`job ${jobId} has no completed plan or worker step to learn from (older job? pass --base <commit>)`);
		const run: ImproveRun = {
			id: `i${newJobId().slice(1)}`, jobId, repo: job.repo, piRepo, baseSha, status: "running",
			candidates: [], checks: [], rejected: [], arms: [], replay: [], winners: [],
			samplesPerArm: this.samples ?? SAMPLES, coachCost: 0, failedStepCost: 0, costTotal: 0, costCap: IMPROVE_CAP_USD, createdAt: new Date().toISOString(),
		};
		this.save(run);
		try {
			if (cfg.sandbox) {
				assertSandboxEngine(this.engine);
				await assertDocker(this.docker);
			}
			// The test check needs a sandbox and the repo's test command, read as a new job reads it (#187).
			const testCommand = cfg.sandbox ? (job.testCommand ?? resolveTestCommand(job.baseRepo ?? job.repo)) : undefined;
			if (testCommand) run.testCommand = testCommand;
			const read = (f: string) => (existsSync(join(piRepo, f)) ? readFileSync(join(piRepo, f), "utf8") : undefined);
			const lessons = compactFile ? [] : this.store.list().filter((j) => j.id !== job.id && isLesson(j)).slice(-LESSON_JOBS);
			if (compactFile) run.compact = compactFile;
			if (lessons.length) run.lessons = lessons.map((j) => j.id);
			const coach = await this.engine.runStep({
				role: "coach", sessionId: `${run.id}-coach`, model: cfg.models.coach, tools: cfg.tools.coach,
				prompt: compactFile ? compactPrompt(job, compactFile, read(compactFile) ?? "", !!testCommand) : coachPrompt(job, listSkillFiles(piRepo), lessons, !!testCommand),
				cwd: piRepo, resume: false, ...this.tier2(piRepo),
			});
			run.coachCost = coach.cost;
			run.costTotal = totalCost(run);
			const parsed = compactFile ? parseCompact(coach.text, compactFile, read, !!testCommand) : parseCoach(coach.text, read, !!testCommand);
			Object.assign(run, { candidates: parsed.edits, checks: parsed.checks, rejected: parsed.rejected });
			if (parsed.edits.length) run.samplesPerArm = Math.max(...parsed.edits.map((e) => this.samplesFor(e)));
			this.save(run);
			if (!parsed.edits.length) return this.finish(run, "no_candidates", compactFile ? `the coach proposed no usable shorter ${compactFile}` : "the coach proposed no usable edit");

			const ctx: Ctx = {
				run, job, cfg, plan,
				judgeSkills: await this.env.skillsCopy(piRepo, `${run.id}-judge`),
				mustRead: [...new Set(parsed.edits.filter((e) => editKind(e.file) !== "reviewer").map((e) => e.file))],
				realRepos: new Map(),
			};
			const kinds = new Set(parsed.edits.map((e) => editKind(e.file)));
			const baselines: Partial<Record<EditKind, Arm>> = {};
			for (const kind of ["worker", "planner", "reviewer"] as EditKind[]) {
				if (!kinds.has(kind)) continue;
				// As many runs as the kind's edit that needs the most; each edit is scored on the baseline's first runs.
				const runs = Math.max(...parsed.edits.filter((e) => editKind(e.file) === kind).map((e) => this.samplesFor(e)));
				const arm = await this.armRun(ctx, `baseline (${kind})`, kind, runs);
				if (!arm) return this.finish(run, "over_budget", this.budgetNote(run));
				baselines[kind] = arm;
			}
			for (const [i, edit] of parsed.edits.entries()) {
				const kind = editKind(edit.file);
				const runs = this.samplesFor(edit);
				const arm = await this.armRun(ctx, `edit ${i + 1} (${kind})`, kind, runs, edit, i);
				if (!arm) return this.finish(run, "over_budget", this.budgetNote(run));
				const base = baselines[kind]!;
				const firstRuns = { samples: base.samples.filter((x) => x.n < runs), reviews: base.reviews.filter((x) => x.n < runs) };
				const verdict = kind === "reviewer" ? judgeReviewerArm(arm, firstRuns) : judgeWorkerArm(arm, firstRuns);
				arm.wins = verdict.wins;
				arm.why = verdict.why;
				this.save(run);
			}

			let winners = run.arms.filter((a) => a.wins && a.edit !== undefined).map((a) => a.edit!);
			winners = await this.replay(ctx, winners);
			run.winners = winners;
			if (!winners.length) return this.finish(run, "no_winner", "no edit was clearly better (see each arm's reason)");

			run.branch = `improve/${run.id}`;
			await this.env.commitEdits(piRepo, run.branch, winners.map((i) => parsed.edits[i]), this.commitMessage(run, job));
			return this.finish(run, "proposed");
		} catch (err) {
			if (err instanceof BudgetExceeded) return this.finish(run, "over_budget", err.message);
			return this.finish(run, "failed", err instanceof Error ? err.message : String(err));
		} finally {
			// Normally empty already (removed after each step); the run's result stands either way, the error is noted.
			await this.trials.removeContainers().catch((e) => {
				run.note = `${run.note ? `${run.note}; ` : ""}${e instanceof Error ? e.message : e}`;
				this.save(run);
			});
		}
	}

	/** SMALL_EDIT_SAMPLES runs for an edit whose `find` and `replace` are both at most SMALL_EDIT_CHARS long, else SAMPLES. */
	private samplesFor(edit: Edit): number {
		return this.samples ?? (Math.max(edit.find.length, edit.replace.length) <= SMALL_EDIT_CHARS ? SMALL_EDIT_SAMPLES : SAMPLES);
	}

	/** Runs one arm (`runs` samples). Returns undefined if the cost cap was reached. */
	private async armRun(ctx: Ctx, label: string, kind: EditKind, runs: number, edit?: Edit, editIndex?: number): Promise<Arm | undefined> {
		const arm: Arm = { label, kind, edit: editIndex, samples: [], reviews: [], wins: false, why: edit ? "" : "baseline" };
		ctx.run.arms.push(arm);
		const armNo = ctx.run.arms.length - 1;
		for (let n = 0; n < runs; n++) {
			if (ctx.run.costTotal > ctx.run.costCap) return undefined;
			if (kind === "reviewer") {
				for (const target of ["bad", "good"] as const) arm.reviews.push(await this.reviewSample(ctx, armNo, n, target, edit));
			} else {
				arm.samples.push(await this.workSample(ctx, ctx.job, ctx.run.baseSha, ctx.plan, `${ctx.run.id}-a${armNo}-s${n}`, n, kind, ctx.run.checks, edit));
			}
			ctx.run.costTotal = totalCost(ctx.run);
			this.save(ctx.run);
		}
		return arm;
	}

	/** One worker run (planner first for planner edits), graded by checks and the fixed judge. */
	private async workSample(ctx: Ctx, job: Job, baseSha: string, plan: string, name: string, n: number, kind: EditKind, checks: Check[], edit?: Edit): Promise<Sample> {
		const s: Sample = { n, checksPassed: 0, checksTotal: checks.length, musts: 0, cost: 0 };
		try {
			await this.guard(ctx, job.repo);
			const branch = `improve-trial/${name}`;
			const cwd = await this.env.worktree(job.repo, baseSha, branch, name);
			const skillsDir = await this.env.skillsCopy(ctx.run.piRepo, name, edit);
			const trialJob: Job = { ...job, repo: cwd, branch, round: 1, sandboxCfg: ctx.cfg.sandbox };
			const read = ctx.mustRead.length ? `Before you start, read these skill files and follow them: ${ctx.mustRead.map((f) => join(dirname(skillsDir), f)).join(", ")}\n\n` : "";
			let trialPlan = plan;
			if (kind === "planner") {
				const p = await this.step(ctx, "planner", `${name}-planner`, `${read}${plannerPrompt(trialJob)}`, cwd, skillsDir);
				s.cost += p.cost;
				trialPlan = p.text;
			}
			const before = await this.env.headOf(cwd);
			// As in the job flow (#72): the worker leaves its changes and improve commits them. A sandbox has .git read-only, and the
			// permission gate can block git commit (Jev unavailable, #69), which used to end every trial "not scored".
			const w = await this.step(ctx, "worker", `${name}-worker`, `${read}${workerPrompt(trialJob, trialPlan, undefined, true)}`, cwd, skillsDir);
			s.cost += w.cost;
			if (ctx.cfg.sandbox && nestedGitDirs(cwd).length) throw new Error("worker created a git repository inside the trial (not scored, not committed)");
			// Before the commit: the worktree shares its branches with your repo, so a commit on another branch would land on yours.
			if ((await this.env.branchOf(cwd)) !== branch) throw new Error("worker left its trial branch (not scored, nothing committed)");
			await this.env.commitAll(cwd, "fix: improve trial worker (crew)");
			if ((await this.env.headOf(cwd)) === before) throw new Error("worker made no commits (not scored)");
			for (const c of checks) if (c.command === TEST_CHECK ? await this.testsPass(ctx, trialJob, name) : await this.env.runCheck(cwd, c)) s.checksPassed++;
			const judge = await this.step(ctx, "reviewer", `${name}-judge`, judgePrompt(job.task, baseSha), cwd, ctx.judgeSkills);
			s.cost += judge.cost;
			s.verdict = parseVerdict(judge.text);
			if (!s.verdict) throw new Error("judge gave no verdict (not scored)");
			s.musts = countMusts(judge.text);
		} catch (err) {
			if (err instanceof BudgetExceeded) throw err;
			s.error = err instanceof Error ? err.message : String(err);
		}
		await this.verify(ctx);
		return s;
	}

	/** TEST_CHECK (#187): the repo's test command in a container of its own, removed after; never on the host, so refused without a sandbox. */
	private async testsPass(ctx: Ctx, trial: Job, name: string): Promise<boolean> {
		if (!ctx.cfg.sandbox || !ctx.run.testCommand) return false;
		const box: Job = { ...trial, id: `${name}-tests`, sandboxCfg: ctx.cfg.sandbox };
		const noHost: TestRunner = () => Promise.reject(new Error("crew improve never runs a test command on the host"));
		try {
			// A test run that does not finish, or a container that does not start, throws: the sample is not scored.
			return (await testRunnerFor(box, noHost, this.docker)(trial.repo, ctx.run.testCommand)).exitCode === 0;
		} finally {
			if (box.sandbox) await removeSandbox(box.sandbox, this.docker);
		}
	}

	/** One reviewer run with (edited or baseline) reviewer skills on the job's known-bad or known-good commit. */
	private async reviewSample(ctx: Ctx, armNo: number | string, n: number, target: "bad" | "good", edit?: Edit, job: Job = ctx.job): Promise<ReviewSample> {
		const r: ReviewSample = { target, n, cost: 0 };
		try {
			const sha = target === "bad" ? knownBad(job) : knownGood(job);
			// The job's merged base, if crew merged its base branch in (#131): the three-dot diff then leaves out the base's own code.
			const base = job.syncedSha ?? job.steps.find((s) => s.role === "worker" && s.headBefore)?.headBefore;
			if (!sha || !base) throw new Error("the job has no recorded round commits to review (jobs from crew 0.2+ do)");
			const name = `${ctx.run.id}-a${armNo}-r${n}-${target}`;
			await this.guard(ctx, job.repo);
			const cwd = await this.env.worktree(job.repo, sha, `improve-trial/${name}`, name);
			const skillsDir = edit ? await this.env.skillsCopy(ctx.run.piRepo, name, edit) : ctx.judgeSkills;
			const out = await this.step(ctx, "reviewer", `${name}-reviewer`, judgePrompt(job.task, base), cwd, skillsDir);
			r.cost = out.cost;
			r.verdict = parseVerdict(out.text);
			if (!r.verdict) throw new Error("reviewer gave no verdict (not scored)");
		} catch (err) {
			if (err instanceof BudgetExceeded) throw err;
			r.error = err instanceof Error ? err.message : String(err);
		}
		await this.verify(ctx);
		return r;
	}

	/**
	 * Every winner must not make other finished jobs worse, judged on the same measures that selected it:
	 * worker/planner edits by the fixed judge's verdict and must-fix count; reviewer edits by catching
	 * that job's known-bad commit and approving its known-good one. A winner that cannot be replayed
	 * anywhere is kept only if no other finished job exists.
	 */
	private async replay(ctx: Ctx, winners: number[]): Promise<number[]> {
		if (!winners.length) return winners;
		const others = this.store
			.list()
			.filter((j) => j.id !== ctx.job.id && replayable(j))
			.slice(-REPLAY_JOBS);
		const dropped = new Set<number>();
		for (const other of others) {
			for (const i of winners) {
				if (ctx.run.costTotal > ctx.run.costCap) return [];
				const edit = ctx.run.candidates[i];
				const kind = editKind(edit.file);
				const result: ReplayResult = { jobId: other.id, edit: i, worse: false, inconclusive: false, cost: 0 };
				if (kind === "reviewer") {
					const tag = `replay-${other.id}-e${i}`;
					const rb = [await this.reviewSample(ctx, `${tag}-base`, 0, "bad", undefined, other), await this.reviewSample(ctx, `${tag}-base`, 0, "good", undefined, other)];
					const re = [await this.reviewSample(ctx, `${tag}-edit`, 0, "bad", edit, other), await this.reviewSample(ctx, `${tag}-edit`, 0, "good", edit, other)];
					result.cost = [...rb, ...re].reduce((x, r) => x + r.cost, 0);
					result.error = re.find((r) => r.error)?.error ?? rb.find((r) => r.error)?.error;
					const caught = (r: ReviewSample) => r.verdict === "REQUEST CHANGES" || r.verdict === "NEEDS HUMAN";
					result.baseline = `bad:${rb[0].verdict ?? "-"} good:${rb[1].verdict ?? "-"}`;
					result.withEdit = `bad:${re[0].verdict ?? "-"} good:${re[1].verdict ?? "-"}`;
					result.inconclusive = !!result.error;
					result.worse = !result.inconclusive && ((caught(rb[0]) && !caught(re[0])) || (rb[1].verdict === "APPROVE" && re[1].verdict !== "APPROVE"));
				} else {
					const plan = other.steps.find((s) => s.role === "planner" && s.status === "done")!.output!;
					const base = other.steps.find((s) => s.role === "worker" && s.headBefore)!.headBefore!;
					const name = `${ctx.run.id}-replay-${other.id}-e${i}`;
					const bs: Sample[] = [];
					const es: Sample[] = [];
					for (let n = 0; n < REPLAY_RUNS; n++) {
						bs.push(await this.workSample(ctx, other, base, plan, `${name}-base-${n}`, n, kind, []));
						es.push(await this.workSample(ctx, other, base, plan, `${name}-edit-${n}`, n, kind, [], edit));
					}
					result.cost = [...bs, ...es].reduce((x, r) => x + r.cost, 0);
					result.error = [...es, ...bs].find((r) => r.error)?.error;
					const approvals = (xs: Sample[]) => xs.filter((x) => x.verdict === "APPROVE").length;
					const musts = (xs: Sample[]) => xs.reduce((x, r) => x + r.musts, 0) / xs.length;
					result.baseline = `approvals ${approvals(bs)}/${bs.length}, musts ${musts(bs).toFixed(1)}`;
					result.withEdit = `approvals ${approvals(es)}/${es.length}, musts ${musts(es).toFixed(1)}`;
					// Any failed run makes the comparison inconclusive; otherwise worse = fewer approvals or +1 must-fix on average.
					result.inconclusive = !!result.error;
					result.worse = !result.inconclusive && (approvals(es) < approvals(bs) || musts(es) >= musts(bs) + 1);
				}
				ctx.run.replay.push(result);
				ctx.run.costTotal = totalCost(ctx.run);
				if (result.worse || result.inconclusive) dropped.add(i);
				this.save(ctx.run);
			}
		}
		return winners.filter((i) => !dropped.has(i));
	}

	/**
	 * The settings' Tier 2 globs for `folder`, for the gate (CREW_TIER2_GLOBS, #145), as every job step gets them. No grants: improve never parks.
	 * No `tier2Exclude` (#143): improve is no job with a risk map saved at its start, so its steps keep the whole built-in list (fails safe).
	 */
	private tier2(folder: string): { tier2Globs?: string[] } {
		const globs = settingsTier2Globs(folder, dirname(this.store.dir)); // crew's home holds settings.json; store.dir is its jobs folder
		return globs.length ? { tier2Globs: globs } : {};
	}

	private step(ctx: Ctx, role: "planner" | "worker" | "reviewer", sessionId: string, prompt: string, cwd: string, skillsDir: string) {
		return this.trials.step(ctx.run, () => totalCost(ctx.run), { role, sessionId, model: ctx.cfg.models[role], tools: ctx.cfg.tools[role], prompt, cwd, resume: false, skillsDir, ...this.tier2(ctx.job.baseRepo ?? ctx.job.repo) }, ctx.cfg.sandbox);
	}

	/** Records a real repo's state before the first trial that uses it. */
	private async guard(ctx: Ctx, repo: string): Promise<void> {
		if (!ctx.realRepos.has(repo)) ctx.realRepos.set(repo, await this.env.fingerprint(repo));
	}

	/**
	 * Trials run in worktrees, and the permission gate blocks paths outside the trial. As a second line,
	 * every real repo must be exactly as it was: otherwise the whole run stops.
	 */
	private async verify(ctx: Ctx): Promise<void> {
		await this.trials.removeContainers();
		for (const [repo, before] of ctx.realRepos) {
			if ((await this.env.fingerprint(repo)) !== before) throw new RealRepoTouched(repo);
		}
	}

	private budgetNote(run: ImproveRun): string {
		return `cost $${run.costTotal.toFixed(2)} > cap $${run.costCap}`;
	}

	private save(run: ImproveRun): ImproveRun {
		writeFileSync(join(this.dir, `${run.id}.json`), JSON.stringify(run, null, 2));
		return run;
	}

	private finish(run: ImproveRun, status: ImproveRun["status"], note?: string): ImproveRun {
		run.status = status;
		run.note = note;
		return this.save(run);
	}

	private commitMessage(run: ImproveRun, job: Job): string {
		const lines = run.arms.map((a) => `${a.label}: ${a.why}`);
		return [
			`improve: ${run.winners.length} skill edit(s) learned from crew job ${job.id}`,
			"",
			...run.winners.map((i) => `- ${run.candidates[i].file}: ${run.candidates[i].reason}`),
			"",
			`Objective checks: ${run.checks.map((c) => c.name).join("; ") || "none"}`,
			`Each arm: ${[...new Set(run.arms.map((a) => a.samples.length || a.reviews.length / 2))].join(" or ")} runs on the same task, graded by checks and one fixed judge.`,
			...lines,
			...(run.replay.length ? ["", "Replay on other jobs:", ...run.replay.map((r) => `${r.jobId} edit ${r.edit + 1}: baseline ${r.baseline ?? "-"}, with edit ${r.withEdit ?? "-"}${r.worse ? " (worse)" : ""}`)] : []),
			"",
			`crew improve run ${run.id}, total $${run.costTotal.toFixed(2)}`,
		].join("\n");
	}
}

export class RealRepoTouched extends Error {
	constructor(repo: string) {
		super(`a trial changed the real repo ${repo}; run stopped`);
	}
}
