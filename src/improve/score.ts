import type { Arm, Edit, ReviewSample, Sample } from "./types.ts";

/** Runs per arm for an edit larger than SMALL_EDIT_CHARS. */
export const SAMPLES = 3;
/** Runs per arm for a small edit (#187): a small edit has a small effect, so it needs more runs to show. Merge and cut gets it too. */
export const SMALL_EDIT_SAMPLES = 5;
/** An edit is small when neither its `find` nor its `replace` is longer than this. */
export const SMALL_EDIT_CHARS = 300;

/** SMALL_EDIT_SAMPLES for a small edit or a merge and cut (`compact`, at any size), else SAMPLES. */
export function samplesFor(edit: Edit, compact = false): number {
	return compact || Math.max(edit.find.length, edit.replace.length) <= SMALL_EDIT_CHARS ? SMALL_EDIT_SAMPLES : SAMPLES;
}

/**
 * Scoring. An edit wins only when it is clearly better on at least one measure AND not worse on any
 * other, across repeated samples, and no single sample is clearly worse than the baseline's worst.
 *
 *   clearly better = +1 objective check on average, or +countMargin(n) judge approvals, or -1 must-fix item on average
 *   not worse      = checks, approvals and must-fix items each no worse than the baseline
 *
 * Merge and cut (#187, ADR 0026): a shorter version only has to be not worse (`notWorse`).
 * "Not worse" compares rates, not counts: failed runs leave the arms with different numbers of valid runs (#187 re-review).
 */

/** The must-fix lines of a review. */
export function mustLines(review: string): string[] {
	return review.split(/\r?\n/).filter((l) => /\[must\]/i.test(l) || /^\s*(\d+\.|-)\s*\*{0,2}must\b/i.test(l));
}

export function countMusts(review: string): number {
	return mustLines(review).length;
}

/**
 * How many more approvals (or catches) out of `n` runs count as clearly better (#187, ADR 0026): 2 for up to 3 runs, 3 for 4 or 5.
 * With no real effect, +2 of 3 wins at most 10.9% of the time; +2 of 5 would win 17.2%, +3 of 5 wins 5.5%.
 */
export function countMargin(n: number): number {
	return Math.max(2, Math.ceil((n + 1) / 2));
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

/** Worker or planner edit vs its baseline. `notWorse`: merge and cut, kept when it passes every not-worse rule. */
export function judgeWorkerArm(arm: Pick<Arm, "samples">, base: Pick<Arm, "samples">, notWorse = false): { wins: boolean; why: string } {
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
	if (a.approvals * b.valid < b.approvals * a.valid) return no("fewer judge approvals (rate)");
	if (a.meanMusts > b.meanMusts + EPS) return no("more must-fix items");
	if (a.maxMusts > b.maxMusts + 1) return no("one sample was clearly worse on must-fix items");
	if (a.meanCost > Math.max(b.meanCost * 1.5, b.meanCost + 0.05)) return no("costs more than 1.5x");
	if (notWorse) return { wins: true, why: `shorter and no worse on any measure; ${summary}` };
	// clearly better on at least one
	if (a.meanChecks >= b.meanChecks + 1 - EPS) return { wins: true, why: `passes at least one more check, no worse elsewhere; ${summary}` };
	if (a.approvals >= b.approvals + countMargin(base.samples.length)) return { wins: true, why: `clearly more judge approvals, no worse elsewhere; ${summary}` };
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

/** Reviewer edit: must catch the known-bad commit countMargin(N) more times out of N, with no more false alarms. `notWorse`: merge and cut. */
export function judgeReviewerArm(arm: Pick<Arm, "reviews">, base: Pick<Arm, "reviews">, notWorse = false): { wins: boolean; why: string } {
	const a = reviewRates(arm.reviews);
	const b = reviewRates(base.reviews);
	const summary = `edit: caught ${a.caught}/${a.bad}, false alarms ${a.falseAlarms}/${a.good} | baseline: caught ${b.caught}/${b.bad}, false alarms ${b.falseAlarms}/${b.good}`;
	if (b.bad < 2 || b.good < 2) return { wins: false, why: `baseline has too few valid reviews to compare against; ${summary}` };
	if (a.bad < 2 || a.good < 2 || a.errors > b.errors) return { wins: false, why: `too few valid reviews; ${summary}` };
	if (a.falseAlarms * b.good > b.falseAlarms * a.good) return { wins: false, why: `more false alarms on the good commit (rate); ${summary}` };
	if (notWorse) return a.caught * b.bad >= b.caught * a.bad ? { wins: true, why: `shorter and catches the real problems no less often; ${summary}` } : { wins: false, why: `catches the real problems less often; ${summary}` };
	if (a.caught >= b.caught + countMargin(base.reviews.filter((r) => r.target === "bad").length)) return { wins: true, why: `catches the real problems clearly more often; ${summary}` };
	return { wins: false, why: `not clearly better; ${summary}` };
}
