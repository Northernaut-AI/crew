import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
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
