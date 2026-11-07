import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startFixJob } from "../src/fix-pr.ts";
import { Store } from "../src/store.ts";
import type { Job } from "../src/types.ts";

test("two quick Fix checks taps on one PR start one fix job (#90)", async () => {
	const home = mkdtempSync(join(tmpdir(), "crew-fix-"));
	const store = new Store(home);
	let n = 0;
	// As the real start: the job is saved before the first await, then planning takes a while.
	const start = () => {
		const job = { id: `j20260101000${n++}fixa`, task: "t", repo: "/w/wt", baseRepo: "/w", pushTo: "feature/x", branch: "crew/x", status: "planning", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "2026-01-01T00:00:00Z", updatedAt: "" } as Job;
		store.save(job);
		return new Promise<Job>((done) => setTimeout(() => done(job), 200));
	};
	const results = await Promise.allSettled([startFixJob(store, home, "/w", 7, "feature/x", start), startFixJob(store, home, "/w", 7, "feature/x", start)]);
	assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
	assert.match(String((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason), /already has a fix job/);
	assert.equal(store.list().length, 1);
});

test("with no permission gate, every fix job is refused, a conflict fix too, as the panel refuses it (#94)", async () => {
	const home = mkdtempSync(join(tmpdir(), "crew-fix-plain-"));
	const store = new Store(home);
	const saved = process.env.CREW_PI_NO_EXTENSIONS;
	process.env.CREW_PI_NO_EXTENSIONS = "1";
	let started = false;
	try {
		await assert.rejects(startFixJob(store, home, "/w", 7, "feature/x", async () => ((started = true), {} as Job)), /needs the permission gate; this run has none/);
	} finally {
		saved === undefined ? delete process.env.CREW_PI_NO_EXTENSIONS : (process.env.CREW_PI_NO_EXTENSIONS = saved);
	}
	assert.equal(started, false);
	assert.equal(store.list().length, 0);
});
