import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CrewConfig, DEFAULTS } from "../src/config.ts";
import { newJob } from "../src/flow-new-job.ts";
import { pickModels } from "../src/flow-pick.ts";
import { pickRule } from "../src/pick-mode.ts";
import type { Job, Step, StepRequest } from "../src/types.ts";
import { PLAN6, type Reply, tinyCrew } from "./fake-crew.ts";
import { tempDir } from "./helpers/temp.ts";

/** ADR 0046: the picker's first answer also decides the plan and review skips; crew applies it under its own rules. */

const W1 = "anthropic/claude-haiku-5-5:medium";
const W2 = "anthropic/claude-sonnet-5-5:high";
const R1 = "zai/glm-5.3:high";
const lists: CrewConfig = { ...DEFAULTS, modelChoices: { worker: [W1, W2], reviewer: ["openai/gpt-6-sol", R1] } };
const answer = (o: object) => "Here.\n```crew-picks\n" + JSON.stringify(o) + "\n```\n";
const both = { plan: { skip: true, why: "a typo" }, review: { skip: true, why: "a typo" } };
const done = (output: string): Step => ({ role: "picker", round: 1, sessionId: "s", model: DEFAULTS.models.picker, status: "done", startedAt: "", cost: 0, output });

describe("the picker decides the phase skips", () => {
	const home = tempDir("crew-pickskips-home-");
	const repo = tempDir("crew-pickskips-repo-");
	const job = (opts: Parameters<typeof newJob>[3] = {}, cfg: CrewConfig = DEFAULTS): Job => ({ ...newJob("Fix a typo in README", repo, cfg, opts, home), pickSkips: true });
	const run = async (j: Job, cfg: CrewConfig, reply: string | Error, prompts: string[] = []) => {
		const runStep = async (prompt: string): Promise<Step> => {
			prompts.push(prompt);
			if (reply instanceof Error) throw reply;
			return done(reply);
		};
		return pickModels(j, cfg, "planner", runStep, () => {}, () => [], home);
	};

	test("phases only, with no model list: one picker step, both skips set, no lists saved", async () => {
		const j = job(), prompts: string[] = [];
		assert.equal(await run(j, DEFAULTS, answer({ phases: both }), prompts), true);
		assert.equal(prompts.length, 1);
		assert.deepEqual([j.skipPlan, j.skipReview], [true, true]);
		assert.deepEqual(j.picks?.asked, []);
		assert.equal(j.picks?.lists, undefined, "no list, so no Change pick mode");
		assert.deepEqual(j.picks?.phases, both);
		assert.equal(j.picks?.problem, undefined);
	});

	test("lists and phases are one pick", async () => {
		const j = job({}, lists), prompts: string[] = [];
		const reply = answer({ worker: { model: W1, why: "small" }, reviewer: { model: R1, why: "plain" }, phases: { plan: { skip: false, why: "unclear" }, review: { skip: true, why: "tiny" } } });
		assert.equal(await run(j, lists, reply, prompts), true);
		assert.equal(prompts.length, 1);
		assert.deepEqual(j.picks?.models, { worker: W1, reviewer: R1 });
		assert.deepEqual([j.skipPlan, j.skipReview], [undefined, true]);
		assert.deepEqual(j.picks?.asked, ["worker", "reviewer"]);
		assert.equal(j.picks?.problem, undefined);
	});

	test("the prompt names the phases, and with no list it asks for no model", async () => {
		const prompts: string[] = [];
		await run(job({ skipReview: true }), DEFAULTS, answer({ phases: { plan: { skip: false, why: "x" } } }), prompts);
		assert.match(prompts[0], /^plan: skip the planner step/m);
		assert.doesNotMatch(prompts[0], /^review: skip/m, "a phase already skipped is not asked");
		assert.match(prompts[0], /"phases":\{"plan":/);
		assert.doesNotMatch(prompts[0], /Pick one of/);
		assert.ok(!prompts[0].includes(pickRule()), "no pick rule when there is no model to pick");
		const withLists: string[] = [];
		await run(job({}, lists), lists, "", withLists);
		assert.match(withLists[0], /Pick one of/);
		assert.ok(withLists[0].includes(pickRule()));
	});

	test("a job that may not skip, with no list: no picker step", async () => {
		const prompts: string[] = [];
		assert.equal(await run(job({ issue: 7 }), DEFAULTS, answer({ phases: both }), prompts), false);
		assert.equal(await run(job({ ci: {} }), DEFAULTS, answer({ phases: both }), prompts), false);
		assert.deepEqual(prompts, []);
	});

	test("a throw, no block or a bad shape skips nothing and says why", async () => {
		for (const reply of [new Error("model overloaded"), "no block", answer({ phases: { plan: { skip: "yes", why: "x" }, review: { skip: true } } })]) {
			const j = job();
			assert.equal(await run(j, DEFAULTS, reply), true);
			assert.deepEqual([j.skipPlan, j.skipReview], [undefined, undefined]);
			assert.ok(j.picks?.problem, `a problem for ${String(reply).slice(0, 20)}`);
		}
	});

	test("a review skip is dropped when the push approval is skipped too", async () => {
		const j = job({ skipPushApproval: true });
		await run(j, DEFAULTS, answer({ phases: both }));
		assert.deepEqual([j.skipPlan, j.skipReview], [true, undefined]);
		assert.match(j.picks?.problem ?? "", /push approval is skipped too/);
	});

	test("headless mode drops the review skip: the job would go on to the push with no person (final review)", async () => {
		writeFileSync(join(home, "settings.json"), JSON.stringify({ headless: true }));
		try {
			const j = job();
			await run(j, DEFAULTS, answer({ phases: both }));
			assert.deepEqual([j.skipPlan, j.skipReview], [true, undefined]);
			assert.match(j.picks?.problem ?? "", /headless/);
		} finally {
			rmSync(join(home, "settings.json"), { force: true });
		}
	});

	test("a pick is made once", async () => {
		const j = job(), prompts: string[] = [];
		await run(j, DEFAULTS, answer({ phases: both }), prompts);
		assert.equal(await run(j, DEFAULTS, answer({ phases: both }), prompts), false);
		assert.equal(prompts.length, 1);
	});
});

describe("the first pick runs before the plan can be skipped", () => {
	const flow = (picker: Reply[]) => tinyCrew({ picker, planner: [PLAN6], worker: ["did it"], reviewer: ["Verdict: APPROVE"] });
	const roles = (calls: StepRequest[]) => calls.map((r) => r.role);
	const phases = (plan: boolean, review: boolean) => answer({ phases: { plan: { skip: plan, why: "p" }, review: { skip: review, why: "r" } } });

	test("a plan skip: no planner step, and no plan to approve", async () => {
		const c = flow([phases(true, false)]);
		const job = await c.crew.start("Fix a typo in README", "/repo", { pickSkips: true });
		assert.deepEqual(roles(c.engine.calls), ["picker", "worker", "reviewer"]);
		assert.equal(job.skipPlan, true);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "");
	});

	test("a review skip with the plan kept: the planner runs, the go-on has no reviewer and no second pick", async () => {
		const c = flow([phases(false, true)]);
		const planned = await c.crew.start("Fix a typo in README", "/repo", { pickSkips: true });
		assert.equal(planned.status, "awaiting_plan_approval", planned.note ?? "");
		assert.deepEqual(roles(c.engine.calls), ["picker", "planner"]);
		const job = await c.crew.approve(planned.id);
		assert.deepEqual(roles(c.engine.calls), ["picker", "planner", "worker"], "the saved pick is read: one picker step in all");
		assert.equal(job.skipReview, true);
		assert.equal(job.verdict, undefined, "a skipped review writes no verdict (ADR 0045)");
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "");
	});

	test("both kept: today's steps", async () => {
		const c = flow([phases(false, false)]);
		const job = await c.crew.approve((await c.crew.start("Refactor the engine", "/repo", { pickSkips: true })).id);
		assert.deepEqual(roles(c.engine.calls), ["picker", "planner", "worker", "reviewer"]);
		assert.deepEqual([job.skipPlan, job.skipReview], [undefined, undefined]);
	});

	test("a picker that throws skips nothing: the planner runs", async () => {
		const c = flow([() => { throw new Error("model overloaded"); }]);
		const job = await c.crew.start("Fix a typo", "/repo", { pickSkips: true });
		assert.deepEqual(roles(c.engine.calls), ["picker", "planner"]);
		assert.equal(job.status, "awaiting_plan_approval", job.note ?? "");
		assert.match(job.picks?.problem ?? "", /model overloaded/);
	});

	test("the switch off: no picker step and the planner as before", async () => {
		const c = flow([phases(true, true)]);
		await c.crew.start("Fix a typo", "/repo", {});
		assert.deepEqual(roles(c.engine.calls), ["planner"]);
	});
});
