import { dirname, resolve } from "node:path";
import { Bench, BENCH_LAST, formatBench, pickBenchJobs, testsWhere } from "./bench.ts";
import { MAX_COST_CAP_USD, UNLIMITED } from "./config.ts";
import { refuseNewJob, reservedUsd, spendLine, spendReport, withChatSpend } from "./budget.ts";
import { optionValue, parseCostCap, shellTestRunner } from "./ci.ts";
import { engineKind, jobEngine } from "./engines/select.ts";
import { GitTrialEnv } from "./improve/env.ts";
import { IMPROVE_CAP_USD } from "./improve/trial.ts";
import { formatMetrics, outcomeMetrics } from "./metrics.ts";
import { dockerCli } from "./sandbox.ts";
import { readSettings, settingsConfigFor } from "./settings.ts";
import { formatStats, jobStats } from "./stats.ts";
import type { Store } from "./store.ts";
import type { Job } from "./types.ts";

/** `crew stats [--days N] [--folder X] [--json]` (#177): step time and cost per role, crew's spending cap, and the outcome metrics. */
export function statsMain(args: string[], store: Store, home: string, now = new Date()): string {
	for (let i = 0; i < args.length; i++) {
		if (args[i] === "--days" || args[i] === "--folder") i++;
		else if (args[i] !== "--json") throw new Error(`unknown argument ${args[i]}: crew stats takes --days <n>, --folder <path> and --json`);
	}
	const days = optionValue(args, "--days");
	const folder = optionValue(args, "--folder");
	const jobs = store.list();
	const outcomes = outcomeMetrics(jobs, home, { ...(days !== undefined ? { days: Number(days) } : {}), ...(folder !== undefined ? { folder: resolve(folder) } : {}), now });
	const stats = { ...jobStats(jobs), spend: spendReport(readSettings(home), withChatSpend(home, jobs), now, reservedUsd(home)), outcomes }; // crew's spending cap and its window (#112), and running steps' reservations (#200)
	return args.includes("--json") ? JSON.stringify(stats, null, 2) : `${formatStats(stats)}\n${spendLine(stats.spend)}\n\n${formatMetrics(outcomes)}`;
}

const BENCH_VALUES = ["--jobs", "--last", "--cost-cap"];

/** What `crew bench` would replay and what it may cost: the jobs' own cost, the cap, and the jobs whose tests run on this machine. The panel shows it before its Run benchmark (#228). */
export function benchPlan(jobs: Job[], cap: number): { jobs: string[]; estimateUsd: number; capUsd: number; testsOnHost: string[] } {
	const estimateUsd = Math.round(jobs.reduce((a, j) => a + j.costTotal, 0) * 10_000) / 10_000;
	return { jobs: jobs.map((j) => j.id), estimateUsd, capUsd: cap, testsOnHost: jobs.filter((j) => testsWhere(j) === "host").map((j) => j.id) };
}

/**
 * `crew bench [--jobs <id,...> | --last <n>] [--cost-cap <usd>] [--yes] [--json]` (#178): prints what it would replay, the estimate (the
 * jobs' own cost), the cap and where tests run; spends only with `--yes`, and not while crew's spending cap is reached. With `--json`,
 * stdout has only JSON (the plan, or the run) and the lines for a person go to stderr. The exit code: 1 when the run did not finish.
 */
export async function benchMain(args: string[], store: Store, io: { out: (line: string) => void; err: (line: string) => void }, deps: { bench: () => Promise<Bench> }): Promise<number> {
	for (let i = 0; i < args.length; i++) {
		if (BENCH_VALUES.includes(args[i])) i++;
		else if (!["--yes", "--json", "--picker"].includes(args[i])) throw new Error(`unknown argument ${args[i]}: crew bench takes --jobs <id,...>, --last <n>, --cost-cap <usd>, --picker, --yes and --json`);
	}
	const json = args.includes("--json");
	const say = json ? io.err : io.out;
	const picker = args.includes("--picker"); // the model picker first (#354): only with its lists, global or a folder's
	const settings = readSettings(dirname(store.dir));
	if (picker && !settings.modelChoices && !Object.values(settings.repos ?? {}).some((r) => r.modelChoices)) throw new Error("--picker needs modelChoices in settings.json (ADR 0037): set the lists first");
	const ids = optionValue(args, "--jobs")?.split(",").map((s) => s.trim()).filter(Boolean);
	const lastText = optionValue(args, "--last");
	if (ids && lastText !== undefined) throw new Error("choose one of --jobs and --last");
	const last = lastText === undefined ? BENCH_LAST : Number(lastText);
	if (!(Number.isInteger(last) && last >= 1 && last <= 50)) throw new Error("--last must be a whole number from 1 to 50");
	const given = parseCostCap(optionValue(args, "--cost-cap"));
	if (given === UNLIMITED) throw new Error("crew bench needs a number cap: --cost-cap <usd> (unlimited is for a job, ADR 0041)");
	const cap = given ?? IMPROVE_CAP_USD;
	const jobs = pickBenchJobs(store, ids, last);
	const plan = benchPlan(jobs, cap);
	const [estimate, onHost] = [plan.estimateUsd, plan.testsOnHost];
	if (!jobs.length) say("no finished local job to replay (crew bench needs done jobs with a plan and a start commit)");
	else {
		say(`crew bench${picker ? " with the model picker" : ""}: ${jobs.length} job${jobs.length === 1 ? "" : "s"} (${plan.jobs.join(", ")}), estimate $${estimate.toFixed(2)} (what they cost), cap $${cap}. crew bench itself never pushes or opens a PR.`);
		if (estimate > cap) say(`WARNING: the estimate is above the cap: the run may stop over budget before its last job (--cost-cap up to $${MAX_COST_CAP_USD}).`);
		if (onHost.length) say(`WARNING: crew runs the test command of ${onHost.join(", ")} on this machine, outside the permission gate, as those jobs did (runTests). Today's worker can change what it runs (package.json scripts, test files), and it runs with your login and network.`);
	}
	if (!jobs.length || !args.includes("--yes")) {
		if (jobs.length) say("nothing spent: run again with --yes to start");
		if (json) io.out(JSON.stringify({ ...plan, spent: false }, null, 2));
		return 0;
	}
	refuseNewJob(store); // crew's spending cap (#112), as crew improve
	const run = await (await deps.bench()).run(jobs, cap, { picker });
	io.out(json ? JSON.stringify(run, null, 2) : formatBench(run));
	return run.status === "done" ? 0 : 1;
}

/** The bench `crew bench --yes` runs: CREW_ENGINE's engine, improve's trial worktrees, the settings' config, the host test runner, Docker. */
// Bench never replays a CI job (`benchable`), so no job of it drops CI's variables.
export const realBench = async (store: Store, home: string): Promise<Bench> => new Bench(store, jobEngine(home, () => []), new GitTrialEnv(), settingsConfigFor(home), shellTestRunner, dockerCli, engineKind());
