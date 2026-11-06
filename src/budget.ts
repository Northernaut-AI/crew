import { dirname } from "node:path";
import { readSettings, type CrewSettings, type SpendWindow } from "./settings.ts";
import type { Store } from "./store.ts";
import type { Job } from "./types.ts";

/**
 * Money rules across jobs: crew's spending cap for all jobs (#112, settings.json `spendCapUsd` and `spendWindow`). Read from the
 * settings each time it is checked, so a new cap reaches running jobs at their next check.
 */

/** The first moment of the window that holds `now`: midnight UTC today, or the 1st of this month UTC. Undefined for `total`. */
export function windowStart(window: SpendWindow, now = new Date()): Date | undefined {
	if (window === "total") return undefined;
	return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), window === "day" ? now.getUTCDate() : 1));
}

/**
 * What the steps of these jobs spent since `since` (all of it without). A step counts at its end (`endedAt`), and a step with no
 * end (failed, cut off, still running) at its start: a step's cost is never lost. A date that does not parse counts too.
 */
export function spentSince(jobs: Pick<Job, "steps">[], since?: Date): number {
	let sum = 0;
	for (const job of jobs) {
		for (const s of job.steps ?? []) if (!since || !(Date.parse(s.endedAt ?? s.startedAt) < since.getTime())) sum += s.cost ?? 0;
	}
	return sum;
}

export interface SpendReport {
	/** settings.json `spendCapUsd`; absent: no cap. */
	capUsd?: number;
	window: SpendWindow;
	/** The window's start (ISO), absent for `total`. */
	since?: string;
	spentUsd: number;
}

/** The cap, its window and the spend in it, for `crew stats` and the panel's Settings. */
export function spendReport(settings: CrewSettings, jobs: Pick<Job, "steps">[], now = new Date()): SpendReport {
	const window = settings.spendWindow ?? "month";
	const since = windowStart(window, now);
	return { ...(settings.spendCapUsd !== undefined ? { capUsd: settings.spendCapUsd } : {}), window, ...(since ? { since: since.toISOString() } : {}), spentUsd: spentSince(jobs, since) };
}

/** "$12.40 spent this month (UTC, since 2026-11-01)". */
const spendText = (r: SpendReport): string => `$${r.spentUsd.toFixed(2)} spent ${r.window === "total" ? "in total" : `${r.window === "day" ? "today" : "this month"} (UTC, since ${r.since?.slice(0, 10)})`}`;

/** The `crew stats` line. */
export const spendLine = (r: SpendReport): string => (r.capUsd === undefined ? "spending cap for all jobs: none (spendCapUsd in settings.json)" : `spending cap for all jobs: $${r.capUsd}, ${spendText(r)}`);

/** Why crew's spending cap stops new jobs and steps now, or undefined: no cap, or the spend is under it. At the cap is reached. */
export function capReached(settings: CrewSettings, jobs: Pick<Job, "steps">[], now = new Date()): string | undefined {
	if (settings.spendCapUsd === undefined) return undefined;
	const r = spendReport(settings, jobs, now);
	return r.spentUsd >= settings.spendCapUsd ? `crew's spending cap for all jobs is reached: ${spendText(r)}, cap $${settings.spendCapUsd} (spendCapUsd in settings.json)` : undefined;
}

/** The note of the spending cap for this store's home, or undefined. The jobs are read only when a cap is set. `job`: its unsaved state counts. */
function storeCapReached(store: Store, job?: Job, now = new Date()): string | undefined {
	const settings = readSettings(dirname(store.dir));
	if (settings.spendCapUsd === undefined) return undefined;
	return capReached(settings, store.list().map((j) => (j.id === job?.id ? job : j)), now);
}

/** A new job (run, board, Auto-pick, list run, fix, CI) is refused while the spending cap is reached, before anything is created or assigned. */
export function refuseNewJob(store: Store): void {
	const note = storeCapReached(store);
	if (note) throw new Error(`no new job: ${note}`);
}

/**
 * Why a job must stop before its next step, or undefined: its own cap (`costTotal > costCap`), then crew's spending cap. Only a
 * status that would start a model step is checked: a push spends no model money, and a waiting job starts nothing.
 */
export function budgetStop(job: Job, store: Store): string | undefined {
	if (!["planning", "reproducing", "working", "reviewing"].includes(job.status)) return undefined;
	if (job.costTotal > job.costCap) return `cost $${job.costTotal.toFixed(2)} > cap $${job.costCap}`;
	return storeCapReached(store, job);
}
