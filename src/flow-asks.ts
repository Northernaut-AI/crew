import { createHash } from "node:crypto";
import { afterSyncStop, mergeRoundMessage, unfinishedMerge } from "./base-sync.ts";
import { hasJevKey } from "./engine.ts";
import { shownCommand } from "./engines/durable-gate.ts";
import { afterHuman, commitHandEdits } from "./flow-steps.ts";
import { withJobLock } from "./job-lock.ts";
import type { Store } from "./store.ts";
import type { Actions, Job, PendingCommand, Step } from "./types.ts";

/**
 * Park and ask (#101, ADR 0013). A crew step has no UI, so the permission gate refuses what it would ask a person. A command it
 * refused only for want of a Jev answer parks the job at needs_human when its worker or reviewer step ends, before the next paid
 * step. `crew approve` grants exactly those commands, once, to the same role's next step; `crew reject` denies them. Nothing else
 * the gate refuses is grantable (src/engines/durable-gate.ts grantableAsk). CI jobs never park: they have their own allowed
 * list and no person.
 */

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const them = (n: number) => (n === 1 ? "it" : "them");

/** `lines` between fences that none of them can close: one backtick longer than the longest run in them. */
export function fenced(lines: string[]): string[] {
	const longest = Math.max(2, ...lines.flatMap((l) => [...l.matchAll(/`+/g)].map((m) => m[0].length)));
	const fence = "`".repeat(longest + 1);
	return [fence, ...lines, fence];
}

/** What a grant allows beyond the command, said on every screen that grants (the gate's plain-words rule, ADR 0013). */
export const GRANT_RISK = "It also allows the same command followed by more plain words; it runs code in this repo that the worker may have changed, with your login and network.";
/** For a board or fix job: its task is other people's text, or its branch other people's code. */
export const OTHERS_RISK = "This job works from other people's text or code (a GitHub issue or someone's PR): that text may have led the worker to this command, and that code is what it runs.";
const actsForOthers = (job: Job) => job.issue !== undefined || !!job.pushTo;

/** A parked job's note: the exact commands, one per line in a fence, and what approve and reject do with them. */
export function parkNote(job: Job, pending: PendingCommand[]): string {
	const { role, round } = pending[0];
	const reasons = [...new Set(pending.map((p) => p.reason))].join("; ");
	const n = pending.length;
	return [
		`the permission gate could not check ${plural(n, "command")} of the ${role} (round ${round}) and refused ${them(n)} (${reasons}):`,
		...fenced(pending.map((p) => shownCommand(p.command))),
		`Approve allows exactly ${n === 1 ? "this command" : "these commands"} for one more ${role} step, which runs now. ${GRANT_RISK}${actsForOthers(job) ? ` ${OTHERS_RISK}` : ""} Reject denies ${them(n)}, and later steps are told not to run ${them(n)}`,
	].join("\n");
}

/**
 * Parks the job on what `step` asked: its note, after `before` (a note the step already left), or undefined. Never a CI job, a
 * command a person denied, or one this very step was granted.
 */
export function parkOn(job: Job, step: Step, before?: string): string | undefined {
	if (job.ci) return undefined;
	const asks = (step.asks ?? []).filter((a) => !job.deniedCommands?.includes(a.command) && !step.granted?.includes(a.command));
	if (!asks.length) return undefined;
	job.pendingCommands = asks.map((a) => ({ ...a, role: step.role, round: step.round }));
	return [before, parkNote(job, job.pendingCommands)].filter(Boolean).join("; ");
}

/**
 * Why a worker round stops: a base-branch merge stop first (a person handles it anyway), then a park, then `held` (no commits, #68).
 * A parked round that made commits keeps its result in `headAfter`, as a round that goes on to the review does.
 */
export function workerStop(job: Job, step: Step, held: string | undefined, head: string, advanced: boolean): string | undefined {
	if (held && mergeRoundMessage(job)) return held;
	const parked = parkOn(job, step);
	if (parked && advanced) step.headAfter = head;
	return parked ?? held;
}

/** A short hash of what a parked job waits on, as the panel showed it: `crew approve --asks` refuses when it changed (#101). */
export const asksHash = (job: Job): string => (job.pendingCommands?.length ? createHash("sha256").update(JSON.stringify(job.pendingCommands.map((p) => [p.role, p.round, p.command]))).digest("hex").slice(0, 12) : "");
const ASKS_HASH = /^[0-9a-f]{12}$/;

/** The panel's `asks` as CLI arguments: `--asks <hash>`, or none. Anything else is refused. */
export function asksArgs(value: unknown): string[] {
	if (value === undefined) return [];
	if (typeof value !== "string" || !ASKS_HASH.test(value)) throw new Error("asks must be the 12-character hash of the commands the page showed");
	return ["--asks", value];
}

/** Checked before `crew approve` changes anything: the commands a person approves are the ones they saw. */
export function checkAsks(job: Job, asks: string | undefined): void {
	if (asks !== undefined && asks !== asksHash(job)) throw new Error(`Job ${job.id}: the commands it waits on changed since you looked (or it waits on none); look again before you approve`);
}

/**
 * `crew approve` from needs_human: where the job goes on, or undefined when it stays (a merge in the tree with conflicts). A parked
 * job commits what a person changed by hand, then runs the refused role again with its grant; any other goes on as `afterHuman` says.
 */
export async function fromHuman(actions: Actions, job: Job, save: () => void): Promise<"working" | "reviewing" | undefined> {
	if (await unfinishedMerge(actions, job, save)) return undefined; // never commit a merge's conflict markers
	let to: "working" | "reviewing";
	if (job.pendingCommands?.length) {
		await commitHandEdits(actions, job);
		to = grantAsked(job);
	} else to = await afterHuman(actions, job);
	job.round += 1;
	job.verdict = job.reviewedSha = undefined;
	delete job.testFixes;
	return afterSyncStop(actions, job, to);
}

/** The pending commands become the grant of the same role's step in the next round, which approve starts. */
function grantAsked(job: Job): "working" | "reviewing" {
	const pending = job.pendingCommands ?? [];
	job.grants = { role: pending[0].role, round: job.round + 1, commands: pending.map((p) => p.command) };
	delete job.pendingCommands;
	return job.grants.role === "worker" ? "working" : "reviewing";
}

/** Waits on refused commands at needs_human. */
export const isParked = (job: Job): boolean => job.status === "needs_human" && !!job.pendingCommands?.length;

/**
 * `crew reject` of a parked job, under its lock: the commands are denied for the rest of the job, and the person's reason goes to
 * later prompts. It stays at needs_human and no step runs; approve goes on without them. Undefined when the job is not parked
 * (any more): then reject cancels it, as for any other job.
 */
export const rejectParked = (store: Store, id: string, reason?: string): Promise<Job | undefined> =>
	withJobLock(store.dir, id, async () => {
		const job = store.load(id);
		if (!isParked(job)) return undefined;
		const commands = job.pendingCommands!.map((p) => p.command);
		const n = commands.length;
		job.deniedCommands = [...new Set([...(job.deniedCommands ?? []), ...commands])];
		if (reason) job.denyReasons = [...new Set([...(job.denyReasons ?? []), reason])];
		delete job.pendingCommands;
		job.note = [`a person denied ${plural(n, "command")}${reason ? ` (${reason})` : ""}:`, ...fenced(commands.map(shownCommand)), `Approve to go on without ${them(n)} (the next steps are told not to run ${them(n)}), or reject again to cancel the job`].join("\n");
		store.save(job);
		return job;
	});

/** A job that leaves needs_human waits on nothing, and a cancelled or done job keeps no grant. */
export function tidyAsks(job: Job): void {
	if (job.status !== "needs_human") delete job.pendingCommands;
	if (job.status === "cancelled" || job.status === "done") delete job.grants;
}

/** What `step`'s request adds to the allowed list: its job's grant, for that role and round only. Never in CI. */
export const grantedTo = (job: Job, step: Pick<Step, "role" | "round">): string[] => (!job.ci && job.grants?.role === step.role && job.grants.round === step.round ? job.grants.commands : []);

/** When a step finished: the grant was for the next step only. The step it was for keeps it, for the record. */
export function endGrant(job: Job, step: Step): void {
	if (!job.grants) return;
	const granted = grantedTo(job, step);
	if (granted.length) step.granted = granted;
	delete job.grants;
}

/**
 * #69, once, at a job's first step (when its sandbox settings, and so its allowed list, are known): every command the gate cannot
 * check will park the job. With Pi, when Jev has no key and no allowed list applies. With an engine whose gate never asks Jev
 * (`asksJev` false: DurableEngine), always. A warning, not a stop; never for CI or a run with no gate. Kept in `gateWarning`, which
 * `crew status` and the job page show at every stop.
 */
export function warnUnchecked(job: Job, allowed: string[] | undefined, asksJev = true, jevKey = hasJevKey()): void {
	if (job.ci || job.plain || job.gateWarning) return;
	if (!asksJev) job.gateWarning = "this engine's permission gate never asks Jev: every command it cannot check and that is not on this job's allowed list will park the job at needs_human for you to approve or reject";
	else if (!jevKey && !allowed?.length) job.gateWarning = "the permission gate has no Jev key (TYPESAFE_API_KEY, or a Typesafe login in Pi) and no allowed list applies to this job: every command it cannot check will park the job at needs_human for you to approve or reject";
}
