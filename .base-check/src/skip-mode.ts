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

/** The commands skip mode denied (no one asked) that still stand for the job. A command no grant could allow is left out: a yes would change nothing for it. */
export function crewDenied(job: Job): string[] {
	if (!asksNoOne(job)) return [];
	const never = new Set(job.steps.flatMap((s) => (s.ungrantable ?? []).map((u) => u.command)));
	return [...new Set((job.answers ?? []).flatMap((a) => (a.cause === "deny" && a.command !== undefined && job.deniedCommands?.includes(a.command) && !never.has(a.command) ? [a.command] : [])))];
}

/**
 * A yes that sends the worker again (ADR 0035): what skip mode denied is allowed for that round only, as a grant of a parked job is, and
 * is no longer denied. Without it the next round is told not to run those commands, and a [must] item that needs one stops the job
 * again and again on an approve that changes nothing. It is no precedent for later jobs: the person saw the note, not the command's park.
 */
export function allowCrewDenied(job: Job): void {
	const commands = crewDenied(job);
	if (!commands.length) return;
	job.deniedCommands = job.deniedCommands!.filter((c) => !commands.includes(c));
	job.grants = { role: "worker", round: job.round + 1, commands };
	for (const a of job.answers ?? []) {
		if (a.cause !== "deny" || a.command === undefined || !commands.includes(a.command)) continue;
		a.result = "failed";
		a.text += "; allowed by your approve";
	}
}

/** The note of a worker round that stops after skip mode denied its commands: why it stopped, and what a yes does. */
export function skipModeNote(job: Job, step: Step, held: string): string {
	const denied = crewDenied(job);
	if (job.pendingCommands?.length || !denied.length || mergeRoundMessage(job)) return held;
	const few = denied.slice(0, 3).map((c) => `\`${shownCommand(c).slice(0, 80)}\``).join(", ");
	return `${noCommitsNote(job, step)}; crew refused ${few}${denied.length > 3 ? ", ..." : ""} with no one asked, because both approvals are skipped: approve to allow ${denied.length === 1 ? "it" : "them"} for one more worker round, or reject`;
}
