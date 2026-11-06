import { spawnSync } from "node:child_process";

/** Is `pid` running? `startedAt`: when crew started it; a process that began well after that only got the pid later (#36). */
export function alive(pid?: number, startedAt?: string): boolean {
	if (!pid) return false;
	try {
		process.kill(pid, 0);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "EPERM") return false; // EPERM: it exists, and belongs to someone else
	}
	return !startedAt || !startedLater(pid, Date.parse(startedAt));
}

/**
 * After a restart, a run's pid can belong to a new process. One that started more than a minute after the run is not the run.
 * shortcut: POSIX only (`ps -o etime=`); on Windows there is no cheap start time, so a reused pid still reads as alive there.
 */
function startedLater(pid: number, since: number): boolean {
	if (process.platform === "win32" || Number.isNaN(since)) return false;
	const r = spawnSync("ps", ["-o", "etime=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 });
	const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(r.stdout?.trim() ?? "");
	if (!m) return false; // no ps answer: as before, the pid alone decides
	const seconds = Number(m[1] ?? 0) * 86_400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
	return Date.now() - seconds * 1000 > since + 60_000;
}
