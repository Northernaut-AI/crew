import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type BoardIssue, holdsSlot, issueTask, parallelSafe, pickIssues, readyIssues } from "../src/board.ts";
import type { Job } from "../src/types.ts";

const issue = (number: number, o: Partial<BoardIssue> = {}): BoardIssue => ({
	number, title: `issue ${number}`, body: "", url: `https://github.com/o/r/issues/${number}`,
	labels: ["parallel-safe", "risk:tier1"], milestone: 1, blockers: [], ...o,
});
const serial = (number: number, o: Partial<BoardIssue> = {}) => issue(number, { labels: ["risk:tier2"], ...o });
const job = (issueNo: number, status: Job["status"]): Job => ({
	id: `j${issueNo}`, task: "", repo: "/wt", baseRepo: "/repo", branch: "crew/x", status, round: 1, steps: [],
	costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", issue: issueNo,
});

describe("crew board", () => {
	test("parallel-safe needs the label and no Tier 2", () => {
		assert.equal(parallelSafe(issue(1)), true);
		assert.equal(parallelSafe(issue(1, { labels: ["parallel-safe", "risk:tier2"] })), false);
		assert.equal(parallelSafe(issue(1, { labels: [] })), false);
	});

	test("ready: blockers closed, not taken, MVP first then by number", () => {
		const issues = [
			issue(5, { milestone: 2 }),
			issue(4, { blockers: [{ number: 1, open: true }] }),
			issue(3, { blockers: [{ number: 2, open: false }] }),
			issue(2),
			issue(6, { milestone: undefined }),
			issue(7),
			issue(8),
		];
		const jobs = [job(7, "awaiting_plan_approval"), job(8, "done"), job(2, "cancelled")];
		assert.deepEqual(readyIssues(issues, jobs).map((i) => i.number), [2, 3, 5, 6]);
		const urgent = issue(9, { milestone: 3, labels: ["priority:high", "risk:tier2"] });
		assert.deepEqual(readyIssues([issue(2), urgent], []).map((i) => i.number), [9, 2], "priority:high jumps the queue");
	});

	test("a slot is held until the PR is open (done) or the job is cancelled", () => {
		assert.equal(holdsSlot(job(1, "working")), true);
		assert.equal(holdsSlot(job(1, "failed")), true);
		assert.equal(holdsSlot(job(1, "done")), false);
		assert.equal(holdsSlot(job(1, "cancelled")), false);
		assert.equal(holdsSlot({ ...job(1, "working"), issue: undefined }), false, "plain crew run jobs never hold board slots");
	});

	test("pick: parallel-safe issues fill up to max", () => {
		assert.deepEqual(pickIssues([issue(1), issue(2), issue(3)], [], 2).map((i) => i.number), [1, 2]);
		assert.deepEqual(pickIssues([issue(1), issue(2)], [issue(9)], 2).map((i) => i.number), [1]);
		assert.deepEqual(pickIssues([issue(1)], [issue(8), issue(9)], 2), []);
	});

	test("pick: a serial issue runs alone and keeps its place in the queue", () => {
		assert.deepEqual(pickIssues([serial(1), issue(2)], [], 2).map((i) => i.number), [1], "nothing starts beside it");
		assert.deepEqual(pickIssues([serial(1), issue(2)], [issue(9)], 2), [], "waits for active jobs; later ones do not jump ahead");
		assert.deepEqual(pickIssues([issue(1), serial(2), issue(3)], [], 3).map((i) => i.number), [1], "stops at the serial one");
		assert.deepEqual(pickIssues([issue(1)], [serial(9)], 2), [], "nothing starts beside an active serial job");
	});

	test("task text carries the issue, and the shared-database warning only when jobs overlap", () => {
		const t = issueTask(issue(3, { title: "Fix lint", body: "Move Date.now out of render.\n" }), false);
		assert.match(t, /^#3 Fix lint/);
		assert.match(t, /Move Date\.now out of render\./);
		assert.doesNotMatch(t, /db:reset/);
		assert.match(issueTask(issue(3), true), /do not run `bun run db:reset`/);
	});
});
