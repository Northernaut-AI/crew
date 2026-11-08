import { resolve } from "node:path";
import { Bench, BENCH_LAST, formatBench, pickBenchJobs, testsWhere } from "./bench.ts";
import type { CrewConfig } from "./config.ts";
import { jobRepo } from "./decisions.ts";
import { refuseNewJob, reservedUsd, spendLine, spendReport } from "./budget.ts";
import { optionValue, parseCostCap, shellTestRunner } from "./ci.ts";
import { createEngine, engineKind } from "./engines/select.ts";
import { GitTrialEnv } from "./improve/env.ts";
import { IMPROVE_CAP_USD } from "./improve/trial.ts";
import { formatMetrics, outcomeMetrics } from "./metrics.ts";
import { dockerCli } from "./sandbox.ts";
import { readSettings, settingsConfigFor } from "./settings.ts";
import { formatStats, jobStats } from "./stats.ts";
import type { Store } from "./store.ts";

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
	const stats = { ...jobStats(jobs), spend: spendReport(readSettings(home), jobs, now, reservedUsd(home)), outcomes }; // crew's spending cap and its window (#112), and running steps' reservations (#200)
	return args.includes("--json") ? JSON.stringify(stats, null, 2) : `${formatStats(stats)}\n${spendLine(stats.spend)}\n\n${formatMetrics(outcomes)}`;
}

const BENCH_VALUES = ["--jobs", "--last", "--cost-cap"];

/**
 * `crew bench [--jobs <id,...> | --last <n>] [--cost-cap <usd>] [--yes] [--json]` (#178): prints what it would replay, the estimate (the
 * jobs' own cost) and the cap; spends only with `--yes`, and not while crew's spending cap is reached. The exit code: 1 when the run did not finish.
 */
export async function benchMain(args: string[], store: Store, log: (line: string) => void, deps: { configFor: (repo: string, base?: string) => CrewConfig; bench: () => Promise<Bench> }): Promise<number> {
	for (let i = 0; i < args.length; i++) {
		if (BENCH_VALUES.includes(args[i])) i++;
		else if (args[i] !== "--yes" && args[i] !== "--json") throw new Error(`unknown argument ${args[i]}: crew bench takes --jobs <id,...>, --last <n>, --cost-cap <usd>, --yes and --json`);
	}
	const ids = optionValue(args, "--jobs")?.split(",").map((s) => s.trim()).filter(Boolean);
	const lastText = optionValue(args, "--last");
	if (ids && lastText !== undefined) throw new Error("choose one of --jobs and --last");
	const last = lastText === undefined ? BENCH_LAST : Number(lastText);
	if (!(Number.isInteger(last) && last >= 1 && last <= 50)) throw new Error("--last must be a whole number from 1 to 50");
	const cap = parseCostCap(optionValue(args, "--cost-cap")) ?? IMPROVE_CAP_USD;
	const jobs = pickBenchJobs(store, ids, last);
	if (!jobs.length) return (log("no finished local job to replay (crew bench needs done jobs with a plan and a start commit)"), 0);
	const estimate = jobs.reduce((a, j) => a + j.costTotal, 0);
	log(`crew bench: ${jobs.length} job${jobs.length === 1 ? "" : "s"} (${jobs.map((j) => j.id).join(", ")}), estimate $${estimate.toFixed(2)} (what they cost), cap $${cap}. crew bench itself never pushes or opens a PR.`);
	const onHost = jobs.filter((j) => testsWhere(j, deps.configFor(jobRepo(j), jobRepo(j))) === "host").map((j) => j.id);
	if (onHost.length) log(`WARNING: crew runs the test command of ${onHost.join(", ")} on this machine, outside the permission gate, as those jobs did (runTests). Today's worker can change what it runs (package.json scripts, test files), and it runs with your login and network.`);
	if (!args.includes("--yes")) return (log("nothing spent: run again with --yes to start"), 0);
	refuseNewJob(store); // crew's spending cap (#112), as crew improve
	const run = await (await deps.bench()).run(jobs, cap);
	log(args.includes("--json") ? JSON.stringify(run, null, 2) : formatBench(run));
	return run.status === "done" ? 0 : 1;
}

/** The bench `crew bench --yes` runs: CREW_ENGINE's engine, improve's trial worktrees, the settings' config, the host test runner, Docker. */
export const realBench = async (store: Store, home: string): Promise<Bench> => new Bench(store, await createEngine({ ci: false }), new GitTrialEnv(), settingsConfigFor(home), shellTestRunner, dockerCli, engineKind());
