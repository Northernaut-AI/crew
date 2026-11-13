/**
 * Skip mode (ADR 0034): a job that skips both the plan and the push approval asks no person about a command. The gate's own checks,
 * your earlier answers and the judge run first; a command none of them allowed is denied for the rest of the job, as a person's reject
 * is, logged in the job's answers, and the job goes on without it. A list mode job keeps its own asks (ADR 0029).
 */
import { mergeRoundMessage } from "./base-sync.ts";
import { shownCommand } from "./engines/durable-gate.ts";
import { toReview, workerAgain } from "./flow-auto.ts";
import { skipsPlan, skipsPush } from "./flow-steps.ts";
import { noCommitsNote } from "./flow-stops.ts";
import type { Actions, Job, Step } from "./types.ts";

/** Both approvals are skipped, so no command reaches a person: never a CI job (it has no person to ask) or a list mode job. */
export const asksNoOne = (job: Job): boolean => !job.ci && !job.askOnly && skipsPlan(job) && skipsPush(job);

/**
 * After the judge, for a step that parked on commands (`pendingCommands`): in skip mode they are denied, and the job goes on. A worker
 * round with a commit goes to the review; one with none gets one more worker round (`workerAgain`), else it stops for its own reason
 * (`skipModeNote`). A reviewer's verdict stands. True: the job goes on. Never a base-branch merge round: a person handles that one.
 */
export async function skipModeGoOn(actions: Actions, home: string, job: Job, step: Step, held: string, head: string, advanced: boolean, save: () => void): Promise<boolean> {
	const pending = job.pendingCommands ?? [];
	if (!pending.length || !asksNoOne(job) || (step.role === "worker" && mergeRoundMessage(job))) return false;
	const commands = pending.map((p) => p.command);
	job.deniedCommands = [...new Set([...(job.deniedCommands ?? []), ...commands])];
	delete job.pendingCommands;
	step.skipDenied = commands;
	const time = new Date().toISOString();
	for (const command of commands) (job.answers ??= []).push({ kind: "auto", cause: "deny", command, round: step.round, time, result: "worked", text: `refused, no person asked (both approvals are skipped): ${shownCommand(command).slice(0, 300)}` });
	save();
	if (step.role !== "worker") return true;
	return advanced ? toReview(job, step, head, save) : workerAgain(actions, home, job, step, held, head, advanced, save);
}

/** The note of a worker round that stops after skip mode denied its commands: why it stopped, not a question no one is asked. */
export function skipModeNote(job: Job, step: Step, held: string): string {
	const denied = step.skipDenied ?? [];
	if (job.pendingCommands?.length || !denied.length) return held;
	const few = denied.slice(0, 3).map((c) => `\`${shownCommand(c).slice(0, 80)}\``).join(", ");
	return `${noCommitsNote(job, step)}; crew refused ${few}${denied.length > 3 ? ", ..." : ""} with no one asked, because both approvals are skipped: approve for one more worker round, or reject`;
}
