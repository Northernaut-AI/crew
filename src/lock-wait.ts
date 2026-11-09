import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { lockHolder, withJobLock } from "./job-lock.ts";

/**
 * How long a take may keep failing while no live process holds the lock before it is an error, not a wait: a holder that let go between
 * the failed take and the look, or a create that Windows refuses while the old file is still being deleted, clears far sooner.
 */
const LOST_MS = 2_000;

/**
 * Runs `work` under the lock `<dir>/<id>.lock` (the job lock's file lock, src/job-lock.ts) for the checkout start lock (#223) and the
 * spending reservations (#225). Another crew process's lock is waited for while its heartbeat is fresh (it is touched every 5 s), however
 * long the holder takes, up to `maxWaitMs`; a lock whose beat stopped (30 s: a crashed process) is taken over. `name` goes in the errors:
 * one take that fails for `LOST_MS` with no live holder, or the wait limit. `signal` (a job's reject) ends the wait with its reason. An error
 * of `work` itself is never retried.
 */
export async function withWaitedLock<T>(dir: string, id: string, name: string, work: () => Promise<T>, o: { pollMs: number; maxWaitMs?: number; signal?: AbortSignal }): Promise<T> {
	const file = join(dir, `${id}.lock`);
	const cannot = (e: unknown) => new Error(`crew could not take ${name} (${file}): ${e instanceof Error ? e.message : e}`);
	try {
		mkdirSync(dir, { recursive: true });
	} catch (e) {
		throw cannot(e);
	}
	const start = performance.now(); // monotonic: a clock set back must not stretch the wait (staleness stays on file times)
	for (let lostSince: number | undefined; ; await pause(o.pollMs, o.signal)) {
		let ran = false;
		try {
			return await withJobLock(dir, id, () => ((ran = true), work()));
		} catch (e) {
			if (ran) throw e;
			const holder = lockHolder(dir, id);
			if (holder !== undefined) lostSince = undefined;
			else if (performance.now() - (lostSince ??= performance.now()) >= LOST_MS) throw cannot(e);
			if (o.maxWaitMs !== undefined && performance.now() - start >= o.maxWaitMs) {
				const why = holder === undefined ? "no crew process holds it now, but it could not be taken" : `another crew process${holder > 0 ? ` (pid ${holder})` : ""} holds it and keeps it fresh`;
				throw new Error(`crew waited ${o.maxWaitMs / 1000} s for ${name} (${file}): ${why}. Nothing was changed; try again${holder === undefined ? "" : " when it is done"}.`);
			}
		}
	}
}

/** Waits `ms`, or rejects with the signal's reason (a job's reject from another process) as soon as it fires. */
export const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
	if (signal?.aborted) return reject(signal.reason);
	const stop = () => (clearTimeout(timer), reject(signal?.reason));
	const timer = setTimeout(() => (signal?.removeEventListener("abort", stop), resolve()), ms);
	signal?.addEventListener("abort", stop, { once: true });
});
