import { MAX_COST_CAP_USD, MAX_SPEND_CAP_USD } from "./config.ts";

export const SPEND_WINDOWS = ["day", "month", "total"] as const;
export type SpendWindow = (typeof SPEND_WINDOWS)[number];

/** The default cost cap of a job from the settings (`jobCostCapUsd`): a finite number above 0, at most MAX_COST_CAP_USD, as `.crew.json` costCapUsd. Returns it for the caller to store. */
export function checkJobCostCap(v: unknown): number {
	if (!(typeof v === "number" && v > 0 && v <= MAX_COST_CAP_USD)) throw new Error(`jobCostCapUsd must be a number above 0 and at most ${MAX_COST_CAP_USD}`);
	return v;
}

/**
 * The money limits of the file: a cap a typo cannot turn into no cap (a finite number above 0, at most MAX_SPEND_CAP_USD), and a job's
 * default cap. A window only with a cap: alone it would do nothing.
 */
export function checkSpend(v: Record<string, unknown>): void {
	if (v.spendCapUsd !== undefined && !(typeof v.spendCapUsd === "number" && v.spendCapUsd > 0 && v.spendCapUsd <= MAX_SPEND_CAP_USD)) throw new Error(`spendCapUsd must be a number above 0 and at most ${MAX_SPEND_CAP_USD}`);
	if (v.spendWindow !== undefined && !SPEND_WINDOWS.includes(v.spendWindow as SpendWindow)) throw new Error(`spendWindow must be one of ${SPEND_WINDOWS.join(", ")}`);
	if (v.spendWindow !== undefined && v.spendCapUsd === undefined) throw new Error("spendWindow needs spendCapUsd");
	if (v.jobCostCapUsd !== undefined) checkJobCostCap(v.jobCostCapUsd);
}
