import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spendingLeftUsd } from "../src/budget.ts";
import { Store } from "../src/store.ts";
import { after, test } from "node:test";
import { ClaudeEngine } from "../src/engines/claude.ts";
import { BudgetExceeded, TrialRunner } from "../src/improve/trial.ts";
import type { StepRequest } from "../src/types.ts";
import { FakeDocker } from "./fake-docker.ts";
import { fakeClaudeSetup, STEP_STREAM } from "./fake-claude.ts";

/** crew improve's and crew bench's trial step on the Claude Code engine (review B): it gets what is left of the cap as its budget. */
const s = fakeClaudeSetup();
after(() => rmSync(s.dir, { recursive: true, force: true }));
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC_|CREW_)/.test(k))), FAKE_CLAUDE_OUT: s.out, FAKE_CLAUDE_STREAM: STEP_STREAM };
const req = (n: number): StepRequest => ({ role: "planner", sessionId: `b1-planner-r${n}`, model: "anthropic/claude-sonnet-5-5", tools: ["read", "grep"], prompt: "plan it", cwd: s.project, resume: false });

test("a trial step on Claude Code runs with the rest of the cap as --max-budget-usd; with too little left it never starts", async () => {
	const trials = new TrialRunner(new ClaudeEngine({ command: s.claude, home: s.home, piRepo: s.piRepo, env, jev: async () => ({ unavailable: "none in this test" }) }), new FakeDocker());
	const spend = { costTotal: 1.5, costCap: 5, failedStepCost: 0 };
	const out = await trials.step(spend, () => spend.costTotal, req(1));
	assert.ok(out.cost >= 0);
	const args = (JSON.parse(readFileSync(`${s.out}.json`, "utf8")) as { args: string[] }).args;
	assert.equal(args[args.indexOf("--max-budget-usd") + 1], "3.50");
	const spent = { costTotal: 4.9, costCap: 5, failedStepCost: 0 };
	await assert.rejects(trials.step(spent, () => spent.costTotal, req(2)), BudgetExceeded);
});

test("a trial step never gets more than crew's spending cap for all jobs has left (review B2)", async () => {
	const home = mkdtempSync(join(tmpdir(), "crew-trial-"));
	const store = new Store(home);
	writeFileSync(join(home, "settings.json"), JSON.stringify({ spendCapUsd: 3, spendWindow: "total" }));
	store.save({ id: "j202611080000tr01", task: "t", repo: "/r", branch: "b", status: "done", round: 1, costTotal: 1.8, costCap: 5, createdAt: "", updatedAt: "", steps: [{ role: "worker", round: 1, sessionId: "s", model: "m", status: "done", startedAt: new Date().toISOString(), cost: 1.8 }] });
	assert.ok(Math.abs(spendingLeftUsd(store) - 1.2) < 1e-9);
	const trials = new TrialRunner(new ClaudeEngine({ command: s.claude, home: s.home, piRepo: s.piRepo, env, jev: async () => ({ unavailable: "none in this test" }) }), new FakeDocker(), () => spendingLeftUsd(store));
	const spend = { costTotal: 0, costCap: 5, failedStepCost: 0 };
	await trials.step(spend, () => spend.costTotal, req(3));
	const args = (JSON.parse(readFileSync(`${s.out}.json`, "utf8")) as { args: string[] }).args;
	assert.equal(args[args.indexOf("--max-budget-usd") + 1], "1.20", "the spending cap's rest, below the run's");
	writeFileSync(join(home, "settings.json"), JSON.stringify({ spendCapUsd: 1.9, spendWindow: "total" }));
	await assert.rejects(trials.step(spend, () => spend.costTotal, req(4)), /crew's spending cap for all jobs: \$0\.10 left/);
});
