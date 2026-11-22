import { type CrewConfig, PICK_ROLES, sameModel } from "./config.ts";
import { jobRepo } from "./decisions.ts";
import { runsOnClaudeCode } from "./gate-proof.ts";
import { cleanModelText, withoutFindings } from "./issues.ts";
import { checkMove } from "./pick-back.ts";
import { levelOf } from "./reasoning.ts";
import { pickModeWhy } from "./pick-mode.ts";
import { type Phase, parsePhases } from "./pick-phases.ts";
import { reviewVerdict } from "./prompts.ts";
import { folderKey } from "./run-options.ts";
import { ranWork } from "./sandbox.ts";
import type { Job, PickMove, Role } from "./types.ts";

/**
 * The model picker's picks (ADR 0037): which lists are still to pick for a job, first and later, the picker's `crew-picks` answer
 * checked against them, the `modelWhy` a step gets for its picked (or not picked) model, and each entry's past results in the job's
 * folder (#374). Pure: src/flow-pick.ts runs the step and reads the job files.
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
 * `model` is exactly an entry of its list (level included) and it has a `why`; every other case adds to `problem`, never throws. With
 * `tried` (the worker entry that ran the round that came back, #414), the worker's optional `move` is checked against its pick
 * (`checkMove`): a wrong one adds to `problem` and the pick stays; a right one is returned as `move`.
 */
export function parsePicks(text: string, choices: Choices, tried?: string, ask: Phase[] = []): Omit<Picks, "asked"> {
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
	let move: PickMove | undefined;
	const problems = Object.keys(answer).filter((k) => !(k in choices) && !(k === "phases" && ask.length)).map((k) => `${k.slice(0, 40)} was not asked`);
	const phased = ask.length ? parsePhases(answer.phases, ask) : undefined; // ADR 0046
	if (phased) problems.push(...phased.problems);
	for (const [role, list] of Object.entries(choices) as [Role, string[]][]) {
		const a = answer[role];
		const pick = a && typeof a === "object" && !Array.isArray(a) ? (a as Record<string, unknown>) : undefined;
		if (!pick) problems.push(`no pick for ${role}`);
		else if (typeof pick.model !== "string" || !list.includes(pick.model)) problems.push(`${role}: ${JSON.stringify(pick.model)?.slice(0, 60)} is not on its list`);
		else if (typeof pick.why !== "string" || !pick.why.trim()) problems.push(`${role}: no why`);
		else {
			models[role] = pick.model;
			why[role] = oneLine(pick.why, 200);
			if (role === "worker" && tried && pick.move !== undefined) {
				const wrong = checkMove(pick.move, pick.model, tried);
				if (wrong) problems.push(`worker: ${wrong}`);
				else move = pick.move as PickMove; // checkMove proved it is one of PICK_MOVES
			}
		}
	}
	return { models, why, ...(move ? { move } : {}), ...(phased?.phases ? { phases: phased.phases } : {}), ...(problems.length ? { problem: oneLine(problems.join("; "), 300) } : {}) };
}

/**
 * A new step's `modelWhy` from the picks: who chose its model, or why the picker did not. Undefined for a role it was not asked. A
 * picker step's says the job's pick mode (#381).
 */
export function pickedWhy(job: Pick<Job, "picks" | "pickMode" | "pickSkips">, role: Role, model: string): string | undefined {
	if (role === "picker") return job.pickMode || !job.pickSkips ? pickModeWhy(job.pickMode) : "the picker decides the plan and review skips (ADR 0046)";
	const p = job.picks;
	if (!p) return undefined;
	if (p.models[role] === model) return `the model picker chose it: ${p.why[role] ?? ""} (ADR 0037)`;
	if (p.asked.includes(role) && p.models[role] === undefined) return `the model picker did not pick (${p.problem ?? "no answer"}): the role's own model (ADR 0037)`;
	return undefined;
}

/** How many of the folder's last done jobs `pastResults` counts (#374). */
export const PAST_PICK_JOBS = 20;

const approves = (output: string | undefined) => reviewVerdict(withoutFindings(output ?? "")) === "APPROVE";
const round2 = (x: number) => Math.round(x * 100) / 100;

/**
 * Each reviewer model's approve rate as the first review of a worker (#423): over `jobs`, for every worker model in a job, the review
 * that ends that worker's first round (as `pastResults` reads it), each review step once, on every worker. A worker line compares its
 * approvals with the sum of these rates over its own first reviews, so a worker run under strict reviewers does not look weaker than
 * the same worker under lenient ones.
 */
function reviewerRates(jobs: Job[]): Map<string, number> {
	const tally = new Map<string, { approved: number; count: number }>();
	for (const j of jobs) {
		const reviews = j.steps.filter((s) => s.role === "reviewer" && s.status === "done");
		const firsts = new Set<Job["steps"][number]>();
		for (const model of new Set(j.steps.filter((s) => s.role === "worker" && s.status === "done").map((s) => s.model))) {
			const from = Math.min(...j.steps.filter((s) => s.role === "worker" && s.status === "done" && s.model === model).map((s) => s.round));
			const first = reviews.findLast((s) => s.round === from);
			if (first) firsts.add(first);
		}
		for (const r of firsts) {
			const t = tally.get(r.model) ?? { approved: 0, count: 0 };
			tally.set(r.model, { approved: t.approved + (approves(r.output) ? 1 : 0), count: t.count + 1 });
		}
	}
	return new Map([...tally].map(([model, t]) => [model, t.approved / t.count]));
}

/**
 * One line per list entry (#374): how the entry did in the last `PAST_PICK_JOBS` done jobs of `job`'s folder (its main checkout, so a
 * worktree job counts) created before `job`, or "no past jobs". A job counts for an entry when one of its done steps of that role ran
 * on exactly that entry (a fallback step counts for the model it ran on). Worker and reviewer: from that role's first round on the
 * entry, was the first review an approve (the flow's rule: a REQUEST CHANGES with no [must] item approves; a person's approve does not
 * count; a worker line also gives how many its reviewers would approve at their usual rate here, `reviewerRates`, #423), how many review rounds ran, and the role's mean cost per job on the entry, over the jobs whose steps all have a cost (#419: 0 is not
 * measured). Planner: the job count and the mean cost only (#412): the first
 * review depends on the worker and the reviewer, not on the plan.
 */
export function pastResults(jobs: Job[], job: Pick<Job, "id" | "repo" | "baseRepo" | "createdAt">, lists: Choices): string[] {
	const folder = folderKey(jobRepo(job));
	const recent = jobs
		.filter((j) => j.status === "done" && j.id !== job.id && j.createdAt < job.createdAt && folderKey(jobRepo(j)) === folder)
		.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
		.slice(0, PAST_PICK_JOBS);
	const rate = reviewerRates(recent);
	return (Object.entries(lists) as [Role, string[]][]).flatMap(([role, list]) =>
		list.map((entry) => {
			let count = 0;
			let approved = 0;
			let expected = 0;
			let reviewed = 0;
			let rounds = 0;
			let cost = 0;
			let measured = 0;
			// #419: a job with a step of cost 0 has a spend the engine did not measure; it stays out of the mean, not in it as free.
			const addCost = (own: Job["steps"]) => {
				if (own.some((s) => !(s.cost > 0))) return;
				measured++;
				cost += own.reduce((sum, s) => sum + s.cost, 0);
			};
			for (const j of recent) {
				const own = j.steps.filter((s) => s.role === role && s.status === "done" && s.model === entry);
				if (!own.length) continue;
				if (role === "planner") {
					count++;
					addCost(own);
					continue;
				}
				const from = Math.min(...own.map((s) => s.round));
				const reviews = j.steps.filter((s) => s.role === "reviewer" && s.status === "done" && s.round >= from);
				const first = role === "reviewer" ? own.find((s) => s.round === from) : reviews.findLast((s) => s.round === from);
				count++;
				if (first && approves(first.output)) approved++;
				if (first && role === "worker") {
					reviewed++;
					expected += rate.get(first.model) ?? 0;
				}
				rounds += new Set(reviews.map((s) => s.round)).size;
				addCost(own);
			}
			if (!count) return `- ${role} ${entry}: no past jobs`;
			const perJob = measured ? `$${(cost / measured).toFixed(2)} per job${measured < count ? ` (${count - measured} with no measured cost left out)` : ""}` : "cost unknown";
			if (role === "planner") return `- ${role} ${entry}: ${count} ${count === 1 ? "job" : "jobs"}, ${perJob}`;
			// #423: the reviewers that ran the worker's first reviews, at their usual approve rate here, would approve `expected` of them.
			const against = role === "worker" && reviewed ? ` (${round2(expected)} expected from those reviewers)` : "";
			const counts = `${count} ${count === 1 ? "job" : "jobs"}, ${approved} approved by their first review${against}`;
			return `- ${role} ${entry}: ${counts}, ${round2(rounds / count)} review rounds, ${perJob}`;
		}),
	);
}

/** `pastResults` from the job files `read` gives. Job files it cannot read give one line that says so: a pick never stops for them. */
export function readPastResults(read: () => Job[], job: Pick<Job, "id" | "repo" | "baseRepo" | "createdAt">, lists: Choices): string[] {
	try {
		return pastResults(read(), job, lists);
	} catch (e) {
		return [`past results unknown: crew could not read its job files (${(e instanceof Error ? e.message : String(e)).slice(0, 200)})`];
	}
}

/**
 * An entry's relative cost in its role's list (#410). `median` is the median cost of its done steps. An entry with no step has none:
 * it is placed `above` the same model at a lower level, or `below` the same model at a higher level, whose median is known.
 */
export interface CostRank {
	rank: number;
	of: number;
	median?: number;
	above?: string;
	below?: string;
}

const median = (xs: number[]): number => {
	const s = [...xs].sort((a, b) => a - b);
	const mid = s.length >> 1;
	return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

type Placed = { entry: string; at: number; tier: -1 | 0 | 1; level: number; median?: number; above?: string; below?: string };

/**
 * For each role's list, each entry's `CostRank`: ranked entries first from the cheapest, then the entries with none (`undefined`) in
 * list order. The median counts the done steps of that role on exactly that entry, in every folder and every job status, that have a
 * cost: a cost of 0 is a spend the engine did not measure (#419: Claude Code with no `total_cost_usd`, a Pi model with no price), not a free
 * step. An entry with no such step is placed against the same model (`sameModel`) at another level that has steps: just above the dearest lower level, else
 * just below the cheapest higher level. With none, or with no level on the entry, it has no rank. Equal medians share a rank.
 */
export function costRanks(jobs: Job[], lists: Choices): Partial<Record<Role, Map<string, CostRank | undefined>>> {
	const out: Partial<Record<Role, Map<string, CostRank | undefined>>> = {};
	for (const [role, list] of Object.entries(lists) as [Role, string[]][]) {
		const costs = new Map<string, number[]>();
		for (const j of jobs) for (const s of j.steps) if (s.role === role && s.status === "done" && s.cost > 0 && list.includes(s.model)) costs.set(s.model, [...(costs.get(s.model) ?? []), s.cost]);
		const known = [...costs].map(([entry, xs]) => ({ entry, median: median(xs), level: levelOf(entry) }));
		const placed: Placed[] = known.map((k) => ({ entry: k.entry, at: k.median, tier: 0, level: k.level ?? 0, median: k.median }));
		const unranked: string[] = [];
		for (const entry of list) {
			if (costs.has(entry)) continue;
			const level = levelOf(entry);
			const same = level === undefined ? [] : known.filter((k) => k.level !== undefined && sameModel(k.entry, entry));
			const lower = same.filter((k) => (k.level ?? 0) < (level ?? 0)).sort((a, b) => b.median - a.median)[0];
			const higher = same.filter((k) => (k.level ?? 0) > (level ?? 0)).sort((a, b) => a.median - b.median)[0];
			if (level !== undefined && lower) placed.push({ entry, at: lower.median, tier: 1, level, above: lower.entry });
			else if (level !== undefined && higher) placed.push({ entry, at: higher.median, tier: -1, level, below: higher.entry });
			else unranked.push(entry);
		}
		placed.sort((a, b) => a.at - b.at || a.tier - b.tier || a.level - b.level);
		const ranks = new Map<string, CostRank | undefined>();
		placed.forEach((p, i) => {
			const prev = placed[i - 1];
			const rank = prev && p.tier === 0 && prev.tier === 0 && prev.at === p.at ? (ranks.get(prev.entry)?.rank ?? i + 1) : i + 1;
			ranks.set(p.entry, { rank, of: placed.length, ...(p.median !== undefined ? { median: p.median } : {}), ...(p.above ? { above: p.above } : {}), ...(p.below ? { below: p.below } : {}) });
		});
		for (const entry of unranked) ranks.set(entry, undefined);
		out[role] = ranks;
	}
	return out;
}

/** The picker prompt's line for each entry of each list, in the order `costRanks` gives: its cost rank, or "cost unknown". */
export function costLines(ranks: ReturnType<typeof costRanks>): Choices {
	const out: Choices = {};
	for (const [role, entries] of Object.entries(ranks) as [Role, Map<string, CostRank | undefined>][]) {
		out[role] = [...entries].map(([entry, r]) => {
			if (!r) return `- ${entry} (cost unknown)`;
			const at = `cost rank ${r.rank} of ${r.of}`;
			if (r.median !== undefined) return `- ${entry} (${at}, median $${r.median.toFixed(2)} per step)`;
			return r.above
				? `- ${entry} (${at}, no steps yet: it costs more than ${r.above}, the same model at a lower level)`
				: `- ${entry} (${at}, no steps yet: it costs less than ${r.below}, the same model at a higher level)`;
		});
	}
	return out;
}

/**
 * What the picker's prompt gets for each entry (#410): `past` (`readPastResults`) and `entries`, each list's lines with the cost rank
 * (`costLines`), and `ranks` (`costRanks`, the ladder's cost order, #414; none when the job files were unusable). The job files are read once. Job files it cannot read,
 * or of a wrong shape (`readJob` refuses them, #420), give "cost unknown" on every entry and the "past results unknown" line: a pick never stops for them. The job's own steps never count (a bench replay must not see its own result).
 */
export function readPickFacts(read: () => Job[], job: Pick<Job, "id" | "repo" | "baseRepo" | "createdAt">, lists: Choices): { past: string[]; entries: Choices; ranks?: ReturnType<typeof costRanks> } {
	const cache: { jobs?: Job[] } = {};
	const past = readPastResults(() => (cache.jobs ??= read()), job, lists);
	try {
		if (cache.jobs) {
			const ranks = costRanks(cache.jobs.filter((j) => j.id !== job.id), lists);
			return { past, entries: costLines(ranks), ranks };
		}
	} catch {
		// a job that passed `readJob` but breaks costRanks: the lines below say "cost unknown", as for a job file crew cannot read
	}
	const entries: Choices = {};
	for (const [role, list] of Object.entries(lists) as [Role, string[]][]) entries[role] = list.map((m) => `- ${m} (cost unknown)`);
	return { past, entries };
}
