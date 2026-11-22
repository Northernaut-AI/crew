import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { PICK_ROLES as SERVER_ROLES } from "../src/config.ts";
import { MAX_MODEL_CHOICES as SERVER_MAX } from "../src/settings-models.ts";
import { countLine, expandRow, groupChoices, MAX_MODEL_CHOICES, modelChoicesChange, modelChoicesSection, PICK_ROLES, pickRow, scopeLists } from "../src/panel/ui/model-choices.js";
import { sectionValues } from "../src/panel/ui/settings-sections.js";

/** A stand-in for settings.js' switch row: enough to see the id, the risk line and the state. */
const row = (id: string, label: string, off: string, on: string, checked: boolean, o: { disabled?: boolean; initial?: boolean; warn?: boolean } = {}) =>
	`<label for="${id}">${label}</label><p>${off}</p><p${o.warn ? ' class="warn"' : ""}>${on}</p><input id="${id}"${checked ? " checked" : ""}${o.disabled ? " disabled" : ""}${o.initial ? ` data-initial="${checked ? "1" : "0"}"` : ""}>`;

const box = (role: string, value: string, initial: string[] = []) => ({ role, value, initial });

describe("Settings, Models: the model picker's lists (#352, ADR 0037)", () => {
	test("the roles and the limit are the server's", () => {
		assert.deepEqual(PICK_ROLES, SERVER_ROLES);
		assert.equal(MAX_MODEL_CHOICES, SERVER_MAX);
	});

	test("one card per role with a menu row per saved model and Add model, the on/off switch, and the review switch with its risk line", () => {
		const html = modelChoicesSection({ modelChoices: { worker: ["a/b", "a/c:high"] }, allowSameModelReview: true }, "", row, ["a/b", "z/y"]);
		for (const r of PICK_ROLES) assert.match(html, new RegExp(`id="s-pick-${r}" data-choice-role="${r}"[^]*?id="s-choices-${r}-add" data-choice-add>`), r);
		assert.match(html, /id="s-choices-worker" hidden data-initial="\[&quot;a\/b&quot;,&quot;a\/c:high&quot;\]">a\/b\na\/c:high<\/textarea>/, "the hidden list Save changes reads");
		assert.equal(html.match(/aria-label="Worker model \d"/g)?.length, 2);
		assert.match(html, /<select class="field" aria-label="Worker model 2" data-choice-model><option value="">Choose a model<\/option><optgroup label="a"><option value="a\/c" selected>a\/c<\/option><option value="a\/b">a\/b<\/option>/, "a saved model Pi does not list is still in its menu");
		assert.match(html, /<legend class="sr">Worker model 2 reasoning<\/legend>[^]*<input type="checkbox" value="high" data-choice-level checked>/);
		assert.equal(html.match(/<input type="checkbox" value="" data-choice-level checked>/g)?.length, 1, "Default reasoning is checked for the model with no level only");
		assert.match(html, /aria-label="Remove Worker model 1"/);
		assert.match(html, /id="s-picker" checked data-initial="1"/, "lists and no off: the switch is on");
		assert.match(html, /<p class="warn">[^<]*only check before an unattended push or merge/);
		assert.match(html, /id="s-same-review" checked data-initial="1"/);
		assert.doesNotMatch(html, /disabled/);
	});

	test("the switch: off when the settings turn it off (the lists stay on the page) or when there is no list; a full list has no Add", () => {
		const lists = { worker: ["a/b", "a/c"] };
		const off = modelChoicesSection({ modelChoices: lists, modelPicker: false }, "", row);
		assert.match(off, /id="s-picker" data-initial="0"/);
		assert.match(off, /a\/b\na\/c<\/textarea>/);
		assert.match(modelChoicesSection({}, "", row), /id="s-picker" data-initial="0"/);
		const full = modelChoicesSection({ modelChoices: { worker: Array.from({ length: MAX_MODEL_CHOICES }, (_, i) => `a/m${i}`) } }, "", row);
		assert.match(full, /id="s-choices-worker-add" data-choice-add disabled/);
	});

	test("the picker's own model and reasoning row is in the lists part: it folds away with the switch off", () => {
		const html = modelChoicesSection({}, "", row, [], `<div id="s-picker-model"></div>`);
		assert.match(html, /<div class="pick-lists">[^]*The picker runs on this model[^]*<div id="s-picker-model"><\/div>[^]*class="pick-roles"/);
	});

	test("a row with no list from Pi is a text field; the count line says what the list does", () => {
		assert.match(pickRow("worker", 1, { id: "x/y", levels: ["low"] }, []), /<input class="field" value="x\/y" placeholder="Choose a model" aria-label="Worker model 1" data-choice-model/);
		assert.equal(countLine(0), "Not used: the model above runs");
		assert.equal(countLine(1), "Add one more model");
		assert.equal(countLine(3), "The AI picks from 3");
	});

	test("one row for each model: entries of a model group into a row and a row expands into one entry for each level", () => {
		const list = ["a/b", "a/c:high", "a/b:high", "a/b:low"];
		assert.deepEqual(groupChoices(list), [{ id: "a/b", levels: ["", "high", "low"] }, { id: "a/c", levels: ["high"] }]);
		assert.deepEqual(groupChoices(list).flatMap(expandRow), ["a/b", "a/b:high", "a/b:low", "a/c:high"], "the format is the saved one: provider/model[:level]");
		assert.deepEqual(expandRow({ id: "a/b", levels: [] }), [], "no level, no entry");
		assert.deepEqual(expandRow({ id: "", levels: [""] }), [], "a row with no model yet has none");
		const html = modelChoicesSection({ modelChoices: { worker: list } }, "", row, ["a/b", "a/c"]);
		assert.equal(html.match(/aria-label="Worker model \d"/g)?.length, 2, "two models, two rows");
		assert.match(html, /data-initial="\[&quot;a\/b&quot;,&quot;a\/b:high&quot;,&quot;a\/b:low&quot;,&quot;a\/c:high&quot;\]">a\/b\na\/b:high\na\/b:low\na\/c:high<\/textarea>/, "the box and its initial value agree, so a reload is not an unsaved change");
		assert.match(html, /The AI picks from 4/, "the count is of entries");
		assert.match(html, /id="s-choices-worker-add" data-choice-add>/);
	});

	test("a list of the most entries in one row has no Add model", () => {
		const list = Array.from({ length: MAX_MODEL_CHOICES }, (_, i) => `a/m${i}`);
		assert.equal(list.length, MAX_MODEL_CHOICES);
		assert.match(modelChoicesSection({ modelChoices: { worker: list } }, "", row), /id="s-choices-worker-add" data-choice-add disabled/);
	});

	test("a folder scope shows them disabled: they are for all folders", () => {
		const html = modelChoicesSection({}, "/r", row);
		for (const r of PICK_ROLES) assert.match(html, new RegExp(`id="s-choices-${r}-add" data-choice-add disabled`), r);
		assert.match(modelChoicesSection({ modelChoices: { worker: ["a/b", "a/c"] } }, "/r", row), /data-choice-model disabled[^]*data-choice-level disabled[^]*data-choice-remove aria-label="Remove Worker model 1" disabled/);
		assert.match(html, /id="s-same-review" disabled/);
		assert.match(html, /id="s-picker" disabled/);
		assert.match(html, /choose All folders under Applies to/);
	});

	test("a save sends the lists only when one changed, as one object; an empty list is left out", () => {
		assert.deepEqual(modelChoicesChange([box("planner", ""), box("worker", "a/b\na/c", ["a/b", "a/c"]), box("reviewer", "")], ""), { update: {} });
		assert.deepEqual(modelChoicesChange([box("planner", ""), box("worker", " a/b \n\na/d\n", ["a/b", "a/c"]), box("reviewer", "")], ""), { update: { modelChoices: { worker: ["a/b", "a/d"] } } });
		assert.deepEqual(modelChoicesChange([box("planner", ""), box("worker", "", ["a/b", "a/c"]), box("reviewer", "")], ""), { update: { modelChoices: {} } });
		assert.deepEqual(modelChoicesChange([box("worker", "x/y\nx/z")], "/r"), { update: {} }, "never from a folder scope");
	});

	test("one model, or more than the limit, names the list and says what to do", () => {
		const one = modelChoicesChange([box("reviewer", "a/b\na/b")], "");
		assert.equal(one.field, "#s-choices-reviewer-add");
		assert.match(one.error ?? "", /reviewer list needs two models or more\. Add one, or remove it and set the model in the reviewer row/);
		const many = modelChoicesChange([box("worker", Array.from({ length: 11 }, (_, i) => `a/m${i}`).join("\n"))], "");
		assert.match(many.error ?? "", /worker list has 11 models: at most 10/);
	});

	test("a folder scope shows the lists that apply to that folder, read-only, and says whose each list is; all folders is unchanged (#362)", () => {
		const settings = { modelChoices: { worker: ["g/a", "g/b"], reviewer: ["g/r", "g/s"] } };
		const entry = { modelChoices: { worker: ["f/c", "f/d"] } };
		const box = (html: string, role: string) => [...html.matchAll(/id="s-choices-([a-z]+)" hidden[^>]*>([^<]*)<\/textarea>/g)].find((m) => m[1] === role)?.[2];
		const folder = modelChoicesSection(settings, "/r", row, [], "", entry);
		assert.equal(box(folder, "worker"), "f/c\nf/d", "the folder's own worker list, not the global one");
		assert.equal(box(folder, "reviewer"), "g/r\ng/s", "no folder list for the reviewer: the global one");
		assert.equal(box(folder, "planner"), "", "no list at all");
		assert.match(folder, /id="s-pick-worker"[^]*?data-choice-from>This folder's own list: it replaces the list for all folders\.<\/p>[^]*?id="s-pick-reviewer"/);
		assert.match(folder.slice(folder.indexOf('id="s-pick-reviewer"')), /data-choice-from>The list for all folders: this folder has none of its own\.<\/p>/);
		assert.doesNotMatch(folder.slice(folder.indexOf('id="s-pick-planner"'), folder.indexOf('id="s-pick-worker"')), /data-choice-from/, "a role with no list says nothing");
		assert.match(folder, /aria-label="Worker model 1" data-choice-model disabled/, "read-only in a folder scope");
		assert.match(folder, /id="s-picker" checked/, "the switch shows on: the folder has lists");
		const onlyFolder = modelChoicesSection({}, "/r", row, [], "", entry);
		assert.match(onlyFolder, /id="s-picker" checked/, "a folder with only its own lists: the picker is on for it");
		const all = modelChoicesSection(settings, "", row, [], "", entry);
		assert.equal(box(all, "worker"), "g/a\ng/b", "all folders: the global lists, whatever a folder has");
		assert.doesNotMatch(all, /data-choice-from/);
		assert.deepEqual(scopeLists(settings, "/r", entry), { worker: ["f/c", "f/d"], reviewer: ["g/r", "g/s"] });
		assert.deepEqual(scopeLists(settings, "", entry), settings.modelChoices);
		assert.deepEqual(scopeLists({}, "/r"), {});
		const v = { skips: { plan: false, push: false }, merge: true, engineLabel: "Pi", ownModels: 0, settings: {} };
		assert.equal(sectionValues({ ...v, folderLists: entry.modelChoices } as never).models, "Default models · AI picks from your lists", "a folder with only its own lists says so");
		assert.equal(sectionValues({ ...v, folderLists: entry.modelChoices, settings: { modelPicker: false } } as never).models, "Default models", "the switch off: not");
		assert.equal(sectionValues(v as never).models, "Default models");
	});

	test("the Models row says when the AI picks; the page wires the section and its save", () => {
		const v = { skips: { plan: false, push: false }, merge: true, engineLabel: "Pi", ownModels: 0, settings: { modelChoices: { worker: ["a/b", "a/c"] } } };
		assert.equal(sectionValues(v as never).models, "Default models · AI picks from your lists");
		assert.equal(sectionValues({ ...v, settings: { ...v.settings, modelPicker: false } } as never).models, "Default models", "off: it does not say so");
		const read = (f: string) => readFileSync(new URL(`../src/panel/ui/${f}`, import.meta.url), "utf8");
		assert.match(read("settings.js"), /modelChoicesSection\(settings, scope, switchRow, modelChoices, modelRows\("s", \["picker"\]/);
		assert.match(read("settings.js"), /\.\.\.choices\.update/);
		assert.match(read("settings.js"), /changedSwitch\("s-picker", "modelPicker"\)/);
		assert.match(read("settings.js"), /drawPickRows\(\); \/\/ the picker's rows/, "a redraw shows the lists it put back");
		assert.match(read("settings.css"), /\.picker:not\(:has\(#s-picker:checked\)\) \.pick-lists \{ display: none; \}/, "off folds the lists away");
		const edit = read("model-choices-edit.js");
		assert.match(edit, /const over = chosen\(card\) > MAX_MODEL_CHOICES;\n\t\tif \(over\) target\.checked = false;/, "a level over the limit is cleared, with a note a screen reader gets (role=status)");
		assert.match(edit, /A role takes at most \$\{MAX_MODEL_CHOICES\} choices/);
		assert.match(modelChoicesSection({}, "", row), /<p class="pick-note" role="status" data-choice-note>/);
		assert.ok(read("sw.js").includes('"/model-choices.js", "/model-choices-edit.js"'));
	});
});
