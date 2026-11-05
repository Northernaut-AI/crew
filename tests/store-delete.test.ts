import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { actionsFor, DELETABLE as UI_DELETABLE } from "../src/panel/ui/render.js";
import { DELETABLE, Store } from "../src/store.ts";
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

test("the panel offers Delete for exactly the statuses the store lets go", () => {
	for (const status of ALL) assert.equal(actionsFor({ id: "j", status, steps: [] }).includes("delete"), DELETABLE.includes(status), status);
	assert.deepEqual([...UI_DELETABLE].sort(), [...DELETABLE].sort());
});
