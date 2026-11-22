import { createHash } from "node:crypto";
import { dirname } from "node:path";
import { afterSyncStop, conflictFixMerge, mergeRoundMessage, unfinishedMerge } from "./base-sync.ts";
import { defaultPiCommand } from "./engine.ts";
import { hasJevKey, hasWrapper, knownJevKey } from "./engines/jev.ts";
import { shownCommand } from "./engines/durable-gate.ts";
import { recordDecisions } from "./decisions.ts";
import { personAnswered } from "./flow-auto.ts";
import { refuseUnlisted } from "./list-mode.ts";
import { allowCrewDenied } from "./skip-mode.ts";
import { afterHuman, commitHandEdits } from "./flow-steps.ts";
import { strayCopyNote } from "./stray-copy.ts";
import { freedPaths } from "./tier2-lift.ts";
import { personEvent } from "./job-events.ts";
import { withJobLock } from "./job-lock.ts";
import { fromOthersIssue, type Store } from "./store.ts";
import type { Actions, Job, PendingCommand, Step } from "./types.ts";

/**
 * Park and ask (#101, ADR 0014). A crew step has no UI, so the permission gate refuses what it would ask a person. A command it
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

/** What a grant allows and what it runs, said on every screen that grants (exact grants, CREW_GRANTED_COMMANDS, ADR 0014). */
export const GRANT_RISK = "The gate allows no extra words after a granted command. A granted command runs code in this repo that the worker may have changed, with your login and network.";
/** For a board or fix job: its task is other people's text, or its branch other people's code. */
export const OTHERS_RISK = "This job works from other people's text or code (a GitHub issue or someone's PR): that text may have led the worker to this command, and that code is what it runs.";
const actsForOthers = (job: Job) => fromOthersIssue(job) || !!job.pushTo;

/** A command as a line of a note: shown with every character (shownCommand). Only one too long to grant is cut (the job file has it whole); a grantable one is always shown in full. */
const noteLine = (command: string, why?: string) => (why === "too long" ? `${shownCommand(command.slice(0, 300))} ... (cut)` : shownCommand(command));

/**
 * The step's asks the gate refuses before any grant (`refused`) become ungrantable, `environment reader`: no approve can allow them. The
 * others that still read the environment (`reads`: `bash -c env`, `node -p process.env`) stay grantable, marked `secrets` (review N4).
 */
export function markEnvReaders(step: Step, refused: (command: string) => boolean, reads: (command: string) => boolean = () => false): void {
	const readers = (step.asks ?? []).filter((a) => refused(a.command));
	for (const a of step.asks ?? []) if (!readers.includes(a) && reads(a.command)) a.secrets = true;
	if (!readers.length) return;
	step.asks = step.asks!.filter((a) => !readers.includes(a));
	if (!step.asks.length) delete step.asks;
	step.ungrantable = [...(step.ungrantable ?? []), ...readers.map((a) => ({ ...a, why: "environment reader" as const }))];
}
const SECRETS_NOTE = "These may print secrets: they read the environment, and approve lets them print what the step's environment holds (keys and tokens crew did not remove)";
const ENV_READER_TODO = "The gate refuses a command that reads the environment before any grant, so approve cannot allow it: reject to deny it, or do that part by hand without printing a secret, then approve to go on without it";

/**
 * A parked job's note: the exact commands, one per line in a fence, and what approve and reject do with them. The ones no grant can
 * allow (`why`) come in their own list, each with its reason: the person runs them, then approves to go on without them.
 */
export function parkNote(job: Job, pending: PendingCommand[]): string {
	const { role, round } = pending[0];
	const reasons = [...new Set(pending.map((p) => p.reason))].join("; ");
	const n = pending.length;
	const grantable = pending.filter((p) => !p.why);
	const readers = pending.filter((p) => p.why === "environment reader");
	const ungrantable = pending.filter((p) => p.why && p.why !== "environment reader");
	const g = grantable.length;
	return [
		`the permission gate could not check ${plural(n, "command")} of the ${role} (round ${round}) and refused ${them(n)} (${reasons}):`,
		...(grantable.some((p) => p.secrets) ? [`${SECRETS_NOTE}:`, ...fenced(grantable.filter((p) => p.secrets).map((p) => noteLine(p.command)))] : []),
		...(g ? [...fenced(grantable.map((p) => noteLine(p.command))), `Approve allows exactly ${g === 1 ? "this command" : "these commands"} for one more ${role} step, which runs now. ${GRANT_RISK}${actsForOthers(job) ? ` ${OTHERS_RISK}` : ""} Later jobs of this repo may run ${g === 1 ? "it" : "them"} too, unless you approve with --once (Only this job in the panel).`] : []),
		...(pending.some((p) => p.rejectedBefore) ? [`You rejected ${pending.filter((p) => p.rejectedBefore).map((p) => shownCommand(p.command).slice(0, 120)).join(", ")} before in this repo: approve allows ${pending.filter((p) => p.rejectedBefore).length === 1 ? "it" : "them"} now and replaces that answer.`] : []),
		...(ungrantable.length ? [`Refused, cannot be granted: run ${ungrantable.length === 1 ? "it" : "each"} yourself, then approve to go on without ${them(ungrantable.length)}${g ? "" : ` (approve goes on from where the job stopped; it does not run the ${role} again)`}:`, ...fenced(ungrantable.map((p) => `[${p.why}] ${noteLine(p.command, p.why)}`))] : []),
		...(readers.length ? [`${ENV_READER_TODO}${g || ungrantable.length ? "" : ` (approve goes on from where the job stopped; it does not run the ${role} again)`}:`, ...fenced(readers.map((p) => `[environment reader] ${noteLine(p.command)}`))] : []),
		`Reject denies ${them(n)}, and later steps are told not to run ${them(n)}`,
	].join("\n");
}

/**
 * Parks the job on what `step` asked, grantable or not: its note, after `before` (a note the step already left), or undefined. Never a
 * CI job, a command a person denied or went on without, or one this very step was granted: no re-park loop. Commands the person rejected
 * in this repo before (#180, `job.precedents`) are denied without asking when the step asked only those ("rejected before by you" in
 * the job's answers); in a park for other commands they are asked again, marked `rejectedBefore`, so the person can replace that answer.
 */
export function parkOn(job: Job, step: Step, before?: string): string | undefined {
	if (job.ci) return undefined;
	const done = new Set([...(job.deniedCommands ?? []), ...(job.ranByPerson ?? []), ...(step.granted ?? [])]);
	const rejected = new Set(job.precedents?.rejected ?? []);
	const asked = [...(step.asks ?? []), ...(step.ungrantable ?? [])].filter((a) => !done.has(a.command));
	const all = job.askOnly ? refuseUnlisted(job, step, asked) : asked; // the list mode parks only what `askOnly` names (ADR 0029)
	if (!all.length) return undefined;
	if (all.every((a) => rejected.has(a.command))) { // only commands you rejected before: denied, no park
		job.deniedCommands = [...new Set([...(job.deniedCommands ?? []), ...all.map((a) => a.command)])];
		(job.answers ??= []).push(...all.map((a) => ({ kind: "precedent" as const, round: step.round, time: new Date().toISOString(), text: `rejected before by you: ${shownCommand(a.command)}` })));
		return undefined;
	}
	// A park for other commands: the ones you rejected before are asked again too, marked, so an approve can replace that answer.
	job.pendingCommands = all.map((a) => ({ ...a, role: step.role, round: step.round, ...(rejected.has(a.command) ? { rejectedBefore: true as const } : {}) }));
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

/**
 * A short hash of what a parked job waits on, as the panel showed it, or `none` when it waits on nothing: `crew approve --asks`
 * refuses when it changed (#101). The panel sends it for every needs_human approve, so a job parked since the page loaded is refused too.
 */
export const asksHash = (job: Job): string => (job.pendingCommands?.length ? createHash("sha256").update(JSON.stringify(job.pendingCommands.map((p) => [p.role, p.round, p.command, p.why ?? ""]))).digest("hex").slice(0, 12) : "none");
const ASKS_HASH = /^([0-9a-f]{12}|none)$/;
/** The longest `--result` text a person can give with approve (#101). */
export const MAX_RESULT_CHARS = 1000;

/** The panel's `asks` as CLI arguments: `--asks <hash>`, or none. Anything else is refused. */
export function asksArgs(value: unknown): string[] {
	if (value === undefined) return [];
	if (typeof value !== "string" || !ASKS_HASH.test(value)) throw new Error("asks must be the 12-character hash of the commands the page showed, or none");
	return ["--asks", value];
}

/** Checked before `crew approve` changes anything: the commands a person approves are the ones they saw. */
export function checkAsks(job: Job, asks: string | undefined): void {
	if (asks === undefined || asks === asksHash(job)) return;
	if (asks === "none") throw new Error(`Job ${job.id} now waits on refused commands that the page did not show; look again before you approve`);
	throw new Error(`Job ${job.id}: the commands it waits on changed since you looked (or it waits on none); look again before you approve`);
}

/**
 * An approve of a Tier 2 stop with no change since the blocked round began (#293): the gate would refuse the next worker round
 * the same way, so no round starts and the job stays stopped. A person's edit or commit moves the branch head, and a hand edit in
 * the tree is committed by `commitHandEdits` before this runs. Paths this approve freed for the job (`liftTier2`, ADR 0034) are no
 * longer refused, so they hold nothing back.
 */
async function tier2Unchanged(actions: Actions, job: Job, home?: string): Promise<string | undefined> {
	const last = job.steps.findLast((s) => s.role === "worker");
	const refused = last?.tier2Blocked ?? [];
	const free = home ? freedPaths(refused, job, home) : [];
	const paths = refused.filter((p) => !free.includes(p));
	if (!last?.headBefore || !paths.length || (await actions.head(job.repo)).sha !== last.headBefore) return undefined;
	return `the permission gate refused the worker's change to Tier 2 file${paths.length === 1 ? "" : "s"} (${paths.slice(0, 5).join(", ")}) and the branch has not changed since, so crew starts no new worker round, which would be refused the same way: make those changes in ${job.repo}, then approve; or reject`;
}

/**
 * `crew approve` from needs_human: where the job goes on, or undefined when it stays (a merge in the tree with conflicts). A parked
 * job commits what a person changed by hand, then runs the refused role again with its grant; any other goes on as `afterHuman` says.
 */
export async function fromHuman(actions: Actions, job: Job, save: () => void, result?: string, home?: string, once = false): Promise<"working" | "reviewing" | undefined> {
	if (await unfinishedMerge(actions, job, save)) return undefined; // never commit a merge's conflict markers
	const stray = await strayCopyNote(actions, job); // #388: an approve, a person's or headless go-on's, must not commit it either
	if (stray) {
		Object.assign(job, { note: stray, stopCause: "branch" }); // the note's own row in the list of stops
		save();
		return undefined;
	}
	await commitHandEdits(actions, job); // first: a person may have concluded the merge, which the next line looks for
	const stuck = await tier2Unchanged(actions, job, home); // a hand edit is a commit by now
	if (stuck) {
		job.note = stuck;
		save();
		return undefined;
	}
	if (await conflictFixMerge(actions, job, save)) return undefined; // the reviewer gets the real merge sha (#164); before takeAsks, so a hold keeps the grant
	const parked = job.pendingCommands?.[0]?.role;
	const granted = parked ? takeAsks(job) : false;
	// A person's grant, unless "only this job" (`--once`): a precedent for later jobs of this repo (#180). Each cause may be tried once again (#179).
	if (granted && home && !once) recordDecisions(home, job, job.grants!.commands, "granted", "person");
	personAnswered(job);
	if (result) job.personResult = result;
	// Nothing to grant: the review stands, but only for the commit it read. A hand commit made during the park, or a person's
	// result text a model must read before the push, gets a new review below.
	if (parked === "reviewer" && !granted && !result && job.reviewedSha && (await actions.head(job.repo)).sha === job.reviewedSha) return "reviewing";
	const to = granted ? (parked === "worker" ? "working" : "reviewing") : await afterHuman(actions, job); // nothing granted: go on as from any needs_human, never the same step again for nothing
	if (!granted && to === "working") allowCrewDenied(job); // a yes to a worker round does what the stop's note says (ADR 0035)
	job.round += 1;
	job.verdict = job.reviewedSha = undefined;
	delete job.testFixes;
	return afterSyncStop(actions, job, to);
}

/** The grantable pending commands become the grant of the same role's step in the next round, which approve starts; true if any. */
function takeAsks(job: Job): boolean {
	const pending = job.pendingCommands ?? [];
	const commands = pending.filter((p) => !p.why).map((p) => p.command);
	const ran = pending.filter((p) => p.why).map((p) => p.command);
	if (commands.length) job.grants = { role: pending[0].role, round: job.round + 1, commands };
	if (ran.length) job.ranByPerson = [...new Set([...(job.ranByPerson ?? []), ...ran])]; // no grant could allow them: the person went on without
	delete job.pendingCommands;
	return commands.length > 0;
}

/** Waits on refused commands at needs_human. */
export const isParked = (job: Job): boolean => job.status === "needs_human" && !!job.pendingCommands?.length;

/**
 * `crew reject` of a parked job, under its lock: the commands are denied for the rest of the job, and the person's reason goes to
 * later prompts. It stays at needs_human and no step runs; approve goes on without them. Undefined when the job is not parked
 * (any more), or not on the commands `seen` (their hash) names: `crew reject` then refuses and changes nothing.
 */
export const rejectParked = (store: Store, id: string, reason?: string, seen?: string): Promise<Job | undefined> =>
	withJobLock(store.dir, id, async () => {
		const job = store.load(id);
		if (!isParked(job) || (seen !== undefined && seen !== asksHash(job))) return undefined;
		const commands = job.pendingCommands!.map((p) => p.command);
		const n = commands.length;
		recordDecisions(dirname(store.dir), job, commands, "rejected", "person"); // refused without asking in later jobs of this repo (#180)
		personEvent(job, "reject"); // a person touch (#177)
		job.deniedCommands = [...new Set([...(job.deniedCommands ?? []), ...commands])];
		if (reason) job.denyReasons = [...new Set([...(job.denyReasons ?? []), reason])];
		delete job.pendingCommands;
		job.note = [`a person denied ${plural(n, "command")}${reason ? ` (${reason})` : ""}:`, ...fenced(commands.map(shownCommand)), `Approve to go on without ${them(n)} (the next steps are told not to run ${them(n)}), or reject again to cancel the job`].join("\n");
		store.save(job);
		return job;
	});

/**
 * `crew reject` with `deny` (#101): the denied job when the person asked to deny, or undefined when reject should cancel it, as any
 * other job. `deny` true: deny if the job is parked. A hash (the panel's `--asks`) names the commands the person saw. A job no longer
 * parked on exactly what the person saw is refused, with nothing changed: they asked to deny, not to cancel. `none` (a page that
 * showed no commands) cancels, unless the job is parked by now.
 */
export async function denyFirst(store: Store, id: string, reason: string | undefined, deny: boolean | string): Promise<Job | undefined> {
	const seen = typeof deny === "string" ? deny : undefined;
	if (!(seen === "none" ? isParked(store.load(id)) : seen !== undefined || (deny && isParked(store.load(id))))) return undefined;
	if (seen === "none") throw new Error(`Job ${id} now waits on refused commands that the page did not show; nothing changed. Look again before you reject`);
	const denied = await rejectParked(store, id, reason, seen);
	if (!denied) throw new Error(`Job ${id}: the job is no longer waiting on these commands (or waits on others now); nothing changed. Look at it again`);
	return denied;
}

/** A job that leaves needs_human waits on nothing, and a cancelled or done job keeps no grant and no result text. */
export function tidyAsks(job: Job): void {
	if (job.status !== "needs_human") delete job.pendingCommands;
	if (job.status === "cancelled" || job.status === "done") {
		delete job.grants;
		delete job.personResult;
	}
}

/** What `step`'s request adds to the allowed list: its job's grant, for that role and round only. Never in CI. */
export const grantedTo = (job: Job, step: Pick<Step, "role" | "round">): string[] => (!job.ci && job.grants?.role === step.role && job.grants.round === step.round ? job.grants.commands : []);

/** When a step finished: the grant was for the next step only, and the person's result text for the next prompt. The step a grant was for keeps it, for the record. */
export function endGrant(job: Job, step: Step): void {
	if (job.personResult && (step.role === "worker" || step.role === "reviewer")) delete job.personResult;
	if (!job.grants) return;
	const granted = grantedTo(job, step);
	if (granted.length) step.granted = granted;
	delete job.grants;
}

/**
 * #69, at each step start (after the sandbox settings, and so the allowed list, are known): every command the gate cannot check
 * will park the job. Worked out again each time, so a Jev key added since clears it. With Pi, when Jev has no key (`knownJevKey`: the engines' own lookup in this process, else `hasJevKey`) and no allowed list applies. With an engine whose gate never asks Jev
 * (`asksJev` false; none of crew's since #205), always. A warning, not a stop; never for CI or a run with no gate. The key is looked up only
 * when it decides the warning (`jevKey`, else the lookup): never for CI, crew-plain, an engine with no Jev or a job with an allowed list (#212). Kept in `gateWarning`, which
 * `crew status` and the job page show at every stop.
 */
export function warnUnchecked(job: Job, allowed: string[] | undefined, asksJev = true, jevKey?: boolean): void {
	const warning = job.ci || job.plain ? undefined
		: !asksJev ? "this engine's permission gate never asks Jev: every command it cannot check and that is not on this job's allowed list will park the job at needs_human for you to approve or reject"
		// The key last, and only here: `hasJevKey` can block up to 10 s with a CREW_PI wrapper, 5 s without (#212, #253).
		: !allowed?.length && !(jevKey ?? knownJevKey(process.env) ?? hasJevKey()) ? `the permission gate has no Jev key (TYPESAFE_API_KEY, or a Typesafe login in Pi) and no allowed list applies to this job: every command it cannot check will park the job at needs_human for you to approve or reject${hasWrapper(process.env) ? ` (crew also tried plain \`${defaultPiCommand()}\` and it failed too: no Typesafe login there, Pi not on PATH, or a timeout)` : ""}`
		: undefined;
	if (warning) job.gateWarning = warning;
	else delete job.gateWarning; // a key added since clears it
}
