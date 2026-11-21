import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { PICK_MODE_LABELS, PICK_MODES } from "../src/pick-mode.ts";
import { canChangePickMode, PICK_MODE_OPTIONS, pickerOut, pickModeChange, pickModeCopy, pickModeFact, pickModeField, pickModeLabel, pickModeSelect } from "../src/panel/ui/pick-mode.js";
import { modelChoicesSection } from "../src/panel/ui/model-choices.js";

const ui = (f: string) => readFileSync(new URL(`../src/panel/ui/${f}`, import.meta.url), "utf8");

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
		const named = pickModeSelect("nj-pick-mode", "", { withDefault: true, defaultMode: "moderate" });
		assert.match(named, /<option value="" selected>Default \(Settings\): Moderate<\/option>/);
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

	test("the details drawer: a Pick for row with the job's mode; none for a job the picker does not pick for", () => {
		assert.equal(pickModeFact({ pickMode: "moderate" }), "<dt>Pick for</dt><dd>Moderate</dd>");
		assert.equal(pickModeFact({ pickMode: "cost" }), "<dt>Pick for</dt><dd>Cost effective</dd>");
		assert.equal(pickModeFact({}), "");
	});

	test("the Change pick mode sheet: the job's mode chosen, and no Default (Settings): the job has a mode already", () => {
		const field = pickModeField({ pickMode: "moderate" });
		assert.match(field, /^<label for="pick-mode">Pick for<\/label><select id="pick-mode" class="field">/);
		assert.match(field, /<option value="moderate" selected>Moderate<\/option>/);
		assert.doesNotMatch(field, /Default \(Settings\)|value=""/);
		assert.match(pickModeField({ picks: { lists: { worker: ["a", "b"] } } }), /<option value="best" selected>The best<\/option>/, "a job with lists and no mode (before #381) picks as The best");
	});

	test("the picker's output: the step's mode line over one row for each role, all as text; any other output is left to the page", () => {
		const out = "Here.\n```crew-picks\n" + JSON.stringify({ worker: { model: "a/b:low", why: "a <b>small</b> change" } }) + "\n```\n";
		assert.equal(pickerOut(out, "mode: cost effective (ADR 0037)"), '<p class="muted pick-why">mode: cost effective (ADR 0037)</p><ul class="pick-out"><li><strong>worker</strong> <code>a/b:low</code><br>a &lt;b&gt;small&lt;/b&gt; change</li></ul>');
		assert.equal(pickerOut(out, undefined), '<ul class="pick-out"><li><strong>worker</strong> <code>a/b:low</code><br>a &lt;b&gt;small&lt;/b&gt; change</li></ul>', "a step saved before #381 has no mode line");
		assert.match(pickerOut(out, `<img src=x onerror="alert(1)">`), /^<p class="muted pick-why">&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;<\/p>/);
		const phases = "```crew-picks\n" + JSON.stringify({ phases: { plan: { skip: true, why: "a <i>typo</i>" }, review: { skip: false, why: "touches auth" } } }) + "\n```\n";
		assert.equal(pickerOut(phases, undefined), '<ul class="pick-out"><li><strong>Plan</strong> skipped<br>a &lt;i&gt;typo&lt;/i&gt;</li><li><strong>Review</strong> kept<br>touches auth</li></ul>', "ADR 0046: the phase decisions are two lines, with no empty model");
		const mixed = "```crew-picks\n" + JSON.stringify({ worker: { model: "a/b:low", why: "w" }, phases: { plan: { skip: false, why: "p" } } }) + "\n```\n";
		assert.match(pickerOut(mixed, undefined), /<strong>worker<\/strong> <code>a\/b:low<\/code><br>w<\/li><li><strong>Plan<\/strong> kept<br>p<\/li>/);
		assert.equal(pickerOut("No picks, sorry.", "mode: the best (ADR 0037)"), "", "the thread shows such an output as markdown");
	});

	/** The DOM files do not load in Node: these lines tie them to the parts above. scripts/ui-check.mjs runs the same flows in a browser. */
	test("the thread, the confirm sheet and the job sheets use these parts and send the chosen mode", () => {
		const view = ui("thread-view.js");
		assert.match(view, /pickerOut\(s\.output, s\.modelWhy\)/, "the picker step's fold shows its modelWhy");
		assert.match(view, /\$\{pickModeFact\(j\)\}/, "the drawer's Pick for row");
		assert.match(view, /if \(canChangePickMode\(j\)\) acts\.push\("pick"\);/);
		assert.match(view, /a === "pick" \? "Change pick mode"/);
		const screens = ui("screens.js");
		assert.match(screens, /action === "pick" \? pickModeCopy\(job\)/);
		assert.match(screens, /\$\{action === "pick" \? pickModeField\(job\) : ""\}/);
		assert.match(screens, /data-do="\$\{accept \? "approve" : action === "cap" \|\| action === "pick" \? "resume" : action\}"/, "the sheet sends resume");
		const app = ui("app.js");
		assert.match(app, /\[\$\("#cost-cap-unlimited"\)\?\.checked \? "unlimited" : \$\("#cost-cap"\)\?\.value, \$\("#pick-mode"\)\?\.value\]/, "read before the sheet closes (#396: the No job cap box too)");
		assert.match(app, /\.\.\.\(pickMode && \{ pickMode \}\)/);
		assert.match(app, /\.\.\.\(\$\("#b-pick-mode"\)\?\.value && \{ pickMode: \$\("#b-pick-mode"\)\.value \}\)/, "Auto-pick");
		assert.match(ui("board.js"), /const pickMode = \$\("#si-pick-mode"\)\?\.value;[^\n]*\n[^\n]*\.\.\.\(pickMode && \{ pickMode \}\) \};\n\tcloseSheet\(\);/, "Start job reads the select before the sheet closes");
		assert.match(ui("list.js"), /const pickMode = \$\("#list-pick-mode"\)\?\.value;[^\n]*\n\t\tcloseSheet\(\);\n[^\n]*\.\.\.\(pickMode && \{ pickMode \}\)/, "Run a list reads the select before the sheet closes");
		assert.match(ui("composer.js"), /\.\.\.\(!ci && \$\("#nj-pick-mode"\)\.value \? \{ pickMode: \$\("#nj-pick-mode"\)\.value \} : \{\}\)/, "never for a CI job");
	});
});
