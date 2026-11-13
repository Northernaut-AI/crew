import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { Crew } from "../src/flow.ts";
import { goesOnBy, goOnWhileOff, MAX_GO_ONS, waitRow } from "../src/flow-go-on.ts";
import { Store } from "../src/store.ts";
import type { Actions, Engine, Job, StepRequest, StepResult } from "../src/types.ts";
import { FakeDocker } from "./fake-docker.ts";
import { PLAN6 } from "./fake-crew.ts";
import { tempDir } from "./helpers/temp.ts";

const root = tempDir("crew-go-on-");
let n = 0;
const homeWith = (settings: object): string => {
	const h = join(root, `h${n++}`);
	mkdirSync(h);
	writeFileSync(join(h, "settings.json"), JSON.stringify(settings));
	return h;
};

const NO = "Verdict: REQUEST CHANGES\n- [must] a.ts:1 - fix x";
const OK = "Verdict: APPROVE";

/** A local machine where each worker round leaves one change for crew to commit. */
function make(home: string, replies: Record<string, string[]>, files = ["a.ts"]) {
	const calls: StepRequest[] = [];
	const a = {
		branch: "", sha: "base", dirty: false, commits: 0, history: ["base"], pushed: [] as string[],
		async prepareBranch(_r: string, b: string) { a.branch = b; },
		async head() { return { branch: a.branch, sha: a.sha }; },
		async isAncestor(_r: string, o: string, nw: string) { return a.history.indexOf(o) >= 0 && a.history.indexOf(o) <= a.history.indexOf(nw); },
		async uncommitted() { return a.dirty ? ["a.ts"] : []; },
		async commitAll() {
			if (!a.dirty) return false;
			a.dirty = false;
			a.history.push(`c${++a.commits}`);
			a.sha = `c${a.commits}`;
			return true;
		},
		async changedFiles() { return []; },
		async diffChanges() { return files.map((path) => ({ path, status: "added" as const, removed: 0 })); },
		async remoteSha() { return a.pushed.at(-1); },
		async push(_r: string, _b: string, sha: string) { a.pushed.push(sha); },
		async findPr() { return undefined; },
		async createPr() { return "https://github.com/x/y/pull/1"; },
		async findIssue() { return undefined; },
		async createIssue() { return "https://github.com/x/y/issues/1"; },
	};
	const engine: Engine = {
		async runStep(req: StepRequest): Promise<StepResult> {
			calls.push(req);
			if (req.role === "worker") a.dirty = true;
			return { text: replies[req.role]?.shift() ?? "", cost: 0.1 };
		},
	};
	const crew = new Crew(new Store(home), engine, a as unknown as Actions, () => DEFAULTS, async () => ({ exitCode: 0, output: "ok" }), new FakeDocker());
	return { crew, a, calls };
}

describe("waits go on when their row is off (ADR 0036)", () => {
	test("reviewRounds on: the job waits after the last round; off: crew runs one more round, as approve does", async () => {
		const on = make(homeWith({ autoAnswer: false }), { planner: [PLAN6], worker: ["w", "w", "w", "w"], reviewer: [NO, NO, NO, OK] });
		const waits = await on.crew.approve((await on.crew.start("t", "/repo")).id);
		assert.equal(waits.status, "needs_human");
		assert.equal(waits.stopCause, "reviewRounds");

		const off = make(homeWith({ autoAnswer: false, askFor: { reviewRounds: false } }), { planner: [PLAN6], worker: ["w", "w", "w", "w"], reviewer: [NO, NO, NO, OK] });
		const job = await off.crew.approve((await off.crew.start("t", "/repo")).id);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "");
		assert.ok(job.answers?.some((x) => x.kind === "auto" && /reviewRounds is off/.test(x.text)), "the answer is in the job's log");
	});

	test("headless: a job with no skips plans, works, reviews and pushes with no person, and its push counts as unattended", async () => {
		const m = make(homeWith({ headless: true }), { planner: [PLAN6], worker: ["w"], reviewer: [OK] });
		const job = await m.crew.start("t", "/repo");
		assert.equal(job.status, "done", job.note ?? "");
		assert.deepEqual(m.a.pushed, ["c1"]);
		assert.equal(job.personApproved, undefined);
		assert.equal(job.autoPushed, true);
	});

	test("headless with a reviewer that never decides ends at the cost cap, not in a loop", async () => {
		const m = make(homeWith({ headless: true }), { planner: [PLAN6], worker: [], reviewer: [] });
		const job = await m.crew.start("t", "/repo", { costCap: 1 });
		assert.equal(job.status, "over_budget", job.note ?? "");
		assert.ok(m.calls.length <= 12, `${m.calls.length} steps`);
	});

	test("NEEDS HUMAN with its row off pushes only past the checks of an unattended APPROVE: a secret file still waits", async () => {
		const skip = { skipPlanApproval: true, skipPushApproval: true };
		const ok = make(homeWith({ askFor: { reviewerNeedsHuman: false } }), { planner: [PLAN6], worker: ["w"], reviewer: ["Verdict: NEEDS HUMAN"] });
		const pushed = await ok.crew.start("t", "/repo", skip);
		assert.equal(pushed.status, "done", pushed.note ?? "");
		assert.deepEqual(ok.a.pushed, ["c1"]);
		const secret = make(homeWith({ askFor: { reviewerNeedsHuman: false } }), { planner: [PLAN6], worker: ["w"], reviewer: ["Verdict: NEEDS HUMAN"] }, ["deploy/server.pem"]);
		const held = await secret.crew.start("t", "/repo", skip);
		assert.equal(held.status, "awaiting_push_approval");
		assert.match(held.note ?? "", /secret.*server\.pem/);
		assert.deepEqual(secret.a.pushed, [], "the secrets row is on: nothing pushed");
	});

	test(`a wait that comes back after each step ends the job after ${MAX_GO_ONS} go-ons (a model that costs nothing)`, async () => {
		const job = { id: "j202611130000abcd", task: "t", repo: "/r", branch: "b", status: "awaiting_plan_approval", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", note: "plan" } as unknown as Job;
		let failed = "";
		const out = await goOnWhileOff(job, {
			actions: {} as Actions, home: homeWith({ headless: true }), save: () => undefined,
			loop: async (j) => (j.steps.push({ role: "planner" } as Job["steps"][number]), Object.assign(j, { status: "awaiting_plan_approval", note: "plan" })),
			triaged: async (j) => j,
			fail: (j, note) => ((failed = note), Object.assign(j, { status: "failed" })),
			stopAsked: () => false,
		});
		assert.equal(out.status, "failed");
		assert.equal(out.steps.length, MAX_GO_ONS);
		assert.match(failed, new RegExp(`went on by itself ${MAX_GO_ONS} times`));
	});

	test("the same wait again with no new step ends the job failed", async () => {
		const job = { id: "j202611130000abcd", task: "t", repo: "/r", branch: "b", status: "awaiting_push_approval", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", note: "push held" } as Job;
		let failed = "";
		const out = await goOnWhileOff(job, {
			actions: {} as Actions, home: homeWith({ headless: true }), save: () => undefined,
			loop: async (j) => Object.assign(j, { status: "awaiting_push_approval", note: "push held" }),
			triaged: async (j) => j,
			fail: (j, note) => ((failed = note), Object.assign(j, { status: "failed" })),
			stopAsked: () => false,
		});
		assert.equal(out.status, "failed");
		assert.match(failed, /came back with no new step: push held/);
	});

	test("which row a wait is for; a CI job or a revert never goes on by itself", () => {
		const base = { id: "j", task: "t", repo: "/r", branch: "b", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "" };
		assert.equal(waitRow({ ...base, status: "needs_human", pendingCommands: [{ role: "worker", round: 1, command: "x", reason: "r" }] } as Job), "refusedCommands");
		assert.equal(waitRow({ ...base, status: "needs_human" } as Job), "other");
		assert.equal(waitRow({ ...base, status: "awaiting_push_approval" } as Job), undefined, "you asked for this push");
		const h = homeWith({ askFor: { other: false } });
		assert.equal(goesOnBy(h, { ...base, status: "needs_human" } as Job), "other");
		assert.equal(goesOnBy(h, { ...base, status: "awaiting_push_approval" } as Job), undefined);
		const all = homeWith({ headless: true });
		assert.equal(goesOnBy(all, { ...base, status: "needs_human", ci: {} } as unknown as Job), undefined);
		assert.equal(goesOnBy(all, { ...base, status: "needs_human", autoMerge: { phase: "end", revert: {} } } as unknown as Job), undefined);
		assert.equal(goesOnBy(all, { ...base, status: "done" } as Job), undefined);
	});
});
