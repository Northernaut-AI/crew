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

/** Statuses of a job whose step may still run: not yet a lesson. */
const RUNNING: Job["status"][] = ["planning", "reproducing", "working", "reviewing", "pushing"];

/** A failed job, or one with MANY_ROUNDS review rounds or more, that no step runs: the coach reads it for edits, but it is never a trial or a replay (#187). */
export function isLesson(job: Job): boolean {
	return !RUNNING.includes(job.status) && (job.status === "failed" || job.status === "over_budget" || reviewCount(job) >= MANY_ROUNDS);
}

/** Failed or many-round jobs the coach reads besides the run's own job (#187). */
export const LESSON_JOBS = 3;

/** The latest LESSON_JOBS lessons of `jobs` (in `createdAt` order), the run's own job left out. */
export function pickLessons(jobs: Job[], self: string): Job[] {
	return jobs.filter((j) => j.id !== self && isLesson(j)).slice(-LESSON_JOBS);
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

/** The message of the commit that holds the winners. */
export function commitMessage(run: ImproveRun, job: Job): string {
	const lines = run.arms.map((a) => `${a.label}: ${a.why}`);
	return [
		`improve: ${run.winners.length} skill edit(s) learned from crew job ${job.id}`,
		"",
		...run.winners.map((i) => `- ${run.candidates[i].file}: ${run.candidates[i].reason}`),
		"",
		`Objective checks: ${run.checks.map((c) => c.name).join("; ") || "none"}`,
		`Each arm: ${[...new Set(run.arms.map((a) => a.samples.length || a.reviews.length / 2))].join(" or ")} runs on the same task, graded by checks and one fixed judge.`,
		...lines,
		...(run.replay.length ? ["", "Replay on other jobs:", ...run.replay.map((r) => `${r.jobId} edit ${r.edit + 1}: baseline ${r.baseline ?? "-"}, with edit ${r.withEdit ?? "-"}${r.worse ? " (worse)" : ""}`)] : []),
		"",
		`crew improve run ${run.id}, total $${run.costTotal.toFixed(2)}`,
	].join("\n");
}
