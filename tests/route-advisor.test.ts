import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { defaultRun, modelFamily, routeAdvice, type RouteRun } from "../src/route-advisor.ts";
import { pickerPrompt } from "../src/prompts.ts";
import type { Job } from "../src/types.ts";
import { PLAN6, tinyCrew } from "./fake-crew.ts";
import { tempDir } from "./helpers/temp.ts";

/** ADR 0053: optional route advice from model-orchestrator for the model picker. */

const candidate = (provider: string, model: string, status = "unknown") => ({ provider, model, quota: { status, windows: [] } });
const answer = (chain: ReturnType<typeof candidate>[], selected: ReturnType<typeof candidate> | null = chain[0] ?? null) => JSON.stringify({ selected, fallback_chain: chain });

/** A fake `route` that records its arguments and answers per task type. */
function fakeRun(byTask: Record<string, string>): { run: RouteRun; calls: string[][] } {
	const calls: string[][] = [];
	const run: RouteRun = async (args) => {
		calls.push(args);
		const task = args[args.indexOf("--task-type") + 1];
		const out = byTask[task];
		if (out === undefined) throw new Error(`no answer for ${task}`);
		return out;
	};
	return { run, calls };
}

const LISTS = {
	worker: ["anthropic/claude-sonnet-5-5:high", "openai-codex/gpt-6.2-sol", "zai/glm-5.3:high"],
	reviewer: ["openai/gpt-6.3-astra:high", "anthropic/claude-opus-5-5"],
};

describe("modelFamily", () => {
	test("drops the provider prefix and the level, and names the model-orchestrator provider", () => {
		assert.deepEqual(modelFamily("anthropic/claude-sonnet-5-5:high"), { id: "claude-sonnet-5-5", provider: "claude" });
		assert.deepEqual(modelFamily("openai-codex/gpt-6.2-sol"), { id: "gpt-6.2-sol", provider: "codex" });
		assert.deepEqual(modelFamily("openai/gpt-6.3-astra:xhigh"), { id: "gpt-6.3-astra", provider: "codex" });
		assert.deepEqual(modelFamily("google-gemini-cli/gemini-4-neon"), { id: "gemini-4-neon", provider: "gemini" });
		assert.deepEqual(modelFamily("google/gemini-4-carbon:high"), { id: "gemini-4-carbon", provider: "gemini" });
		assert.deepEqual(modelFamily("zai/glm-5.3:high"), { id: "glm-5.3", provider: undefined });
		assert.deepEqual(modelFamily("claude-opus-5-5"), { id: "claude-opus-5-5", provider: undefined });
	});
});

describe("routeAdvice", () => {
	test("unset: no call, the lists as they are, no lines", async () => {
		const { run, calls } = fakeRun({});
		const out = await routeAdvice(LISTS, { run });
		assert.deepEqual(out, { choices: LISTS, lines: [] });
		assert.equal(calls.length, 0);
	});

	test("asks route per role with the task type, each list provider, and the worker's provider as the review author", async () => {
		const { run, calls } = fakeRun({ coding: answer([candidate("claude", "claude-sonnet-5-5")]), review: answer([candidate("codex", "gpt-6.3-astra")]), architecture_refactor: answer([]) });
		await routeAdvice({ ...LISTS, planner: ["anthropic/claude-opus-5-5", "openai/gpt-6.3-astra"] }, { script: "/x/orchestrator_job.py", workerModel: "anthropic/claude-sonnet-5-5:high", run });
		const byTask = Object.fromEntries(calls.map((a) => [a[a.indexOf("--task-type") + 1], a]));
		assert.deepEqual(byTask.coding, ["/x/orchestrator_job.py", "route", "--task-type", "coding", "--allow-provider", "claude", "--allow-provider", "codex"]);
		assert.deepEqual(byTask.review, ["/x/orchestrator_job.py", "route", "--task-type", "review", "--allow-provider", "codex", "--allow-provider", "claude", "--author-provider", "claude"]);
		assert.ok(byTask.architecture_refactor);
	});

	test("suggests the first route candidate that is one of crew's own entries", async () => {
		const { run } = fakeRun({ coding: answer([candidate("codex", "gpt-6.2-sol"), candidate("claude", "claude-sonnet-5-5")]), review: answer([candidate("codex", "gpt-9-unknown"), candidate("claude", "claude-opus-5-5")]) });
		const out = await routeAdvice(LISTS, { script: "s", workerModel: LISTS.worker[0], run });
		assert.deepEqual(out.choices, LISTS);
		assert.deepEqual(out.lines, [
			"worker: model-orchestrator suggests openai-codex/gpt-6.2-sol (task coding).",
			"reviewer: model-orchestrator suggests anthropic/claude-opus-5-5 (task review).",
		]);
	});

	test("drops the entries of a provider whose quota is exhausted, and suggests from the rest", async () => {
		const { run } = fakeRun({ coding: answer([candidate("claude", "claude-sonnet-5-5", "exhausted"), candidate("codex", "gpt-6.2-sol", "available")]), review: answer([candidate("codex", "gpt-6.3-astra")]) });
		const out = await routeAdvice(LISTS, { script: "s", workerModel: LISTS.worker[0], run });
		assert.deepEqual(out.choices.worker, ["openai-codex/gpt-6.2-sol", "zai/glm-5.3:high"]);
		assert.deepEqual(out.choices.reviewer, ["openai/gpt-6.3-astra:high"], "quota is per provider: the reviewer's claude entry leaves too");
		assert.deepEqual(out.lines, [
			"worker: model-orchestrator reports claude quota exhausted; left out anthropic/claude-sonnet-5-5:high.",
			"worker: model-orchestrator suggests openai-codex/gpt-6.2-sol (task coding).",
			"reviewer: model-orchestrator reports claude quota exhausted; left out anthropic/claude-opus-5-5.",
			"reviewer: model-orchestrator suggests openai/gpt-6.3-astra:high (task review).",
		]);
	});

	test("never drops the last entry: when every entry's provider is exhausted the list stays", async () => {
		const { run } = fakeRun({ review: answer([candidate("codex", "gpt-6.3-astra", "exhausted"), candidate("claude", "claude-opus-5-5", "exhausted")], null) });
		const out = await routeAdvice({ reviewer: LISTS.reviewer }, { script: "s", workerModel: "openai/gpt-6.2-sol", run });
		assert.deepEqual(out.choices.reviewer, LISTS.reviewer);
		assert.deepEqual(out.lines, ["reviewer: model-orchestrator reports every entry's provider quota exhausted; the list stays as it is."]);
	});

	test("a role with no provider model-orchestrator knows is not asked", async () => {
		const { run, calls } = fakeRun({});
		const out = await routeAdvice({ worker: ["zai/glm-5.3:high", "zai/glm-5.3:low"] }, { script: "s", run });
		assert.equal(calls.length, 0);
		assert.deepEqual(out.lines, []);
	});

	test("a failed call, unreadable JSON or a wrong shape leaves the list and says why in one line", async () => {
		for (const [out, why] of [[undefined, "no answer for coding"], ["not json", "its answer is not JSON"], [JSON.stringify({ selected: 3 }), "its answer has no candidates"]] as const) {
			const { run } = fakeRun(out === undefined ? {} : { coding: out });
			const got = await routeAdvice({ worker: LISTS.worker }, { script: "s", run });
			assert.deepEqual(got.choices, { worker: LISTS.worker });
			assert.equal(got.lines.length, 1);
			assert.match(got.lines[0], new RegExp(`^worker: model-orchestrator could not route: .*${why}`));
		}
	});

	test("model text in a line is one line, without control characters, and cut", async () => {
		const { run } = fakeRun({});
		const long = `boom\n\u0007${"x".repeat(400)}`;
		const got = await routeAdvice({ worker: LISTS.worker }, { script: "s", run: async () => { throw new Error(long); } });
		assert.ok(!/[\u0000-\u001f]/.test(got.lines[0]));
		assert.ok(got.lines[0].length <= 300);
	});
});

describe("routeAdvice: the review's author", () => {
	test("in a pick that also picks the worker, the author is the worker suggestion's provider", async () => {
		const { run, calls } = fakeRun({ coding: answer([candidate("codex", "gpt-6.2-sol")]), review: answer([candidate("claude", "claude-opus-5-5")]) });
		await routeAdvice(LISTS, { script: "s", workerModel: "anthropic/claude-sonnet-5-5:high", run });
		const review = calls.find((a) => a.includes("review"))!;
		assert.equal(review[review.indexOf("--author-provider") + 1], "codex", "the suggested worker, not the configured default");
	});

	test("with no worker suggestion in the pick, the author is the worker's current model", async () => {
		const { run, calls } = fakeRun({ review: answer([candidate("claude", "claude-opus-5-5")]) });
		await routeAdvice(LISTS, { script: "s", workerModel: "openai/gpt-6.2-sol", run });
		const review = calls.find((a) => a.includes("review"))!;
		assert.equal(review[review.indexOf("--author-provider") + 1], "codex");
	});

	test("an exhausted worker candidate is not the review's author", async () => {
		const { run, calls } = fakeRun({ coding: answer([candidate("claude", "claude-sonnet-5-5", "exhausted"), candidate("codex", "gpt-6.2-sol")], null), review: answer([]) });
		await routeAdvice(LISTS, { script: "s", run });
		const review = calls.find((a) => a.includes("review"))!;
		assert.equal(review[review.indexOf("--author-provider") + 1], "codex");
	});

	test("a reviewer with no known author is not asked: model-orchestrator refuses a review without one", async () => {
		for (const workerModel of [undefined, "zai/glm-5.3:high"]) {
			const { run, calls } = fakeRun({});
			const out = await routeAdvice({ reviewer: LISTS.reviewer }, { script: "s", workerModel, run });
			assert.equal(calls.length, 0, String(workerModel));
			assert.deepEqual(out, { choices: { reviewer: LISTS.reviewer }, lines: [] });
		}
	});

	test("the suggestion takes the entry at the candidate's effort when it is listed", async () => {
		const c = { ...candidate("claude", "claude-sonnet-5-5"), effort: "high" };
		const { run } = fakeRun({ coding: answer([c]) });
		const out = await routeAdvice({ worker: ["anthropic/claude-sonnet-5-5:low", "anthropic/claude-sonnet-5-5:high"] }, { script: "s", run });
		assert.deepEqual(out.lines, ["worker: model-orchestrator suggests anthropic/claude-sonnet-5-5:high (task coding)."]);
	});

	test("a provider prefix named like an Object property is no provider", () => {
		assert.equal(modelFamily("constructor/x").provider, undefined);
		assert.equal(modelFamily("toString/x").provider, undefined);
	});

	test("a line stays one line of at most 300 characters even when redaction lengthens it", async () => {
		const got = await routeAdvice({ worker: LISTS.worker }, { script: "s", run: async () => { throw new Error("x@y.co ".repeat(60)); } });
		assert.ok(!/[\u0000-\u001f]/.test(got.lines[0]));
		assert.ok(got.lines[0].length <= 300, String(got.lines[0].length));
	});
});

describe("the picker prompt", () => {
	test("shows the advice lines as data, and says the pick mode still decides", () => {
		const job = { id: "j1", task: "t", pickMode: undefined } as unknown as Job;
		const prompt = pickerPrompt(job, { worker: LISTS.worker }, false, { advice: ["worker: model-orchestrator suggests openai-codex/gpt-6.2-sol (task coding)."] });
		assert.match(prompt, /Route advice from model-orchestrator/);
		assert.match(prompt, /```\nworker: model-orchestrator suggests openai-codex\/gpt-6\.2-sol \(task coding\)\.\n```/);
		assert.doesNotMatch(pickerPrompt(job, { worker: LISTS.worker }, false, {}), /Route advice/);
	});
});

describe("a job with CREW_MODEL_ORCHESTRATOR set (real python, fake script)", () => {
	const python = process.platform === "win32" ? "python" : "python3";
	const hasPython = spawnSync(python, ["--version"]).status === 0;
	const W = ["anthropic/claude-sonnet-5-5:high", "openai-codex/gpt-6.2-sol"];
	const R = ["openai/gpt-6.3-astra:high", "anthropic/claude-opus-5-5"];

	test("the picker gets the advice, an exhausted provider's entry leaves the saved list, the step runs on crew's entry", { skip: !hasPython && `no ${python}` }, async (t) => {
		const dir = tempDir("crew-route-");
		const script = join(dir, "orchestrator_job.py");
		writeFileSync(script, [
			"import json, sys",
			"task = sys.argv[sys.argv.index('--task-type') + 1]",
			"q = lambda s: {'status': s, 'windows': []}",
			"chain = {'coding': [{'provider': 'claude', 'model': 'claude-sonnet-5-5', 'quota': q('exhausted')}, {'provider': 'codex', 'model': 'gpt-6.2-sol', 'quota': q('available')}],",
			"         'review': [{'provider': 'codex', 'model': 'gpt-6.3-astra', 'quota': q('unknown')}]}.get(task, [])",
			"print(json.dumps({'selected': chain[0] if chain else None, 'fallback_chain': chain}))",
			"sys.exit(0 if chain else 1)",
		].join("\n"));
		const was = process.env.CREW_MODEL_ORCHESTRATOR;
		process.env.CREW_MODEL_ORCHESTRATOR = script;
		t.after(() => (was === undefined ? delete process.env.CREW_MODEL_ORCHESTRATOR : (process.env.CREW_MODEL_ORCHESTRATOR = was)));
		const picks = "Here.\n```crew-picks\n" + JSON.stringify({ worker: { model: W[1], why: "quota" }, reviewer: { model: R[0], why: "other family" } }) + "\n```\n";
		const c = tinyCrew({ picker: [picks], planner: [PLAN6] }, { cfg: { ...DEFAULTS, modelChoices: { worker: W, reviewer: R } } });
		const job = await c.crew.start("Fix a typo", "/repo", {});
		const prompt = c.engine.calls.find((r) => r.role === "picker")?.prompt ?? "";
		assert.match(prompt, /worker: model-orchestrator reports claude quota exhausted; left out anthropic\/claude-sonnet-5-5:high\./);
		assert.match(prompt, /worker: model-orchestrator suggests openai-codex\/gpt-6\.2-sol \(task coding\)\./);
		assert.match(prompt, /reviewer: model-orchestrator suggests openai\/gpt-6\.3-astra:high \(task review\)\./);
		assert.doesNotMatch(prompt, /- anthropic\/claude-sonnet-5-5:high/, "the exhausted entry is not offered");
		assert.deepEqual(job.picks?.lists?.worker, [W[1]]);
		assert.deepEqual(job.picks?.models, { worker: W[1], reviewer: R[0] });
	});

	test("defaultRun reads the JSON of a route that exits 1, and rejects one that prints none", { skip: !hasPython && `no ${python}` }, async () => {
		const dir = tempDir("crew-route-");
		const script = join(dir, "orchestrator_job.py");
		writeFileSync(script, "import json, sys\nprint(json.dumps({'selected': None, 'fallback_chain': [{'provider': 'claude', 'model': 'm', 'quota': {'status': 'exhausted'}}]}))\nsys.exit(1)\n");
		assert.match(await defaultRun([script, "route"]), /"exhausted"/);
		const quiet = join(dir, "quiet.py");
		writeFileSync(quiet, "import sys\nsys.stderr.write('Independent review requires --author-provider.')\nsys.exit(2)\n");
		await assert.rejects(defaultRun([quiet, "route"]), /Independent review requires/);
	});

	test("a script that is not there: the pick goes on with crew's lists and says why", { skip: !hasPython && `no ${python}` }, async (t) => {
		const was = process.env.CREW_MODEL_ORCHESTRATOR;
		process.env.CREW_MODEL_ORCHESTRATOR = join(tempDir("crew-route-"), "missing.py");
		t.after(() => (was === undefined ? delete process.env.CREW_MODEL_ORCHESTRATOR : (process.env.CREW_MODEL_ORCHESTRATOR = was)));
		const picks = "Here.\n```crew-picks\n" + JSON.stringify({ worker: { model: W[0], why: "x" }, reviewer: { model: R[1], why: "y" } }) + "\n```\n";
		const c = tinyCrew({ picker: [picks], planner: [PLAN6] }, { cfg: { ...DEFAULTS, modelChoices: { worker: W, reviewer: R } } });
		const job = await c.crew.start("Fix a typo", "/repo", {});
		assert.match(c.engine.calls.find((r) => r.role === "picker")?.prompt ?? "", /worker: model-orchestrator could not route: /);
		assert.deepEqual(job.picks?.lists, { worker: W, reviewer: R });
		assert.deepEqual(job.picks?.models, { worker: W[0], reviewer: R[1] });
	});
});
