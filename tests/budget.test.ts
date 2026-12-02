import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { type BoardIssue, type GhBoard, runBoard, startIssue } from "../src/board.ts";
import { askCostCap, budgetStop, capHandedOver, capReached, checkCostCap, dropFile, openReservations, remainingUsd, RESERVATION_MAX_AGE_MS, RESERVATIONS_LOCK_WAIT_MS, reservationsFile, reservedUsd, reserveBudget, spendLine, spendReport, spentSince, storeCapReached, takeCostCap, unlimitedCapRefusal, windowStart } from "../src/budget.ts";
import { tempDir } from "./helpers/temp.ts";
import { ciMain } from "../src/ci.ts";
import { deleteJob, refusedInStep } from "../src/cli.ts";
import { sendCostCap, withJobLock } from "../src/job-lock.ts";
import { MAX_COST_CAP_USD, MAX_SPEND_CAP_USD } from "../src/config.ts";
import { checkSettings, updateSettings } from "../src/settings.ts";
import type { Job, Step, StepRequest, StepResult } from "../src/types.ts";
import { canChangeCap, capCopy, MAX_SPEND_CAP_USD as UI_MAX, spendNow, spendUpdate } from "../src/panel/ui/budget.js";
import { confirmCopy, nextHint } from "../src/panel/ui/render.js";
import { personEnv, tinyCrew, PLAN6 } from "./fake-crew.ts";

const run = promisify(execFile);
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
		const m = tinyCrew({ planner: [PLAN6, PLAN6], worker: ["W", "W"], reviewer: ["Verdict: APPROVE", "Verdict: APPROVE"] }, { settings: { spendCapUsd: 0.35, spendWindow: "total" } });
		const first = await m.crew.approve((await m.crew.start("one", "/repo")).id);
		assert.equal(first.status, "awaiting_push_approval", first.note ?? "(none)");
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
		const m = tinyCrew({ planner: [PLAN6] }, { settings: { spendCapUsd: 1, spendWindow: "day" } });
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
		const one: BoardIssue = { number: 1, title: "t", body: "", url: "https://github.com/o/r/issues/1", labels: ["parallel-safe"], milestone: 1, blockers: [], authorAssociation: "OWNER" };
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

describe("a person changes a job's cost cap, also while it runs (#113)", () => {
	const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
	/** `crew resume <job> --cost-cap <usd>` as a person runs it, in another process, while this one runs the job. */
	const personSetsCap = async (home: string, id: string, usd: number, env: NodeJS.ProcessEnv = {}) => {
		return run(process.execPath, [cli, "resume", id, "--cost-cap", String(usd)], { env: { ...personEnv(), CREW_HOME: home, ...env } });
	};

	test("raised mid-run: the running job takes it at its next check and goes past the old cap, with no second runner", async () => {
		let out = "";
		const m = tinyCrew({
			planner: [PLAN6], reviewer: ["Verdict: REQUEST CHANGES\n- [must] more", "Verdict: APPROVE"],
			worker: [async (req) => {
				out = (await personSetsCap(m.home, req.sessionId.split("-")[0], 10)).stdout;
				m.actions.commit("w1");
				return { text: "W", cost: 0.1 };
			}, "W2"],
		});
		const started = await m.crew.start("t", "/repo", { costCap: 0.25 });
		const job = await m.crew.approve(started.id);
		assert.match(out, /cost cap set to \$10: the process that runs this job takes it at its next check, with no restart/);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		assert.equal(job.costCap, 10);
		assert.ok(job.costTotal > 0.25, "it went past the old cap");
		assert.deepEqual(m.engine.calls.map((c) => c.role), ["planner", "worker", "reviewer", "worker", "reviewer"]);
		assert.ok(!existsSync(join(m.store.dir, `${job.id}.cap`)), "taken once");
	});

	test("a cap sent while the last step of a stretch runs is saved when the job stops to wait", async () => {
		const m = tinyCrew({ planner: [(req) => (sendCostCap(m.store.dir, req.sessionId.split("-")[0], 12), { text: "P", cost: 0.1 })] });
		const job = await m.crew.start("t", "/repo");
		assert.equal(job.status, "awaiting_plan_approval");
		assert.equal(m.store.load(job.id).costCap, 12);
	});

	test("lowered below what it spent: the running job stops as over budget at its next check", async () => {
		const m = tinyCrew({
			planner: [PLAN6], reviewer: ["Verdict: APPROVE"],
			worker: [async (req) => {
				await personSetsCap(m.home, req.sessionId.split("-")[0], 0.15);
				m.actions.commit("w1");
				return { text: "W", cost: 0.1 };
			}],
		});
		const job = await m.crew.approve((await m.crew.start("t", "/repo")).id);
		assert.equal(job.status, "over_budget");
		assert.equal(job.resumeFrom, "reviewing");
		assert.equal(job.note, "cost $0.20 > cap $0.15");
		assert.deepEqual(m.engine.calls.map((c) => c.role), ["planner", "worker"], "no review started");
	});

	test("crew's spending cap still wins over a raised job cap", async () => {
		const m = tinyCrew({
			planner: [PLAN6], reviewer: ["Verdict: APPROVE"],
			worker: [async (req) => {
				await personSetsCap(m.home, req.sessionId.split("-")[0], 10);
				m.actions.commit("w1");
				return { text: "W", cost: 0.1 };
			}],
		}, { settings: { spendCapUsd: 0.15, spendWindow: "total" } });
		const job = await m.crew.approve((await m.crew.start("t", "/repo")).id);
		assert.equal(job.costCap, 10);
		assert.equal(job.status, "over_budget");
		assert.match(job.note ?? "", /spending cap for all jobs is reached/);
	});

	test("a step (CREW_ROLE set) cannot change the cap", async () => {
		const m = tinyCrew({ planner: [PLAN6] });
		const job = await m.crew.start("t", "/repo");
		await assert.rejects(personSetsCap(m.home, job.id, 20, { CREW_ROLE: "worker" }), (e: Error & { stderr?: string }) => /crew resume is for a person, and this runs inside a crew worker step/.test(e.stderr ?? ""));
		assert.equal(m.store.load(job.id).costCap, 5);
		assert.ok(!existsSync(join(m.store.dir, `${job.id}.cap`)));
		assert.match(refusedInStep("resume", [job.id, "--cost-cap", "20"], { CREW_ROLE: "reviewer" }) ?? "", /for a person/);
	});

	test("a waiting job keeps waiting with its new cap; a cap sent earlier cannot undo it", async () => {
		const m = tinyCrew({ planner: [PLAN6] });
		const waiting = await m.crew.start("t", "/repo");
		sendCostCap(m.store.dir, waiting.id, 2); // left by a run that ended first
		const job = await m.crew.resume(waiting.id, 7);
		assert.deepEqual([job.status, job.costCap], ["awaiting_plan_approval", 7]);
		assert.equal(m.store.load(waiting.id).costCap, 7);
		assert.ok(!existsSync(join(m.store.dir, `${waiting.id}.cap`)));
		const lower = await m.crew.resume(waiting.id, 0.05);
		assert.deepEqual([lower.status, lower.costCap], ["awaiting_plan_approval", 0.05], "lower than spent is allowed: it stops when it would start a step");
		assert.equal((await m.crew.approve(waiting.id)).status, "over_budget");
	});

	test("refused for a CI job, a job that ended, and out of bounds; a refused cap changes nothing", async () => {
		const m = tinyCrew({ planner: [PLAN6] });
		const now = new Date().toISOString();
		const base = { task: "x", repo: "/repo", branch: "crew/x", round: 1, steps: [], costTotal: 1, costCap: 5, createdAt: now, updatedAt: now };
		m.store.save({ ...base, id: "jci", status: "working", ci: { tier2Globs: [], tests: {} } });
		await assert.rejects(m.crew.resume("jci", 10), /CI job/);
		for (const [id, status] of [["jdone", "done"], ["jcan", "cancelled"], ["jfail", "failed"]] as const) {
			m.store.save({ ...base, id, status });
			await assert.rejects(m.crew.resume(id, 10), /can no longer change/, status);
		}
		m.store.save({ ...base, id: "jwait", status: "needs_human" });
		await assert.rejects(m.crew.resume("jwait", 51), /above 0 and at most \$50/);
		await assert.rejects(m.crew.resume("jwait", 0), /above 0/);
		assert.equal(m.store.load("jwait").costCap, 5);
		assert.throws(() => checkCostCap({ ...base, id: "jover", status: "over_budget", resumeFrom: "working", costTotal: 6 } as Job, 6, m.home), /above the \$6\.00 already spent/);
	});

	test("Change cost cap only where crew hands the cap over: a job another process runs, or a waiting job; the panel and the runner agree", () => {
		const jobs = [
			...["working", "reviewing", "awaiting_plan_approval", "needs_human", "pushing", "over_budget", "done", "failed"].flatMap((status) => [{ status }, { status, runner: 4242 }]),
			{ status: "working", ci: {}, runner: 1 }, { status: "needs_human", ci: {} },
		];
		for (const job of jobs) assert.equal(canChangeCap(job), capHandedOver(job as never), JSON.stringify(job));
		assert.ok(canChangeCap({ status: "working", runner: 4242 }));
		assert.ok(!canChangeCap({ status: "working" }), "no runner: crew resume would run the job");
		assert.ok(canChangeCap({ status: "needs_human" }));
		assert.ok(!canChangeCap({ status: "pushing", runner: 1 }));
		assert.ok(!canChangeCap({ status: "working", ci: {}, runner: 1 }), "never a CI job");
		assert.match(capCopy({ costTotal: 0.8, costCap: 5 }).body, /spent \$0\.80 of its \$5 cap\. A running job takes the new cap at its next check/);
	});

	test("a cap file that is not a number fails the job that takes it, with the reason", () => {
		const m = tinyCrew({});
		const job = { id: "j202611060000badc", status: "working", costTotal: 0, costCap: 5, steps: [] } as unknown as Job;
		writeFileSync(join(m.store.dir, `${job.id}.cap`), JSON.stringify({ costCap: "lots" }));
		assert.throws(() => takeCostCap(job, m.store.dir), /not a number/);
		assert.equal(takeCostCap(job, m.store.dir), false, "the file went when read");
	});
});

describe("an unlimited job cap, bounded by crew's spending cap (#396, ADR 0041)", () => {
	const now = new Date().toISOString();
	const unlimitedJob = (id: string, extra: Partial<Job> = {}): Job => ({ id, task: "x", repo: "/repo", branch: "crew/x", status: "working", round: 1, steps: [], costTotal: 1000, costCap: "unlimited", createdAt: now, updatedAt: now, ...extra });

	test("with a spending cap: no job-cap stop at any spend; the spending cap still stops it; what a step may spend is finite", () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 100, spendWindow: "total" } });
		const job = unlimitedJob("j202611190000unl1");
		m.store.save(job);
		assert.equal(budgetStop(job, m.store), undefined);
		assert.equal(remainingUsd(job, m.store), MAX_COST_CAP_USD, "one step's ceiling, under the $100 left: never Infinity (#403)");
		const spent = unlimitedJob("j202611190000unl2", { steps: [step(150, now)] });
		m.store.save(spent);
		assert.match(budgetStop(spent, m.store) ?? "", /spending cap for all jobs is reached/);
	});

	test("an unlimited job's Claude Code step reserves one step's ceiling, not all that is left, so a second job's step still runs (#403)", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 200, spendWindow: "total" } });
		const [a, b] = [unlimitedJob("j202611210000unl6"), unlimitedJob("j202611210000unl7")];
		m.store.save(a);
		m.store.save(b);
		const planner = (id: string): Step => ({ role: "planner", round: 1, sessionId: `${id}-planner-r1`, model: "m", status: "running", startedAt: now, cost: 0 });
		const first = await reserveBudget(a, planner(a.id), m.store, { waitMs: 0 });
		const second = await reserveBudget(b, planner(b.id), m.store, { waitMs: 0 });
		assert.deepEqual([first.usd, second.usd], [MAX_COST_CAP_USD, MAX_COST_CAP_USD]);
		await first.release();
		await second.release();
	});

	test("with no spending cap, what a step may spend is still finite: claudeArgs never sees Infinity (#400)", () => {
		const m = tinyCrew({});
		assert.equal(remainingUsd(unlimitedJob("j202611210000unl8"), m.store), MAX_COST_CAP_USD);
	});

	test("with no spending cap: a running job stops with a note that names spendCapUsd, and every place that sets the cap refuses it", async () => {
		const m = tinyCrew({ planner: [PLAN6] });
		const job = unlimitedJob("j202611190000unl3");
		m.store.save(job);
		assert.match(budgetStop(job, m.store) ?? "", /unlimited job cost cap needs crew's spending cap for all jobs: set spendCapUsd/);
		assert.equal(unlimitedCapRefusal(5, {}), undefined);
		assert.equal(unlimitedCapRefusal("unlimited", { spendCapUsd: 1 }), undefined);
		await assert.rejects(m.crew.start("t", "/repo", { costCap: "unlimited" }), /needs crew's spending cap/);
		assert.equal(m.store.list().length, 1, "no job file for the refused start");
		const waiting = await m.crew.start("t", "/repo");
		await assert.rejects(m.crew.resume(waiting.id, "unlimited"), /set spendCapUsd/);
		assert.equal(m.store.load(waiting.id).costCap, 5, "a refused cap changes nothing");
		assert.throws(() => checkCostCap({ ...waiting, status: "needs_human" }, "unlimited", m.home), /spendCapUsd/);
	});

	test("an over-budget job resumed with unlimited goes on from where it stopped; a cap file with unlimited is taken", async () => {
		const m = tinyCrew({ planner: [PLAN6], worker: [(req) => (m.actions.commit("w1"), { text: "W", cost: 0.1 })], reviewer: ["Verdict: APPROVE"] }, { settings: { spendCapUsd: 100 } });
		const over = await m.crew.approve((await m.crew.start("t", "/repo", { costCap: 0.05 })).id);
		assert.equal(over.status, "over_budget");
		const job = await m.crew.resume(over.id, "unlimited");
		assert.equal(job.costCap, "unlimited");
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		const live = unlimitedJob("j202611190000unl4", { costTotal: 1, costCap: 5 });
		m.store.save(live);
		sendCostCap(m.store.dir, live.id, "unlimited");
		assert.equal(takeCostCap(live, m.store.dir), true);
		assert.equal(live.costCap, "unlimited");
		assert.match((await askCostCap(m.store, (await m.crew.start("t2", "/repo")).id, "unlimited")).note ?? "", /^cost cap set to unlimited\. Crew's spending cap for all jobs still applies\.$/);
	});

	test("a number cap keeps its limit; the message names the word", () => {
		const base = unlimitedJob("j202611190000unl5", { status: "needs_human", costTotal: 1, costCap: 5 });
		assert.throws(() => checkCostCap(base, 51, tempDir("crew-unl-home-")), /above 0 and at most \$50, or "unlimited"/);
	});
});

describe("review fixes: the caps (#112, #113)", () => {
	const spent = (cost: number) => ({ id: "j202611060000spnt", task: "x", repo: "/elsewhere", branch: "crew/x", status: "done" as const, round: 1, steps: [step(cost, new Date().toISOString())], costTotal: cost, costCap: 5, createdAt: new Date().toISOString(), updatedAt: "" });

	test("CI with --issue checks the cap before it assigns the issue", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 1 } });
		m.store.save(spent(1));
		const assigned: string[] = [];
		const out = join(m.home, "r.json");
		assert.equal(await ciMain(["--ci", "--issue", "o/r#7", "--repo", "/repo", "--result", out], () => m.crew, async () => "the issue text", async (_repo, ref) => (assigned.push(ref), true)), 1);
		assert.deepEqual(assigned, []);
		assert.match(JSON.parse(readFileSync(out, "utf8")).reason, /no new job: crew's spending cap/);
	});

	test("an over-budget job with a cap sent to a run that ended first goes on with one resume", async () => {
		const m = tinyCrew({ planner: [PLAN6], worker: [(req) => (m.actions.commit("w1"), { text: "W", cost: 0.1 })], reviewer: ["Verdict: APPROVE"] });
		const over = await m.crew.approve((await m.crew.start("t", "/repo", { costCap: 0.05 })).id);
		assert.equal(over.status, "over_budget");
		sendCostCap(m.store.dir, over.id, 10);
		const job = await m.crew.resume(over.id);
		assert.equal(job.costCap, 10);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		assert.ok(!existsSync(join(m.store.dir, `${over.id}.cap`)));
	});

	test("a reject never fails because of a sent cap that no longer fits; the cap is dropped with a warning", async () => {
		const m = tinyCrew({ planner: [PLAN6] });
		const over = await m.crew.approve((await m.crew.start("t", "/repo", { costCap: 0.05 })).id);
		sendCostCap(m.store.dir, over.id, 0.01); // below what it spent: refused for an over-budget job
		const warned: string[] = [];
		const error = console.error;
		console.error = (...a: unknown[]) => void warned.push(a.join(" "));
		try {
			assert.equal((await m.crew.reject(over.id)).status, "cancelled");
		} finally {
			console.error = error;
		}
		assert.match(warned.join("\n"), /dropped the cost cap sent for job \S+: --cost-cap must be above the \$0\.10 already spent/);
		assert.ok(!existsSync(join(m.store.dir, `${over.id}.cap`)));
	});

	test("the runner let go after the cap was sent: crew takes it itself, under the job's lock, and runs nothing", async () => {
		const m = tinyCrew({ planner: [PLAN6] });
		const waiting = await m.crew.start("t", "/repo");
		const job = await askCostCap(m.store, waiting.id, 8);
		assert.equal(job.costCap, 8);
		assert.equal(m.store.load(waiting.id).costCap, 8);
		assert.ok(!existsSync(join(m.store.dir, `${waiting.id}.cap`)));
		assert.equal(m.engine.calls.length, 1);
	});

	test("--cap-only (the panel): the run that held the job let go before the CLI ran; the cap is saved and no step runs", async () => {
		const m = tinyCrew({ planner: [PLAN6], worker: ["W"] });
		const job = await m.crew.start("t", "/repo");
		m.store.save({ ...job, status: "working" }); // a running status, and no process holds the lock any more
		const calls = m.engine.calls.length;
		const after = await m.crew.resume(job.id, 9, true);
		assert.equal(m.store.load(job.id).costCap, 9);
		assert.equal(m.store.load(job.id).status, "working", "not run: a plain resume would have run it");
		assert.equal(after.costCap, 9);
		assert.equal(m.engine.calls.length, calls);
		assert.ok(!existsSync(join(m.store.dir, `${job.id}.cap`)));
	});

	test("crew delete removes a cap sent for the job", async () => {
		const m = tinyCrew({});
		m.store.save({ ...spent(0), id: "j202611060000dele" });
		sendCostCap(m.store.dir, "j202611060000dele", 3);
		await deleteJob(m.store, { removeWorktree: async () => {} }, "j202611060000dele");
		assert.ok(!existsSync(join(m.store.dir, "j202611060000dele.cap")));
	});

	test("an unreadable or broken job file does not stop the spend check: it is skipped, with a count on stderr", () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 1 } });
		m.store.save(spent(1));
		writeFileSync(join(m.store.dir, "j202611060000half.json"), "{ half written");
		const warned: string[] = [];
		const error = console.error;
		console.error = (...a: unknown[]) => void warned.push(a.join(" "));
		try {
			assert.match(storeCapReached(m.store) ?? "", /\$1\.00 spent this month/);
		} finally {
			console.error = error;
		}
		assert.match(warned.join("\n"), /skipped 1 job file in \S+ that could not be read/);
	});

	test("crew improve does not start while the cap is reached", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 1 } });
		m.store.save(spent(1));
		const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
		const env = personEnv();
		await assert.rejects(run(process.execPath, [cli, "improve", "j202611060000spnt"], { env: { ...env, CREW_HOME: m.home } }), (e: Error & { stderr?: string }) => /no new job: crew's spending cap for all jobs is reached/.test(e.stderr ?? ""));
	});
});

describe("spending reservations: concurrent steps and the spending cap (#200)", () => {
	const spent = (id: string, usd: number): Job => ({ id, task: "x", repo: "/repo", branch: "crew/x", status: "done", round: 1, steps: [step(usd, new Date().toISOString())], costTotal: usd, costCap: 50, createdAt: new Date().toISOString(), updatedAt: "" });
	const job = (id: string): Job => ({ ...spent(id, 0), status: "planning", steps: [] });
	const planner = (id: string): Step => ({ ...step(0), role: "planner", sessionId: `${id}-planner-r1` });

	test("a running Claude Code step reserves what is left; a second gets only the rest; the real cost counts once it ends", async () => {
		const budgets: number[] = [];
		let open!: () => void;
		const gate = new Promise<void>((r) => (open = r));
		const slow = async (req: StepRequest): Promise<StepResult> => (budgets.push(req.budgetUsd ?? -1), await gate, { text: PLAN6, cost: 0.5 });
		const m = tinyCrew({ planner: [slow] }, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		Object.assign(m.engine, { holdsBudget: () => true });
		m.store.save(spent("j202611080000sp01", 8));
		const first = m.crew.start("one", "/repo");
		while (!budgets.length) await new Promise((r) => setTimeout(r, 10));
		assert.deepEqual(budgets, [2], "the first step reserved the $2 left");
		assert.deepEqual(openReservations(m.home).map((r) => [r.usd, r.pid]), [[2, process.pid]]);
		assert.equal(storeCapReached(m.store), undefined, "a reservation is not spend: it stops and refuses no job");
		assert.equal(remainingUsd(job("j202611080000bbbb"), m.store), 0, "but another Claude Code step would get nothing now");
		const report = spendReport({ spendCapUsd: 10, spendWindow: "total" }, m.store.list(), new Date(), reservedUsd(m.home));
		assert.deepEqual([report.spentUsd, report.reservedUsd], [8, 2]);
		assert.equal(spendLine(report), "spending cap for all jobs: $10, $8.00 spent in total (and $2.00 reserved by Claude Code steps that run now)");
		assert.equal(spendNow(report), "$8.00 of $10 spent in total (and $2.00 reserved by Claude Code steps that run now).", "the panel says it the same way");
		open();
		assert.equal((await first).status, "awaiting_plan_approval");
		assert.deepEqual(openReservations(m.home), [], "released at the step's end");
		assert.ok(Math.abs(spendReport({ spendCapUsd: 10 }, m.store.list()).spentUsd - 8.5) < 1e-9, "then the real cost counts");
		const [a, b] = await Promise.all([reserveBudget(job("j202611080000aaaa"), planner("a"), m.store), reserveBudget(job("j202611080000bbbb"), planner("b"), m.store, { waitMs: 0 }).catch((e: Error) => e)]);
		assert.equal(a.usd, 1.5, "two that reserve at the same moment: the first gets what is left");
		assert.match(String(b), /waited 0 min for other jobs' running Claude Code steps/, "the second has nothing left after it");
		await a.release();
	});

	test("a concurrent Pi job is not stopped or refused by a Claude Code step's reservation", async () => {
		const m = tinyCrew({ planner: [PLAN6] }, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		m.store.save(spent("j202611080000sp02", 8));
		const held = await reserveBudget(job("j202611080000aaaa"), planner("a"), m.store);
		assert.equal(held.usd, 2);
		const pi = await m.crew.start("pi job", "/repo");
		assert.equal(pi.status, "awaiting_plan_approval", pi.note ?? "(none)");
		assert.equal(m.engine.calls[0].budgetUsd, 0, "its request still says what a budgeted step would get");
		assert.equal(existsSync(reservationsFile(m.home)) && openReservations(m.home).length, 1, "a Pi step reserves nothing");
		await held.release();
	});

	test("waiting: no budget left after the others' reservations, but real spend under the cap: it waits, and goes on when they release", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		m.store.save(spent("j202611080000sp03", 8));
		const held = await reserveBudget(job("j202611080000aaaa"), planner("a"), m.store);
		let done = false;
		const waiting = reserveBudget(job("j202611080000bbbb"), planner("b"), m.store, { pollMs: 20, waitMs: 10_000 }).then((r) => ((done = true), r));
		await new Promise((r) => setTimeout(r, 150));
		assert.equal(done, false, "it waits");
		await held.release();
		const got = await waiting;
		assert.equal(got.usd, 2, "the $2 the other released");
		await got.release();
		const stop = new AbortController();
		const again = await reserveBudget(job("j202611080000aaaa"), planner("a"), m.store);
		const stopped = reserveBudget(job("j202611080000bbbb"), planner("b"), m.store, { pollMs: 20, waitMs: 10_000, signal: stop.signal });
		stop.abort(new Error("job j202611080000bbbb was rejected"));
		await assert.rejects(stopped, /was rejected/, "a reject stops the wait");
		await again.release();
	});

	test("timeout: after the wait the step fails with a message that names the waiting and the resume; the job can be resumed", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		m.store.save(spent("j202611080000sp04", 8));
		const held = await reserveBudget(job("j202611080000aaaa"), planner("a"), m.store);
		const start = Date.now();
		await assert.rejects(reserveBudget(job("j202611080000bbbb"), planner("b"), m.store, { pollMs: 20, waitMs: 120 }), /^Error: planner: waited 0 min for other jobs' running Claude Code steps to release crew's spending cap: they reserved \$2\.00, and less than \$0\.01 is left after them\. Nothing was spent\. Resume the job \(crew resume j202611080000bbbb\) when they finish\.$/);
		assert.ok(Date.now() - start >= 120);
		assert.deepEqual(openReservations(m.home).map((r) => r.job), ["j202611080000aaaa"], "the waiting step reserved nothing");
		await held.release();
		m.store.save({ ...spent("j202611080000sp05", 2) });
		assert.equal((await reserveBudget(job("j202611080000bbbb"), planner("b"), m.store, { waitMs: 0 })).usd, 0, "real spend at the cap: no wait, the step gets $0 and the loop stops the job as over budget");
		assert.match(storeCapReached(m.store) ?? "", /\$10\.00 spent in total, cap \$10/);
	});

	test("a lock another process takes and lets go of all the time is waited for, never refused (the holder can let go between a failed take and a second look)", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		const lock = join(m.store.dir, "spend-reservations.lock");
		// Another crew process that holds the reservations lock for a moment, again and again, for 3 s.
		const churn = execFile(process.execPath, ["-e", `const fs = require("node:fs"); const end = Date.now() + 3000; while (Date.now() < end) { try { fs.writeFileSync(${JSON.stringify(lock)}, JSON.stringify({ token: "other", pid: process.pid, startedAt: "" }), { flag: "wx" }); const t = Date.now() + 2; while (Date.now() < t); fs.rmSync(${JSON.stringify(lock)}, { force: true }); } catch {} }`]);
		const ended = new Promise((r) => churn.on("exit", r));
		await new Promise((r) => setTimeout(r, 200));
		for (let i = 0; i < 40; i++) await (await reserveBudget(job(`j20261108000${String(i).padStart(2, "0")}ch`), planner(`c${i}`), m.store)).release();
		await ended;
	});

	test("across processes (#225): four crew processes that reserve at once never reserve together more than what is left", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		m.store.save(spent("j202611080000sp06", 7));
		const script = join(m.home, "reserve.ts");
		// All start at one signal (go). One that got a reservation holds it until all have tried, so every reservation is open at once,
		// however slow the machine. One with nothing left after the others says so at once (waitMs 0). The test reads amounts, not times.
		writeFileSync(script, `import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { reserveBudget } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "..", "src", "budget.ts")).href)};
import { Store } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "..", "src", "store.ts")).href)};
const [id, all] = [process.argv[2], Number(process.argv[3])];
const home = ${JSON.stringify(m.home)};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
writeFileSync(join(home, "ready-" + id), "");
while (!existsSync(join(home, "go"))) await sleep(2);
const job = { id, task: "x", repo: "/repo", branch: "b", status: "planning", round: 1, steps: [], costTotal: 0, costCap: 50, createdAt: "", updatedAt: "" };
try {
	const r = await reserveBudget(job, { role: "planner", round: 1, sessionId: id + "-planner-r1", model: "m", status: "running", startedAt: "", cost: 0 }, new Store(home), { waitMs: 0 });
	console.log(r.usd);
} catch (e) {
	console.log(/waited 0 min/.test(e.message) ? "waited" : e.message);
}
writeFileSync(join(home, "done-" + id), "");
for (const end = Date.now() + 90_000; readdirSync(home).filter((f) => f.startsWith("done-")).length < all && Date.now() < end; ) await sleep(20);
`);
		const ids = ["j202611080000pa01", "j202611080000pa02", "j202611080000pa03", "j202611080000pa04"];
		const runs = ids.map((id) => run(process.execPath, [script, id, String(ids.length)]));
		while (ids.some((id) => !existsSync(join(m.home, `ready-${id}`)))) await new Promise((r) => setTimeout(r, 10));
		writeFileSync(join(m.home, "go"), "");
		const got = (await Promise.all(runs)).map((o) => o.stdout.trim());
		assert.ok(got.every((u) => u === "waited" || /^\d+(\.\d+)?$/.test(u)), `each reserved or had nothing left, none failed on the lock: ${got.join(", ")}`);
		const total = got.filter((u) => u !== "waited").reduce((sum, u) => sum + Number(u), 0);
		assert.ok(total <= 3 + 1e-9, `the cap: together at most the $3 left, not $${total} (${got.join(", ")})`);
		assert.ok(total > 0, "and what was left was reserved");
		assert.deepEqual(openReservations(m.home), [], "their processes exited: their reservations are gone at once (pid), not after an hour");
		// Another process holds the lock (fresh): a reservation waits for it.
		const lock = join(m.store.dir, "spend-reservations.lock");
		writeFileSync(lock, JSON.stringify({ token: "other", pid: 1, startedAt: new Date().toISOString() }));
		let done = false;
		const waiting = run(process.execPath, [script, "j202611080000pa05", "1"]).then((o) => ((done = true), o));
		await new Promise((r) => setTimeout(r, 1500));
		assert.equal(done, false, "it waits while the lock is held");
		rmSync(lock);
		assert.equal((await waiting).stdout.trim(), "3");
	});

	test("#225: a holder that is slow but alive (7 s, past the old 5 s limit) is waited for while it beats, and the step gets its reservation", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		m.store.save(spent("j202611080000sp09", 7));
		const lock = join(m.store.dir, "spend-reservations.lock");
		// Another crew process holds the reservations lock through crew's own lock, with its heartbeat, for 7 s.
		const holder = execFile(process.execPath, ["--input-type=module", "-e", `import { withJobLock } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "..", "src", "job-lock.ts")).href)}; await withJobLock(${JSON.stringify(m.store.dir)}, "spend-reservations", () => new Promise((r) => setTimeout(r, 7000)));`]);
		const ended = new Promise((r) => holder.on("exit", r));
		while (!existsSync(lock)) await new Promise((r) => setTimeout(r, 10));
		const start = Date.now();
		const got = await reserveBudget(job("j202611080000aaaa"), planner("a"), m.store);
		assert.ok(Date.now() - start >= 5_000, "it waited past 5 s");
		assert.equal(got.usd, 3);
		await got.release();
		await ended;
	});

	test("#225: a lock whose heartbeat stopped (a crashed process) is taken over at once; a live one past the wait limit is a clear error", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		const lock = join(m.store.dir, "spend-reservations.lock");
		writeFileSync(lock, JSON.stringify({ token: "dead", pid: 1, startedAt: "2026-01-01T00:00:00Z" }));
		const old = new Date(Date.now() - 60_000);
		utimesSync(lock, old, old);
		const start = Date.now();
		const got = await reserveBudget(job("j202611080000aaaa"), planner("a"), m.store, { lockWaitMs: 5_000 });
		assert.ok(Date.now() - start < 5_000, "taken over, not waited for");
		assert.equal(got.usd, 10);
		await got.release();
		writeFileSync(lock, JSON.stringify({ token: "other", pid: 1, startedAt: new Date().toISOString() }));
		await assert.rejects(reserveBudget(job("j202611080000bbbb"), planner("b"), m.store, { lockWaitMs: 300 }), (e: Error) => e.message === `crew waited 0.3 s for the lock of crew's spending reservations (${lock}): another crew process (pid 1) holds it and keeps it fresh. Nothing was changed; try again when it is done.`);
		assert.deepEqual(openReservations(m.home), [], "nothing reserved");
		assert.equal(RESERVATIONS_LOCK_WAIT_MS, 60_000, "the limit: 60 s");
		rmSync(lock);
	});

	test("#225 review: a holder paused past 30 s, whose lock another crew process took over, writes nothing and says so (the fence)", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		const lock = join(m.store.dir, "spend-reservations.lock");
		const read = () => {
			try {
				return readFileSync(lock, "utf8");
			} catch {
				return ""; // being taken over right now
			}
		};
		let other: ReturnType<typeof spawn> | undefined;
		const e = await withJobLock(m.store.dir, "spend-reservations", async () => {
			// This process is paused: its heartbeat cannot run, the lock goes stale, and another crew process takes it over and holds it.
			const old = new Date(Date.now() - 60_000);
			utimesSync(lock, old, old);
			const mine = read();
			other = spawn(process.execPath, ["--input-type=module", "-e", `import { withJobLock } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "..", "src", "job-lock.ts")).href)}; await withJobLock(${JSON.stringify(m.store.dir)}, "spend-reservations", () => new Promise((r) => setTimeout(r, 3000)));`], { stdio: "ignore" });
			const pause = new Int32Array(new SharedArrayBuffer(4));
			for (const end = Date.now() + 20_000; (read() === mine || read() === "") && Date.now() < end; ) Atomics.wait(pause, 0, 0, 10); // blocks the event loop: no heartbeat
			assert.notEqual(read(), mine, "the other process took the lock over");
			// Then this process goes on and writes its reservation, still thinking it holds the lock.
			return reserveBudget(job("j202611080000aaaa"), planner("a"), m.store).then(() => undefined, (x: Error) => x);
		});
		assert.match(String(e), /^Error: crew lost the lock of crew's spending reservations \(.*spend-reservations\.lock\) while it was paused: another crew process took it over\. Nothing was reserved or released; try again\.$/);
		assert.equal(existsSync(reservationsFile(m.home)), false, "nothing written");
		assert.deepEqual(readdirSync(m.home).filter((f) => f.endsWith(".tmp")), [], "no temporary file left");
		if (other && other.exitCode === null) await new Promise((r) => other?.on("exit", r));
	});

	test("#225 review: a release that cannot take the lock marks the reservation released; others see it free at once, and the next holder removes it", async (t) => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		const lock = join(m.store.dir, "spend-reservations.lock");
		const a = await reserveBudget(job("j202611080000aaaa"), planner("a"), m.store, { lockWaitMs: 300 });
		assert.equal(a.usd, 10);
		writeFileSync(lock, JSON.stringify({ token: "other", pid: 1, startedAt: new Date().toISOString() })); // held past the wait limit
		const errors = t.mock.method(console, "error", () => undefined);
		await a.release();
		assert.match(String(errors.mock.calls[0]?.arguments[0]), /could not take the lock to release the spending reservation of a-planner-r1 .*marked released/);
		assert.deepEqual(openReservations(m.home), [], "released for every reader at once");
		assert.equal(remainingUsd(job("j202611080000bbbb"), m.store), 10, "another job's step is not held back");
		assert.match(readFileSync(reservationsFile(m.home), "utf8"), /aaaa/, "still in the file: no lock to write it");
		rmSync(lock);
		const b = await reserveBudget(job("j202611080000bbbb"), planner("b"), m.store);
		assert.equal(b.usd, 10);
		assert.deepEqual(JSON.parse(readFileSync(reservationsFile(m.home), "utf8")).map((r: { job: string }) => r.job), ["j202611080000bbbb"], "the next holder removed it");
		assert.deepEqual([existsSync(dropFile(m.home)), existsSync(`${dropFile(m.home)}.taken`)], [false, false], "and the marks");
		await b.release();
	});

	test("#225 review: a reject stops the wait for the reservations' lock, not only the wait for budget", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		const lock = join(m.store.dir, "spend-reservations.lock");
		writeFileSync(lock, JSON.stringify({ token: "other", pid: 1, startedAt: new Date().toISOString() }));
		const stop = new AbortController();
		const start = Date.now();
		const waiting = reserveBudget(job("j202611080000aaaa"), planner("a"), m.store, { signal: stop.signal, lockWaitMs: 10_000 });
		setTimeout(() => stop.abort(new Error("job j202611080000aaaa was rejected")), 200);
		await assert.rejects(waiting, /^Error: job j202611080000aaaa was rejected$/);
		assert.ok(Date.now() - start < 5_000, "at once, not after the lock's wait");
		assert.deepEqual(openReservations(m.home), [], "nothing reserved");
		rmSync(lock);
	});

	test("#225 review: the lock's wait limit is on a monotonic clock: a clock set back does not stretch it", async (t) => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		const lock = join(m.store.dir, "spend-reservations.lock");
		writeFileSync(lock, JSON.stringify({ token: "other", pid: 1, startedAt: new Date().toISOString() }));
		const setBack = Date.now() - 3600_000;
		t.mock.method(Date, "now", () => setBack); // the wall clock went back an hour and stands still
		const limit = new Promise((_, reject) => setTimeout(() => reject(new Error("still waiting after 5 s")), 5_000).unref());
		await assert.rejects(Promise.race([reserveBudget(job("j202611080000aaaa"), planner("a"), m.store, { lockWaitMs: 300 }), limit]), /^Error: crew waited 0\.3 s for the lock of crew's spending reservations/);
		t.mock.restoreAll();
		rmSync(lock);
	});

	test("#225 review: the wait-limit error does not name a holder when none holds the lock (a take that keeps failing)", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		const lock = join(m.store.dir, "spend-reservations.lock");
		writeFileSync(lock, JSON.stringify({ token: "dead", pid: 1, startedAt: "" }));
		const old = new Date(Date.now() - 60_000);
		utimesSync(lock, old, old);
		writeFileSync(`${lock}.takeover`, "other"); // another process is taking the stale lock over: this one cannot take it yet
		await assert.rejects(reserveBudget(job("j202611080000aaaa"), planner("a"), m.store, { lockWaitMs: 300 }), (e: Error) => e.message === `crew waited 0.3 s for the lock of crew's spending reservations (${lock}): no crew process holds it now, but it could not be taken. Nothing was changed; try again.`);
		rmSync(`${lock}.takeover`);
		rmSync(lock);
	});

	test("#225 review: a rename Windows refuses for a moment (EPERM, EACCES, EBUSY: the file is open elsewhere) is tried again", async (t) => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		const real = fs.renameSync;
		let refused = 0;
		t.mock.method(fs, "renameSync", (from: string, to: string) => {
			if (to === reservationsFile(m.home) && refused < 3) throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}'`), { code: ["EPERM", "EACCES", "EBUSY"][refused++] });
			return real(from, to);
		});
		syncBuiltinESMExports(); // budget.ts imports renameSync by name
		try {
			const got = await reserveBudget(job("j202611080000aaaa"), planner("a"), m.store);
			assert.equal(got.usd, 10);
			assert.equal(refused, 3);
			assert.deepEqual(openReservations(m.home).map((r) => r.job), ["j202611080000aaaa"]);
			await got.release();
		} finally {
			t.mock.restoreAll();
			syncBuiltinESMExports();
		}
	});

	test("crew stats shows the reservations next to the spend, in its line and its JSON", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		m.store.save(spent("j202611080000sp08", 8));
		writeFileSync(reservationsFile(m.home), JSON.stringify([{ job: "j202611080000aaaa", step: "s", usd: 2, at: new Date().toISOString(), pid: process.pid }]));
		const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
		const { CREW_ROLE: _role, ...env } = process.env;
		const line = await run(process.execPath, [cli, "stats"], { env: { ...env, CREW_HOME: m.home } });
		assert.match(line.stdout, /spending cap for all jobs: \$10, \$8\.00 spent in total \(and \$2\.00 reserved by Claude Code steps that run now\)/);
		const json = JSON.parse((await run(process.execPath, [cli, "stats", "--json"], { env: { ...env, CREW_HOME: m.home } })).stdout);
		assert.deepEqual([json.spend.spentUsd, json.spend.reservedUsd], [8, 2]);
	});

	test("a released reservation frees its amount; another job's counts, the job's own does not; one per job", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		m.store.save(spent("j202611080000sp07", 4));
		const a = job("j202611080000aaaa");
		const b = job("j202611080000bbbb");
		const ra = await reserveBudget(a, planner("a1"), m.store);
		assert.equal(ra.usd, 6);
		assert.equal(remainingUsd(a, m.store), 6, "its own reservation does not count against it");
		assert.equal(remainingUsd(b, m.store), 0);
		assert.equal(remainingUsd(b, m.store, new Date(), false), 6, "real spend only");
		await ra.release();
		assert.equal(remainingUsd(b, m.store), 6);
		const again = await reserveBudget(a, planner("a2"), m.store);
		await reserveBudget(a, planner("a3"), m.store);
		assert.deepEqual(openReservations(m.home).map((r) => r.step), ["a3-planner-r1"], "a job holds one reservation: a run of it that crashed left the other");
		await again.release();
	});

	test("a reservation of a process that is gone is dropped at once; an old one too (the backstop); a broken file stops with how to clear it; no cap: no file", async () => {
		const m = tinyCrew({}, { settings: { spendCapUsd: 10, spendWindow: "total" } });
		const b = job("j202611080000bbbb");
		const at = (ms: number) => new Date(Date.now() - ms).toISOString();
		const gone = spawnSync(process.execPath, ["-e", ""]).pid;
		writeFileSync(reservationsFile(m.home), JSON.stringify([
			{ job: "j202611080000dead", step: "s", usd: 7, at: at(RESERVATION_MAX_AGE_MS + 1000) },
			{ job: "j202611080000gone", step: "s", usd: 5, at: at(1000), pid: gone },
			{ job: "j202611080000live", step: "s", usd: 3, at: at(1000), pid: process.pid },
		]));
		assert.deepEqual(openReservations(m.home).map((r) => r.job), ["j202611080000live"]);
		assert.equal(remainingUsd(b, m.store), 7, "only the live one counts");
		writeFileSync(reservationsFile(m.home), "{ broken");
		assert.throws(() => remainingUsd(b, m.store), /cannot read its spending reservations .*Delete the file when no job runs/);
		writeFileSync(reservationsFile(m.home), JSON.stringify([{ job: "x", usd: 7, at: at(0), pid: "1" }]));
		assert.throws(() => reservedUsd(m.home), /are not a list of/);
		const free = tinyCrew({});
		assert.equal((await reserveBudget(b, step(0), free.store)).usd, 50);
		assert.equal(existsSync(reservationsFile(free.home)), false);
	});
});
