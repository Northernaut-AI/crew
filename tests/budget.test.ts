import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type BoardIssue, type GhBoard, runBoard, startIssue } from "../src/board.ts";
import { askCostCap, capHandedOver, capReached, checkCostCap, spendLine, spendReport, spentSince, storeCapReached, takeCostCap, windowStart } from "../src/budget.ts";
import { ciMain } from "../src/ci.ts";
import { deleteJob, refusedInStep } from "../src/cli.ts";
import { sendCostCap } from "../src/job-lock.ts";
import { MAX_SPEND_CAP_USD } from "../src/config.ts";
import { checkSettings, updateSettings } from "../src/settings.ts";
import type { Job, Step } from "../src/types.ts";
import { canChangeCap, capCopy, MAX_SPEND_CAP_USD as UI_MAX, spendNow, spendUpdate } from "../src/panel/ui/budget.js";
import { confirmCopy, nextHint } from "../src/panel/ui/render.js";
import { tinyCrew } from "./fake-crew.ts";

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

describe("a person changes a job's cost cap, also while it runs (#113)", () => {
	const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
	/** `crew resume <job> --cost-cap <usd>` as a person runs it, in another process, while this one runs the job. */
	const personSetsCap = async (home: string, id: string, usd: number, env: NodeJS.ProcessEnv = {}) => {
		const { CREW_ROLE: _role, ...base } = process.env;
		return run(process.execPath, [cli, "resume", id, "--cost-cap", String(usd)], { env: { ...base, CREW_HOME: home, ...env } });
	};

	test("raised mid-run: the running job takes it at its next check and goes past the old cap, with no second runner", async () => {
		let out = "";
		const m = tinyCrew({
			planner: ["P"], reviewer: ["Verdict: REQUEST CHANGES\n- [must] more", "Verdict: APPROVE"],
			worker: [async (req) => {
				out = (await personSetsCap(m.home, req.sessionId.split("-")[0], 10)).stdout;
				m.actions.commit("w1");
				return { text: "W", cost: 0.1 };
			}, "W2"],
		});
		const started = await m.crew.start("t", "/repo", { costCap: 0.25 });
		const job = await m.crew.approve(started.id);
		assert.match(out, /cost cap set to \$10: the process that runs this job takes it at its next check, with no restart/);
		assert.equal(job.status, "awaiting_push_approval", job.note);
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
			planner: ["P"], reviewer: ["Verdict: APPROVE"],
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
			planner: ["P"], reviewer: ["Verdict: APPROVE"],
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
		const m = tinyCrew({ planner: ["P"] });
		const job = await m.crew.start("t", "/repo");
		await assert.rejects(personSetsCap(m.home, job.id, 20, { CREW_ROLE: "worker" }), (e: Error & { stderr?: string }) => /crew resume is for a person, and this runs inside a crew worker step/.test(e.stderr ?? ""));
		assert.equal(m.store.load(job.id).costCap, 5);
		assert.ok(!existsSync(join(m.store.dir, `${job.id}.cap`)));
		assert.match(refusedInStep("resume", [job.id, "--cost-cap", "20"], { CREW_ROLE: "reviewer" }) ?? "", /for a person/);
	});

	test("a waiting job keeps waiting with its new cap; a cap sent earlier cannot undo it", async () => {
		const m = tinyCrew({ planner: ["P"] });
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
		const m = tinyCrew({ planner: ["P"] });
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
		assert.throws(() => checkCostCap({ ...base, id: "jover", status: "over_budget", resumeFrom: "working", costTotal: 6 } as Job, 6), /above the \$6\.00 already spent/);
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
		const m = tinyCrew({ planner: ["P"], worker: [(req) => (m.actions.commit("w1"), { text: "W", cost: 0.1 })], reviewer: ["Verdict: APPROVE"] });
		const over = await m.crew.approve((await m.crew.start("t", "/repo", { costCap: 0.05 })).id);
		assert.equal(over.status, "over_budget");
		sendCostCap(m.store.dir, over.id, 10);
		const job = await m.crew.resume(over.id);
		assert.equal(job.costCap, 10);
		assert.equal(job.status, "awaiting_push_approval", job.note);
		assert.ok(!existsSync(join(m.store.dir, `${over.id}.cap`)));
	});

	test("a reject never fails because of a sent cap that no longer fits; the cap is dropped with a warning", async () => {
		const m = tinyCrew({ planner: ["P"] });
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
		const m = tinyCrew({ planner: ["P"] });
		const waiting = await m.crew.start("t", "/repo");
		const job = await askCostCap(m.store, waiting.id, 8);
		assert.equal(job.costCap, 8);
		assert.equal(m.store.load(waiting.id).costCap, 8);
		assert.ok(!existsSync(join(m.store.dir, `${waiting.id}.cap`)));
		assert.equal(m.engine.calls.length, 1);
	});

	test("--cap-only (the panel): the run that held the job let go before the CLI ran; the cap is saved and no step runs", async () => {
		const m = tinyCrew({ planner: ["P"], worker: ["W"] });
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
		const { CREW_ROLE: _role, ...env } = process.env;
		await assert.rejects(run(process.execPath, [cli, "improve", "j202611060000spnt"], { env: { ...env, CREW_HOME: m.home } }), (e: Error & { stderr?: string }) => /no new job: crew's spending cap for all jobs is reached/.test(e.stderr ?? ""));
	});
});
