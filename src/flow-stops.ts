import { readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { jobTier2Sources, plannedTier2, planShapeErrors } from "./ci-checks.ts";
import { extensionArgs } from "./engine.ts";
import { replyPreview } from "./fix-review.ts";
import { autoAnswerOn, tryAuto } from "./flow-auto.ts";
import { lastOutput, runTestsTidy, skipsPlan } from "./flow-steps.ts";
import { listPlanStop, stopListPush } from "./list-stops.ts";
import { parseVerdict, planFixPrompt } from "./prompts.ts";
import { planPaths, tier2Split, tier2StopNote } from "./tier2-lift.ts";
import { type CrewSettings, readSettings } from "./settings.ts";
import { asks, type StopId } from "./stops.ts";
export { liftTier2, tier2BlockNote } from "./tier2-lift.ts"; // moved for this file's limit; flow.ts and the tests import them from here
import { type Actions, type Job, PrBaseMismatch, type Step, type TestRunner } from "./types.ts";
import { overCap } from "./config.ts";

/** A `plannedTier2` hit that is only the planner's Tier cell or marker, with no Tier 2 path behind it. */
const isLabel = (hit: string) => /^step \d+ \(tier 2\)$|^a step marked TIER 2$/.test(hit);

/**
 * Where a local job stops after its plan (#99, #100). A plan whose files are Tier 2 is never passed by a skip: a person's approve frees
 * the ones crew can free for this job (ADR 0034, `liftTier2`), and the note says which stay with a person. A Tier cell of 2 with no Tier 2
 * path behind it is the planner's guess: it stops no job that skips the plan (ADR 0034). With `tier2: proposal` the job ends with the plan
 * as its proposal, also on such a guess. Undefined: go on to the worker.
 */
export function localPlanStop(job: Job, plan: string, home: string): { status: Job["status"]; note?: string; cause?: StopId } | undefined {
	const sources = jobTier2Sources(job, home);
	const hits = plannedTier2(plan, sources.map((s) => s.glob));
	if (hits.length && job.tier2 === "proposal") return { status: "proposal", note: `plan touches Tier 2 (${hits.slice(0, 5).join(", ")}): no code written (tier2: proposal). The plan is the proposal; a person makes this change` };
	const { free, kept } = tier2Split(planPaths(plan), sources);
	const labels = hits.filter(isLabel);
	const guess = labels.length && !free.length && !kept.length && !skipsPlan(job) ? `the plan marks Tier 2 (${labels.slice(0, 5).join(", ")}), but no Tier 2 path matches its files: approve to go on, or reject` : undefined;
	const note = [tier2StopNote(free, kept, "plan touches"), guess, job.reviewNote, listPlanStop(job, plan, home, !!job.listRun || skipsPlan(job))].filter(Boolean).join("; ") || undefined;
	if (!skipsPlan(job) || note) return { status: "awaiting_plan_approval", ...(note ? { note } : {}) };
	if (extensionArgs().length && asks(readSettings(home), "noGate")) return { status: "awaiting_plan_approval", note: "plan approval is skipped, but this run has no permission gate: a person decides" }; // also on approve or resume (#77)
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
	const onlyShape = !after && !before && skipsPlan(job); // the plan's shape alone stops a skipped plan: the planCheck row (ADR 0036)
	return status ? { status, ...(parts.length ? { note: parts.join("; ") } : {}), ...(onlyShape ? { cause: "planCheck" as const } : {}) } : undefined;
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
 * The files are the stop list's (`needsPerson`, #188). A check whose row the owner turned off (`settings`, ADR 0036) never stops.
 */
export function pushNeedsPerson(job: Job, opts: { rewritten: boolean; gateOff: boolean; settings?: CrewSettings }): string | undefined {
	const on = (id: StopId) => asks(opts.settings ?? {}, id);
	if (opts.gateOff && on("noGate")) return "push approval is skipped, but this run has no permission gate: a person decides";
	if (job.pushUrlWas && on("pushUrl")) return `origin's push URL changed since crew last pushed from this folder (was ${job.pushUrlWas}, now ${job.pushUrl}): a person decides`;
	if (opts.rewritten && on("verdictRewritten")) return "the reviewer asked for changes but listed no [must] item; crew counted it as APPROVE, so a person decides";
	if (overCap(job.costTotal, job.costCap) && on("overCap")) return `cost $${job.costTotal.toFixed(2)} > cap $${job.costCap}: a person decides on the push`;
	return undefined;
}

/** `pushNeedsPerson`, then the stop list on the reviewed commit's diff since the worker started (since the merged base, #131), against the job's Tier 2 globs (the main checkout's risk-map.yml at the start, #159). */
export async function unattendedPushStop(actions: Actions, job: Job, headSha: string, rewritten: boolean, home: string): Promise<string | undefined> {
	const base = job.syncedSha ?? job.steps.find((s) => s.role === "worker" && s.headBefore)?.headBefore;
	return pushNeedsPerson(job, { rewritten, gateOff: extensionArgs().length > 0, settings: readSettings(home) }) ?? (await stopListPush(actions, job, base, headSha, home, lastOutput(job, "planner") ?? ""));
}

/**
 * Why a worker round left nothing to commit (#68). When the permission gate blocked the worker's commands (with no answer
 * from Jev it blocks every unchecked command), that is the likely cause, so the note says so and names the first ones, each with its gate rule (#369).
 */
export function noCommitsNote(job: Job, step: Step): string {
	const base = `worker made no new commits in round ${job.round}`;
	const rules = step.refusalRules ?? {};
	const named = (c: string) => `\`${c}\`${Object.hasOwn(rules, c) ? ` (rule: ${rules[c]})` : ""}`; // the rule says what to change (#369)
	const few = (xs: string[]) => `${xs.slice(0, 3).map(named).join(", ")}${xs.length > 3 ? ", ..." : ""}`;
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
