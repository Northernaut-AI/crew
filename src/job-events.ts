import type { Job } from "./types.ts";

/**
 * The one fact the outcome metrics need that a job file did not keep (#177, ADR 0025): each stop for a person and each person's answer
 * to one. `Crew.stop` records the stops; approve, reject and a resume of a stopped job record the answers. A job saved before has no
 * `events`: its person touches are unknown, never zero. In the job file, crew's state, which the gate keeps steps out of.
 */

export type TouchCause = "plan" | "push" | "park" | "tier2" | "tests" | "verdict" | "rounds" | "conflict" | "commit" | "branch" | "cap" | "failed" | "triage" | "revert" | "undo" | "other";
export const TOUCH_CAUSES: TouchCause[] = ["plan", "push", "park", "tier2", "tests", "verdict", "rounds", "conflict", "commit", "branch", "cap", "failed", "triage", "revert", "undo", "other"];

export interface JobEvent {
	time: string;
	/** `stop`: crew stopped for a person; `person`: a person answered (the stop before it). */
	kind: "stop" | "person";
	cause: TouchCause;
	act?: "approve" | "reject" | "resume";
}

/** The statuses that wait for a person. */
const WAITS: Job["status"][] = ["awaiting_plan_approval", "awaiting_push_approval", "needs_human", "proposal", "over_budget", "failed"];
const MAX_EVENTS = 200;

/** Why `job` waits now, from its status and the fields and note its stop set. */
export function stopCause(job: Pick<Job, "status" | "note" | "verdict" | "pendingCommands" | "syncMerge" | "triage" | "autoMerge">): TouchCause {
	const note = job.note ?? "";
	switch (job.status) {
		case "awaiting_plan_approval":
			return /Tier 2/.test(note) ? "tier2" : "plan";
		case "awaiting_push_approval":
			return job.verdict === "NEEDS HUMAN" || /Tier 2/.test(note) ? "tier2" : "push";
		case "proposal":
			return "tier2";
		case "over_budget":
			return "cap";
		case "failed":
			return "failed";
		case "needs_human":
			if (job.triage === "asks") return "triage";
			if (job.autoMerge?.revert) return "revert"; // crew's own merge turned the base red (#189): the person reads the revert PR
			if (job.pendingCommands?.length) return "park";
			if (job.syncMerge && (job.syncMerge.files || job.syncMerge.held) && job.syncMerge.round === undefined) return "conflict";
			if (/still fails after \d+ fix rounds/.test(note)) return "tests";
			if (/gave no verdict/.test(note)) return "verdict";
			if (/still REQUEST CHANGES after/.test(note)) return "rounds";
			if (/made no new commits/.test(note)) return "commit";
			if (/left branch|checked out for review, found/.test(note)) return "branch";
			if (/Tier 2/.test(note)) return "tier2";
			if (/origin\/|\bmerge\b|base branch/i.test(note)) return "conflict"; // the base-branch holds (src/base-sync.ts)
			return "other";
		default:
			return "other";
	}
}

function push(job: Job, e: JobEvent): void {
	if (!job.events) return; // a job saved before #177: its history is unknown, and a few entries now would look like all of it
	job.events.push(e);
	while (job.events.length > MAX_EVENTS) {
		const oldestStop = job.events.findIndex((x) => x.kind === "stop"); // the touches are the facts: the oldest stops go first
		job.events.splice(oldestStop >= 0 ? oldestStop : 0, 1);
	}
}

/** `Crew.stop`: a status that waits for a person is a stop. */
export function stopEvent(job: Job, now = new Date()): void {
	if (WAITS.includes(job.status)) push(job, { time: now.toISOString(), kind: "stop", cause: stopCause(job) });
}

/** A person's undo of a deny without them (#221) while the job waits: a touch of its own cause, `undo`, not of the stop it waits at. */
export function undoEvent(job: Job, now = new Date()): void {
	if (WAITS.includes(job.status)) push(job, { time: now.toISOString(), kind: "person", cause: "undo", act: "approve" });
}

/**
 * A person answered the stop `job` waits at (call before the status changes); the job, for a call inside an expression. Its cause is the
 * last stop's: a park keeps its cause through a deny, when its commands are gone. Not a touch: a reject of a job that did not wait (it was
 * running), and a resume that runs nothing (no `resumeFrom`, or still over its cap).
 */
export function personEvent(job: Job, act: NonNullable<JobEvent["act"]>, now = new Date()): Job {
	if (!WAITS.includes(job.status)) return job;
	if (act === "resume" && !(job.resumeFrom && (job.status === "failed" || job.costTotal <= job.costCap))) return job;
	// The last stop, while no person answered it yet: a deny leaves the park's stop open, so the approve after it is a park too.
	const last = job.events?.findLast((e) => e.kind === "stop" || (e.kind === "person" && e.act !== "reject" && e.cause !== "undo")); // an undo answers no stop
	push(job, { time: now.toISOString(), kind: "person", cause: last?.kind === "stop" ? last.cause : stopCause(job), act });
	return job;
}
