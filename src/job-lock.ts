import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, linkSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Engine, StepRequest, StepResult } from "./types.ts";
import type { CostCap } from "./config.ts";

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
const pickFile = (dir: string, id: string) => join(dir, `${safeId(id)}.pick`);
const undenyFile = (dir: string, id: string) => join(dir, `${safeId(id)}.undeny`);

/**
 * A lock file that does not parse is being written by its taker (only with the `wx` fallback of `createWhole`) while it is younger than this.
 * shortcut: the age is the file's mtime against this machine's clock; on a network share with a clock more than 2 s off, or a write that
 * stalls past 2 s, a lock still being written counts as stale (review M2). Upgrade: judge it by this process's own clock across two looks.
 */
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
	if (held.has(lockFile(dir, id))) return undefined;
	const state = lockState(dir, id);
	return typeof state === "number" ? state : undefined;
}

/** A temporary lock file left by a crash this long ago is removed at the next take of that lock (its writer would be done by then). */
const TEMP_LEFT_MS = 60_000;
const tempOf = (file: string) => `${file}.${randomUUID()}.tmp`;

/** Best effort: a temporary file that cannot be removed now (Windows: open in an indexer or a virus scan) is harmless, as no lister reads it. */
const dropTemp = (tmp: string): void => {
	try {
		rmSync(tmp, { force: true });
	} catch {
		// left for the sweep at a later take (sweepTemps)
	}
};

/** Removes this lock's temporary files that a crash left more than a minute ago. Best effort, as `dropTemp`. */
function sweepTemps(dir: string, id: string): void {
	try {
		for (const name of readdirSync(dir)) {
			if (!name.startsWith(`${id}.lock.`) || !name.endsWith(".tmp")) continue;
			try {
				if (Date.now() - statSync(join(dir, name)).mtimeMs >= TEMP_LEFT_MS) dropTemp(join(dir, name));
			} catch {
				// gone meanwhile
			}
		}
	} catch {
		// the folder cannot be listed now: the next take tries again
	}
}

/**
 * Creates `file` holding `data` only if no such file exists (EEXIST), and never half written (#239): the data goes to a temporary file of
 * its own, which is linked into place in one step. Where the file system has no hard links (FAT, some network shares), the old exclusive
 * create, whose short half-written moment `lockState` counts as held. Only the link (or that create) decides: removing the temporary file is
 * best effort, so it never turns a lock taken into an error nor hides EEXIST (review I1).
 */
function createWhole(file: string, data: string): void {
	const tmp = tempOf(file);
	try {
		writeFileSync(tmp, data, { flag: "wx" });
		try {
			linkSync(tmp, file);
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code === "EEXIST") throw e;
			// shortcut: every other link error falls back, also a passing EPERM on NTFS, which opens the short half-written moment again
			// (the 2 s rule covers it; review M5). Upgrade: fall back only on ENOTSUP, ENOSYS, EPERM, EXDEV and EISDIR, and retry the rest.
			writeFileSync(file, data, { flag: "wx" });
		}
	} finally {
		dropTemp(tmp); // also a temporary file that a failed write (ENOSPC, EIO) left half written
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
		// shortcut: between this look and the remove, a holder paused 30 s or more can come back and beat, or let go so a third process links a
		// new lock; that live lock goes (review M1; the spending path has the stillHeld fence). Upgrade: rename the stale lock aside, read its
		// token again, and link it back if it is not the stale one.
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
			sweepTemps(dir, id);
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
	const token = held.get(lockFile(dir, id));
	try {
		return token !== undefined && JSON.parse(readFileSync(lockFile(dir, id), "utf8")).token === token;
	} catch {
		return false; // gone or half written: not ours
	}
}

/** Runs `work` holding the job's lock, keeping it fresh. Nested calls in the same process (approve, then advance) share it. */
export async function withJobLock<T>(dir: string, id: string, work: () => Promise<T>): Promise<T> {
	if (held.has(lockFile(dir, id))) return work();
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
	held.set(lockFile(dir, id), token);
	try {
		return await work();
	} finally {
		clearInterval(timer);
		held.delete(lockFile(dir, id));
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
export const sendCostCap = (dir: string, id: string, cap: CostCap): void => sendChange(capFile(dir, id), "costCap", cap);

/** The cap a person sent for this job, once (the file goes when read), or undefined. A file that does not parse is an error. */
export const takeSentCap = (dir: string, id: string): unknown => takeSentChange(capFile(dir, id), "costCap");

/** A person's new pick mode for a job that another process runs (#381): `<jobs>/<id>.pick`, as the cap. Taken before the next pick. */
export const sendPickMode = (dir: string, id: string, mode: string): void => sendChange(pickFile(dir, id), "pickMode", mode);

/** The pick mode a person sent for this job, once (the file goes when read), or undefined. A file that does not parse is an error. */
export const takeSentPickMode = (dir: string, id: string): unknown => takeSentChange(pickFile(dir, id), "pickMode");

function sendChange(file: string, key: string, value: unknown): void {
	writeFileSync(`${file}.tmp`, JSON.stringify({ [key]: value, at: new Date().toISOString() }));
	renameSync(`${file}.tmp`, file);
}

function takeSentChange(file: string, key: string): unknown {
	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw e;
	}
	rmSync(file, { force: true });
	return (JSON.parse(raw) as Record<string, unknown> | null)?.[key];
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

/** Removes a cap (#113) and a pick mode (#381) sent for a job that is deleted: nothing will take them. */
export const dropSentCap = (dir: string, id: string): void => {
	rmSync(capFile(dir, id), { force: true });
	rmSync(pickFile(dir, id), { force: true });
};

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
