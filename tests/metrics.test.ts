import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { personEvent, stopCause, stopEvent, TOUCH_CAUSES, type TouchCause } from "../src/job-events.ts";
import { formatMetrics, jobMetrics, outcomeMetrics } from "../src/metrics.ts";
import { statsMain } from "../src/stats-cli.ts";
import { CAUSE_LABELS, outcomesHtml, outcomeRows } from "../src/panel/ui/metrics.js";
import { Store } from "../src/store.ts";
import type { Job } from "../src/types.ts";
import { tinyCrew, PLAN6 } from "./fake-crew.ts";

const NOW = new Date("2026-11-08T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

function job(id: string, o: Partial<Job> = {}): Job {
	return { id, task: "t", repo: "/r/a", branch: "b", status: "done", round: 1, steps: [], events: [], costTotal: 1, costCap: 5, createdAt: daysAgo(1), updatedAt: daysAgo(1), ...o };
}

/** A job that stopped on `cause`'s status and note, and a person answered it. */
const touched = (o: Partial<Job>) => {
	const j = job("j", { status: "needs_human", ...o });
	stopEvent(j, NOW);
	personEvent(j, "approve", NOW);
	return j;
};

describe("person touches by cause (#177, ADR 0025)", () => {
	const cases: [TouchCause, Partial<Job>][] = [
		["plan", { status: "awaiting_plan_approval" }],
		["push", { status: "awaiting_push_approval", verdict: "APPROVE" }],
		["tier2", { status: "awaiting_push_approval", verdict: "NEEDS HUMAN" }],
		["tier2", { status: "proposal" }],
		["park", { pendingCommands: [{ command: "npm run x", reason: "Unchecked command", role: "worker", round: 1 }] }],
		["tests", { note: "`npm test` still fails after 2 fix rounds (exit 1)" }],
		["verdict", { note: "reviewer gave no verdict" }],
		["rounds", { note: "still REQUEST CHANGES after 3 rounds" }],
		["conflict", { syncMerge: { base: "main", sha: "abc", files: ["a.ts"] } }],
		["commit", { note: "worker made no new commits in round 2" }],
		["branch", { note: "worker left branch b (now on main)" }],
		["cap", { status: "over_budget" }],
		["failed", { status: "failed" }],
		["triage", { triage: "asks" }],
		["revert", { autoMerge: { phase: "end", since: "", polls: 0, pr: 7, merged: { sha: "c".repeat(40) }, revert: { failing: ["ci"] } }, note: "after crew merged PR #7, checks failed on its merge commit: merge or close it" }],
		["other", { note: "uncommitted changes after the review: a.ts" }],
	];
	for (const [cause, o] of cases) {
		test(`${cause}: ${JSON.stringify(o).slice(0, 60)}`, () => {
			assert.equal(stopCause({ status: "needs_human", ...o }), cause);
			assert.deepEqual(jobMetrics(touched(o)).touches, { [cause]: 1 });
		});
	}

	// `undo` is a person's act with no stop of its own (#221): tests/no-park.test.ts counts it.
	test("every cause is tested above", () => assert.deepEqual([...new Set(cases.map(([c]) => c))].sort(), TOUCH_CAUSES.filter((c) => c !== "undo").sort()));

	test("a stop is not a touch until a person answers it; a running job's resume is no touch", () => {
		const j = job("j", { status: "awaiting_plan_approval" });
		stopEvent(j, NOW);
		assert.equal(jobMetrics(j).touchTotal, 0);
		j.status = "working";
		personEvent(j, "resume", NOW); // a crash resume, or a list run's own
		stopEvent(j, NOW); // a running status is no stop
		assert.deepEqual(j.events?.map((e) => e.kind), ["stop"]);
	});

	test("not touches: a reject of a running job, a resume that runs nothing; a park keeps its cause through a deny (review B)", () => {
		const running = job("r", { status: "working" });
		personEvent(running, "reject", NOW);
		assert.deepEqual(running.events, []);
		const stuck = job("f", { status: "failed" });
		stopEvent(stuck, NOW);
		personEvent(stuck, "resume", NOW);
		assert.equal(jobMetrics(stuck).touchTotal, 0, "no resumeFrom: nothing runs");
		const over = job("o", { status: "over_budget", resumeFrom: "working", costTotal: 6, costCap: 5 });
		stopEvent(over, NOW);
		personEvent(over, "resume", NOW);
		assert.equal(jobMetrics(over).touchTotal, 0, "still over its cap");
		over.costCap = 10;
		personEvent(over, "resume", NOW);
		assert.deepEqual(jobMetrics(over).touches, { cap: 1 });
		const parked = job("p", { status: "needs_human", pendingCommands: [{ command: "x", reason: "r", role: "worker", round: 1 }] });
		stopEvent(parked, NOW);
		personEvent(parked, "reject", NOW); // a deny: the commands go, the job still waits
		delete parked.pendingCommands;
		parked.note = "a person denied 1 command: approve to go on";
		personEvent(parked, "approve", NOW);
		assert.deepEqual(jobMetrics(parked).touches, { park: 2 });
	});

	test("over 200 entries the oldest stops go first, never a touch (review B)", () => {
		const j = job("long", { status: "failed", resumeFrom: "working" });
		for (let i = 0; i < 150; i++) {
			stopEvent(j, NOW);
			personEvent(j, "resume", NOW);
		}
		assert.equal(j.events?.length, 200);
		assert.deepEqual(jobMetrics(j).touches, { failed: 150 });
	});

	test("a job saved before #177 has unknown touches, never zero; a few events now do not start its history", () => {
		const old = job("old", { events: undefined });
		stopEvent(old, NOW);
		personEvent(old, "approve", NOW);
		assert.equal(old.events, undefined);
		const m = jobMetrics(old);
		assert.equal(m.touches, undefined);
		assert.equal(m.parked, undefined);
		const t = outcomeMetrics([old, touched({ status: "awaiting_plan_approval" })], mkdtempSync(join(tmpdir(), "crew-m-")), { now: NOW }).all;
		assert.deepEqual([t.jobs, t.known, t.touchTotal, t.touchesPerJob], [2, 1, 1, 1]);
		assert.equal(outcomeMetrics([old], mkdtempSync(join(tmpdir(), "crew-m-")), { now: NOW }).all.touchesPerJob, undefined);
	});
});

describe("outcome metrics over a window", () => {
	const home = mkdtempSync(join(tmpdir(), "crew-m-"));
	appendFileSync(join(home, "decisions.jsonl"), `${JSON.stringify({ job: "rev", outcome: "reverted", time: daysAgo(1) })}\nnot json\n`);
	const parked = touched({ pendingCommands: [{ command: "x", reason: "r", role: "worker", round: 1 }] });
	parked.id = "parked";
	parked.status = "done";
	const jobs = [
		job("zero", { prUrl: "https://github.com/o/r/pull/1", answers: [{ kind: "auto", cause: "tests", round: 1, time: "", text: "", result: "worked" }, { kind: "auto", cause: "commit", round: 2, time: "", text: "", result: "failed" }] }),
		parked,
		job("rev", { repo: "/r/b", pushedSha: "abc", round: 3, checkpoints: [{ n: 1, ref: "r", sha: "s", head: "h", role: "worker", round: 2, asks: [], checked: true, time: "" }, { n: 2, ref: "r", sha: "s", head: "h", role: "worker", round: 3, asks: [], checked: true, restored: true, time: "" }] }),
		{ ...job("merged", { repo: "/w/x", baseRepo: "/r/b", prUrl: "https://github.com/o/r/pull/2", costTotal: 3 }), autoMerge: { merged: { sha: "m" } } } as Job, // #116's field, when that branch is in
		job("old", { createdAt: daysAgo(40) }),
	];

	test("each fact is counted; the window and the folder filter", () => {
		const m = outcomeMetrics(jobs, home, { now: NOW });
		assert.equal(m.days, 30);
		assert.deepEqual(m.jobs.map((j) => j.id), ["zero", "parked", "rev", "merged"]);
		const t = m.all;
		assert.deepEqual([t.known, t.touchTotal, t.touches.park, t.doneKnown, t.zeroTouchJobs, t.parkedJobs, t.parkRate], [4, 1, 1, 4, 3, 1, 0.25]);
		assert.deepEqual([t.rounds, t.auto, t.judge], [6, { worked: 1, failed: 1, open: 0 }, { worked: 1, failed: 1, open: 0 }]);
		assert.deepEqual([t.prsPushed, t.mergedByCrew, t.reverted, t.cost, t.costPerMergedPr], [3, 1, 1, 6, 6]);
		assert.deepEqual(Object.keys(m.byFolder), [resolve("/r/a"), resolve("/r/b")], "a worktree job counts in its main checkout, named as crew stores folders (never its lower-case key)");
		assert.equal(m.byFolder[resolve("/r/b")].jobs, 2);
		assert.equal(outcomeMetrics(jobs, home, { now: NOW, days: 60 }).all.jobs, 5);
		const b = outcomeMetrics(jobs, home, { now: NOW, folder: "/r/b/" });
		assert.deepEqual(b.jobs.map((j) => j.id), ["rev", "merged"]);
		assert.throws(() => outcomeMetrics(jobs, home, { days: 0 }), /--days/);
		assert.match(formatMetrics(m), /person touches: 1 \(park 1\), 0\.25 per job, 3 of 4 done jobs with none/);
		assert.ok(formatMetrics(m).includes(`${resolve("/r/b")}:\n`));
	});

	test("--folder through a symlink finds the folder's jobs (review B)", () => {
		const real = mkdtempSync(join(tmpdir(), "crew-real-"));
		const link = join(mkdtempSync(join(tmpdir(), "crew-link-")), "repo");
		symlinkSync(real, link, "junction"); // a folder link Windows makes with no admin right; elsewhere a plain symlink
		const m = outcomeMetrics([job("a", { repo: realpathSync(real) }), job("b", { repo: "/r/other" })], home, { now: NOW, folder: link });
		assert.deepEqual(m.jobs.map((j) => j.id), ["a"]);
	});

	test("crew stats --json has the step table, the spend and the outcomes; a bad flag is refused", () => {
		const store = new Store(home);
		for (const j of jobs) store.save(j);
		const out = JSON.parse(statsMain(["--json", "--days", "60", "--folder", "/r/a"], store, home, NOW)) as Record<string, unknown>;
		assert.deepEqual(Object.keys(out).sort(), ["byRole", "byStatus", "jobs", "outcomes", "spend", "totalCostUsd"]);
		const o = out.outcomes as { days: number; folder: string; all: { jobs: number }; byFolder: object; jobs: { id: string; touches?: object }[] };
		assert.deepEqual([o.days, o.folder, o.all.jobs], [60, resolve("/r/a"), 3]);
		assert.deepEqual(o.jobs.map((j) => j.id).sort(), ["old", "parked", "zero"]);
		assert.match(statsMain([], store, home, NOW), /outcomes of jobs created in the last 30 days/);
		assert.throws(() => statsMain(["--day", "3"], store, home), /unknown argument --day/);
		assert.throws(() => statsMain(["--days", "x"], store, home), /--days must be a whole number/);
	});
});

describe("the flow records stops and answers", () => {
	test("plan and push approvals are two touches; a no-verdict stop rejected is one more", async () => {
		const { crew, store } = tinyCrew({ planner: [PLAN6, PLAN6], worker: ["did it", "did it"], reviewer: ["Verdict: APPROVE", "no verdict here", "still none"] }, { settings: { autoAnswer: false } });
		const a = await crew.start("t", "/repo");
		await crew.approve(a.id);
		const done = await crew.approve(a.id);
		assert.equal(done.status, "done");
		assert.deepEqual(store.load(a.id).events?.map((e) => `${e.kind}:${e.cause}${e.act ? `:${e.act}` : ""}`), ["stop:plan", "person:plan:approve", "stop:push", "person:push:approve"]);
		const b = await crew.start("t2", "/repo");
		const stopped = await crew.approve(b.id);
		assert.equal(stopped.status, "needs_human", stopped.note);
		await crew.reject(b.id);
		assert.deepEqual(jobMetrics(store.load(b.id)).touches, { plan: 1, verdict: 1 });
	});

	test("a failed job's resume is a touch", async () => {
		const { crew, store } = tinyCrew({ planner: [() => Promise.reject(new Error("model down")), "PLAN"] }, { settings: { autoAnswer: false } });
		const j = await crew.start("t", "/repo");
		assert.equal(j.status, "failed");
		await crew.resume(j.id);
		assert.deepEqual(jobMetrics(store.load(j.id)).touches, { failed: 1 });
	});
});

describe("the System page's Outcomes card", () => {
	const evil = `/r/<img src=x onerror=alert(1)>`;
	const home = mkdtempSync(join(tmpdir(), "crew-m-"));
	const m = outcomeMetrics([touched({ status: "awaiting_plan_approval", repo: evil }), job("b", { repo: "/r/b", events: undefined })], home, { now: NOW });

	test("labels every cause, escapes folder names, folds each folder in a details the keyboard opens", () => {
		assert.deepEqual(Object.keys(CAUSE_LABELS).sort(), [...TOUCH_CAUSES].sort());
		const html = outcomesHtml(m);
		assert.doesNotMatch(html, /<img/);
		assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
		assert.match(html, /<section class="doc" aria-labelledby="outcomes-title"><h2 id="outcomes-title">Outcomes, last 30 days<\/h2>/);
		assert.equal(html.match(/<details><summary>/g)?.length, 2);
		assert.match(html, /<th scope="row">· Plan approval<\/th><td>1<\/td>/);
		assert.equal(outcomesHtml(undefined), "");
	});

	test("a total with no known job says unknown, never 0", () => {
		const rows = Object.fromEntries(outcomeRows(m.byFolder[resolve("/r/b")]));
		assert.deepEqual([rows["Person touches"], rows["Done with no touch"], rows["Park rate"], rows["Stopped at the round limit"]], ["unknown", "unknown", "unknown", "unknown"]);
		assert.match(rows.Jobs, /1 from before crew counted touches/);
	});

	test("the page loads it: screens.js renders it, the service worker caches it", () => {
		const ui = (f: string) => readFileSync(new URL(`../src/panel/ui/${f}`, import.meta.url), "utf8");
		assert.match(ui("screens.js"), /\$\{outcomesHtml\(s\.metrics\)\}/);
		assert.match(ui("sw.js"), /"\/metrics\.js"/);
		assert.match(ui("sw.js"), /crew-panel-v33/);
	});
});
