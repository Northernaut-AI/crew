import { dirname } from "node:path";
import { askCostCap, checkCostCap, setCostCap, takeCostCap } from "./budget.ts";
import type { CostCap } from "./config.ts";
import { lockHolder, sendPickMode, takeSentPickMode, withJobLock } from "./job-lock.ts";
import { checkPickMode, PICK_MODE_LABELS } from "./pick-mode.ts";
import type { Store } from "./store.ts";
import type { Job, PickMode } from "./types.ts";

/**
 * Checks a person's new pick mode for a job (#381) before anything changes. Never a CI job (the picker never runs there), a job that
 * ended (done, cancelled, failed with no `resumeFrom`), or a job the picker never picked for (no `pickMode` and no saved lists).
 */
export function checkPickModeChange(job: Job, mode: unknown): PickMode {
	if (job.ci) throw new Error(`Job ${job.id} is a CI job: the model picker never runs for it`);
	if (job.status === "done" || job.status === "cancelled" || (job.status === "failed" && !job.resumeFrom)) throw new Error(`Job ${job.id} is ${job.status}; its pick mode can no longer change`);
	if (!job.pickMode && !job.picks?.lists) throw new Error(`Job ${job.id} has no model picker: it has no lists in Settings, Models, or --model named every listed role`);
	return checkPickMode(mode, "--pick-mode");
}

/** What a person reads after a new mode. */
const modeNote = (mode: PickMode | undefined, live: boolean): string =>
	`pick mode set to ${PICK_MODE_LABELS[mode ?? "best"].toLowerCase()}${live ? ": the process that runs this job takes it before its next pick, with no restart" : ""}. It applies from the job's next pick.`;

/**
 * Takes the mode a person sent while this process ran the job (#381), checked again (the file is crew's state, not a person's word).
 * True when it changed. Never throws: a refused value or a broken file is dropped with a message, so a pick or a stop never fails on it.
 */
export function takePickMode(job: Job, dir: string): boolean {
	try {
		const sent = takeSentPickMode(dir, job.id);
		if (sent === undefined) return false;
		const mode = checkPickModeChange(job, sent);
		if (job.pickMode === mode) return false;
		job.pickMode = mode;
		return true;
	} catch (e) {
		console.error(`crew: dropped the pick mode sent for job ${job.id}: ${e instanceof Error ? e.message : e}`);
		return false;
	}
}

/** A stop, a resume: the cap (#113) and the mode (#381) sent to a run that ended first, both taken in drop mode. True when one changed. */
export function takeSentChanges(job: Job, dir: string): boolean {
	const cap = takeCostCap(job, dir, true);
	const mode = takePickMode(job, dir);
	return cap || mode;
}

/** Sends a new mode to the process that runs the job, as `askCostCap` does for a cap; it is checked first. The job as it will be. */
async function askPickMode(store: Store, id: string, mode: PickMode): Promise<Job> {
	const job = store.load(id);
	sendPickMode(store.dir, id, mode);
	const live = { ...job, pickMode: mode, note: modeNote(mode, true) };
	if (lockHolder(store.dir, id)) return live;
	try {
		return await withJobLock(store.dir, id, async () => {
			const now = store.load(id);
			if (takePickMode(now, store.dir)) store.save(now);
			return { ...now, note: modeNote(now.pickMode, false) };
		});
	} catch (e) {
		if (lockHolder(store.dir, id)) return live; // a new run took the job first: it takes the mode
		throw e;
	}
}

/**
 * `crew resume --cost-cap --pick-mode` that only hands the changes over and runs no step (#113, #381). Both are checked before either is
 * sent, so a refused mode sends no cap. The job as it will be, with both notes.
 */
export async function handOverResume(store: Store, id: string, costCap?: CostCap, pickMode?: PickMode): Promise<Job> {
	const job = store.load(id);
	const mode = pickMode === undefined ? undefined : checkPickModeChange(job, pickMode);
	if (costCap !== undefined) checkCostCap(job, costCap, dirname(store.dir));
	const capped = costCap === undefined ? undefined : await askCostCap(store, id, costCap);
	const moded = mode === undefined ? undefined : await askPickMode(store, id, mode);
	if (capped && moded) return { ...moded, costCap: capped.costCap, note: [capped.note, moded.note].filter(Boolean).join(" ") };
	const one = moded ?? capped;
	if (!one) throw new Error("crew resume hands over a cost cap or a pick mode: it got neither");
	return one;
}

/**
 * A resume in this process (it holds the job's lock): what was sent to a run that ended first, then the person's new cap and mode,
 * saved. The mode is checked before the cap is saved, so a refused mode changes nothing.
 */
export function takeResumeChanges(job: Job, store: Store, costCap?: CostCap, pickMode?: PickMode): void {
	if (takeSentChanges(job, store.dir)) store.save(job);
	const mode = pickMode === undefined ? undefined : checkPickModeChange(job, pickMode);
	if (costCap !== undefined) setCostCap(job, costCap, store);
	if (mode !== undefined) setPickMode(job, mode, store);
}

/** A person's new mode for a job this process holds, saved. A mode sent earlier is dropped, so it cannot undo this one. */
function setPickMode(job: Job, mode: PickMode, store: Store): void {
	takeSentPickMode(store.dir, job.id);
	job.pickMode = mode;
	store.save(job);
}
