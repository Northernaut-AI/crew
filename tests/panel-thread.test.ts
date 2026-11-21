import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { stageOf, waitReason } from "../src/panel/ui/inbox.js";
import { cardButtons, threadMessages, verdictOf } from "../src/panel/ui/thread.js";

/** Job threads (ui-review 4.2): one message list per job, built from the job file alone, for every state a job can be in. */
const T0 = Date.parse("2026-11-09T10:00:00Z");
const t = (min: number) => new Date(T0 + min * 60_000).toISOString();
const step = (role: string, start: number, end: number | undefined, extra: Record<string, unknown> = {}) => ({ role, round: 1, sessionId: "s", model: "m", status: end === undefined ? "running" : "done", startedAt: t(start), ...(end === undefined ? {} : { endedAt: t(end) }), cost: 0.4, ...extra });
const PLAN = "## Plan\n\n1. Read it.\n2. Fix it.\n3. Test it.";
const job = (status: string, steps: object[], extra: Record<string, unknown> = {}) => ({ id: "j202611091000abcd", task: "Fix the login cookie\n\nIt has no SameSite flag.", repo: "/r", branch: "crew/x", status, round: 1, steps, costTotal: 1.2, costCap: 5, createdAt: t(0), updatedAt: t(60), ...extra });
const types = (j: object, now = T0 + 90 * 60_000) => threadMessages(j, now).map((m: { type: string; kind?: string }) => (m.kind ? `${m.type}:${m.kind}` : m.type));
const last = (j: object, now = T0 + 90 * 60_000) => threadMessages(j, now).at(-1);
const labels = (j: object) => cardButtons(j, last(j)).map((b: { label: string }) => b.label);

describe("threadMessages: one thread per job", () => {
	test("the task is the first message, from the person, with its title and its folded body", () => {
		const [first] = threadMessages(job("planning", []));
		assert.deepEqual({ type: first.type, from: first.from, title: first.title, body: first.body, text: first.text }, { type: "task", from: "person", title: "Fix the login cookie", body: "It has no SameSite flag.", text: "Fix the login cookie" });
	});

	test("planning with no step yet: a typing row, no card", () => {
		assert.deepEqual(types(job("planning", [], { liveRun: "r1" })), ["task", "step-running"]);
		assert.equal(last(job("planning", [], { liveRun: "r1" })).text, "crew is planning");
	});

	test("a plan that waits: the planner's line with the step count, cost and time, then the plan card", () => {
		const j = job("awaiting_plan_approval", [step("planner", 1, 4, { output: PLAN })]);
		assert.deepEqual(types(j), ["task", "step-done", "decision:plan"]);
		assert.equal(threadMessages(j)[1].text, "Planner wrote a plan: 3 steps · $0.40 · 3m 0s");
		assert.equal(last(j).step, 0, "the card shows the plan of that step");
		assert.equal(last(j).text, "Plan ready · 3 steps · approve to start the work");
		assert.deepEqual(labels(j), ["Approve plan", "Reject"]);
	});

	test("a running step: elapsed time only, never live output", () => {
		const j = job("working", [step("planner", 1, 4, { output: PLAN }), step("worker", 10, undefined)], { liveRun: "r1" });
		assert.deepEqual(types(j, T0 + 21 * 60_000), ["task", "step-done", "step-running"]);
		assert.equal(last(j, T0 + 21 * 60_000).text, "Worker is working · 11m 0s");
		assert.equal(last(j, T0 + 21 * 60_000).stalled, false);
		assert.deepEqual(labels(j), [], "nothing to decide while it runs");
		const during = { ...j, answers: [{ kind: "judge", round: 1, time: t(15), text: "Allowed npm view x." }] };
		assert.deepEqual(types(during, T0 + 21 * 60_000), ["task", "step-done", "answered", "step-running"], "an answer crew gave during the step comes before its typing row, which stays last");
	});

	test("a running job with no process: the row says so, and a card offers Resume and Reject", () => {
		const j = job("working", [step("planner", 1, 4, { output: PLAN }), step("worker", 10, undefined)]);
		assert.deepEqual(types(j), ["task", "step-done", "step-running", "decision:other"]);
		assert.equal(threadMessages(j)[2].text, "Worker stopped: no process runs this job");
		assert.equal(last(j).title, "No process runs this job");
		assert.deepEqual(labels(j), ["Resume", "Reject"]);
	});

	test("a job another crew process runs is running, not waiting", () => {
		const j = job("working", [step("worker", 10, undefined)], { runner: 4242 });
		assert.deepEqual(types(j), ["task", "step-running"]);
	});

	test("a parked job: the command card with every command shown, Allow once first, Allow for this repo, Deny", () => {
		const j = job("needs_human", [step("worker", 10, 20)], { pendingCommands: [{ command: "curl -sS https://x.test/a\tb", reason: "Unchecked command", role: "worker", round: 1 }, { command: "npm view x", reason: "Unchecked command", role: "worker", round: 1 }] });
		const card = last(j);
		assert.equal(card.type, "decision");
		assert.equal(card.kind, "command");
		assert.equal(card.title, "crew wants to run 2 commands");
		assert.deepEqual(card.commands, ["curl -sS https://x.test/a\\tb", "npm view x"], "every character shows (shownCommand)");
		assert.match(card.text, /^Allow 2 commands\? curl -sS/);
		assert.deepEqual(cardButtons(j, card), [
			{ action: "approve", label: "Allow once", tone: "primary", scope: "once" },
			{ action: "approve", label: "Allow for this repo…", tone: "outline", scope: "repo" },
			{ action: "reject", label: "Deny", tone: "danger" },
		]);
	});

	test("a parked job with nothing grantable: Go on without them, and Deny", () => {
		const j = job("needs_human", [step("worker", 10, 20)], { pendingCommands: [{ command: "rm -rf build", reason: "r", why: "too long", role: "worker", round: 1 }] });
		assert.deepEqual(labels(j), ["Go on without them", "Deny"]);
	});

	test("a review that waits: the reviewer's verdict line, then the PR card", () => {
		const j = job("awaiting_push_approval", [step("planner", 1, 4, { output: PLAN }), step("worker", 5, 20), step("reviewer", 21, 25, { output: "VERDICT: APPROVE\n\nGood." })], { verdict: "APPROVE" });
		assert.deepEqual(types(j), ["task", "step-done", "step-done", "step-done", "decision:review"]);
		assert.match(threadMessages(j)[3].text, /^Reviewer: APPROVE · \$0\.40 · 4m 0s$/);
		assert.equal(last(j).step, 2);
		assert.equal(last(j).text, "Review: APPROVE · create the PR?");
		assert.deepEqual(labels(j), ["Create PR", "Reject"]);
	});

	test("a skipped review never reads as a review: the push card and the inbox line say no reviewer read the diff (ADR 0045)", () => {
		const j = job("awaiting_push_approval", [step("worker", 5, 20)], { skipReview: true, note: "review skipped: no reviewer read this diff" });
		assert.equal(last(j).text, "Review skipped · create the PR?");
		assert.equal(waitReason(j), "No reviewer read this diff. Ready to push.");
		const reviewed = job("awaiting_push_approval", [step("worker", 5, 20), step("reviewer", 21, 25, { output: "VERDICT: APPROVE\n\nGood." })], { skipReview: true, verdict: "APPROVE" });
		assert.equal(last(reviewed).text, "Review: APPROVE · create the PR?", "a job that has a verdict keeps it, whatever its flag says");
		assert.equal(waitReason(reviewed), "The review says APPROVE. Ready to push.");
	});

	test("a failed job: the failed step's line and the error card with the real error first", () => {
		const j = job("failed", [step("planner", 1, 4, { output: PLAN }), step("worker", 5, 9, { status: "failed", error: "Provider error: 529 overloaded\nmore" })], { resumeFrom: "working" });
		assert.deepEqual(types(j), ["task", "step-done", "step-done", "failed"]);
		assert.equal(threadMessages(j)[2].text, "Worker failed: Provider error: 529 overloaded · $0.40 · 4m 0s");
		assert.equal(last(j).text, "Failed: Provider error: 529 overloaded");
		assert.equal(last(j).step, 1);
		assert.deepEqual(labels(j), ["Resume", "Reject"]);
	});

	test("over budget: a question to continue with a new cap, not a failure", () => {
		const j = job("over_budget", [step("worker", 5, 9)], { costTotal: 5.2, resumeFrom: "working" });
		assert.equal(last(j).type, "decision");
		assert.equal(last(j).kind, "cap");
		assert.equal(last(j).title, "Cost cap reached");
		assert.equal(last(j).text, "$5.20 of $5.00 spent · continue with a new cap?");
		assert.deepEqual(labels(j), ["Continue with a new cap", "Reject"]);
		assert.equal(waitReason(j), "It reached its cost cap. Continue with a new cap?");
		assert.deepEqual(stageOf(j), { index: 1, mark: "waits" }, "it needs you, it did not stop for good");
	});

	test("over budget with nothing to continue from, or stopped by crew's spending cap for all jobs: no question about a new job cap", () => {
		const j = job("over_budget", [step("worker", 5, 9)], { costTotal: 5.2, resumeFrom: "working" });
		const none = { ...j, resumeFrom: undefined };
		assert.equal(last(none).type, "failed");
		assert.equal(last(none).text, "Over budget: $5.20 of $5.00");
		assert.deepEqual(labels(none), ["Reject"]);
		assert.equal(stageOf(none).mark, "stopped");
		const spendCap = { ...j, costTotal: 3 }; // under its own cap: the all-jobs cap stopped it
		assert.equal(last(spendCap).type, "failed");
		assert.deepEqual(labels(spendCap), ["Resume", "Reject"]);
		assert.equal(waitReason(spendCap), "It reached its cost cap.");
	});

	test("another stop for a person: the inbox's one-line reason, and its approve and reject", () => {
		const j = job("needs_human", [step("worker", 5, 9)], { note: "The tests still fail after 3 fix rounds." });
		assert.equal(last(j).kind, "other");
		assert.equal(last(j).text, "The tests still fail after 3 fix rounds.");
		assert.deepEqual(labels(j), ["Approve", "Reject"]);
	});

	test("a board job's proposal waits (Accept proposal); a local one has ended", () => {
		const board = job("proposal", [step("planner", 1, 4, { output: PLAN })], { issue: 7 });
		assert.equal(last(board).title, "Proposal ready");
		assert.deepEqual(labels(board), ["Accept proposal", "Reject"]);
		const local = job("proposal", [step("planner", 1, 4, { output: PLAN })]);
		assert.equal(last(local).type, "result");
		assert.match(last(local).text, /^Ended as a proposal: no code written/);
	});

	test("a done job: the result card with the PR link (https only), verdict, cost and the issues not filed yet", () => {
		const j = job("done", [step("reviewer", 21, 25, { output: "VERDICT: APPROVE" })], { verdict: "APPROVE", prUrl: "https://github.com/o/r/pull/12", findings: [{ kind: "bug", title: "a", where: "x", impact: "y", fix: "z" }, { kind: "bug", title: "b", where: "x", impact: "y", fix: "z", issueUrl: "https://github.com/o/r/issues/1" }] });
		const card = last(j);
		assert.equal(card.type, "result");
		assert.equal(card.prUrl, "https://github.com/o/r/pull/12");
		assert.equal(card.text, "PR opened · APPROVE · $1.20 · 1 discovered issue");
		assert.equal(card.detail, "APPROVE · $1.20 · 1 discovered issue", "the card's line under its title");
		assert.deepEqual(cardButtons(j, card), [{ action: "issues", label: "File issues (1)", tone: "plain" }]);
		assert.equal(last({ ...j, prUrl: "javascript:alert(1)" }).prUrl, undefined, "a link from the job file is used only if it is https");
	});

	test("cancelled and hand-off ready end the thread with a result line", () => {
		assert.equal(last(job("cancelled", [])).text, "Job cancelled · $1.20");
		assert.match(last(job("ready", [], { ci: { handoff: "/h" } })).text, /^Hand-off ready: crew publish pushes it/);
	});

	test("a job saved before `events`: steps only, no person answers", () => {
		const j = job("awaiting_push_approval", [step("planner", 1, 4, { output: PLAN }), step("worker", 10, 20), step("reviewer", 21, 25, { output: "VERDICT: APPROVE" })], { verdict: "APPROVE" });
		assert.equal(threadMessages(j).filter((m: { from: string }) => m.from === "person").length, 1, "only the task");
	});

	test("your answers and crew's answers without you sit in time order between the steps", () => {
		const events = [{ time: t(4), kind: "stop", cause: "plan" }, { time: t(6), kind: "person", cause: "plan", act: "approve" }, { time: t(30), kind: "stop", cause: "park" }, { time: t(35), kind: "person", cause: "park", act: "reject" }];
		const answers = [{ kind: "precedent", round: 1, time: t(12), text: "Allowed `npm test` (your answer of Nov 6)." }];
		const j = job("needs_human", [step("planner", 1, 4, { output: PLAN }), step("worker", 7, 20)], { events, answers, note: "x" });
		const list = threadMessages(j);
		assert.deepEqual(list.map((m: { type: string }) => m.type), ["task", "step-done", "person", "answered", "step-done", "person", "decision"]);
		assert.equal(list[2].text, "Approved the plan");
		assert.equal(list[3].text, "crew used your earlier answer: Allowed `npm test` (your answer of Nov 6).");
		assert.equal(list[5].text, "Denied the commands", "a reject of a parked job denies its commands");
	});

	test("the person's words for each answer; the reject that cancelled the job says so", () => {
		const said = (events: object[], status = "needs_human") => threadMessages(job(status, [], { events, note: "x" })).filter((m: { type: string }) => m.type === "person").map((m: { text: string }) => m.text);
		assert.deepEqual(said([{ time: t(1), kind: "person", cause: "push", act: "approve" }, { time: t(2), kind: "person", cause: "failed", act: "resume" }, { time: t(3), kind: "person", cause: "cap", act: "resume" }, { time: t(4), kind: "person", cause: "undo", act: "approve" }]), ["Approved the push", "Resumed the job", "Resumed with a new cost cap", "Took back an answer crew gave without you"]);
		assert.deepEqual(said([{ time: t(1), kind: "person", cause: "park", act: "reject" }, { time: t(2), kind: "person", cause: "park", act: "reject" }], "cancelled"), ["Denied the commands", "Rejected the job"]);
		assert.deepEqual(said([{ time: t(1), kind: "person", cause: "park", act: "approve" }]), ["Answered the commands"], "an approve of a park may be Go on without them: no claim that the commands were allowed");
	});

	test("the inbox preview is the last message's one line", () => {
		const parked = job("needs_human", [step("worker", 10, 20)], { pendingCommands: [{ command: `curl ${"x".repeat(80)}`, reason: "r", role: "worker", round: 1 }] });
		assert.match(last(parked).text, /^Allow 1 command\? curl x+\.\.\.$/);
		assert.ok(last(parked).text.length < 90, "cut to one line");
	});

	test("verdictOf reads the reviewer's verdict line", () => {
		assert.equal(verdictOf("VERDICT: REQUEST CHANGES\n- [must] x"), "REQUEST CHANGES");
		assert.equal(verdictOf("no verdict"), undefined);
	});
});
