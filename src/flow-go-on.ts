/**
 * Waits that go on with no person (ADR 0036). A job that stops at `awaiting_plan_approval`, `awaiting_push_approval` or `needs_human`
 * waits for a person only while the row of its stop (src/stops.ts) asks. When the row is off, or headless mode is on, crew does what
 * `crew approve` does, as crew: no `personApproved` (Merge my PRs still counts the job as unattended), no precedent, an answer in the
 * job's log and in the summary of calls. A plan or push wait with no row (you asked for that approval, or a check whose row is on)
 * goes on only in headless mode. Never a CI job, or a job that waits on the revert of its merge.
 *
 * A NEEDS HUMAN verdict that goes on (`reviewerNeedsHuman` off) passes the checks of an unattended APPROVE first: the tree is clean,
 * and `unattendedPushStop` (the stop list, the push URL, the cap, the gate) finds nothing whose row is on. Else it waits, with that note.
 *
 * The same wait again with no new step would loop with no cost (a push crew cannot make, a stop no step changes): the job ends
 * `failed` with the stop's note. Every round that runs a step counts toward the job's cost cap; a model that reports no cost is held
 * by MAX_GO_ONS. Both end the job, never a loop.
 */

import { fromHuman } from "./flow-asks.ts";
import { logAnswer, workerStuck } from "./flow-auto.ts";
import { unattendedPushStop } from "./flow-stops.ts";
import { readSettings } from "./settings.ts";
import { asks, type StopId } from "./stops.ts";
import type { Actions, Job } from "./types.ts";
export type { StopId };

const WAITS: readonly Job["status"][] = ["awaiting_plan_approval", "awaiting_push_approval", "needs_human"];
/** How many times crew goes on by itself in one job: the limit for a model whose steps report no cost, so the cost cap never stops it. */
export const MAX_GO_ONS = 25;

/** The row a waiting job's stop is for: the one its stop named, else for `needs_human` what the job waits on, else none. */
export function waitRow(job: Job): StopId | undefined {
	if (job.stopCause) return job.stopCause;
	if (job.status !== "needs_human") return undefined;
	return job.pendingCommands?.length ? "refusedCommands" : job.syncMerge ? "baseConflict" : job.triage === "asks" ? "triage" : "other";
}

/** The row that lets this job go on with no person now, `headless`, or undefined: it waits. */
export function goesOnBy(home: string, job: Job): StopId | "headless" | undefined {
	if (!WAITS.includes(job.status) || job.ci || job.autoMerge?.revert) return undefined;
	const s = readSettings(home);
	if (s.headless) return "headless";
	const id = waitRow(job);
	return id && !asks(s, id) ? id : undefined;
}

export interface GoOnDeps {
	actions: Actions;
	home: string;
	save: (job: Job) => void;
	/** The dispatcher's loop, from the job's new status. */
	loop: (job: Job) => Promise<Job>;
	/** A triage wait: crew files the issue and sets the job up, as approve does (#114), with no person touch. */
	triaged: (job: Job) => Promise<Job>;
	fail: (job: Job, note: string) => Job;
	/** A person asked to stop the job (a reject): crew does not go on. */
	stopAsked: (job: Job) => boolean;
}

/** Why a NEEDS HUMAN verdict may not be pushed as an unattended APPROVE, or undefined (`reviewerNeedsHuman` off). */
async function needsHumanPushStop(d: GoOnDeps, job: Job): Promise<string | undefined> {
	const loose = await d.actions.uncommitted(job.repo);
	if (loose.length) return `uncommitted changes after the review: ${loose.slice(0, 5).join(", ")}: commit or remove them, then approve`;
	return unattendedPushStop(d.actions, job, (await d.actions.head(job.repo)).sha, !!job.verdictRewritten, d.home);
}

/** Where a wait goes on to, as approve would; undefined: it stays, and the note says why. */
async function goOnTo(d: GoOnDeps, job: Job): Promise<"working" | "reviewing" | "pushing" | undefined> {
	if (job.status === "awaiting_plan_approval") return "working";
	if (job.status === "awaiting_push_approval") {
		const held = waitRow(job) === "reviewerNeedsHuman" ? await needsHumanPushStop(d, job) : undefined;
		if (!held) return "pushing";
		Object.assign(job, { note: held, stopCause: undefined }); // a check whose row is on: it waits for you now
		d.save(job);
		return undefined;
	}
	return fromHuman(d.actions, job, () => d.save(job), undefined, d.home, true);
}

/** After the dispatcher stopped: while the job waits at a stop whose row is off, crew goes on from it and runs the loop again. */
export async function goOnWhileOff(job: Job, d: GoOnDeps): Promise<Job> {
	for (let by = goesOnBy(d.home, job); by && !d.stopAsked(job); by = goesOnBy(d.home, job)) {
		if (job.status === "needs_human" && workerStuck(job, (await d.actions.head(job.repo)).sha)) return job; // only a person's answer changes this (ADR 0043)
		const count = job.goneOn?.count ?? 0;
		if (job.goneOn?.status === job.status && job.goneOn.steps === job.steps.length) return d.fail(job, `crew went on from this stop by itself (${by} in the list of stops) and it came back with no new step: ${job.note ?? job.status}`);
		if (count >= MAX_GO_ONS) return d.fail(job, `crew went on by itself ${count} times in this job (the limit); the last stop: ${job.note ?? job.status}`);
		const note = job.note ?? job.status;
		const to = job.status === "needs_human" && job.triage === "asks" ? "triage" : await goOnTo(d, job);
		if (!to) return job; // it stays (a merge with conflicts in the tree, Tier 2 files only a person can change, a check whose row is on)
		job.goneOn = { status: job.status, steps: job.steps.length, count: count + 1 };
		logAnswer(d.home, job, "auto", `crew went on with no person (${by === "headless" ? "headless mode" : `${by} is off in the list of stops`}): ${note.slice(0, 300)}`, undefined, true);
		if (to === "triage") {
			job = await d.triaged(job);
			continue;
		}
		if (to === "pushing") job.autoPushed = true; // no person approved this push
		Object.assign(job, { status: to, note: undefined, stopCause: undefined });
		d.save(job);
		job = await d.loop(job);
	}
	return job;
}
