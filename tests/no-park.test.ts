import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { callsFile } from "../src/calls.ts";
import { deleteJob, shownAnswers } from "../src/cli.ts";
import { denyAndGo, denyId, undoDeny, workerAgain, workerSaysDone } from "../src/flow-auto.ts";
import { sendUndeny, takeUndenies } from "../src/job-lock.ts";
import { jobMetrics } from "../src/metrics.ts";
import { workerPrompt } from "../src/prompts.ts";
import type { Actions, Job, StepRequest, StepResult } from "../src/types.ts";
import { CHECK, CHECK2, DONE, fakePiRepo, makeJob, UNCHECKED } from "./fake-job.ts";

/** #221: a finished job never parks for a person over a read-only check (tests/fake-job.ts replays job j202611081954g293). */
if (process.env.CREW_TEST_NO_PI_REPO) process.env.CREW_PI_REPO = fakePiRepo(); // gate rules that load: with none, every command counts as an environment reader (#217)
const OK = "Verdict: APPROVE";
/** P of the review: 120 characters and more that two commands share, so their `blocked` lines are the same. */
const LONG = `git log --oneline -- ${"a".repeat(110)}`;

const m0 = tmpdir();
const denied = (job: Job) => (job.answers ?? []).filter((x) => x.cause === "deny");

describe("deny and continue (#221, ruling 1)", () => {
	test("job j202611081954g293 replayed: the work is committed, the check is denied, the review runs, no person is called", async () => {
		const m = makeJob({ rounds: [{ edit: true, asks: [UNCHECKED(CHECK)] }], start: { autoApprove: true } });
		const job = await m.run();
		assert.equal(job.status, "done", job.note ?? "(none)");
		assert.equal(m.workers().length, 1, "no second worker round");
		assert.deepEqual(job.deniedCommands, [CHECK]);
		assert.equal(job.pendingCommands, undefined);
		const [d] = denied(job);
		assert.equal(d.kind, "auto");
		assert.equal(d.command, CHECK);
		assert.match(d.text, /^denied without you: cd "\/c\/Users\/F K\/crew-smoke" && git status/);
		assert.match(d.text, new RegExp(`crew approve ${job.id} --asks ${denyId(CHECK)}`));
		assert.equal(d.result, "worked", "it reached its end without a person");
		const calls = readFileSync(callsFile(m.home), "utf8").split("\n").filter((l) => l.includes("denied without you"));
		assert.equal(calls.length, 1, "one summary entry per denied command");
		const reviewer = m.calls.find((c) => c.role === "reviewer")!.prompt;
		assert.match(reviewer, /Crew denied these exact commands without a person[\s\S]*tail -c 20 README.md/);
		assert.doesNotMatch(reviewer, /task was done/, "nothing the worker did not say: a round with a commit and no Task line gets it too");
		const metrics = jobMetrics(job);
		assert.equal(metrics.touchTotal, 0, "no person touch");
		assert.equal(metrics.parked, false);
		assert.deepEqual(metrics.auto, { worked: 1, failed: 0, open: 0 });
	});

	test("with a person approving the plan and the push, the check still parks nothing: the job waits only for its push", async () => {
		const m = makeJob({ rounds: [{ edit: true, asks: [UNCHECKED(CHECK), UNCHECKED(CHECK2)] }], start: {} });
		let job = await m.run();
		job = await m.crew.approve(job.id);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		assert.deepEqual(denied(job).map((d) => d.command), [CHECK, CHECK2]);
		assert.deepEqual(jobMetrics(job).touches, { plan: 1 }, "the plan, never the commands");
	});

	const parks: [string, Parameters<typeof makeJob>[0]][] = [
		["an outbound refusal in the round", { rounds: [{ edit: true, asks: [UNCHECKED(CHECK)], other: ["git push origin main"] }] }],
		["an environment reader", { rounds: [{ edit: true, asks: [UNCHECKED("printenv")] }] }],
		["a command Jev rated", { rounds: [{ edit: true, asks: [{ command: "git status", reason: "Jev: possibly destructive (40%)", jev: 0.4 }] }] }],
		["a crew command for a person", { rounds: [{ edit: true, asks: [UNCHECKED("crew precedents --remove abc")] }] }],
		["the worker saying not done", { rounds: [{ edit: true, asks: [UNCHECKED(CHECK)], text: "Half of it.\nTask: not done" }] }],
		["no commit, and the worker not saying done", { rounds: [{ asks: [UNCHECKED(CHECK)], text: "looked around" }] }],
		["an outbound refusal whose first 120 characters are an unchecked ask's (the review's case)", { rounds: [{ edit: true, asks: [UNCHECKED(`${LONG} && git status`)], other: [`${LONG} && git push origin HEAD:main`] }] }],
		["a refusal of no command (a file change the gate could not check) next to an unchecked ask", { rounds: [{ edit: true, asks: [UNCHECKED(CHECK)], unread: ["docs/x.md"] }] }],
		["the stop list on the diff", { rounds: [{ edit: true, asks: [UNCHECKED(CHECK)] }], files: ["README.md", ".env"] }],
		["autoAnswer off", { rounds: [{ edit: true, asks: [UNCHECKED(CHECK)] }], settings: { autoAnswer: false } }],
		["a board job (an issue: a stranger's text)", { rounds: [{ edit: true, asks: [UNCHECKED(CHECK)] }], start: { autoApprove: true, issue: 7 } }],
	];
	for (const [why, o] of parks)
		test(`each condition broken once still parks: ${why}`, async () => {
			const m = makeJob(o);
			let job = await m.run();
			if (job.status === "awaiting_plan_approval") job = await m.crew.approve(job.id); // a board job always waits for its plan
			assert.equal(job.status, "needs_human", `${why}: ${job.note}`);
			assert.ok(job.pendingCommands?.length, why);
			assert.equal(denied(job).length, 0, why);
			assert.equal(job.deniedCommands, undefined, why);
		});

	test("a reader the gate refuses before any grant parks as an environment reader, with no Approve offer (northernaut-pi 59840fb)", async () => {
		const job = await makeJob({ rounds: [{ edit: true, asks: [UNCHECKED("printenv")] }] }).run();
		assert.equal(job.status, "needs_human", job.note ?? "(none)");
		assert.deepEqual(job.pendingCommands?.map((p) => [p.command, p.why]), [["printenv", "environment reader"]]);
		assert.doesNotMatch(job.note ?? "", /Approve allows/);
	});

	test("review N4: a reader the gate leaves to a grant parks grantable, marked may print secrets, in the note", async () => {
		const job = await makeJob({ rounds: [{ edit: true, asks: [UNCHECKED("node -p process.env"), UNCHECKED("npm run lint")] }] }).run();
		assert.equal(job.status, "needs_human", job.note ?? "(none)");
		assert.deepEqual(job.pendingCommands?.map((p) => [p.command, p.secrets]), [["node -p process.env", true], ["npm run lint", undefined]]);
		assert.match(job.note ?? "", /These may print secrets: they read the environment, and approve lets them print what the step's environment holds[\s\S]*node -p process\.env/);
		assert.match(job.answers?.find((a) => a.kind === "judge")?.text ?? "", /node -p process\.env: (it reads the environment|.*runs no script)/, "the judge never grants it");
	});

	test("with no gate rules that load, every command counts as an environment reader: it parks (#217, fails closed)", async (t) => {
		const was = process.env.CREW_PI_REPO;
		process.env.CREW_PI_REPO = join(m0, "no-such-pi");
		t.after(() => void (process.env.CREW_PI_REPO = was));
		const job = await makeJob({ rounds: [{ edit: true, asks: [UNCHECKED(CHECK)] }] }).run();
		assert.equal(job.status, "needs_human", job.note ?? "(none)");
		assert.equal(denied(job).length, 0);
	});

	test("never for a CI job, a fix job (someone else's PR) or a board job; never past a Tier 2, crew-state or other refusal in the round", async () => {
		const m = makeJob({ rounds: [{ edit: true, asks: [UNCHECKED(CHECK)] }], settings: { autoAnswer: false } });
		const base = await m.run();
		assert.equal(base.status, "needs_human", "autoAnswer off: it parks");
		writeFileSync(join(m.home, "settings.json"), "{}"); // the layers on again
		const worker = base.steps.find((s) => s.role === "worker")!;
		const step = { ...worker, asks: [UNCHECKED(CHECK)], blocked: [CHECK], output: DONE };
		const ten = [UNCHECKED(CHECK), ...Array.from({ length: 9 }, (_, i) => UNCHECKED(`git log -${i}`))]; // MAX_ASKS: a refusal past them is not in the list
		const tryOn = (job: Job, st = step) => denyAndGo(m.a as unknown as Actions, m.home, { ...job, pendingCommands: base.pendingCommands }, st, base.steps[1]?.headAfter ?? "c1", true, () => {});
		for (const job of [{ ...base, ci: { tier2Globs: [] } }, { ...base, pushTo: "someone/fix" }, { ...base, issue: 9 }] as Job[]) assert.equal(await tryOn(job), false, JSON.stringify({ ci: !!job.ci, pushTo: job.pushTo, issue: job.issue }));
		for (const st of [{ ...step, tier2Blocked: ["risk-map.yml"] }, { ...step, crewStateBlocked: ["Read"] }, { ...step, ungrantable: [{ ...UNCHECKED("x"), why: "hidden character" as const }] }, { ...step, otherRefusals: 1 }, { ...step, asks: ten }])
			assert.equal(await tryOn(base, st), false, JSON.stringify(st));
		const local = { ...base, pendingCommands: base.pendingCommands } as Job;
		assert.equal(await denyAndGo(m.a as unknown as Actions, m.home, local, step, "c1", true, () => {}), true, "the same job, local, with only the unchecked check: denied");
		assert.equal(local.status, "reviewing");
	});

	test("once per job per command: a person's undo, sent while the job runs, lets the next step run it, and its next refusal parks", async () => {
		let sent = false;
		const undo = (req: StepRequest): StepResult => {
			if (!sent) sendUndeny(join(m.home, "jobs"), req.sessionId.replace(/-reviewer-r\d+$/, ""), denyId(CHECK));
			sent = true;
			return { text: "Verdict: REQUEST CHANGES\n- [must] one more line", cost: 0.1 };
		};
		const m = makeJob({ rounds: [{ edit: true, asks: [UNCHECKED(CHECK)] }, { edit: true, asks: [UNCHECKED(CHECK)] }], replies: { reviewer: [undo, OK] } });
		const job = await m.run();
		assert.match(m.workers()[1].prompt, /^(?![\s\S]*Crew denied these exact commands)/, "the second worker round is not told to leave it");
		assert.equal(job.status, "needs_human", job.note ?? "(none)");
		assert.deepEqual(job.pendingCommands?.map((p) => p.command), [CHECK], "it parks for a person: crew does not deny it again");
		assert.equal(denied(job).length, 1);
		assert.equal(denied(job)[0].result, "failed");
		assert.match(denied(job)[0].text, /undone by you$/);
	});

	test("the undo hand-off: two senders lose no id, a run of another process gets it with a note that says so, crew delete removes it", async () => {
		const m = makeJob({ rounds: [{ edit: true, asks: [UNCHECKED(CHECK)] }], start: { skipPlanApproval: true } });
		const job = await m.run();
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		sendUndeny(m.store.dir, job.id, "aaaaaaaaaaaa");
		sendUndeny(m.store.dir, job.id, "bbbbbbbbbbbb");
		assert.deepEqual(takeUndenies(m.store.dir, job.id), ["aaaaaaaaaaaa", "bbbbbbbbbbbb"]);
		assert.deepEqual(takeUndenies(m.store.dir, job.id), [], "taken once");
		writeFileSync(join(m.store.dir, `${job.id}.undeny.taken`), "cccccccccccc\nnot an id\n"); // a crash between the move and the read
		sendUndeny(m.store.dir, job.id, "dddddddddddd");
		assert.deepEqual(takeUndenies(m.store.dir, job.id), ["cccccccccccc", "dddddddddddd"], "a left .taken is read too; a bad line is dropped, the rest count");
		assert.equal(existsSync(join(m.store.dir, `${job.id}.undeny.taken`)), false);
		writeFileSync(join(m.store.dir, `${job.id}.undeny.taken`), "eeeeeeeeeeee\n");
		writeFileSync(join(m.store.dir, `${job.id}.lock`), JSON.stringify({ token: "other", pid: 4_000_000, startedAt: "" })); // another process runs it
		const sent = await m.crew.approve(job.id, undefined, denyId(CHECK));
		assert.match(sent.note ?? "", /the undo is sent: the process that runs this job takes it before its next step/);
		assert.deepEqual(m.store.load(job.id).deniedCommands, [CHECK], "not undone yet");
		assert.ok(existsSync(join(m.store.dir, `${job.id}.undeny`)));
		rmSync(join(m.store.dir, `${job.id}.lock`));
		sendUndeny(m.store.dir, job.id, denyId(CHECK)); // sent again, then the job is cancelled before any run takes it
		await m.crew.reject(job.id);
		await deleteJob(m.store, { removeWorktree: async () => {} }, job.id);
		assert.equal(existsSync(join(m.store.dir, `${job.id}.undeny`)), false, "crew delete removes it");
		assert.equal(existsSync(join(m.store.dir, `${job.id}.undeny.taken`)), false, "and one a crash left taken");
	});

	test("crew status keeps every open deny on screen, with its undo id, past the last 5 answers", () => {
		const deny = { kind: "auto" as const, cause: "deny" as const, command: "x", round: 1, time: "t", text: "denied without you: x" };
		const other = (n: number) => ({ kind: "auto" as const, cause: "verdict" as const, round: n, time: "t", text: `answer ${n}` });
		const answers = [deny, { ...deny, command: "y", text: "denied without you: y", result: "failed" as const }, ...[1, 2, 3, 4, 5, 6].map(other)];
		assert.deepEqual(shownAnswers({ answers }).map((a) => a.text), ["denied without you: x", "answer 2", "answer 3", "answer 4", "answer 5", "answer 6"]);
	});

	test("crew approve --asks <deny id> with no process running the job: undone at once, nothing approved", async () => {
		const m = makeJob({ rounds: [{ edit: true, asks: [UNCHECKED(CHECK)] }], start: { skipPlanApproval: true } });
		const waiting = await m.run();
		assert.equal(waiting.status, "awaiting_push_approval", waiting.note ?? "(none)");
		const job = await m.crew.approve(waiting.id, undefined, denyId(CHECK));
		assert.equal(job.status, "awaiting_push_approval", "no push: the undo approves nothing");
		assert.deepEqual(jobMetrics(job).touches, { undo: 1 }, "the undo is a person touch of its own cause");
		assert.deepEqual(job.deniedCommands, []);
		assert.equal(denied(job)[0].result, "failed");
		assert.equal(undoDeny(job, denyId(CHECK)), false, "once");
		await assert.rejects(m.crew.approve(waiting.id, undefined, "0123456789ab"), /changed since you looked/, "any other hash is the asks check, as before");
		const pushed = await m.crew.approve(waiting.id);
		assert.deepEqual(jobMetrics(pushed).touches, { undo: 1, push: 1 }, "and the push approve after it is one push touch");
	});
});

describe("the no-commit answer (#221, ruling 2)", () => {
	test("no new commit, the branch has the job's commits, the worker says done: the review is next, not another worker round", async () => {
		// Round 1 parks on a check a person approves with --once (CHECK has `$`-free quotes, but Jev rated it); round 2 finds the work done.
		const m = makeJob({ rounds: [{ edit: true, asks: [{ command: CHECK, reason: "Jev: possibly destructive (40%)", jev: 0.4 }] }, { text: "README.md already ends with the line.\nTask: done" }] }); // the push is asked: with both approvals skipped, skip mode would deny round 1's command (ADR 0034)
		let job = await m.run();
		assert.equal(job.status, "needs_human", job.note ?? "(none)");
		job = await m.crew.approve(job.id, undefined, undefined, undefined, false, true);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		assert.equal(m.workers().length, 2, "no third worker round");
		assert.match(job.answers?.find((x) => x.cause === "done")?.text ?? "", /made no commit in round 2 and said the task is done/);
	});

	test("the issue's round 3: no new commit, a check refused as unchecked, the worker says done: denied, and the review is next", async () => {
		const m = makeJob({ rounds: [{ edit: true, asks: [{ command: CHECK, reason: "Jev: possibly destructive (40%)", jev: 0.4 }] }, { asks: [UNCHECKED(CHECK2)], text: "Already there.\nTask: done" }] }); // the push is asked, as above
		let job = await m.run();
		job = await m.crew.approve(job.id, undefined, undefined, undefined, false, true);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		assert.equal(m.workers().length, 2);
		assert.deepEqual(denied(job).map((d) => d.command), [CHECK2]);
		assert.match(denied(job)[0].text, /the worker said the task is done/);
	});

	test("no new commit and nothing on the branch: the one retry, as before, then a person", async () => {
		const m = makeJob({ rounds: [{ text: "Task: done" }, { text: "Task: done" }], files: [] });
		const job = await m.run();
		assert.equal(m.workers().length, 2, "the one retry");
		assert.equal(job.status, "needs_human");
		assert.match(job.note ?? "", /made no new commits/);
		assert.equal(job.answers?.some((x) => x.cause === "done"), false);
	});

	test("no new commit, the branch has work, the worker does not say done: the one retry, as before", async () => {
		const m = makeJob({ rounds: [{ edit: true, asks: [{ command: CHECK, reason: "Jev: possibly destructive (40%)", jev: 0.4 }] }, { text: "nothing changed" }, { text: "still nothing" }] });
		let job = await m.run();
		job = await m.crew.approve(job.id, undefined, undefined, undefined, false, true);
		assert.equal(m.workers().length, 3, "round 2, then the one retry");
		assert.equal(job.status, "needs_human");
	});

	test("a commit the reviewer already sent back is no reason for the review again: the one retry, as before", async () => {
		const back = "Verdict: REQUEST CHANGES\n- [must] one more line";
		const m = makeJob({ rounds: [{ edit: true }, { text: "It is fine as it is.\nTask: done" }, { text: "Task: done" }], replies: { reviewer: [back, back, back] } });
		const job = await m.run();
		assert.equal(m.calls.filter((c) => c.role === "reviewer").length, 1, "the same commit is not reviewed twice");
		assert.equal(m.workers().length, 3, "round 2, then the one retry");
		assert.equal(job.status, "needs_human");
	});

	test("a test-fix round with no commit is no reason for the review: the one retry, as before", async () => {
		const m = makeJob({ rounds: [{ edit: true }], settings: {} });
		const job = await m.run();
		const worker = { ...job.steps.find((s) => s.role === "worker")!, round: 2, output: "Nothing to fix.\nTask: done" };
		const failing = { ...job, status: "working", round: 2, testCommand: "npm test", runTests: true, testsBefore: 0, tested: { sha: "c1", exitCode: 1, output: "boom" }, steps: [...job.steps.filter((s) => s.role !== "reviewer"), worker], answers: [] } as unknown as Job; // no review of c1 yet
		assert.equal(await workerAgain(m.a as unknown as Actions, m.home, failing, worker, "no commits", "c1", false, () => {}), true);
		assert.equal(failing.status, "working", "the worker again, not the review");
		assert.deepEqual(failing.answers?.map((a) => a.cause), ["commit"]);
		const passing = { ...failing, tested: { sha: "c1", exitCode: 0, output: "" }, answers: [], autoTried: [] } as unknown as Job;
		assert.equal(await workerAgain(m.a as unknown as Actions, m.home, passing, worker, "no commits", "c1", false, () => {}), true);
		assert.equal(passing.status, "reviewing", "with the tests passing, the review");
	});

	test("a fix job: the PR author's commits since the merged base are not its work, so no review for a no-commit 'done'", async () => {
		const m = makeJob({ rounds: [{ edit: true }] });
		const job = await m.run();
		const worker = { ...job.steps.find((s) => s.role === "worker")!, round: 2, headBefore: "c1", output: "Task: done" };
		const fix = { ...job, status: "working", round: 2, pushTo: "someone/fix", syncedSha: "base", steps: [worker], answers: [] } as unknown as Job;
		assert.equal(await workerAgain(m.a as unknown as Actions, m.home, fix, worker, "no commits", "c1", false, () => {}), true);
		assert.equal(fix.status, "working", "the one retry");
		const local = { ...fix, pushTo: undefined, status: "working", answers: [], autoTried: [] } as unknown as Job;
		assert.equal(await workerAgain(m.a as unknown as Actions, m.home, local, worker, "no commits", "c1", false, () => {}), true);
		assert.equal(local.status, "reviewing", "a local job's merged base counts: its own work since it");
	});

	test("the worker's word: the last Task line, also in markdown", () => {
		assert.equal(workerSaysDone("x\n**Task: done**"), true);
		assert.equal(workerSaysDone("Task: done\n\nTask: not done."), false);
		assert.equal(workerSaysDone("The log said:\n```\nTask: done\n```\nI fixed half."), undefined, "a Task line in quoted output is no word");
		assert.equal(workerSaysDone("```\nTask: done\n```"), undefined, "nor the last line of a fence");
		assert.equal(workerSaysDone("Task:\ndone"), undefined, "one line only");
		assert.equal(workerSaysDone("Done.\nTask: done\n\n```crew-issues\n- [bug] x: y\n```"), true, "the crew-issues block after it is left out");
		assert.equal(workerSaysDone("The task is done."), undefined, "prose is no word");
		assert.equal(workerSaysDone(undefined), undefined);
		const job = { id: "j1", round: 1, branch: "b", repo: "/r", steps: [] } as unknown as Job;
		assert.match(workerPrompt(job, "plan"), /last line of your report: `Task: done`/);
	});
});
