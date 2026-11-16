import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ALLOWED_TOOLS, applyPicks, DEFAULTS, jobConfig } from "../src/config.ts";
import { configModels } from "../src/gate-proof.ts";
import { checkSettings } from "../src/settings.ts";
import { laterPick, parsePicks, pickedWhy, routableChoices } from "../src/model-picks.ts";
import { stepModel } from "../src/review-model.ts";
import { prBody } from "../src/flow-steps.ts";
import { judgeModel } from "../src/flow-judge.ts";
import type { Job, Role } from "../src/types.ts";

/** ADR 0037: the model picker. */

describe("the picker role", () => {
	test("has no tools and the strongest default model: its picks decide every role step", () => {
		assert.deepEqual(ALLOWED_TOOLS.picker, []);
		assert.deepEqual(DEFAULTS.tools.picker, []);
		assert.equal(DEFAULTS.models.picker, "anthropic/claude-opus-5-5:medium");
		assert.equal(checkSettings({ models: { picker: "zai/glm-5.3:low" } }).models?.picker, "zai/glm-5.3:low");
	});

	test("configModels holds every modelChoices entry, so the gate proof covers any pick", () => {
		const models = configModels({ ...DEFAULTS, modelChoices: { reviewer: ["zai/glm-5.3:high", "openai/gpt-6-sol"] } });
		assert.ok(models.includes("zai/glm-5.3:high"));
		assert.ok(models.includes(DEFAULTS.models.picker));
	});
});

const choices = { worker: ["anthropic/claude-haiku-5-5:medium", "anthropic/claude-sonnet-5-5:high"], reviewer: ["openai/gpt-6-sol", "zai/glm-5.3:high"] };
const answer = (o: object) => "ok\n```crew-picks\n" + JSON.stringify(o) + "\n```\n";
type Picks = NonNullable<Job["picks"]>;

describe("the picks", () => {
	test("keeps exact list entries only", () => {
		const p = parsePicks(answer({ worker: { model: "anthropic/claude-haiku-5-5:medium", why: "one small file" }, reviewer: { model: "openai/gpt-6-sol", why: "x" } }), choices);
		assert.deepEqual(p.models, { worker: "anthropic/claude-haiku-5-5:medium", reviewer: "openai/gpt-6-sol" });
		assert.equal(p.why.worker, "one small file");
		assert.equal(p.problem, undefined);
		for (const spelling of ["anthropic/claude-haiku-5-5", "Anthropic/claude-haiku-5-5:medium", " anthropic/claude-haiku-5-5:medium"]) {
			const q = parsePicks(answer({ worker: { model: spelling, why: "w" }, reviewer: { model: "openai/gpt-6-sol", why: "x" } }), choices);
			assert.deepEqual(q.models, { reviewer: "openai/gpt-6-sol" }, spelling);
			assert.match(q.problem ?? "", /worker/);
		}
	});

	test("a role it was not asked, a missing role, no why: dropped, with a problem", () => {
		const p = parsePicks(answer({ worker: { model: "anthropic/claude-sonnet-5-5:high", why: "" }, planner: { model: "a/b", why: "x" } }), choices);
		assert.deepEqual(p.models, {});
		assert.match(p.problem ?? "", /planner/);
		assert.match(p.problem ?? "", /reviewer/);
	});

	test("no block, two blocks, bad JSON, not an object: no picks and a problem", () => {
		for (const t of ["none", answer({}) + answer({}), "```crew-picks\n{oops\n```", "```crew-picks\n[1]\n```"]) {
			const p = parsePicks(t, choices);
			assert.deepEqual(p.models, {}, t);
			assert.ok(p.problem, t);
		}
	});

	test("routableChoices: not in CI, not twice, not over --model", () => {
		const cfg = { modelChoices: choices };
		assert.deepEqual(Object.keys(routableChoices(cfg, { models: { worker: "a/b" } })), ["reviewer"]);
		assert.deepEqual(routableChoices(cfg, { ci: {} as Job["ci"] }), {});
		assert.deepEqual(routableChoices(cfg, { picks: { asked: [], models: {}, why: {} } }), {});
		assert.deepEqual(routableChoices({}, {}), {});
	});

	test("routableChoices: a claude job drops levels Claude Code refuses", () => {
		const cfg = { modelChoices: { worker: ["anthropic/claude-haiku-5-5:minimal", "anthropic/claude-sonnet-5-5", "zai/glm-5.3:minimal"] } };
		assert.deepEqual(routableChoices(cfg, { engine: "claude" }).worker, ["anthropic/claude-sonnet-5-5", "zai/glm-5.3:minimal"]); // zai runs on Pi
		assert.equal(routableChoices(cfg, { engine: "pi" }).worker?.length, 3);
		assert.deepEqual(routableChoices({ modelChoices: { worker: ["anthropic/a:off", "anthropic/b"] } }, { engine: "claude" }), {}, "one entry left: nothing to pick");
	});

	test("applyPicks: a pick wins over settings, never over --model; the fallback becomes the role's own model", () => {
		const cfg = { ...DEFAULTS, fallbacks: { worker: "anthropic/claude-haiku-5-5:high" } };
		const job: { picks: Picks } = { picks: { asked: ["worker"], models: { worker: "anthropic/claude-haiku-5-5:medium" }, why: { worker: "small" } } };
		const out = applyPicks(cfg, job);
		assert.equal(out.models.worker, "anthropic/claude-haiku-5-5:medium");
		assert.equal(out.fallbacks?.worker, DEFAULTS.models.worker, "the old fallback was the picked model: it becomes the role's own, no error");
		assert.deepEqual(applyPicks(out, job), out, "idempotent");
		assert.equal(applyPicks(cfg, { ...job, models: { worker: "zai/glm-5.3" } }).models.worker, cfg.models.worker);
		const same = applyPicks({ ...DEFAULTS, fallbacks: { worker: "zai/glm-5.3" } }, { picks: { asked: ["worker"], models: { worker: "anthropic/claude-sonnet-5-5:high" }, why: {} } });
		assert.equal(same.fallbacks?.worker, "zai/glm-5.3", "a pick of the role's own model at another level keeps its fallback");
		assert.equal(jobConfig(cfg, job).models.worker, "anthropic/claude-haiku-5-5:medium", "jobConfig lays the picks on");
		assert.equal(applyPicks(cfg, {}), cfg);
	});

	test("pickedWhy says who chose", () => {
		const job = { picks: { asked: ["worker", "reviewer"] as Role[], models: { worker: "w/1" }, why: { worker: "small" }, problem: "no pick for reviewer" } };
		assert.match(pickedWhy(job, "worker", "w/1") ?? "", /chose it: small/);
		assert.match(pickedWhy(job, "reviewer", "r/0") ?? "", /did not pick \(no pick for reviewer\)/);
		assert.equal(pickedWhy(job, "planner", "p/0"), undefined);
		assert.equal(pickedWhy({}, "worker", "w/1"), undefined);
	});
});

describe("allowSameModelReview: #181 off when the owner says so", () => {
	const W = "anthropic/claude-sonnet-5-5";
	const writer = () => ({ id: "j1", task: "t", repo: "/r", branch: "crew/j1", round: 2, status: "reviewing", costTotal: 0, costCap: 5, steps: [{ role: "worker", round: 1, sessionId: "s", model: W, status: "done", startedAt: "", cost: 0 }] }) as unknown as Job;
	const cfg = { ...DEFAULTS, models: { ...DEFAULTS.models, reviewer: W }, fallbacks: { reviewer: "zai/glm-5.3" } };

	test("on: the reviewer keeps the worker's model, and the PR body says so", () => {
		const job = writer();
		const r = stepModel(job, "reviewer", { ...cfg, allowSameModelReview: true });
		assert.equal(r.model, W);
		assert.match(r.modelWhy ?? "", /allowSameModelReview is on, so the review runs on it \(#181 off\)/);
		assert.equal(job.sameModelReview, "allowed");
		assert.match(prBody(job), /The review used the same model that wrote the code: allowSameModelReview is on \(#181 off\)\./);
		assert.doesNotMatch(prBody(job), /higher reasoning level/);
	});

	test("off (absent): #181 moves the review as before", () => {
		const job = writer();
		assert.equal(stepModel(job, "reviewer", cfg).model, "zai/glm-5.3");
		assert.equal(job.sameModelReview, undefined);
	});
});

describe("review fixes (ADR 0037)", () => {
	test("routableChoices: never once a work step ran (the picker runs at the job's first step only)", () => {
		const cfg = { modelChoices: choices };
		const step = (role: Role) => ({ role, round: 1, sessionId: "s", model: "m", status: "done" as const, startedAt: "", cost: 0 });
		assert.deepEqual(routableChoices(cfg, { steps: [step("planner")] }), {}, "lists added in the middle of a job never move it");
		assert.deepEqual(Object.keys(routableChoices(cfg, { steps: [step("triager")] })), ["worker", "reviewer"], "a triager step has no bash: still the first step");
	});

	test("laterPick: after the plan once, then each round that came back, from the first pick's lists only", () => {
		const step = (role: Role, round = 1) => ({ role, round, sessionId: "s", model: "m", status: "done" as const, startedAt: "", cost: 0 });
		const lists = { planner: ["p/1", "p/2"], ...choices };
		const first: Picks = { asked: ["planner", "worker", "reviewer"], models: {}, why: {}, lists, round: 1 };
		assert.equal(laterPick({ picks: first, steps: [], round: 1 }, false), undefined, "no plan yet");
		assert.deepEqual(laterPick({ picks: first, steps: [step("planner")], round: 1 }, false), { choices, after: "plan" }, "the planner is not asked again");
		const afterPlan: Picks = { ...first, after: "plan" };
		assert.equal(laterPick({ picks: afterPlan, steps: [step("planner")], round: 1 }, false), undefined, "after the plan only once");
		const ran = [step("planner"), step("worker"), step("reviewer")];
		assert.equal(laterPick({ picks: afterPlan, steps: ran, round: 2 }, false), undefined, "a round nobody sent back (a base merge) keeps the picks");
		assert.deepEqual(laterPick({ picks: afterPlan, steps: ran, round: 2 }, true), { choices, after: "review" });
		assert.equal(laterPick({ picks: { ...afterPlan, after: "review", round: 2 }, steps: ran, round: 2 }, true), undefined, "once per round");
		assert.equal(laterPick({ picks: { ...afterPlan, lists: { reviewer: choices.reviewer } }, steps: ran, round: 2 }, true), undefined, "no worker list: nothing to move up");
		assert.equal(laterPick({ picks: { asked: ["worker"], models: {}, why: {} }, steps: [step("planner")], round: 1 }, false), undefined, "a job from before the update: no lists saved, no later pick");
	});

	test("judgeModel lays the job's picks on: the judge never runs on the picked writer's model", () => {
		const job: { picks: Picks } = { picks: { asked: ["worker"], models: { worker: DEFAULTS.models.reviewer }, why: {} } };
		const judge = judgeModel(DEFAULTS, job);
		assert.notEqual(judge.model, DEFAULTS.models.reviewer);
		assert.equal(judgeModel(DEFAULTS).model, DEFAULTS.models.reviewer, "no picks: as before");
	});
});
