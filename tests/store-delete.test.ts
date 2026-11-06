import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deleteJob } from "../src/cli.ts";
import { actionsFor, DELETABLE as UI_DELETABLE, givesBack as uiGivesBack } from "../src/panel/ui/render.js";
import { DELETABLE, givesBack, holdsIssue, Store } from "../src/store.ts";
import type { Job, JobStatus } from "../src/types.ts";

const ALL: JobStatus[] = ["planning", "awaiting_plan_approval", "reproducing", "working", "reviewing", "awaiting_push_approval", "pushing", "done", "needs_human", "proposal", "ready", "over_budget", "failed", "cancelled"];
const job = (id: string, status: JobStatus): Job => ({ id, task: "t", repo: "r", branch: "b", status, round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });

test("Store.remove deletes a finished job and refuses every other status", () => {
	const store = new Store(mkdtempSync(join(tmpdir(), "crew-del-")));
	for (const [i, status] of ALL.entries()) {
		const id = `j2026010100${String(i).padStart(2, "0")}aaaa`;
		store.save(job(id, status));
		if (DELETABLE.includes(status)) {
			assert.equal(store.remove(id).id, id);
			assert.equal(existsSync(join(store.dir, `${id}.json`)), false, status);
		} else {
			assert.throws(() => store.remove(id), /only a stopped job/, status);
			assert.equal(existsSync(join(store.dir, `${id}.json`)), true, status);
		}
	}
	assert.throws(() => store.remove("jnone"), /No job/);
});

test("a job that holds a board issue is rejected first, never deleted: else the issue gets a second job and PR (#79)", () => {
	const store = new Store(mkdtempSync(join(tmpdir(), "crew-del-")));
	for (const [i, status] of (["done", "failed", "over_budget"] as JobStatus[]).entries()) {
		const board = { ...job(`j20260101000${i}bord`, status), issue: 7 };
		const ci = { ...job(`j20260101000${i}cijb`, status), ci: { issue: "o/r#7", tier2Globs: [], tests: {} } };
		for (const j of [board, ci]) {
			store.save(j);
			assert.throws(() => store.remove(j.id), /holds issue #.*reject it first/, `${status} ${j.id}`);
			assert.equal(actionsFor(j).includes("delete"), false, `the panel does not offer it: ${status}`);
		}
	}
	const rejected = { ...job("j202601010009canc", "cancelled"), issue: 7 };
	store.save(rejected);
	assert.equal(actionsFor(rejected).includes("delete"), true);
	assert.equal(store.remove(rejected.id).id, rejected.id, "a rejected job has given its issue back");
});

test("an id that is not a job id never reaches a file path (#79)", () => {
	const home = mkdtempSync(join(tmpdir(), "crew-del-"));
	const store = new Store(home);
	writeFileSync(join(home, "victim.json"), JSON.stringify({ status: "done" }));
	for (const id of ["../victim", "..\\victim", "j1", "j202601010000aaaa/../../victim"]) assert.throws(() => store.remove(id), /No job/, id);
	assert.equal(existsSync(join(home, "victim.json")), true);
});

test("the panel offers Delete for exactly the statuses the store lets go", () => {
	for (const status of ALL) assert.equal(actionsFor({ id: "j", status, steps: [] }).includes("delete"), DELETABLE.includes(status), status);
	assert.deepEqual([...UI_DELETABLE].sort(), [...DELETABLE].sort());
	for (const status of ALL) for (const proposalUrl of [undefined, "https://github.com/o/r/issues/3#issuecomment-1"]) {
		const j = { id: "j", status, steps: [], issue: 3, ...(proposalUrl ? { proposalUrl } : {}) };
		assert.equal(uiGivesBack(j), givesBack(j), `${status} ${proposalUrl ?? ""}`);
		assert.equal(actionsFor(j).includes("delete"), DELETABLE.includes(status) && !holdsIssue(j), `a board job: ${status} ${proposalUrl ?? ""} (#137)`);
	}
});

test("crew delete removes the job's worktree first, never one of a job it refuses (#79)", async () => {
	const store = new Store(mkdtempSync(join(tmpdir(), "crew-del-")));
	const removed: string[] = [];
	const actions = { removeWorktree: async (_repo: string, dir: string) => void removed.push(dir) };
	const wt = { ...job("j202601010001wtre", "cancelled"), repo: "/wt/crew-j1", baseRepo: "/main" };
	store.save(wt);
	await deleteJob(store, actions, wt.id);
	assert.deepEqual(removed, ["/wt/crew-j1"]);
	const held = { ...job("j202601010002held", "done"), repo: "/wt/crew-j2", baseRepo: "/main", issue: 3 };
	store.save(held);
	await assert.rejects(deleteJob(store, actions, held.id), /holds issue/);
	assert.deepEqual(removed, ["/wt/crew-j1"], "a refused delete removes nothing");
	const local = job("j202601010003locl", "done");
	store.save(local);
	await deleteJob(store, actions, local.id);
	assert.deepEqual(removed, ["/wt/crew-j1"], "a job in your own checkout has no worktree to remove");
});
