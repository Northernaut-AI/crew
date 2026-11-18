import { type CrewConfig, PICK_ROLES } from "./config.ts";
import { runsOnClaudeCode } from "./gate-proof.ts";
import { cleanModelText } from "./issues.ts";
import { ranWork } from "./sandbox.ts";
import type { Job, Role } from "./types.ts";

/**
 * The model picker's picks (ADR 0037): which lists are still to pick for a job, first and later, the picker's `crew-picks` answer
 * checked against them, and the `modelWhy` a step gets for its picked (or not picked) model. Pure: src/flow-pick.ts runs the step.
 */

const BLOCK = /^[ \t]*```crew-picks[ \t]*\r?\n([\s\S]*?)^[ \t]*```[ \t]*\r?$/gm;
/** The levels Claude Code refuses (`claudeModel`, src/engines/claude.ts). */
const CLAUDE_REFUSES = /:(off|minimal)$/;

type Picks = NonNullable<Job["picks"]>;
type Choices = Partial<Record<Role, string[]>>;

/** One line, no control characters, as the triager's reason. */
const oneLine = (text: string, max: number) => cleanModelText(text.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim(), max);

/**
 * The lists still to pick for `job`: none in a CI job (its models are the operator's), once the job has picks, once a work step ran
 * (the first pick runs before the job's first one only, and a later pick reads the lists saved then: lists added later never move a
 * running job off the models its gate proof saw),
 * or for a role the job's `--model` names. In a `claude` job, entries Claude Code would run at a level it refuses are left out. A
 * list left with fewer than two entries is no choice.
 */
export function routableChoices(cfg: Pick<CrewConfig, "modelChoices">, job: Pick<Job, "ci" | "models" | "picks" | "engine"> & { steps?: Job["steps"] }): Choices {
	if (job.ci || job.picks || !cfg.modelChoices || ranWork({ steps: job.steps ?? [] })) return {};
	const out: Choices = {};
	for (const role of PICK_ROLES) {
		if (job.models?.[role] !== undefined) continue;
		const list = (cfg.modelChoices[role] ?? []).filter((m) => !(job.engine === "claude" && runsOnClaudeCode(m) && CLAUDE_REFUSES.test(m)));
		if (list.length >= 2) out[role] = list;
	}
	return out;
}

/**
 * A later pick (ADR 0037, update of 2026-11-16), before a new worker step, from the first pick's lists only: for the worker and the
 * reviewer once the plan exists, then for both each round that came back (`sentBack`: the tests failed or the review asked for
 * changes). A round that came back with no worker list is no choice: the reviewer keeps its pick.
 */
export function laterPick(job: Pick<Job, "picks" | "steps" | "round">, sentBack: boolean): { choices: Choices; after: "plan" | "review" } | undefined {
	const p = job.picks;
	const choices: Choices = Object.fromEntries((["worker", "reviewer"] as const).flatMap((r) => (p?.lists?.[r] ? [[r, p.lists[r]]] : [])));
	if (!p || !Object.keys(choices).length) return undefined;
	if (!job.steps.some((s) => s.role === "worker")) return !p.after && job.steps.some((s) => s.role === "planner" && s.status === "done") ? { choices, after: "plan" } : undefined;
	return sentBack && choices.worker && (p.round ?? 0) < job.round ? { choices, after: "review" } : undefined;
}

/**
 * The picker's answer: exactly one `crew-picks` block, an object of `{ "<role>": { "model", "why" } }`. A role is picked only when its
 * `model` is exactly an entry of its list (level included) and it has a `why`; every other case adds to `problem`, never throws.
 */
export function parsePicks(text: string, choices: Choices): Omit<Picks, "asked"> {
	const none = (problem: string) => ({ models: {}, why: {}, problem });
	const blocks = [...text.matchAll(BLOCK)];
	if (blocks.length !== 1) return none(blocks.length ? "more than one crew-picks block" : "no crew-picks block");
	let v: unknown;
	try {
		v = JSON.parse(blocks[0][1]);
	} catch {
		return none("the crew-picks block is not valid JSON");
	}
	if (!v || typeof v !== "object" || Array.isArray(v)) return none("the crew-picks block must be an object of role: { model, why }");
	const answer = v as Record<string, unknown>;
	const models: Partial<Record<Role, string>> = {};
	const why: Partial<Record<Role, string>> = {};
	const problems = Object.keys(answer).filter((k) => !(k in choices)).map((k) => `${k.slice(0, 40)} was not asked`);
	for (const [role, list] of Object.entries(choices) as [Role, string[]][]) {
		const a = answer[role];
		const pick = a && typeof a === "object" && !Array.isArray(a) ? (a as Record<string, unknown>) : undefined;
		if (!pick) problems.push(`no pick for ${role}`);
		else if (typeof pick.model !== "string" || !list.includes(pick.model)) problems.push(`${role}: ${JSON.stringify(pick.model)?.slice(0, 60)} is not on its list`);
		else if (typeof pick.why !== "string" || !pick.why.trim()) problems.push(`${role}: no why`);
		else {
			models[role] = pick.model;
			why[role] = oneLine(pick.why, 200);
		}
	}
	return { models, why, ...(problems.length ? { problem: oneLine(problems.join("; "), 300) } : {}) };
}

/** A new step's `modelWhy` from the picks: who chose its model, or why the picker did not. Undefined for a role it was not asked. */
export function pickedWhy(job: Pick<Job, "picks">, role: Role, model: string): string | undefined {
	const p = job.picks;
	if (!p) return undefined;
	if (p.models[role] === model) return `the model picker chose it: ${p.why[role] ?? ""} (ADR 0037)`;
	if (p.asked.includes(role) && p.models[role] === undefined) return `the model picker did not pick (${p.problem ?? "no answer"}): the role's own model (ADR 0037)`;
	return undefined;
}
