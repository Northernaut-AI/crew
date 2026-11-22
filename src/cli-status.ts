import { shownCommand } from "./engines/durable-gate.ts";
import { asksHash } from "./flow-asks.ts";
import { fallbackNotes } from "./flow-fallback.ts";
import { issuesLine } from "./issues.ts";
import { printable } from "./cli-args.ts";
import type { Job } from "./types.ts";

const NEXT: Partial<Record<Job["status"], string>> = {
	awaiting_plan_approval: "read the plan (crew log <job> planner), then: crew approve <job>",
	awaiting_push_approval: "check the review (crew log <job> reviewer), then: crew approve <job>",
	needs_human: "read the note and crew log <job>; crew approve <job> goes on as the note says (the last review to the worker, a worker resolves a base-branch conflict), or fix it by hand first and approve to review your change; or crew reject <job>",
	failed: "see the note; fix the cause, then crew resume <job>",
	over_budget: "continue with a higher cap: crew resume <job> --cost-cap <usd or unlimited> (not for CI jobs), or crew reject <job>",
	proposal: "Tier 2: read the proposal (CI: ci.proposal in the job file; else the plan, crew log <job> planner); a human makes the change. A board job: crew approve <job> shows the comment, crew approve <job> --post posts it on the issue under your gh login and ends the job, crew reject <job> drops it; else copy it by hand. Auto-pick leaves the issue either way: start it by hand",
	ready: "hand-off written: crew publish --handoff <dir> --repo <path> pushes it and opens the draft PR",
};

const CI_PUSH_NEXT = "check the review (crew log <job> reviewer), then: crew approve <job>  (plain git push and a draft PR)";

/** The answers `crew status` shows: the last 5, and every deny without you not undone, for its undo id (#221). */
export const shownAnswers = (job: Pick<Job, "answers">): NonNullable<Job["answers"]> => (job.answers ?? []).filter((a, i, all) => i >= all.length - 5 || (a.cause === "deny" && a.result !== "failed"));

export function summary(job: Job): string {
	const next = job.ci && job.status === "awaiting_push_approval" ? CI_PUSH_NEXT : NEXT[job.status];
	const issues = issuesLine(job);
	const lines = [
		`${job.id}  ${job.status}  round ${job.round}  $${job.costTotal.toFixed(2)}/${job.costCap}  ${job.repo}`,
		`  task: ${job.task}`,
		...(job.note ? [`  note: ${job.note}`] : []),
		...(job.gateWarning && !["done", "cancelled"].includes(job.status) ? [`  warning: ${job.gateWarning}`] : []),
		...fallbackNotes(job).map((n) => `  fallback: ${n}`),
		...(job.repoCommands?.length ? [`  repo scripts: ${job.repoCommands.join(", ")}  (exact grants, where this job has an allowed list)`] : []),
		...shownAnswers(job).map((a) => `  answered without you (${a.kind}${a.result ? `, ${a.result}` : ""}): ${a.text}`),
		...(job.status === "needs_human" && job.pendingCommands?.length ? [...job.pendingCommands.map((p) => `  waits on: ${p.why ? `[${p.why}, cannot be granted] ` : ""}${shownCommand(p.command)}${p.rule ? `  (rule: ${p.rule})` : ""}`), `  asks: ${asksHash(job)}  (crew approve ${job.id} --asks ${asksHash(job)})`] : []),
		...(job.prUrl ? [`  PR: ${job.prUrl}`] : []),
		...(job.autoMerge?.result ? [`  auto merge: ${printable(job.autoMerge.result)}`] : []),
		...(issues ? [`  ${issues}`] : []),
		...(next ? [`  next: ${next.replaceAll("<job>", job.id)}`] : []),
	];
	return lines.join("\n");
}
