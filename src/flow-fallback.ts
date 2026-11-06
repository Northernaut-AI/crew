import { budgetStop } from "./budget.ts";
import { redact } from "./ci-pr-body.ts";
import { type CrewConfig, vendor } from "./config.ts";
import type { StepError } from "./engine.ts";
import { runCounted, stepRequest } from "./flow-steps.ts";
import { cancelRequested } from "./job-lock.ts";
import { RESUME_PROMPT } from "./prompts.ts";
import type { Store } from "./store.ts";
import type { Engine, Job, Role, Step } from "./types.ts";

/**
 * A fallback model per role (#117). When a step's model cannot serve it, crew runs that step once more, at once, on the role's
 * fallback (`cfg.fallbacks`, from `{ model, fallback }` in the settings or `.crew.json`). No retry loop: Pi retries what it can itself.
 *
 * "Cannot serve" is read from Pi's own words only: `stopReason` "error" with an `errorMessage` (the provider's) that matches one of
 * these patterns, in this order (a quota error often names billing too). A gate block, a failed test, bad output, a cancel or a timeout never ends a run that way, so they
 * never fall back. Neither does an error crew cannot classify. One list, one place: a test per pattern.
 */
export const FALLBACK_PATTERNS: readonly (readonly [why: string, pattern: RegExp])[] = [
	["quota", /quota|resource[ _]exhausted/i],
	["credit or billing", /credit balance|insufficient[ _](credits?|funds|balance)|\bbilling\b|payment[ _]required|\b402\b/i],
	["rate limit", /rate[ _-]?limit|too many requests|\b429\b/i],
	["model not found", /model[ _]not[ _]found|not_found_error|unknown model|no such model|\bmodel\b[^.\n]{0,80}\b(not found|does not exist|is not available|not supported)/i],
	["auth", /\b401\b|\b403\b|unauthori[sz]ed|authentication|invalid[ _-]?(x-)?api[ _-]?key|permission_error|forbidden/i],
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
 * Why `model` may not run as `role` in this job, or undefined: the reviewer and the worker must be from different vendors, also
 * against the models the job's other role already ran on (the settings can change while a job runs).
 */
function vendorClash(job: Job, role: Role, model: string, cfg: CrewConfig): string | undefined {
	const other = role === "worker" ? "reviewer" : role === "reviewer" ? "worker" : undefined;
	if (!other) return undefined;
	const same = [cfg.models[other], ...job.steps.filter((s) => s.role === other).map((s) => s.model)].find((m) => vendor(m) === vendor(model));
	return same ? `it is the same vendor as the ${other}'s ${same}` : undefined;
}

/** One clear error that names both models and why each failed. */
const bothFailed = (step: Step, e: unknown) => new Error(`${step.role}: both models failed. ${step.fallbackFrom!.model}: ${step.fallbackFrom!.reason}. Its fallback ${step.model}: ${errorText(e)}`);

/**
 * Runs a step (`runCounted`: the cost of every attempt counts), and once more on the role's fallback when its model cannot serve it.
 * The step then records the model it used (`model`), and what it fell back from and why (`fallbackFrom`), and runs in a new session
 * with the whole prompt. A resume after a crash goes on with the fallback. Crew does not fall back when the fallback would break the
 * vendor rule, or when the job is over its cap or crew's spending cap: the step fails with the reason.
 */
export async function runWithFallback(engine: Engine, store: Store, job: Job, step: Step, cfg: CrewConfig, prompt: string, resume: boolean): Promise<void> {
	const save = () => store.save(job);
	try {
		return await runCounted(engine, store.dir, job, step, stepRequest(job, step, cfg, resume ? RESUME_PROMPT : prompt, resume), save);
	} catch (e) {
		if (step.fallbackFrom && !cancelRequested(store.dir, job.id)) throw bothFailed(step, e); // it already runs on its fallback
		const why = fallbackReason(e);
		const fallback = cfg.fallbacks?.[step.role];
		if (!why || !fallback || cancelRequested(store.dir, job.id)) throw e;
		const cannot = `${step.role}: ${step.model} cannot run (${why}: ${errorText(e)})`;
		const clash = vendorClash(job, step.role, fallback, cfg);
		if (clash) throw new Error(`${cannot}, and its fallback ${fallback} may not run: ${clash}`);
		const over = budgetStop(job, store);
		if (over) throw new Error(`${cannot}, and crew does not run its fallback ${fallback}: ${over}`);
		step.fallbackFrom = { model: step.model, reason: `${why}: ${errorText(e)}` };
		step.model = fallback;
		step.sessionId = `${step.sessionId}-fallback`;
		save();
	}
	try {
		await runCounted(engine, store.dir, job, step, stepRequest(job, step, cfg, prompt, false), save);
	} catch (e) {
		throw cancelRequested(store.dir, job.id) ? e : bothFailed(step, e);
	}
}

/** "worker round 1: used fallback X because Y could not run (rate limit: ...)", one line per step that fell back: `crew status` shows them. */
export const fallbackNotes = (job: Pick<Job, "steps">): string[] =>
	job.steps.filter((s) => s.fallbackFrom).map((s) => `${s.role} round ${s.round}: used fallback ${s.model} because ${s.fallbackFrom!.model} could not run (${s.fallbackFrom!.reason})`);
