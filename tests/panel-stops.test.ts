import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { STOPS } from "../src/stops.ts";
import { askForChanges, headlessSection, stopRowsSection } from "../src/panel/ui/stops.js";
import { sectionValues } from "../src/panel/ui/settings-sections.js";

/** A stand-in for settings.js' switch row: enough to see the id, the label, the state and the options. */
const row = (id: string, label: string, off: string, on: string, checked: boolean, o: { disabled?: boolean; initial?: boolean; warn?: boolean } = {}) =>
	`<label for="${id}">${label}</label><p>${off}</p><p>${on}</p><input id="${id}"${checked ? " checked" : ""}${o.disabled ? " disabled" : ""}${o.initial ? ` data-initial="${checked ? "1" : "0"}"` : ""}>`;

describe("the list of stops on the panel (ADR 0036)", () => {
	test("every row of src/stops.ts has a labelled switch, under its group; an absent row is on (asks)", () => {
		const html = stopRowsSection({ askFor: { mergeCi: false } }, STOPS, "", row);
		for (const s of STOPS) {
			assert.ok(html.includes(`<label for="s-stop-${s.id}">`), s.id);
			assert.match(html, new RegExp(`<input id="s-stop-${s.id}"${s.id === "mergeCi" ? "" : " checked"} data-initial`), s.id);
		}
		for (const g of ["files", "push", "merge", "job"]) assert.ok(html.includes(`aria-labelledby="s-stops-${g}"`), g);
		assert.ok(html.includes('<label for="s-run-tests">'), "runTests is on the panel now");
		assert.match(html, /id="s-stops-headless" hidden/);
	});

	test("headless on: the rows are disabled and the note says why; a folder scope disables headless too", () => {
		const html = stopRowsSection({ headless: true }, STOPS, "", row);
		for (const s of STOPS) assert.match(html, new RegExp(`id="s-stop-${s.id}" checked disabled`), s.id);
		assert.doesNotMatch(html, /id="s-stops-headless" hidden/);
		assert.match(headlessSection({}, "/r", row), /id="s-headless" disabled/);
		assert.match(headlessSection({ headless: true }, "", row), /id="s-headless" checked data-initial="1"/);
	});

	test("a save sends only the rows you switched", () => {
		assert.equal(askForChanges([{ id: "s-stop-pushUrl", checked: true, initial: "1" }]), undefined);
		assert.deepEqual(askForChanges([{ id: "s-stop-pushUrl", checked: false, initial: "1" }, { id: "s-stop-mergeCi", checked: true, initial: "0" }, { id: "s-stop-tests", checked: true, initial: "1" }]), { pushUrl: false, mergeCi: true });
	});

	test("the section's summary says headless; the page and the cached shell load the list", () => {
		const v = { skips: { plan: false, push: false }, merge: true, engineLabel: "Pi", listMode: false, skipTier2: false, settings: { headless: true } };
		assert.match(sectionValues(v as never).approvals, /Headless mode: crew asks you nothing/);
		const read = (f: string) => readFileSync(new URL(`../src/panel/ui/${f}`, import.meta.url), "utf8");
		assert.match(read("settings.js"), /headlessSection\(settings, scope, switchRow\)/);
		assert.match(read("settings.js"), /stopRowsSection\(settings, stops, scope, switchRow\)/);
		assert.match(read("settings.js"), /\.\.\.stopsChange\(\)/);
		assert.ok(read("sw.js").includes('"/stops.js"'));
	});
});
