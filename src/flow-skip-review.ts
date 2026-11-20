import { syncBase } from "./base-sync.ts";
import { skipsPush } from "./flow-steps.ts";
import { unattendedPushStop, withPushUrlNote } from "./flow-stops.ts";
import type { Actions, Job } from "./types.ts";
import type { StopId } from "./flow-go-on.ts";

export const REVIEW_SKIPPED_NOTE = "review skipped: no reviewer read this diff";

/**
 * A job with `skipReview` (ADR 0045), after crew's own tests passed on the worker's commit (when they run): the same way on to the push as an approving
 * review takes, with no reviewer and no verdict (it stays undefined, so auto merge and the list mode refuse the job: they need an APPROVE).
 * `reviewedSha` is the commit crew checked here, so the push sends that one and no other. A stop for the caller to apply, or undefined:
 * the job's status changed (pushing, or working again after the base moved) and the loop goes on.
 */
export async function skippedReview(actions: Actions, job: Job, headSha: string, home: string, save: () => void): Promise<{ status: Job["status"]; note: string; cause?: StopId } | undefined> {
	job.reviewedSha = headSha;
	delete job.verdict;
	job.note = REVIEW_SKIPPED_NOTE;
	const loose = await actions.uncommitted(job.repo);
	if (loose.length) return { status: "needs_human", note: `uncommitted changes after the work: ${loose.slice(0, 5).join(", ")}: commit or remove them, then approve`, cause: "branch" };
	if (await syncBase(actions, job, "push", save)) return undefined; // the base moved: tested again first
	if (!skipsPush(job)) return { status: "awaiting_push_approval", note: withPushUrlNote(job, job.note) ?? REVIEW_SKIPPED_NOTE };
	const guard = await unattendedPushStop(actions, job, headSha, false, home);
	if (guard) return { status: "awaiting_push_approval", note: guard };
	job.autoPushed = true;
	job.status = "pushing";
	save();
	return undefined;
}
