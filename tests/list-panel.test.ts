import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { listsDir, saveList } from "../src/list-state.ts";
import { listBusyKey, listCommand, resumeLists } from "../src/panel/list-command.ts";
import { buildCommand, PanelRunner, repoPath } from "../src/panel/runner.ts";

describe("panel: list runs (#96)", () => {
	test("the panel's list action", () => {
		assert.deepEqual(buildCommand({ action: "list", profile: "crew", repo: "/repo", issues: [3, 1] }).args, ["board", "--repo", "/repo", "--issues", "3,1"]);
		assert.deepEqual(buildCommand({ action: "list", profile: "crew", listRun: "l202611060000abcd", listDo: "cancel" }).args, ["board", "--list", "l202611060000abcd", "--cancel"]);
		for (const bad of [{ issues: [] }, { issues: [1, 1] }, { issues: [0] }, { issues: "1" }, { listRun: "x" }, { listRun: "l202611060000abcd", repo: "/repo" }, { listDo: "skip", repo: "/repo", issues: [1] }]) {
			assert.throws(() => listCommand({ action: "list", profile: "crew", repo: "/repo", ...bad } as never, repoPath), Error, JSON.stringify(bad));
		}
		assert.throws(() => buildCommand({ action: "board", profile: "crew", repo: "/repo", issues: [1] }), /only allowed for list/);
		assert.deepEqual(buildCommand({ action: "list", profile: "crew", repo: "/repo", issues: [3, 1], seen: { 3: "2026-11-06T10:00:00Z" } }).args, ["board", "--repo", "/repo", "--issues", "3,1", "--seen", "3=2026-11-06T10:00:00Z"]);
		assert.deepEqual(buildCommand({ action: "list", profile: "crew", listRun: "l202611060000abcd", listDo: "resume", seen: { 3: "2026-11-06T10:00:00Z" } }).args, ["board", "--list", "l202611060000abcd", "--seen", "3=2026-11-06T10:00:00Z"]);
		for (const seen of [[1], { x: "2026-11-06T10:00:00Z" }, { 1: "now" }, { 1: "--x" }]) assert.throws(() => buildCommand({ action: "list", profile: "crew", repo: "/repo", issues: [1], seen } as never), /seen/, JSON.stringify(seen));
		assert.throws(() => buildCommand({ action: "list", profile: "crew-plain", repo: "/repo", issues: [1] }), /permission gate/, "the gate is required");
	});

	test("the panel resumes a running list whose process is gone; never a paused one or one a process drives", async () => {
		const home = mkdtempSync(join(tmpdir(), "crew-list-panel-"));
		const now = new Date().toISOString();
		const mk = (id: string, status: "running" | "paused") => saveList(home, { id, repo: "/repo", status, index: 0, issues: [], createdAt: now, updatedAt: now });
		mk("l202611060000aaaa", "running");
		mk("l202611060000bbbb", "paused");
		mk("l202611060000cccc", "running");
		writeFileSync(join(listsDir(home), "l202611060000cccc.lock"), JSON.stringify({ token: "x", pid: 1 }));
		const asked: unknown[] = [];
		resumeLists(home, { start: (r) => (asked.push(r), {} as never) } as PanelRunner);
		assert.deepEqual(asked, [{ action: "list", profile: "crew", listRun: "l202611060000aaaa" }]);
	});

	test("busy: one new run per folder, one action per run; a cancel always gets through", () => {
		assert.equal(listBusyKey({ repo: "/repo" }), "list:/repo");
		assert.equal(listBusyKey({ listRun: "l202611060000abcd", listDo: "skip" }), "list:l202611060000abcd");
		assert.equal(listBusyKey({ listRun: "l202611060000abcd", listDo: "cancel" }), undefined);
	});

});
