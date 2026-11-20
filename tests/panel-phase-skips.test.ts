import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { phaseDefaults, phaseNotice, phaseRows } from "../src/panel/ui/phase.js";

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
