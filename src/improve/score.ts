import type { Arm, ReviewSample, Sample } from "./types.ts";

/**
 * Scoring. An edit wins only when it is clearly better than its own baseline across repeated
 * samples, and never clearly worse in any sample.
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
		meanCost: mean((s) => s.cost),
	};
}

/** Worker or planner edit vs its baseline: objective checks first, then the fixed judge. */
export function judgeWorkerArm(arm: Pick<Arm, "samples">, base: Pick<Arm, "samples">): { wins: boolean; why: string } {
	const a = stats(arm.samples);
	const b = stats(base.samples);
	const fmt = (s: Stats) => `checks ${s.meanChecks.toFixed(1)}, approvals ${s.approvals}/${s.valid}, musts ${s.meanMusts.toFixed(1)}, errors ${s.errors}`;
	const summary = `edit: ${fmt(a)} | baseline: ${fmt(b)}`;
	if (a.valid < 2) return { wins: false, why: `too few valid samples (${a.valid}); ${summary}` };
	if (a.errors > b.errors) return { wins: false, why: `more failed samples than baseline; ${summary}` };
	if (a.minChecks < b.minChecks) return { wins: false, why: `one sample was clearly worse on checks; ${summary}` };
	if (a.meanCost > Math.max(b.meanCost * 1.5, b.meanCost + 0.05)) return { wins: false, why: `costs more than 1.5x; ${summary}` };
	const eq = (x: number, y: number) => Math.abs(x - y) < 1e-9;
	if (a.meanChecks > b.meanChecks + 1e-9) return { wins: true, why: `passes more checks; ${summary}` };
	// Judge approvals are an opinion: with equal checks, demand a margin of 2 so one lucky run cannot decide.
	if (eq(a.meanChecks, b.meanChecks) && a.approvals >= b.approvals + 2) return { wins: true, why: `clearly more judge approvals; ${summary}` };
	if (eq(a.meanChecks, b.meanChecks) && a.approvals >= b.approvals && a.meanMusts <= b.meanMusts - 1) return { wins: true, why: `clearly fewer must-fix items; ${summary}` };
	return { wins: false, why: `not clearly better; ${summary}` };
}

function rates(reviews: ReviewSample[]) {
	const bad = reviews.filter((r) => r.target === "bad" && !r.error);
	const good = reviews.filter((r) => r.target === "good" && !r.error);
	return {
		caught: bad.filter((r) => r.verdict === "REQUEST CHANGES" || r.verdict === "NEEDS HUMAN").length,
		bad: bad.length,
		falseAlarms: good.filter((r) => r.verdict !== "APPROVE").length,
		good: good.length,
	};
}

/** Reviewer edit: must catch more real problems on the known-bad commit without more false alarms. */
export function judgeReviewerArm(arm: Pick<Arm, "reviews">, base: Pick<Arm, "reviews">): { wins: boolean; why: string } {
	const a = rates(arm.reviews);
	const b = rates(base.reviews);
	const summary = `edit: caught ${a.caught}/${a.bad}, false alarms ${a.falseAlarms}/${a.good} | baseline: caught ${b.caught}/${b.bad}, false alarms ${b.falseAlarms}/${b.good}`;
	if (a.bad < 2 || a.good < 2) return { wins: false, why: `too few valid reviews; ${summary}` };
	if (a.caught > b.caught && a.falseAlarms <= b.falseAlarms) return { wins: true, why: `catches more real problems; ${summary}` };
	return { wins: false, why: `not clearly better; ${summary}` };
}
