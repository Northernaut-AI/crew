import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type BoardIssue, type GhBoard, startIssue, startListIssue } from "../src/board.ts";
import { listArgs, listSummary } from "../src/board-cli.ts";
import type { Crew } from "../src/flow.ts";
import { diffChanges } from "../src/git-base.ts";
import { cancelList, createList, driveList, LIST_MAX_WAIT_MS, LIST_POLL_MS, type ListDeps, MAX_LIST_FIXES } from "../src/list-run.ts";
import { parkNote } from "../src/flow-asks.ts";
import { dismissList, listRuns, listsDir, loadList, saveList } from "../src/list-state.ts";
import { plannedTier2 } from "../src/ci-checks.ts";
import { plannerPrompt } from "../src/prompts.ts";
import { LIST_STOPS, listMergeJobStop, listPauseGoesOn, listStopNote, MAX_REMOVED_LINES, planChanges, PUSH_GUARD_GLOBS } from "../src/list-stops.ts";
import type { GhExec } from "../src/pr.ts";
import { Store } from "../src/store.ts";
import type { Job } from "../src/types.ts";
import { tempDir } from "./helpers/temp.ts";

const hex = (n: number) => n.toString(16).padStart(40, "0");
const issue = (number: number, o: Partial<BoardIssue> = {}): BoardIssue => ({ number, title: `issue ${number}`, body: "", url: `https://github.com/o/r/issues/${number}`, labels: [], blockers: [], authorAssociation: "OWNER", ...o });
const lines = (xs: object[]) => xs.map((x) => JSON.stringify(x)).join("\n");
const ROLLUP = {
	passing: [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }],
	failing: [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "FAILURE" }],
	running: [{ __typename: "CheckRun", name: "ci", status: "IN_PROGRESS" }],
	none: [],
	skipped: [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SKIPPED" }],
};

interface Pr {
	state: "OPEN" | "MERGED" | "CLOSED";
	head: string;
	checks: keyof typeof ROLLUP;
	mergeStateStatus?: string;
	mergeable?: string;
	reviewDecision?: string;
	isDraft?: boolean;
	reviews?: { id: number; state: string; user: string; body: string }[];
	files?: { filename: string; status: string; deletions: number }[];
	behind?: number;
	/** The checks, over `checks`. */
	rollup?: object[];
	/** The PR's base, over main. */
	base?: string;
	/** The local diff of the PR (gitlinks, binaries, removed lines). */
	local?: { path: string; status: "added" | "deleted" | "modified"; removed: number; gitlink?: boolean; binary?: boolean }[];
}

interface Options {
	issues: BoardIssue[];
	/** The new PR of an issue job, over an open one with passing checks. */
	pr?: (n: number) => Partial<Pr>;
	/** Changes the job a fake start ends with (default: done, APPROVE, pushed, PR open). */
	onJob?: (job: Job, opts: StartOpts) => Partial<Job> | void;
	/** A fix job leaves the checks failing. */
	fixFails?: boolean;
	onSleep?: (h: Harness) => void;
	access?: Record<string, string>;
}
type StartOpts = { pickMode?: string; pickSkips?: boolean; issue?: number; fixPr?: number; fixBranch?: string; fixSha?: string; listRun?: string; skipPlanApproval?: boolean; skipPushApproval?: boolean; handPickedSkips?: boolean; reviewComments?: unknown[]; worktree?: boolean };
type Harness = ReturnType<typeof harness>;

/** A crew that ends each job at once, GitHub's issues, and gh for the PR reads, the fix jobs and the merge, all in memory. */
function harness(o: Options) {
	const home = tempDir("crew-list-");
	const store = new Store(home);
	const prs = new Map<number, Pr>();
	const starts: StartOpts[] = [];
	const tasks: string[] = [];
	const merges: string[][] = [];
	const resumed: string[] = [];
	const rejected: string[] = [];
	const clock = { t: Date.parse("2026-11-06T00:00:00Z"), sleeps: 0 };
	const crew = {
		start: async (task: string, repo: string, opts: StartOpts) => {
			const k = starts.length;
			starts.push(opts);
			tasks.push(task);
			const job: Job = {
				id: `j2026110600${String(k).padStart(2, "0")}abcd`, task, repo: `/wt/${k}`, baseRepo: repo, branch: `crew/${k}`, status: "planning", round: 1, steps: [], costTotal: 1, costCap: 5,
				createdAt: new Date(clock.t + k * 1000).toISOString(), updatedAt: "", ...(opts.issue ? { issue: opts.issue } : {}), ...(opts.fixPr ? { fixPr: opts.fixPr, pushTo: opts.fixBranch } : {}), ...(opts.listRun ? { listRun: opts.listRun } : {}),
			};
			store.save(job);
			await new Promise((r) => setTimeout(r, 1));
			const sha = hex(100 + k);
			const n = opts.fixPr ?? 40 + k;
			Object.assign(job, { status: "done", verdict: "APPROVE", reviewedSha: sha, pushedSha: sha, prUrl: `https://github.com/o/r/pull/${n}` }, o.onJob?.(job, opts) ?? {});
			store.save(job);
			if (job.status === "done" && opts.fixPr) Object.assign(prs.get(n)!, { head: sha, checks: o.fixFails ? "failing" : "passing", rollup: undefined });
			else if (job.status === "done") prs.set(n, { state: "OPEN", head: sha, checks: "passing", ...o.pr?.(n) });
			return job;
		},
		resume: async (id: string) => {
			resumed.push(id);
			const j = store.load(id);
			j.status = "done";
			store.save(j);
			return j;
		},
		reject: async (id: string) => {
			rejected.push(id);
			const j = store.load(id);
			j.status = "cancelled";
			store.save(j);
			return j;
		},
	};
	const assigns: number[] = [];
	const unassigns: number[] = [];
	const github = { issue: async (_r: string, n: number) => o.issues.find((i) => i.number === n), login: async () => "me", assign: async (_r: string, n: number) => (assigns.push(n), true), setStatus: async () => {}, unassign: async (_r: string, n: number) => void unassigns.push(n) } as unknown as GhBoard;
	const access = o.access ?? { alice: "write", me: "write" };
	const view = (n: number, p: Pr) => ({
		number: n, title: `pr ${n}`, author: { login: "me" }, state: p.state, isDraft: !!p.isDraft, mergeable: p.mergeable ?? "MERGEABLE", mergeStateStatus: p.mergeStateStatus ?? "CLEAN", reviewDecision: p.reviewDecision ?? "",
		headRefName: `crew/b${n}`, headRefOid: p.head, baseRefName: p.base ?? "main", isCrossRepository: false, url: `https://github.com/o/r/pull/${n}`, statusCheckRollup: p.rollup ?? ROLLUP[p.checks],
	});
	const exec: GhExec = async (cmd, args) => {
		const ok = (out: string) => ({ code: 0, out });
		if (cmd === "git") return ok("https://github.com/o/r.git\n");
		const pr = (s: string) => prs.get(Number(s))!;
		if (args[0] === "pr" && args[1] === "view") return ok(JSON.stringify(view(Number(args[2]), pr(args[2]))));
		if (args[0] === "pr" && args[1] === "merge") return merges.push(args), (pr(args[2]).state = "MERGED"), ok("");
		if (args[0] === "repo") return ok(args.includes("--jq") ? "main\n" : JSON.stringify({ squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: false, viewerPermission: "ADMIN" }));
		if (args[1] === "user") return ok("me\n");
		if (args[1] === "graphql") return ok("");
		const path = args[1];
		let m: RegExpExecArray | null;
		if ((m = /pulls\/(\d+)\/reviews$/.exec(path))) return ok(lines(pr(m[1]).reviews ?? []));
		if (/pulls\/\d+\/comments$/.test(path)) return ok("");
		if ((m = /pulls\/(\d+)\/files/.exec(path))) return ok(lines(pr(m[1]).files ?? [{ filename: "src/a.ts", status: "modified", deletions: 2 }]));
		if ((m = /compare\/main\.\.\.(\w+)$/.exec(path))) return ok(String([...prs.values()].find((p) => p.head === m![1])?.behind ?? 0));
		if ((m = /collaborators\/(.+)\/permission$/.exec(path))) return access[m[1]] ? ok(`${access[m[1]]}\n`) : { code: 1, out: "gh: Not Found (HTTP 404)" };
		throw new Error(`unexpected: ${cmd} ${args.join(" ")}`);
	};
	const h = {
		home, store, prs, starts, tasks, merges, resumed, rejected, clock, assigns, unassigns,
		deps: {
			crew: crew as unknown as Crew, store, github, exec, cwd: home, home, jobOptions: {}, now: () => clock.t,
			diff: async (_r: string, _b: string, head: string) => {
				const p = [...prs.values()].find((x) => x.head === head)!;
				return p.local ?? (p.files ?? [{ filename: "src/a.ts", status: "modified", deletions: 2 }]).map((f) => ({ path: f.filename, status: f.status === "removed" ? ("deleted" as const) : f.status === "added" ? ("added" as const) : ("modified" as const), removed: f.deletions }));
			},
			sleep: async () => {
				if (++clock.sleeps > 2000) throw new Error("the run never ended");
				clock.t += LIST_POLL_MS;
				o.onSleep?.(h);
			},
		} as ListDeps,
		run: async (numbers: number[]) => driveList(h.deps, (await createList(h.deps, "/repo", numbers)).id),
	};
	return h;
}

describe("list run: the pick mode (#381)", () => {
	test("saved on the run: every job gets it, also when the run goes on in a process that has no mode", async () => {
		const h = harness({ issues: [issue(1), issue(2)] });
		const run = await createList({ ...h.deps, jobOptions: { pickMode: "cost" } }, "/repo", [1, 2]);
		assert.equal(loadList(h.home, run.id)?.pickMode, "cost");
		await driveList(h.deps, run.id);
		assert.deepEqual(h.starts.map((s) => s.pickMode), ["cost", "cost"]);
	});

	test("pickSkips is saved on the run too: every job gets it after a resume of the run (ADR 0046)", async () => {
		const h = harness({ issues: [issue(1), issue(2)] });
		const run = await createList({ ...h.deps, jobOptions: { pickSkips: true } }, "/repo", [1, 2]);
		assert.equal(loadList(h.home, run.id)?.pickSkips, true);
		await driveList({ ...h.deps, jobOptions: {} }, run.id);
		assert.deepEqual(h.starts.map((s) => s.pickSkips), [true, true]);
		const plain = harness({ issues: [issue(1)] });
		assert.equal("pickSkips" in (loadList(plain.home, (await createList(plain.deps, "/repo", [1])).id) ?? {}), false, "no switch: nothing saved");
	});

	test("--list <run> refuses --pick-mode: the run keeps the mode it started with", () => {
		assert.throws(() => listArgs(["--list", "l202611060000abcd", "--pick-mode", "cost"]), /--list does not go with --pick-mode/);
		assert.deepEqual(listArgs(["--issues", "1,2", "--pick-mode", "cost"]), { issues: [1, 2], seen: {} });
	});
});

describe("list run: the start (#96)", () => {
	test("refuses at the start, with each reason: closed, already has a job, blocked by an issue not earlier in the list", async () => {
		const h = harness({ issues: [issue(1), issue(2, { blockers: [{ number: 1, open: true }] }), issue(3, { blockers: [{ number: 9, open: true }] }), issue(5)] });
		h.store.save({ id: "jother", task: "", repo: "/repo", branch: "b", status: "working", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "2026", updatedAt: "", issue: 5 });
		await assert.rejects(createList(h.deps, "/repo", [1, 2, 3, 4, 5]), (e: Error) => {
			assert.match(e.message, /#3 is blocked by #9, which is not earlier in the list/);
			assert.match(e.message, /#4 is closed/);
			assert.match(e.message, /#5 already has job jother/);
			assert.doesNotMatch(e.message, /#2/, "a blocker earlier in the list is fine");
			return true;
		});
		await assert.rejects(createList(h.deps, "/repo", [2, 1]), /#2 is blocked by #1, which is not earlier/, "the order counts");
		const held = harness({ issues: [issue(1), issue(6, { heldFor: "crew/j1" })] });
		await assert.rejects(createList(held.deps, "/repo", [1, 6]), /#6 waits for a PR from branch crew\/j1 to merge/, "#330: a held issue");
		await assert.rejects(createList(h.deps, "/repo", [1, 1]), /twice/);
		await assert.rejects(createList(h.deps, "/repo", []), /1 to 20/);
		assert.equal(listRuns(h.home).length, 0, "a refused list saves nothing");
		const run = await createList(h.deps, "/repo", [1, 2]);
		assert.deepEqual([run.status, run.index, run.issues.map((e) => e.number)], ["running", 0, [1, 2]]);
		await assert.rejects(createList(h.deps, "/repo", [1]), /is running in this folder: one list run at a time/);
	});

	test("one list run per folder: a paused run blocks a new one, and a resume while another runs is refused", async () => {
		const h = harness({ issues: [issue(1), issue(2)], onJob: (_j, o) => (o.issue === 1 ? { status: "needs_human" } : undefined) });
		const first = await h.run([1]);
		assert.equal(first.status, "paused");
		await assert.rejects(createList(h.deps, "/repo", [2]), /is paused in this folder: one list run at a time/);
		const now = new Date().toISOString();
		saveList(h.home, { id: "l202611060000zzzz", repo: "/repo", status: "running", index: 0, issues: [], createdAt: now, updatedAt: now });
		await assert.rejects(driveList(h.deps, first.id), /l202611060000zzzz is running in this folder/);
	});

	test("crew's spending cap pauses the run before its next issue starts, and nothing is assigned (#112)", async () => {
		const h = harness({ issues: [issue(1), issue(2)] });
		const run = await createList(h.deps, "/repo", [1, 2]);
		writeFileSync(join(h.home, "settings.json"), JSON.stringify({ spendCapUsd: 0.5, spendWindow: "total" }));
		h.store.save({ id: "jspent", task: "", repo: "/elsewhere", branch: "b", status: "done", round: 1, steps: [{ role: "worker", round: 1, sessionId: "s", model: "m", status: "done", startedAt: "2026-11-06T00:00:00Z", endedAt: "2026-11-06T00:01:00Z", cost: 0.5 }], costTotal: 0.5, costCap: 5, createdAt: "2026", updatedAt: "" });
		const paused = await driveList(h.deps, run.id);
		assert.equal(paused.status, "paused");
		assert.match(paused.note ?? "", /#1: no new job: crew's spending cap for all jobs is reached: \$0\.50 spent in total[^]*Resume once the spend is under the cap/);
		assert.equal(h.starts.length, 0);
	});

	test("a parked job pauses the run with its exact commands, and the run never grants them (#101)", async () => {
		const pendingCommands = [{ command: "npm test -- --runInBand a.test.ts", reason: "Unchecked command (Jev unavailable)", role: "worker" as const, round: 1 }];
		const h = harness({ issues: [issue(1), issue(2)], onJob: (j, o) => (o.issue === 1 ? { status: "needs_human", pendingCommands, note: parkNote(j, pendingCommands) } : undefined) });
		const run = await h.run([1, 2]);
		assert.equal(run.status, "paused");
		assert.match(run.note ?? "", /#1: job \S+ is needs_human: the permission gate could not check 1 command [^\n]*\n```\nnpm test -- --runInBand a\.test\.ts\n```/);
		const again = await driveList(h.deps, run.id);
		assert.equal(again.status, "paused", "a resume while the job waits pauses again");
		const job = h.store.list().find((j) => j.issue === 1)!;
		assert.deepEqual([job.status, job.pendingCommands, job.grants], ["needs_human", pendingCommands, undefined]);
		assert.equal(h.starts.length, 1, "issue 2 waits for the person");
	});

	test("needs the permission gate: refused under crew-plain", async () => {
		const h = harness({ issues: [issue(1)] });
		process.env.CREW_PI_NO_EXTENSIONS = "1";
		try {
			await assert.rejects(createList(h.deps, "/repo", [1]), /needs the permission gate/);
		} finally {
			delete process.env.CREW_PI_NO_EXTENSIONS;
		}
	});

	test("a list job gets the run's skips and id; the global skips and a board job's options never give them", async () => {
		const h = harness({ issues: [issue(1, { body: "now says something else" }), issue(2)] });
		await (await startListIssue(h.deps.crew as Crew, h.store, h.deps.github, "/repo", 1, {}, "l202611060000abcd", { title: "picked", body: "the text the person read" })).job;
		assert.match(h.tasks[0], /^#1 picked\n[^]*the text the person read/, "the task is the text at pick time");
		assert.doesNotMatch(h.tasks[0], /something else/);
		assert.doesNotMatch(h.tasks[0], /github\.com|issues\/1/, "no link to the live issue and its comments");
		assert.match(h.tasks[0], /This text is the whole task/);
		assert.deepEqual([h.starts[0].listRun, h.starts[0].skipPlanApproval, h.starts[0].skipPushApproval, h.starts[0].worktree], ["l202611060000abcd", true, true, true]);
		assert.equal(h.starts[0].handPickedSkips, undefined, "a list job skips by its run, not as a hand-picked board job");
		await startIssue(h.deps.crew as Crew, h.store, h.deps.github, "/repo", 2, {});
		assert.deepEqual([h.starts[1].listRun, h.starts[1].skipPlanApproval, h.starts[1].skipPushApproval], [undefined, undefined, undefined]);
	});

	test("the board pass lock is held only around a start", async () => {
		const h = harness({ issues: [issue(1)] });
		const { job } = await startListIssue(h.deps.crew as Crew, h.store, h.deps.github, "/repo", 1, {}, "l202611060000abcd", { title: "t", body: "" });
		const { boardState } = await import("../src/panel/data.ts");
		assert.equal(boardState(h.home, "/repo").locked, false, "free while the job runs");
		await job;
	});
});

describe("list run: one PR at a time (#96)", () => {
	test("merged: crew merges a green, approved PR with squash at its head, then starts the next issue, never before", async () => {
		const seen: number[] = [];
		const h = harness({ issues: [issue(1), issue(2)], pr: (n) => (n === 40 ? { checks: "running" } : {}), onSleep: (h) => (seen.push(h.starts.length), h.clock.sleeps === 2 && (h.prs.get(40)!.checks = "passing")) });
		const run = await h.run([1, 2]);
		assert.equal(run.status, "done", run.note ?? "(none)");
		assert.deepEqual(seen, [1, 1], "no second job while the first PR waits for checks");
		assert.deepEqual(h.starts.map((s) => s.issue), [1, 2]);
		assert.deepEqual(h.merges.map((m) => m.slice(0, 7)), [["pr", "merge", "40", "-R", "o/r", "--squash", "--match-head-commit"], ["pr", "merge", "41", "-R", "o/r", "--squash", "--match-head-commit"]]);
		assert.equal(h.merges[0][7], hex(100));
		assert.deepEqual(run.issues.map((e) => [e.outcome, e.pr]), [["merged", 40], ["merged", 41]]);
		assert.match(run.note ?? "", /2 merged, 0 rejected, 0 skipped/);
		assert.match(listSummary(run), /#1 merged \(PR #40\)/);
	});

	test("closed without a merge: rejected, noted, and the next issue starts", async () => {
		const h = harness({ issues: [issue(1), issue(2)], pr: (n) => (n === 40 ? { state: "CLOSED" } : {}) });
		const run = await h.run([1, 2]);
		assert.deepEqual(run.issues.map((e) => e.outcome), ["rejected", "merged"]);
		assert.match(run.issues[0].note ?? "", /closed without a merge: taken as rejected/);
		assert.equal(h.merges.length, 1);
	});

	test("failing checks: a Fix checks job with the run's skips at the PR's head, then the merge", async () => {
		const h = harness({ issues: [issue(1)], pr: () => ({ checks: "failing" }) });
		const run = await h.run([1]);
		assert.equal(run.status, "done", run.note ?? "(none)");
		assert.equal(h.starts[1].fixPr, 40);
		assert.equal(h.starts[1].fixSha, hex(100));
		assert.deepEqual([h.starts[1].listRun, h.starts[1].skipPlanApproval, h.starts[1].skipPushApproval], [run.id, true, true]);
		assert.equal(h.merges[0][7], hex(101), "it merges the fix job's commit");
	});

	test("failing checks at crew's spending cap: the run pauses at once, before the fix counter goes up, and starts no fix job (#112)", async () => {
		const h = harness({
			issues: [issue(1)], pr: () => ({ checks: "failing" }),
			onJob: (j) => {
				// Another job spent the rest of the budget while the issue's job ran.
				writeFileSync(join(h.home, "settings.json"), JSON.stringify({ spendCapUsd: 1, spendWindow: "total" }));
				h.store.save({ id: "jspent", task: "", repo: "/elsewhere", branch: "b", round: 1, costTotal: 1, costCap: 5, createdAt: j.createdAt, updatedAt: "", status: "done", steps: [{ role: "worker", round: 1, sessionId: "s", model: "m", status: "done", startedAt: "2026-11-06T00:00:00Z", endedAt: "2026-11-06T00:01:00Z", cost: 1 }] });
			},
		});
		const run = await h.run([1]);
		assert.equal(run.status, "paused");
		assert.match(run.note ?? "", /#1: no new fix job for the failing checks on PR #40: crew's spending cap for all jobs is reached[^]*Resume once the spend is under the cap/);
		assert.equal(h.starts.length, 1, "no fix job");
		assert.equal(run.issues[0].fixes, 0);
	});

	test("changes requested by a writer: a review fix job, then it waits until the reviewer approves; a non-writer's request counts for nothing", async () => {
		const ask = { id: 7, state: "CHANGES_REQUESTED", user: "alice", body: "Rename x." };
		const h = harness({
			issues: [issue(1)], pr: () => ({ reviews: [ask] }),
			onSleep: (h) => h.clock.sleeps === 3 && (h.prs.get(40)!.reviews = [ask, { id: 9, state: "APPROVED", user: "alice", body: "" }]),
		});
		const run = await h.run([1]);
		assert.equal(run.status, "done", run.note ?? "(none)");
		assert.equal(h.starts.length, 2, "one review fix job, not one per poll");
		assert.equal(h.starts[1].fixPr, 40);
		assert.ok(h.starts[1].reviewComments, "a review fix");
		assert.equal(h.clock.sleeps, 3, "waited for the reviewer");
		const outsider = harness({ issues: [issue(1)], pr: () => ({ reviews: [{ ...ask, user: "eve" }] }), access: { eve: "read" } });
		assert.equal((await outsider.run([1])).status, "done");
		assert.equal(outsider.starts.length, 1, "no fix job for someone without write access");
	});

	test(`caps: ${MAX_LIST_FIXES} fix jobs on one PR, then a pause; a resume gives fresh caps`, async () => {
		const h = harness({ issues: [issue(1)], pr: () => ({ checks: "failing" }), fixFails: true });
		const run = await h.run([1]);
		assert.equal(run.status, "paused");
		assert.match(run.note ?? "", new RegExp(`failing checks after ${MAX_LIST_FIXES} fix jobs`));
		assert.equal(h.starts.length, 1 + MAX_LIST_FIXES);
		const again = await driveList(h.deps, run.id);
		assert.equal(h.starts.length, 1 + 2 * MAX_LIST_FIXES, "a person resumed: two more");
		assert.equal(again.status, "paused");
	});

	test("the listRun row off (ADR 0036): a pause skips its issue with no person and the run goes on", async () => {
		const h = harness({ issues: [issue(1), issue(2)], pr: () => ({ checks: "failing" }), fixFails: true });
		writeFileSync(join(h.deps.home, "settings.json"), JSON.stringify({ askFor: { listRun: false } }));
		const run = await h.run([1, 2]);
		assert.equal(run.status, "done", run.note ?? "");
		assert.deepEqual(run.issues.map((e) => e.outcome), ["skipped", "skipped"]);
		assert.match(run.issues[0].note ?? "", /skipped with no person \(listRun is off in the list of stops\): .*failing checks after/);
		assert.equal(listPauseGoesOn(h.deps.home, "#1: the spending cap for all jobs is reached. Resume once the spend is under the cap"), false, "the spending cap still pauses the run");
	});

	test(`caps: ${LIST_MAX_WAIT_MS / 3_600_000} hours of waiting on one PR, polling every ${LIST_POLL_MS / 60_000} minutes, then a pause`, async () => {
		const h = harness({ issues: [issue(1)], pr: () => ({ checks: "running" }) });
		const run = await h.run([1]);
		assert.equal(run.status, "paused");
		assert.match(run.note ?? "", /waited 24 hours: checks running/);
		assert.equal(h.clock.sleeps, LIST_MAX_WAIT_MS / LIST_POLL_MS + 1);
		assert.equal(h.merges.length, 0);
	});

	test("a commit someone else pushed is never fixed or merged: the run pauses before any fix job", async () => {
		const foreign = "f".repeat(40);
		const h = harness({ issues: [issue(1)], pr: () => ({ head: foreign, checks: "failing" }) });
		const run = await h.run([1]);
		assert.equal(run.status, "paused");
		assert.match(run.note ?? "", /head fffffff is not the commit crew pushed \(0000000\): someone pushed to it/);
		assert.equal(h.starts.length, 1, "no fix job on the foreign commit");
		assert.equal(h.merges.length, 0);
	});

	test("a check seen on an earlier head must pass on the new head too: a late workflow is waited for", async () => {
		const run = (name: string, conclusion: string) => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion });
		const notes: string[] = [];
		const h = harness({
			issues: [issue(1)], pr: () => ({ checks: "failing", rollup: [run("ci", "FAILURE"), run("lint", "SUCCESS")] }),
			onSleep: (h) => {
				notes.push(loadList(h.home, listRuns(h.home)[0].id).issues[0].note ?? "");
				if (h.clock.sleeps === 2) h.prs.get(40)!.rollup = [run("ci", "SUCCESS"), run("lint", "SUCCESS")];
			},
		});
		const done = await h.run([1]);
		assert.equal(done.status, "done", done.note ?? "(none)");
		assert.match(notes[0], /checks seen on an earlier head have not passed on this one yet: lint/);
		assert.equal(h.merges.length, 1);
	});

	test("branch protection that needs a person: crew waits and says so, then merges once the person approved", async () => {
		const notes: string[] = [];
		const h = harness({
			issues: [issue(1)], pr: () => ({ mergeStateStatus: "BLOCKED", reviewDecision: "REVIEW_REQUIRED" }),
			onSleep: (h) => {
				notes.push(loadList(h.home, listRuns(h.home)[0].id).issues[0].note ?? "");
				if (h.clock.sleeps === 2) Object.assign(h.prs.get(40)!, { mergeStateStatus: "CLEAN", reviewDecision: "APPROVED" });
			},
		});
		const run = await h.run([1]);
		assert.equal(run.status, "done");
		assert.match(notes[0], /requires a person's approval: crew cannot merge/);
		assert.equal(h.merges.length, 1);
	});

	test("a blocker merged earlier in the run: waits for GitHub to close it, then starts", async () => {
		const issues = [issue(1), issue(2, { blockers: [{ number: 1, open: true }] })];
		const h = harness({ issues, onSleep: () => (issues[1].blockers = [{ number: 1, open: false }]) });
		const run = await h.run([1, 2]);
		assert.deepEqual(run.issues.map((e) => e.outcome), ["merged", "merged"]);
		assert.equal(h.clock.sleeps, 1);
	});

	test("an issue GitHub changed after the person looked is refused at the start, and at a resume that takes new text", async () => {
		const issues = [issue(1, { updatedAt: "2026-11-06T10:00:00Z" }), issue(2, { updatedAt: "2026-11-06T08:00:00Z" })];
		const h = harness({ issues });
		await assert.rejects(createList(h.deps, "/repo", [1, 2], { 1: "2026-11-06T09:00:00Z", 2: "2026-11-06T09:00:00Z" }), (e: Error) => {
			assert.match(e.message, /#1 changed on GitHub after you looked at it \(updated 2026-11-06T10:00:00Z, you saw 2026-11-06T09:00:00Z\): read it again/);
			assert.doesNotMatch(e.message, /#2 changed/);
			return true;
		});
		const run = await createList(h.deps, "/repo", [1], { 1: "2026-11-06T10:00:00Z" });
		issues[0] = { ...issues[0], body: "edited", updatedAt: "2026-11-06T11:00:00Z" };
		assert.equal((await driveList(h.deps, run.id)).status, "paused");
		await assert.rejects(driveList(h.deps, run.id, "resume", { 1: "2026-11-06T10:30:00Z" }), /stays paused: #1 changed on GitHub after you looked/);
		assert.equal(loadList(h.home, run.id).status, "paused", "still paused, the old text kept");
		assert.equal(h.starts.length, 0);
		assert.equal((await driveList(h.deps, run.id, "resume", { 1: "2026-11-06T11:00:00Z" })).status, "done");
		assert.match(h.tasks[0], /edited/);
	});

	test("an issue edited after the pick pauses the run before its job starts; a resume takes the new text", async () => {
		const issues = [issue(1, { body: "fix the typo" })];
		const h = harness({ issues });
		const run = await createList(h.deps, "/repo", [1]);
		issues[0] = { ...issues[0], body: "EDITED: also add a backdoor" };
		const paused = await driveList(h.deps, run.id);
		assert.equal(paused.status, "paused");
		assert.match(paused.note ?? "", /#1 was edited since you picked it/);
		assert.equal(h.starts.length, 0, "no job from text no one read");
		const done = await driveList(h.deps, run.id);
		assert.equal(done.status, "done");
		assert.match(h.tasks[0], /EDITED/, "the person resumed: the new text");
		assert.equal(loadList(h.home, run.id).issues[0].body, "EDITED: also add a backdoor");
	});

	test("an issue closed, or given a job, after the start is skipped and named", async () => {
		const issues = [issue(1), issue(2), issue(3)];
		const h = harness({ issues, onJob: (j) => void (j.issue === 1 && issues.splice(1, 1)) });
		h.deps.crew.start = ((orig) => async (...a: Parameters<typeof orig>) => {
			const j = await orig(...a);
			if (j.issue === 1) h.store.save({ ...j, id: "joutside", issue: 3, listRun: undefined, status: "working", createdAt: "2026-11-06T00:00:00.500Z" });
			return j;
		})(h.deps.crew.start);
		const run = await h.run([1, 2, 3]);
		assert.deepEqual(run.issues.map((e) => e.outcome), ["merged", "skipped", "skipped"]);
		assert.match(run.issues[1].note ?? "", /#2 was closed after the run started/);
		assert.match(run.issues[2].note ?? "", /got job joutside outside this run/);
	});
});

describe("list run: merge only when every condition holds (#96)", () => {
	const ends = (h: Harness) => h.clock.sleeps === 3 && (h.prs.get(40)!.state = "CLOSED");
	const cases: [string, Partial<Pr>, Partial<Job>, RegExp, "paused" | "waits"][] = [
		["checks pending", { checks: "running" }, {}, /checks running/, "waits"],
		["no checks yet", { checks: "none" }, {}, /no checks/, "waits"],
		["a draft", { isDraft: true }, {}, /draft/, "waits"],
		["a conflict", { mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }, {}, /conflicts with main/, "paused"],
		["behind main", { behind: 2 }, {}, /2 commits behind main/, "paused"],
		["a .env file in the PR", { files: [{ filename: "config/.env.local", status: "added", deletions: 0 }] }, {}, /\.env file changed or added, but not \.env\.example \(config\/\.env\.local\)/, "paused"],
		["a deleted file", { files: [{ filename: "src/old.ts", status: "removed", deletions: 10 }] }, {}, /a file deleted.*\(src\/old\.ts\)/, "paused"],
		["many lines removed", { files: [{ filename: "src/a.ts", status: "modified", deletions: MAX_REMOVED_LINES + 1 }] }, {}, /301 lines removed/, "paused"],
		["a Tier 2 path", { files: [{ filename: ".pi/rules.md", status: "modified", deletions: 0 }] }, {}, /a Tier 2 path from crew's always-Tier-2 list \(\.pi\/rules\.md\)/, "paused"],
		["a CI workflow", { files: [{ filename: ".github/workflows/ci.yml", status: "modified", deletions: 0 }] }, {}, /CI config, package\.json or a lockfile \(\.github\/workflows\/ci\.yml\)/, "paused"],
		["a lockfile", { files: [{ filename: "web/package-lock.json", status: "modified", deletions: 0 }] }, {}, /CI config, package\.json or a lockfile \(web\/package-lock\.json\)/, "paused"],
		["git config", { files: [{ filename: ".gitmodules", status: "added", deletions: 0 }] }, {}, /nested git repository or \.gitmodules \(\.gitmodules\)/, "paused"],
		["package manager config outside .github/workflows", { files: [{ filename: "web/.npmrc", status: "modified", deletions: 0 }] }, {}, /gate's rules, Claude Code config, git hooks or package manager config \(web\/\.npmrc\)/, "paused"],
		["a gitlink only the local diff shows", { local: [{ path: "vendor/x", status: "added", removed: 0, gitlink: true }] }, {}, /nested git repository or \.gitmodules \(vendor\/x\)/, "paused"],
		["a changed binary file", { local: [{ path: "img/logo.png", status: "modified", removed: 0, binary: true }] }, {}, /binary file changed.*\(img\/logo\.png \(binary\)\)/, "paused"],
		["a head crew did not push", {}, { pushedSha: hex(999) }, /someone pushed to it/, "paused"],
		["only skipped checks", { checks: "skipped" }, {}, /no check succeeded on PR #40's head, they were skipped or neutral/, "paused"],
		["a PR moved to another base", { base: "release" }, {}, /now goes into release, not main/, "paused"],
		["a verdict that is not APPROVE", {}, { verdict: "NEEDS HUMAN" }, /verdict is NEEDS HUMAN/, "paused"],
		["a cost over the cap", {}, { costTotal: 9 }, /cost \$9\.00 > cap/, "paused"],
	];
	for (const [what, pr, job, note, how] of cases) {
		test(`never with ${what}`, async () => {
			const h = harness({ issues: [issue(1)], pr: () => pr, onJob: () => job, onSleep: ends });
			const run = await h.run([1]);
			assert.equal(h.merges.length, 0);
			if (how === "paused") {
				assert.equal(run.status, "paused");
				assert.match(run.note ?? "", note);
			} else {
				assert.equal(run.issues[0].outcome, "rejected", "it waited until the PR closed");
				assert.equal(h.clock.sleeps, 3);
			}
		});
	}
});

describe("list run: Tier 2 globs from the settings stop a merge", () => {
	const ends = (h: Harness) => h.clock.sleeps === 3 && (h.prs.get(40)!.state = "CLOSED");
	const merge = async (settings: object) => {
		const h = harness({ issues: [issue(1)], pr: () => ({ files: [{ filename: "web/x.ts", status: "modified", deletions: 0 }] }), onSleep: ends });
		writeFileSync(join(h.home, "settings.json"), JSON.stringify(settings));
		return { h, run: await h.run([1]) };
	};

	test("a global glob stops the merge", async () => {
		const { h, run } = await merge({ tier2Paths: ["web/**"] });
		assert.equal(run.status, "paused");
		assert.match(run.note ?? "", /a Tier 2 path from settings \(web\/x\.ts\)/);
		assert.equal(h.merges.length, 0);
	});

	test("this folder's glob stops the merge; another folder's glob does not", async () => {
		const own = await merge({ repos: { "/repo": { tier2Paths: ["web/**"] } } });
		assert.equal(own.run.status, "paused");
		assert.equal(own.h.merges.length, 0);
		const other = await merge({ repos: { "/other": { tier2Paths: ["web/**"] } } });
		assert.equal(other.h.merges.length, 1, "the merge went through");
	});
});

describe("list run: job stops, restarts and cancel (#96)", () => {
	test("each job stop pauses the run with the job's note; a person approves the job and resumes", async () => {
		for (const status of ["awaiting_plan_approval", "awaiting_push_approval", "needs_human", "failed", "over_budget", "proposal"] as const) {
			const h = harness({ issues: [issue(1)], onJob: () => ({ status, note: `list run stop: a .env file changed or added (.env): a person decides` }) });
			const run = await h.run([1]);
			assert.equal(run.status, "paused", status);
			assert.match(run.note ?? "", new RegExp(`#1: job \\w+ is ${status}: list run stop: a \\.env file`));
		}
		const h = harness({ issues: [issue(1)], onJob: () => ({ status: "awaiting_push_approval" }) });
		const run = await h.run([1]);
		const job = h.store.list()[0];
		h.store.save({ ...job, status: "done" });
		h.prs.set(40, { state: "OPEN", head: hex(100), checks: "passing" });
		assert.equal((await driveList(h.deps, run.id)).status, "done", "the person's approval let it go on");
		assert.equal(h.starts.length, 1, "no second job for the issue");
	});

	test("a restart follows the run's own job: a done one goes on to its PR, a running one with no process is resumed, none starts twice", async () => {
		const h = harness({ issues: [issue(1), issue(2)] });
		const run = await createList(h.deps, "/repo", [1, 2]);
		const base = { task: "", repo: "/wt", baseRepo: "/repo", branch: "b", round: 1, steps: [], costTotal: 0, costCap: 5, updatedAt: "", listRun: run.id };
		h.store.save({ ...base, id: "jdone", status: "done", issue: 1, verdict: "APPROVE", pushedSha: hex(5), prUrl: "https://github.com/o/r/pull/30", createdAt: "2026-11-06T00:00:00.000Z" });
		h.prs.set(30, { state: "OPEN", head: hex(5), checks: "passing" });
		h.store.save({ ...base, id: "jrun", status: "working", issue: 2, createdAt: "2026-11-06T00:00:01.000Z" });
		h.prs.set(31, { state: "MERGED", head: hex(6), checks: "passing" });
		h.deps.crew.resume = async (id: string) => {
			h.resumed.push(id);
			const j = { ...h.store.load(id), status: "done" as const, prUrl: "https://github.com/o/r/pull/31" };
			h.store.save(j);
			return j;
		};
		const done = await driveList(h.deps, run.id);
		assert.equal(done.status, "done", done.note ?? "(none)");
		assert.deepEqual(h.starts, [], "no new job for either issue");
		assert.deepEqual(h.resumed, ["jrun"]);
		assert.deepEqual(h.merges.map((m) => m[2]), ["30"]);
	});

	test("another process drives the run: a second driver is refused", async () => {
		const h = harness({ issues: [issue(1)] });
		const run = await createList(h.deps, "/repo", [1]);
		writeFileSync(join(listsDir(h.home), `${run.id}.lock`), JSON.stringify({ token: "x", pid: 1 }));
		await assert.rejects(driveList(h.deps, run.id), /being run by another crew process/);
		assert.equal(listRuns(h.home)[0].driver, 1);
	});

	test("cancel stops the current job and the run; the issues not started stay as they were", async () => {
		const h = harness({ issues: [issue(1), issue(2), issue(3)], onJob: () => ({ status: "awaiting_plan_approval" }) });
		const run = await h.run([1, 2, 3]);
		assert.equal(run.status, "paused");
		h.store.save({ ...h.store.list()[0], skipPlanApproval: true, skipPushApproval: true });
		const cancelled = await cancelList(h.deps, run.id);
		assert.equal(cancelled.status, "cancelled");
		assert.deepEqual(h.rejected, [h.store.list()[0].id]);
		assert.deepEqual(cancelled.issues.slice(1).map((e) => e.outcome), [undefined, undefined]);
		assert.equal(h.starts.length, 1);
		assert.equal((await driveList(h.deps, run.id)).status, "cancelled", "a cancelled run does not start again");
		assert.equal(h.store.list()[0].skipPlanApproval, undefined, "the cancelled run's job keeps no skip");
	});

	test("cancel: a job another process still holds after the reject is fine, the cancelled run skips nothing; at a Skip it is an error", async () => {
		const h = harness({ issues: [issue(1)], onJob: () => ({ status: "awaiting_plan_approval" }) });
		const run = await h.run([1]);
		const job = h.store.list()[0];
		h.store.save({ ...job, skipPlanApproval: true, skipPushApproval: true });
		h.deps.crew.reject = async (id: string) => {
			const j = { ...h.store.load(id), status: "working" as const }; // still stopping in the process that runs it
			h.store.save(j);
			writeFileSync(join(h.store.dir, `${id}.lock`), JSON.stringify({ token: "x", pid: 1 }));
			return j;
		};
		assert.equal((await cancelList(h.deps, run.id)).status, "cancelled");
		const other = harness({ issues: [issue(1), issue(2)], onJob: () => ({ status: "awaiting_plan_approval" }) });
		const paused = await other.run([1, 2]);
		const left = other.store.list()[0];
		other.store.save({ ...left, skipPlanApproval: true });
		writeFileSync(join(other.store.dir, `${left.id}.lock`), JSON.stringify({ token: "x", pid: 1 }));
		await assert.rejects(driveList(other.deps, paused.id, "skip"), /being run by another crew process/, "a Skip goes on running the list, so a held job is not let through");
	});

	test("a cancel while the job is being created stops that job first, and the driver outlives neither (#138)", async () => {
		let asked = false;
		let ended = false;
		const h = harness({
			issues: [issue(8), issue(9)],
			// The job sees the request to stop at its first check and saves nothing more, as the flow's loop does.
			onJob: (j) => ((asked = existsSync(join(h.store.dir, `${j.id}.cancel`))), (ended = true), asked ? { status: "planning" } : {}),
		});
		// The cancel comes from another process after the job is saved, before startListIssue returns (the Board's status call).
		const statuses: string[] = [];
		h.deps.github.setStatus = async (_r, _u, s) => void (statuses.push(s), s === "In Progress" && writeFileSync(join(listsDir(h.home), `${listRuns(h.home)[0].id}.cancel`), ""));
		const run = await h.run([8, 9]);
		assert.deepEqual(statuses, ["In Progress", "Todo"], "the issue's card goes back to Todo, as at a reject during a start");
		assert.ok(!existsSync(join(h.store.dir, `${h.store.list()[0].id}.cancel`)), "the job's stop request is cleared");
		assert.ok(ended, "the driver returned only after the job it started had stopped");
		assert.ok(asked, "the job was asked to stop: a reject in the same process would not stop it");
		await new Promise((r) => setTimeout(r, 20));
		const job = h.store.list()[0];
		assert.deepEqual([run.status, job.status, h.rejected, h.starts.length], ["cancelled", "cancelled", [job.id], 1], "the job stays rejected, and #9 never starts");
		assert.equal(loadList(h.home, run.id).status, "cancelled");
		assert.ok(!existsSync(join(listsDir(h.home), `${run.id}.cancel`)), "the request is cleared");
	});

	test("a cancel before the start starts no job; one whose start throws still clears the job's stop request (#138)", async () => {
		const h = harness({ issues: [issue(1)] });
		let reads = 0;
		const read = h.deps.github.issue.bind(h.deps.github);
		// The first read is createList's; the second is startNext's, just before it would start the job.
		h.deps.github.issue = async (r, n) => (++reads === 2 && writeFileSync(join(listsDir(h.home), `${listRuns(h.home)[0].id}.cancel`), ""), read(r, n));
		const run = await h.run([1]);
		assert.deepEqual([run.status, h.starts.length], ["cancelled", 0]);
		const t = harness({ issues: [issue(1)], onJob: () => { throw new Error("worktree setup failed"); } });
		const statuses: string[] = [];
		t.deps.github.setStatus = async (_r, _u, s) => void (statuses.push(s), writeFileSync(join(listsDir(t.home), `${listRuns(t.home)[0].id}.cancel`), ""));
		const thrown = await t.run([1]);
		assert.deepEqual([thrown.status, thrown.errors ?? 0], ["cancelled", 0], "ended by the cancel, not by an error count");
		assert.deepEqual(statuses, ["In Progress", "Todo"], "a start that threw still gives the issue back");
		assert.match(thrown.issues[0].note ?? "", /the job's start failed: worktree setup failed/);
		assert.equal(t.store.list()[0].status, "cancelled");
		assert.ok(!existsSync(join(t.store.dir, `${t.store.list()[0].id}.cancel`)), "the stop request is cleared");
	});

	test("an issue whose proposal a person accepted is skipped, not paused on for a missing PR (#137)", async () => {
		const h = harness({ issues: [issue(1), issue(2)], onJob: (_j, o) => (o.issue === 1 ? { status: "done", prUrl: undefined, proposalUrl: "https://github.com/o/r/issues/1#issuecomment-1" } : {}) });
		const run = await h.run([1, 2]);
		assert.deepEqual([run.status, run.issues.map((e) => e.outcome)], ["done", ["skipped", "merged"]]);
		assert.match(run.issues[0].note ?? "", /accepted job \S+'s proposal and it is on the issue/);
	});

	test("dismiss: only a run that ended, and it stays dismissed (#138)", async () => {
		const h = harness({ issues: [issue(1), issue(2)], onJob: () => ({ status: "awaiting_plan_approval" }) });
		const run = await h.run([1, 2]);
		await assert.rejects(dismissList(h.home, run.id), /is paused: only a run that ended \(done or cancelled\) can be dismissed/);
		await cancelList(h.deps, run.id);
		assert.equal((await dismissList(h.home, run.id)).dismissed, true);
		assert.equal(loadList(h.home, run.id).dismissed, true);
		assert.equal(listRuns(h.home)[0].dismissed, true, "the Board reads it");
	});

	test("cancel from another process while the run waits: the driver stops at its next check", async () => {
		const h = harness({ issues: [issue(1), issue(2)], pr: () => ({ checks: "running" }), onSleep: (h) => writeFileSync(join(listsDir(h.home), `${listRuns(h.home)[0].id}.cancel`), "") });
		const run = await h.run([1, 2]);
		assert.equal(run.status, "cancelled");
		assert.equal(h.starts.length, 1);
		assert.equal(h.prs.get(40)!.state, "OPEN", "the open PR stays open");
	});

	test("skip goes on without the current issue; a cancelled job pauses, and resume starts it again", async () => {
		let first = true;
		const h = harness({ issues: [issue(1), issue(2)], onJob: () => (first ? ((first = false), { status: "cancelled" as const }) : {}) });
		const run = await h.run([1, 2]);
		assert.equal(run.status, "paused");
		assert.match(run.note ?? "", /was cancelled. Resume starts a new job/);
		const resumed = await driveList(h.deps, run.id);
		assert.equal(resumed.status, "done");
		assert.deepEqual(h.starts.map((s) => s.issue), [1, 1, 2]);
		const s = harness({ issues: [issue(1), issue(2)], onJob: (j) => (j.issue === 1 ? { status: "needs_human" } : {}) });
		const paused = await s.run([1, 2]);
		const left = s.store.list()[0];
		s.store.save({ ...left, skipPlanApproval: true, skipPushApproval: true });
		const skipped = await driveList(s.deps, paused.id, "skip");
		assert.deepEqual(skipped.issues.map((e) => e.outcome), ["skipped", "merged"]);
		assert.deepEqual([s.store.load(left.id).skipPlanApproval, s.store.load(left.id).skipPushApproval], [undefined, undefined], "the job left behind asks a person");
	});

	test("a fix job that stopped does not hold the run once its PR merged", async () => {
		const h = harness({ issues: [issue(1), issue(2)], pr: (n) => (n === 40 ? { checks: "failing" } : {}), onJob: (j) => (j.fixPr ? { status: "failed", note: "the PR from crew/b40 is no longer open" } : {}) });
		const run = await h.run([1, 2]);
		assert.equal(run.status, "paused");
		h.prs.get(40)!.state = "MERGED"; // a person merged it by hand
		const done = await driveList(h.deps, run.id);
		assert.deepEqual(done.issues.map((e) => e.outcome), ["merged", "merged"]);
	});

	test("gh errors: noted and tried again, then a pause after three in a row", async () => {
		const h = harness({ issues: [issue(1)] });
		const exec = h.deps.exec;
		h.deps.exec = async (cmd, args) => (args[0] === "pr" && args[1] === "view" ? { code: 1, out: "gh: network down" } : exec(cmd, args));
		const run = await h.run([1]);
		assert.equal(run.status, "paused");
		assert.match(run.note ?? "", /3 errors in a row, the last: gh pr view failed: gh: network down/);
		assert.equal(h.clock.sleeps, 2);
	});
});

describe("list run: the stop table (#96)", () => {
	const f = (path: string, o: object = {}) => ({ path, status: "modified" as const, removed: 0, ...o });
	test("each row stops with its files; what no row names continues", () => {
		assert.equal(listStopNote([f("src/a.ts"), f(".env.example"), f("docs/x.md", { removed: MAX_REMOVED_LINES })], []), undefined);
		assert.match(listStopNote([f(".env")], [])!, /\.env file/);
		assert.match(listStopNote([f("web/.env.production")], [])!, /\.env file/);
		assert.match(listStopNote([f("web/.ENV.local")], [])!, /\.env file/, "any letter case: Windows and macOS read it as .env");
		assert.match(listStopNote([f("src/x.ts", { status: "deleted" })], [])!, /file deleted.*src\/x\.ts/);
		assert.match(listStopNote([f("a", { removed: 200 }), f("b", { removed: 101 })], [])!, /301 lines removed/);
		assert.match(listStopNote([f("src/flow.ts")], ["src/flow.ts"])!, /a Tier 2 path \(risk-map\.yml or settings\) \(src\/flow\.ts\)/, "a glob with no known source names both places (#148)");
		const sourced = [{ glob: "web/**", source: "global" as const }, { glob: "src/**", source: "risk-map.yml" as const }, { glob: "lib/**", source: "folder" as const }];
		assert.match(listStopNote([f("web/x.ts"), f("src/a.ts")], sourced)!, /a Tier 2 path from settings and risk-map\.yml \(web\/x\.ts, src\/a\.ts\)/, "each matching glob's source, once");
		assert.match(listStopNote([f("lib/a.ts")], sourced)!, /a Tier 2 path from settings \(lib\/a\.ts\)/);
		assert.match(listStopNote([f("package.json")], [])!, /package\.json or a lockfile/);
		assert.match(listStopNote([f(".husky/pre-commit")], [])!, /git hooks or package manager config \(\.husky\/pre-commit\)/);
		assert.deepEqual(PUSH_GUARD_GLOBS.filter((g) => !LIST_STOPS.some((r) => (r.id === "ci-deps" || r.id === "rules") && r.hits([f(g.replace("**/", "x/").replace("/**", "/a"))], []).length)), [], "the #77 list is the two rows together");
		assert.match(listStopNote([f("a.png", { binary: true })], [])!, /binary/);
		assert.equal(listStopNote([f("a.png", { binary: true, status: "added" })], []), undefined, "an added binary loses nothing");
		assert.match(listStopNote([f("vendor/sub", { gitlink: true })], [])!, /nested git repository/);
		assert.deepEqual(LIST_STOPS.map((r) => [r.id, r.stops]), [["env", true], ["deleted", true], ["tier2", true], ["ci-deps", true], ["rules", true], ["git", true]], "rows to be decided stop");
	});

	test("a row set to continue does not stop", () => {
		const row = LIST_STOPS.find((r) => r.id === "ci-deps")!;
		row.stops = false;
		try {
			assert.equal(listStopNote([f(".github/workflows/ci.yml"), f("package.json"), f("bun.lock")], []), undefined);
			for (const kept of [".crew.json", ".husky/pre-push", "risk-map.yml", ".pi/rules.md", "web/.npmrc"]) assert.match(listStopNote([f(kept)], [])!, /gate's rules/, `${kept} still stops`);
		} finally {
			row.stops = true;
		}
	});

	test("a plan's paths: its Files column, deleted only with the planner's (deleted) marker (#139)", () => {
		const plan = "| # | Step | Files | Test | Tier |\n|---|---|---|---|---|\n| 1 | Add the flag | `src/a.ts`, .env | x | 1 |\n| 2 | Delete the old page | `src/old.ts` (deleted), src/b.ts, src/c.ts(deleted) | x | 1 |";
		assert.deepEqual(planChanges(plan).map((c) => [c.path, c.status]), [["src/a.ts", "modified"], [".env", "modified"], ["src/old.ts", "deleted"], ["src/b.ts", "modified"], ["src/c.ts", "deleted"]]);
		// Job j202611061406htju's step 4: "delete" in the prose, and a "Keep deleteX unchanged" clause, delete nothing.
		const real = "| # | Step | Files | Test | Tier |\n|---|---|---|---|---|\n| 4 | Add a `kind` filter and a count cap to `listPresets`; fix the comment at line 80 so it justifies the missing filter for delete only. Keep `deleteBoxPreset` and `deletePalletPreset` unchanged. | `src/lib/presets/repository.ts` | presets test | 1 |\n| 5 | Remove the unused import | src/lib/x.ts | x | 1 |";
		assert.deepEqual(planChanges(real).map((c) => [c.path, c.status]), [["src/lib/presets/repository.ts", "modified"], ["src/lib/x.ts", "modified"]]);
		assert.equal(listStopNote(planChanges(real), []), undefined, "the run is not stopped for a deletion");
		assert.deepEqual(plannedTier2(plan, ["src/c.ts", "src/old.ts"]), ["src/old.ts", "src/c.ts"], "the marker never hides a Tier 2 path");
		assert.match(plannerPrompt({ id: "j1", repo: "/r", task: "t", steps: [] } as unknown as Job), /write \(deleted\) right after a path when that step deletes the file/, "the planner is asked for the marker");
	});

	test("before a merge: the verdict, the cost and the pushed head", () => {
		const job = { verdict: "APPROVE", costTotal: 1, costCap: 5, pushedSha: "abc" } as Job;
		assert.equal(listMergeJobStop(job, "abc"), undefined);
		assert.match(listMergeJobStop({ ...job, verdict: "REQUEST CHANGES" }, "abc")!, /REQUEST CHANGES/);
	});

	test("diffChanges reads git: deleted and added files, lines removed, a gitlink", { skip: process.platform === "win32" }, async () => {
		const repo = tempDir("crew-diff-");
		const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo, encoding: "utf8" }).trim();
		git("init", "-q");
		writeFileSync(join(repo, "a.txt"), "1\n2\n3\n");
		writeFileSync(join(repo, "old.txt"), "x\n");
		writeFileSync(join(repo, "b.bin"), Buffer.from([0, 1, 2, 0]));
		git("add", ".");
		git("commit", "-qm", "one");
		const from = git("rev-parse", "HEAD");
		writeFileSync(join(repo, "a.txt"), "1\n");
		writeFileSync(join(repo, ".env"), "K=v\n");
		writeFileSync(join(repo, "b.bin"), Buffer.from([0, 9, 9, 0]));
		git("rm", "-q", "old.txt");
		git("add", ".");
		git("update-index", "--add", "--cacheinfo", `160000,${from},sub`);
		git("commit", "-qm", "two");
		const changes = await diffChanges(repo, from, git("rev-parse", "HEAD"));
		assert.deepEqual(changes.sort((a, b) => a.path.localeCompare(b.path)), [
			{ path: ".env", status: "added", removed: 0 },
			{ path: "a.txt", status: "modified", removed: 2 },
			{ path: "b.bin", status: "modified", removed: 0, binary: true },
			{ path: "old.txt", status: "deleted", removed: 1 },
			{ path: "sub", status: "added", removed: 0, gitlink: true },
		]);
	});
});

describe("list run: commands (#96)", () => {
	test("crew board --issues and --list", () => {
		assert.deepEqual(listArgs(["--repo", "/r", "--issues", "12,15, 18"]), { issues: [12, 15, 18], seen: {} });
		assert.deepEqual(listArgs(["--issues", "12,15", "--seen", "12=2026-11-06T10:00:00Z,15=2026-11-06T09:00:00.5Z"]), { issues: [12, 15], seen: { 12: "2026-11-06T10:00:00Z", 15: "2026-11-06T09:00:00.5Z" } });
		assert.deepEqual(listArgs(["--list", "l202611060000abcd"]), { id: "l202611060000abcd", action: "resume", seen: {} });
		assert.deepEqual(listArgs(["--list", "l202611060000abcd", "--skip"]), { id: "l202611060000abcd", action: "skip", seen: {} });
		assert.deepEqual(listArgs(["--list", "l202611060000abcd", "--cancel"]), { id: "l202611060000abcd", action: "cancel", seen: {} });
		assert.deepEqual(listArgs(["--list", "l202611060000abcd", "--dismiss"]), { id: "l202611060000abcd", action: "dismiss", seen: {} });
		assert.equal(listArgs(["--max", "2"]), undefined);
		for (const bad of [["--issues", "1,x"], ["--issues"], ["--issues", "1", "--max", "2"], ["--issues", "1", "--list", "l202611060000abcd"], ["--list", "../x"], ["--skip"], ["--dismiss"], ["--list", "l202611060000abcd", "--cancel", "--dismiss"], ["--list", "l202611060000abcd", "--repo", "/r"], ["--issues", "1", "--seen", "1=yesterday"], ["--seen", "1=2026-11-06T10:00:00Z"]]) assert.throws(() => listArgs(bad), Error, bad.join(" "));
	});

	test("a run's file keeps the list, the current index, the PR and the fix count", async () => {
		const h = harness({ issues: [issue(1)], pr: () => ({ checks: "failing" }), fixFails: true });
		const run = await h.run([1]);
		const saved = loadList(h.home, run.id);
		assert.deepEqual([saved.index, saved.issues[0].pr, saved.issues[0].fixes], [0, 40, MAX_LIST_FIXES]);
		saveList(h.home, { ...saved, note: "x" });
		assert.equal(loadList(h.home, run.id).note, "x");
		assert.throws(() => loadList(h.home, "../x"), /No list run/);
	});
});

describe("list run: claims (#275)", () => {
	test("every picked issue is assigned to the user when the run is created, before any job starts", async () => {
		const h = harness({ issues: [issue(1), issue(2), issue(3)] });
		const run = await createList(h.deps, "/repo", [1, 2, 3]);
		assert.deepEqual(h.assigns, [1, 2, 3]);
		assert.equal(h.starts.length, 0);
		assert.deepEqual(run.issues.map((e) => e.assignedByCrew), [true, true, true]);
		assert.deepEqual(loadList(h.home, run.id).issues.map((e) => e.assignedByCrew), [true, true, true], "saved with the run");
	});

	test("an issue another login holds is skipped at the claim, and never assigned or started", async () => {
		const h = harness({ issues: [issue(1), issue(2, { assignees: ["alice"] }), issue(3, { assignees: ["me", "bob"] })] });
		const done = await h.run([1, 2, 3]);
		assert.ok(h.assigns.length && h.assigns.every((n) => n === 1), "only #1 is ever assigned");
		assert.deepEqual(h.starts.map((s) => s.issue), [1]);
		assert.deepEqual(done.issues.map((e) => e.outcome), ["merged", "skipped", "skipped"]);
		assert.equal(done.issues[1].note, "#2 is taken by @alice: skipped");
		assert.equal(done.issues[2].note, "#3 is taken by @bob: skipped", "the user next to another person is still taken");
		assert.deepEqual(h.unassigns, [], "an issue crew never assigned is left alone");
	});

	test("an issue held for a branch after the list started is skipped at its start (#330)", async () => {
		const h = harness({ issues: [issue(1), issue(2)] });
		const run = await createList(h.deps, "/repo", [1, 2]);
		h.deps.github.issue = async (_r, n) => (n === 2 ? issue(2, { heldFor: "crew/j1" }) : issue(1));
		const done = await driveList(h.deps, run.id);
		assert.deepEqual(h.starts.map((s) => s.issue), [1]);
		assert.equal(done.issues[1].outcome, "skipped");
		assert.equal(done.issues[1].note, "#2 waits for a PR from branch crew/j1 to merge (crew's hold in its text): skipped");
	});

	test("an issue taken after the claim is skipped at its start, and crew removes its own assignment", async () => {
		const h = harness({ issues: [issue(1), issue(2)] });
		const run = await createList(h.deps, "/repo", [1, 2]);
		const taken = issue(2, { assignees: ["me", "alice"] });
		h.deps.github.issue = async (_r, n) => (n === 2 ? taken : issue(1));
		const done = await driveList(h.deps, run.id);
		assert.deepEqual(h.starts.map((s) => s.issue), [1]);
		assert.equal(done.issues[1].note, "#2 is taken by @alice: skipped");
		assert.deepEqual(h.unassigns, [2], "crew's own assignment goes, and only that");
		assert.equal(done.issues[1].assignedByCrew, undefined);
	});

	test("a failed assign skips that issue with the error, and the others go on", async () => {
		const h = harness({ issues: [issue(1), issue(2)] });
		h.deps.github.assign = async (_r, n) => {
			if (n === 1) throw new Error("gh issue edit -> 1: boom");
			return true;
		};
		const done = await h.run([1, 2]);
		assert.deepEqual(h.starts.map((s) => s.issue), [2], "no job without a claim");
		assert.deepEqual(done.issues.map((e) => e.outcome), ["skipped", "merged"]);
		assert.match(done.issues[0].note ?? "", /#1 could not be assigned to you: gh issue edit -> 1: boom: skipped/);
	});

	test("an issue assigned to the user already stays assigned: skipped or cancelled, it is not removed", async () => {
		const h = harness({ issues: [issue(1, { assignees: ["me"] }), issue(2)] });
		h.deps.github.assign = async (_r, n) => n !== 1;
		const run = await createList(h.deps, "/repo", [1, 2]);
		assert.deepEqual(run.issues.map((e) => e.assignedByCrew), [undefined, true]);
		const first = await driveList(h.deps, run.id, "resume");
		assert.equal(first.status, "done");
		assert.deepEqual(h.unassigns, [], "merged issues stay assigned");
		const h2 = harness({ issues: [issue(1, { assignees: ["me"] }), issue(2)] });
		h2.deps.github.assign = async (_r, n) => n !== 1;
		const run2 = await createList(h2.deps, "/repo", [1, 2]);
		await cancelList(h2.deps, run2.id);
		assert.deepEqual(h2.unassigns, [2]);
	});

	test("a cancel removes crew's assignment from every issue not merged, and keeps a merged one's", async () => {
		const h = harness({ issues: [issue(1), issue(2), issue(3)], onJob: (_j, o) => (o.issue === 2 ? { status: "needs_human" } : undefined) });
		const run = await h.run([1, 2, 3]);
		assert.equal(run.status, "paused");
		assert.deepEqual(h.unassigns, [], "a paused run keeps its claims");
		const cancelled = await cancelList(h.deps, run.id);
		assert.equal(cancelled.status, "cancelled");
		assert.deepEqual(h.unassigns.sort(), [2, 3], "#1 merged and keeps the assignment");
		assert.deepEqual(loadList(h.home, run.id).issues.map((e) => e.assignedByCrew), [true, undefined, undefined]);
	});

	test("a skip by a person, and a PR closed without a merge, release that issue; a failed release says so", async () => {
		const h = harness({ issues: [issue(1), issue(2), issue(3)], onJob: (_j, o) => (o.issue === 1 ? { status: "needs_human" } : undefined), pr: (n) => (n === 41 ? { state: "CLOSED" } : {}) });
		const run = await h.run([1, 2, 3]);
		assert.equal(run.status, "paused");
		const done = await driveList(h.deps, run.id, "skip");
		assert.deepEqual(done.issues.map((e) => e.outcome), ["skipped", "rejected", "merged"]);
		assert.deepEqual(h.unassigns.sort(), [1, 2]);
		const g = harness({ issues: [issue(1), issue(2)], onJob: () => ({ status: "needs_human" }) });
		g.deps.github.unassign = async () => {
			throw new Error("offline");
		};
		const p = await g.run([1, 2]);
		await driveList(g.deps, p.id, "skip");
		const saved = loadList(g.home, p.id);
		assert.match(saved.issues[0].note ?? "", /#1 is still assigned to you \(offline\)/);
		assert.equal(saved.issues[0].assignedByCrew, true, "kept, so a later release can try again");
	});

	test("a failed assign at the job's start skips the issue with the error: no job without a claim", async () => {
		const h = harness({ issues: [issue(1), issue(2)] });
		const run = await createList(h.deps, "/repo", [1, 2]);
		h.deps.github.assign = async (_r, n) => {
			if (n === 1) throw new Error("gh issue edit -> 1: boom");
			return false;
		};
		const done = await driveList(h.deps, run.id);
		assert.deepEqual(h.starts.map((s) => s.issue), [2]);
		assert.equal(done.issues[0].outcome, "skipped");
		assert.match(done.issues[0].note ?? "", /#1 could not be assigned to you: gh issue edit -> 1: boom: skipped/);
	});

	test("each claim is saved right after its assign, so a crash leaves the record release needs", async () => {
		const h = harness({ issues: [issue(1), issue(2)] });
		const seen: (true | undefined)[] = [];
		h.deps.github.assign = async (_r, n) => {
			if (n === 2) seen.push(loadList(h.home, listRuns(h.home)[0].id).issues[0].assignedByCrew);
			return true;
		};
		await createList(h.deps, "/repo", [1, 2]);
		assert.deepEqual(seen, [true], "#1's flag is on disk before #2 is assigned");
	});

	test("a GitHub read that fails while claiming gives back what was claimed and leaves no running run", async () => {
		const h = harness({ issues: [issue(1), issue(2, { assignees: ["alice"] })] });
		h.deps.github.login = async () => {
			throw new Error("gh api user -> 1: offline");
		};
		await assert.rejects(createList(h.deps, "/repo", [1, 2]), /offline/);
		assert.deepEqual(h.unassigns, [1]);
		const [run] = listRuns(h.home);
		assert.equal(run.status, "cancelled");
		assert.match(run.note ?? "", /could not claim its issues: gh api user -> 1: offline/);
		h.deps.github.login = async () => "me";
		assert.equal((await createList(h.deps, "/repo", [1])).status, "running", "the folder is free");
	});

	test("a cancel after crew merged the PR, before the entry shows it, keeps the assignment", async () => {
		const h = harness({ issues: [issue(1), issue(2)] });
		const run = await createList(h.deps, "/repo", [1, 2]);
		run.issues[0].pr = 40;
		saveList(h.home, run);
		h.prs.set(40, { state: "MERGED", head: hex(1), checks: "passing" });
		const cancelled = await cancelList(h.deps, run.id);
		assert.deepEqual(h.unassigns, [2], "#1 merged: not removed");
		assert.equal(cancelled.issues[0].outcome, "merged");
	});
});

describe("list run: issues from people without write access (#446)", () => {
	test("a list with one is refused before any issue is assigned; with the maintainer label it starts", async () => {
		const h = harness({ issues: [issue(1), issue(2, { authorAssociation: "NONE" })] });
		await assert.rejects(createList(h.deps, "/repo", [1, 2]), /#2 is from someone without write access/);
		const ok = harness({ issues: [issue(1), issue(2, { authorAssociation: "NONE", labels: ["crew:ready"], labelAfterEdits: true })] });
		assert.equal((await createList(ok.deps, "/repo", [1, 2])).issues.length, 2);
	});
});
