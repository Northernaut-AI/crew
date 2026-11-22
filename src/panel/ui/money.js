// The job cap helpers of the panel page. Pure; no DOM access. Moved from render.js for its size limit.

/** Same limit as config.ts, which the browser cannot import; a test keeps them equal. */
export const MAX_COST_CAP_USD = 50;

/** Crew refuses a new cap for a CI job, and for an older job that never saved where to continue. */
export const canRaiseCap = (job) => job.status === "over_budget" && !job.ci && !!job.resumeFrom;
/** The job went over its own cap and a person can raise it: the panel asks. Not a job that crew's spending cap for all jobs stopped under its own cap. */
export const asksNewCap = (job) => canRaiseCap(job) && (job.costTotal > job.costCap || /^over budget/.test(job.note ?? ""));

/** Cost as a 0-100 bar width, never over 100. */
export function costPercent(job) {
	return typeof job.costCap === "number" && job.costCap > 0 ? Math.min(100, Math.round((job.costTotal / job.costCap) * 100)) : 0;
}
