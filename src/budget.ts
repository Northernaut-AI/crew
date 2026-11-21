import { appendFileSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chatSpend } from "./chat-store.ts";
import { capLeftUsd, capText, type CostCap, MAX_COST_CAP_USD, overCap, UNLIMITED } from "./config.ts";
import { lockHolder, sendCostCap, stillHeld, takeSentCap, watchCancel, withJobLock } from "./job-lock.ts";
import { pause, withWaitedLock } from "./lock-wait.ts";
import { readSettings, type CrewSettings, type SpendWindow } from "./settings.ts";
import type { Store } from "./store.ts";
import type { Job, Step } from "./types.ts";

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
export function spentSince(jobs: (Pick<Job, "steps"> & Partial<Pick<Job, "events">>)[], since?: Date): number {
	let sum = 0;
	for (const job of jobs) {
		for (const s of job.steps ?? []) if (!since || !(Date.parse(s.endedAt ?? s.startedAt) < since.getTime())) sum += s.cost ?? 0;
		for (const e of job.events ?? []) if (e.kind === "chat" && (!since || !(Date.parse(e.time) < since.getTime()))) sum += e.cost ?? 0; // a chat answer's step (#265, ADR 0031)
	}
	return sum;
}

/** `jobs` and every folder chat's spend (#265), for a report of what crew spent: a repo-level chat has no job file. */
export const withChatSpend = <T extends Pick<Job, "steps">>(home: string, jobs: T[]): (T | Pick<Job, "id" | "steps" | "events">)[] => [...jobs, ...chatSpend(home)];

export interface SpendReport {
	/** settings.json `spendCapUsd`; absent: no cap. */
	capUsd?: number;
	window: SpendWindow;
	/** The window's start (ISO), absent for `total`. */
	since?: string;
	/** What the steps spent: real spend only, never reservations. */
	spentUsd: number;
	/** What Claude Code steps that run now reserved (#200), when above 0: not spent, and it stops no job. */
	reservedUsd?: number;
}

/** The cap, its window and the spend in it, for `crew stats` and the panel's Settings. `reservedUsd`: the open reservations, shown apart (#200). */
export function spendReport(settings: CrewSettings, jobs: (Pick<Job, "steps"> & Partial<Pick<Job, "events">>)[], now = new Date(), reservedUsd = 0): SpendReport {
	const window = settings.spendWindow ?? "month";
	const since = windowStart(window, now);
	return { ...(settings.spendCapUsd !== undefined ? { capUsd: settings.spendCapUsd } : {}), window, ...(since ? { since: since.toISOString() } : {}), spentUsd: spentSince(jobs, since), ...(reservedUsd > 0 ? { reservedUsd } : {}) };
}

/** "$12.40 spent this month (UTC, since 2026-11-01)", and what running Claude Code steps reserved. Same words as `spendNow` in src/panel/ui/budget.js. */
const spendText = (r: SpendReport): string => `$${r.spentUsd.toFixed(2)} spent ${r.window === "total" ? "in total" : `${r.window === "day" ? "today" : "this month"} (UTC, since ${r.since?.slice(0, 10)})`}${r.reservedUsd ? ` (and $${r.reservedUsd.toFixed(2)} reserved by Claude Code steps that run now)` : ""}`;

/** The `crew stats` line. */
export const spendLine = (r: SpendReport): string => (r.capUsd === undefined ? "spending cap for all jobs: none (spendCapUsd in settings.json)" : `spending cap for all jobs: $${r.capUsd}, ${spendText(r)}`);

/** Why crew's spending cap stops new jobs and steps now, or undefined: no cap, or the spend is under it. At the cap is reached. */
export function capReached(settings: CrewSettings, jobs: (Pick<Job, "steps"> & Partial<Pick<Job, "events">>)[], now = new Date()): string | undefined {
	if (settings.spendCapUsd === undefined) return undefined;
	const r = spendReport(settings, jobs, now);
	return r.spentUsd >= settings.spendCapUsd ? `crew's spending cap for all jobs is reached: ${spendText(r)}, cap $${settings.spendCapUsd} (spendCapUsd in settings.json)` : undefined;
}

/**
 * Every job file that can be read, for the spend. A file that vanished or does not parse (another process writes it, or it broke) is
 * skipped and counted: one bad file must not stop every job. The count goes to a warning on stderr, as the panel skips them too.
 */
function readableJobs(dir: string): Pick<Job, "id" | "steps" | "events">[] {
	const jobs: Pick<Job, "id" | "steps" | "events">[] = [];
	let skipped = 0;
	for (const f of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
		try {
			jobs.push(JSON.parse(readFileSync(join(dir, f), "utf8")) as Job);
		} catch {
			skipped++;
		}
	}
	if (skipped) console.error(`crew: the spending cap skipped ${skipped} job file${skipped === 1 ? "" : "s"} in ${dir} that could not be read; their cost is not counted`);
	return [...jobs, ...chatSpend(dirname(dir))]; // and what the folder chats spent (#265)
}

/**
 * The note of the spending cap for this store's home, or undefined. The jobs are read only when a cap is set. `job`: its unsaved state
 * counts. Real spend only: a reservation (#200) never stops or refuses a job, it only lowers the next Claude Code step's budget.
 */
export function storeCapReached(store: Store, job?: Job, now = new Date()): string | undefined {
	const settings = readSettings(dirname(store.dir));
	if (settings.spendCapUsd === undefined) return undefined;
	return capReached(settings, readableJobs(store.dir).map((j) => (j.id === job?.id ? job : j)), now);
}

/**
 * What a job's next step may still spend (#172, Claude Code's --max-budget-usd): its own cap less its spend (at most MAX_COST_CAP_USD, ADR 0046), or crew's spending cap less
 * the spend in the cap's window and, with `reserved` (the default), what other jobs' running Claude Code steps reserved (#200), whichever
 * is less. The jobs and the reservations are read only when a cap is set. Below 0 when one is passed.
 */
export function remainingUsd(job: Job, store: Store, now = new Date(), reserved = true): number {
	// A number cap is never above the ceiling; an unlimited one (ADR 0041) must not reserve all the spending cap has left (#403) or be Infinity (#400).
	const own = Math.min(capLeftUsd(job.costCap, job.costTotal), MAX_COST_CAP_USD);
	const settings = readSettings(dirname(store.dir));
	if (settings.spendCapUsd === undefined) return own;
	const { spentUsd } = spendReport(settings, readableJobs(store.dir).map((j) => (j.id === job.id ? job : j)), now);
	return Math.min(own, settings.spendCapUsd - spentUsd - (reserved ? reservedUsd(dirname(store.dir), job.id, now) : 0));
}

/** What crew's spending cap for all jobs has left, less every running step's reservation; Infinity with no cap. For the trial steps of crew improve and crew bench, which are in no job. */
export function spendingLeftUsd(store: Store, now = new Date()): number {
	const settings = readSettings(dirname(store.dir));
	if (settings.spendCapUsd === undefined) return Infinity;
	return settings.spendCapUsd - spendReport(settings, readableJobs(store.dir), now).spentUsd - reservedUsd(dirname(store.dir), undefined, now);
}

/**
 * A step's budget, reserved against crew's spending cap while it runs (#200): `<CREW_HOME>/spend-reservations.json`, one entry per running
 * step (job, step, amount, time, the crew process's pid), changed only under its lock (the job lock's file lock, `spend-reservations` in
 * the jobs folder). Without it, concurrent jobs each read the same remainder and could pass the cap by one step budget each.
 */
export interface Reservation { job: string; step: string; usd: number; at: string; pid?: number }

/** A backstop for a reservation whose process cannot be checked (a reused pid): the engines' step timeout (45 min) and a margin. */
export const RESERVATION_MAX_AGE_MS = 60 * 60_000;

/** A process with this pid runs (on this machine): a reservation of a process that is gone is dropped at once. EPERM: it runs as another user. */
function running(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

export const reservationsFile = (home: string) => join(home, "spend-reservations.json");

/**
 * Reservations whose release could not take the lock (#225 review): `<CREW_HOME>/spend-reservations.drop`, one `job<TAB>step` a line, appended
 * without the lock. They count as released at once for every reader; the next lock holder removes them from the file. `.taken`: the lines a
 * holder is removing now (a crash can leave it; it is read too).
 */
export const dropFile = (home: string) => join(home, "spend-reservations.drop");
const dropped = (home: string): Set<string> => {
	const lines = [dropFile(home), `${dropFile(home)}.taken`].flatMap((f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n") : []));
	return new Set(lines.filter(Boolean));
};

/** The reservations that are still open. No file: none. A file crew cannot read stops the check (its amounts would be lost), with how to clear it. */
export function openReservations(home: string, now = new Date()): Reservation[] {
	const file = reservationsFile(home);
	let list: unknown;
	try {
		list = JSON.parse(readFileSync(file, "utf8"));
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw new Error(`crew cannot read its spending reservations (${file}): ${e instanceof Error ? e.message : e}. Delete the file when no job runs.`);
	}
	if (!Array.isArray(list) || !list.every((r: Partial<Reservation>) => typeof r?.job === "string" && typeof r.usd === "number" && Number.isFinite(r.usd) && typeof r.at === "string" && (r.pid === undefined || (Number.isInteger(r.pid) && r.pid > 0)))) {
		throw new Error(`crew's spending reservations (${file}) are not a list of { job, step, usd, at, pid }. Delete the file when no job runs.`);
	}
	const drop = dropped(home);
	return (list as Reservation[]).filter((r) => now.getTime() - Date.parse(r.at) < RESERVATION_MAX_AGE_MS && (r.pid === undefined || running(r.pid)) && !drop.has(`${r.job}\t${r.step}`));
}

/** What the open reservations hold, but `exceptJob`'s. */
export const reservedUsd = (home: string, exceptJob?: string, now = new Date()): number => openReservations(home, now).filter((r) => r.job !== exceptJob).reduce((sum, r) => sum + r.usd, 0);

const RESERVATIONS_LOCK = "spend-reservations";

/** How long a step waits for another crew process's lock on the reservations (#225): it waits while that process beats, up to this. */
export const RESERVATIONS_LOCK_WAIT_MS = 60_000;

/**
 * Runs `work` under the reservations' lock (`withWaitedLock`): another crew process's lock is waited for while its heartbeat is fresh, up to
 * `waitMs`, then a clear error; a stale one is taken over. A busy machine can keep a holder past a few seconds (#225), so no short limit.
 */
const withReservations = <T>(dir: string, work: () => T, waitMs = RESERVATIONS_LOCK_WAIT_MS, signal?: AbortSignal): Promise<T> =>
	withWaitedLock(dir, RESERVATIONS_LOCK, "the lock of crew's spending reservations", async () => work(), { pollMs: 25, maxWaitMs: waitMs, signal });

/**
 * The reservations, but `job`'s (a crashed run of this job left it), plus `add`; written atomically, under the lock. Just before the write
 * the lock must still be this process's (`stillHeld`): a holder paused past 30 s may have lost it to another process, which read the
 * reservations meanwhile, so a write now could lose that one's reservation. Then nothing is written. The temporary file is this process's own.
 */
function replaceReservation(store: Store, job: string, add?: Reservation): void {
	const home = dirname(store.dir);
	const file = reservationsFile(home);
	const tmp = `${file}.${process.pid}.tmp`;
	const taken = `${dropFile(home)}.taken`;
	try {
		if (!existsSync(taken)) renameSync(dropFile(home), taken); // a release marked meanwhile goes to a new .drop, not lost
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
	}
	writeFileSync(tmp, JSON.stringify([...openReservations(home).filter((r) => r.job !== job), ...(add ? [add] : [])]));
	if (!stillHeld(store.dir, RESERVATIONS_LOCK)) {
		rmSync(tmp, { force: true });
		throw new Error(`crew lost the lock of crew's spending reservations (${join(store.dir, `${RESERVATIONS_LOCK}.lock`)}) while it was paused: another crew process took it over. Nothing was reserved or released; try again.`);
	}
	renameRetried(tmp, file);
	rmSync(taken, { force: true }); // written without them
}

/** Windows refuses a rename over a file another process has open for a moment (Defender, the indexer, `crew stats`): tried again briefly. */
function renameRetried(from: string, to: string): void {
	for (let tries = 1; ; tries++) {
		try {
			return renameSync(from, to);
		} catch (e) {
			if (tries >= 10 || !["EPERM", "EACCES", "EBUSY"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); // under the lock, which is held for this write only
		}
	}
}

/** How often a step that has no budget left after the others' reservations checks again, and how long it waits in all (#200). */
export const RESERVE_POLL_MS = 30_000;
export const RESERVE_WAIT_MS = 10 * 60_000;

/**
 * Removes a reservation once the cost it covered is saved, under the lock. No lock (its wait limit, or lost to a takeover): marked released
 * in `dropFile`, so no other job waits up to an hour on it; the next lock holder removes it from the file.
 */
const releaser = (store: Store, job: string, step: string, lockWaitMs?: number) => async (): Promise<void> => {
	try {
		await withReservations(store.dir, () => replaceReservation(store, job), lockWaitMs);
	} catch (e) {
		const home = dirname(store.dir);
		appendFileSync(dropFile(home), `${job}\t${step}\n`);
		console.error(`crew: could not take the lock to release the spending reservation of ${step} (${e instanceof Error ? e.message : e}); it is marked released in ${dropFile(home)}, and the next step that takes the lock removes it`);
	}
};

/** The reservation key of a chat (#303): no job id looks like it, so every job's step counts it. */
export const CHAT_RESERVATION = "chat";

/**
 * A chat's budget `usd`, reserved against crew's spending cap while it answers (#303, ADR 0031), as a step's is (#200): read and written under
 * the reservations' lock, so the whole budget must fit in what is left after the others' reservations (else it throws and reserves nothing),
 * and a step that starts meanwhile sees it. `release` removes it once the answer's cost is saved. No spending cap: nothing is reserved.
 */
export async function reserveChat(store: Store, usd: number, sessionId: string, lockWaitMs?: number): Promise<{ release: () => Promise<void> }> {
	if (readSettings(dirname(store.dir)).spendCapUsd === undefined) return { release: async () => undefined };
	await withReservations(store.dir, () => {
		const left = spendingLeftUsd(store);
		if (left < usd) throw new Error(`no chat: an answer may cost up to $${usd} (chatBudget) and only $${Math.max(left, 0).toFixed(2)} is left under crew's spending cap (what other steps reserved is counted)`);
		replaceReservation(store, CHAT_RESERVATION, { job: CHAT_RESERVATION, step: sessionId, usd, at: new Date().toISOString(), pid: process.pid });
	}, lockWaitMs);
	return { release: releaser(store, CHAT_RESERVATION, sessionId, lockWaitMs) };
}

/**
 * Reserves what this step may spend (`remainingUsd`, read under the lock, so a concurrent step gets only what is left after it) and
 * returns it with `release`, which removes the reservation once the step's real cost is saved (without the lock: marks it released, `dropFile`). No spending cap: nothing is reserved.
 * Under $0.01 left after the others' reservations while the real spend is still under the cap: it checks again every `pollMs` until they
 * release, at most `waitMs`, then fails with a message a resume clears; a reject stops the wait. `lockWaitMs`: the lock's own wait (60 s). Under $0.01 by real spend: returned as it
 * is (the step refuses to start; the next loop check stops the job as over budget).
 */
export async function reserveBudget(job: Job, step: Step, store: Store, o: { signal?: AbortSignal; pollMs?: number; waitMs?: number; lockWaitMs?: number } = {}): Promise<{ usd: number; release: () => Promise<void> }> {
	const home = dirname(store.dir);
	if (readSettings(home).spendCapUsd === undefined) return { usd: remainingUsd(job, store), release: async () => undefined };
	const release = releaser(store, job.id, step.sessionId, o.lockWaitMs);
	const waitMs = o.waitMs ?? RESERVE_WAIT_MS;
	const watch = o.signal ? undefined : watchCancel(store.dir, job.id);
	const signal = o.signal ?? watch!.signal;
	try {
		for (const until = Date.now() + waitMs; ;) {
			const got = await withReservations(store.dir, () => {
				const left = remainingUsd(job, store);
				if (left < 0.01 && remainingUsd(job, store, new Date(), false) >= 0.01) return undefined; // the others' reservations: wait
				replaceReservation(store, job.id, left > 0 ? { job: job.id, step: step.sessionId, usd: left, at: new Date().toISOString(), pid: process.pid } : undefined);
				return left;
			}, o.lockWaitMs, signal); // a reject stops the lock's wait too
			if (got !== undefined) return { usd: got, release };
			if (Date.now() >= until) {
				throw new Error(`${step.role}: waited ${Math.round(waitMs / 60_000)} min for other jobs' running Claude Code steps to release crew's spending cap: they reserved $${reservedUsd(home, job.id).toFixed(2)}, and less than $0.01 is left after them. Nothing was spent. Resume the job (crew resume ${job.id}) when they finish.`);
			}
			await pause(o.pollMs ?? RESERVE_POLL_MS, signal);
		}
	} finally {
		watch?.stop();
	}
}

/** A new job (run, board, Auto-pick, list run, fix, CI, crew improve) is refused while the spending cap is reached, before anything is created or assigned. */
export function refuseNewJob(store: Store): void {
	const note = storeCapReached(store);
	if (note) throw new Error(`no new job: ${note}`);
}

/**
 * Why a job must stop before its next step, or undefined: its own cap (`costTotal > costCap`), then an unlimited cap with no spending
 * cap (#396: someone removed it later), then crew's spending cap. A cap a person sent while the job ran is taken first (#113). Only a
 * status that would start a model step is checked: a push spends no model money, and a waiting job starts nothing.
 */
export function budgetStop(job: Job, store: Store): string | undefined {
	if (takeCostCap(job, store.dir)) store.save(job);
	if (!["planning", "reproducing", "working", "reviewing"].includes(job.status)) return undefined;
	if (overCap(job.costTotal, job.costCap)) return `cost $${job.costTotal.toFixed(2)} > cap ${capText(job.costCap)}`;
	return unlimitedCapRefusal(job.costCap, readSettings(dirname(store.dir))) ?? storeCapReached(store, job);
}

/**
 * Why an unlimited job cap cannot be used now (#396, ADR 0041), or undefined: it needs crew's spending cap for all jobs, which bounds a
 * job that loops. Undefined for a number cap and when a spending cap is set.
 */
export function unlimitedCapRefusal(cap: CostCap, settings: CrewSettings): string | undefined {
	if (cap !== UNLIMITED || settings.spendCapUsd !== undefined) return undefined;
	return "an unlimited job cost cap needs crew's spending cap for all jobs: set spendCapUsd in settings.json (Settings in the panel), or give the job a number cap";
}

/**
 * Checks a person's new cost cap for a job (#113) before anything changes; a refused cap leaves the job as it was. Any status but
 * done, cancelled and failed for good (no `resumeFrom`), never a CI job: whoever runs it sets its budget. Lower is allowed: below
 * what the job spent, it stops as over budget at its next check. An over-budget job needs a cap above what it spent, or it cannot go on.
 * Unlimited (#396) needs crew's spending cap in the settings of `home`.
 */
export function checkCostCap(job: Job, costCap: CostCap, home: string): void {
	if (job.ci) throw new Error(`Job ${job.id} is a CI job: whoever runs it sets its budget when it starts`);
	if (job.status === "done" || job.status === "cancelled" || (job.status === "failed" && !job.resumeFrom)) throw new Error(`Job ${job.id} is ${job.status}; its cost cap can no longer change`);
	if (job.status === "over_budget" && !job.resumeFrom) throw new Error(`Job ${job.id} went over budget before crew saved where to continue; reject it and start a new job`);
	const refusal = unlimitedCapRefusal(costCap, readSettings(home));
	if (refusal) throw new Error(refusal);
	if (costCap !== UNLIMITED && (job.status === "over_budget" ? !(costCap > job.costTotal && costCap <= MAX_COST_CAP_USD) : !(costCap > 0 && costCap <= MAX_COST_CAP_USD))) {
		throw new Error(`--cost-cap must be above ${job.status === "over_budget" ? `the $${job.costTotal.toFixed(2)} already spent` : "0"} and at most $${MAX_COST_CAP_USD}, or "${UNLIMITED}"`);
	}
}

/** What a person reads after a new cap: where it applies, and that a cap below the spend stops the job. */
const capNote = (job: Job, costCap: CostCap, live: boolean): string =>
	`cost cap set to ${capText(costCap)}${live ? ": the process that runs this job takes it at its next check, with no restart" : ""}${overCap(job.costTotal, costCap) ? `; it is below the $${job.costTotal.toFixed(2)} already spent, so the job stops as over_budget at that check` : ""}. Crew's spending cap for all jobs still applies.`;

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
export async function askCostCap(store: Store, id: string, costCap: CostCap): Promise<Job> {
	const job = store.load(id);
	checkCostCap(job, costCap, dirname(store.dir));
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
export function setCostCap(job: Job, costCap: CostCap, store: Store): void {
	checkCostCap(job, costCap, dirname(store.dir));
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
		if (typeof sent !== "number" && sent !== UNLIMITED) throw new Error(`the cost cap sent for job ${job.id} is not a number or "${UNLIMITED}"`);
		checkCostCap(job, sent, dirname(dir));
		job.costCap = sent;
		return true;
	} catch (e) {
		if (!drop) throw e;
		console.error(`crew: dropped the cost cap sent for job ${job.id}: ${e instanceof Error ? e.message : e}`);
		return false;
	}
}
