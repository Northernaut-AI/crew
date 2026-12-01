/**
 * A person's yes at a Tier 2 stop lets the job go on (ADR 0034): crew frees the Tier 2 globs that stop named for this job only, in its
 * own checks and in the gate's list (`tier2Lifted`, read by `jobTier2Sources` and `jobTier2Exclude`). Only the built-in list and your
 * own paths can be freed; an Always entry or a repo's risk-map.yml entry stays with a person, and the stop note says which is which.
 */
import { globToRegex, jobTier2Sources, liftable, planFiles, planRowReadings, type Tier2Source, tier2Hits } from "./ci-checks.ts";
import type { Job, Step } from "./types.ts";

/** The step-end Tier 2 stop's words (src/tier2-step-end.ts): its note starts so, and `liftTier2` reads `tier2Changed` only under it. */
export const TIER2_CHANGED = "the worker changed";

const rel = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");

/** The files in the Files cell of each numbered plan row (`| # | Step | Files | Test | Tier | Done when |`, read by position). */
export function planPaths(plan: string): string[] {
	// Both readings of each row (#342): a code span can hide no path from the Tier 2 stop.
	const rows = plan.split(/\r?\n/).flatMap((line) => (line.trim().startsWith("|") ? planRowReadings(line) : []));
	return [...new Set(rows.flatMap((cells) => (cells.length >= 5 && /^\d+$/.test(cells[0]) ? planFiles(cells[2]).map((f) => f.path) : [])))];
}

/** #413: how many distinct files the plan's rows name (a deleted path counts), and how many of them match a Tier 2 glob. Undefined with no readable row. */
export function planSize(plan: string, tier2Globs: string[]): { files: number; tier2: number } | undefined {
	const paths = [...new Set(planPaths(plan).map(rel))];
	return paths.length ? { files: paths.length, tier2: tier2Hits(paths, tier2Globs).length } : undefined;
}

/** The Tier 2 paths among `paths`: `free` a yes can free (every glob that matches is liftable), `kept` a person must change. */
export function tier2Split(paths: string[], sources: Tier2Source[]): { free: string[]; kept: string[] } {
	const matched = paths.map((p) => ({ p, hits: sources.filter((s) => globToRegex(s.glob).test(rel(p))) })).filter((m) => m.hits.length);
	return { free: matched.filter((m) => m.hits.every(liftable)).map((m) => m.p), kept: matched.filter((m) => !m.hits.every(liftable)).map((m) => m.p) };
}

/** The paths a waiting job's Tier 2 stop is about: the plan's files at the plan approval, the paths the gate refused the last worker, or its round changed (#273), at needs_human. */
function stopPaths(job: Job): string[] {
	if (job.status === "awaiting_plan_approval") return planPaths(job.steps.findLast((s) => s.role === "planner")?.output ?? "");
	if (job.status === "needs_human") {
		const w = job.steps.findLast((s) => s.role === "worker");
		// The round's changed files only while the job waits on that stop (#273 item 6): approving a later, other stop frees nothing of them.
		// Both: the note can carry a model's words (a park lists the refused commands), but no later step can sit after the round.
		const changed = w && job.steps.at(-1) === w && job.note?.includes(`${TIER2_CHANGED} Tier 2 file`) ? (w.tier2Changed ?? []) : [];
		return [...(w?.tier2Blocked ?? []), ...changed];
	}
	return [];
}

/** At a person's approve: frees the liftable Tier 2 globs of the paths this stop named, for this job. Never a CI job. Returns the job. */
export function liftTier2(job: Job, home: string): Job {
	if (job.ci) return job;
	const sources = jobTier2Sources(job, home);
	const freed = new Set(job.tier2Lifted ?? []);
	for (const p of tier2Split(stopPaths(job), sources).free) for (const s of sources) if (globToRegex(s.glob).test(rel(p))) freed.add(s.glob);
	if (freed.size > (job.tier2Lifted?.length ?? 0)) job.tier2Lifted = [...freed];
	return job;
}

/** The refused paths this job now frees (`tier2Lifted`): a freed glob matches them, and no Tier 2 glob still in force does. */
export function freedPaths(paths: string[], job: Job, home: string): string[] {
	const lifted = (job.tier2Lifted ?? []).map(globToRegex);
	const kept = jobTier2Sources(job, home).map((s) => globToRegex(s.glob));
	return paths.filter((p) => lifted.some((r) => r.test(rel(p))) && !kept.some((r) => r.test(rel(p))));
}

const few = (xs: string[]) => `${xs.slice(0, 5).join(", ")}${xs.length > 5 ? `, and ${xs.length - 5} more` : ""}`;

/** The note of a Tier 2 stop in words a person acts on: what a yes frees, and what stays with them. Undefined with no Tier 2 path. */
export function tier2StopNote(free: string[], kept: string[], what: string): string | undefined {
	const parts = [
		...(free.length ? [`${what} Tier 2 file${free.length === 1 ? "" : "s"} (${few(free)}): approve to let crew change ${free.length === 1 ? "it" : "them"} in this job, or reject`] : []),
		...(kept.length ? [`${what} file${kept.length === 1 ? "" : "s"} only a person may change (${few(kept)}: the permission gate or the repo's risk-map.yml keeps ${kept.length === 1 ? "it" : "them"}): make that change yourself, then approve; or reject`] : []),
	];
	return parts.join("; ") || undefined;
}

/**
 * A worker round the gate stopped from changing Tier 2 files (#99): stop now, and say what a yes does. A refused command that only names
 * a Tier 2 path (`ls .env*`, a `grep` over `.env.example`) is no refused change: the worker goes on, and the gate still refuses every write.
 * What the worker did change is checked at the push (`stopListPush`), whatever it was refused.
 */
export function tier2BlockNote(step: Step, job: Job, home: string): string | undefined {
	const paths = step.tier2Files ?? step.tier2Blocked ?? [];
	if (!paths.length) return undefined;
	const named = (p: string) => (step.refusalRules && Object.hasOwn(step.refusalRules, p) ? `${p} (rule: ${step.refusalRules[p]})` : p);
	const { free, kept } = tier2Split(paths, jobTier2Sources(job, home));
	// A refused command or a path no glob matches (an outside path, a credential file): only a person can make that change.
	const other = paths.filter((p) => !free.includes(p) && !kept.includes(p));
	return tier2StopNote(free.map(named), [...kept, ...other].map(named), "the permission gate refused the worker's change to");
}
