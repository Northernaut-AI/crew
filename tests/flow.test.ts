import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { DEFAULTS, loadConfig, vendor } from "../src/config.ts";
import { parsePiJson } from "../src/engine.ts";
import { Crew } from "../src/flow.ts";
import { parseVerdict } from "../src/prompts.ts";
import { Store } from "../src/store.ts";
import type { Actions, Engine, StepRequest, StepResult } from "../src/types.ts";

const home = mkdtempSync(join(tmpdir(), "crew-"));
after(() => rmSync(home, { recursive: true, force: true }));

/** Scripted engine: replies per role in order; can crash once to test resume. */
class FakeEngine implements Engine {
	calls: StepRequest[] = [];
	private readonly replies: Record<string, string[]>;
	crashOn?: string;
	constructor(replies: Record<string, string[]>) {
		this.replies = replies;
	}
	async runStep(req: StepRequest): Promise<StepResult> {
		this.calls.push(req);
		if (this.crashOn === req.role) {
			this.crashOn = undefined;
			throw new Error("process killed");
		}
		return { text: this.replies[req.role]?.shift() ?? "", cost: 0.1 };
	}
}

class FakeActions implements Actions {
	pushed: string[] = [];
	commits = true;
	async prepareBranch() {}
	async hasCommits() {
		return this.commits;
	}
	async pushAndOpenPr(_repo: string, branch: string) {
		this.pushed.push(branch);
		return "https://github.com/x/y/pull/1";
	}
}

const cfg = () => DEFAULTS;
const make = (engine: Engine, actions = new FakeActions()) => ({ crew: new Crew(new Store(home), engine, actions, cfg), actions });

describe("crew flow", () => {
	test("plan waits for approval; approve runs work+review; second approval pushes", async () => {
		const engine = new FakeEngine({ planner: ["PLAN"], worker: ["did it"], reviewer: ["Verdict: APPROVE"] });
		const { crew, actions } = make(engine);
		let job = await crew.start("add README section", "/repo");
		assert.equal(job.status, "awaiting_plan_approval");
		assert.equal(engine.calls.length, 1);
		job = await crew.approve(job.id);
		assert.equal(job.status, "awaiting_push_approval");
		assert.deepEqual(engine.calls.map((c) => c.role), ["planner", "worker", "reviewer"]);
		assert.equal(actions.pushed.length, 0, "nothing pushed before approval");
		job = await crew.approve(job.id);
		assert.equal(job.status, "done");
		assert.equal(actions.pushed[0], job.branch);
	});

	test("reviewer REQUEST CHANGES loops back with feedback, capped at maxReviewRounds", async () => {
		const no = "Verdict: REQUEST CHANGES\n- [must] fix x";
		const engine = new FakeEngine({ planner: ["P"], worker: ["w1", "w2", "w3"], reviewer: [no, no, no] });
		const { crew } = make(engine);
		let job = await crew.start("t", "/repo");
		job = await crew.approve(job.id);
		assert.equal(job.status, "needs_human");
		assert.equal(job.round, DEFAULTS.maxReviewRounds);
		const second = engine.calls.filter((c) => c.role === "worker")[1];
		assert.match(second.prompt, /fix x/, "worker gets reviewer feedback");
	});

	test("crash mid-step: resume continues the same session", async () => {
		const engine = new FakeEngine({ planner: ["P"], worker: ["w"], reviewer: ["Verdict: APPROVE"] });
		engine.crashOn = "worker";
		const { crew } = make(engine);
		let job = await crew.start("t", "/repo");
		job = await crew.approve(job.id);
		assert.equal(job.status, "failed");
		const crashed = job.steps.find((s) => s.role === "worker")!;
		assert.equal(crashed.status, "running");
		// what `crew resume` does for a failed job
		const store = new Store(home);
		const saved = store.load(job.id);
		assert.equal(saved.resumeFrom, "working", "failure remembers where to continue");
		saved.status = saved.resumeFrom!;
		store.save(saved);
		job = await crew.resume(job.id);
		assert.equal(job.status, "awaiting_push_approval");
		const workerCalls = engine.calls.filter((c) => c.role === "worker");
		assert.equal(workerCalls.length, 2);
		assert.equal(workerCalls[1].sessionId, workerCalls[0].sessionId, "same session");
		assert.equal(workerCalls[1].resume, true);
		assert.equal(job.note, undefined, "old error note cleared after recovery");
		assert.equal(job.resumeFrom, undefined);
		assert.equal(engine.calls.filter((c) => c.role === "planner").length, 1, "plan not redone");
	});

	test("NEEDS HUMAN and missing verdict stop for a human", async () => {
		const a = make(new FakeEngine({ planner: ["P"], worker: ["w"], reviewer: ["Verdict: NEEDS HUMAN (Tier 2)"] }));
		let job = await a.crew.approve((await a.crew.start("t", "/repo")).id);
		assert.equal(job.status, "awaiting_push_approval");
		assert.match(job.note ?? "", /Tier 2/);
		const b = make(new FakeEngine({ planner: ["P"], worker: ["w"], reviewer: ["looks fine"] }));
		job = await b.crew.approve((await b.crew.start("t", "/repo")).id);
		assert.equal(job.status, "needs_human");
	});

	test("worker with no commits stops; cost cap stops", async () => {
		const actions = new FakeActions();
		actions.commits = false;
		const a = make(new FakeEngine({ planner: ["P"], worker: ["w"] }), actions);
		let job = await a.crew.approve((await a.crew.start("t", "/repo")).id);
		assert.equal(job.status, "needs_human");
		const b = new Crew(new Store(home), new FakeEngine({ planner: ["P"] }), new FakeActions(), () => ({ ...DEFAULTS, costCapUsd: 0.05 }));
		job = await b.approve((await b.start("t", "/repo")).id);
		assert.equal(job.status, "over_budget");
	});

	test("approve is refused in the wrong state", async () => {
		const { crew } = make(new FakeEngine({ planner: ["P"] }));
		const job = await crew.reject((await crew.start("t", "/repo")).id);
		await assert.rejects(crew.approve(job.id), /nothing to approve/);
	});
});

describe("helpers", () => {
	test("parseVerdict", () => {
		assert.equal(parseVerdict("x\nVerdict: APPROVE\n"), "APPROVE");
		assert.equal(parseVerdict("**Verdict:** REQUEST CHANGES"), "REQUEST CHANGES");
		assert.equal(parseVerdict("Verdict: NEEDS HUMAN (Tier 2)"), "NEEDS HUMAN");
		assert.equal(parseVerdict("I approve"), undefined);
	});
	test("vendor and config guards", () => {
		assert.equal(vendor("github-copilot/claude-sonnet-5.5"), "claude");
		assert.equal(vendor("github-copilot/gpt-6-sol"), "gpt");
		assert.notEqual(vendor(DEFAULTS.models.worker), vendor(DEFAULTS.models.reviewer));
		assert.equal(loadConfig(home), DEFAULTS);
	});
	test("parsePiJson takes the last assistant text and sums cost", () => {
		const s = [
			'{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"first"}],"usage":{"cost":{"total":0.01}}}}',
			'{"type":"message_end","message":{"role":"toolResult","content":"x"}}',
			'{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"final"}],"usage":{"cost":{"total":0.02}}}}',
		].join("\n");
		const r = parsePiJson(s);
		assert.equal(r.text, "final");
		assert.ok(Math.abs(r.cost - 0.03) < 1e-9);
	});
});
