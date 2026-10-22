import type { Arm, ReviewSample, Sample } from "./types.ts";

/**
 * Scoring. An edit wins only when it is clearly better on at least one measure AND not worse on any
 * other, across repeated samples, and no single sample is clearly worse than the baseline's worst.
 *
 *   clearly better = +1 objective check on average, or +2 judge approvals, or -1 must-fix item on average
 *   not worse      = checks, approvals and must-fix items each no worse than the baseline
 */

export function countMusts(review: string): number {
	return review.split(/\r?\n/).filter((l) => /\[must\]/i.test(l) || /^\s*(\d+\.|-)\s*\*{0,2}must\b/i.test(l)).length;
}

interface Stats {
	valid: number;
	errors: number;
	meanChecks: number;
	minChecks: number;
	approvals: number;
	meanMusts: number;
	maxMusts: number;
	meanCost: number;
}

export function stats(samples: Sample[]): Stats {
	const ok = samples.filter((s) => !s.error);
	const mean = (f: (s: Sample) => number) => (ok.length ? ok.reduce((a, s) => a + f(s), 0) / ok.length : 0);
	return {
		valid: ok.length,
		errors: samples.length - ok.length,
		meanChecks: mean((s) => s.checksPassed),
		minChecks: ok.length ? Math.min(...ok.map((s) => s.checksPassed)) : 0,
		approvals: ok.filter((s) => s.verdict === "APPROVE").length,
		meanMusts: mean((s) => s.musts),
		maxMusts: ok.length ? Math.max(...ok.map((s) => s.musts)) : 0,
		meanCost: mean((s) => s.cost),
	};
}

const EPS = 1e-9;

/** Worker or planner edit vs its baseline. */
export function judgeWorkerArm(arm: Pick<Arm, "samples">, base: Pick<Arm, "samples">): { wins: boolean; why: string } {
	const a = stats(arm.samples);
	const b = stats(base.samples);
	const fmt = (s: Stats) => `checks ${s.meanChecks.toFixed(1)}, approvals ${s.approvals}/${s.valid}, musts ${s.meanMusts.toFixed(1)}, errors ${s.errors}`;
	const summary = `edit: ${fmt(a)} | baseline: ${fmt(b)}`;
	const no = (reason: string) => ({ wins: false, why: `${reason}; ${summary}` });
	if (b.valid < 2) return no("baseline has too few valid runs to compare against");
	if (a.valid < 2 || a.valid < b.valid) return no("too few valid samples");
	if (a.errors > b.errors) return no("more failed samples than baseline");
	// not worse on any measure
	if (a.meanChecks < b.meanChecks - EPS) return no("passes fewer checks");
	if (a.minChecks < b.minChecks) return no("one sample was clearly worse on checks");
	if (a.approvals < b.approvals) return no("fewer judge approvals");
	if (a.meanMusts > b.meanMusts + EPS) return no("more must-fix items");
	if (a.maxMusts > b.maxMusts + 1) return no("one sample was clearly worse on must-fix items");
	if (a.meanCost > Math.max(b.meanCost * 1.5, b.meanCost + 0.05)) return no("costs more than 1.5x");
	// clearly better on at least one
	if (a.meanChecks >= b.meanChecks + 1 - EPS) return { wins: true, why: `passes at least one more check, no worse elsewhere; ${summary}` };
	if (a.approvals >= b.approvals + 2) return { wins: true, why: `clearly more judge approvals, no worse elsewhere; ${summary}` };
	if (a.meanMusts <= b.meanMusts - 1 + EPS) return { wins: true, why: `clearly fewer must-fix items, no worse elsewhere; ${summary}` };
	return no("not clearly better");
}

export function reviewRates(reviews: ReviewSample[]) {
	const bad = reviews.filter((r) => r.target === "bad" && !r.error);
	const good = reviews.filter((r) => r.target === "good" && !r.error);
	return {
		caught: bad.filter((r) => r.verdict === "REQUEST CHANGES" || r.verdict === "NEEDS HUMAN").length,
		bad: bad.length,
		falseAlarms: good.filter((r) => r.verdict !== "APPROVE").length,
		good: good.length,
		errors: reviews.length - bad.length - good.length,
	};
}

/** Reviewer edit: must catch the known-bad commit at least 2 more times out of N, with no more false alarms. */
export function judgeReviewerArm(arm: Pick<Arm, "reviews">, base: Pick<Arm, "reviews">): { wins: boolean; why: string } {
	const a = reviewRates(arm.reviews);
	const b = reviewRates(base.reviews);
	const summary = `edit: caught ${a.caught}/${a.bad}, false alarms ${a.falseAlarms}/${a.good} | baseline: caught ${b.caught}/${b.bad}, false alarms ${b.falseAlarms}/${b.good}`;
	if (b.bad < 2 || b.good < 2) return { wins: false, why: `baseline has too few valid reviews to compare against; ${summary}` };
	if (a.bad < 2 || a.good < 2 || a.errors > b.errors) return { wins: false, why: `too few valid reviews; ${summary}` };
	if (a.falseAlarms > b.falseAlarms) return { wins: false, why: `more false alarms on the good commit; ${summary}` };
	if (a.caught >= b.caught + 2) return { wins: true, why: `catches the real problems clearly more often; ${summary}` };
	return { wins: false, why: `not clearly better; ${summary}` };
}
