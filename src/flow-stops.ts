import { readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { jobTier2Globs, plannedTier2, planShapeErrors } from "./ci-checks.ts";
import { extensionArgs } from "./engine.ts";
import { replyPreview } from "./fix-review.ts";
import { autoAnswerOn, tryAuto } from "./flow-auto.ts";
import { lastOutput, runTestsTidy, skipsPlan } from "./flow-steps.ts";
import { listPlanStop, stopListPush } from "./list-stops.ts";
import { parseVerdict, planFixPrompt } from "./prompts.ts";
import { type Actions, type Job, PrBaseMismatch, type Step, type TestRunner } from "./types.ts";

/**
 * Where a local job stops after its plan (#99, #100). A plan that touches Tier 2 is never passed by a skip: the gate refuses
 * Tier 2 changes in a crew step, so the worker would spend every round on work that cannot land. With `tier2: proposal` the
 * job ends with the plan as its proposal. Undefined: go on to the worker.
 */
export function localPlanStop(job: Job, plan: string, home: string): { status: Job["status"]; note?: string } | undefined {
	const tier2 = plannedTier2(plan, jobTier2Globs(job, home));
	const list = tier2.slice(0, 5).join(", ");
	if (tier2.length && job.tier2 === "proposal") return { status: "proposal", note: `plan touches Tier 2 (${list}): no code written (tier2: proposal). The plan is the proposal; a person makes this change` };
	const note = [tier2.length ? `plan touches Tier 2 (${list}): a crew step cannot change Tier 2 files. Approve only if a person makes those changes, or reject` : undefined, job.reviewNote, listPlanStop(job, plan, home, !!job.listRun || skipsPlan(job))].filter(Boolean).join("; ") || undefined;
	if (!skipsPlan(job) || note) return { status: "awaiting_plan_approval", ...(note ? { note } : {}) };
	if (extensionArgs().length) return { status: "awaiting_plan_approval", note: "plan approval is skipped, but this run has no permission gate: a person decides" }; // also on approve or resume (#77)
	return undefined;
}

const fewErrors = (errors: string[]) => `${errors.slice(0, 5).join("; ")}${errors.length > 5 ? `; and ${errors.length - 5} more` : ""}`;

/**
 * `localPlanStop` after the plan-shape check (#231). A plan crew cannot read as the planner template gets one automatic first answer
 * (ADR 0023, cause `plan`), when the job is under its caps (`overCap`; over them it stops `over_budget` and keeps the answer for a
 * resume): the planner step is saved running with its `planFix` (the exact errors, and the first plan's stop) and `fix` goes on in its
 * session. A resume after a cut-off follow-up gets here with the saved `planFix`. A plan still of another shape waits for a person. The
 * check only adds stops: what the first plan stops for still stops the job, and its note stays, when the new plan would pass.
 */
export async function shapedPlanStop(job: Job, home: string, fix: () => Promise<unknown>, overCap: () => string | undefined, save: () => void): Promise<ReturnType<typeof localPlanStop>> {
	const step = job.steps.findLast((s) => s.role === "planner");
	let errors = planShapeErrors(step?.output ?? "");
	let before = step?.planFix?.stop;
	if (step && !step.planFix) {
		before = localPlanStop(job, step.output ?? "", home);
		if (!errors.length) return before;
		const over = autoAnswerOn(home, job) && !job.autoTried?.includes("plan") ? overCap() : undefined;
		if (over) {
			job.resumeFrom = "planning"; // a resume under a higher cap gets the answer
			return { status: "over_budget", note: over };
		}
		if (tryAuto(home, job, "plan", `crew could not read the plan as the planner template (${fewErrors(errors)}): crew asked the planner to fix it, once`.slice(0, 400))) {
			Object.assign(step, { status: "running", planFix: { prompt: planFixPrompt(errors), ...(before ? { stop: before } : {}) } });
			save();
			await fix();
			errors = planShapeErrors(step.output ?? "");
		}
	}
	const answer = job.answers?.findLast((a) => a.cause === "plan");
	if (answer && !answer.result && errors.length) answer.result = "failed";
	const after = localPlanStop(job, step?.output ?? "", home);
	const shape = errors.length ? `crew cannot read the plan as the planner template (${fewErrors(errors)}): a person decides (approve goes on with this plan as it is; reject cancels the job)` : undefined;
	const parts = [...new Set([after?.note, before?.note, shape].flatMap((n) => (n ? n.split("; ") : [])))]; // each part once (review M8)
	const status = after?.status ?? before?.status ?? (errors.length ? "awaiting_plan_approval" : undefined);
	return status ? { status, ...(parts.length ? { note: parts.join("; ") } : {}) } : undefined;
}

/** The note for a verdict crew rewrote, and the same fact saved on the job (`verdictRewritten`): a merge skip needs the reviewer's own APPROVE. */
export function noteRewrite(job: Job, verdict: Job["verdict"], report: string): string | undefined {
	if (verdict === parseVerdict(report)) return void delete job.verdictRewritten;
	job.verdictRewritten = true;
	return "the reviewer asked for changes but listed no [must] item: crew counts this as APPROVE";
}

/**
 * Why an approving review must still wait for a person when the push approval is skipped (#77), or undefined.
 * Crew skips only the approvals it can stand behind: no gate, a changed push URL, a verdict crew rewrote or a cap passed each stop it.
 * The files are the stop list's (`needsPerson`, #188).
 */
export function pushNeedsPerson(job: Job, opts: { rewritten: boolean; gateOff: boolean }): string | undefined {
	if (opts.gateOff) return "push approval is skipped, but this run has no permission gate: a person decides";
	if (job.pushUrlWas) return `origin's push URL changed since crew last pushed from this folder (was ${job.pushUrlWas}, now ${job.pushUrl}): a person decides`;
	if (opts.rewritten) return "the reviewer asked for changes but listed no [must] item; crew counted it as APPROVE, so a person decides";
	if (job.costTotal > job.costCap) return `cost $${job.costTotal.toFixed(2)} > cap $${job.costCap}: a person decides on the push`;
	return undefined;
}

/** `pushNeedsPerson`, then the stop list on the reviewed commit's diff since the worker started (since the merged base, #131), against the job's Tier 2 globs (the main checkout's risk-map.yml at the start, #159). */
export async function unattendedPushStop(actions: Actions, job: Job, headSha: string, rewritten: boolean, home: string): Promise<string | undefined> {
	const base = job.syncedSha ?? job.steps.find((s) => s.role === "worker" && s.headBefore)?.headBefore;
	return pushNeedsPerson(job, { rewritten, gateOff: extensionArgs().length > 0 }) ?? (await stopListPush(actions, job, base, headSha, home, lastOutput(job, "planner") ?? ""));
}

/** A worker round the gate stopped from changing Tier 2 files: stop now, not after more review rounds on work that cannot land (#99). */
export function tier2BlockNote(step: Step): string | undefined {
	const paths = step.tier2Blocked ?? [];
	if (!paths.length) return undefined;
	return `the permission gate refused the worker's change to, or command on, Tier 2 file${paths.length === 1 ? "" : "s"} (${paths.slice(0, 5).map((p) => (step.refusalRules && Object.hasOwn(step.refusalRules, p) ? `${p} (rule: ${step.refusalRules[p]})` : p)).join(", ")}): a crew step cannot change Tier 2 files. Make those changes yourself, then approve; or reject`;
}

/**
 * Why a worker round left nothing to commit (#68). When the permission gate blocked the worker's commands (with no answer
 * from Jev it blocks every unchecked command), that is the likely cause, so the note says so and names the first ones.
 */
export function noCommitsNote(job: Job, step: Step): string {
	const base = `worker made no new commits in round ${job.round}`;
	const few = (xs: string[]) => `${xs.slice(0, 3).map((c) => `\`${c}\``).join(", ")}${xs.length > 3 ? ", ..." : ""}`;
	const s = (n: number) => (n === 1 ? "" : "s");
	// A refusal for crew's own state is no Jev matter: no answer from Jev, and no approve, would have let it run.
	const state = step.crewStateBlocked ?? [];
	const blocked = (step.blocked ?? []).filter((c) => !state.includes(c));
	const parts = [
		...(blocked.length ? [`the permission gate blocked ${blocked.length} of its command${s(blocked.length)} (${few(blocked)}). With no answer from Jev the gate blocks every command it cannot check: see the step's log, then approve to let the worker try again`] : []),
		...(state.length ? [`the permission gate refused ${state.length} of its tool call${s(state.length)} that read or change crew's own state (${few(state)}): the panel token, settings and job files are off limits to every step, whatever a person approves`] : []),
	];
	return parts.length ? `${base}: ${parts.join("; ")}` : base;
}

/** `<CREW_HOME>/push-urls.json`: per folder, the push URL crew last pushed to. In crew's state, which the gate keeps steps out of. */
const pinsFile = (jobsDir: string) => join(dirname(jobsDir), "push-urls.json");
const readPins = (jobsDir: string): Record<string, string> => {
	try {
		return JSON.parse(readFileSync(pinsFile(jobsDir), "utf8"));
	} catch {
		return {};
	}
};

/**
 * The URL crew last pushed to from `repo`, when it is not `url`: an earlier job's step could have rewritten the checkout's
 * config, and this job reads the URL from there (#80). Undefined when they match or nothing was pushed from here yet.
 */
export function pushUrlChange(jobsDir: string, repo: string, url: string | undefined): string | undefined {
	const was = readPins(jobsDir)[pinKey(repo)];
	return url && was && was !== url ? was : undefined;
}

/** One key per folder: its real path, and on Windows in lower case. */
function pinKey(repo: string): string {
	let p = resolve(repo);
	try {
		p = realpathSync.native(p);
	} catch {
		// a folder that is gone keeps its plain path
	}
	return process.platform === "win32" ? p.toLowerCase() : p;
}

/** Best effort: a pin that fails must not fail a push that already happened. A tmp file of its own, for passes that push at once. */
export function pinPushUrl(jobsDir: string, repo: string, url: string): void {
	try {
		const pins = { ...readPins(jobsDir), [pinKey(repo)]: url };
		const tmp = `${pinsFile(jobsDir)}.${process.pid}.${Date.now()}.tmp`;
		writeFileSync(tmp, `${JSON.stringify(pins, null, 2)}\n`, { mode: 0o600 });
		renameSync(tmp, pinsFile(jobsDir));
	} catch {
		// the next job from this folder finds no pin, as on its first push
	}
}

/** The push approval note says when origin's push URL changed since crew last pushed from this folder: a person's push pins it (#80). */
export function withPushUrlNote(job: Job, note?: string): string | undefined {
	const url = job.pushUrlWas ? `origin's push URL changed since crew last pushed from this folder (was ${job.pushUrlWas}, now ${job.pushUrl}): check it before you approve` : undefined;
	const tier2 = job.mergeBase && note !== job.reviewNote ? job.reviewNote : undefined; // a conflict fix's Tier 2 files, said again at the push (#94)
	return [note, tier2, url, replyPreview(job)].filter(Boolean).join("; ") || undefined;
}

/** A done job's note: a job whose origin is no GitHub host says it pushed and opened no PR (#223); a review fix names the threads GitHub refused its reply on (#132). */
export function doneNote(job: Job): string | undefined {
	if (job.noPr && job.pushedSha) return `pushed \`${job.branch}\` to origin; no PR: origin is not a GitHub host`; // #223
	const skipped = job.reviewComments?.filter((c) => c.skipped) ?? [];
	return skipped.length ? `pushed; crew could not reply on review thread${skipped.length === 1 ? "" : "s"} ${skipped.map((c) => `${c.id} (${c.skipped})`).join(", ")}` : undefined;
}

/** A fix job's PR while it is open: by its number when the job saved one, since a fork's PR can have the same branch name. */
export async function openFixPr(actions: Actions, job: Job): Promise<string | undefined> {
	if (job.fixPr !== undefined && actions.openPr) return actions.openPr(job.repo, job.fixPr, job.pushTo!);
	// A fix job pushes into its PR whatever that PR's base is: the base check is for a job's own PR (#40).
	return actions.findPr(job.repo, job.pushTo!).catch((e) => {
		if (e instanceof PrBaseMismatch) return e.url;
		throw e;
	});
}

/**
 * The tests before the planner step (`testsBefore`, #184; a job saved before: before the first worker step). In a job crew moved into a
 * worktree (#115, review I4) they may not run there (no `worktreeSetup`: no dependencies), so a failure does not turn the gate off
 * (`testsFail`); the job's next note says so and why.
 */
export async function measureTestsBefore(actions: Actions, job: Job, runner: TestRunner, worktreeSetup: string[], save: () => void): Promise<void> {
	job.testsBefore = (await runTestsTidy(actions, job.repo, job.testCommand!, runner)).exitCode;
	const why = worktreeSetup.length ? "" : "; .crew.json sets no worktreeSetup, so no dependencies were installed there";
	if (job.testsBefore !== 0 && job.baseRepo !== undefined) job.startNote = [job.startNote, `the tests could not run before the change (\`${job.testCommand}\` exit ${job.testsBefore} in the job's worktree${why}): crew still requires them to pass`].filter(Boolean).join("; ");
	save();
}
