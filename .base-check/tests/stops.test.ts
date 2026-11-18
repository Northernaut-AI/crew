import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkSettings, updateSettings } from "../src/settings.ts";
import { asks, STOP_IDS, STOPS } from "../src/stops.ts";

describe("one list of stops (ADR 0036)", () => {
	test("every row has an id, a group, a title and what off does; ids are unique", () => {
		assert.ok(STOPS.length >= 20);
		assert.equal(new Set(STOP_IDS).size, STOPS.length);
		for (const s of STOPS) assert.ok(s.id && s.group && s.title && s.off, s.id);
	});

	test("a row asks when it is absent, not when it is false, and never in headless mode", () => {
		assert.equal(asks({}, "pushUrl"), true);
		assert.equal(asks({ askFor: { pushUrl: true } }, "pushUrl"), true);
		assert.equal(asks({ askFor: { pushUrl: false } }, "pushUrl"), false);
		assert.equal(asks({ askFor: { pushUrl: false } }, "mergeCi"), true, "one row only");
		for (const id of STOP_IDS) assert.equal(asks({ headless: true, askFor: { [id]: true } }, id), false, id);
	});

	test("the settings file takes headless and askFor, and refuses what it cannot apply", () => {
		assert.deepEqual(checkSettings({ headless: true, askFor: { mergeCi: false, pushUrl: true } }), { headless: true, askFor: { mergeCi: false, pushUrl: true } });
		assert.throws(() => checkSettings({ askFor: { nope: false } }), /askFor: no row named nope/);
		assert.throws(() => checkSettings({ askFor: { mergeCi: "no" } }), /askFor: mergeCi must be true or false/);
		assert.throws(() => checkSettings({ askFor: [] }), /askFor must be an object of row: true or false/);
		assert.throws(() => checkSettings({ headless: "yes" }), /headless must be true or false/);
	});

	test("the panel sets headless, the rows and runTests; a row save merges, true clears it", () => {
		const next = updateSettings({ askFor: { pushUrl: false } }, { headless: true, askFor: { mergeCi: false }, runTests: true });
		assert.deepEqual(next, { headless: true, askFor: { pushUrl: false, mergeCi: false }, runTests: true });
		assert.deepEqual(updateSettings(next, { headless: false, askFor: { pushUrl: true, mergeCi: true } }), { runTests: true }, "off and all rows asked: nothing left to save");
	});
});
