import { dirname } from "node:path";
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

/** Every model that may have written this job's code: each worker step's model, the one it fell back from, and each fallback that failed. */
const codeWriters = (job: Job): string[] => job.steps.filter((s) => s.role === "worker").flatMap((s) => [s.model, ...(s.fallbackFrom ? [s.fallbackFrom.model] : []), ...(s.fallbackFailed ?? []).map((f) => f.model)]);

/**
 * Why `model` may not run as `role` in this job, or undefined: the reviewer and the worker must be from different vendors. A worker is
 * checked against the reviewer that will read its code now (model and fallback). A reviewer is checked against the worker now and
 * every model that wrote code in this job: the settings can change while a job runs, and an old round's code is still in the diff.
 */
function vendorClash(job: Job, role: Role, model: string, cfg: CrewConfig): string | undefined {
	const others = role === "worker" ? [cfg.models.reviewer, cfg.fallbacks?.reviewer] : role === "reviewer" ? [cfg.models.worker, ...codeWriters(job)] : [];
	const same = others.find((m): m is string => !!m && vendor(m) === vendor(model));
	return same ? `it is the same vendor as the ${role === "worker" ? "reviewer's" : "code written by"} ${same}` : undefined;
}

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
	delete step.fallbackFrom;
	save();
	return err;
}

/**
 * Runs a step (`runCounted`: the cost of every attempt counts), and once more on the role's fallback when its model cannot serve it.
 * The step then records the model it used (`model`), and what it fell back from and why (`fallbackFrom`), and runs in a new session
 * with the whole prompt. A resume after a crash goes on with the fallback. Crew does not fall back when the fallback would break the
 * vendor rule, or when the job is over its cap or crew's spending cap: the step fails with the reason. Every step is checked against the
 * vendor rule first, also on its own model: the settings can change between steps (not CI, whose operator models have their own rule).
 */
export async function runWithFallback(engine: Engine, store: Store, job: Job, step: Step, cfg: CrewConfig, prompt: string, resume: boolean): Promise<void> {
	const save = () => store.save(job);
	const clash = job.ci ? undefined : vendorClash(job, step.role, step.model, cfg);
	if (clash) throw new Error(`${step.role}: ${step.model} may not run: ${clash}`);
	try {
		return await runCounted(engine, store.dir, job, step, stepRequest(job, step, cfg, resume ? RESUME_PROMPT : prompt, resume, dirname(store.dir)), save);
	} catch (e) {
		if (step.fallbackFrom && !cancelRequested(store.dir, job.id)) throw fallbackFailed(step, e, save); // it already ran on its fallback (a resume)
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
		step.sessionId = `${step.sessionId}-fallback${step.fallbackFailed?.length ? step.fallbackFailed.length + 1 : ""}`; // a new session each time
		save();
	}
	try {
		await runCounted(engine, store.dir, job, step, stepRequest(job, step, cfg, prompt, false, dirname(store.dir)), save);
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
