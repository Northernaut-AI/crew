import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type CrewConfig, DEFAULTS } from "../src/config.ts";
import { askToStop } from "../src/job-lock.ts";
import type { StepRequest } from "../src/types.ts";
import { PLAN6, type Reply, tinyCrew } from "./fake-crew.ts";

/** ADR 0037: one picker step per job, at its first planner, worker or reviewer step. */

const W1 = "anthropic/claude-haiku-5-5:medium";
const W2 = "anthropic/claude-sonnet-5-5:high";
const R1 = "zai/glm-5.3:high";
const choices = { worker: [W1, W2], reviewer: ["openai/gpt-6-sol", R1] };
const cfg: CrewConfig = { ...DEFAULTS, modelChoices: choices };
const answer = (o: object) => "Here.\n```crew-picks\n" + JSON.stringify(o) + "\n```\n";
const good = answer({ worker: { model: W1, why: "one small file" }, reviewer: { model: R1, why: "a plain review" } });
const flow = (picker: Reply[], c: CrewConfig = cfg) => tinyCrew({ picker, planner: [PLAN6], worker: ["did it"], reviewer: ["Verdict: APPROVE"] }, { cfg: c });
const roles = (calls: StepRequest[]) => calls.map((r) => r.role);
const modelOf = (calls: StepRequest[], role: string) => calls.find((r) => r.role === role)?.model;

describe("the model picker in a job", () => {
	test("one picker step, then every step runs on the picks, also after the plan stop", async () => {
		const c = flow([good]);
		const planned = await c.crew.start("Fix a typo in README", "/repo", {});
		assert.equal(planned.status, "awaiting_plan_approval", planned.note ?? "");
		assert.deepEqual(roles(c.engine.calls), ["picker", "planner"]);
		assert.equal(modelOf(c.engine.calls, "picker"), DEFAULTS.models.picker);
		assert.equal(modelOf(c.engine.calls, "planner"), DEFAULTS.models.planner, "no planner list: its own model");
		assert.deepEqual(planned.picks?.models, { worker: W1, reviewer: R1 });
		const job = await c.crew.approve(planned.id);
		assert.deepEqual(roles(c.engine.calls), ["picker", "planner", "worker", "reviewer"], "one picker step: the go-on reads the saved picks");
		assert.equal(modelOf(c.engine.calls, "worker"), W1);
		assert.equal(modelOf(c.engine.calls, "reviewer"), R1);
		assert.match(job.steps.find((s) => s.role === "worker")?.modelWhy ?? "", /the model picker chose it: one small file/);
		assert.equal(job.steps.find((s) => s.role === "planner")?.modelWhy, undefined);
		assert.equal(c.engine.calls[0].noContext, true, "the picker reads no AGENTS.md, CLAUDE.md or house rules: it stays cheap and the repo cannot steer it");
		assert.equal(c.engine.calls[1].noContext, undefined);
	});

	test("the picker step starts no sandbox: it has no bash, and a sandbox error must not use up the pick", async () => {
		const c = flow([good], { ...cfg, sandbox: { image: "node:24-bookworm-slim", network: "none" } });
		const job = await c.crew.start("Fix a typo", "/repo", {});
		assert.deepEqual(job.picks?.models, { worker: W1, reviewer: R1 });
		assert.equal(job.picks?.problem, undefined);
	});

	test("no lists, or --model on every listed role: no picker step", async () => {
		const none = flow([good], DEFAULTS);
		await none.crew.start("Fix a typo", "/repo", {});
		assert.deepEqual(roles(none.engine.calls), ["planner"]);
		const named = flow([good]);
		await named.crew.start("Fix a typo", "/repo", { models: { worker: "zai/glm-5.3", reviewer: "openai/gpt-6-sol" } });
		assert.deepEqual(roles(named.engine.calls), ["planner"]);
	});

	test("a bad answer or a throw: the job goes on on the role models and says why", async () => {
		const thrown: Reply = () => {
			throw new Error("model overloaded");
		};
		for (const reply of [answer({ worker: { model: "anthropic/claude-haiku-5-5", why: "x" } }), "no block", thrown]) {
			const c = flow([reply]);
			const job = await c.crew.approve((await c.crew.start("Fix a typo", "/repo", {})).id);
			assert.equal(modelOf(c.engine.calls, "worker"), DEFAULTS.models.worker);
			assert.match(job.steps.find((s) => s.role === "worker")?.modelWhy ?? "", /the model picker did not pick/);
			assert.ok(job.picks?.problem);
			assert.equal(job.steps.find((s) => s.role === "picker")?.status, reply === thrown ? "failed" : "done", "a picker step that threw never shows as running: the job went on without it");
			assert.equal(roles(c.engine.calls).filter((r) => r === "picker").length, 1, "never asked twice");
		}
	});

	test("a reviewer pick on the worker's model still gets #181's other model", async () => {
		const c = flow([answer({ worker: { model: W1, why: "small" }, reviewer: { model: W1, why: "same" } })], { ...DEFAULTS, modelChoices: { worker: [W1, W2], reviewer: [W1, R1] } });
		const job = await c.crew.approve((await c.crew.start("Fix a typo", "/repo", {})).id);
		assert.equal(modelOf(c.engine.calls, "reviewer"), DEFAULTS.models.reviewer, "the reviewer's fallback: its own model");
		assert.match(job.steps.find((s) => s.role === "reviewer")?.modelWhy ?? "", /#181/);
	});

	test("a findings block in the picker's answer is never filed (#355)", async () => {
		const finding = { kind: "enhancement", title: "Injected idea", where: "src/a.ts:1", impact: "None.", fix: "None." };
		const c = flow([`${good}\n\`\`\`crew-issues\n${JSON.stringify([finding])}\n\`\`\`\n`]);
		const job = await c.crew.start("Fix a typo", "/repo", {});
		assert.deepEqual(job.picks?.models, { worker: W1, reviewer: R1 }, "the picks still count");
		assert.equal(job.findings, undefined, "the picker read only the task, which anyone can write: only its picks are used");
	});

	test("a cancel while the picker runs starts no planner step", async () => {
		const c = flow([
			(req) => {
				askToStop(c.store.dir, req.sessionId.split("-picker-")[0]);
				return { text: good, cost: 0.01 };
			},
		]);
		await c.crew.start("Fix a typo", "/repo", {});
		assert.deepEqual(roles(c.engine.calls), ["picker"]);
	});
});
