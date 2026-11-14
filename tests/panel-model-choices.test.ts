import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { PICK_ROLES as SERVER_ROLES } from "../src/config.ts";
import { MAX_MODEL_CHOICES as SERVER_MAX } from "../src/settings-models.ts";
import { MAX_MODEL_CHOICES, modelChoicesChange, modelChoicesSection, PICK_ROLES } from "../src/panel/ui/model-choices.js";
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

	test("one labelled list per role with the saved names, and the switch with its risk line", () => {
		const html = modelChoicesSection({ modelChoices: { worker: ["a/b", "a/c:high"] }, allowSameModelReview: true }, "", row);
		for (const r of PICK_ROLES) assert.ok(html.includes(`<label for="s-choices-${r}">`), r);
		assert.match(html, /id="s-choices-worker"[^>]*data-initial="\[&quot;a\/b&quot;,&quot;a\/c:high&quot;\]"[^>]*>a\/b\na\/c:high<\/textarea>/);
		assert.match(html, /<p class="warn">[^<]*only check before an unattended push or merge/);
		assert.match(html, /id="s-same-review" checked data-initial="1"/);
		assert.doesNotMatch(html, /disabled/);
	});

	test("a folder scope shows them disabled: they are for all folders", () => {
		const html = modelChoicesSection({}, "/r", row);
		for (const r of PICK_ROLES) assert.match(html, new RegExp(`id="s-choices-${r}"[^>]* disabled`), r);
		assert.match(html, /id="s-same-review" disabled/);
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
		assert.equal(one.field, "#s-choices-reviewer");
		assert.match(one.error ?? "", /reviewer list needs two models or more.*reviewer row/);
		const many = modelChoicesChange([box("worker", Array.from({ length: 7 }, (_, i) => `a/m${i}`).join("\n"))], "");
		assert.match(many.error ?? "", /worker list has 7 models: at most 6/);
	});

	test("the Models row says when the AI picks; the page wires the section and its save", () => {
		const v = { skips: { plan: false, push: false }, merge: true, engineLabel: "Pi", ownModels: 0, settings: { modelChoices: { worker: ["a/b", "a/c"] } } };
		assert.equal(sectionValues(v as never).models, "Default models · AI picks from your lists");
		const read = (f: string) => readFileSync(new URL(`../src/panel/ui/${f}`, import.meta.url), "utf8");
		assert.match(read("settings.js"), /modelChoicesSection\(settings, scope, switchRow\)/);
		assert.match(read("settings.js"), /\.\.\.choices\.update/);
		assert.ok(read("sw.js").includes('"/model-choices.js"'));
	});
});
