import { createHash } from "node:crypto";
import { redact } from "./ci-pr-body.ts";
import { NOT_BLOCKED, NOT_FILED } from "./issues.ts";
import type { Job } from "./types.ts";

/**
 * `crew retro` (#298): repeating problems across past jobs, found with plain rules and no model call. Reads job records only.
 * A problem repeats when its normalised text is in at least REPEAT jobs.
 */

export type Signal = "failure" | "rounds" | "refusal" | "cap" | "finding" | "fallback";

export interface RetroFinding {
	/** The finding's key (shown as `[key]`): 8 hex characters of the signal and its text, so the same problem keeps it from run to run, whatever else the list holds. */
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
/** Only the start of a text can reach the output, so a huge text is cut before the patterns run. */
const MAX_INPUT = 20_000;
const SEVERITY: Record<Signal, number> = { failure: 3, cap: 3, rounds: 2, refusal: 2, finding: 2, fallback: 1 };
const NEXT: Record<Signal, string> = {
	failure: "Find the cause in the logs of the jobs listed here, then fix it or make crew say it more clearly.",
	rounds: "Read why the rounds repeat (`crew log <job>`); a prompt, a skill or a plan check may need a change.",
	refusal: "Decide once: allow it (`allowedCommands`), deny it, or teach the step not to ask for it.",
	cap: "Check what the jobs spent on; split the task, or raise the cost cap on purpose.",
	finding: "A step reported this in several jobs: fix it once at its source.",
	fallback: "The first model failed often: check its settings, or change the role's model.",
};

const text = (v: unknown): string => (typeof v === "string" ? v : "");
const field = (o: unknown, key: string): unknown => (o && typeof o === "object" ? (o as Record<string, unknown>)[key] : undefined);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const SECRET = "<secret>";
/** A host name ends in one of these; `a.ts` and `retro.test.ts` are files. shortcut: a host under another ending (`.example`) stays, add it when seen. */
const HOST_ENDING = "com|net|org|io|dev|co|ai|app|cloud|edu|gov|mil|int|local|internal|corp|lan|intranet|home|private";
const HOST = new RegExp(`\\b(?:[a-z0-9-]+\\.)+(?:${HOST_ENDING})\\b`, "gi");
/** Database clients whose `-p<secret>`, `-p 'a b'` or `-p secret` is a password (sqlcmd's `-P`, as the pattern ignores case). `psql -p5432` is a port and goes too: over-scrubbing a number is harmless. */
const DB_CLIENT = "mysql\\w*|mariadb\\w*|psql|pg_\\w+|mongo\\w*|redis-cli|sqlcmd";
const QUOTED = "'[^'\\n]*'|\"[^\"\\n]*\"";
const DB_PASSWORD = new RegExp(`(\\b(?:${DB_CLIENT})\\b[^\\n]*?\\s)-p(?:${QUOTED}|\\S+|\\s+(?:${QUOTED}|(?!-)\\S+))`, "gi");
const REDIS_PASSWORD = new RegExp(`(\\bredis-cli\\b[^\\n]*?\\s)-a\\s+(?:${QUOTED}|(?!-)\\S+)`, "gi");
const LONG_TOKEN = "(?<![\\w\\-+/=.])(?=[\\w\\-+/=.]*\\d)(?=[\\w\\-+/=.]*[A-Za-z])[\\w\\-+/=.]{20,}";
const URL_OR_TOKEN = new RegExp(`(\\bhttps?://\\S+)|${LONG_TOKEN}`, "g");

/** A URL stays readable (the long-token rule would cut all of it). Only a path segment that looks like a token (20 or more characters, a digit and a letter, no `-`: a slug has hyphens) goes. A query value is gone already, by the `name=value` rule. */
const keepUrl = (url: string): string => url.split("/").map((part) => (/^(?=.*\d)(?=.*[A-Za-z])[\w+=.]{20,}$/.test(part) ? SECRET : part)).join("/");

/** Hides what differs between two jobs that hit the same problem. Secrets first, so a token cannot survive as a number. Not a string: absent. */
export function normalise(input: unknown, job: Pick<Job, "repo" | "baseRepo"> = { repo: "" }): string {
	let out = redact(text(input).slice(0, MAX_INPUT));
	for (const root of [job.repo, job.baseRepo]) {
		if (typeof root === "string" && root.length > 1) out = out.split(`${root.replace(/[\\/]+$/, "")}/`).join("<repo>/");
	}
	return out
		.replace(/\b(authorization|proxy-authorization)\s*[:=]\s*(?:(?:Basic|Bearer|Digest|Token)\s+)?\S+/gi, `$1: ${SECRET}`)
		.replace(/\b(password|passwd|pwd|secret|token|api[_-]?key|x-api-key)\s*:\s*\S+/gi, `$1: ${SECRET}`)
		.replace(DB_PASSWORD, `$1-p${SECRET}`)
		.replace(REDIS_PASSWORD, `$1-a ${SECRET}`)
		.replace(/\b([A-Za-z_]\w*)=\S+/g, `$1=${SECRET}`)
		.replace(/(--?(?:password|passwd|pass|pwd|token|secret|api-?key|key)\s+)\S+/gi, `$1${SECRET}`)
		.replace(/((?:^|\s)-u\s+|--user\s+)\S+/g, `$1${SECRET}`)
		.replace(/\b(Basic|Bearer)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1 ${SECRET}`)
		.replace(/\\\\[^\s\\]+(?:\\[^\s\\]+)*/g, "<path>")
		.replace(/(?:\.\.[\\/])+[\w.@+\-/\\]*/g, "<path>")
		.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "<email>")
		.replace(HOST, (host) => (host.toLowerCase() === "github.com" ? host : "<host>"))
		.replace(/\bj\d{12}[a-z0-9]{4}\b/g, "<job>")
		.replace(/(?<![\w.:/)>])(?:\/|~\/)(?:[\w.@+-]+\/)*[\w.@+-]+|\b[A-Za-z]:\\(?:[^\\\s]+\\)*[^\\\s]+/g, "<path>")
		.replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g, "<hash>")
		.replace(URL_OR_TOKEN, (_all, url?: string) => (url ? keepUrl(url) : SECRET))
		.replace(/\b\d+(?:\.\d+)*\b/g, "<n>")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, MAX_TEXT);
}

/** Wrappers that come before the real command; `sudo -u bob make` gives `bob` (shortcut: its flags are not parsed). */
const WRAPPERS = new Set(["sudo", "env", "time", "nohup", "command", "exec", "nice", "timeout"]);

/** The command name only: arguments carry file content, hosts and secrets. */
export function commandName(command: unknown): string {
	let wrapped = false;
	for (const word of text(command).trim().split(/\s+/).filter(Boolean)) {
		if (/^[A-Za-z_]\w*=/.test(word)) continue;
		if (WRAPPERS.has(word)) wrapped = true;
		if (WRAPPERS.has(word) || (wrapped && word.startsWith("-"))) continue;
		const name = word.replace(/^.*[\\/]/, "");
		return /^\w[\w.+-]{0,39}$/.test(name) ? normalise(name) : "other";
	}
	return "";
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
		for (const a of [...list(s.asks), ...list(s.ungrantable)]) out.push(hit("refusal", `gate asked about: ${commandName(field(a, "command"))}`));
		for (const b of list(s.blocked)) out.push(hit("refusal", `gate refused: ${commandName(b)}`));
		for (const p of list(s.tier2Blocked)) out.push(hit("refusal", `tier 2 path refused: ${normalise(p, job)}`));
		for (const c of list(s.crewStateBlocked)) out.push(hit("refusal", `crew state refused: ${normalise(c, job)}`));
	}
	return out.filter((h) => !h.text.endsWith(": "));
}

function hitsOf(job: Job): Hit[] {
	const out: Hit[] = [];
	for (const s of job.steps) {
		if (s.status === "failed") out.push(hit("failure", normalise(s.error, job)));
		if (s.fallbackFrom) out.push(hit("fallback", `fallback ${normalise(field(s.fallbackFrom, "model"))} -> ${normalise(s.model)}: ${normalise(field(s.fallbackFrom, "reason"), job)}`));
	}
	if (job.status === "failed" || job.status === "needs_human") out.push(hit("failure", normalise(text(job.note).split(NOT_FILED)[0].split(NOT_BLOCKED)[0], job)));
	for (const role of new Set(job.steps.map((s) => normalise(s.role)))) {
		if (role && job.steps.filter((s) => normalise(s.role) === role).length >= MANY_ROUNDS) out.push(hit("rounds", `${role} needed ${MANY_ROUNDS} or more rounds`));
	}
	if (job.status === "over_budget" || list(job.events).some((e) => field(e, "cause") === "cap")) out.push(hit("cap", "job hit the cost cap"));
	for (const f of list(job.findings)) out.push(hit("finding", normalise(field(f, "title"), job).toLowerCase(), field(f, "kind") === "bug" ? "bug" : "enhancement"));
	return [...out, ...refusals(job)].filter((h) => h.text);
}

const day = (iso: string) => iso.slice(0, 10);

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

export function formatRetro(found: RetroFinding[], jobsRead: number, skipped = 0): string {
	const unreadable = skipped ? ` (skipped ${skipped} unreadable job files)` : "";
	if (!found.length) return `crew retro: ${jobsRead} job(s) read${unreadable}, no repeating problem (a problem needs ${REPEAT} jobs).`;
	const rows = found.map((f, i) => [
		`${i + 1}. [${f.id}] [${f.kind}] ${f.signal}: ${f.text}`,
		`   ${f.count} jobs x severity ${f.severity} = score ${f.score}; ${f.first} to ${f.last}; jobs: ${f.jobs.join(", ")}`,
		`   next: ${f.next}`,
	].join("\n"));
	return [`crew retro: ${jobsRead} job(s) read${unreadable}, ${found.length} repeating problem(s), worst first.`, "", ...rows, "", "File some as GitHub issues: crew retro --file <key,key> --repo <folder> (the [key] of a row; a dry run shows the text; --yes files, and takes keys only)."].join("\n");
}
