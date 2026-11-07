import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { boardLockFile } from "../src/board.ts";
import { boardState, listFolders, listImprove, listJobs, listRuns, listWorktrees, prBases, runningSteps, timeline } from "../src/panel/data.ts";
import type { Job, Step } from "../src/types.ts";

describe("panel PR bases", () => {
	const refs = ["aaa\trefs/heads/alpha", "bbb\trefs/heads/crew/j1", "ccc\trefs/heads/main", "ddd\trefs/heads/release/1.2", "eee\trefs/heads/bad;name", "warning: something on stderr", ""].join("\n");

	test("origin's branches: main first, own branch and unsafe names left out", async () => {
		const timeouts: (number | undefined)[] = [];
		const bases = await prBases("/r/a", "crew/j1", async (_cmd, args, o) => (args.includes("config") ? { code: 0, out: "https://x.io/o/r\n" } : (timeouts.push(o?.timeout), { code: 0, out: refs })));
		assert.deepEqual(timeouts, [30_000], "a slow remote gets 30 s, not 5 (#53)");
		assert.deepEqual(bases, ["main", "alpha", "release/1.2"]);
	});

	test("a git failure is reported, never an empty list", async () => {
		await assert.rejects(prBases("/r/a", "crew/j1", async (_cmd, args) => (args.includes("config") ? { code: 0, out: "https://x.io/o/r" } : { code: 128, out: "fatal: unable to access origin\nmore" })), /unable to access origin/);
	});
});

const step = (role: Step["role"], round: number, o: Partial<Step> = {}): Step => ({
	role, round, sessionId: "s", model: "m", status: "done", startedAt: "2026-11-02T10:00:00.000Z", cost: 0.1, output: `${role} out`, ...o,
});
const job = (id: string, o: Partial<Job> = {}): Job => ({
	id, task: `task ${id}`, repo: "/r/a", branch: `crew/${id}`, status: "working", round: 1, steps: [], costTotal: 0, costCap: 5,
	createdAt: `2026-11-02T10:0${id.length % 10}:00.000Z`, updatedAt: "", ...o,
});

function home() {
	const h = mkdtempSync(join(tmpdir(), "panel-data-"));
	for (const d of ["jobs", "improve", "worktrees", "panel/runs"]) mkdirSync(join(h, d), { recursive: true });
	return h;
}
const put = (h: string, j: Job) => writeFileSync(join(h, "jobs", `${j.id}.json`), JSON.stringify(j));

describe("panel data", () => {
	test("alive: a pid whose process started well after its run is a reused one, not the run (#36)", { skip: process.platform === "win32" ? "no cheap start time on Windows" : false }, async () => {
		const { alive } = await import("../src/panel/proc.ts");
		assert.equal(alive(process.pid, new Date().toISOString()), true);
		assert.equal(alive(process.pid), true, "no start time: the pid alone");
		assert.equal(alive(process.pid, "2020-01-01T00:00:00Z"), false, "this process began years after that run");
		assert.equal(alive(process.pid, "not a date"), true);
	});

	test("liveRun: the job's own live run, or a live run/board that started before it; with none, next is resume", () => {
		const h = home();
		// Live runs use this process's pid, so they start around now: a pid whose process began later than its run is a reused one (#36).
		const now = Date.now();
		const T = (s: number) => new Date(now + s * 1000).toISOString();
		const dead = spawnSync(process.execPath, ["-e", ""]).pid;
		const job = (id: string, status: Job["status"], createdAt = T(-50)) => put(h, { id, task: "t", repo: "/r", branch: "b", status, round: 1, steps: [], costTotal: 0, costCap: 5, createdAt, updatedAt: "" });
		const run = (id: string, r: object) => writeFileSync(join(h, "panel/runs", `${id}.json`), JSON.stringify({ id, profile: "crew", startedAt: T(0), ...r }));
		job("own", "pushing");
		run("r1", { action: "resume", jobId: "own", pid: process.pid });
		job("started", "planning", T(1));
		run("r2", { action: "run", repo: "/r", task: "t", pid: process.pid });
		run("r0", { action: "run", repo: "/r", task: "another job", pid: process.pid, startedAt: T(-20) });
		job("older", "planning");
		put(h, { id: "board", task: "#7", repo: "/w/board", baseRepo: "/r", issue: 7, branch: "b", status: "working", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: T(2), updatedAt: "" });
		run("r6", { action: "board", repo: "/r", issueNumber: 8, pid: process.pid });
		run("r7", { action: "board", repo: "/other", pid: process.pid });
		run("r8", { action: "board", repo: "/r", issueNumber: 7, pid: process.pid });
		run("r9", { action: "board", repo: "/r", pid: process.pid, startedAt: T(-40) });
		put(h, { id: "fix", task: "Fix #9", repo: "/w/fix", baseRepo: "/r", pushTo: "feature/x", fixPr: 9, branch: "b", status: "planning", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: T(3), updatedAt: "" });
		run("r10", { action: "fix-pr", repo: "/r", pr: 8, pid: process.pid });
		run("r11", { action: "fix-pr", repo: "/r", pr: 9, pid: process.pid });
		job("ended", "working");
		run("r3", { action: "approve", jobId: "ended", pid: process.pid, endedAt: T(60) });
		job("died", "working");
		run("r4", { action: "approve", jobId: "died", pid: dead });
		job("waiting", "awaiting_plan_approval");
		run("r5", { action: "approve", jobId: "waiting", pid: process.pid });
		const view = Object.fromEntries(listJobs(h).map((j) => [j.id, j]));
		assert.equal(view.own.liveRun, "r1", "a resume counts, not only an approve");
		assert.equal(view.own.next, "watch");
		assert.equal(view.started.liveRun, "r2", "a run record has no job id, but it started this job");
		assert.equal(view.started.next, "watch");
		assert.equal(view.board.liveRun, "r8", "a board pass for its folder and its issue, not another issue's or another folder's (#36)");
		assert.equal(view.fix.liveRun, "r11", "the fix-pr run for its PR; an Auto-pick pass (r9) drives only board jobs");
		assert.equal(view.started.liveRun, "r2", "an Auto-pick pass in the folder does not drive a crew run job");
		for (const id of ["older", "ended", "died"]) {
			assert.equal(view[id].liveRun, undefined, id);
			assert.equal(view[id].next, "resume", id);
		}
		assert.equal(view.waiting.liveRun, undefined, "only a running status has a run driving it");
		assert.equal(view.waiting.next, "approve");
	});

	test("listJobs filters by status, repo, issue and text; newest first", () => {
		const h = home();
		put(h, job("j202611021000aaaa", { status: "done", createdAt: "2026-11-02T10:00:00Z" }));
		put(h, job("j202611021001bbbb", { repo: "/r/b", issue: 7, createdAt: "2026-11-02T10:01:00Z", task: "Fix the login" }));
		assert.deepEqual(listJobs(h).map((j) => j.id), ["j202611021001bbbb", "j202611021000aaaa"]);
		assert.deepEqual(listJobs(h, { status: "done" }).map((j) => j.id), ["j202611021000aaaa"]);
		assert.deepEqual(listJobs(h, { repo: "/r/b" }).map((j) => j.id), ["j202611021001bbbb"]);
		assert.deepEqual(listJobs(h, { issue: 7 }).map((j) => j.id), ["j202611021001bbbb"]);
		assert.deepEqual(listJobs(h, { q: "login" }).map((j) => j.id), ["j202611021001bbbb"]);
	});

	test("listJobs skips broken files and adds next action", () => {
		const h = home();
		writeFileSync(join(h, "jobs", "bad.json"), "{nope");
		put(h, job("j202611021000aaaa", { status: "awaiting_plan_approval" }));
		const [j] = listJobs(h);
		assert.equal(j.id, "j202611021000aaaa");
		assert.equal(j.next, "approve");
	});

	test("listJobs filters by profile using run records", () => {
		const h = home();
		put(h, job("j202611021000aaaa"));
		put(h, job("j202611021001bbbb"));
		writeFileSync(join(h, "panel/runs/r1.json"), JSON.stringify({ id: "r1", action: "run", profile: "crew-plain", jobId: "j202611021001bbbb", startedAt: "2026-11-02T10:00:00Z" }));
		assert.deepEqual(listJobs(h, { profile: "crew-plain" }).map((j) => j.id), ["j202611021001bbbb"]);
		// A job started with no gate says so itself, so its profile outlives its pruned run records (#45).
		put(h, job("j202611021002cccc", { plain: true }));
		assert.deepEqual(listJobs(h, { profile: "crew-plain" }).map((j) => j.id).sort(), ["j202611021001bbbb", "j202611021002cccc"]);
	});

	test("timeline merges steps across jobs and filters by job, role and repo", () => {
		const h = home();
		put(h, job("j202611021000aaaa", { steps: [step("planner", 1, { startedAt: "2026-11-02T10:00:00Z" }), step("worker", 1, { startedAt: "2026-11-02T10:05:00Z" })] }));
		put(h, job("j202611021001bbbb", { repo: "/r/b", steps: [step("planner", 1, { startedAt: "2026-11-02T10:02:00Z", status: "failed", error: "boom", output: undefined })] }));
		const all = timeline(h);
		assert.deepEqual(all.map((e) => `${e.jobId.slice(-4)}:${e.role}`), ["aaaa:planner", "bbbb:planner", "aaaa:worker"]);
		assert.equal(all[1].text, "boom");
		assert.equal(timeline(h, { jobId: "j202611021000aaaa" }).length, 2);
		assert.equal(timeline(h, { role: "planner" }).length, 2);
		assert.equal(timeline(h, { repo: "/r/b" }).length, 1);
		assert.equal(timeline(h, { limit: 1 }).length, 1);
	});

	test("runningSteps reports elapsed time", () => {
		const h = home();
		put(h, job("j202611021000aaaa", { steps: [step("worker", 1, { status: "running", startedAt: "2026-11-02T10:00:00Z" })] }));
		const r = runningSteps(h, new Date("2026-11-02T10:01:30Z"));
		assert.equal(r.length, 1);
		assert.equal(r[0].elapsedMs, 90_000);
		// A failed job keeps its step at running, for a resume: nothing runs it (#37).
		put(h, job("j202611021000bbbb", { status: "failed", steps: [step("planner", 1, { status: "running", startedAt: "2026-11-02T10:00:00Z" })] }));
		assert.deepEqual(runningSteps(h, new Date("2026-11-02T10:01:30Z")).map((s) => s.jobId), ["j202611021000aaaa"]);
	});

	test("improve runs, board lock and worktrees are read", () => {
		const h = home();
		writeFileSync(join(h, "improve", "i1.json"), JSON.stringify({ id: "i1", status: "done", winners: [0], branch: "improve/x" }));
		assert.equal(listImprove(h)[0].id, "i1");
		assert.equal(boardState(h).locked, false);
		const lock = boardLockFile(h, "/w/a");
		writeFileSync(lock, "");
		utimesSync(lock, new Date(Date.now() - 7200_000), new Date(Date.now() - 7200_000));
		const b = boardState(h);
		assert.equal(b.locked, true, "any repo's pass, with no repo named");
		assert.ok(b.ageMs > 3600_000);
		assert.equal(b.file, lock);
		assert.equal(boardState(h, "/w/a").locked, true);
		assert.equal(boardState(h, "/w/b").locked, false, "another repo's pass does not lock this one (#61)");
		rmSync(lock);
		writeFileSync(join(h, "board.lock"), "");
		assert.equal(boardState(h).file, join(h, "board.lock"), "an older crew's lock is still reported, so health can say to delete it");
		mkdirSync(join(h, "worktrees", "crew-j1"));
		put(h, job("j202611021000aaaa", { repo: join(h, "worktrees", "crew-j1") }));
		const w = listWorktrees(h);
		assert.equal(w.length, 1);
		assert.equal(w[0].jobId, "j202611021000aaaa");
		mkdirSync(join(h, "worktrees", "orphan"));
		assert.equal(listWorktrees(h).find((x) => x.name === "orphan")?.jobId, undefined);
	});

	test("listRuns returns run records newest first", () => {
		const h = home();
		writeFileSync(join(h, "panel/runs/r1.json"), JSON.stringify({ id: "r1", startedAt: "2026-11-02T10:00:00Z" }));
		writeFileSync(join(h, "panel/runs/r2.json"), JSON.stringify({ id: "r2", startedAt: "2026-11-02T11:00:00Z" }));
		assert.deepEqual(listRuns(h).map((r) => r.id), ["r2", "r1"]);
	});
});

describe("panel folder browser", () => {
	const tree = () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "panel-folders-")));
		for (const d of ["plain", ".hidden", "hub/.git", "lab/.git", "wt"]) mkdirSync(join(root, d), { recursive: true });
		writeFileSync(join(root, "hub/.git/config"), '[remote "origin"]\n\turl = https://github.com/acme/hub.git\n');
		writeFileSync(join(root, "lab/.git/config"), '[remote "origin"]\n\turl = https://gitlab.example/acme/lab.git\n');
		writeFileSync(join(root, "wt/.git"), "gitdir: /elsewhere\n");
		writeFileSync(join(root, "secret.txt"), "x");
		return root;
	};
	const kinds = (root: string, path?: string) => Object.fromEntries(listFolders(path, root).entries.map((e) => [e.name, e.kind]));

	test("lists folders only, hides dot folders, and tags repos from their config text", () => {
		const root = tree();
		assert.deepEqual(kinds(root), { hub: "github", lab: "git", plain: "none", wt: "git" });
	});

	test("starts at the root, which has no parent; a folder inside has one", () => {
		const root = tree();
		assert.equal(listFolders(undefined, root).path, root);
		assert.equal(listFolders(undefined, root).parent, undefined);
		assert.equal(listFolders(join(root, "plain"), root).parent, root);
	});

	test("says where browsing stops, and whether the open folder is itself a repo", () => {
		const root = tree();
		assert.equal(listFolders(join(root, "hub"), root).root, root);
		assert.equal(listFolders(join(root, "hub"), root).kind, "github");
		assert.equal(listFolders(join(root, "plain"), root).kind, "none");
	});

	test("a FIFO or a huge file as .git/config is never read, so the panel cannot hang on it (#78)", { skip: process.platform === "win32" }, () => {
		const root = tree();
		mkdirSync(join(root, "fifo", ".git"), { recursive: true });
		execFileSync("mkfifo", [join(root, "fifo", ".git", "config")]);
		mkdirSync(join(root, "big", ".git"), { recursive: true });
		writeFileSync(join(root, "big", ".git", "config"), `[remote "origin"]\n\turl = https://github.com/o/r\n${"#".repeat(70_000)}`);
		const k = kinds(root);
		assert.equal(k.fifo, "git");
		assert.equal(k.big, "github", "a big config is read up to 64 KB");
	});

	test("refuses a network path before anything touches it (#78)", () => {
		const root = tree();
		for (const p of ["//host/share", "/??/UNC/host/share"]) assert.throws(() => listFolders(p, root), /not a network path/, p);
	});

	test("refuses a path outside the root, a relative path and ..", () => {
		const root = tree();
		assert.throws(() => listFolders(tmpdir(), root), /outside/);
		assert.throws(() => listFolders("plain", root), /absolute/);
		assert.throws(() => listFolders(`${root}/plain/../..`, root), /absolute/);
	});

	test("a symlink that leaves the root is not listed and cannot be opened", () => {
		const root = tree();
		const out = realpathSync(mkdtempSync(join(tmpdir(), "panel-out-")));
		// Junctions: Windows makes them with no Developer Mode or admin, which a symlink needs (EPERM, #82). Elsewhere the type is ignored.
		symlinkSync(out, join(root, "escape"), "junction");
		symlinkSync(join(root, "plain"), join(root, "inside"), "junction");
		assert.deepEqual(Object.keys(kinds(root)).sort(), ["hub", "inside", "lab", "plain", "wt"]);
		assert.throws(() => listFolders(join(root, "escape"), root), /outside/);
	});

	test("a missing folder gives a readable error", () => {
		assert.throws(() => listFolders(join(tree(), "nope"), tree()), /no such folder|outside/);
	});

	test("stops at 500 folders and says so", () => {
		const root = tree();
		for (let i = 0; i < 510; i++) mkdirSync(join(root, "plain", `d${i}`));
		const r = listFolders(join(root, "plain"), root);
		assert.equal(r.entries.length, 500);
		assert.equal(r.more, true);
	});
});

describe("panel timeline folder", () => {
	test("a worktree job's entries name the checkout it came from", () => {
		const h = mkdtempSync(join(tmpdir(), "panel-tl-"));
		mkdirSync(join(h, "jobs"), { recursive: true });
		const step = { role: "planner", round: 1, status: "done", model: "m", cost: 0, startedAt: "2026-11-02T10:00:00Z", output: "x" };
		writeFileSync(join(h, "jobs", "j.json"), JSON.stringify({ id: "j202611021906ab12", task: "t", repo: "/h/worktrees/w", baseRepo: "/h/p/app", branch: "b", status: "done", round: 1, steps: [step], costTotal: 0, costCap: 5, createdAt: "2026-11-02T10:00:00Z", updatedAt: "" }));
		assert.equal(timeline(h)[0].repo, "/h/p/app");
	});
});
