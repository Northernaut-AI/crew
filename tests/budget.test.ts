import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type BoardIssue, type GhBoard, runBoard, startIssue } from "../src/board.ts";
import { capReached, spendLine, spendReport, spentSince, windowStart } from "../src/budget.ts";
import { ciMain } from "../src/ci.ts";
import { MAX_SPEND_CAP_USD } from "../src/config.ts";
import { checkSettings, updateSettings } from "../src/settings.ts";
import type { Job, Step } from "../src/types.ts";
import { MAX_SPEND_CAP_USD as UI_MAX, spendNow, spendUpdate } from "../src/panel/ui/budget.js";
import { confirmCopy, nextHint } from "../src/panel/ui/render.js";
import { tinyCrew } from "./fake-crew.ts";

const step = (cost: number, endedAt?: string, startedAt = "2026-11-01T00:00:00Z"): Step => ({ role: "worker", round: 1, sessionId: "s", model: "m", status: endedAt ? "done" : "failed", startedAt, ...(endedAt ? { endedAt } : {}), cost });

describe("crew's spending cap for all jobs (#112)", () => {
	test("windows are UTC calendar days and months, whatever the local time zone", () => {
		const now = new Date("2026-12-01T03:00:00Z"); // still Nov 30 in Toronto
		assert.equal(windowStart("day", now)?.toISOString(), "2026-12-01T00:00:00.000Z");
		assert.equal(windowStart("month", now)?.toISOString(), "2026-12-01T00:00:00.000Z");
		assert.equal(windowStart("month", new Date("2026-11-30T23:59:59Z"))?.toISOString(), "2026-11-01T00:00:00.000Z");
		assert.equal(windowStart("total", now), undefined);
	});

	test("spend counts each step where it ended, or where it started with no end; a bad date still counts", () => {
		const since = new Date("2026-11-06T00:00:00Z");
		const jobs = [
			{ steps: [step(1, "2026-11-05T23:59:59Z"), step(2, "2026-11-06T00:00:00Z")] },
			{ steps: [step(4, undefined, "2026-11-06T08:00:00Z"), step(8, undefined, "2026-11-04T08:00:00Z")] },
			{ steps: [step(16, "not a date")] },
		];
		assert.equal(spentSince(jobs, since), 2 + 4 + 16);
		assert.equal(spentSince(jobs), 31, "total: every step");
	});

	test("reached at the cap, not only above it; no cap is no limit", () => {
		const now = new Date("2026-11-06T12:00:00Z");
		const jobs = [{ steps: [step(3, "2026-11-06T01:00:00Z"), step(9, "2026-10-31T23:00:00Z")] }];
		assert.equal(capReached({}, jobs, now), undefined);
		assert.equal(capReached({ spendCapUsd: 3.01 }, jobs, now), undefined, "month: October's step is in another window");
		assert.match(capReached({ spendCapUsd: 3 }, jobs, now) ?? "", /reached: \$3\.00 spent this month \(UTC, since 2026-11-01\), cap \$3 \(spendCapUsd in settings\.json\)/);
		assert.match(capReached({ spendCapUsd: 12, spendWindow: "total" }, jobs, now) ?? "", /\$12\.00 spent in total/);
		assert.equal(capReached({ spendCapUsd: 3.5, spendWindow: "day" }, jobs, now), undefined);
		assert.equal(spendLine(spendReport({}, jobs, now)), "spending cap for all jobs: none (spendCapUsd in settings.json)");
		assert.equal(spendLine(spendReport({ spendCapUsd: 20, spendWindow: "day" }, jobs, now)), "spending cap for all jobs: $20, $3.00 spent today (UTC, since 2026-11-06)");
	});

	test("settings: a positive cap up to the bound, a known window, and a window only with a cap", () => {
		assert.deepEqual(checkSettings({ spendCapUsd: 20, spendWindow: "day" }), { spendCapUsd: 20, spendWindow: "day" });
		for (const bad of [0, -1, MAX_SPEND_CAP_USD + 1, "20", Number.NaN, null]) assert.throws(() => checkSettings({ spendCapUsd: bad }), /spendCapUsd must be/, String(bad));
		assert.throws(() => checkSettings({ spendCapUsd: 5, spendWindow: "week" }), /spendWindow must be one of day, month, total/);
		assert.throws(() => checkSettings({ spendWindow: "day" }), /spendWindow needs spendCapUsd/);
		assert.equal(MAX_SPEND_CAP_USD, 5000);
		assert.equal(UI_MAX, MAX_SPEND_CAP_USD, "the page uses crew's own bound");
	});

	test("the panel's save sets, changes and removes the cap; it stays global with a folder in the save", () => {
		const set = updateSettings({ fileIssues: false }, { spendCapUsd: 30, spendWindow: "total" });
		assert.deepEqual(set, { fileIssues: false, spendCapUsd: 30, spendWindow: "total" });
		assert.deepEqual(updateSettings(set, { spendCapUsd: null }), { fileIssues: false }, "null removes the cap and its window");
		const withFolder = updateSettings({}, { spendCapUsd: 9, repo: "/r", models: {} });
		assert.equal(withFolder.spendCapUsd, 9);
		assert.equal(withFolder.repos, undefined);
		assert.throws(() => updateSettings({}, { spendCapUsd: 0 }), /spendCapUsd must be/);
		assert.throws(() => updateSettings({}, { spendWindow: "day" }), /needs spendCapUsd/);
	});

	test("the page's field: blank removes the cap, a number sets it, a number the browser could not read is an error, never a silent removal", () => {
		assert.deepEqual(spendUpdate(" ", false, "month"), { update: { spendCapUsd: null } });
		assert.deepEqual(spendUpdate("12.5", false, "day"), { update: { spendCapUsd: 12.5, spendWindow: "day" } });
		assert.match(spendUpdate("", true, "day").error ?? "", /number of dollars/);
		assert.match(spendUpdate("0", false, "day").error ?? "", /above 0/);
		assert.match(spendUpdate("5001", false, "day").error ?? "", /at most \$5000/);
		assert.equal(spendNow({ window: "month", since: "2026-11-01T00:00:00.000Z", spentUsd: 1.5 }), "No cap is set. All jobs spent $1.50 this month (UTC, since 2026-11-01).");
		assert.equal(spendNow({ capUsd: 1.5, window: "total", spentUsd: 1.5 }), "$1.50 of $1.5 spent in total. The cap is reached: no new job or step starts.");
	});

	test("the job page tells a stop by the spending cap from a stop by the job's own cap", () => {
		const job = { id: "j1", status: "over_budget", resumeFrom: "working", costTotal: 2, costCap: 5, steps: [] };
		assert.match(nextHint(job).text, /spending cap for all jobs stopped this job[^]*Raise that cap in Settings or wait for its next window, then Resume/);
		assert.equal(confirmCopy("resume", job).title, "Resume this job?");
		const own = { ...job, costTotal: 6 };
		assert.match(nextHint(own).text, /reached its cost cap\. Continue with a higher cap/);
		assert.equal(confirmCopy("resume", own).title, "Continue with a higher cap?");
	});

	test("two jobs, the cap between their costs: the second stops over budget with the cap's note, no third starts, and a job's own cap cannot lift it", async () => {
		const m = tinyCrew({ planner: ["P", "P"], worker: ["W", "W"], reviewer: ["Verdict: APPROVE", "Verdict: APPROVE"] }, { settings: { spendCapUsd: 0.35, spendWindow: "total" } });
		const first = await m.crew.approve((await m.crew.start("one", "/repo")).id);
		assert.equal(first.status, "awaiting_push_approval", first.note);
		assert.ok(Math.abs(first.costTotal - 0.3) < 1e-9);
		const second = await m.crew.start("two", "/repo");
		assert.equal(second.status, "awaiting_plan_approval", "under the cap when it started");
		const stopped = await m.crew.approve(second.id);
		assert.equal(stopped.status, "over_budget");
		assert.equal(stopped.resumeFrom, "working");
		assert.match(stopped.note ?? "", /spending cap for all jobs is reached: \$0\.40 spent in total, cap \$0\.35/);
		const calls = m.engine.calls.length;
		await assert.rejects(m.crew.start("three", "/repo"), /no new job: crew's spending cap/);
		assert.equal(m.store.list().length, 2, "a refused job leaves no job file");
		const raised = await m.crew.resume(second.id, 10);
		assert.equal(raised.status, "over_budget", "a higher job cap does not lift crew's cap");
		assert.equal(raised.costCap, 10);
		assert.equal(m.engine.calls.length, calls, "no step started");
		m.actions.branch = first.branch; // the fake has one checkout: job one's branch again
		assert.equal((await m.crew.approve(first.id)).status, "done", "a push spends no model money: it is never stopped");
		m.actions.branch = second.branch;
		writeFileSync(join(m.home, "settings.json"), JSON.stringify({ spendCapUsd: 5, spendWindow: "total" }));
		const goes = await m.crew.resume(second.id);
		assert.equal(goes.status, "awaiting_push_approval", "under the cap again: a plain resume goes on");
	});

	test("a step that ended in an earlier window does not count", async () => {
		const m = tinyCrew({ planner: ["P"] }, { settings: { spendCapUsd: 1, spendWindow: "day" } });
		const old: Job = { id: "j202601010000old1", task: "x", repo: "/repo", branch: "crew/x", status: "done", round: 1, steps: [step(9, "2026-01-01T10:00:00Z", "2026-01-01T09:00:00Z")], costTotal: 9, costCap: 10, createdAt: "2026-01-01T09:00:00Z", updatedAt: "" };
		m.store.save(old);
		assert.equal((await m.crew.start("t", "/repo")).status, "awaiting_plan_approval");
	});

	test("CI jobs honor the cap: the run fails with the cap's reason and no job", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 1 } });
		m.store.save({ id: "j202611060000spnt", task: "x", repo: "/repo", branch: "crew/x", status: "done", round: 1, steps: [step(1, new Date().toISOString())], costTotal: 1, costCap: 5, createdAt: new Date().toISOString(), updatedAt: "" });
		const out = join(m.home, "result.json");
		assert.equal(await ciMain(["--ci", "fix it", "--repo", "/repo", "--result", out], () => m.crew), 1);
		const result = JSON.parse(readFileSync(out, "utf8"));
		assert.equal(result.status, "failed");
		assert.match(result.reason, /no new job: crew's spending cap for all jobs is reached/);
		assert.equal(m.store.list().length, 1);
	});

	test("board jobs honor the cap: Auto-pick and Start job refuse before an issue is assigned or moved", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 0.5 } });
		m.store.save({ id: "j202611060000spnt", task: "x", repo: "/repo", branch: "crew/x", status: "done", round: 1, steps: [step(0.5, new Date().toISOString())], costTotal: 0.5, costCap: 5, createdAt: new Date().toISOString(), updatedAt: "" });
		const touched: string[] = [];
		const one: BoardIssue = { number: 1, title: "t", body: "", url: "https://github.com/o/r/issues/1", labels: ["parallel-safe"], milestone: 1, blockers: [] };
		const github = {
			issues: async () => [one], issue: async () => one,
			assign: async () => (touched.push("assign"), true), setStatus: async () => void touched.push("status"),
		} as unknown as GhBoard;
		await assert.rejects(runBoard(m.crew, m.store, m.actions, github, "/repo", 2), /no new job: crew's spending cap/);
		await assert.rejects(startIssue(m.crew, m.store, github, "/repo", 1), /no new job: crew's spending cap/);
		assert.deepEqual(touched, []);
		assert.equal(m.store.list().length, 1);
	});
});
