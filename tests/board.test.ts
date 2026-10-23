import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { GitActions, insideRoot } from "../src/actions.ts";
import { type BoardIssue, type GhBoard, holdsSlot, issueTask, parallelSafe, pickIssues, readyIssues, runBoard } from "../src/board.ts";
import type { Crew } from "../src/flow.ts";
import { Store } from "../src/store.ts";
import type { Actions, Job } from "../src/types.ts";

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

	test("only one board pass at a time (lock), and it is released afterwards", async () => {
		const home = mkdtempSync(join(tmpdir(), "crew-board-"));
		const store = new Store(home);
		const github = { issues: async () => [], setStatus: async () => {} } as unknown as GhBoard;
		writeFileSync(join(home, "board.lock"), "");
		await assert.rejects(runBoard({} as Crew, store, {} as Actions, github, "/repo", 2), /another crew board pass/);
		rmSync(join(home, "board.lock"));
		const r = await runBoard({} as Crew, store, {} as Actions, github, "/repo", 2);
		assert.equal(r.started.length, 0);
		assert.equal(existsSync(join(home, "board.lock")), false);
		rmSync(home, { recursive: true, force: true });
	});

	test("worktreeCopy refuses symlinks and paths that resolve outside the root", () => {
		const root = mkdtempSync(join(tmpdir(), "crew-root-"));
		const outside = mkdtempSync(join(tmpdir(), "crew-out-"));
		writeFileSync(join(root, ".env.test"), "x");
		writeFileSync(join(outside, "secret"), "s");
		assert.equal(insideRoot(root, ".env.test"), realpathSync(join(root, ".env.test")));
		assert.ok(insideRoot(root, "new.env", true).endsWith("new.env"), "a missing destination is fine");
		let linked = true;
		try {
			symlinkSync(join(outside, "secret"), join(root, "link.env"), "file");
		} catch {
			linked = false; // Windows without symlink rights
		}
		if (linked) assert.throws(() => insideRoot(root, "link.env"), /symlink/);
		rmSync(root, { recursive: true, force: true });
		rmSync(outside, { recursive: true, force: true });
	});

	test("removeWorktree only ever deletes a folder directly inside the worktrees folder", async () => {
		const home = mkdtempSync(join(tmpdir(), "crew-home-"));
		const outside = mkdtempSync(join(tmpdir(), "crew-precious-"));
		const before = process.env.CREW_HOME;
		process.env.CREW_HOME = home;
		try {
			await assert.rejects(new GitActions().removeWorktree(outside, outside), /not a crew worktree/);
			assert.equal(existsSync(outside), true, "an outside folder survives");
			const repo = join(home, "repo");
			const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo, stdio: "pipe" });
			mkdirSync(repo);
			git("init", "-q");
			writeFileSync(join(repo, "a.txt"), "a");
			git("add", "a.txt");
			git("commit", "-q", "-m", "init");
			const wt = join(home, "worktrees", "crew-jx");
			git("worktree", "add", "-q", wt);
			mkdirSync(join(wt, "node_modules", "pkg"), { recursive: true }); // untracked leftovers
			await new GitActions().removeWorktree(repo, wt);
			assert.equal(existsSync(wt), false, "worktree and leftover folders are removed");
			assert.doesNotMatch(git("worktree", "list").toString(), /crew-jx/);
			await new GitActions().removeWorktree(repo, wt); // already gone: only prunes, no error
		} finally {
			if (before === undefined) delete process.env.CREW_HOME;
			else process.env.CREW_HOME = before;
			rmSync(home, { recursive: true, force: true });
			rmSync(outside, { recursive: true, force: true });
		}
	});

	test("task text carries the issue, and the shared-database warning only when jobs overlap", () => {
		const t = issueTask(issue(3, { title: "Fix lint", body: "Move Date.now out of render.\n" }), false);
		assert.match(t, /^#3 Fix lint/);
		assert.match(t, /Move Date\.now out of render\./);
		assert.doesNotMatch(t, /db:reset/);
		assert.match(issueTask(issue(3), true), /do not run `bun run db:reset`/);
	});
});
