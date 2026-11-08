import { resolve } from "node:path";
import { reservedUsd, spendLine, spendReport } from "./budget.ts";
import { optionValue } from "./ci.ts";
import { formatMetrics, outcomeMetrics } from "./metrics.ts";
import { readSettings } from "./settings.ts";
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
