import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { newJob } from "../src/flow-new-job.ts";
import { maySkip } from "../src/flow-steps.ts";
import { saveList } from "../src/list-state.ts";
import { applyPhases, parsePhases, phaseExample, phasePromptLines, phasesToAsk, pickSkipsArg } from "../src/pick-phases.ts";
import type { Job } from "../src/types.ts";
import { tempDir } from "./helpers/temp.ts";

/** ADR 0046: the picker decides the plan and review skips at its first pick; crew keeps the safety rules. */
describe("the picker's phase skips: the pure rules", () => {
	const home = tempDir("crew-pickphase-home-");
	const repo = tempDir("crew-pickphase-repo-");
	const make = (opts: Parameters<typeof newJob>[3] = {}): Job => ({ ...newJob("t", repo, DEFAULTS, opts, home), pickSkips: true });

	test("phasesToAsk: the phases still open, and none for a job that may not skip", () => {
		assert.deepEqual(phasesToAsk(make()), ["plan", "review"]);
		assert.deepEqual(phasesToAsk(make({ skipPlan: true })), ["review"]);
		assert.deepEqual(phasesToAsk(make({ skipReview: true })), ["plan"]);
		assert.deepEqual(phasesToAsk(make({ ci: {} })), []);
		assert.deepEqual(phasesToAsk({ ...make(), plain: true }), []);
		assert.deepEqual(phasesToAsk(make({ issue: 7 })), [], "someone else's issue");
		assert.deepEqual(phasesToAsk(make({ issue: 7, handPickedSkips: true })), ["plan", "review"], "an issue the person picked by hand");
		assert.deepEqual(phasesToAsk({ ...make(), pickSkips: undefined }), [], "switch off");
	});

	test("phasesToAsk: a list-run job on someone else's issue is asked about no phase, on an issue the owner wrote it is (final review)", () => {
		const home = tempDir("crew-pickphase-list-");
		const was = process.env.CREW_HOME;
		process.env.CREW_HOME = home;
		try {
			saveList(home, { id: "l202611210000abcd", repo, status: "running", index: 0, issues: [], createdAt: "", updatedAt: "" });
			const others = { ...make({ issue: 7 }), listRun: "l202611210000abcd" };
			assert.equal(maySkip(others), true, "the premise: an active list run lets its job skip");
			assert.deepEqual(phasesToAsk(others), [], "untrusted issue text must not remove the planner");
			assert.deepEqual(phasesToAsk({ ...others, issueByOwner: true }), ["plan", "review"]);
		} finally {
			if (was === undefined) delete process.env.CREW_HOME;
			else process.env.CREW_HOME = was;
		}
	});

	test("parsePhases: a phase not asked, a non-boolean skip and a missing why are problems", () => {
		const bad = parsePhases({ plan: { skip: "yes", why: "x" }, review: { skip: true, why: "" }, extra: {} }, ["plan", "review"]);
		assert.equal(bad.phases, undefined);
		assert.equal(bad.problems.length, 3);
		const notAsked = parsePhases({ plan: { skip: true, why: "a typo" }, review: { skip: true, why: "a typo" } }, ["review"]);
		assert.deepEqual(notAsked.phases, { review: { skip: true, why: "a typo" } });
		assert.match(notAsked.problems.join(";"), /plan was not asked/);
		assert.equal(parsePhases("yes", ["plan"]).problems.length, 1, "not an object");
		assert.deepEqual(parsePhases(undefined, ["plan"]).problems, ["no answer for plan"], "asked but left out");
		const long = parsePhases({ plan: { skip: false, why: "line one\nline two" } }, ["plan"]);
		assert.equal(long.phases?.plan?.why, "line one line two", "one line");
	});

	test("applyPhases only adds a skip, and drops a review skip when the push approval is skipped", () => {
		const job = make({ skipPushApproval: true });
		assert.match(applyPhases(job, { plan: { skip: true, why: "a" }, review: { skip: true, why: "b" } }) ?? "", /push approval is skipped too/);
		assert.deepEqual([job.skipPlan, job.skipReview], [true, undefined]);
		const kept = make({ skipPlan: true });
		assert.equal(applyPhases(kept, { plan: { skip: false, why: "c" } }), undefined);
		assert.equal(kept.skipPlan, true, "a skip is never turned off");
		const open = make();
		assert.equal(applyPhases(open, { review: { skip: true, why: "d" } }), undefined);
		assert.deepEqual([open.skipPlan, open.skipReview], [undefined, true]);
		assert.equal(applyPhases(open, undefined), undefined);
	});

	test("applyPhases drops a review skip in headless mode too: headless goes on to the push with no person and no stop-list check (final review)", () => {
		const job = make();
		assert.match(applyPhases(job, { plan: { skip: true, why: "a" }, review: { skip: true, why: "b" } }, true) ?? "", /headless/);
		assert.deepEqual([job.skipPlan, job.skipReview], [true, undefined]);
		const calm = make();
		assert.equal(applyPhases(calm, { review: { skip: true, why: "b" } }, false), undefined);
		assert.equal(calm.skipReview, true);
	});

	test("the prompt lines and the example name only the phases asked", () => {
		assert.deepEqual(phasePromptLines([]), []);
		assert.match(phasePromptLines(["plan", "review"]).join("\n"), /plan:[\s\S]*review:/);
		assert.deepEqual(Object.keys(phaseExample(["review"])), ["review"]);
	});

	test("pickSkipsArg", () => {
		assert.equal(pickSkipsArg(["x"]), undefined);
		assert.equal(pickSkipsArg(["--pick-skips"]), true);
		assert.equal(pickSkipsArg(["--no-pick-skips"]), false);
		assert.throws(() => pickSkipsArg(["--pick-skips", "--no-pick-skips"]), /choose one of --pick-skips and --no-pick-skips/);
	});
});
