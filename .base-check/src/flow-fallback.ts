import { dirname } from "node:path";
import { budgetStop, remainingUsd, reserveBudget } from "./budget.ts";
import { redact } from "./ci-pr-body.ts";
import type { CrewConfig } from "./config.ts";
import type { EnvReader } from "./decisions.ts";
import type { StepError } from "./engine.ts";
import { runCounted, stepRequest } from "./flow-steps.ts";
import { recordCall } from "./calls.ts";
import { dropProofSkips } from "./flow-new-job.ts";
import { LIVE_CHECK_FAILED } from "./gate-proof.ts";
import { cancelRequested } from "./job-lock.ts";
import { commandRulesFor } from "./owner-rows.ts";
import { RESUME_PROMPT } from "./prompts.ts";
import type { Store } from "./store.ts";
import type { Engine, Job, Step, StepRequest } from "./types.ts";

/**
 * A fallback model per role (#117). When a step's model cannot serve it, crew runs that step once more, at once, on the role's
 * fallback (`cfg.fallbacks`, from `{ model, fallback }` in the settings or `.crew.json`). No retry loop: Pi retries what it can itself.
 *
 * "Cannot serve" is read from Pi's own words only: `stopReason` "error" with an `errorMessage` (the provider's) that matches one of
 * these patterns, in this order (a quota error often names billing too). A gate block, a failed test, bad output, a cancel or a timeout never ends a run that way, so they
 * never fall back. Neither does an error crew cannot classify. One list, one place: a test per pattern. An HTTP status counts only at
 * the start of the message, as Pi writes it (`401 {...}`), as a JSON `"code": 401`, or after "error" or "status" ("Provider returned
 * error 401", "status code 429"): `messages.401: ...` in a request error is not one.
 */
export const FALLBACK_PATTERNS: readonly (readonly [why: string, pattern: RegExp])[] = [
	["quota", /quota|resource[ _]exhausted/i],
	["credit or billing", /credit balance|insufficient[ _](credits?|funds|balance)|\bbilling\b|payment[ _]required|^\s*402\b/i],
	["rate limit", /rate_limit_error|rate[ _-]?limit(ed| exceeded| reached)|too many requests|^\s*429\b|"code":\s*429\b|\b(error|status(?: code)?)[\s:=]+429\b/i],
	["model not found", /model[ _]not[ _]found|not_found_error|unknown model|no such model|\bmodel\b[^.\n]{0,80}\b(not found|does not exist|is not available|not supported)/i],
	["auth", /^\s*40[13]\b|"code":\s*40[13]\b|\b(error|status(?: code)?)[\s:=]+40[13]\b|authentication_error|authentication failed|unauthori[sz]ed|UNAUTHENTICATED|PERMISSION_DENIED|invalid[ _-]?(x-)?api[ _-]?key|permission_error/i],
];

/** Which kind of "this model cannot serve me" an error is, or undefined: then crew does not fall back. */
export function fallbackReason(e: unknown): string | undefined {
	const { stopReason, modelError } = (e ?? {}) as StepError;
	if (stopReason !== "error" || !modelError) return undefined;
	return FALLBACK_PATTERNS.find(([, pattern]) => pattern.test(modelError))?.[0];
}

/** Provider text for a note: secrets hidden, one line, at most 200 characters. */
const cleaned = (text: string) => redact(text).replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, 200);
const errorText = (e: unknown) => cleaned((e as StepError)?.modelError ?? (e instanceof Error ? e.message : String(e)));

/**
 * The fallback failed too: one clear error that names both, and the step goes back to its own model and session, so a resume starts
 * from the model you chose (and may fall back again, in a new session). What happened stays in `fallbackFailed`.
 */
function fallbackFailed(step: Step, e: unknown, save: () => void): Error {
	const from = step.fallbackFrom!;
	const err = new Error(fallbackReason(e) ? `${step.role}: both models failed. ${from.model}: ${from.reason}. Its fallback ${step.model}: ${errorText(e)}` : `${step.role}: ${from.model} cannot run (${from.reason}), and its fallback ${step.model} failed: ${errorText(e)}`);
	step.fallbackFailed = [...(step.fallbackFailed ?? []), { model: step.model, error: err.message }];
	step.model = from.model;
	step.sessionId = step.sessionId.replace(/-fallback\d*$/, "");
	step.sessionCostFrom = step.cost; // its own session's earlier spend is not known apart: a follow-up there counts it again, never less
	delete step.fallbackFrom;
	save();
	return err;
}

/**
 * `runCounted` with the step's budget: for an engine that holds a step to it (Claude Code), reserved against crew's spending cap while the
 * step runs and released once its real cost is saved (#200); else what is left (`remainingUsd`). A Pi or durable step reserves nothing:
 * crew has no estimate of its cost before it runs. A release that fails leaves the reservation to expire (RESERVATION_MAX_AGE_MS), never the step's error.
 */
async function runBudgeted(engine: Engine, store: Store, job: Job, step: Step, req: StepRequest, save: () => void): Promise<void> {
	try {
		await runReserved(engine, store, job, step, req, save);
	} catch (e) {
		// Phase 1's live check refused a Claude Code step: the job keeps no proof of the gate, also after a resume (ADR 0024), so the skips
		// that only the proof turned on go too, and every later plan and push waits for a person (fix-INT1 ruling 2). The note says why.
		// A Pi step refused for its markers (#309) is the same: crew could not see the gate, or the sandbox, that the step was to run under.
		if (e instanceof Error && (LIVE_CHECK_FAILED.test(e.message) || (e as StepError).markerRefused)) {
			job.gateUnseen = true;
			if (dropProofSkips(job)) e.message = `${e.message}; ${PROOF_SKIPS_DROPPED}`;
			save();
		}
		if (!(e as { crashedAttempt?: boolean }).crashedAttempt) throw e;
		// Crew itself died during the last attempt: that attempt is refused above, and the step runs again now, so one resume is enough.
		const dropped = e instanceof Error && e.message.includes(PROOF_SKIPS_DROPPED) ? ", and its plan and push wait for a person" : "";
		recordCall(dirname(store.dir), job, "auto", `${step.role} round ${step.round}: crew ran the step again; crew had stopped during it, so its live check never finished: no proof of the gate for this job${dropped}`);
		await runBudgeted(engine, store, job, step, req, save); // the engine removed its mark: this attempt cannot come back here for it
	}
}

/** Why a job that skipped approvals by the proof of the gate now waits for a person at its plan and push. */
export const PROOF_SKIPS_DROPPED = "crew turned off the approval skips that its proof of the gate had turned on: a person now approves this job's plan and push";

/** The step with its budget reserved, or with what is left (above). */
async function runReserved(engine: Engine, store: Store, job: Job, step: Step, req: StepRequest, save: () => void): Promise<void> {
	if (!engine.holdsBudget?.(req.model)) return runCounted(engine, store.dir, job, step, { ...req, budgetUsd: remainingUsd(job, store) }, save);
	const { usd, release } = await reserveBudget(job, step, store);
	try {
		await runCounted(engine, store.dir, job, step, { ...req, budgetUsd: usd }, save);
	} finally {
		save();
		await release().catch((e) => console.error(`crew: could not release the spending reservation of ${step.sessionId}; it expires within an hour: ${e instanceof Error ? e.message : e}`));
	}
}

/**
 * Runs a step (`runCounted`: the cost of every attempt counts), and once more on the role's fallback when its model cannot serve it.
 * The step then records the model it used (`model`), and what it fell back from and why (`fallbackFrom`), and runs in a new session
 * with the whole prompt. A resume after a crash goes on with the fallback. Crew does not fall back when the job is over its cap or
 * crew's spending cap: the step fails with the reason. `followUp`: a new message in the step's session (#231), also when a cut-off one goes on.
 */
export async function runWithFallback(engine: Engine, store: Store, job: Job, step: Step, cfg: CrewConfig, prompt: string, resume: boolean, followUp?: string, reads?: EnvReader): Promise<void> {
	const save = () => store.save(job);
	const rules = await commandRulesFor(job, dirname(store.dir), undefined, process.env, reads); // the owner's rows, checked by the gate's parser: an unreadable value stops the step here, before it starts (ADR 0008 phase 2b)
	if (followUp !== undefined) prompt = `${prompt}\n\n${followUp}`; // the whole prompt, for an engine with no session to go on and for the fallback
	try {
		const again = resume || followUp !== undefined;
		return await runBudgeted(engine, store, job, step, { ...stepRequest(job, step, cfg, followUp ?? (resume ? RESUME_PROMPT : prompt), again, dirname(store.dir), reads, rules), ...(again ? { startPrompt: prompt } : {}), ...(followUp !== undefined ? { followUp: true as const, countedUsd: step.cost - (step.sessionCostFrom ?? 0) } : {}) }, save);
	} catch (e) {
		if (step.fallbackFrom && !cancelRequested(store.dir, job.id)) throw fallbackFailed(step, e, save); // it already ran on its fallback (a resume)
		const why = fallbackReason(e);
		const fallback = cfg.fallbacks?.[step.role];
		if (!why || !fallback || cancelRequested(store.dir, job.id)) throw e;
		const cannot = `${step.role}: ${step.model} cannot run (${why}: ${errorText(e)})`;
		const over = budgetStop(job, store);
		if (over) throw new Error(`${cannot}, and crew does not run its fallback ${fallback}: ${over}`);
		step.fallbackFrom = { model: step.model, reason: `${why}: ${errorText(e)}` };
		step.model = fallback;
		step.sessionId = `${step.sessionId}-fallback${step.fallbackFailed?.length ? step.fallbackFailed.length + 1 : ""}`; // a new session each time
		step.sessionCostFrom = step.cost;
		save();
	}
	try {
		await runBudgeted(engine, store, job, step, stepRequest(job, step, cfg, prompt, false, dirname(store.dir), reads, rules), save);
	} catch (e) {
		throw cancelRequested(store.dir, job.id) ? e : fallbackFailed(step, e, save);
	}
}

/**
 * "worker round 1: used fallback X because Y could not run (rate limit: ...)" for a step on its fallback, and "worker round 1: fallback X
 * failed too: ..." for each fallback that failed: `crew status` shows them.
 */
export const fallbackNotes = (job: Pick<Job, "steps">): string[] =>
	job.steps.flatMap((s) => [
		...(s.fallbackFailed ?? []).map((f) => `${s.role} round ${s.round}: fallback ${f.model} failed too (${f.error})`),
		...(s.fallbackFrom ? [`${s.role} round ${s.round}: used fallback ${s.model} because ${s.fallbackFrom.model} could not run (${s.fallbackFrom.reason})`] : []),
	]);
