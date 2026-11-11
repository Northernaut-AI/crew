import { createHash } from "node:crypto";
import { redact } from "./ci-pr-body.ts";
import { NOT_FILED } from "./issues.ts";
import type { Job } from "./types.ts";

/**
 * `crew retro` (#298): repeating problems across past jobs, found with plain rules and no model call. Reads job records only.
 * A problem repeats when its normalised text is in at least REPEAT jobs.
 */

export type Signal = "failure" | "rounds" | "refusal" | "cap" | "finding" | "fallback";

export interface RetroFinding {
	/** 8 hex characters of the signal and its text: the same problem keeps its id from run to run. */
	id: string;
	signal: Signal;
	kind: "bug" | "enhancement";
	/** Normalised: no ids, paths, hashes or numbers. The only job text that can leave the machine. */
	text: string;
	count: number;
	severity: number;
	score: number;
	jobs: string[];
	first: string;
	last: string;
	next: string;
}

export interface RetroOptions {
	since?: Date;
	jobs?: number;
	/** Jobs of this folder (a worktree job counts in its main checkout). */
	repo?: string;
}

export const REPEAT = 2;
export const MANY_ROUNDS = 3;
const MAX_TEXT = 160;
const SEVERITY: Record<Signal, number> = { failure: 3, cap: 3, rounds: 2, refusal: 2, finding: 2, fallback: 1 };
const NEXT: Record<Signal, string> = {
	failure: "Find the cause in the logs of the jobs listed here, then fix it or make crew say it more clearly.",
	rounds: "Read why the rounds repeat (`crew log <job>`); a prompt, a skill or a plan check may need a change.",
	refusal: "Decide once: allow it (`allowedCommands`), deny it, or teach the step not to ask for it.",
	cap: "Check what the jobs spent on; split the task, or raise the cost cap on purpose.",
	finding: "A step reported this in several jobs: fix it once at its source.",
	fallback: "The first model failed often: check its settings, or change the role's model.",
};

/** Hides what differs between two jobs that hit the same problem. Secrets first, so a token cannot survive as a number. */
export function normalise(text: string, job: Pick<Job, "repo" | "baseRepo"> = { repo: "" }): string {
	let out = redact(text);
	for (const root of [job.repo, job.baseRepo]) {
		if (root && root.length > 1) out = out.split(`${root.replace(/[\\/]+$/, "")}/`).join("<repo>/");
	}
	return out
		.replace(/\bj\d{12}[a-z0-9]{4}\b/g, "<job>")
		.replace(/(?<![\w.:/)>])(?:\/|~\/)(?:[\w.@+-]+\/)*[\w.@+-]+|\b[A-Za-z]:\\(?:[^\\\s]+\\)*[^\\\s]+/g, "<path>")
		.replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g, "<hash>")
		.replace(/\b\d+(?:\.\d+)*\b/g, "<n>")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, MAX_TEXT);
}

interface Hit {
	signal: Signal;
	kind: RetroFinding["kind"];
	text: string;
}

const hit = (signal: Signal, text: string, kind: Hit["kind"] = signal === "failure" ? "bug" : "enhancement"): Hit => ({ signal, kind, text });

function refusals(job: Job): Hit[] {
	const out: Hit[] = [];
	for (const s of job.steps) {
		for (const a of [...(s.asks ?? []), ...(s.ungrantable ?? [])]) out.push(hit("refusal", `gate asked about: ${normalise(a.command, job)}`));
		for (const b of s.blocked ?? []) out.push(hit("refusal", `gate refused: ${normalise(b, job)}`));
		for (const p of s.tier2Blocked ?? []) out.push(hit("refusal", `tier 2 path refused: ${normalise(p, job)}`));
		for (const c of s.crewStateBlocked ?? []) out.push(hit("refusal", `crew state refused: ${normalise(c, job)}`));
	}
	return out;
}

function hitsOf(job: Job): Hit[] {
	const out: Hit[] = [];
	for (const s of job.steps) {
		if (s.status === "failed" && s.error) out.push(hit("failure", normalise(s.error, job)));
		if (s.fallbackFrom) out.push(hit("fallback", `fallback ${s.fallbackFrom.model} -> ${s.model}: ${normalise(s.fallbackFrom.reason, job)}`));
	}
	if (job.note && (job.status === "failed" || job.status === "needs_human")) out.push(hit("failure", normalise(job.note.split(NOT_FILED)[0], job)));
	for (const role of new Set(job.steps.map((s) => s.role))) {
		if (job.steps.filter((s) => s.role === role).length >= MANY_ROUNDS) out.push(hit("rounds", `${role} needed ${MANY_ROUNDS} or more rounds`));
	}
	if (job.status === "over_budget" || job.events?.some((e) => e.cause === "cap")) out.push(hit("cap", "job hit the cost cap"));
	for (const f of job.findings ?? []) out.push(hit("finding", normalise(f.title, job).toLowerCase(), f.kind));
	return [...out, ...refusals(job)].filter((h) => h.text);
}

const day = (iso: string) => iso.slice(0, 10);

/** The latest `jobs` jobs since `since` (and in `repo`), oldest first as the store lists them. */
export function pickJobs(all: Job[], o: RetroOptions): Job[] {
	const kept = all.filter((j) => (!o.repo || (j.baseRepo ?? j.repo) === o.repo) && (!o.since || new Date(j.createdAt) >= o.since));
	return o.jobs === undefined ? kept : kept.slice(-o.jobs);
}

/** Repeating problems, worst first: count of jobs times severity, then count, then text. */
export function retro(jobs: Job[]): RetroFinding[] {
	const groups = new Map<string, { hit: Hit; jobs: Map<string, string> }>();
	for (const job of jobs) {
		for (const h of hitsOf(job)) {
			const key = `${h.signal}|${h.text}`;
			const g = groups.get(key) ?? { hit: h, jobs: new Map() };
			g.jobs.set(job.id, job.createdAt);
			groups.set(key, g);
		}
	}
	return [...groups.values()]
		.filter((g) => g.jobs.size >= REPEAT)
		.map(({ hit: h, jobs: ids }) => {
			const dates = [...ids.values()].sort();
			const severity = SEVERITY[h.signal];
			return {
				id: createHash("sha1").update(`${h.signal}|${h.text}`).digest("hex").slice(0, 8),
				signal: h.signal,
				kind: h.kind,
				text: h.text,
				count: ids.size,
				severity,
				score: ids.size * severity,
				jobs: [...ids.keys()],
				first: day(dates[0]),
				last: day(dates[dates.length - 1]),
				next: NEXT[h.signal],
			};
		})
		.sort((a, b) => b.score - a.score || b.count - a.count || a.text.localeCompare(b.text));
}

export function formatRetro(found: RetroFinding[], jobsRead: number): string {
	if (!found.length) return `crew retro: ${jobsRead} job(s) read, no repeating problem (a problem needs ${REPEAT} jobs).`;
	const rows = found.map((f, i) => [
		`${i + 1}. [${f.kind}] ${f.signal}: ${f.text}`,
		`   ${f.count} jobs x severity ${f.severity} = score ${f.score}; ${f.first} to ${f.last}; jobs: ${f.jobs.join(", ")}`,
		`   next: ${f.next}`,
	].join("\n"));
	return [`crew retro: ${jobsRead} job(s) read, ${found.length} repeating problem(s), worst first.`, "", ...rows, "", "File some as GitHub issues: crew retro --file <n,m> (a dry run shows the text; --yes files)."].join("\n");
}
