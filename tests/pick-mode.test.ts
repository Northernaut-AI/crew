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

	test("moderate names a number for many files, and cost and best keep their text (#413)", () => {
		assert.match(pickRule("moderate"), /a plan that changes 6 files or more/);
		assert.doesNotMatch(pickRule("moderate"), /changes many files/);
		assert.match(pickRule("moderate"), /Before the plan exists, judge the size from the task\./);
		assert.match(pickRule("moderate"), /Tier 2 files/);
		assert.doesNotMatch(pickRule("moderate"), /a round that came back/, "#414: a round that came back has its own rule table, not a lean stronger");
		assert.match(pickRule("moderate"), /Lean stronger for a step that touches Tier 2 files or a plan that changes 6 files or more\./);
		assert.equal(pickRule("moderate").split("\n").length, 3);
		assert.equal(
			pickRule("cost").split("\n")[2],
			"Pick a stronger entry only when the task clearly needs it, for example a change across many files, a security or data risk, or work that the cheaper entries cannot do. When in doubt, pick the cheaper entry. No past jobs is no evidence: it is not a reason to skip an entry. Judge it from the task.",
		);
		assert.equal(
			pickRule("best"),
			[
				"For each role below, pick the entry that will do this task best.",
				"Best means right the first time: a plan that covers the whole task, code that passes the tests and the review in its first round, a review that finds the real problems. An extra round costs more than a stronger entry.",
				"Cost is never a reason to pick a weaker entry. An entry is one model at one reasoning level (the part after the colon). Only when two entries will do the task equally well, pick the one at the lower level.",
			].join("\n"),
		);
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
