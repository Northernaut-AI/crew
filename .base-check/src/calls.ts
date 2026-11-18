import { appendFileSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readSettings } from "./settings.ts";
import type { Job } from "./types.ts";

/**
 * One summary instead of many calls (#182, ADR 0023). Crew tells a person nothing beyond the panel and `crew status`: no mail, chat or
 * push channel. So the calls that can wait (a push approval, a finished job, filed ideas, a judge's grant, an automatic answer that
 * worked) go to `<CREW_HOME>/calls.jsonl`, and the panel and `crew status` show them as one summary per `summaryMinutes` (absent: 60):
 * the panel's Jobs page has an inbox entry for each summary that is due, and its waiting count leaves out a push approval until its
 * summary is due. Every other stop (Tier 2, a park, the stop list, a cap) is a call at once, as before. `summaryMinutes: 0`: no summary.
 */

/** `merge`: crew merged a PR on its own, or left it open and why (#116). */
export type CallKind = "push" | "done" | "ideas" | "judge" | "auto" | "merge";
export interface Call {
	time: string;
	job: string;
	kind: CallKind;
	text: string;
}

export interface Summary {
	from: string;
	to: string;
	calls: Call[];
}

export interface SummaryReport {
	minutes: number;
	/** The summaries that are due, newest first (at most `keep`). */
	summaries: Summary[];
	/** When the next summary is due, when calls wait for it. */
	next?: string;
	/** Jobs whose push approval waits for the next summary: the panel's count leaves them out until then. */
	held: string[];
}

export const callsFile = (home: string): string => join(home, "calls.jsonl");
export const DEFAULT_SUMMARY_MINUTES = 60;
const MAX_FILE_BYTES = 512 * 1024;
const KEEP_LINES = 1000;

/** A call that can wait, for a local job. Best effort: a failed write must not fail the job (the panel still shows the job itself). */
export function recordCall(home: string, job: Pick<Job, "id" | "ci">, kind: CallKind, text: string, now = new Date()): void {
	if (job.ci) return;
	try {
		const file = callsFile(home);
		appendFileSync(file, `${JSON.stringify({ time: now.toISOString(), job: job.id, kind, text: text.slice(0, 300) })}\n`, { mode: 0o600 });
		if (statSync(file).size > MAX_FILE_BYTES) { // only the newest lines are ever shown
			const tmp = `${file}.${process.pid}.tmp`;
			writeFileSync(tmp, `${readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-KEEP_LINES).join("\n")}\n`, { mode: 0o600 });
			renameSync(tmp, file);
		}
	} catch (e) {
		console.error(`crew: could not record a call for the summary: ${e instanceof Error ? e.message : e}`);
	}
}

/**
 * A stop that can wait for the summary, or undefined (a call at once): a push approval of an approving review with no Tier 2, protected
 * file or push URL note, and a job that is done.
 */
export function waitingCall(job: Pick<Job, "status" | "verdict" | "note">): CallKind | undefined {
	if (job.status === "done") return "done";
	if (job.status === "awaiting_push_approval" && job.verdict === "APPROVE" && !/Tier 2|protected files|push URL|a person decides/i.test(job.note ?? "")) return "push";
	return undefined;
}

/** Text for a call of a stopped job. */
export const stopCallText = (job: Pick<Job, "task">): string => job.task.split("\n")[0].slice(0, 120);

function readCalls(home: string): Call[] {
	const file = callsFile(home);
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8").split("\n").flatMap((l) => {
		try {
			const c = JSON.parse(l) as Call;
			return c && typeof c.time === "string" && typeof c.job === "string" ? [c] : [];
		} catch {
			return [];
		}
	});
}

/**
 * The summaries for `minutes` (settings.json `summaryMinutes`): calls fall into fixed windows of that length (from the Unix epoch, so every
 * process agrees), and a window's summary is due once it ends. `minutes` 0: no summary, nothing held.
 */
export function summaryReport(home: string, now = new Date(), minutes = readSettings(home).summaryMinutes ?? DEFAULT_SUMMARY_MINUTES, keep = 5): SummaryReport {
	if (!minutes) return { minutes: 0, summaries: [], held: [] };
	const ms = minutes * 60_000;
	const open = Math.floor(now.getTime() / ms);
	const windows = new Map<number, Call[]>();
	for (const c of readCalls(home)) {
		const w = Math.floor(Date.parse(c.time) / ms);
		if (Number.isFinite(w)) windows.set(w, [...(windows.get(w) ?? []), c]);
	}
	const due = [...windows.keys()].filter((w) => w < open).sort((a, b) => b - a).slice(0, keep);
	const waiting = windows.get(open) ?? [];
	return {
		minutes,
		summaries: due.map((w) => ({ from: new Date(w * ms).toISOString(), to: new Date((w + 1) * ms).toISOString(), calls: windows.get(w)! })),
		...(waiting.length ? { next: new Date((open + 1) * ms).toISOString() } : {}),
		held: [...new Set(waiting.filter((c) => c.kind === "push").map((c) => c.job))],
	};
}

/** `crew status`: the newest summary that is due, and when the next one is. */
export function summaryLines(r: SummaryReport): string[] {
	if (!r.minutes) return [];
	const last = r.summaries[0];
	return [
		`summary (every ${r.minutes} min, calls that can wait; stops that need you show at once):`,
		...(last ? [`  ${last.from.slice(0, 16)} to ${last.to.slice(11, 16)} UTC:`, ...last.calls.map((c) => `    ${c.job}  ${c.kind}  ${c.text}`)] : ["  none yet"]),
		...(r.next ? [`  next summary at ${r.next.slice(11, 16)} UTC${r.held.length ? `; push approvals waiting for it: ${r.held.join(", ")}` : ""}`] : []),
	];
}

/** Runs `file` (crew filing a job's findings) and records the issues it filed as one call (#182). */
export async function filedCall(home: string, job: Job, file: () => Promise<void>): Promise<void> {
	const filed = () => (job.findings ?? []).filter((f) => f.issueUrl && !f.duplicate).length;
	const before = filed();
	await file();
	const n = filed() - before;
	if (n > 0) recordCall(home, job, "ideas", `filed ${n} issue${n === 1 ? "" : "s"} its steps reported`);
}
