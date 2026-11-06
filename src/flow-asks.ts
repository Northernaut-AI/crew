import { mergeRoundMessage } from "./base-sync.ts";
import { hasJevKey } from "./engine.ts";
import { withJobLock } from "./job-lock.ts";
import type { Store } from "./store.ts";
import type { Job, PendingCommand, Step } from "./types.ts";

/**
 * Park and ask (#101, ADR 0013). A crew step has no UI, so the permission gate refuses what it would ask a person. A command it
 * refused only for want of a Jev answer parks the job at needs_human when its worker or reviewer step ends, before the next paid
 * step. `crew approve` grants exactly those commands, once, to the same role's next step; `crew reject` denies them. Nothing else
 * the gate refuses is grantable (src/engines/durable-gate.ts grantableAsk). CI jobs never park: they have their own allowed
 * list and no person.
 */

const quoted = (commands: string[]) => commands.map((c) => `\`${c}\``).join(", ");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const them = (n: number) => (n === 1 ? "it" : "them");

/** A parked job's note: the exact commands, and what approve and reject do with them. */
export function parkNote(pending: PendingCommand[]): string {
	const { role, round } = pending[0];
	const reasons = [...new Set(pending.map((p) => p.reason))].join("; ");
	const n = pending.length;
	return `the permission gate could not check ${plural(n, "command")} of the ${role} (round ${round}) and refused ${them(n)} (${reasons}): ${quoted(pending.map((p) => p.command))}. Approve allows exactly ${n === 1 ? "this command" : "these commands"} for one more ${role} step, which runs now; reject denies ${them(n)}, and later steps are told not to run ${them(n)}`;
}

/** Parks the job on what `step` asked (its note), or undefined. Never a CI job, a command a person denied, or one this very step was granted. */
export function parkOn(job: Job, step: Step): string | undefined {
	if (job.ci) return undefined;
	const asks = (step.asks ?? []).filter((a) => !job.deniedCommands?.includes(a.command) && !step.granted?.includes(a.command));
	if (!asks.length) return undefined;
	job.pendingCommands = asks.map((a) => ({ ...a, role: step.role, round: step.round }));
	return parkNote(job.pendingCommands);
}

/** Why a worker round stops: a base-branch merge stop first (a person handles it anyway), then a park, then `held` (no commits, #68). */
export const workerStop = (job: Job, step: Step, held: string | undefined): string | undefined => (held && mergeRoundMessage(job) ? held : (parkOn(job, step) ?? held));

/** `crew approve` of a parked job: the pending commands become the grant of the same role's step in the next round, which approve starts. */
export function grantAsked(job: Job): "working" | "reviewing" {
	const pending = job.pendingCommands ?? [];
	if (!pending.length) throw new Error(`Job ${job.id} waits on no refused command`);
	job.grants = { role: pending[0].role, round: job.round + 1, commands: pending.map((p) => p.command) };
	delete job.pendingCommands;
	return job.grants.role === "worker" ? "working" : "reviewing";
}

/** `crew reject` of a parked job: the commands are denied for the rest of the job. It stays at needs_human; approve goes on without them. */
function denyAsked(job: Job, reason?: string): Job {
	const commands = (job.pendingCommands ?? []).map((p) => p.command);
	if (!commands.length) return job;
	job.deniedCommands = [...new Set([...(job.deniedCommands ?? []), ...commands])];
	delete job.pendingCommands;
	const n = commands.length;
	job.note = `a person denied ${plural(n, "command")}${reason ? ` (${reason})` : ""}: ${quoted(commands)}. Approve to go on without ${them(n)} (the next steps are told not to run ${them(n)}), or reject again to cancel the job`;
	return job;
}

/** `crew reject` of a parked job, under its lock: the commands are denied, and no step runs (the person approves to go on). */
export const rejectParked = (store: Store, id: string, reason?: string): Promise<Job> =>
	withJobLock(store.dir, id, async () => {
		const job = denyAsked(store.load(id), reason);
		store.save(job);
		return job;
	});

/** What `step`'s request adds to the allowed list: its job's grant, for that role and round only. Never in CI. */
export const grantedTo = (job: Job, step: Pick<Step, "role" | "round">): string[] => (!job.ci && job.grants?.role === step.role && job.grants.round === step.round ? job.grants.commands : []);

/** When a step ends, success or not: the grant was for the next step only. The step keeps what it was granted, for the record. */
export function endGrant(job: Job, step: Step): boolean {
	if (!job.grants) return false;
	const granted = grantedTo(job, step);
	if (granted.length) step.granted = granted;
	delete job.grants;
	return true;
}

/**
 * #69: at the start of a job that is not CI, when the gate has no Jev key and no allowed list applies, every command the gate cannot
 * check will park the job. Said once, in the note (and again at the plan approval). A warning, not a stop. Not for a run with no gate.
 */
export function warnUnchecked(job: Job, allowed: string[] | undefined, jevKey = hasJevKey()): void {
	if (job.ci || job.plain || jevKey || allowed?.length) return;
	job.gateWarning = job.note = "the permission gate has no Jev key (TYPESAFE_API_KEY, or a Typesafe login in Pi) and no allowed list applies to this job: every command it cannot check will park the job at needs_human for you to approve or reject";
}
