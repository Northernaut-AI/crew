import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PICK_MODE_LABELS, PICK_MODES } from "../src/pick-mode.ts";
import { canChangePickMode, PICK_MODE_OPTIONS, pickModeChange, pickModeCopy, pickModeLabel, pickModeSelect } from "../src/panel/ui/pick-mode.js";
import { modelChoicesSection } from "../src/panel/ui/model-choices.js";

/** #381: the pick mode in the panel. */

describe("the panel's pick mode", () => {
	test("the same modes and labels as src/pick-mode.ts", () => {
		assert.deepEqual(PICK_MODE_OPTIONS, PICK_MODES.map((m) => [m, PICK_MODE_LABELS[m]]));
		assert.equal(pickModeLabel(undefined), "The best");
		assert.equal(pickModeLabel("cost"), "Cost effective");
	});

	test("the select: the saved mode chosen, and Default (Settings) first in a job sheet", () => {
		const s = pickModeSelect("s-pick-mode", "moderate", { initial: "moderate", disabled: true });
		assert.match(s, /^<select id="s-pick-mode"/);
		assert.match(s, /<option value="moderate" selected>Moderate<\/option>/);
		assert.match(s, /data-initial="moderate"/);
		assert.match(s, / disabled/);
		assert.doesNotMatch(s, /Default \(Settings\)/);
		assert.match(pickModeSelect("x", undefined), /<option value="best" selected>/);
		const job = pickModeSelect("nj-pick-mode", undefined, { withDefault: true });
		assert.match(job, /<select[^>]*><option value="" selected>Default \(Settings\)<\/option><option value="cost">/);
	});

	test("a Settings save sends the mode only when it changed, never in a folder scope", () => {
		assert.deepEqual(pickModeChange("cost", "best", ""), { pickMode: "cost" });
		assert.deepEqual(pickModeChange("best", "best", ""), {});
		assert.deepEqual(pickModeChange("cost", "best", "/repo"), {});
	});

	test("Change pick mode: while a job with a picker runs or waits; never CI, a finished job or no picker", () => {
		const base = { id: "j1", status: "awaiting_plan_approval", pickMode: "cost" };
		assert.equal(canChangePickMode(base), true);
		assert.equal(canChangePickMode({ ...base, status: "working", runner: 1 }), true);
		assert.equal(canChangePickMode({ ...base, ci: {} }), false);
		assert.equal(canChangePickMode({ ...base, status: "done" }), false);
		assert.equal(canChangePickMode({ id: "j1", status: "awaiting_plan_approval" }), false);
		assert.equal(canChangePickMode({ id: "j1", status: "needs_human", picks: { lists: { worker: ["a", "b"] } } }), true);
		assert.match(pickModeCopy(base).body, /^Now: Cost effective\. The change applies from this job's next pick/);
		assert.equal(pickModeCopy(base).confirm, "Set mode");
	});

	test("Settings, Models: Pick for inside the picker's fold, disabled in a folder scope", () => {
		const row = () => "";
		const on = modelChoicesSection({ modelChoices: { worker: ["a/b", "a/c"] }, pickMode: "cost" }, "", row);
		const lists = on.slice(on.indexOf('<div class="pick-lists">'));
		assert.match(lists, /id="s-pick-mode"[^>]*data-initial="cost"/);
		assert.match(lists, /<option value="cost" selected>/);
		assert.doesNotMatch(lists, /id="s-pick-mode"[^>]* disabled/);
		assert.match(modelChoicesSection({}, "/repo", row), /id="s-pick-mode"[^>]* disabled/);
	});
});
