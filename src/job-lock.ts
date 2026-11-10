import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, linkSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Engine, StepRequest, StepResult } from "./types.ts";

/**
 * One process at a time moves a job (#44, #55, #75): `<jobs>/<id>.lock`. The process that holds it touches it every few
 * seconds, so a lock counts as held only while it is fresh: a crash, Ctrl-C or a reboot leaves one that goes stale, with
 * no need to ask the system who owns a pid (pids are reused). The panel and the CLI both take it.
 *
 * Crew never signals another process. `crew reject` of a job another process runs leaves `<jobs>/<id>.cancel`; that process
 * sees it within a second, stops the step of that job only (a board pass runs several jobs in one process), and lets go.
 */

const FRESH_MS = 30_000;
const BEAT_MS = 5_000;
const POLL_MS = 500;

const held = new Map<string, string>();
/** The id is part of a file path: `../x` from a command line would reach a file outside the jobs folder. */
const safeId = (id: string) => {
	if (!/^[\w-]+$/.test(id)) throw new Error(`No job ${id}`);
	return id;
};
const lockFile = (dir: string, id: string) => join(dir, `${safeId(id)}.lock`);
const cancelFile = (dir: string, id: string) => join(dir, `${safeId(id)}.cancel`);
const capFile = (dir: string, id: string) => join(dir, `${safeId(id)}.cap`);
const undenyFile = (dir: string, id: string) => join(dir, `${safeId(id)}.undeny`);

/** A lock file that does not parse is being written by its taker (only with the `wx` fallback of `createWhole`) while it is younger than this. */
const PARTIAL_MS = 2_000;

/**
 * What the lock file says: no file (`gone`), a lock nobody holds (`stale`: not touched for 30 s, or one that still does not parse after
 * 2 s), or the pid of the process that holds it (-1 if unknown). A read error that is not "no file" counts as held.
 */
function lockState(dir: string, id: string): "gone" | "stale" | number {
	const file = lockFile(dir, id);
	let ageMs = 0;
	try {
		ageMs = Date.now() - statSync(file).mtimeMs;
		if (ageMs >= FRESH_MS) return "stale";
		const pid = Number(JSON.parse(readFileSync(file, "utf8")).pid);
		return Number.isInteger(pid) && pid > 0 ? pid : -1;
	} catch (e) {
		const code = (e as NodeJS.ErrnoException).code;
		if (code === "ENOENT") return "gone";
		return code === undefined && ageMs >= PARTIAL_MS ? "stale" : -1; // no code: it did not parse
	}
}

/** The pid in a lock that another process holds and keeps fresh (-1 if unreadable), or undefined. For messages and the panel. */
export function lockHolder(dir: string, id: string): number | undefined {
	if (held.has(id)) return undefined;
	const state = lockState(dir, id);
	return typeof state === "number" ? state : undefined;
}

/**
 * Creates `file` holding `data` only if no such file exists (EEXIST), and never half written (#239): the data goes to a temporary file of
 * its own, which is linked into place in one step. Where the file system has no hard links (FAT, some network shares), the old exclusive
 * create, whose short half-written moment `lockState` counts as held.
 */
function createWhole(file: string, data: string): void {
	const tmp = `${file}.${randomUUID()}.tmp`;
	writeFileSync(tmp, data, { flag: "wx" });
	try {
		linkSync(tmp, file);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "EEXIST") throw e;
		writeFileSync(file, data, { flag: "wx" }); // any other link error: the fallback reports a real one itself
	} finally {
		rmSync(tmp, { force: true });
	}
}

/** A takeover marker older than this was left by a process that died while it took a lock over; it is removed. */
const TAKEOVER_STALE_MS = 1_000;

/**
 * Removes a stale lock, one process at a time: under `<id>.lock.takeover`, created exclusively, the lock is looked at again and removed only
 * if it is still stale. Without the marker, a process that saw the old lock stale could remove the fresh lock another process had just
 * created in its place, and both would hold it (review: take() race). A process that finds the marker taken just tries again.
 */
function takeOverStale(dir: string, id: string, token: string): void {
	const marker = `${lockFile(dir, id)}.takeover`;
	try {
		writeFileSync(marker, token, { flag: "wx" });
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
		try {
			// shortcut: two processes that both find an old marker can both remove it; only after a crash mid-takeover. Upgrade with an OS lock.
			if (Date.now() - statSync(marker).mtimeMs >= TAKEOVER_STALE_MS) rmSync(marker, { force: true });
		} catch {
			// it went meanwhile
		}
		return;
	}
	try {
		// Only a stale one: "gone" removes nothing, as a lock another process created since this one looked would go (#239).
		if (lockState(dir, id) === "stale") rmSync(lockFile(dir, id), { force: true });
	} finally {
		try {
			if (readFileSync(marker, "utf8") === token) rmSync(marker, { force: true });
		} catch {
			// removed as old by another process: not ours to remove any more
		}
	}
}

function take(dir: string, id: string, token: string): void {
	const file = lockFile(dir, id);
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			createWhole(file, JSON.stringify({ token, pid: process.pid, startedAt: new Date().toISOString() }));
			return;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
			const pid = lockHolder(dir, id);
			if (pid) throw new Error(`Job ${id} is being run by another crew process${pid > 0 ? ` (pid ${pid})` : ""}. Wait for it to stop, or reject the job to stop it.`);
			takeOverStale(dir, id, token);
		}
	}
	throw new Error(`Job ${id}: could not take its lock`);
}

function release(dir: string, id: string, token: string): void {
	const file = lockFile(dir, id);
	try {
		// Only our own: after a long pause another process may have taken over a lock that went stale.
		if (JSON.parse(readFileSync(file, "utf8")).token === token) rmSync(file, { force: true });
	} catch {
		// gone already
	}
}

/**
 * This process still owns the lock it holds: its token is in the lock file. False once another process took over a lock that went stale
 * while this one was paused (a sleep, Ctrl-Z, a blocked event loop): a fence a holder checks just before it commits a write (#225 review).
 */
export function stillHeld(dir: string, id: string): boolean {
	const token = held.get(id);
	try {
		return token !== undefined && JSON.parse(readFileSync(lockFile(dir, id), "utf8")).token === token;
	} catch {
		return false; // gone or half written: not ours
	}
}

/** Runs `work` holding the job's lock, keeping it fresh. Nested calls in the same process (approve, then advance) share it. */
export async function withJobLock<T>(dir: string, id: string, work: () => Promise<T>): Promise<T> {
	if (held.has(id)) return work();
	const token = randomUUID();
	take(dir, id, token);
	const timer = setInterval(() => {
		try {
			const now = new Date();
			utimesSync(lockFile(dir, id), now, now);
		} catch {
			// the file went away: nothing to keep fresh
		}
	}, BEAT_MS);
	timer.unref();
	held.set(id, token);
	try {
		return await work();
	} finally {
		clearInterval(timer);
		held.delete(id);
		release(dir, id, token);
	}
}

export const cancelRequested = (dir: string, id: string): boolean => existsSync(cancelFile(dir, id));
/**
 * Asks this process's own run of a job to stop, as a reject from another process does (#138). `requestStop` leaves a job that this
 * process holds alone, so a list run's driver uses this for the job it is still starting when a cancel comes, then waits for it.
 */
export const askToStop = (dir: string, id: string): void => writeFileSync(cancelFile(dir, id), new Date().toISOString());
export const clearCancel = (dir: string, id: string): void => rmSync(cancelFile(dir, id), { force: true });

/**
 * Asks the process that runs this job to stop it, and waits until it lets go (up to `waitMs`). True when no other process
 * holds it any more; the request is then cleared, so it cannot stop a later run. False: the request stays for that process.
 */
export async function requestStop(dir: string, id: string, waitMs = 20_000): Promise<boolean> {
	if (lockHolder(dir, id)) {
		writeFileSync(cancelFile(dir, id), new Date().toISOString());
		const until = Date.now() + waitMs;
		while (lockHolder(dir, id) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
		if (lockHolder(dir, id)) return false;
	}
	clearCancel(dir, id);
	return true;
}

/**
 * A person's new cost cap for a job that another process runs (#113): `<jobs>/<id>.cap`, as `.cancel`. That process takes it at its
 * next check and saves it. Writing the job file instead would be lost: the runner saves its own copy of the job after each step.
 */
export function sendCostCap(dir: string, id: string, usd: number): void {
	const file = capFile(dir, id);
	writeFileSync(`${file}.tmp`, JSON.stringify({ costCap: usd, at: new Date().toISOString() }));
	renameSync(`${file}.tmp`, file);
}

/** The cap a person sent for this job, once (the file goes when read), or undefined. A file that does not parse is an error. */
export function takeSentCap(dir: string, id: string): unknown {
	let raw: string;
	try {
		raw = readFileSync(capFile(dir, id), "utf8");
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw e;
	}
	rmSync(capFile(dir, id), { force: true });
	return (JSON.parse(raw) as { costCap?: unknown })?.costCap;
}

/**
 * A person's undo of a deny without them (#221) for a job another process runs: `<jobs>/<id>.undeny`, one deny id a line. One append per
 * id, so two senders at once lose none.
 */
export const sendUndeny = (dir: string, id: string, denyId: string): void => appendFileSync(undenyFile(dir, id), `${denyId}\n`);

/**
 * The deny ids sent for this job, once. Only the job's lock holder takes them, so the file is moved aside to one `.taken` name first (an id
 * sent meanwhile goes to a new file), and a `.taken` left by a crash between the move and the read is read too, not lost. A line that is no
 * deny id is dropped with a message; the others count.
 */
export function takeUndenies(dir: string, id: string): string[] {
	const file = undenyFile(dir, id);
	const taken = `${file}.taken`;
	try {
		if (!existsSync(taken)) renameSync(file, taken);
		else if (existsSync(file)) {
			appendFileSync(taken, readFileSync(file, "utf8")); // a crash left one: both count
			rmSync(file);
		}
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
	}
	if (!existsSync(taken)) return [];
	const lines = readFileSync(taken, "utf8").split("\n").filter(Boolean);
	rmSync(taken, { force: true });
	const bad = lines.filter((x) => !/^[0-9a-f]{12}$/.test(x));
	if (bad.length) console.error(`crew: dropped ${bad.length} line(s) of the undo sent for job ${id}: not a deny id`);
	return lines.filter((x) => !bad.includes(x));
}

/** Removes the undos sent for a job that is deleted (also one a crash left taken): nothing will take them. */
export const dropUndenies = (dir: string, id: string): void => {
	rmSync(undenyFile(dir, id), { force: true });
	rmSync(`${undenyFile(dir, id)}.taken`, { force: true });
};

/** Removes a cap sent for a job that is deleted (#113): nothing will take it. */
export const dropSentCap = (dir: string, id: string): void => rmSync(capFile(dir, id), { force: true });

/** An AbortSignal that fires when someone asks to stop this job; `stop()` ends the watch. */
export function watchCancel(dir: string, id: string): { signal: AbortSignal; stop: () => void } {
	const controller = new AbortController();
	const timer = setInterval(() => {
		if (cancelRequested(dir, id)) controller.abort(new Error(`job ${id} was rejected`));
	}, POLL_MS);
	timer.unref();
	return { signal: controller.signal, stop: () => clearInterval(timer) };
}

/** Runs a step that stops when its job is rejected from another process. */
export async function runWatched(engine: Engine, dir: string, id: string, req: StepRequest): Promise<StepResult> {
	const watch = watchCancel(dir, id);
	try {
		return await engine.runStep({ ...req, signal: watch.signal });
	} finally {
		watch.stop();
	}
}
