import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type CrewConfig, DEFAULTS, loadConfig } from "../src/config.ts";
import { pickModels } from "../src/flow-pick.ts";
import { askToStop } from "../src/job-lock.ts";
import type { Job, Step, StepRequest } from "../src/types.ts";
import { Crew } from "../src/flow.ts";
import { Store } from "../src/store.ts";
import { FakeDocker } from "./fake-docker.ts";
import { PLAN6, type Reply, ScriptEngine, TinyActions, tinyCrew } from "./fake-crew.ts";
import { tempDir } from "./helpers/temp.ts";

/** ADR 0037: one picker step per job, at its first planner, worker or reviewer step. */

const W1 = "anthropic/claude-haiku-5-5:medium";
const W2 = "anthropic/claude-sonnet-5-5:high";
const R1 = "zai/glm-5.3:high";
const choices = { worker: [W1, W2], reviewer: ["openai/gpt-6-sol", R1] };
const cfg: CrewConfig = { ...DEFAULTS, modelChoices: choices };
const answer = (o: object) => "Here.\n```crew-picks\n" + JSON.stringify(o) + "\n```\n";
const good = answer({ worker: { model: W1, why: "one small file" }, reviewer: { model: R1, why: "a plain review" } });
const flow = (picker: Reply[], c: CrewConfig = cfg) => tinyCrew({ picker, planner: [PLAN6], worker: ["did it"], reviewer: ["Verdict: APPROVE"] }, { cfg: c });
const roles = (calls: StepRequest[]) => calls.map((r) => r.role);
const modelOf = (calls: StepRequest[], role: string) => calls.find((r) => r.role === role)?.model;

describe("the model picker in a job", () => {
	test("one picker step, then every step runs on the picks, also after the plan stop", async () => {
		const c = flow([good]);
		const planned = await c.crew.start("Fix a typo in README", "/repo", {});
		assert.equal(planned.status, "awaiting_plan_approval", planned.note ?? "");
		assert.deepEqual(roles(c.engine.calls), ["picker", "planner"]);
		assert.equal(modelOf(c.engine.calls, "picker"), DEFAULTS.models.picker);
		assert.equal(modelOf(c.engine.calls, "planner"), DEFAULTS.models.planner, "no planner list: its own model");
		assert.deepEqual(planned.picks?.models, { worker: W1, reviewer: R1 });
		const job = await c.crew.approve(planned.id);
		assert.deepEqual(roles(c.engine.calls), ["picker", "planner", "picker", "worker", "reviewer"], "the go-on reads the saved picks; a later pick after the plan");
		assert.equal(modelOf(c.engine.calls, "worker"), W1, "the later pick gave no answer: the first pick stays");
		assert.equal(modelOf(c.engine.calls, "reviewer"), R1);
		assert.match(job.steps.find((s) => s.role === "worker")?.modelWhy ?? "", /the model picker chose it: one small file/);
		assert.equal(job.steps.find((s) => s.role === "planner")?.modelWhy, undefined);
		assert.equal(c.engine.calls[0].noContext, true, "the picker reads no AGENTS.md, CLAUDE.md or house rules: it stays cheap and the repo cannot steer it");
		assert.equal(c.engine.calls[1].noContext, undefined);
	});

	test("the picker step starts no sandbox: it has no bash, and a sandbox error must not use up the pick", async () => {
		const c = flow([good], { ...cfg, sandbox: { image: "node:24-bookworm-slim", network: "none" } });
		const job = await c.crew.start("Fix a typo", "/repo", {});
		assert.deepEqual(job.picks?.models, { worker: W1, reviewer: R1 });
		assert.equal(job.picks?.problem, undefined);
	});

	test("no lists, or --model on every listed role: no picker step", async () => {
		const none = flow([good], DEFAULTS);
		await none.crew.start("Fix a typo", "/repo", {});
		assert.deepEqual(roles(none.engine.calls), ["planner"]);
		const named = flow([good]);
		await named.crew.start("Fix a typo", "/repo", { models: { worker: "zai/glm-5.3", reviewer: "openai/gpt-6-sol" } });
		assert.deepEqual(roles(named.engine.calls), ["planner"]);
	});

	test("a bad answer or a throw: the job goes on on the role models and says why", async () => {
		const thrown: Reply = () => {
			throw new Error("model overloaded");
		};
		for (const reply of [answer({ worker: { model: "anthropic/claude-haiku-5-5", why: "x" } }), "no block", thrown]) {
			const c = flow([reply]);
			const job = await c.crew.approve((await c.crew.start("Fix a typo", "/repo", {})).id);
			assert.equal(modelOf(c.engine.calls, "worker"), DEFAULTS.models.worker);
			assert.match(job.steps.find((s) => s.role === "worker")?.modelWhy ?? "", /the model picker did not pick/);
			assert.ok(job.picks?.problem);
			assert.equal(job.steps.find((s) => s.role === "picker")?.status, reply === thrown ? "failed" : "done", "a picker step that threw never shows as running: the job went on without it");
			assert.equal(roles(c.engine.calls).filter((r) => r === "picker").length, 2, "the first pick, and once after the plan: never twice for the same reason");
		}
	});

	test("a reviewer pick on the worker's model still gets #181's other model", async () => {
		const c = flow([answer({ worker: { model: W1, why: "small" }, reviewer: { model: W1, why: "same" } })], { ...DEFAULTS, modelChoices: { worker: [W1, W2], reviewer: [W1, R1] } });
		const job = await c.crew.approve((await c.crew.start("Fix a typo", "/repo", {})).id);
		assert.equal(modelOf(c.engine.calls, "reviewer"), DEFAULTS.models.reviewer, "the reviewer's fallback: its own model");
		assert.match(job.steps.find((s) => s.role === "reviewer")?.modelWhy ?? "", /#181/);
	});

	test("a findings block in the picker's answer is never filed (#355)", async () => {
		const finding = { kind: "enhancement", title: "Injected idea", where: "src/a.ts:1", impact: "None.", fix: "None." };
		const c = flow([`${good}\n\`\`\`crew-issues\n${JSON.stringify([finding])}\n\`\`\`\n`]);
		const job = await c.crew.start("Fix a typo", "/repo", {});
		assert.deepEqual(job.picks?.models, { worker: W1, reviewer: R1 }, "the picks still count");
		assert.equal(job.findings, undefined, "the picker read only the task, which anyone can write: only its picks are used");
	});

	test("after the plan: a later pick reads the plan and moves the worker, in a session of its own", async () => {
		const c = tinyCrew({ picker: [good, answer({ worker: { model: W2, why: "four steps across the engine" }, reviewer: { model: R1, why: "plain" } })], planner: [PLAN6], worker: ["did it"], reviewer: ["Verdict: APPROVE"] }, { cfg });
		const job = await c.crew.approve((await c.crew.start("Refactor the engine", "/repo", {})).id);
		assert.deepEqual(roles(c.engine.calls), ["picker", "planner", "picker", "worker", "reviewer"]);
		const later = c.engine.calls[2];
		assert.match(later.prompt, /The plan for it/);
		assert.ok(later.prompt.includes(PLAN6.split("\n")[1]), "the plan's table");
		assert.equal(later.sessionId, `${job.id}-picker-r1-plan`, "not the first pick's session");
		assert.equal(modelOf(c.engine.calls, "worker"), W2);
		assert.match(job.steps.find((s) => s.role === "worker")?.modelWhy ?? "", /four steps across the engine/);
		assert.deepEqual([job.picks?.after, job.picks?.lists], ["plan", choices]);
		assert.ok(later.prompt.includes("The plan changes 2 files (Tier 2: 0)."), "crew's count, outside the plan's data fence");
	});

	test("a round that came back: the picker runs again before the worker's next round, with what came back, and can move the worker up", async () => {
		const NO = "Verdict: REQUEST CHANGES\n- [must] a.ts:1 - the null case fails";
		const up = answer({ worker: { model: W2, why: "the first entry missed the null case" }, reviewer: { model: R1, why: "it found it" } });
		const c = tinyCrew({ picker: [good, good, up], planner: [PLAN6], worker: ["w", "w"], reviewer: [NO, "Verdict: APPROVE"] }, { cfg });
		const job = await c.crew.approve((await c.crew.start("Fix the parser", "/repo", {})).id);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "");
		assert.deepEqual(roles(c.engine.calls), ["picker", "planner", "picker", "worker", "reviewer", "picker", "worker", "reviewer"]);
		const back = c.engine.calls[5];
		assert.match(back.prompt, /Worker entries that came back: anthropic\/claude-haiku-5-5:medium \(round 1\)/);
		assert.match(back.prompt, /the null case fails/);
		assert.equal(back.sessionId, `${job.id}-picker-r2-review`);
		assert.deepEqual(c.engine.calls.filter((r) => r.role === "worker").map((r) => r.model), [W1, W2]);
	});

	describe("the facts of a round that came back (#414)", () => {
		const NO = "Verdict: REQUEST CHANGES\n- [must] a.ts:1 - the null case fails\n- [must] b.ts:2 - no test";
		const pickPrompts = (calls: StepRequest[]) => calls.filter((r) => r.role === "picker").map((r) => r.prompt);

		test("a worker step with gate refusals: the rule id and the command are in the picker's prompt, with the kind, the ladder and the repeat", async () => {
			const c = tinyCrew(
				{
					picker: [good, good, good],
					planner: [PLAN6],
					worker: [
						() => {
							c.actions.commit("sha-refused");
							return { text: "w", cost: 0.1, blocked: ["rm -rf .base-check"], refusalRules: { "rm -rf .base-check": "no-destructive-rm" } };
						},
						"w",
					],
					reviewer: [NO, "Verdict: APPROVE"],
				},
				{ cfg },
			);
			const job = await c.crew.approve((await c.crew.start("Fix the parser", "/repo", {})).id);
			assert.equal(job.status, "awaiting_push_approval", job.note ?? "");
			const back = pickPrompts(c.engine.calls)[2];
			assert.match(back, /the gate blocked: rm -rf \.base-check \[rule no-destructive-rm\]/);
			assert.match(back, /the review asked for changes with 2 \[must\] items/);
			assert.match(back, new RegExp(`- ${W1}: same model, next level up: none on the list; next model up: ${W2} \\(its lowest level on the list\\)`));
			assert.match(back, /ran 1 round in a row/);
			assert.doesNotMatch(back, /The round before/, "round 2 is the first to come back");
			assert.match(back, /^1\. Environment/m);
		});

		test("the tests failed: the kind has the command and the exit code", async () => {
			const repo = tempDir("crew-pick-tests-");
			writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
			const engine = new ScriptEngine({ picker: [good, good, good], planner: [PLAN6], worker: ["w", "w"], reviewer: ["Verdict: APPROVE", "Verdict: APPROVE"] });
			const actions = new TinyActions();
			engine.actions = actions;
			const exits = [0, 1, 0]; // before the work, after round 1, after round 2
			const crew = new Crew(new Store(tempDir("crew-tiny-")), engine, actions, () => cfg, async () => ({ exitCode: exits.shift() ?? 0, output: "FAIL a.test.ts: expected 1" }), new FakeDocker());
			const job = await crew.approve((await crew.start("Fix the parser", repo, { runTests: true })).id);
			assert.equal(job.status, "awaiting_push_approval", job.note ?? "");
			const back = pickPrompts(engine.calls)[2];
			assert.match(back, /the tests failed: "npm test" exited 1/);
			assert.match(back, /What came back to the worker[^\n]*\n```\n[^\n]*failed \(exit 1\):\nFAIL a\.test\.ts: expected 1/);
		});

		test("the third round: the review of the round before is in the prompt as data, and the repeat counts two rounds", async () => {
			const NO1 = "Verdict: REQUEST CHANGES\n- [must] first.ts:1 - the first problem";
			const NO2 = "Verdict: REQUEST CHANGES\n- [must] second.ts:2 - the second problem";
			const c = tinyCrew({ picker: [good, good, good, good], planner: [PLAN6], worker: ["w", "w", "w"], reviewer: [NO1, NO2, "Verdict: APPROVE"] }, { cfg });
			const job = await c.crew.approve((await c.crew.start("Fix the parser", "/repo", {})).id);
			assert.equal(job.status, "awaiting_push_approval", job.note ?? "");
			const third = pickPrompts(c.engine.calls)[3];
			assert.match(third, /The round before came back with this[^\n]*\n```\n[^`]*first\.ts:1 - the first problem[^`]*\n```/);
			assert.match(third, /What came back to the worker[^\n]*\n```\n[^`]*second\.ts:2 - the second problem/);
			assert.match(third, /ran 2 rounds in a row/);
			assert.match(pickPrompts(c.engine.calls)[2], /^((?!The round before)[\s\S])*$/, "round 2: no earlier round came back");
		});

		test("a move that does not fit the pick: a problem on the job, and the next worker runs on the pick", async () => {
			const bad = answer({ worker: { model: W2, why: "a stronger model", move: "level" }, reviewer: { model: R1, why: "it found it" } });
			const c = tinyCrew({ picker: [good, good, bad], planner: [PLAN6], worker: ["w", "w"], reviewer: [NO, "Verdict: APPROVE"] }, { cfg });
			const job = await c.crew.approve((await c.crew.start("Fix the parser", "/repo", {})).id);
			assert.equal(job.status, "awaiting_push_approval", job.note ?? "");
			assert.match(job.picks?.problem ?? "", /move level/);
			assert.equal(job.picks?.move, undefined);
			assert.deepEqual(c.engine.calls.filter((r) => r.role === "worker").map((r) => r.model), [W1, W2], "the pick is kept");
		});

		test("a move that fits the pick is saved on the job", async () => {
			const ok = answer({ worker: { model: W2, why: "a stronger model", move: "model" }, reviewer: { model: R1, why: "it found it" } });
			const c = tinyCrew({ picker: [good, good, ok], planner: [PLAN6], worker: ["w", "w"], reviewer: [NO, "Verdict: APPROVE"] }, { cfg });
			const job = await c.crew.approve((await c.crew.start("Fix the parser", "/repo", {})).id);
			assert.equal(job.picks?.problem, undefined);
			assert.equal(job.picks?.move, "model");
		});

		test("a first pick or a pick after the plan never checks a move", async () => {
			const early = answer({ worker: { model: W2, why: "big", move: "level" }, reviewer: { model: R1, why: "plain" } });
			const c = tinyCrew({ picker: [early, early], planner: [PLAN6], worker: ["w"], reviewer: ["Verdict: APPROVE"] }, { cfg });
			const job = await c.crew.approve((await c.crew.start("Fix the parser", "/repo", {})).id);
			assert.equal(job.picks?.problem, undefined);
			assert.equal(job.picks?.move, undefined);
		});
	});

	test("after the last review round: the go-on round (reviewRounds off) gets a pick of its own too", async () => {
		const NO = "Verdict: REQUEST CHANGES\n- [must] a.ts:1 - still wrong";
		const c = tinyCrew({ picker: [good, good, good, good, good], planner: [PLAN6], worker: ["w", "w", "w", "w"], reviewer: [NO, NO, NO, "Verdict: APPROVE"] }, { cfg, settings: { autoAnswer: false, askFor: { reviewRounds: false } } });
		const job = await c.crew.approve((await c.crew.start("Fix the parser", "/repo", {})).id);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "");
		const pickerRounds = job.steps.filter((s) => s.role === "picker").map((s) => `${s.round}${s.pick ? `-${s.pick}` : ""}`);
		assert.deepEqual(pickerRounds, ["1", "1-plan", "2-review", "3-review", "4-review"], "the first pick, after the plan, then before each round that came back, the go-on round included");
	});

	test("a later pick's role falls back to its own model, never to an earlier pick, also after the plan stop", async () => {
		const own = "zai/glm-5.3";
		const gone: Reply = () => {
			throw Object.assign(new Error("pi run did not finish cleanly"), { stopReason: "error", modelError: '404 {"type":"error","error":{"type":"not_found_error","message":"model: x"}}' });
		};
		const later = answer({ worker: { model: W2, why: "big" }, reviewer: { model: R1, why: "plain" } });
		const c = tinyCrew({ picker: [good, later], planner: [PLAN6], worker: [gone, "did it"], reviewer: ["Verdict: APPROVE"] }, { cfg: { ...cfg, models: { ...DEFAULTS.models, worker: own } } });
		await c.crew.approve((await c.crew.start("Refactor", "/repo", {})).id);
		assert.deepEqual(c.engine.calls.filter((r) => r.role === "worker").map((r) => r.model), [W2, own]);
	});

	test("a cancel while the picker runs starts no planner step", async () => {
		const c = flow([
			(req) => {
				askToStop(c.store.dir, req.sessionId.split("-picker-")[0]);
				return { text: good, cost: 0.01 };
			},
		]);
		await c.crew.start("Fix a typo", "/repo", {});
		assert.deepEqual(roles(c.engine.calls), ["picker"]);
	});
});

describe("the pick mode reaches the job when it starts (#381)", () => {
	const BEST = /pick the entry that will do this task best/;
	const COST = /pick the cheapest entry that can do this task/;
	const MODERATE = /the owner set this job to moderate/;
	const pickerPrompts = (calls: StepRequest[]) => calls.filter((r) => r.role === "picker").map((r) => r.prompt);

	test("the Settings mode: saved on the job, in the picker's prompt and in its step's why", async () => {
		const c = tinyCrew({ picker: [good], planner: [PLAN6] }, { cfg, settings: { pickMode: "cost" } });
		const job = await c.crew.start("Fix a typo", "/repo", {});
		assert.equal(job.pickMode, "cost");
		assert.match(pickerPrompts(c.engine.calls)[0], COST);
		assert.equal(job.steps.find((s) => s.role === "picker")?.modelWhy, "mode: cost effective (ADR 0037)");
	});

	test("a job's own mode beats Settings, and a later Settings change does not reach its later picks", async () => {
		const c = tinyCrew({ picker: [good, good], planner: [PLAN6], worker: ["did it"], reviewer: ["Verdict: APPROVE"] }, { cfg, settings: { pickMode: "cost" } });
		const planned = await c.crew.start("Fix a typo", "/repo", { pickMode: "best" });
		assert.equal(planned.pickMode, "best");
		writeFileSync(join(c.home, "settings.json"), JSON.stringify({ pickMode: "moderate" }));
		const job = await c.crew.approve(planned.id);
		assert.equal(job.pickMode, "best");
		const prompts = pickerPrompts(c.engine.calls);
		assert.equal(prompts.length, 2);
		for (const p of prompts) assert.match(p, BEST);
	});

	test("no setting and no flag: best", async () => {
		const c = tinyCrew({ picker: [good], planner: [PLAN6] }, { cfg });
		assert.equal((await c.crew.start("Fix a typo", "/repo", {})).pickMode, "best");
	});

	test("a pickMode in .crew.json has no effect: a worker can write that file", async () => {
		const repo = tempDir("crew-pick-repo-");
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ pickMode: "cost" }));
		const c = tinyCrew({ picker: [good], planner: [PLAN6] }, { cfg: { ...loadConfig(repo), modelChoices: choices } });
		const job = await c.crew.start("Fix a typo", repo, {});
		assert.equal(job.pickMode, "best");
		assert.match(pickerPrompts(c.engine.calls)[0], BEST);
	});

	test("a round that came back: every pick keeps the job's mode", async () => {
		const NO = "Verdict: REQUEST CHANGES\n- [must] x";
		const c = tinyCrew({ picker: [good, good, good], planner: [PLAN6], worker: ["did it", "fixed"], reviewer: [NO, "Verdict: APPROVE"] }, { cfg, settings: { pickMode: "moderate" } });
		const job = await c.crew.approve((await c.crew.start("Fix the parser", "/repo", {})).id);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "");
		const prompts = pickerPrompts(c.engine.calls);
		assert.ok(prompts.length >= 3, `${prompts.length} picks`);
		for (const p of prompts) assert.match(p, MODERATE);
	});

	test("--pick-mode with nothing to pick: not saved, and the first stop says so", async () => {
		const c = tinyCrew({ planner: [PLAN6] }, { cfg: DEFAULTS });
		const job = await c.crew.start("Fix a typo", "/repo", { pickMode: "cost" });
		assert.equal(job.pickMode, undefined);
		assert.match(job.note ?? "", /--pick-mode is ignored for this job: the model picker has nothing to pick/);
	});
});

describe("the picker reads each entry's past results in this folder (#374)", () => {
	const step = (role: Step["role"], model: string, output = ""): Step => ({ role, round: 1, sessionId: "s", model, status: "done", startedAt: "", cost: 0.1, output });
	const pastJob = (id: string, repo: string, steps: Step[]): Job => ({ id, task: "t", repo, branch: "b", status: "done", round: 1, steps, costTotal: 0, costCap: 1, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "" });

	test("each pick's prompt holds this folder's past results, or no past jobs", async () => {
		const c = flow([good]);
		c.store.save(pastJob("old-here", "/repo", [step("worker", W1), step("reviewer", R1, "Verdict: APPROVE")]));
		c.store.save(pastJob("old-there", "/other", [step("worker", W2), step("reviewer", R1, "Verdict: APPROVE")]));
		const planned = await c.crew.start("Fix a typo", "/repo", {});
		await c.crew.approve(planned.id);
		const picks = c.engine.calls.filter((r) => r.role === "picker");
		assert.equal(picks.length, 2, "the first pick and the pick after the plan");
		for (const p of picks) {
			assert.ok(p.prompt.includes(`- worker ${W1}: 1 job, 1 approved by their first review (1 expected from those reviewers), 1 review rounds, $0.10 per job`), p.prompt);
			assert.ok(p.prompt.includes(`- worker ${W2}: no past jobs`), "an entry used only in another folder");
		}
	});

	test("each pick's prompt shows each entry's cost rank, over folders, and cost unknown for an entry used nowhere (#410)", async () => {
		const c = flow([good]);
		c.store.save(pastJob("old-here", "/repo", [{ ...step("worker", W1), cost: 0.1 }]));
		c.store.save(pastJob("old-there", "/other", [{ ...step("worker", W2), cost: 0.9 }]));
		const planned = await c.crew.start("Fix a typo", "/repo", {});
		await c.crew.approve(planned.id);
		const picks = c.engine.calls.filter((r) => r.role === "picker");
		assert.equal(picks.length, 2);
		for (const p of picks) {
			assert.ok(p.prompt.includes(`- ${W1} (cost rank 1 of 2, median $0.10 per step)`), p.prompt);
			assert.ok(p.prompt.includes(`- ${W2} (cost rank 2 of 2, median $0.90 per step)`), "a step of another folder counts for the rank");
			assert.ok(p.prompt.includes("- openai/gpt-6-sol (cost unknown)"), "the reviewer entry no job used");
		}
	});

	test("job files crew cannot read never stop the pick", async () => {
		const job = pastJob("now", "/repo", []);
		job.status = "planning";
		job.createdAt = new Date().toISOString();
		const prompts: string[] = [];
		const runStep = async (prompt: string): Promise<Step> => {
			prompts.push(prompt);
			return { ...step("picker", DEFAULTS.models.picker, good), status: "done" };
		};
		const unreadable = (): Job[] => {
			throw new Error("bad json");
		};
		assert.equal(await pickModels(job, cfg, "planner", runStep, () => {}, unreadable, tempDir("crew-413-home-")), true);
		assert.match(prompts[0], /past results unknown: crew could not read its job files \(bad json\)/);
		assert.ok(prompts[0].includes(`- ${W1} (cost unknown)`), "every entry says cost unknown");
		assert.deepEqual(job.picks?.models, { worker: W1, reviewer: R1 });
	});

	describe("the size of the plan (#413)", () => {
		const rows = (files: string[]) => ["| # | Step | Files | Test | Tier | Done when |", "|---|---|---|---|---|---|", ...files.map((f, i) => `| ${i + 1} | s | ${f} | t | 1 | d |`)].join("\n");
		const picked = (prompts: string[]) => async (prompt: string): Promise<Step> => {
			prompts.push(prompt);
			return { ...step("picker", DEFAULTS.models.picker, good), status: "done" };
		};
		const laterPrompt = async (files: string[], lifted?: string[]) => {
			const job = pastJob("now", "/repo", [step("planner", DEFAULTS.models.planner, rows(files))]);
			job.status = "planning";
			job.picks = { asked: ["worker", "reviewer"], models: {}, why: {}, lists: choices, round: 1 };
			if (lifted) job.tier2Lifted = lifted;
			const prompts: string[] = [];
			await pickModels(job, cfg, "worker", picked(prompts), () => {}, () => [], tempDir("crew-413-home-"));
			return prompts[0];
		};

		test("a later pick after the plan gets the count, and a lifted Tier 2 path still counts", async () => {
			const seven = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "package.json"];
			assert.ok((await laterPrompt(seven, ["package.json"])).includes("The plan changes 7 files (Tier 2: 1)."));
		});

		test("one file reads singular", async () => {
			assert.ok((await laterPrompt(["a.ts"])).includes("The plan changes 1 file (Tier 2: 0)."));
		});

		test("the first pick, with no plan, has no such sentence", async () => {
			const job = pastJob("now", "/repo", []);
			job.status = "planning";
			const prompts: string[] = [];
			await pickModels(job, cfg, "planner", picked(prompts), () => {}, () => [], tempDir("crew-413-home-"));
			assert.doesNotMatch(prompts[0], /The plan changes/);
		});
	});
});
