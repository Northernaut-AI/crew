import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { newJob } from "../src/flow-new-job.ts";
import { skipsPlan, skipsPlanStep, skipsReviewStep } from "../src/flow-steps.ts";
import { tempDir } from "./helpers/temp.ts";

describe("skipPlan and skipReview (ADR 0045): the job's flags", () => {
	const home = tempDir("crew-skipphase-home-");
	const repo = tempDir("crew-skipphase-repo-");

	test("newJob saves them from the start options of a local job only", () => {
		const local = newJob("t", repo, DEFAULTS, { skipPlan: true, skipReview: true }, home);
		assert.deepEqual([local.skipPlan, local.skipReview], [true, true]);
		const ci = newJob("t", repo, DEFAULTS, { skipPlan: true, skipReview: true, ci: {} }, home);
		assert.deepEqual([ci.skipPlan, ci.skipReview], [undefined, undefined], "a CI job has no plan or review to skip");
		const none = newJob("t", repo, DEFAULTS, {}, home);
		assert.deepEqual([none.skipPlan, none.skipReview], [undefined, undefined]);
	});

	test("a job on someone else's issue never skips a phase, unless the person picked it by hand", () => {
		const own = newJob("t", repo, DEFAULTS, { skipPlan: true, skipReview: true }, home);
		assert.deepEqual([skipsPlanStep(own), skipsReviewStep(own)], [true, true]);
		const others = newJob("t", repo, DEFAULTS, { skipPlan: true, skipReview: true, issue: 7 }, home);
		assert.deepEqual([skipsPlanStep(others), skipsReviewStep(others)], [false, false]);
		const picked = newJob("t", repo, DEFAULTS, { skipPlan: true, skipReview: true, issue: 7, handPickedSkips: true }, home);
		assert.deepEqual([skipsPlanStep(picked), skipsReviewStep(picked)], [true, true]);
	});

	test("pickSkips (ADR 0046): saved on a local job only, never for CI or crew-plain", () => {
		assert.equal(newJob("t", repo, DEFAULTS, { pickSkips: true }, home).pickSkips, true);
		assert.equal(newJob("t", repo, DEFAULTS, { pickSkips: true, ci: {} }, home).pickSkips, undefined);
		assert.equal(newJob("t", repo, DEFAULTS, {}, home).pickSkips, undefined);
		const was = process.env.CREW_PI_NO_EXTENSIONS;
		process.env.CREW_PI_NO_EXTENSIONS = "1";
		try {
			assert.equal(newJob("t", repo, DEFAULTS, { pickSkips: true }, home).pickSkips, undefined, "crew-plain");
		} finally {
			if (was === undefined) delete process.env.CREW_PI_NO_EXTENSIONS;
			else process.env.CREW_PI_NO_EXTENSIONS = was;
		}
	});

	test("a skipped plan needs no approval", () => {
		assert.equal(skipsPlan(newJob("t", repo, DEFAULTS, { skipPlan: true }, home)), true);
		assert.equal(skipsPlan(newJob("t", repo, DEFAULTS, { skipReview: true }, home)), false, "a skipped review leaves the plan approval alone");
	});
});
