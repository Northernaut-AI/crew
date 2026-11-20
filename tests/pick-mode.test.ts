import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkPickMode, PICK_MODE_LABELS, PICK_MODES, pickModeArg, pickModeWhy, pickRule } from "../src/pick-mode.ts";

/** #381: the pick mode of the model picker (ADR 0037). */

describe("the pick mode", () => {
	test("the three modes pass the check; anything else is refused with the place it came from", () => {
		assert.deepEqual([...PICK_MODES], ["cost", "moderate", "best"]);
		for (const m of PICK_MODES) assert.equal(checkPickMode(m, "pickMode"), m);
		for (const bad of ["cheap", undefined, 1]) assert.throws(() => checkPickMode(bad, "pickMode"), /pickMode must be one of cost, moderate, best/);
		assert.deepEqual(PICK_MODE_LABELS, { cost: "Cost effective", moderate: "Moderate", best: "The best" });
	});

	test("--pick-mode on a command line", () => {
		assert.equal(pickModeArg([]), undefined);
		assert.equal(pickModeArg(["task", "--pick-mode", "moderate"]), "moderate");
		assert.throws(() => pickModeArg(["--pick-mode"]), /--pick-mode must be one of/);
		assert.throws(() => pickModeArg(["--pick-mode", "cheap"]), /--pick-mode must be one of/);
	});

	test("no mode is the best rule; cost and moderate have their own", () => {
		assert.equal(pickRule(undefined), pickRule("best"));
		assert.equal(pickRule("best").split("\n").length, 3);
		assert.match(pickRule("cost"), /cheapest entry that can do this task/);
		assert.doesNotMatch(pickRule("cost"), /Cost is never a reason/);
		assert.match(pickRule("moderate"), /Lean stronger for a step that touches Tier 2 files/);
		assert.doesNotMatch(pickRule("moderate"), /Cost is never a reason/);
	});

	test("cost and moderate say that no past jobs is not a reason to skip an entry (#411)", () => {
		const NO_PAST = /No past jobs is no evidence: it is not a reason to skip an entry\. Judge it from the task\./;
		for (const mode of ["cost", "moderate"] as const) {
			assert.match(pickRule(mode), NO_PAST);
			assert.equal(pickRule(mode).split("\n").length, 3);
		}
		assert.doesNotMatch(pickRule("best"), /past jobs/);
		assert.doesNotMatch(pickRule(undefined), /past jobs/);
	});

	test("the picker step's why names the mode", () => {
		assert.equal(pickModeWhy("cost"), "mode: cost effective (ADR 0037)");
		assert.equal(pickModeWhy(undefined), "mode: the best (ADR 0037)");
	});
});
