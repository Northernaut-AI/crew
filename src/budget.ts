import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MAX_COST_CAP_USD } from "./config.ts";
import { lockHolder, sendCostCap, takeSentCap, withJobLock } from "./job-lock.ts";
import { readSettings, type CrewSettings, type SpendWindow } from "./settings.ts";
import type { Store } from "./store.ts";
import type { Job } from "./types.ts";

/**
 * Money rules: crew's spending cap for all jobs (#112, settings.json `spendCapUsd` and `spendWindow`), read from the settings each
 * time it is checked, so a new cap reaches running jobs at their next check; and a person's new cap for one job (#113).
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

/**
 * Every job file that can be read, for the spend. A file that vanished or does not parse (another process writes it, or it broke) is
 * skipped and counted: one bad file must not stop every job. The count goes to a warning on stderr, as the panel skips them too.
 */
function readableJobs(dir: string): Job[] {
	const jobs: Job[] = [];
	let skipped = 0;
	for (const f of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
		try {
			jobs.push(JSON.parse(readFileSync(join(dir, f), "utf8")) as Job);
		} catch {
			skipped++;
		}
	}
	if (skipped) console.error(`crew: the spending cap skipped ${skipped} job file${skipped === 1 ? "" : "s"} in ${dir} that could not be read; their cost is not counted`);
	return jobs;
}

/** The note of the spending cap for this store's home, or undefined. The jobs are read only when a cap is set. `job`: its unsaved state counts. */
export function storeCapReached(store: Store, job?: Job, now = new Date()): string | undefined {
	const settings = readSettings(dirname(store.dir));
	if (settings.spendCapUsd === undefined) return undefined;
	return capReached(settings, readableJobs(store.dir).map((j) => (j.id === job?.id ? job : j)), now);
}

/**
 * What a job's next step may still spend (#172, Claude Code's --max-budget-usd): its own cap less its spend, or crew's spending cap less
 * the spend in the cap's window, whichever is less. The jobs are read only when a cap is set. Below 0 when one is passed.
 */
export function remainingUsd(job: Job, store: Store, now = new Date()): number {
	const own = job.costCap - job.costTotal;
	const settings = readSettings(dirname(store.dir));
	if (settings.spendCapUsd === undefined) return own;
	const { spentUsd } = spendReport(settings, readableJobs(store.dir).map((j) => (j.id === job.id ? job : j)), now);
	return Math.min(own, settings.spendCapUsd - spentUsd);
}

/** A new job (run, board, Auto-pick, list run, fix, CI, crew improve) is refused while the spending cap is reached, before anything is created or assigned. */
export function refuseNewJob(store: Store): void {
	const note = storeCapReached(store);
	if (note) throw new Error(`no new job: ${note}`);
}

/**
 * Why a job must stop before its next step, or undefined: its own cap (`costTotal > costCap`), then crew's spending cap. A cap a
 * person sent while the job ran is taken first (#113). Only a status that would start a model step is checked: a push spends no
 * model money, and a waiting job starts nothing.
 */
export function budgetStop(job: Job, store: Store): string | undefined {
	if (takeCostCap(job, store.dir)) store.save(job);
	if (!["planning", "reproducing", "working", "reviewing"].includes(job.status)) return undefined;
	if (job.costTotal > job.costCap) return `cost $${job.costTotal.toFixed(2)} > cap $${job.costCap}`;
	return storeCapReached(store, job);
}

/**
 * Checks a person's new cost cap for a job (#113) before anything changes; a refused cap leaves the job as it was. Any status but
 * done, cancelled and failed for good (no `resumeFrom`), never a CI job: whoever runs it sets its budget. Lower is allowed: below
 * what the job spent, it stops as over budget at its next check. An over-budget job needs a cap above what it spent, or it cannot go on.
 */
export function checkCostCap(job: Job, costCap: number): void {
	if (job.ci) throw new Error(`Job ${job.id} is a CI job: whoever runs it sets its budget when it starts`);
	if (job.status === "done" || job.status === "cancelled" || (job.status === "failed" && !job.resumeFrom)) throw new Error(`Job ${job.id} is ${job.status}; its cost cap can no longer change`);
	if (job.status === "over_budget" && !job.resumeFrom) throw new Error(`Job ${job.id} went over budget before crew saved where to continue; reject it and start a new job`);
	if (job.status === "over_budget" ? !(costCap > job.costTotal && costCap <= MAX_COST_CAP_USD) : !(costCap > 0 && costCap <= MAX_COST_CAP_USD)) {
		throw new Error(`--cost-cap must be above ${job.status === "over_budget" ? `the $${job.costTotal.toFixed(2)} already spent` : "0"} and at most $${MAX_COST_CAP_USD}`);
	}
}

/** What a person reads after a new cap: where it applies, and that a cap below the spend stops the job. */
const capNote = (job: Job, costCap: number, live: boolean): string =>
	`cost cap set to $${costCap}${live ? ": the process that runs this job takes it at its next check, with no restart" : ""}${costCap < job.costTotal ? `; it is below the $${job.costTotal.toFixed(2)} already spent, so the job stops as over_budget at that check` : ""}. Crew's spending cap for all jobs still applies.`;

/** Statuses where a job waits for a person: `crew resume --cost-cap` saves the cap and runs nothing. */
const WAITING = ["awaiting_plan_approval", "awaiting_push_approval", "needs_human"];

/**
 * `crew resume --cost-cap` only hands the cap over, and runs no step (#113): another crew process holds the job's lock (`runner`, as the
 * panel's job view has it; not during a push, which spends nothing), or the job waits for a person. Otherwise the resume would run the job. Same rule as canChangeCap in
 * src/panel/ui/budget.js; a test keeps them equal.
 */
export const capHandedOver = (job: (Pick<Job, "status" | "ci"> & { runner?: number }) | undefined): boolean => !!job && !job.ci && job.status !== "pushing" && (job.runner !== undefined || WAITING.includes(job.status));

/**
 * Sends a new cap to the process that runs the job (#113), checked first; starts no second runner. The job as it will be, with a note.
 * That process may have let go meanwhile: then this one takes the cap under the job's lock, so it is never left behind.
 */
export async function askCostCap(store: Store, id: string, costCap: number): Promise<Job> {
	const job = store.load(id);
	checkCostCap(job, costCap);
	sendCostCap(store.dir, id, costCap);
	const live = { ...job, costCap, note: capNote(job, costCap, true) };
	if (lockHolder(store.dir, id)) return live;
	try {
		return await withJobLock(store.dir, id, async () => {
			const now = store.load(id);
			if (takeCostCap(now, store.dir)) store.save(now);
			return { ...now, note: capNote(now, now.costCap, false) };
		});
	} catch (e) {
		if (lockHolder(store.dir, id)) return live; // a new run took the job first: it takes the cap
		throw e;
	}
}

/** A person's new cap for a job this process holds (#113), saved. A cap sent earlier for it is dropped, so it cannot undo this one. */
export function setCostCap(job: Job, costCap: number, store: Store): void {
	checkCostCap(job, costCap);
	takeSentCap(store.dir, job.id);
	job.costCap = costCap;
	store.save(job);
}

/**
 * Takes the cap a person sent while this process ran the job, checked again (the file is crew's state, not a person's word). True when
 * it changed. `drop`: a cap that is refused now (the job moved on, or the file is broken) is dropped with a warning, never thrown, so a
 * stop or a reject cannot fail because of it. Without `drop` a refused cap fails the job that takes it.
 */
export function takeCostCap(job: Job, dir: string, drop = false): boolean {
	try {
		const sent = takeSentCap(dir, job.id);
		if (sent === undefined) return false;
		if (typeof sent !== "number") throw new Error(`the cost cap sent for job ${job.id} is not a number`);
		checkCostCap(job, sent);
		job.costCap = sent;
		return true;
	} catch (e) {
		if (!drop) throw e;
		console.error(`crew: dropped the cost cap sent for job ${job.id}: ${e instanceof Error ? e.message : e}`);
		return false;
	}
}
