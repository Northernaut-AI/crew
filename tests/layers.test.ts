import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { DEFAULT_SUMMARY_MINUTES, filedCall, recordCall, summaryLines, summaryReport, waitingCall } from "../src/calls.ts";
import { startPanel } from "../src/panel/server.ts";
import { MAX_SUMMARY_MINUTES } from "../src/settings.ts";
import { parkedConfirm } from "../src/panel/ui/asks.js";
import { answersHtml, DEFAULT_SUMMARY_MINUTES as UI_DEFAULT_SUMMARY, grantScope, layersSection, MAX_SUMMARY_MINUTES as UI_MAX_SUMMARY, precedentsSection, summaryHtml, summaryUpdate } from "../src/panel/ui/layers.js";
import { DEFAULTS, type CrewConfig } from "../src/config.ts";
import { decisionsFile, keepable, listPrecedents, markReverted, precedentsFor, recordDecisions, removePrecedent } from "../src/decisions.ts";
import { gateDecision } from "../src/engines/durable-gate.ts";
import { baseAgain } from "../src/flow-auto.ts";
import { JUDGE_MAX_JEV, judgeAnswer, judgeModel, judgeRefusal } from "../src/flow-judge.ts";
import { Crew } from "../src/flow.ts";
import { checkoutBranch, restoreCheckpoint, saveCheckpoint } from "../src/git-checkpoint.ts";
import { commandStop } from "../src/list-stops.ts";
import { higherLevel, stepModel } from "../src/review-model.ts";
import { Store } from "../src/store.ts";
import type { Actions, CommandAsk, Engine, Job, StepRequest, StepResult } from "../src/types.ts";
import * as rules from "./fixtures/gate-rules.ts";

/** The layers before a person (#208, #180, #179, #181, ADR 0023): precedents, the judge, automatic first answers, the reviewer's model. */

const OK = "Verdict: APPROVE";
const JEV_DOWN = (command: string): CommandAsk => ({ command, reason: "Unchecked command (Jev unavailable)", jev: "unavailable" });
const JEV = (command: string, p: number): CommandAsk => ({ command, reason: `Jev: possibly destructive (${Math.round(p * 100)}%)`, jev: p });
const GRANT = '{"decision": "grant", "reason": "the plan needs a build"}';

type Reply = string | ((req: StepRequest) => StepResult | Promise<StepResult>);

/**
 * A local job with its own crew home (`settings`: settings.json). Each role answers from a queue, and a worker step commits; the judge's
 * calls (session `-judge-`) answer from `judge`. `asks`: what the gate refused in each step of a role. The actions log the checkpoint calls.
 */
function make(o: { replies: Record<string, Reply[]>; asks?: Record<string, (CommandAsk[] | undefined)[]>; judge?: Reply[]; settings?: object; home?: string; cfg?: CrewConfig; tests?: number[]; repoCommands?: string[] }) {
	const home = o.home ?? mkdtempSync(join(tmpdir(), "crew-layers-"));
	if (o.settings) writeFileSync(join(home, "settings.json"), JSON.stringify(o.settings));
	const log: string[] = [];
	const calls: StepRequest[] = [];
	const a = {
		branch: "", sha: "base", dirty: false, commits: 0, history: ["base"], leave: [] as boolean[], refs: new Map<string, string>(),
		async prepareBranch(_r: string, b: string) { a.branch = b; },
		async prepareWorktree(_r: string, b: string) { a.branch = b; return "/wt"; },
		async removeWorktree() {},
		async head() { return { branch: a.branch, sha: a.sha }; },
		async isAncestor(_r: string, x: string, y: string) { return a.history.indexOf(x) >= 0 && a.history.indexOf(x) <= a.history.indexOf(y); },
		async uncommitted() { return a.dirty ? ["a.ts"] : []; },
		async commitAll() {
			if (!a.dirty) return false;
			a.dirty = false;
			a.history.push((a.sha = `c${++a.commits}`));
			return true;
		},
		async changedFiles() { return ["src/a.ts"]; },
		async remoteSha() { return undefined; },
		async push() {},
		async findPr() { return undefined; },
		async createPr() { return "https://github.com/x/y/pull/1"; },
		async findIssue() { return undefined; },
		async createIssue() { return "https://github.com/x/y/issues/1"; },
		async checkpoint(_r: string, ref: string) {
			log.push(`checkpoint ${ref}`);
			a.refs.set(ref, `k${a.refs.size + 1}`);
			return a.refs.get(ref)!;
		},
		async restoreCheckpoint(_r: string, sha: string, head: string) {
			log.push(`restore ${sha} ${head}`);
			a.history.push((a.sha = head));
		},
		async checkout(_r: string, b: string) {
			log.push(`checkout ${b}`);
			if (b === "missing") throw new Error("no such branch");
			a.branch = b;
		},
		async diffSummary() { return " src/a.ts | 1 +\n\n+x"; },
	};
	const engine: Engine = {
		async runStep(req: StepRequest): Promise<StepResult> {
			calls.push(req);
			if (req.sessionId.includes("-judge-")) {
				log.push("judge");
				const next = o.judge?.shift() ?? GRANT;
				return typeof next === "function" ? next(req) : { text: next, cost: 0.05 };
			}
			log.push(req.role);
			const next = o.replies[req.role]?.shift() ?? "";
			if (typeof next === "function") return next(req);
			if (req.role === "worker") {
				a.dirty = true;
				if (a.leave.shift()) a.branch = "other";
			}
			const refused = o.asks?.[req.role]?.shift();
			return { text: next, cost: 0.1, ...(refused?.length ? { asks: refused.filter((x) => !x.why) } : {}) };
		},
	};
	const tests = o.tests ?? [];
	const store = new Store(home);
	const crew = new Crew(store, engine, a as unknown as Actions, () => o.cfg ?? DEFAULTS, async () => ({ exitCode: tests.length ? tests.shift()! : 0, output: "boom" }));
	const of = (role: string) => calls.filter((c) => c.role === role && !c.sessionId.includes("-judge-"));
	const judgeCalls = () => calls.filter((c) => c.sessionId.includes("-judge-"));
	return { crew, store, calls, of, judgeCalls, a, home, log };
}

/** A job that ran to its first worker park: `asks` are the worker's refused commands. */
async function parkedOn(asks: CommandAsk[], o: Partial<Parameters<typeof make>[0]> = {}) {
	const m = make({ replies: { planner: ["P"], worker: ["w1", "w2", "w3"], reviewer: [OK, OK] }, asks: { worker: [asks] }, ...o });
	const job = await m.crew.approve((await m.crew.start("t", "/repo")).id);
	return { ...m, job };
}

describe("layer 1: precedents from the person's answers (#180, #208)", () => {
	test("a person's grant is reused in a later job of the same repo, as an exact grant, and not in another repo", async () => {
		const home = mkdtempSync(join(tmpdir(), "crew-prec-"));
		const first = await parkedOn([JEV_DOWN("npm run build")], { home, settings: { autoAnswer: false } });
		assert.equal(first.job.status, "needs_human");
		await first.crew.approve(first.job.id); // the person grants: this repo from now on (the default)
		assert.deepEqual(listPrecedents(home).map((p) => [p.repo, p.command, p.decision, p.by]), [["/repo", "npm run build", "granted", "person"]]);
		writeFileSync(join(home, "settings.json"), "{}"); // the layers on (the default)
		const second = make({ home, replies: { planner: ["P"], worker: ["w"], reviewer: [OK] } });
		const job = await second.crew.approve((await second.crew.start("t2", "/repo")).id);
		assert.deepEqual(second.of("worker")[0].grantedCommands, ["npm run build"], "through CREW_GRANTED_COMMANDS");
		assert.deepEqual(job.steps.find((s) => s.role === "worker")?.precedents, ["npm run build"], "the step keeps what it was allowed");
		assert.equal(job.status, "awaiting_push_approval");
		const other = make({ home, replies: { planner: ["P"], worker: ["w"], reviewer: [OK] } });
		await other.crew.approve((await other.crew.start("t3", "/other")).id);
		assert.equal(other.of("worker")[0].grantedCommands, undefined, "another repo has its own precedents");
	});

	test("only this job (--once): the grant is not kept for later jobs", async () => {
		const p = await parkedOn([JEV_DOWN("npm run build")], { settings: { autoAnswer: false } });
		await p.crew.approve(p.job.id, undefined, undefined, undefined, false, true);
		assert.deepEqual(listPrecedents(p.home), []);
	});

	test("a command the person rejected is refused without asking in a later job, and the job says so", async () => {
		const home = mkdtempSync(join(tmpdir(), "crew-prec-"));
		const first = await parkedOn([JEV_DOWN("make deploy-local")], { home, settings: { autoAnswer: false } });
		await first.crew.reject(first.job.id, "not here", true);
		assert.deepEqual(listPrecedents(home).map((p) => [p.command, p.decision]), [["make deploy-local", "rejected"]]);
		writeFileSync(join(home, "settings.json"), "{}");
		const second = await parkedOn([JEV_DOWN("make deploy-local")], { home });
		assert.equal(second.job.status, "awaiting_push_approval", "no park: the person said no before");
		assert.ok(second.job.deniedCommands?.includes("make deploy-local"), "later prompts are told not to run it");
		assert.ok(second.job.answers?.some((x) => x.kind === "precedent" && x.text === "rejected before by you: make deploy-local"));
		assert.equal(second.judgeCalls().length, 0, "never the judge");
	});

	test("Remove: the precedent is not used again; a person can grant it by hand, which replaces a reject", () => {
		const home = mkdtempSync(join(tmpdir(), "crew-prec-"));
		const job = { id: "j1", repo: "/r" };
		recordDecisions(home, job, ["npm run build"], "granted", "person");
		recordDecisions(home, job, ["make x"], "rejected", "person");
		assert.deepEqual(precedentsFor(home, job), { granted: ["npm run build"], rejected: ["make x"] });
		assert.equal(removePrecedent(home, "/r", "npm run build"), true);
		assert.equal(removePrecedent(home, "/r", "npm run build"), false, "nothing left to remove");
		assert.deepEqual(precedentsFor(home, job), { granted: [], rejected: ["make x"] });
		recordDecisions(home, { id: "j2", repo: "/r" }, ["make x"], "granted", "person");
		assert.deepEqual(precedentsFor(home, job), { granted: ["make x"], rejected: [] }, "the person's latest answer");
		assert.ok(readFileSync(decisionsFile(home), "utf8").split("\n").filter(Boolean).every((l) => JSON.parse(l)), "one JSON line each, appended");
	});

	test("a precedent from a job that was later reverted is not used; a judge's grant is never one", () => {
		const home = mkdtempSync(join(tmpdir(), "crew-prec-"));
		recordDecisions(home, { id: "j1", repo: "/r" }, ["npm run build"], "granted", "person");
		recordDecisions(home, { id: "j2", repo: "/r" }, ["npm run lint"], "granted", "judge");
		assert.deepEqual(precedentsFor(home, { repo: "/r" }).granted, ["npm run build"]);
		markReverted(home, "j1");
		assert.deepEqual(precedentsFor(home, { repo: "/r" }).granted, []);
		assert.equal(listPrecedents(home)[0].outcome, "reverted", "the panel shows why");
	});

	test("the grant rules hold: no secret, no person-only crew command, no hidden character; an environment reader is never reused", () => {
		const home = mkdtempSync(join(tmpdir(), "crew-prec-"));
		for (const c of ["curl -H 'Authorization: Bearer abcdefghijklmnop' x", "API_KEY=abc123 npm test", "crew approve j1", "node src/cli.ts merge --pr 1", "npm​ test", `echo ${"a".repeat(2001)}`]) assert.equal(keepable(c), false, c);
		recordDecisions(home, { id: "j1", repo: "/r" }, ["API_KEY=abc123 npm test", "printenv", "npm test"], "granted", "person");
		assert.deepEqual(listPrecedents(home).map((p) => p.command), ["printenv", "npm test"], "a secret is never written");
		assert.deepEqual(precedentsFor(home, { repo: "/r" }).granted, ["npm test"], "printenv reads the environment");
		recordDecisions(home, { id: "c", repo: "/r", ci: { tests: {} } as Job["ci"] }, ["npm run x"], "granted", "person");
		assert.equal(listPrecedents(home).length, 2, "a CI job has no person");
	});

	test("the gate still refuses an outbound, dangerous or Tier 2 command that has a precedent", () => {
		const cwd = mkdtempSync(join(tmpdir(), "crew-prec-gate-"));
		const granted = ["git push origin main", "rm -rf /", "npm test > package.json", "npm test"];
		const decide = (command: string) => gateDecision({ tool: "bash", command, cwd, role: "worker", grantedCommands: granted, input: { command } }, rules);
		assert.match(decide("git push origin main")?.reason ?? "", /may not send work outside/);
		assert.match(decide("rm -rf /")?.reason ?? "", /^Dangerous command/);
		assert.match(decide("npm test > package.json")?.reason ?? "", /Tier 2/);
		assert.equal(decide("npm test"), undefined, "the plain grant runs");
	});
});

describe("layer 2: the judge (#208)", () => {
	test("grants a safe command: a checkpoint first, then the same step again with exactly it allowed; recorded as the judge's, never a precedent", async () => {
		const p = await parkedOn([JEV("npm run build", 0.4)]);
		assert.equal(p.job.status, "awaiting_push_approval", p.job.note);
		assert.deepEqual(p.log, ["planner", "worker", "judge", "checkpoint refs/crew/checkpoints/" + p.job.id + "/1", "worker", "reviewer"], "the checkpoint ref exists before the resumed step runs");
		assert.deepEqual(p.of("worker")[1].grantedCommands, ["npm run build"]);
		assert.deepEqual(p.judgeCalls()[0].tools, [], "one model call: no tools");
		assert.equal(p.judgeCalls()[0].model, DEFAULTS.models.reviewer, "the reviewer's model differs from the worker's");
		const worker1 = p.job.steps.find((s) => s.role === "worker" && s.round === 1)!;
		assert.equal(worker1.judge?.decision, "grant");
		assert.equal(p.job.checkpoints?.[0].ref, `refs/crew/checkpoints/${p.job.id}/1`);
		assert.match(p.job.answers?.find((x) => x.kind === "judge")?.text ?? "", /granted npm run build .*Checkpoint refs\/crew\/checkpoints/);
		assert.deepEqual(listPrecedents(p.home), [], "only a person's grant is a precedent");
		assert.match(readFileSync(decisionsFile(p.home), "utf8"), /"by":"judge"/);
	});

	test("the judge's cost counts toward the job and the step", async () => {
		const p = await parkedOn([JEV("npm run build", 0.4)]);
		const w1 = p.job.steps.find((s) => s.role === "worker" && s.round === 1)!;
		assert.equal(w1.judge?.cost, 0.05);
		assert.equal(Number(w1.cost.toFixed(2)), 0.15, "the worker's 0.10 and the judge's 0.05");
		assert.equal(Number(p.job.costTotal.toFixed(2)), Number(p.job.steps.reduce((n, s) => n + s.cost, 0).toFixed(2)), "the spending cap counts step costs");
	});

	test("may not grant: a stop-list command, a Jev rating at or above the high cut, an unrated command that is not a repo script; the judge is not called", async () => {
		for (const ask of [JEV("rm -rf dist", 0.1), JEV("npm run build", JUDGE_MAX_JEV), JEV_DOWN("make all"), JEV("cat .env.local", 0.1), JEV("npm install left-pad", 0.1), JEV("npx prisma migrate dev", 0.1), JEV("printenv", 0.1)]) {
			const p = await parkedOn([ask]);
			assert.equal(p.job.status, "needs_human", ask.command);
			assert.equal(p.judgeCalls().length, 0, ask.command);
			assert.match(p.job.answers?.at(-1)?.text ?? "", /the judge may not grant/, ask.command);
		}
	});

	test("with Jev unavailable it may grant only the repo's own build, test or lint command", async () => {
		const p = make({ replies: { planner: ["P"], worker: ["w1", "w2"], reviewer: [OK] }, asks: { worker: [[JEV_DOWN("npm run lint")]] } });
		const started = await p.crew.start("t", "/repo");
		p.store.save({ ...p.store.load(started.id), repoCommands: ["npm run lint"] });
		const job = await p.crew.approve(started.id);
		assert.equal(job.status, "awaiting_push_approval");
		assert.equal(p.judgeCalls().length, 1);
		assert.equal(judgeRefusal({ ...job, repoCommands: [] }, JEV_DOWN("npm run lint"), p.home), "Jev gave no rating, and it is not one of the repo's own build, test or lint commands");
	});

	test("a layer 0 refusal never reaches the judge: a Tier 2 change stops the round, a dangerous command is no ask", async () => {
		const p = make({ replies: { planner: ["P"], worker: [() => ({ text: "w", cost: 0.1, tier2Blocked: ["package.json"], blocked: ["rm -rf /"] })] } });
		const job = await p.crew.approve((await p.crew.start("t", "/repo")).id);
		assert.equal(job.status, "needs_human");
		assert.match(job.note ?? "", /Tier 2/);
		assert.equal(p.judgeCalls().length, 0);
	});

	test("an error, a timeout or a malformed answer parks the job as before, and the cost of the failed call counts", async () => {
		const answers: Reply[] = [
			() => { throw Object.assign(new Error("pi exited 1: 529 overloaded"), { cost: 0.02 }); },
			() => { throw new Error("reviewer step timed out after 2 min"); },
			"I think it is fine",
			'{"decision": "yes", "reason": "x"}',
			'{"decision": "grant", "reason": "x", "also": 1}',
			'{"decision": "ask", "reason": "it may touch other repos"}',
		];
		for (const answer of answers) {
			const p = await parkedOn([JEV("npm run build", 0.4)], { judge: [answer] });
			assert.equal(p.job.status, "needs_human", String(answer));
			assert.deepEqual(p.job.pendingCommands?.map((c) => c.command), ["npm run build"]);
			assert.ok(!p.log.some((l) => l.startsWith("checkpoint")), "no checkpoint without a grant");
			assert.equal(p.of("worker").length, 1);
		}
		const failed = await parkedOn([JEV("npm run build", 0.4)], { judge: [answers[0]] });
		assert.equal(failed.job.steps[1].judge?.cost, 0.02);
		assert.match(failed.job.steps[1].judge?.reason ?? "", /the judge failed: pi exited 1/);
	});

	test("a failing test after a judge's grant puts the checkpoint back and parks with both facts", async () => {
		const p = make({ replies: { planner: ["P"], worker: ["w1", "w2"], reviewer: [OK] }, asks: { worker: [[JEV("npm run build", 0.4)]] }, tests: [0, 0, 1] });
		const started = await p.crew.start("t", "/repo");
		p.store.save({ ...p.store.load(started.id), testCommand: "npm test", runTests: true });
		const job = await p.crew.approve(started.id);
		assert.equal(job.status, "needs_human");
		assert.ok(p.log.includes(`restore k1 c1`), p.log.join(", "));
		assert.match(job.note ?? "", /the judge granted a command for this worker step, and after it `npm test` fails \(exit 1\) where it passed at the checkpoint: crew put the tree back to checkpoint refs\/crew\/checkpoints\/.*\/1 \(k1\)/);
		assert.deepEqual(job.pendingCommands?.map((c) => [c.command, c.role, c.round]), [["npm run build", "worker", 2]], "a person decides on the same commands");
		assert.equal(job.checkpoints?.[0].restored, true);
		assert.equal(p.of("reviewer").length, 0);
	});

	test("autoAnswer: false turns it all off: no judge, no precedent, no automatic answer", async () => {
		const home = mkdtempSync(join(tmpdir(), "crew-off-"));
		recordDecisions(home, { id: "j0", repo: "/repo" }, ["npm run lint"], "granted", "person");
		const p = await parkedOn([JEV("npm run build", 0.4)], { home, settings: { autoAnswer: false } });
		assert.equal(p.job.status, "needs_human");
		assert.equal(p.judgeCalls().length, 0);
		assert.equal(p.of("worker")[0].grantedCommands, undefined);
		const folder = await parkedOn([JEV("npm run build", 0.4)], { settings: { repos: { "/repo": { autoAnswer: false } } } });
		assert.equal(folder.judgeCalls().length, 0, "a folder's own value beats the global one");
		const quiet = make({ replies: { planner: ["P"], worker: ["w"], reviewer: ["no verdict here"] }, settings: { autoAnswer: false } });
		const job = await quiet.crew.approve((await quiet.crew.start("t", "/repo")).id);
		assert.equal(quiet.of("reviewer").length, 1);
		assert.equal(job.note, "reviewer gave no verdict");
	});

	test("the judge's model: the reviewer's when it differs, else its fallback, else the worker's at a higher level; the answer is the fixed JSON only", () => {
		const cfg = (reviewer: string, fallback?: string): CrewConfig => ({ ...DEFAULTS, models: { ...DEFAULTS.models, reviewer }, ...(fallback ? { fallbacks: { reviewer: fallback } } : {}) });
		assert.equal(judgeModel(DEFAULTS).model, DEFAULTS.models.reviewer);
		assert.deepEqual(judgeModel(cfg(DEFAULTS.models.worker, "openai/gpt-6-sol")), { model: "openai/gpt-6-sol", why: "the reviewer's fallback (the reviewer has the worker's model)" });
		assert.equal(judgeModel(cfg(`${DEFAULTS.models.worker}:low`)).model, `${DEFAULTS.models.worker}:high`);
		assert.deepEqual([higherLevel("a/b"), higherLevel("a/b:medium"), higherLevel("a/b:high"), higherLevel("a/b:max")], ["a/b:high", "a/b:high", "a/b:xhigh", "a/b:max"]);
		assert.deepEqual(judgeAnswer('```json\n{"decision": "grant", "reason": "ok"}\n```'), { decision: "grant", reason: "ok" });
		for (const bad of ["", "grant", "[]", '{"decision": "grant"}', '{"decision": "grant", "reason": ""}', `{"decision": "ask", "reason": "${"x".repeat(501)}"}`]) assert.equal(judgeAnswer(bad), undefined, bad);
	});

	test("the stop list for commands", () => {
		for (const c of ["rm -f a", "git clean -fd", "find . -name x -delete", "npm i", "pnpm add x", "cargo add serde", "npm run db:migrate", "alembic upgrade head", "cat .env", "cp a .github/workflows/x.yml", "touch package-lock.json", "echo x > .crew.json"]) assert.ok(commandStop(c, []), c);
		for (const c of ["npm test", "npm run build", "node --test tests/a.test.ts", "tsc --noEmit", "go test ./..."]) assert.equal(commandStop(c, []), undefined, c);
		assert.ok(commandStop("node scripts/x.js src/auth/a.ts", ["**/auth/**"]), "a Tier 2 path of the job");
	});
});

describe("automatic first answers before a person (#179)", () => {
	test("no commit: the worker runs again once; the second time the job stops for a person", async () => {
		const p = make({ replies: { planner: ["P"], worker: [() => ({ text: "nothing", cost: 0.1 }), () => ({ text: "nothing", cost: 0.1 })] } });
		const job = await p.crew.approve((await p.crew.start("t", "/repo")).id);
		assert.equal(p.of("worker").length, 2);
		assert.equal(job.status, "needs_human");
		assert.match(job.note ?? "", /worker made no new commits in round 2/);
		assert.equal(job.answers?.find((x) => x.cause === "commit")?.result, "failed");
	});

	test("no verdict: the reviewer runs again once, in a fresh session; then the job stops", async () => {
		const p = make({ replies: { planner: ["P"], worker: ["w"], reviewer: ["hmm", "still hmm"] } });
		const job = await p.crew.approve((await p.crew.start("t", "/repo")).id);
		assert.deepEqual(p.of("reviewer").map((r) => r.sessionId), [`${job.id}-reviewer-r1`, `${job.id}-reviewer-r2`]);
		assert.equal(job.note, "reviewer gave no verdict");
		const once = make({ replies: { planner: ["P"], worker: ["w"], reviewer: ["hmm", OK] } });
		const done = await once.crew.approve((await once.crew.start("t", "/repo")).id);
		assert.equal(done.status, "awaiting_push_approval");
		assert.equal(done.answers?.find((x) => x.cause === "verdict")?.result, "worked", "an automatic answer that worked");
	});

	test("a failing test: one more worker round with the test output; then the job stops", async () => {
		const p = make({ replies: { planner: ["P"], worker: ["w1", "w2", "w3", "w4", "w5"], reviewer: [OK] }, tests: [0, 1, 1, 1, 1, 1] });
		const started = await p.crew.start("t", "/repo");
		p.store.save({ ...p.store.load(started.id), testCommand: "npm test", runTests: true });
		const job = await p.crew.approve(started.id);
		assert.equal(p.of("worker").length, 4, "the first round, two fix rounds, and one automatic answer");
		assert.match(job.note ?? "", /still fails after 2 fix rounds/);
		assert.match(p.of("worker")[3].prompt, /it failed \(exit 1\)/);
	});

	test("left the job branch: crew checks it out again once; a checkout that fails stops the job", async () => {
		const p = make({ replies: { planner: ["P"], worker: ["w"], reviewer: [OK] } });
		p.a.leave.push(true);
		const job = await p.crew.approve((await p.crew.start("t", "/repo")).id);
		assert.ok(p.log.includes(`checkout ${job.branch}`));
		assert.equal(job.status, "awaiting_push_approval");
		const q = make({ replies: { planner: ["P"], worker: ["w"] } });
		q.a.leave.push(true);
		const started = await q.crew.start("t", "/repo");
		q.store.save({ ...q.store.load(started.id), branch: "missing" });
		q.a.branch = "missing";
		const stopped = await q.crew.approve(started.id);
		assert.match(stopped.note ?? "", /worker left branch missing/);
		assert.match(stopped.answers?.at(-1)?.text ?? "", /it could not: no such branch/);
	});

	test("a conflict with the base: crew starts the resolve round once, as a person's approve would; a stop-list file or a second time stops", async () => {
		const home = mkdtempSync(join(tmpdir(), "crew-base-"));
		const job = { id: "j1", repo: "/r", status: "needs_human", round: 2, steps: [], syncMerge: { base: "main", sha: "m2", files: ["src/a.ts"] } } as unknown as Job;
		const actions = { head: async () => ({ branch: "b", sha: "h" }), isAncestor: async () => false } as unknown as Actions;
		assert.equal(await baseAgain(actions, home, job, () => {}), true);
		assert.deepEqual([job.status, job.round, job.syncMerge?.round], ["working", 3, 3], "the next worker round resolves it");
		Object.assign(job, { status: "needs_human", syncMerge: { base: "main", sha: "m3", files: ["src/a.ts"] } });
		assert.equal(await baseAgain(actions, home, job, () => {}), false, "once per cause until a person answers");
		const tier2 = { ...job, autoTried: [], syncMerge: { base: "main", sha: "m3", files: ["package-lock.json"] } } as Job;
		assert.equal(await baseAgain(actions, home, tier2, () => {}), false, "a lockfile conflict is on the stop list");
	});
});

describe("#181: a reviewer on the model that wrote the code", () => {
	const cfg = (reviewer: string, extra: Partial<CrewConfig> = {}): CrewConfig => ({ ...DEFAULTS, models: { ...DEFAULTS.models, reviewer }, ...extra });
	const job = { steps: [{ role: "worker", model: "a/w" }] } as unknown as Job;
	test("another model: the reviewer's fallback first, and the step says why", () => {
		const c = cfg("a/w", { models: { ...DEFAULTS.models, worker: "a/w", reviewer: "a/w", planner: "a/w" }, fallbacks: { reviewer: "b/r" } });
		assert.deepEqual(stepModel(job, "reviewer", c), { model: "b/r", modelWhy: "the worker wrote this code on a/w, the reviewer's model: this review runs on the reviewer's fallback, b/r (#181)" });
		assert.deepEqual(stepModel(job, "worker", c), { model: "a/w" });
		assert.deepEqual(stepModel(job, "reviewer", cfg("b/r")), { model: "b/r" }, "a different model stays");
	});

	test("no other model: the same at a higher level, and one line in the PR body; no warning", async () => {
		const c = { ...DEFAULTS, models: { ...DEFAULTS.models, worker: "a/w", reviewer: "a/w:low", planner: "a/w" } };
		const j = { ...job, steps: [...job.steps] } as Job;
		assert.equal(stepModel(j, "reviewer", c).model, "a/w:high");
		assert.equal(j.sameModelReview, true);
		const p = make({ replies: { planner: ["P"], worker: ["w"], reviewer: [OK] }, cfg: c });
		const done = await p.crew.approve((await p.crew.approve((await p.crew.start("t", "/repo")).id)).id);
		assert.equal(p.of("reviewer")[0].model, "a/w:high");
		assert.doesNotMatch(`${done.note ?? ""} ${done.gateWarning ?? ""}`, /model/, "nothing for a person to act on");
		const { prBody } = await import("../src/flow-steps.ts");
		assert.match(prBody(done), /The review used the same model that wrote the code, at a higher reasoning level: no other model was set \(#181\)\./);
	});
});

describe("the checkpoint in git (#208)", () => {
	const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
	test("saves tracked and untracked changes on its own ref, leaving the branch, the index and the stash alone; a restore puts the tree back", async () => {
		const repo = mkdtempSync(join(tmpdir(), "crew-ckpt-"));
		git(repo, "init", "-q", "-b", "main");
		git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "base");
		writeFileSync(join(repo, "a.txt"), "a\n");
		git(repo, "add", "a.txt");
		git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "a");
		writeFileSync(join(repo, "a.txt"), "changed\n");
		writeFileSync(join(repo, "new.txt"), "new\n");
		writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
		writeFileSync(join(repo, "ignored.txt"), "secret\n");
		const head = git(repo, "rev-parse", "HEAD");
		const status = git(repo, "status", "--porcelain");
		const sha = await saveCheckpoint(repo, "refs/crew/checkpoints/j1/1", "checkpoint");
		assert.equal(git(repo, "rev-parse", "refs/crew/checkpoints/j1/1"), sha);
		assert.equal(git(repo, "rev-parse", "HEAD"), head, "the branch did not move");
		assert.equal(git(repo, "status", "--porcelain"), status, "the index and the tree are as they were");
		assert.equal(git(repo, "stash", "list"), "");
		assert.equal(git(repo, "show", `${sha}:new.txt`), "new", "untracked files are in it");
		assert.throws(() => git(repo, "show", `${sha}:ignored.txt`), "an ignored file is not");
		await assert.rejects(saveCheckpoint(repo, "refs/heads/main", "x"), /not a checkpoint ref/);
		writeFileSync(join(repo, "a.txt"), "broken\n");
		writeFileSync(join(repo, "later.txt"), "x\n");
		git(repo, "add", "-A");
		git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "the granted step");
		await restoreCheckpoint(repo, sha, head, true);
		assert.equal(git(repo, "rev-parse", "HEAD"), head);
		assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "changed\n");
		assert.equal(readFileSync(join(repo, "new.txt"), "utf8"), "new\n");
		assert.equal(existsSync(join(repo, "later.txt")), false, "a job worktree: what the step added is gone");
		assert.equal(existsSync(join(repo, "ignored.txt")), true, "an ignored file stays");
		await checkoutBranch(repo, "main");
	});
});

describe("#182: one summary of the calls that can wait", () => {
	const at = (iso: string) => new Date(iso);
	test("calls fall into windows of summaryMinutes; a window's summary is due once it ends, and its push approvals are held until then", () => {
		const home = mkdtempSync(join(tmpdir(), "crew-calls-"));
		recordCall(home, { id: "j1" }, "push", "ready to push: a", at("2026-11-08T10:05:00Z"));
		recordCall(home, { id: "j2" }, "done", "finished: b", at("2026-11-08T10:40:00Z"));
		recordCall(home, { id: "j3" }, "push", "ready to push: c", at("2026-11-08T11:10:00Z"));
		recordCall(home, { id: "c1", ci: { tests: {} } as Job["ci"] }, "done", "x", at("2026-11-08T11:11:00Z"));
		const r = summaryReport(home, at("2026-11-08T11:20:00Z"), 60);
		assert.deepEqual(r.summaries.map((s) => [s.from, s.to, s.calls.map((c) => c.job)]), [["2026-11-08T10:00:00.000Z", "2026-11-08T11:00:00.000Z", ["j1", "j2"]]]);
		assert.equal(r.next, "2026-11-08T12:00:00.000Z");
		assert.deepEqual(r.held, ["j3"], "the panel's count waits for the summary");
		assert.deepEqual(summaryReport(home, at("2026-11-08T12:00:00Z"), 60).held, [], "due now");
		assert.deepEqual(summaryReport(home, at("2026-11-08T11:20:00Z"), 0), { minutes: 0, summaries: [], held: [] }, "0: no summary, every call at once");
		assert.match(summaryLines(r).join("\n"), /summary \(every 60 min[\s\S]*j1  push  ready to push: a[\s\S]*next summary at 12:00 UTC; push approvals waiting for it: j3/);
		writeFileSync(join(home, "settings.json"), JSON.stringify({ summaryMinutes: 15 }));
		assert.equal(summaryReport(home, at("2026-11-08T11:20:00Z")).minutes, 15, "settings.json summaryMinutes");
	});

	test("only calls that can wait: a push approval of an APPROVE without a Tier 2 or protected-file note, and a finished job", () => {
		assert.equal(waitingCall({ status: "awaiting_push_approval", verdict: "APPROVE" }), "push");
		assert.equal(waitingCall({ status: "done" }), "done");
		assert.equal(waitingCall({ status: "awaiting_push_approval", verdict: "NEEDS HUMAN", note: "reviewer: needs human (Tier 2)" }), undefined, "a Tier 2 stop is a call at once");
		assert.equal(waitingCall({ status: "awaiting_push_approval", verdict: "APPROVE", note: "the change touches protected files (package.json): a person decides" }), undefined);
		assert.equal(waitingCall({ status: "needs_human" }), undefined);
	});

	test("a job's push approval, its end, its filed ideas, a judge's grant and an automatic answer that worked go into the summary", async () => {
		const p = await parkedOn([JEV("npm run build", 0.4)]);
		const calls = () => readFileSync(join(p.home, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { kind: string; job: string });
		assert.deepEqual(calls().map((c) => c.kind), ["judge", "push"]);
		const ideas = { id: "j9", findings: [] as { issueUrl?: string }[] } as unknown as Job;
		await filedCall(p.home, ideas, async () => void ideas.findings!.push({ issueUrl: "https://github.com/x/y/issues/9" } as never));
		assert.deepEqual(calls().at(-1), { ...calls().at(-1), kind: "ideas", job: "j9" });
		const q = make({ replies: { planner: ["P"], worker: ["w"], reviewer: ["hmm", OK] } });
		await q.crew.approve((await q.crew.start("t", "/repo")).id);
		assert.deepEqual(readFileSync(join(q.home, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).kind), ["push", "auto"]);
	});
});

describe("the panel's layers (#208, #180, #182)", () => {
	test("Settings lists your earlier answers per folder with Remove; the API removes one, with the token only", async () => {
		const home = mkdtempSync(join(tmpdir(), "crew-layers-panel-"));
		for (const d of ["jobs", "improve", "panel/runs"]) mkdirSync(join(home, d), { recursive: true });
		recordDecisions(home, { id: "j1", repo: "/r" }, ["npm run build"], "granted", "person");
		const cli = join(home, "fake.js");
		writeFileSync(cli, "console.log('ok');");
		const p = await startPanel({ home, port: 0, piDir: join(home, "pi"), cli, piRepo: join(home, "nopi"), exec: async () => ({ code: 1, out: "" }), browseRoot: home });
		try {
			const base = `http://127.0.0.1:${(p.server.address() as AddressInfo).port}`;
			const auth = { "x-panel-token": p.token };
			assert.equal((await fetch(`${base}/api/decisions`)).status, 401);
			assert.deepEqual(((await (await fetch(`${base}/api/decisions`, { headers: auth })).json()) as { precedents: { command: string }[] }).precedents.map((x) => x.command), ["npm run build"]);
			const remove = (body: unknown, headers: Record<string, string> = auth) => fetch(`${base}/api/decisions`, { method: "POST", headers, body: JSON.stringify(body) });
			assert.equal((await remove({ repo: "/r", command: "npm run build" }, {})).status, 401);
			assert.equal((await remove({ repo: "../r", command: "npm run build" })).status, 400);
			assert.equal((await remove({ repo: "/r", command: "npm run build" })).status, 200);
			assert.equal((await remove({ repo: "/r", command: "npm run build" })).status, 404);
			assert.deepEqual(listPrecedents(home), []);
			const summary = (await (await fetch(`${base}/api/summary`, { headers: auth })).json()) as { minutes: number };
			assert.equal(summary.minutes, 60);
		} finally {
			await p.close();
		}
	});

	test("the UI pieces escape every command and answer, and the park sheet offers this repo (the default) or only this job", () => {
		const evil = `<img src=x onerror=alert(1)>"'`;
		const html = [precedentsSection([{ repo: "/r", command: evil, decision: "granted", by: "person", job: "j1", time: "2026-11-08T10:00:00Z", outcome: "reverted" }]), answersHtml({ answers: [{ kind: "judge", round: 1, time: "", text: evil }], checkpoints: [{ ref: "refs/crew/checkpoints/j1/1", sha: "abc1234", role: "worker", round: 2, asks: [{ command: evil }], restored: true }] }), summaryHtml({ minutes: 60, summaries: [{ from: "2026-11-08T10:00:00Z", to: "2026-11-08T11:00:00Z", calls: [{ job: "j1", kind: "push", text: evil, time: "" }] }], held: [] })].join("");
		assert.doesNotMatch(html, /<img/);
		assert.match(html, /data-remove-precedent data-repo="\/r" data-command="&lt;img/);
		assert.match(html, /That job was reverted/);
		assert.match(html, /put back, the tests failed after it/);
		assert.match(grantScope(), /id="gs-repo" value="repo" checked[\s\S]*<label for="gs-repo">This repo from now on<\/label>[\s\S]*<label for="gs-once">Only this job<\/label>/);
		const parked = { status: "needs_human", pendingCommands: [{ command: "npm test", reason: "Unchecked command", role: "worker", round: 1 }] };
		assert.equal(parkedConfirm("approve", parked)?.scope, true);
		assert.equal(parkedConfirm("reject", parked)?.scope, undefined);
		assert.deepEqual([summaryUpdate(""), summaryUpdate("0"), summaryUpdate("15")], [{ summaryMinutes: 60 }, { summaryMinutes: 0 }, { summaryMinutes: 15 }]);
		assert.ok(summaryUpdate("1.5").error && summaryUpdate("-1").error && summaryUpdate("9999").error);
		assert.match(layersSection({ autoAnswer: false }), /id="s-auto" class="switch" aria-describedby="s-auto-off s-auto-on" >/);
		assert.equal(UI_MAX_SUMMARY, MAX_SUMMARY_MINUTES);
		assert.equal(UI_DEFAULT_SUMMARY, DEFAULT_SUMMARY_MINUTES);
	});
});
