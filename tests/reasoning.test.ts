import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sameModel } from "../src/config.ts";
import { REASONING_LEVELS as PANEL_LEVELS, splitModel as panelSplit } from "../src/panel/ui/models.js";
import { levelOf, REASONING_LEVELS, splitModel } from "../src/reasoning.ts";
import { higherLevel } from "../src/review-model.ts";

const NAMES = ["anthropic/claude-opus-5-5:high", "anthropic/claude-opus-5-5", "x/y:free", "a:b:max", "x/y:", ":low", "x/y:High", "x/y:xhigh", "plain"];

describe("reasoning levels (#416)", () => {
	test("src/ and the panel's browser copy have the same list, in the same order", () => {
		assert.deepEqual([...REASONING_LEVELS], PANEL_LEVELS);
	});

	test("splitModel gives what the panel's splitModel gives", () => {
		for (const n of NAMES) assert.deepEqual(splitModel(n), panelSplit(n), n);
	});

	test("splitModel keeps a tail that is not a level in the name", () => {
		assert.deepEqual(splitModel("x/y:free"), { id: "x/y:free", level: "" });
		assert.deepEqual(splitModel("a:b:max"), { id: "a:b", level: "max" });
	});

	test("levelOf is the place in the list", () => {
		REASONING_LEVELS.forEach((l, i) => assert.equal(levelOf(`m:${l}`), i));
		assert.equal(levelOf("m"), undefined);
		assert.equal(levelOf("m:free"), undefined);
	});

	test("sameModel and higherLevel read every level of the list", () => {
		for (const l of REASONING_LEVELS) {
			assert.ok(sameModel(`m:${l}`, "m"), l);
			assert.ok(sameModel(higherLevel(`m:${l}`), "m"), l);
		}
		assert.ok(!sameModel("m:free", "m"));
		assert.equal(higherLevel("m"), "m:high");
		assert.equal(higherLevel("m:high"), "m:xhigh");
		assert.equal(higherLevel("m:max"), "m:max");
	});
});
