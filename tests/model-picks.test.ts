import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ALLOWED_TOOLS, DEFAULTS } from "../src/config.ts";
import { configModels } from "../src/gate-proof.ts";
import { checkSettings } from "../src/settings.ts";

/** ADR 0037: the model picker. */

describe("the picker role", () => {
	test("has no tools and a small default model", () => {
		assert.deepEqual(ALLOWED_TOOLS.picker, []);
		assert.deepEqual(DEFAULTS.tools.picker, []);
		assert.equal(DEFAULTS.models.picker, "anthropic/claude-haiku-5-5:low");
		assert.equal(checkSettings({ models: { picker: "zai/glm-5.3:low" } }).models?.picker, "zai/glm-5.3:low");
	});

	test("configModels holds every modelChoices entry, so the gate proof covers any pick", () => {
		const models = configModels({ ...DEFAULTS, modelChoices: { reviewer: ["zai/glm-5.3:high", "openai/gpt-6-sol"] } });
		assert.ok(models.includes("zai/glm-5.3:high"));
		assert.ok(models.includes(DEFAULTS.models.picker));
	});
});
