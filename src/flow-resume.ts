import { dirname } from "node:path";
import { acceptProposal } from "./flow-proposal.ts";
import { checkAsks, fromHuman } from "./flow-asks.ts";
import { undoDenyOf } from "./flow-auto.ts";
import { checkedPrBase, isRunning } from "./flow-steps.ts";
import { liftTier2 } from "./flow-stops.ts";
import { handOverResume, takeResumeChanges } from "./job-change.ts";
import { type CostCap, overCap } from "./config.ts";
import { personEvent } from "./job-events.ts";
import { lockHolder, withJobLock } from "./job-lock.ts";
import type { Store } from "./store.ts";
import type { Actions, Job, PickMode } from "./types.ts";

/** What Crew.approve and Crew.resume (src/flow.ts) need from the dispatcher; their bodies were moved here unchanged (#394). */
export interface ResumeDeps {
	store: Store;
	actions: Actions;
	triaged: (job: Job) => Promise<Job>;
	advance: (job: Job) => Promise<Job>;
}

export async function approveJob(d: ResumeDeps, id: string, base?: string, asks?: string, result?: string, post = false, once = false): Promise<Job> {
	const undone = asks === undefined ? undefined : await undoDenyOf(d.store, id, asks); // `--asks <deny id>`: an undo, no approve (#221)
	if (undone) return undone;
	return withJobLock(d.store.dir, id, async () => {
		const job = d.store.load(id);
		if (job.autoMerge?.revert) throw new Error(`Job ${id} waits on the revert of its merge: merge or close that PR on GitHub, then reject this job (#189)`);
		job.personApproved = true; // crew never merges this job's PR on its own (#116)
		if (job.status === "needs_human" && job.triage === "asks") return d.triaged(job); // a person says it is new work
		if (job.status === "proposal" || post) return acceptProposal(d.actions, job, () => d.store.save(job), { flags: [base, asks, result].some((v) => v !== undefined), post }, dirname(d.store.dir)); // #137
		const next: Partial<Record<Job["status"], Job["status"]>> = {
			awaiting_plan_approval: "working",
			awaiting_push_approval: "pushing",
			needs_human: "reviewing",
		};
		let to = next[job.status];
		if (!to) throw new Error(`Job ${id} is ${job.status}; nothing to approve`);
		checkAsks(job, asks);
		personEvent(liftTier2(job, dirname(d.store.dir)), "approve"); // a person touch (#177); a yes at a Tier 2 stop frees those files for this job (ADR 0034)
		if (result !== undefined && job.status !== "needs_human") throw new Error(`Job ${id} is ${job.status}; --result is for going on from needs_human`);
		if (base !== undefined) job.prBase = await checkedPrBase(job, base, d.actions);
		if (job.status === "needs_human") {
			const from = await fromHuman(d.actions, job, () => d.store.save(job), result, dirname(d.store.dir), once); // `once`: no precedent (#180)
			if (!from) return job;
			to = from;
		}
		if (to === "pushing") delete job.autoPushed; // a person approved this push: the PR is no draft for lack of one
		Object.assign(job, { status: to, stopCause: undefined, goneOn: undefined }); // a person answered: the stop's row and crew's own go-ons start again (ADR 0036)
		d.store.save(job);
		return d.advance(job);
	});
}

export async function resumeJob(d: ResumeDeps, id: string, costCap?: CostCap, capOnly = false, pickMode?: PickMode): Promise<Job> {
	if ((costCap !== undefined || pickMode !== undefined) && (capOnly || lockHolder(d.store.dir, id))) return handOverResume(d.store, id, costCap, pickMode); // to the live run, or saved under the lock: no run here
	return withJobLock(d.store.dir, id, async () => {
		const job = d.store.load(id);
		takeResumeChanges(job, d.store, costCap, pickMode); // what was sent to a run that ended first, then the new cap and mode
		personEvent(job, "resume"); // a failed or over_budget job that runs again (#177)
		if (job.resumeFrom && (job.status === "failed" || (job.status === "over_budget" && !overCap(job.costTotal, job.costCap)))) job.status = job.resumeFrom; // under its own cap: crew's spending cap stopped it, and the loop checks that again
		return d.advance(isRunning(job) ? { ...job, note: undefined, stopCause: undefined, goneOn: undefined } : job); // the old stop reason is not true while it runs (#74)
	});
}
