import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { listsDir, saveList } from "../src/list-state.ts";
import { listBusyKey, listCommand, listRunEnded, resumeLists } from "../src/panel/list-command.ts";
import { buildCommand, PanelRunner, repoPath } from "../src/panel/runner.ts";
import { tempDir } from "./helpers/temp.ts";

describe("panel: list runs (#96)", () => {
	test("the panel's list action", () => {
		assert.deepEqual(buildCommand({ action: "list", profile: "crew", repo: "/repo", issues: [3, 1] }).args, ["board", "--repo", "/repo", "--issues", "3,1"]);
		assert.deepEqual(buildCommand({ action: "list", profile: "crew", listRun: "l202611060000abcd", listDo: "cancel" }).args, ["board", "--list", "l202611060000abcd", "--cancel"]);
		assert.deepEqual(buildCommand({ action: "list", profile: "crew", listRun: "l202611060000abcd", listDo: "dismiss" }).args, ["board", "--list", "l202611060000abcd", "--dismiss"]);
		assert.throws(() => buildCommand({ action: "list", profile: "crew", listRun: "l202611060000abcd", listDo: "--x" as never }), /resume, skip, cancel or dismiss/);
		for (const bad of [{ issues: [] }, { issues: [1, 1] }, { issues: [0] }, { issues: "1" }, { listRun: "x" }, { listRun: "l202611060000abcd", repo: "/repo" }, { listDo: "skip", repo: "/repo", issues: [1] }]) {
			assert.throws(() => listCommand({ action: "list", profile: "crew", repo: "/repo", ...bad } as never, repoPath), Error, JSON.stringify(bad));
		}
		assert.throws(() => buildCommand({ action: "board", profile: "crew", repo: "/repo", issues: [1] }), /only allowed for list/);
		assert.deepEqual(buildCommand({ action: "list", profile: "crew", repo: "/repo", issues: [3, 1], seen: { 3: "2026-11-06T10:00:00Z" } }).args, ["board", "--repo", "/repo", "--issues", "3,1", "--seen", "3=2026-11-06T10:00:00Z"]);
		assert.deepEqual(buildCommand({ action: "list", profile: "crew", listRun: "l202611060000abcd", listDo: "resume", seen: { 3: "2026-11-06T10:00:00Z" } }).args, ["board", "--list", "l202611060000abcd", "--seen", "3=2026-11-06T10:00:00Z"]);
		for (const seen of [[1], { x: "2026-11-06T10:00:00Z" }, { 1: "now" }, { 1: "--x" }]) assert.throws(() => buildCommand({ action: "list", profile: "crew", repo: "/repo", issues: [1], seen } as never), /seen/, JSON.stringify(seen));
		assert.throws(() => buildCommand({ action: "list", profile: "crew-plain", repo: "/repo", issues: [1] }), /permission gate/, "the gate is required");
	});

	test("a new list run takes a pick mode; an existing run refuses one (#381)", () => {
		assert.deepEqual(buildCommand({ action: "list", profile: "crew", repo: "/repo", issues: [3, 1], pickMode: "cost" }).args, ["board", "--repo", "/repo", "--issues", "3,1", "--pick-mode", "cost"]);
		assert.throws(() => buildCommand({ action: "list", profile: "crew", listRun: "l202611060000abcd", pickMode: "cost" }), /listRun goes alone: the run knows its folder, issues and pick mode/);
		assert.deepEqual(buildCommand({ action: "list", profile: "crew", repo: "/repo", issues: [3], pickSkips: true }).args, ["board", "--repo", "/repo", "--issues", "3", "--pick-skips"]);
		assert.throws(() => buildCommand({ action: "list", profile: "crew", listRun: "l202611060000abcd", pickSkips: true }), /listRun goes alone/);
		assert.deepEqual(buildCommand({ action: "board", profile: "crew", repo: "/repo", issueNumber: 3, pickSkips: true }).args, ["board", "--repo", "/repo", "--issue", "3", "--pick-skips"]);
		assert.throws(() => buildCommand({ action: "list", profile: "crew", repo: "/repo", issues: [1], pickMode: "x" as never }), /pickMode must be one of/);
	});

	test("the panel resumes a running list whose process is gone; never a paused one or one a process drives", async () => {
		const home = tempDir("crew-list-panel-");
		const now = new Date().toISOString();
		const mk = (id: string, status: "running" | "paused") => saveList(home, { id, repo: "/repo", status, index: 0, issues: [], createdAt: now, updatedAt: now });
		mk("l202611060000aaaa", "running");
		mk("l202611060000bbbb", "paused");
		mk("l202611060000cccc", "running");
		writeFileSync(join(listsDir(home), "l202611060000cccc.lock"), JSON.stringify({ token: "x", pid: 1 }));
		const asked: unknown[] = [];
		resumeLists(home, { start: (r) => (asked.push(r), {} as never) });
		assert.deepEqual(asked, [{ action: "list", profile: "crew", listRun: "l202611060000aaaa" }]);
	});

	test("busy: one new run per folder, one action per run; a cancel always gets through", () => {
		assert.equal(listBusyKey({ repo: "/repo" }), "list:/repo");
		assert.equal(listBusyKey({ listRun: "l202611060000abcd", listDo: "skip" }), "list:l202611060000abcd");
		assert.equal(listBusyKey({ listRun: "l202611060000abcd", listDo: "cancel" }), undefined);
	});

	test("busy: a live driver of a run that ended blocks nothing; a dead cancel record is closed (#138)", async () => {
		const home = tempDir("crew-list-busy-");
		const cli = join(home, "fake-cli.js");
		writeFileSync(cli, "process.exit(0)");
		const runner = new PanelRunner(home, { cli });
		mkdirSync(join(home, "jobs"), { recursive: true });
		const repo = process.platform === "win32" ? "C:\\work\\app" : "/work/app";
		const at = (ms: number) => new Date(Date.now() + ms).toISOString();
		const started = at(0);
		const rec = (id: string, o: object) => writeFileSync(join(runner.dir, `${id}.json`), JSON.stringify({ id, action: "list", profile: "crew", startedAt: started, ...o }));
		rec("rdriver000000", { repo, pid: process.pid }); // `board --issues 8,9`: still alive
		rec("rcancel000000", { listRun: "l202611061403rq5m", listDo: "cancel", pid: 2 ** 22 + 12345 }); // its process is gone
		const run = (status: "running" | "cancelled", createdAt = at(2000)) => saveList(home, { id: "l202611061403rq5m", repo, status, index: 0, issues: [], createdAt, updatedAt: createdAt });
		run("running");
		assert.throws(() => runner.start({ action: "list", profile: "crew", repo, issues: [8, 9] }), /busy: another action is running for list:/);
		assert.ok(JSON.parse(readFileSync(join(runner.dir, "rcancel000000.json"), "utf8")).endedAt, "the dead cancel record is closed, though it has no busy key");
		const driver = JSON.parse(readFileSync(join(runner.dir, "rdriver000000.json"), "utf8"));
		run("running", at(-60_000));
		assert.equal(listRunEnded(home, driver), false, "a run created before the record started is not its run: the record may still be creating one");
		run("cancelled");
		assert.equal(listRunEnded(home, driver), true);
		const now = at(5000);
		saveList(home, { id: "l202611061410zzzz", repo, status: "running", index: 0, issues: [], createdAt: now, updatedAt: now }); // a later run of the folder
		assert.equal(listRunEnded(home, driver), true, "the record's run is the first created after it started, not the newest");
		assert.equal(listRunEnded(home, { action: "list", listRun: "l202611061403rq5m", startedAt: started }), true);
		assert.equal(listRunEnded(home, { action: "board", repo, startedAt: started }), false);
		runner.start({ action: "list", profile: "crew", repo, issues: [8, 9] }); // the cancelled run's driver no longer blocks Start list
	});

});
