import assert from "node:assert/strict";
import { test } from "node:test";
import { jobStats } from "../src/stats.ts";
import type { Job, Role, Step } from "../src/types.ts";

const T0 = Date.parse("2026-01-01T00:00:00Z");
function step(role: Role, secs: number | undefined, cost: number, status: Step["status"] = "done"): Step {
	return {
		role, round: 1, sessionId: "s", model: "m", status, cost,
		startedAt: new Date(T0).toISOString(),
		...(secs === undefined ? {} : { endedAt: new Date(T0 + secs * 1000).toISOString() }),
	};
}
function job(id: string, status: Job["status"], steps: Step[]): Job {
	return {
		id, task: "t", repo: "r", branch: "b", status, round: 1, steps, costTotal: 0, costCap: 5,
		createdAt: new Date(T0).toISOString(), updatedAt: new Date(T0).toISOString(),
	};
}

test("jobStats: percentiles (nearest-rank), failures and cost per role", () => {
	const s = jobStats([
		job("a", "done", [step("worker", 10, 0.5)]),
		job("b", "failed", [step("worker", 20, 1, "failed")]),
		job("c", "done", [step("worker", 60, 1.5)]),
	]);
	assert.equal(s.jobs, 3);
	assert.deepEqual(s.byStatus, { done: 2, failed: 1 });
	assert.equal(s.totalCostUsd, 3);
	assert.deepEqual(s.byRole.worker, { steps: 3, failed: 1, p50Ms: 20000, p95Ms: 60000, costUsd: 3 });
	assert.deepEqual(s.byRole.planner, { steps: 0, failed: 0, p50Ms: 0, p95Ms: 0, costUsd: 0 });
});

test("jobStats: a step without endedAt is left out of times but still counted", () => {
	const s = jobStats([job("a", "working", [step("worker", 10, 1), step("worker", undefined, 2, "running")])]);
	assert.deepEqual(s.byRole.worker, { steps: 2, failed: 0, p50Ms: 10000, p95Ms: 10000, costUsd: 3 });
});

test("jobStats: no jobs gives zeros and does not throw", () => {
	const s = jobStats([]);
	assert.equal(s.jobs, 0);
	assert.equal(s.totalCostUsd, 0);
	assert.deepEqual(s.byStatus, {});
	assert.equal(s.byRole.reviewer.steps, 0);
});
