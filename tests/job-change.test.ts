import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type CrewConfig, DEFAULTS } from "../src/config.ts";
import { checkPickModeChange, takePickMode } from "../src/job-change.ts";
import { sendPickMode } from "../src/job-lock.ts";
import type { Job, PickMode } from "../src/types.ts";
import { PLAN6, tinyCrew } from "./fake-crew.ts";

/** #381: a job's pick mode changes with `crew resume <job> --pick-mode`, or through `<jobs>/<id>.pick` while another process runs it. */

const W1 = "anthropic/claude-haiku-5-5:medium";
const R1 = "zai/glm-5.3:high";
const cfg: CrewConfig = { ...DEFAULTS, modelChoices: { worker: [W1, "anthropic/claude-sonnet-5-5:high"], reviewer: ["openai/gpt-6-sol", R1] } };
const good = "ok\n```crew-picks\n" + JSON.stringify({ worker: { model: W1, why: "small" }, reviewer: { model: R1, why: "plain" } }) + "\n```\n";
const waiting = async (settings: object = {}) => {
	const c = tinyCrew({ picker: [good, good], planner: [PLAN6], worker: ["did it"], reviewer: ["Verdict: APPROVE"] }, { cfg, settings });
	const job = await c.crew.start("Fix a typo", "/repo", {});
	assert.equal(job.status, "awaiting_plan_approval", job.note ?? "");
	return { ...c, job };
};

describe("changing a job's pick mode (#381)", () => {
	test("resume with a mode on a waiting job: saved, the status stays, no step runs", async () => {
		const { crew, store, engine, job } = await waiting({ pickMode: "cost" });
		const calls = engine.calls.length;
		const after = await crew.resume(job.id, undefined, false, "best");
		assert.equal(after.status, "awaiting_plan_approval");
		assert.equal(store.load(job.id).pickMode, "best");
		assert.equal(engine.calls.length, calls);
	});

	test("a mode sent to the running process: taken before its next pick", async () => {
		const { crew, store, engine, job } = await waiting();
		assert.equal(job.pickMode, "best");
		sendPickMode(store.dir, job.id, "cost");
		const done = await crew.approve(job.id);
		assert.equal(done.pickMode, "cost");
		const later = engine.calls.filter((r) => r.role === "picker").at(-1);
		assert.match(later?.prompt ?? "", /pick the cheapest entry that can do this task/);
		assert.equal(existsSync(join(store.dir, `${job.id}.pick`)), false);
	});

	test("refused: a CI job, a finished job, a job with no picker", async () => {
		const { job } = await waiting();
		assert.throws(() => checkPickModeChange({ ...job, ci: { tier2Globs: [], allowedCommands: [], tests: {} } } as Job, "cost"), /CI job: the model picker never runs for it/);
		for (const status of ["done", "cancelled", "failed"] as const) assert.throws(() => checkPickModeChange({ ...job, status }, "cost"), /can no longer change/);
		assert.equal(checkPickModeChange({ ...job, status: "failed", resumeFrom: "working" }, "cost"), "cost");
		const { pickMode: _m, picks: _p, ...plain } = job;
		assert.throws(() => checkPickModeChange(plain, "cost"), /has no model picker/);
		assert.throws(() => checkPickModeChange(job, "cheap"), /--pick-mode must be one of cost, moderate, best/);
	});

	test("a refused mode sends no cap either", async () => {
		const { crew, store, job } = await waiting();
		await assert.rejects(crew.resume(job.id, 9, true, "x" as PickMode), /--pick-mode must be one of/);
		assert.equal(existsSync(join(store.dir, `${job.id}.cap`)), false);
		assert.equal(store.load(job.id).costCap, job.costCap);
		await assert.rejects(crew.resume(job.id, 9, false, "x" as PickMode), /--pick-mode must be one of/);
		assert.equal(store.load(job.id).costCap, job.costCap);
	});

	test("a cap and a mode handed over together", async () => {
		const { crew, store, job } = await waiting();
		const after = await crew.resume(job.id, 9, true, "moderate");
		assert.deepEqual([after.costCap, after.pickMode], [9, "moderate"]);
		assert.match(after.note ?? "", /cost cap set to \$9/);
		assert.match(after.note ?? "", /pick mode set to moderate/);
		assert.deepEqual([store.load(job.id).costCap, store.load(job.id).pickMode], [9, "moderate"]);
	});

	test("a bad .pick file is dropped with a message and never fails the job", async () => {
		const { store, job } = await waiting({ pickMode: "moderate" });
		sendPickMode(store.dir, job.id, "x");
		assert.equal(takePickMode(job, store.dir), false);
		assert.equal(job.pickMode, "moderate");
		assert.equal(existsSync(join(store.dir, `${job.id}.pick`)), false);
		writeFileSync(join(store.dir, `${job.id}.pick`), "{not json");
		assert.equal(takePickMode(job, store.dir), false);
		assert.equal(existsSync(join(store.dir, `${job.id}.pick`)), false);
	});
});
