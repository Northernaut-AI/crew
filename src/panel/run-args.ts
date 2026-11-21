import { checkCostCapValue, JOB_ROLES, validModelName } from "../config.ts";
import { checkPickMode } from "../pick-mode.ts";

/** `--cost-cap` for a run or a resume, or nothing; a number in range or the exact word "unlimited" (#396), so a typo cannot turn into no cap. */
export function costCapArgs(v: unknown): string[] {
	if (v === undefined) return [];
	return ["--cost-cap", String(checkCostCapValue(v, "costCap"))];
}

/** `--pick-mode` for a new local job, a resume, a board pass or a new list run (#381); never a CI job, where the picker never runs. */
export function pickModeArgs(v: unknown, ci = false): string[] {
	if (v === undefined) return [];
	if (ci) throw new Error("pickMode is for local jobs: the model picker never runs in a CI job");
	return ["--pick-mode", checkPickMode(v, "pickMode")];
}

/**
 * `--pick-skips` or `--no-pick-skips` for a new local job, a board pass or a new list run (ADR 0046): the model picker decides the plan
 * and review skips. Never a CI job, and never crew-plain: with no gate and no reviewer nothing would stop a Tier 2 change.
 */
export function pickSkipsArgs(v: unknown, ci = false, profile = ""): string[] {
	if (v === undefined) return [];
	if (typeof v !== "boolean") throw new Error("pickSkips must be true or false");
	if (ci) throw new Error("pickSkips is for local jobs: the model picker never runs in a CI job");
	if (v && profile === "crew-plain") throw new Error("pickSkips needs the permission gate: a job with neither a gate nor a reviewer has nothing to stop it");
	return [v ? "--pick-skips" : "--no-pick-skips"];
}

/** `--approvals ask|list` for one local job (#273, ADR 0029): not for a CI job, and `list` not with crew-plain, which has no gate to refuse what is not listed. */
export function approvalsArgs(v: unknown, ci: boolean, profile: string): string[] {
	if (v === undefined) return [];
	if (v !== "ask" && v !== "list") throw new Error("approvals must be ask or list");
	if (ci) throw new Error("approvals is for local jobs; a CI job asks for a person only with confirmPr");
	if (v === "list" && profile === "crew-plain") throw new Error("the list mode needs the permission gate to refuse what is not listed: this profile has none");
	return ["--approvals", v];
}

/** `--model <role>=<model>` for each role a job may name, from the request's `models`. */
export function modelArgs(v: unknown): string[] {
	if (v === undefined) return [];
	if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("models must be an object of role: model");
	return Object.entries(v).flatMap(([role, model]) => {
		if (!(JOB_ROLES as string[]).includes(role)) throw new Error(`models: a job has no role named ${role}`);
		if (typeof model !== "string" || !validModelName(model)) throw new Error(`models: invalid model name for ${role}`);
		return ["--model", `${role}=${model}`];
	});
}
