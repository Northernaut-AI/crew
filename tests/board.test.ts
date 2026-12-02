import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, test } from "node:test";
import { GitActions, insideRoot } from "../src/actions.ts";
import { type BoardIssue, type BoardJobOptions, boardLockFile, GhBoard, holdsSlot, issueRepoOf, issueTask, pickIssues, readyIssues, runBoard, runsAlone, startIssue } from "../src/board.ts";
import type { Crew } from "../src/flow.ts";
import { markProposed } from "../src/flow-proposal.ts";
import { leaveToPeople, leftToPeople } from "../src/proposals-left.ts";
import { holdsIssue, Store } from "../src/store.ts";
import type { Actions, Job } from "../src/types.ts";
import { tempDir } from "./helpers/temp.ts";

const issue = (number: number, o: Partial<BoardIssue> = {}): BoardIssue => ({
	number, title: `issue ${number}`, body: "", url: `https://github.com/o/r/issues/${number}`,
	labels: ["parallel-safe", "risk:tier1"], milestone: 1, blockers: [], authorAssociation: "OWNER", ...o,
});
const serial = (number: number, o: Partial<BoardIssue> = {}) => issue(number, { labels: ["risk:tier2"], ...o });
const job = (issueNo: number, status: Job["status"]): Job => ({
	id: `j${issueNo}`, task: "", repo: "/wt", baseRepo: "/repo", branch: "crew/x", status, round: 1, steps: [],
	costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", issue: issueNo,
});

describe("crew board", () => {
	test("only a Tier 2 issue runs alone", () => {
		assert.equal(runsAlone(issue(1)), false);
		assert.equal(runsAlone(issue(1, { labels: ["parallel-safe", "risk:tier2"] })), true);
		assert.equal(runsAlone(issue(1, { labels: [] })), false, "no label is enough to share slots");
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

	test("pick: issues without labels fill up to max too", () => {
		const bare = (n: number) => issue(n, { labels: ["bug"] });
		assert.deepEqual(pickIssues([bare(1), bare(2), bare(3)], [], 2).map((i) => i.number), [1, 2]);
	});

	test("pick: issues fill up to max", () => {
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

	test("one board pass per repo at a time (lock), released afterwards; another repo is not held up (#61)", async () => {
		const home = tempDir("crew-board-");
		const store = new Store(home);
		const github = { issues: async () => [], setStatus: async () => {} } as unknown as GhBoard;
		const lock = boardLockFile(home, "/repo");
		writeFileSync(lock, "");
		await assert.rejects(runBoard({} as Crew, store, {} as Actions, github, "/repo", 2), /another crew board pass is running in this repo/);
		assert.equal((await runBoard({} as Crew, store, {} as Actions, github, "/other", 2)).started.length, 0, "a pass in another repo runs");
		rmSync(lock);
		const r = await runBoard({} as Crew, store, {} as Actions, github, "/repo", 2);
		assert.equal(r.started.length, 0);
		assert.equal(existsSync(lock), false);
	});

	test("boardLockFile: one file per folder, whatever its spelling", () => {
		assert.equal(boardLockFile("/h", "/w/repo"), boardLockFile("/h", "/w/repo/"));
		assert.equal(boardLockFile("/h", "/w/repo"), boardLockFile("/h", "/w/x/../repo"));
		assert.notEqual(boardLockFile("/h", "/w/repo"), boardLockFile("/h", "/v/repo"), "same name, other folder");
		assert.match(boardLockFile("/h", "/w/my repo!"), /board-pass-my_repo_-[0-9a-f]{12}\.lock$/);
	});

	test("worktreeCopy refuses symlinks and paths that resolve outside the root", () => {
		const root = tempDir("crew-root-");
		const outside = tempDir("crew-out-");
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
	});

	test("removeWorktree only ever deletes a folder directly inside the worktrees folder", async () => {
		const home = tempDir("crew-home-");
		const outside = tempDir("crew-precious-");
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

describe("start one issue", () => {
	/** A crew that saves its job at once, as the real start does, then "plans" until released. */
	function setup(issues: BoardIssue[], o: { assign?: () => Promise<boolean> } = {}) {
		const home = tempDir("crew-start-");
		const store = new Store(home);
		const log: string[] = [];
		const gates: (() => void)[] = [];
		const starts: { opts: { pickMode?: string; pickSkips?: boolean; assignedByCrew?: boolean; worktree?: boolean; issue?: number; noIssues?: boolean; skipPlanApproval?: boolean; skipPushApproval?: boolean; handPickedSkips?: boolean }; task: string }[] = [];
		const crew = {
			start: (task: string, repo: string, opts: { pickMode?: string; pickSkips?: boolean; issue?: number; assignedByCrew?: boolean; worktree?: boolean; noIssues?: boolean; skipPlanApproval?: boolean; skipPushApproval?: boolean; handPickedSkips?: boolean }) => {
				const j = { ...job(opts.issue!, "planning"), id: `j${opts.issue}${starts.length}`, baseRepo: repo, assignedByCrew: opts.assignedByCrew };
				store.save(j);
				starts.push({ opts, task });
				return new Promise<Job>((done) => gates.push(() => done(j)));
			},
		} as unknown as Crew;
		const read = { all: 0 };
		const github = {
			issues: async () => {
				read.all++;
				return issues;
			},
			issue: async (_r: string, n: number) => issues.find((i) => i.number === n),
			setStatus: async (_r: string, url: string, s: string) => void log.push(`${url.split("/").pop()}:${s}`),
			assign: o.assign ?? (async () => true),
			login: async () => "me",
			unassign: async (_r: string, n: number) => void log.push(`unassign:${n}`),
		} as unknown as GhBoard;
		return { home, store, crew, github, log, gates, starts, read };
	}
	const settle = () => new Promise((r) => setTimeout(r, 50));

	test("starts in a worktree, assigned, and moves the card", async () => {
		const s = setup([issue(1)]);
		const run = startIssue(s.crew, s.store, s.github, "/repo", 1);
		await settle();
		s.gates[0]();
		const { job: j, warnings } = await run;
		assert.equal(j.issue, 1);
		assert.equal(s.starts[0].opts.worktree, true);
		assert.equal(s.starts[0].opts.assignedByCrew, true);
		assert.deepEqual(s.log, ["1:In Progress"]);
		assert.deepEqual(warnings, []);
	});

	test("an issue you wrote starts as your own job; one someone else wrote does not (ADR 0034)", async () => {
		const s = setup([issue(1, { author: "me" }), issue(2, { author: "octo" })]);
		for (const n of [1, 2]) {
			const run = startIssue(s.crew, s.store, s.github, "/repo", n);
			await settle();
			s.gates.at(-1)!();
			await run;
		}
		assert.deepEqual(s.starts.map((x) => (x.opts as { issueByOwner?: boolean }).issueByOwner), [true, undefined]);
	});

	test("a board job follows the filing flag; the old autoApprove shorthand never reaches it", async () => {
		const s = setup([issue(1)]);
		const run = startIssue(s.crew, s.store, s.github, "/repo", 1, { noIssues: true, autoApprove: true } as BoardJobOptions);
		await settle();
		s.gates[0]();
		await run;
		assert.equal(s.starts[0].opts.noIssues, true);
		assert.deepEqual([s.starts[0].opts.skipPlanApproval, s.starts[0].opts.skipPushApproval, s.starts[0].opts.handPickedSkips], [undefined, undefined, undefined]);
		assert.equal((s.starts[0].opts as { autoApprove?: boolean }).autoApprove, undefined);
	});

	test("a board job with no skips asks for both approvals", async () => {
		const s = setup([issue(1)]);
		const run = startIssue(s.crew, s.store, s.github, "/repo", 1, {});
		await settle();
		s.gates[0]();
		await run;
		assert.equal(s.starts[0].opts.skipPlanApproval, undefined);
		assert.equal(s.starts[0].opts.skipPushApproval, undefined);
		assert.equal(s.starts[0].opts.handPickedSkips, undefined);
	});

	test("one issue you start skips only what you turned on for it, marked as yours (#123)", async () => {
		const s = setup([issue(1), issue(2)]);
		const one = startIssue(s.crew, s.store, s.github, "/repo", 1, { skipPlanApproval: true });
		await settle();
		s.gates[0]();
		await one;
		assert.deepEqual([s.starts[0].opts.skipPlanApproval, s.starts[0].opts.skipPushApproval, s.starts[0].opts.handPickedSkips], [true, undefined, true]);
		const both = startIssue(s.crew, s.store, s.github, "/repo", 2, { skipPlanApproval: true, skipPushApproval: true });
		await settle();
		s.gates[1]();
		await both;
		assert.deepEqual([s.starts[1].opts.skipPlanApproval, s.starts[1].opts.skipPushApproval, s.starts[1].opts.handPickedSkips], [true, true, true]);
	});

	test("a skipped start works from the text the person read: copied, no link, refused when edited after seen (#123)", async () => {
		const read = issue(1, { body: "Do the thing.", updatedAt: "2026-11-06T10:00:00Z" });
		const s = setup([read, issue(2, { body: "Other.", updatedAt: "2026-11-06T12:00:00Z" }), issue(3, { body: "Asked.", updatedAt: "2026-11-06T12:00:00Z" })]);
		const ok = startIssue(s.crew, s.store, s.github, "/repo", 1, { skipPlanApproval: true, seen: "2026-11-06T10:00:00Z" });
		await settle();
		s.gates[0]();
		await ok;
		assert.match(s.starts[0].task, /^#1 issue 1\n[^]*This text is the whole task[^]*Do the thing\./);
		assert.doesNotMatch(s.starts[0].task, /github\.com|issues\/1/, "no link to the live issue and its comments");
		await assert.rejects(startIssue(s.crew, s.store, s.github, "/repo", 2, { skipPushApproval: true, seen: "2026-11-06T10:00:00Z" }), /#2 changed on GitHub after you looked at it/);
		assert.equal(s.starts.length, 1, "nothing starts for an issue edited after the person read it");
		const asks = startIssue(s.crew, s.store, s.github, "/repo", 3, { seen: "2026-11-06T10:00:00Z" });
		await settle();
		s.gates[1]();
		await asks;
		assert.match(s.starts[1].task, /GitHub issue https:\/\/github\.com\/o\/r\/issues\/3:/, "without a skip, nothing changes: the task links the issue");
	});

	test("Auto-pick refuses a skip, and starts nothing: it picks issues no person chose (#90, #123)", async () => {
		const s = setup([issue(1, { labels: ["bug"] })]);
		for (const o of [{ skipPlanApproval: true }, { skipPushApproval: true }]) {
			await assert.rejects(runBoard(s.crew, s.store, {} as Actions, s.github, "/repo", 2, false, o), /Auto-pick always asks/);
			await assert.rejects(runBoard(s.crew, s.store, {} as Actions, s.github, "/repo", 2, true, o), /Auto-pick always asks/, "a dry run too");
		}
		assert.equal(s.starts.length, 0);
	});

	test("a pass with max 2 starts two unlabelled issues, assigns both, and skips no approval", async () => {
		const bare = (n: number) => issue(n, { labels: ["bug"] });
		const s = setup([bare(1), bare(2), bare(3)]);
		const run = runBoard(s.crew, s.store, {} as Actions, s.github, "/repo", 2, false, {});
		// The second start waits on the claim lock, so its gate opens after the first one is released.
		for (let i = 0; i < 2; i++) {
			while (s.gates.length <= i) await settle();
			s.gates[i]();
		}
		const r = await run;
		assert.deepEqual(r.started.map((j) => j.issue).sort(), [1, 2]);
		assert.deepEqual(s.starts.map((x) => [x.opts.issue, x.opts.assignedByCrew, x.opts.skipPlanApproval, x.opts.handPickedSkips]).sort(), [[1, true, undefined, undefined], [2, true, undefined, undefined]]);
	});

	test("a pass with a pick mode gives it to every job it starts (#381)", async () => {
		const s = setup([issue(1, { labels: ["bug"] }), issue(2, { labels: ["bug"] })]);
		const run = runBoard(s.crew, s.store, {} as Actions, s.github, "/repo", 2, false, { pickMode: "cost" });
		for (let i = 0; i < 2; i++) {
			while (s.gates.length <= i) await settle();
			s.gates[i]();
		}
		await run;
		assert.deepEqual(s.starts.map((x) => x.opts.pickMode), ["cost", "cost"]);
	});

	test("a pass with pickSkips gives it to every job it starts (ADR 0046)", async () => {
		const s = setup([issue(1, { labels: ["bug"] }), issue(2, { labels: ["bug"] })]);
		const run = runBoard(s.crew, s.store, {} as Actions, s.github, "/repo", 2, false, { pickSkips: true });
		for (let i = 0; i < 2; i++) {
			while (s.gates.length <= i) await settle();
			s.gates[i]();
		}
		await run;
		assert.deepEqual(s.starts.map((x) => x.opts.pickSkips), [true, true]);
	});

	test("tier2: skip keeps a pass off risk:tier2 issues; proposal goes on the job; a proposal holds its issue but no slot (#100)", async () => {
		const s = setup([serial(1), issue(2, { labels: ["bug"] })]);
		const run = runBoard(s.crew, s.store, {} as Actions, s.github, "/repo", 2, false, { tier2: "skip" });
		while (s.gates.length < 1) await settle();
		s.gates[0]();
		const r = await run;
		assert.deepEqual(r.started.map((j) => j.issue), [2]);
		assert.equal(r.skipped, 1);
		const p = setup([issue(3)]);
		const one = startIssue(p.crew, p.store, p.github, "/repo", 3, { tier2: "proposal" });
		await settle();
		p.gates[0]();
		await one;
		assert.equal((p.starts[0].opts as { tier2?: string }).tier2, "proposal");
		const proposal = { ...job(3, "proposal") };
		assert.equal(holdsSlot(proposal), false);
		assert.deepEqual(readyIssues([issue(3)], [proposal]), [], "and no second job for it");
	});

	test("a board pass does not pick again an issue whose newest job ended as a proposal, accepted or rejected; a person can start it by hand (#137)", async () => {
		const at = (j: Job, createdAt: string, o: Partial<Job> = {}) => ({ ...j, createdAt, ...o });
		const rejected = at(job(3, "cancelled"), "2026-11-06T01", { proposed: true });
		const accepted = at(job(4, "done"), "2026-11-06T01", { proposed: true, proposalUrl: "https://github.com/o/r/issues/4#issuecomment-1" });
		const plainCancel = at(job(5, "cancelled"), "2026-11-06T01");
		const issues = [issue(3), issue(4), issue(5), issue(6)];
		assert.deepEqual(readyIssues(issues, [rejected, accepted, plainCancel]).map((i) => i.number), [5, 6], "a rejected proposal no longer loops: reject, re-pick, re-plan");
		const byHand = at(job(3, "cancelled"), "2026-11-06T02");
		assert.deepEqual(readyIssues(issues, [byHand, rejected, accepted]).map((i) => i.number), [3, 5, 6], "the newest job decides: one a person started since, and rejected, frees it again");
		assert.equal(holdsIssue(accepted), false, "an accepted proposal gave its issue back: it can be deleted");
		assert.equal(holdsIssue(at(job(4, "proposal"), "x")), true, "one not decided yet holds it");
		const s = setup([issue(3), issue(4)]);
		s.store.save({ ...rejected, baseRepo: "/repo" });
		s.store.save({ ...accepted, baseRepo: "/repo" });
		for (const n of [3, 4]) {
			const run = startIssue(s.crew, s.store, s.github, "/repo", n);
			await settle();
			s.gates.at(-1)!();
			assert.equal((await run).job.issue, n, "Start job by hand still works");
		}
	});

	test("the proposal record outlives a deleted job; a start by hand clears it (#137)", async () => {
		const s = setup([issue(3), issue(4), issue(5)]);
		leaveToPeople(s.home, "/repo", 3); // its job was deleted since
		const dry = await runBoard(s.crew, s.store, {} as Actions, s.github, "/repo", 4, true);
		assert.deepEqual(dry.picks.map((i) => i.number), [4, 5], "a deleted job's issue is still left to people");
		assert.equal(dry.waiting, 0, "and it is not counted as waiting");
		const run = startIssue(s.crew, s.store, s.github, "/repo", 3);
		await settle();
		s.gates.at(-1)!();
		await run;
		assert.deepEqual([...leftToPeople(s.home, "/repo")], [], "starting it by hand clears the record: the new job decides now");
	});

	test("a proposal record crew cannot read stops the pass with the file's name; one it cannot write is said in the job's note (#137)", () => {
		const home = tempDir("crew-left-");
		writeFileSync(join(home, "proposals.json"), "[1]");
		assert.throws(() => leftToPeople(home, "/repo"), /proposals\.json is not a JSON object: fix it, or delete it/);
		const j = { ...job(3, "planning"), status: "planning" as const };
		assert.match(markProposed(j, "proposal", home) ?? "", /could not record that issue #3 is left to people .*: a board pass may plan it again/);
		assert.equal(j.proposed, true);
		assert.equal(markProposed({ ...job(3, "working") }, "cancelled", home), undefined, "not a proposal: nothing to record");
	});

	test("a broken proposal record never blocks a start by hand: it warns; the board pass stops naming the file (#137)", async () => {
		const s = setup([issue(1)]);
		writeFileSync(join(s.home, "proposals.json"), "{ nope");
		await assert.rejects(runBoard(s.crew, s.store, {} as Actions, s.github, "/repo", 2, true), /proposals\.json is not a JSON object/);
		const run = startIssue(s.crew, s.store, s.github, "/repo", 1);
		await settle();
		s.gates.at(-1)!();
		const { job: started, warnings } = await run;
		assert.equal(started.issue, 1);
		assert.match(warnings.join("\n"), /#1: started, but its proposal record was not cleared \(.*proposals\.json is not a JSON object/);
	});

	test("a board job saves the repo its issue came from, from the issue's URL: upstream in a fork clone (#137)", async () => {
		const s = setup([issue(1, { url: "https://github.com/upstream/r/issues/1" }), issue(2, { url: "https://example.com/x" })]);
		for (const n of [1, 2]) {
			const run = startIssue(s.crew, s.store, s.github, "/repo", n);
			await settle();
			s.gates.at(-1)!();
			await run;
		}
		assert.deepEqual(s.starts.map((x) => (x.opts as { issueRepo?: string }).issueRepo), ["github.com/upstream/r", undefined], "a URL crew cannot read saves none: gh's default repo, as the board");
		assert.equal(issueRepoOf("https://github.com/o/r/issues/7", 8), undefined, "the URL must name this issue");
		assert.equal(issueRepoOf("https://github.com/-R/r/issues/7", 7), undefined);
	});

	test("the same issue started twice at once gets one job", async () => {
		const s = setup([issue(1)]);
		const runs = [startIssue(s.crew, s.store, s.github, "/repo", 1), startIssue(s.crew, s.store, s.github, "/repo", 1)];
		await settle();
		await settle();
		s.gates.forEach((g) => g());
		const results = await Promise.allSettled(runs);
		assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
		assert.match(String((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason), /already has a job/);
		assert.equal(s.starts.length, 1);
	});

	test("a second issue starts while the first is still planning", async () => {
		const s = setup([issue(1), issue(2)]);
		const first = startIssue(s.crew, s.store, s.github, "/repo", 1);
		await settle();
		assert.equal(s.starts.length, 1, "the first is planning");
		const second = startIssue(s.crew, s.store, s.github, "/repo", 2);
		await settle();
		assert.equal(s.starts.length, 2, "the second did not wait for it");
		s.gates.forEach((g) => g());
		await Promise.all([first, second]);
	});

	test("a cancelled job does not hold the issue", async () => {
		const s = setup([issue(1)]);
		s.store.save({ ...job(1, "cancelled"), baseRepo: "/repo" });
		const run = startIssue(s.crew, s.store, s.github, "/repo", 1);
		await settle();
		s.gates[0]();
		assert.equal((await run).job.issue, 1);
	});

	test("the same number in another repo is another issue", async () => {
		const s = setup([issue(1)]);
		s.store.save({ ...job(1, "working"), baseRepo: "/other" });
		const run = startIssue(s.crew, s.store, s.github, "/repo", 1);
		await settle();
		s.gates[0]();
		assert.equal((await run).job.issue, 1);
	});

	test("refuses a closed or missing issue, and an open blocker", async () => {
		const s = setup([issue(2, { blockers: [{ number: 1, open: true }] })]);
		await assert.rejects(startIssue(s.crew, s.store, s.github, "/repo", 9), /#9 is not open/);
		await assert.rejects(startIssue(s.crew, s.store, s.github, "/repo", 2), /blocked by #1/);
		assert.equal(s.starts.length, 0);
	});

	test("a closed blocker does not stop it", async () => {
		const s = setup([issue(2, { blockers: [{ number: 1, open: false }] })]);
		const run = startIssue(s.crew, s.store, s.github, "/repo", 2);
		await settle();
		s.gates[0]();
		assert.equal((await run).job.issue, 2);
	});

	test("an assign that fails is a warning, and the job still starts", async () => {
		const s = setup([issue(1)], { assign: async () => Promise.reject(new Error("no permission")) });
		const run = startIssue(s.crew, s.store, s.github, "/repo", 1);
		await settle();
		s.gates[0]();
		const { warnings } = await run;
		assert.match(warnings.join(), /no permission/);
		assert.equal(s.starts[0].opts.assignedByCrew, false);
	});

	test("a user already assigned is not marked as crew's assignment", async () => {
		const s = setup([issue(1)], { assign: async () => false });
		const run = startIssue(s.crew, s.store, s.github, "/repo", 1);
		await settle();
		s.gates[0]();
		await run;
		assert.equal(s.starts[0].opts.assignedByCrew, false);
	});

	test("a job cancelled at the start gives the issue back", async () => {
		const s = setup([issue(1)]);
		const start = s.crew.start.bind(s.crew);
		s.crew.start = (async (t: string, r: string, o: { issue?: number; assignedByCrew?: boolean }) => {
			const pending = start(t, r, o as never);
			s.gates[0]();
			return { ...(await pending), status: "cancelled" };
		}) as never;
		const { job } = await startIssue(s.crew, s.store, s.github, "/repo", 1);
		assert.deepEqual(s.log, ["1:In Progress", "1:Todo", "unassign:1"]);
		assert.equal(s.store.load(job.id).assignedByCrew, undefined, "given back once: a later reject leaves the issue alone (#78)");
	});

	test("a job cancelled at the start that another process already gave back is not unassigned again (#78)", async () => {
		const s = setup([issue(1)]);
		const start = s.crew.start.bind(s.crew);
		s.crew.start = (async (t: string, r: string, o: { issue?: number; assignedByCrew?: boolean }) => {
			const pending = start(t, r, o as never);
			s.gates[0]();
			const j = await pending;
			const { assignedByCrew: _, ...released } = s.store.load(j.id); // a reject elsewhere released it
			s.store.save(released as Job);
			return { ...j, status: "cancelled" };
		}) as never;
		await startIssue(s.crew, s.store, s.github, "/repo", 1);
		assert.deepEqual(s.log, ["1:In Progress", "1:Todo"]);
	});

	test("reads only the issue it starts, not every open issue (#78)", async () => {
		const s = setup([issue(1), issue(2)]);
		const run = startIssue(s.crew, s.store, s.github, "/repo", 2);
		await settle();
		s.gates[0]();
		assert.equal((await run).job.issue, 2);
		assert.equal(s.read.all, 0);
	});

	test("a lock left by a crash is taken over; a fresh one is waited for", async () => {
		const s = setup([issue(1)]);
		const lock = join(s.home, "board-claim.lock");
		writeFileSync(lock, "");
		const old = new Date(Date.now() - 5 * 60_000);
		utimesSync(lock, old, old);
		const run = startIssue(s.crew, s.store, s.github, "/repo", 1);
		await settle();
		s.gates[0]();
		assert.equal((await run).job.issue, 1);
		assert.equal(existsSync(lock), false);
	});
});

// A shell-script gh: not on Windows.
test("GhBoard.issue: an open issue of this repo, else nothing: closed, a PR, gone, or moved to another repo (#78)", { skip: process.platform === "win32" }, async () => {
	const bin = tempDir("crew-gh-");
	const here = "https://api.github.com/repos/o/r";
	const one = (o: object) => JSON.stringify({ number: 5, state: "open", title: "t", body: "b", html_url: "https://github.com/o/r/issues/5", labels: [{ name: "bug" }], repository_url: here, author_association: "CONTRIBUTOR", ...o });
	writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$2" in
  --paginate) echo '[[{"number": 2, "state": "open"}]]' ;;
  'repos/{owner}/{repo}') echo '${here}' ;;
  'repos/{owner}/{repo}/issues/5') echo '${one({})}' ;;
  'repos/{owner}/{repo}/issues/6') echo '${one({ number: 6, state: "closed" })}' ;;
  'repos/{owner}/{repo}/issues/7') echo '${one({ number: 7, pull_request: {} })}' ;;
  'repos/{owner}/{repo}/issues/8') echo '${one({ number: 3, repository_url: "https://api.github.com/repos/o/other" })}' ;;
  'repos/{owner}/{repo}/issues/10') echo '${one({ number: 10, repository_url: "https://api.github.com/repos/o/other" })}' ;;
  *) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
esac
`, { mode: 0o755 });
	const path = process.env.PATH;
	process.env.PATH = `${bin}${delimiter}${path}`;
	try {
		const gh = new GhBoard();
		const found = await gh.issue(bin, 5);
		assert.equal(found?.number, 5);
		assert.deepEqual(found?.labels, ["bug"]);
		assert.equal(found?.authorAssociation, "CONTRIBUTOR", "GitHub's author_association is read (#446)");
		assert.deepEqual(found?.blockers, [{ number: 2, open: true }]);
		for (const n of [6, 7, 8, 9, 10]) assert.equal(await gh.issue(bin, n), undefined, String(n));
	} finally {
		process.env.PATH = path;
	}
});
