import type { Job } from "./types.ts";

/** Role prompts. They reuse the shared northernaut-pi skills; no new rules here. */
export function plannerPrompt(job: Job): string {
	return [
		`You are the PLANNER in a crew job (${job.id}). Use the planner skill: read its SKILL.md and follow it.`,
		`Repository: ${job.repo}. Read its AGENTS.md, risk-map.yml and product-pack.yml if they exist; otherwise use the global house rules.`,
		"You are read-only: do not edit files or run commands that change anything.",
		"End with the planner skill's plan template. Do not ask questions unless the task is truly ambiguous; then list at most 3 and still give your best plan.",
		"",
		`Task: ${job.task}`,
	].join("\n");
}

export function workerPrompt(job: Job, plan: string, feedback?: string): string {
	return [
		`You are the WORKER in crew job ${job.id}, round ${job.round}.`,
		`Work only on git branch ${job.branch} in ${job.repo} (it is already checked out). Commit your changes there with clear messages.`,
		"Never push, merge, deploy or delete branches: the crew does that after a human approves.",
		"Use the matching skill for the work (fixer, writer, researcher...). Tests first where code changes. Run the tests before you finish.",
		"End with: files changed, commands run, test results, what is still open.",
		"",
		"Approved plan:",
		plan,
		...(feedback ? ["", "Reviewer feedback to address (fix every Must item):", feedback] : []),
	].join("\n");
}

export function reviewerPrompt(job: Job): string {
	return [
		`You are the REVIEWER in crew job ${job.id}, round ${job.round}. You did not write this change.`,
		`Use the reviewer skill: read its SKILL.md and follow it. Review git diff main...${job.branch} in ${job.repo}.`,
		"Do not edit files. You may rerun tests.",
		`Task it should satisfy: ${job.task}`,
		"Your report MUST contain exactly one line starting with 'Verdict:' followed by APPROVE, REQUEST CHANGES or NEEDS HUMAN.",
	].join("\n");
}

export const RESUME_PROMPT =
	"You were interrupted. Continue exactly where you left off, finish the step, and end with the same report format you were asked for.";

export function parseVerdict(text: string): "APPROVE" | "REQUEST CHANGES" | "NEEDS HUMAN" | undefined {
	const line = text.split(/\r?\n/).find((l) => /^\W*verdict\W*:/i.test(l));
	if (!line) return undefined;
	const v = line.toUpperCase();
	if (v.includes("REQUEST CHANGES")) return "REQUEST CHANGES";
	if (v.includes("NEEDS HUMAN")) return "NEEDS HUMAN";
	if (v.includes("APPROVE")) return "APPROVE";
	return undefined;
}
