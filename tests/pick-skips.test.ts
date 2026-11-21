import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type CrewConfig, DEFAULTS } from "../src/config.ts";
import { newJob } from "../src/flow-new-job.ts";
import { pickModels } from "../src/flow-pick.ts";
import { pickRule } from "../src/pick-mode.ts";
import type { Job, Step } from "../src/types.ts";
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

	test("a pick is made once", async () => {
		const j = job(), prompts: string[] = [];
		await run(j, DEFAULTS, answer({ phases: both }), prompts);
		assert.equal(await run(j, DEFAULTS, answer({ phases: both }), prompts), false);
		assert.equal(prompts.length, 1);
	});
});
