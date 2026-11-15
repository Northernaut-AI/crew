import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { asksNewCap } from "../src/panel/ui/render.js";
import { PLAN6, tinyCrew } from "./fake-crew.ts";

/** A step the engine stopped at its own budget (the Claude Code engine's --max-budget-usd): the cap, not a failure. */
const stoppedAtBudget = () => {
	throw Object.assign(new Error("over budget: Claude Code stopped at the step's budget (--max-budget-usd: the job's cost cap or crew's spending cap)"), { cost: 0.5, overBudget: true as const });
};

describe("a step the engine stops at its budget", () => {
	test("the job waits as over budget, with its place kept, and goes on with a higher cap; it is not failed", async () => {
		const m = tinyCrew({ planner: [PLAN6], worker: [stoppedAtBudget, "W"], reviewer: ["Verdict: APPROVE"] });
		const started = await m.crew.start("a task", "/repo");
		const stopped = await m.crew.approve(started.id);
		assert.equal(stopped.status, "over_budget", stopped.note ?? "(none)");
		assert.equal(stopped.resumeFrom, "working");
		assert.match(stopped.note ?? "", /^over budget: Claude Code stopped at the step's budget/);
		assert.ok(stopped.costTotal >= 0.5, "the step's cost counts");
		const view = { ...stopped, costCap: stopped.costTotal }; // the engine stops a step at what is left of the cap
		assert.equal(asksNewCap(view), true, "the panel asks for a new cap, also when the cost is not above the cap by a cent");
		assert.equal(asksNewCap({ ...view, note: "crew's spending cap for all jobs is reached" }), false, "the spending cap for all jobs is another question");
		const again = await m.crew.resume(started.id, 10);
		assert.equal(again.status, "awaiting_push_approval", again.note ?? "(none)");
		assert.equal(again.costCap, 10);
	});

	test("any other step error still fails the job", async () => {
		const m = tinyCrew({ planner: [PLAN6], worker: [() => { throw new Error("Provider error: 529 overloaded"); }] });
		const started = await m.crew.start("a task", "/repo");
		const stopped = await m.crew.approve(started.id);
		assert.equal(stopped.status, "failed");
		assert.equal(stopped.resumeFrom, "working");
	});
});
