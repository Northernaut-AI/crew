import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { reviewCount } from "../flow-steps.ts";
import { reviewVerdict } from "../prompts.ts";
import type { Job } from "../types.ts";
import type { ImproveRun } from "./types.ts";

/** Finished and approved by the final review: the only jobs improve learns from or replays. */
export function isFinished(job: Job): boolean {
	return (job.status === "done" || job.status === "awaiting_push_approval") && job.verdict === "APPROVE";
}

/** A finished job with a plan and a start commit: what a trial can run again (the run's own job, and replays). */
export function replayable(job: Job): boolean {
	return isFinished(job) && job.steps.some((s) => s.role === "planner" && s.status === "done") && job.steps.some((s) => s.role === "worker" && s.headBefore);
}

/** Review rounds from which a job counts as hard (#187). */
export const MANY_ROUNDS = 3;

/** A failed job, or one with MANY_ROUNDS review rounds or more: the coach reads it for edits, but it is never a trial or a replay (#187). */
export function isLesson(job: Job): boolean {
	return job.status === "failed" || job.status === "over_budget" || reviewCount(job) >= MANY_ROUNDS;
}

/** Commit after the first worker round that the reviewer rejected (a commit with real problems). */
export function knownBad(job: Job): string | undefined {
	return job.steps.find((s) => s.role === "worker" && s.headAfter && job.steps.some((r) => r.role === "reviewer" && r.round === s.round && reviewVerdict(r.output ?? "") === "REQUEST CHANGES"))?.headAfter;
}

/** The commit the final review approved. */
export function knownGood(job: Job): string | undefined {
	return job.verdict === "APPROVE" ? job.reviewedSha : undefined;
}

export function judgePrompt(task: string, baseSha: string): string {
	return [
		"You are the JUDGE for an improve trial. You did not write this change. Your skills are fixed for every trial.",
		`Use the reviewer skill. Review git diff ${baseSha}...HEAD in this folder. Do not edit files. You may rerun tests.`,
		`Task it should satisfy: ${task}`,
		"Your report MUST contain exactly one line starting with 'Verdict:' followed by APPROVE, REQUEST CHANGES or NEEDS HUMAN.",
	].join("\n");
}

export function listSkillFiles(piRepo: string): string[] {
	const root = join(piRepo, "skills");
	if (!existsSync(root)) return [];
	return readdirSync(root, { withFileTypes: true })
		.filter((d) => d.isDirectory() && existsSync(join(root, d.name, "SKILL.md")))
		.map((d) => `skills/${d.name}/SKILL.md`);
}

/** Everything spent: coach + every trial run + every replay run. */
export function totalCost(run: ImproveRun): number {
	const arms = run.arms.reduce((a, arm) => a + arm.samples.reduce((x, s) => x + s.cost, 0) + arm.reviews.reduce((x, r) => x + r.cost, 0), 0);
	const replay = run.replay.reduce((a, r) => a + r.cost, 0);
	return Math.round((run.coachCost + run.failedStepCost + arms + replay) * 10_000) / 10_000;
}
