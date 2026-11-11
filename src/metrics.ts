import { existsSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { jobRepo, decisionsFile } from "./decisions.ts";
import { addCounts, jobGateCounts, ruleCommands, ruleParkRate, type GateCounts, type RuleCounts } from "./gate-log.ts";
import { TOUCH_CAUSES, type TouchCause } from "./job-events.ts";
import { folderKey } from "./settings.ts";
import type { Job } from "./types.ts";

/**
 * Outcome metrics (#177, ADR 0025): how often crew needed a person, and how its jobs ended. Derived only from what crew already stores,
 * the job files (`events`, `round`, `answers`, `checkpoints`, `prUrl`) and `decisions.jsonl` (a `reverted` outcome); no network. A job
 * saved before `events` existed has unknown touches and park: each total says how many jobs it knows.
 */

export const DEFAULT_METRICS_DAYS = 30;
export const MAX_METRICS_DAYS = 3650;

/** Worked, failed, or neither yet (`open`). */
export interface Tally { worked: number; failed: number; open: number }

export interface JobMetrics {
	id: string;
	folder: string;
	status: Job["status"];
	createdAt: string;
	/** Person touches by cause; absent: unknown (a job saved before #177). */
	touches?: Partial<Record<TouchCause, number>>;
	touchTotal?: number;
	/** Stopped on refused commands at least once; absent: unknown. */
	parked?: boolean;
	/** Stopped after `maxReviewRounds`; absent: unknown. */
	roundsHit?: boolean;
	rounds: number;
	auto: Tally;
	judge: Tally;
	pushed: boolean;
	/** Crew merged its PR (#116); absent: not known (crew does not ask GitHub). */
	mergedByCrew?: true;
	/** Crew's auto merge ended with the PR open (a person merges it, or not); `ciRefused`: because it changes CI (#116, ADR 0024). */
	leftOpen?: true;
	ciRefused?: true;
	reverted?: true;
	cost: number;
	/** The gate's commands by rule, from the job's gate log (ADR 0008 decision 7); absent: unknown (no log, a cut-off or full one, a step of an older gate), never zero. */
	gate?: GateCounts;
}

export interface MetricsTotals {
	jobs: number;
	/** Jobs whose touches are known (they have `events`). */
	known: number;
	touches: Record<TouchCause, number>;
	touchTotal: number;
	/** Known jobs that are done, and those of them that no person touched. */
	doneKnown: number;
	zeroTouchJobs: number;
	/** Per known job; undefined when none is known. */
	touchesPerJob?: number;
	parkedJobs: number;
	/** parkedJobs / known. */
	parkRate?: number;
	rounds: number;
	roundsPerJob?: number;
	roundsHitJobs: number;
	auto: Tally;
	judge: Tally;
	prsPushed: number;
	mergedByCrew: number;
	leftOpen: number;
	ciRefused: number;
	reverted: number;
	cost: number;
	/** cost / mergedByCrew. */
	costPerMergedPr?: number;
	/** Jobs whose gate log is known, and the sum of their counts; the others are unknown, not zero. Undefined when no job's is known. */
	gateKnown: number;
	gate?: GateCounts;
}

export interface Metrics {
	days: number;
	from: string;
	folder?: string;
	all: MetricsTotals;
	byFolder: Record<string, MetricsTotals>;
	jobs: JobMetrics[];
}

/** Jobs marked reverted in `decisions.jsonl` (#189's revert net, or a person). A broken line is skipped. */
export function revertedJobs(home: string): Set<string> {
	const file = decisionsFile(home);
	const out = new Set<string>();
	if (!existsSync(file)) return out;
	for (const l of readFileSync(file, "utf8").split("\n")) {
		try {
			const v = JSON.parse(l) as { job?: unknown; outcome?: unknown };
			if (v && v.outcome === "reverted" && typeof v.job === "string") out.add(v.job);
		} catch {
			// a line cut off by a crash: not a fact
		}
	}
	return out;
}

/**
 * A folder as crew stores it everywhere else (`job.repo`, `settings.repos` keys: `resolve`d, its own letter case): its real path when it
 * exists (a symlink is its target). Two spellings of one folder are compared with `folderKey`, never shown as its lower-case key.
 */
const realFolder = (p: string): string => {
	try {
		return realpathSync.native(p);
	} catch {
		return resolve(p); // a folder that is gone keeps its path
	}
};

const tally = (xs: ("worked" | "failed" | undefined)[]): Tally => ({ worked: xs.filter((x) => x === "worked").length, failed: xs.filter((x) => x === "failed").length, open: xs.filter((x) => x === undefined).length });

/**
 * Auto merge ended its checks phase with the PR open, for a reason of crew's (the deadline, red checks, CI changes, ...), not a person's:
 * never a PR a person approved or stopped ("crew does not merge PR #n ..."), merged or closed, or a job a person rejected or deleted.
 */
const crewLeftOpen = (result: string): boolean => /^crew left PR #\d+ open: /.test(result) && !/^crew left PR #\d+ open: (PR #\d+ is (merged|closed), not by crew|the job (is |was deleted)|a person asked to stop it)/.test(result);

/** One job's metrics. */
export function jobMetrics(job: Job, reverted: Set<string> = new Set(), gate?: GateCounts): JobMetrics {
	const merge = job.autoMerge;
	const leftOpen = merge?.phase === "end" && !merge.merged && crewLeftOpen(merge.result ?? "");
	const events = job.events;
	let touches: Partial<Record<TouchCause, number>> | undefined;
	if (events) {
		touches = {};
		for (const e of events) if (e.kind === "person" && e.cause) touches[e.cause] = (touches[e.cause] ?? 0) + 1;
	}
	const stops = events?.filter((e) => e.kind === "stop");
	return {
		id: job.id,
		folder: realFolder(jobRepo(job)),
		status: job.status,
		createdAt: job.createdAt,
		...(touches ? { touches, touchTotal: Object.values(touches).reduce((a, n) => a + (n ?? 0), 0) } : {}),
		...(stops ? { parked: stops.some((e) => e.cause === "park"), roundsHit: stops.some((e) => e.cause === "rounds") } : {}),
		rounds: job.round,
		auto: tally((job.answers ?? []).filter((a) => a.kind === "auto").map((a) => a.result)),
		judge: tally((job.checkpoints ?? []).map((c) => (c.restored ? "failed" : c.checked ? "worked" : undefined))),
		pushed: !!(job.prUrl || job.pushedSha),
		...(merge?.merged ? { mergedByCrew: true as const } : {}),
		...(leftOpen ? { leftOpen: true as const, ...(/^crew left PR #\d+ open: it changes CI \(/.test(merge.result ?? "") ? { ciRefused: true as const } : {}) } : {}),
		...(merge?.revert || reverted.has(job.id) ? { reverted: true as const } : {}),
		cost: job.costTotal,
		...(gate ? { gate } : {}),
	};
}

const zeroTally = (): Tally => ({ worked: 0, failed: 0, open: 0 });
const addTally = (a: Tally, b: Tally) => ((a.worked += b.worked), (a.failed += b.failed), (a.open += b.open));
const ratio = (n: number, d: number) => (d ? Math.round((n / d) * 100) / 100 : undefined);

/** The totals of `jobs`. */
export function totals(jobs: JobMetrics[]): MetricsTotals {
	const t: MetricsTotals = { jobs: jobs.length, known: 0, touches: Object.fromEntries(TOUCH_CAUSES.map((c) => [c, 0])) as Record<TouchCause, number>, touchTotal: 0, doneKnown: 0, zeroTouchJobs: 0, parkedJobs: 0, rounds: 0, roundsHitJobs: 0, auto: zeroTally(), judge: zeroTally(), prsPushed: 0, mergedByCrew: 0, leftOpen: 0, ciRefused: 0, reverted: 0, cost: 0, gateKnown: 0 };
	for (const j of jobs) {
		if (j.touches) {
			t.known++;
			for (const [c, n] of Object.entries(j.touches) as [TouchCause, number][]) t.touches[c] += n;
			t.touchTotal += j.touchTotal ?? 0;
			if (j.status === "done") t.doneKnown++;
			if (j.status === "done" && !j.touchTotal) t.zeroTouchJobs++;
			if (j.parked) t.parkedJobs++;
			if (j.roundsHit) t.roundsHitJobs++;
		}
		t.rounds += j.rounds;
		addTally(t.auto, j.auto);
		addTally(t.judge, j.judge);
		if (j.pushed) t.prsPushed++;
		if (j.mergedByCrew) t.mergedByCrew++;
		if (j.leftOpen) t.leftOpen++;
		if (j.ciRefused) t.ciRefused++;
		if (j.reverted) t.reverted++;
		t.cost += j.cost;
		if (j.gate) {
			t.gate ??= { commands: 0, byRule: {} };
			addCounts(t.gate, j.gate);
			t.gateKnown++;
		}
	}
	t.cost = Math.round(t.cost * 10_000) / 10_000;
	return { ...t, touchesPerJob: ratio(t.touchTotal, t.known), parkRate: ratio(t.parkedJobs, t.known), roundsPerJob: ratio(t.rounds, t.jobs), costPerMergedPr: ratio(t.cost, t.mergedByCrew) };
}

/** The metrics of the jobs created in the last `days`, of every folder or of `folder` (its main checkout), with one total per folder. */
export function outcomeMetrics(jobs: Job[], home: string, o: { days?: number; folder?: string; now?: Date } = {}): Metrics {
	const days = o.days ?? DEFAULT_METRICS_DAYS;
	if (!(Number.isInteger(days) && days >= 1 && days <= MAX_METRICS_DAYS)) throw new Error(`--days must be a whole number from 1 to ${MAX_METRICS_DAYS}`);
	const from = new Date((o.now ?? new Date()).getTime() - days * 86_400_000).toISOString();
	const folder = o.folder === undefined ? undefined : realFolder(o.folder);
	const reverted = revertedJobs(home);
	const same = (a: string, b: string) => folderKey(a) === folderKey(b);
	const picked = jobs.filter((j) => j.createdAt >= from).map((j) => jobMetrics(j, reverted, jobGateCounts(j, home))).filter((m) => folder === undefined || same(m.folder, folder));
	const folders = picked.map((m) => m.folder).filter((f, i, all) => all.findIndex((g) => same(f, g)) === i).sort(); // one per folder, its first spelling
	return { days, from, ...(folder ? { folder } : {}), all: totals(picked), byFolder: Object.fromEntries(folders.map((f) => [f, totals(picked.filter((m) => same(m.folder, f)))])), jobs: picked };
}

const pct = (r: number | undefined) => (r === undefined ? "unknown" : `${Math.round(r * 100)}%`);
const tallyText = (t: Tally) => `${t.worked} worked, ${t.failed} failed, ${t.open} open`;

/** The gate lines of one total: commands, then each rule's allowed, judged, asked, refused and park rate. Jobs without a known log are said, never counted as zero. */
export function gateLines(t: MetricsTotals): string[] {
	const unknown = t.jobs - t.gateKnown;
	const head = `gate commands: ${t.gate ? `${t.gate.commands} in ${t.gateKnown} job${t.gateKnown === 1 ? "" : "s"}` : "unknown"}${t.gate && unknown ? `; ${unknown} job${unknown === 1 ? "" : "s"} unknown (no complete gate log)` : ""}`;
	if (!t.gate) return [head];
	const sum = (pick: (c: RuleCounts) => number) => Object.values(t.gate!.byRule).reduce((n, c) => n + pick(c), 0);
	const rows = Object.entries(t.gate.byRule).sort((a, b) => ruleCommands(b[1]) - ruleCommands(a[1]) || a[0].localeCompare(b[0]));
	return [
		head,
		`gate decisions: ${sum((c) => c.allow)} allowed by a rule, ${sum((c) => c.judgeAllow + c.judgeAsk)} judged (${sum((c) => c.judgeAsk)} asked), ${sum((c) => c.refuse)} refused`,
		...rows.map(([rule, c]) => `  rule ${rule}: ${c.allow} allowed, ${c.judgeAllow + c.judgeAsk} judged (${c.judgeAsk} asked), ${c.refuse} refused, park rate ${pct(ruleParkRate(c))}`),
	];
}

/** The lines `crew stats` prints for one total. */
export function totalsLines(t: MetricsTotals): string[] {
	const causes = TOUCH_CAUSES.filter((c) => t.touches[c]).map((c) => `${c} ${t.touches[c]}`).join(", ");
	const unknown = t.jobs - t.known;
	return [
		`${t.jobs} jobs, touches known for ${t.known}${unknown ? ` (${unknown} saved before crew recorded them: unknown)` : ""}`,
		`person touches: ${t.known ? `${t.touchTotal} (${causes || "none"}), ${t.touchesPerJob} per job, ${t.zeroTouchJobs} of ${t.doneKnown} done jobs with none` : "unknown"}`,
		`park rate: ${pct(t.parkRate)}; rounds: ${t.rounds} (${t.roundsPerJob ?? 0} per job), ${t.known ? `${t.roundsHitJobs} stopped at the round limit` : "round limit stops unknown"}`,
		`automatic answers: ${tallyText(t.auto)}; judge grants: ${tallyText(t.judge)}`,
		`PRs: ${t.prsPushed} pushed, ${t.mergedByCrew} merged by crew, ${t.leftOpen} left open by auto merge (${t.ciRefused} change CI), ${t.reverted} reverted (a merge by a person is not known); cost $${t.cost.toFixed(2)}${t.costPerMergedPr !== undefined ? `, $${t.costPerMergedPr.toFixed(2)} per merged PR` : ""}`,
		...gateLines(t),
	];
}

/** `crew stats`'s outcome section: all folders, then each folder. */
export function formatMetrics(m: Metrics): string {
	const folders = Object.entries(m.byFolder);
	return [
		`outcomes of jobs created in the last ${m.days} days${m.folder ? ` in ${m.folder}` : ""} (since ${m.from.slice(0, 10)}):`,
		...totalsLines(m.all).map((l) => `  ${l}`),
		...(m.folder || folders.length < 2 ? [] : folders.flatMap(([f, t]) => [`  ${f}:`, ...totalsLines(t).map((l) => `    ${l}`)])),
	].join("\n");
}
