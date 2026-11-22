import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { phaseDefaults, phaseNotice, phaseRows, pickSkipsRow, syncPhaseRows } from "../src/panel/ui/phase.js";

describe("the phase skips in the panel (ADR 0045)", () => {
	test("phaseDefaults: what Settings gives a new job; off when unset", () => {
		assert.deepEqual(phaseDefaults({}), { plan: false, review: false });
		assert.deepEqual(phaseDefaults({ skipPlan: true, skipReview: false }), { plan: true, review: false });
	});

	test("phaseRows: one switch for each phase, with its state, its start value and a text for each state", () => {
		const html = phaseRows("nj", { plan: false, review: true });
		assert.match(html, /<label for="nj-skip-planner">Skip the planner<\/label>/);
		assert.match(html, /<label for="nj-skip-reviewer">Skip the reviewer<\/label>/);
		assert.match(html, /id="nj-skip-planner"[^>]*data-initial="0"(?![^>]*checked)[^>]*>/);
		assert.match(html, /id="nj-skip-reviewer"[^>]*data-initial="1"[^>]*checked/);
		assert.match(html, /role="switch"/);
		for (const id of ["nj-skip-planner", "nj-skip-reviewer"]) assert.match(html, new RegExp(`aria-describedby="${id}-off ${id}-on"`));
		assert.match(html, /id="nj-skip-reviewer-on"/);
		assert.equal(/ disabled/.test(html), false);
		assert.match(phaseRows("s", { plan: false, review: false }, { disabled: true }), /id="s-skip-planner"[^>]* disabled/, "a folder's Settings view cannot change a global default");
	});

	test("phaseNotice: nothing for a CI job or no skip; a skipped review with a skipped push approval is danger", () => {
		assert.deepEqual(phaseNotice({ ci: false }), { text: "", danger: false });
		assert.deepEqual(phaseNotice({ ci: true, skipPlan: true, skipReview: true, skipPushApproval: true }), { text: "", danger: false }, "CI mode skips no phase");
		const plan = phaseNotice({ ci: false, skipPlan: true });
		assert.equal(plan.danger, false);
		assert.match(plan.text, /Planner skipped: no plan is written; the worker gets the task text only/);
		const review = phaseNotice({ ci: false, skipReview: true });
		assert.equal(review.danger, false);
		assert.match(review.text, /Reviewer skipped: no reviewer reads the diff; the push still waits for you/);
		const both = phaseNotice({ ci: false, skipReview: true, skipPushApproval: true });
		assert.equal(both.danger, true);
		assert.match(both.text, /nobody reads this code before the PR opens/);
	});
});

describe("Let the AI decide: the picker decides the phase skips (ADR 0046)", () => {
	test("pickSkipsRow: one switch with a text for each state, its start value, disabled in a folder's Settings", () => {
		const html = pickSkipsRow("nj", true);
		assert.match(html, /<label for="nj-pick-skips">Let the AI decide<\/label>/);
		assert.match(html, /role="switch"[^>]*id="nj-pick-skips"|id="nj-pick-skips"[^>]*role="switch"/);
		assert.match(html, /id="nj-pick-skips"[^>]* checked/);
		assert.match(html, /data-initial="1"/);
		assert.match(html, /aria-describedby="nj-pick-skips-off nj-pick-skips-on"/);
		assert.match(html, /class="when-on warn" id="nj-pick-skips-on"[^<]*never skips the reviewer when the push approval is skipped/);
		assert.match(pickSkipsRow("s", false), /data-initial="0"/);
		assert.doesNotMatch(pickSkipsRow("s", false), / checked/);
		assert.match(pickSkipsRow("s", false, { disabled: true }), /id="s-pick-skips"[^>]* disabled/);
		assert.match(pickSkipsRow("si", false, { note: " Only an issue you wrote." }), /Only an issue you wrote\./);
	});

	test("syncPhaseRows: the planner and reviewer switches are off limits while the picker decides", () => {
		const els: Record<string, { disabled: boolean }> = { "#nj-skip-planner": { disabled: false }, "#nj-skip-reviewer": { disabled: false } };
		const root = { querySelector: (q: string) => els[q] ?? null };
		syncPhaseRows("nj", true, root);
		assert.deepEqual([els["#nj-skip-planner"].disabled, els["#nj-skip-reviewer"].disabled], [true, true]);
		syncPhaseRows("nj", false, root);
		assert.deepEqual([els["#nj-skip-planner"].disabled, els["#nj-skip-reviewer"].disabled], [false, false]);
		syncPhaseRows("zz", true, root); // a sheet without the rows: nothing to do
	});

	test("phaseNotice says the picker decides, and that is no danger", () => {
		const n = phaseNotice({ ci: false, pickSkips: true, skipPushApproval: true });
		assert.equal(n.danger, false);
		assert.match(n.text, /The AI decides if the planner and the reviewer are skipped/);
		assert.match(n.text, /never skips the reviewer when the push approval is skipped/);
		assert.deepEqual(phaseNotice({ ci: true, pickSkips: true }), { text: "", danger: false }, "CI: the picker never runs");
	});
});
