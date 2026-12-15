import { execFile } from "node:child_process";
import { cleanModelText } from "./issues.ts";
import type { Role } from "./types.ts";

/**
 * Optional route advice from kogolar/model-orchestrator for the model picker (ADR 0053). With `CREW_MODEL_ORCHESTRATOR` naming its
 * `orchestrator_job.py`, crew asks `route` for each role in a pick: an entry whose provider reports exhausted quota in any of the pick's
 * answers leaves the pick's lists (never a list's last entry), and the first route candidate that is one of crew's own entries becomes a
 * suggestion line for the picker. Advice only: the step still runs in crew's engine, behind the gate, on an entry of crew's list. Any
 * failure leaves the lists as they are.
 */

type Choices = Partial<Record<Role, string[]>>;
/** Runs `python3 <args>` (the script path is `args[0]`) and resolves with its stdout. */
export type RouteRun = (args: string[]) => Promise<string>;

const TASKS: Partial<Record<Role, string>> = { planner: "architecture_refactor", worker: "coding", reviewer: "review" };
const PROVIDERS: Record<string, string> = { anthropic: "claude", openai: "codex", "openai-codex": "codex", google: "gemini", "google-gemini-cli": "gemini" };
const TIMEOUT_MS = 30_000;
const MAX_LINE = 300;

/** A crew model entry's bare model id (no provider prefix, no `:level`) and model-orchestrator's name for its provider, if it has one. */
export function modelFamily(entry: string): { id: string; provider: string | undefined } {
	const slash = entry.indexOf("/");
	const prefix = slash >= 0 ? entry.slice(0, slash) : "";
	return { id: entry.slice(slash + 1).replace(/:[^:/]*$/, ""), provider: Object.hasOwn(PROVIDERS, prefix) ? PROVIDERS[prefix] : undefined };
}

/** One line for the picker: cleaned first (redaction can lengthen it), then whitespace collapsed and cut, so it is one line of at most 300. */
const line = (text: string) => cleanModelText(text, 10_000).replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, MAX_LINE);

/** `route`'s stdout from model-orchestrator. It exits 1 when it selects nothing but still prints its JSON, which holds the quota. */
export const defaultRun: RouteRun = (args) =>
	new Promise((resolve, reject) => {
		execFile(process.platform === "win32" ? "python" : "python3", args, { timeout: TIMEOUT_MS, maxBuffer: 1 << 20, windowsHide: true }, (err, stdout) => {
			if (err && !String(stdout).trim().startsWith("{")) reject(err);
			else resolve(String(stdout));
		});
	});

type Candidate = { provider: string; model: string; effort?: string; quota?: { status?: string } };

function candidatesOf(stdout: string): Candidate[] {
	let data: unknown;
	try {
		data = JSON.parse(stdout);
	} catch {
		throw new Error("its answer is not JSON");
	}
	const d = (data ?? {}) as { selected?: unknown; fallback_chain?: unknown };
	const list = [d.selected, ...(Array.isArray(d.fallback_chain) ? d.fallback_chain : [])];
	const out = list.filter((c): c is Candidate => !!c && typeof c === "object" && typeof (c as Candidate).provider === "string" && typeof (c as Candidate).model === "string");
	if (!out.length && !Array.isArray(d.fallback_chain)) throw new Error("its answer has no candidates");
	return out;
}

/** The entry of `list` a candidate names: same bare id, the candidate's effort as the level when one is listed. */
const entryFor = (c: Candidate, list: string[]) => {
	const same = list.filter((e) => modelFamily(e).id === c.model);
	return same.find((e) => c.effort && e.endsWith(`:${c.effort}`)) ?? same[0];
};

/**
 * The pick's lists after model-orchestrator's advice, and the lines the picker gets as data. Roles are asked planner, worker, reviewer.
 * The review's author is the worker's provider: the worker suggestion's when this pick also picks the worker, else `workerModel`'s; a
 * reviewer with no known author is not asked (model-orchestrator refuses a review without one). Quota is per provider, so an exhausted
 * provider in any answer drops its entries from every list of the pick. Unset `script`: the lists as they are, no lines.
 */
export async function routeAdvice(choices: Choices, opts: { script?: string; workerModel?: string; run?: RouteRun } = {}): Promise<{ choices: Choices; lines: string[] }> {
	if (!opts.script) return { choices, lines: [] };
	const run = opts.run ?? defaultRun;
	const script = opts.script;
	const lines: string[] = [];
	const exhausted = new Set<string>();
	const answers: Partial<Record<Role, { task: string; candidates: Candidate[] }>> = {};
	const ask = async (role: Role, task: string, list: string[], author?: string) => {
		const providers = [...new Set(list.map((e) => modelFamily(e).provider).filter((p): p is string => !!p))];
		const args = [script, "route", "--task-type", task, ...providers.flatMap((p) => ["--allow-provider", p]), ...(author ? ["--author-provider", author] : [])];
		try {
			const candidates = candidatesOf(await run(args));
			for (const c of candidates) if (c.quota?.status === "exhausted") exhausted.add(c.provider);
			answers[role] = { task, candidates };
		} catch (e) {
			lines.push(line(`${role}: model-orchestrator could not route: ${e instanceof Error ? e.message : String(e)}`));
		}
	};
	const known = (role: Role) => (choices[role] ?? []).some((e) => modelFamily(e).provider);
	await Promise.all((["planner", "worker"] as const).filter(known).map((r) => ask(r, TASKS[r]!, choices[r]!)));
	if (known("reviewer")) {
		const workerPick = choices.worker && answers.worker?.candidates.filter((c) => !exhausted.has(c.provider)).map((c) => entryFor(c, choices.worker!)).find(Boolean);
		const author = modelFamily(workerPick ?? opts.workerModel ?? "").provider; // no worker suggestion: the worker's current model
		if (author) await ask("reviewer", TASKS.reviewer!, choices.reviewer!, author);
	}
	const out: Choices = { ...choices };
	for (const [role, list] of Object.entries(choices) as [Role, string[]][]) {
		const kept = list.filter((e) => !exhausted.has(modelFamily(e).provider ?? ""));
		if (!kept.length) lines.push(`${role}: model-orchestrator reports every entry's provider quota exhausted; the list stays as it is.`);
		else if (kept.length < list.length) {
			out[role] = kept;
			const gone = [...exhausted].filter((p) => list.some((e) => modelFamily(e).provider === p));
			lines.push(line(`${role}: model-orchestrator reports ${gone.join(", ")} quota exhausted; left out ${list.filter((e) => !kept.includes(e)).join(", ")}.`));
		}
		const answer = answers[role];
		const pick = answer?.candidates.filter((c) => !exhausted.has(c.provider)).map((c) => entryFor(c, out[role] ?? list)).find(Boolean);
		if (answer && pick) lines.push(line(`${role}: model-orchestrator suggests ${pick} (task ${answer.task}).`));
	}
	return { choices: out, lines };
}
