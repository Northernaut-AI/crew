import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spendingLeftUsd } from "../budget.ts";
import { settingsTier2Globs } from "../ci-checks.ts";
import { DEFAULTS, loadConfig, type CrewConfig, type SandboxConfig } from "../config.ts";
import { parseVerdict, plannerPrompt, workerPrompt } from "../prompts.ts";
import { testsLocally } from "../flow-steps.ts";
import { dockerCli, nestedGitDirs, sandboxCfgOf, whyNoSandbox, type DockerCli } from "../sandbox.ts";
import { newJobId, type Store } from "../store.ts";
import type { Engine, Job } from "../types.ts";
import { TEST_CHECK } from "./checks.ts";
import { coachPrompt, combineEdits, compactPrompt, editKind, parseCoach, parseCompact } from "./coach.ts";
import { commitMessage, isFinished, judgePrompt, knownBad, knownGood, listSkillFiles, pickLessons, replayable, totalCost } from "./jobs.ts";
import { countMusts, judgeReviewerArm, judgeWorkerArm, SAMPLES, samplesFor } from "./score.ts";
import { sweepDeadRuns, testSetupChanged, testsPass } from "./test-check.ts";
import { BudgetExceeded, IMPROVE_CAP_USD, TrialRunner, trialRules } from "./trial.ts";
import type { Arm, Check, Edit, EditKind, ImproveRun, ReplayResult, ReviewSample, Sample, TrialEnv } from "./types.ts";

// Moved out to keep this file short; re-exported so imports from "./index.ts" keep working.
export { isFinished, knownBad, knownGood, replayable, totalCost } from "./jobs.ts";
export { BudgetExceeded, FAILED_STEP_ESTIMATE_USD, IMPROVE_CAP_USD, STEP_RESERVE_USD, TRIAL_STEP_TIMEOUT_MS } from "./trial.ts";
export { SAMPLES, SMALL_EDIT_CHARS, SMALL_EDIT_SAMPLES } from "./score.ts";

/**
 * crew improve: learn from a finished job, with the noise designed out.
 *
 *  1. Coach (read-only) proposes up to 3 skill edits AND up to 5 objective checks from the job's must-fix items; it also reads
 *     recent failed and many-round jobs (#187). With --compact, it proposes one shorter version of one skill instead (#187).
 *  2. Each edit is tested where it acts, against its own baseline, N times (5 for a small edit or a merge and cut, else 3; #187):
 *     - worker-skill edit: rerun the worker; planner-skill edit: rerun the planner, then the worker;
 *       every run reads the same skill files, so the edit is the only difference;
 *     - every run is graded by objective checks, then by ONE fixed judge (unchanged skills, fixed model);
 *     - reviewer-skill edit: scored on catching problems in the job's known-bad commit without
 *       flagging its known-good commit.
 *  3. Winners must be clearly better and never clearly worse (score.ts; a merge and cut: shorter and not worse), then must not
 *     make up to 2 other past jobs worse (replay; a merge and cut needs at least one).
 *  4. Winners are committed to a LOCAL branch in northernaut-pi. Nothing is pushed or merged.
 */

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
		const fromConfig = this.configFor(job.repo, job.baseRepo ?? job.repo);
		const cfg = job.pushTo ? { ...fromConfig, tools: DEFAULTS.tools } : fromConfig; // a fix job's PR worktree .crew.json (the PR author's) never grants tools (#260)
		const plan = job.steps.find((s) => s.role === "planner" && s.status === "done")?.output;
		if (baseOverride !== undefined && !/^[0-9a-f]{7,40}$/.test(baseOverride)) throw new Error(`invalid --base commit: ${baseOverride}`);
		const baseSha = baseOverride ?? job.steps.find((s) => s.role === "worker" && s.headBefore)?.headBefore;
		if (!plan || !baseSha) throw new Error(`job ${jobId} has no completed plan or worker step to learn from (older job? pass --base <commit>)`);
		const run: ImproveRun = {
			id: `i${newJobId().slice(1)}`, jobId, repo: job.repo, piRepo, baseSha, status: "running",
			candidates: [], checks: [], rejected: [], arms: [], replay: [], winners: [],
			samplesPerArm: this.samples ?? SAMPLES, pid: process.pid, coachCost: 0, failedStepCost: 0, costTotal: 0, costCap: IMPROVE_CAP_USD, createdAt: new Date().toISOString(),
		};
		this.save(run);
		try {
			// The job's own sandbox decision (#251, as crew bench): its container when it ran in one, the host when it did not, never today's config
			// and never the PR head's .crew.json (a fix job gets `sandboxCfgOf`'s settings or default sandbox).
			const sandbox = sandboxCfgOf(job);
			if (sandbox) {
				const noBox = await whyNoSandbox(this.engine, job.baseRepo ?? job.repo, this.docker);
				if (noBox) return this.finish(run, "failed", `not comparable: no sandbox (${noBox})`);
			}
			// Also when only a replay on another job may start a container (#260): a killed run's containers are found by the next run.
			if (sandbox || this.store.list().some((j) => j.id !== job.id && replayable(j) && sandboxCfgOf(j))) {
				const swept = await sweepDeadRuns(this.dir, run.id, this.docker);
				if (swept) run.note = swept;
			}
			// The test check (#187): only in a sandbox, and only where the job flow runs the job's tests (the person's opt-in, #76).
			const testCommand = sandbox && testsLocally(job) ? job.testCommand : undefined;
			if (testCommand) run.testCommand = testCommand;
			const read = (f: string) => (existsSync(join(piRepo, f)) ? readFileSync(join(piRepo, f), "utf8") : undefined);
			const lessons = compactFile ? [] : pickLessons(this.store.list(), job.id);
			if (compactFile) run.compact = compactFile;
			if (lessons.length) run.lessons = lessons.map((j) => j.id);
			const coach = await this.engine.runStep({
				role: "coach", sessionId: `${run.id}-coach`, model: cfg.models.coach, tools: cfg.tools.coach,
				prompt: compactFile ? compactPrompt(job, compactFile, read(compactFile) ?? "", !!testCommand) : coachPrompt(job, listSkillFiles(piRepo), lessons, !!testCommand),
				cwd: piRepo, resume: false, ...this.tier2(piRepo), ...(await trialRules(job, dirname(this.store.dir), piRepo)),
			});
			run.coachCost = coach.cost;
			run.costTotal = totalCost(run);
			const parsed = compactFile ? parseCompact(coach.text, compactFile, read, !!testCommand) : parseCoach(coach.text, read, !!testCommand);
			Object.assign(run, { candidates: parsed.edits, checks: parsed.checks, rejected: parsed.rejected });
			const runsFor = (e: Edit) => this.samples ?? samplesFor(e, !!compactFile);
			if (parsed.edits.length) run.samplesPerArm = Math.max(...parsed.edits.map(runsFor));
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
				const runs = Math.max(...parsed.edits.filter((e) => editKind(e.file) === kind).map(runsFor));
				const arm = await this.armRun(ctx, `baseline (${kind})`, kind, runs);
				if (!arm) return this.finish(run, "over_budget", this.budgetNote(run));
				baselines[kind] = arm;
			}
			for (const [i, edit] of parsed.edits.entries()) {
				const kind = editKind(edit.file);
				const runs = runsFor(edit);
				const arm = await this.armRun(ctx, `edit ${i + 1} (${kind})`, kind, runs, edit, i);
				if (!arm) return this.finish(run, "over_budget", this.budgetNote(run));
				const base = baselines[kind]!;
				const firstRuns = { samples: base.samples.filter((x) => x.n < runs), reviews: base.reviews.filter((x) => x.n < runs) };
				const verdict = kind === "reviewer" ? judgeReviewerArm(arm, firstRuns, !!compactFile) : judgeWorkerArm(arm, firstRuns, !!compactFile);
				arm.wins = verdict.wins;
				arm.why = verdict.why;
				this.save(run);
			}

			let winners = run.arms.filter((a) => a.wins && a.edit !== undefined).map((a) => a.edit!);
			winners = await this.replay(ctx, winners);
			// A merge and cut passes on "not worse": it must also hold on at least one other finished job (ADR 0026).
			if (compactFile && winners.length && !run.replay.some((r) => winners.includes(r.edit))) {
				run.rejected.push({ item: { edit: 1, file: compactFile }, why: "dropped: a merge and cut needs a replay on another finished job, and there is none" });
				winners = [];
			}
			const combined = combineEdits(parsed.edits, winners, read);
			run.rejected.push(...combined.dropped.map((d) => ({ item: { edit: d.edit + 1, file: parsed.edits[d.edit].file }, why: d.why })));
			run.winners = winners = combined.kept;
			if (!winners.length) return this.finish(run, "no_winner", compactFile ? "the shorter version was worse on a measure, or could not be replayed (see each arm's reason)" : "no edit was clearly better (see each arm's reason)");

			run.branch = `improve/${run.id}`;
			await this.env.commitEdits(piRepo, run.branch, winners.map((i) => parsed.edits[i]), commitMessage(run, job));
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
			const sandbox = sandboxCfgOf(job); // this job's own decision, not today's config
			const trialJob: Job = { ...job, repo: cwd, branch, round: 1, sandboxCfg: sandbox };
			const read = ctx.mustRead.length ? `Before you start, read these skill files and follow them: ${ctx.mustRead.map((f) => join(dirname(skillsDir), f)).join(", ")}\n\n` : "";
			let trialPlan = plan;
			if (kind === "planner") {
				const p = await this.step(ctx, "planner", `${name}-planner`, `${read}${plannerPrompt(trialJob)}`, cwd, skillsDir, sandbox);
				s.cost += p.cost;
				trialPlan = p.text;
			}
			const before = await this.env.headOf(cwd);
			// As in the job flow (#72): the worker leaves its changes and improve commits them. A sandbox has .git read-only, and the
			// permission gate can block git commit (Jev unavailable, #69), which used to end every trial "not scored".
			const w = await this.step(ctx, "worker", `${name}-worker`, `${read}${workerPrompt(trialJob, trialPlan, undefined, true)}`, cwd, skillsDir, sandbox);
			s.cost += w.cost;
			if (sandbox && nestedGitDirs(cwd).length) throw new Error("worker created a git repository inside the trial (not scored, not committed)");
			// Before the commit: the worktree shares its branches with your repo, so a commit on another branch would land on yours.
			if ((await this.env.branchOf(cwd)) !== branch) throw new Error("worker left its trial branch (not scored, nothing committed)");
			await this.env.commitAll(cwd, "fix: improve trial worker (crew)");
			if ((await this.env.headOf(cwd)) === before) throw new Error("worker made no commits (not scored)");
			for (const c of checks) if (c.command !== TEST_CHECK && (await this.env.runCheck(cwd, c))) s.checksPassed++;
			// The test check last: what a test run writes must not reach the other checks (M1).
			if (checks.some((c) => c.command === TEST_CHECK)) {
				const setup = testSetupChanged(await this.env.changedFiles(cwd, baseSha, await this.env.headOf(cwd)), cwd);
				if (setup.length) s.setupChanged = setup.slice(0, 10); // a pass would prove nothing (#81): the check fails
				else if (sandbox && ctx.run.testCommand && (await testsPass(trialJob, name, sandbox, ctx.run.testCommand, this.docker))) s.checksPassed++;
				if (sandbox && nestedGitDirs(cwd).length) throw new Error("the test run created a git repository inside the trial (not scored)");
			}
			const judge = await this.step(ctx, "reviewer", `${name}-judge`, judgePrompt(job.task, baseSha), cwd, ctx.judgeSkills, sandbox);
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
			const out = await this.step(ctx, "reviewer", `${name}-reviewer`, judgePrompt(job.task, base), cwd, skillsDir, sandboxCfgOf(job));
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
			// Each job in its own sandbox decision; one that needs a sandbox this machine cannot give is not comparable, and left out (#251).
			const noBox = sandboxCfgOf(other) ? await whyNoSandbox(this.engine, other.baseRepo ?? other.repo, this.docker) : undefined;
			if (noBox) {
				ctx.run.note = `${ctx.run.note ? `${ctx.run.note}; ` : ""}replay on ${other.id}: not comparable: no sandbox (${noBox})`;
				continue;
			}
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

	private async step(ctx: Ctx, role: "planner" | "worker" | "reviewer", sessionId: string, prompt: string, cwd: string, skillsDir: string, sandbox: SandboxConfig | undefined) {
		const folder = ctx.job.baseRepo ?? ctx.job.repo;
		return this.trials.step(ctx.run, () => totalCost(ctx.run), { role, sessionId, model: ctx.cfg.models[role], tools: ctx.cfg.tools[role], prompt, cwd, resume: false, skillsDir, ...this.tier2(folder), ...(await trialRules(ctx.job, dirname(this.store.dir), folder)) }, sandbox);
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
		run.note = [run.note, note].filter(Boolean).join("; ") || undefined; // keeps a note from before the end (the sweep's)
		return this.save(run);
	}
}

export class RealRepoTouched extends Error {
	constructor(repo: string) {
		super(`a trial changed the real repo ${repo}; run stopped`);
	}
}
