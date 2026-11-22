import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ALLOWED_TOOLS, applyPicks, DEFAULTS, jobConfig } from "../src/config.ts";
import { configModels } from "../src/gate-proof.ts";
import { checkSettings } from "../src/settings.ts";
import { costLines, costRanks, laterPick, parsePicks, pastResults, pickedWhy, readPickFacts, routableChoices } from "../src/model-picks.ts";
import { stepModel } from "../src/review-model.ts";
import { prBody } from "../src/flow-steps.ts";
import { judgeModel } from "../src/flow-judge.ts";
import type { Job, Role, Step } from "../src/types.ts";

/** ADR 0037: the model picker. */

describe("the picker role", () => {
	test("has no tools and the strongest default model: its picks decide every role step", () => {
		assert.deepEqual(ALLOWED_TOOLS.picker, []);
		assert.deepEqual(DEFAULTS.tools.picker, []);
		assert.equal(DEFAULTS.models.picker, "anthropic/claude-opus-5-5:medium");
		assert.equal(checkSettings({ models: { picker: "zai/glm-5.3:low" } }).models?.picker, "zai/glm-5.3:low");
	});

	test("configModels holds every modelChoices entry, so the gate proof covers any pick", () => {
		const models = configModels({ ...DEFAULTS, modelChoices: { reviewer: ["zai/glm-5.3:high", "openai/gpt-6-sol"] } });
		assert.ok(models.includes("zai/glm-5.3:high"));
		assert.ok(models.includes(DEFAULTS.models.picker));
	});
});

const choices = { worker: ["anthropic/claude-haiku-5-5:medium", "anthropic/claude-sonnet-5-5:high"], reviewer: ["openai/gpt-6-sol", "zai/glm-5.3:high"] };
const answer = (o: object) => "ok\n```crew-picks\n" + JSON.stringify(o) + "\n```\n";
type Picks = NonNullable<Job["picks"]>;

describe("the picks", () => {
	test("keeps exact list entries only", () => {
		const p = parsePicks(answer({ worker: { model: "anthropic/claude-haiku-5-5:medium", why: "one small file" }, reviewer: { model: "openai/gpt-6-sol", why: "x" } }), choices);
		assert.deepEqual(p.models, { worker: "anthropic/claude-haiku-5-5:medium", reviewer: "openai/gpt-6-sol" });
		assert.equal(p.why.worker, "one small file");
		assert.equal(p.problem, undefined);
		for (const spelling of ["anthropic/claude-haiku-5-5", "Anthropic/claude-haiku-5-5:medium", " anthropic/claude-haiku-5-5:medium"]) {
			const q = parsePicks(answer({ worker: { model: spelling, why: "w" }, reviewer: { model: "openai/gpt-6-sol", why: "x" } }), choices);
			assert.deepEqual(q.models, { reviewer: "openai/gpt-6-sol" }, spelling);
			assert.match(q.problem ?? "", /worker/);
		}
	});

	test("a role it was not asked, a missing role, no why: dropped, with a problem", () => {
		const p = parsePicks(answer({ worker: { model: "anthropic/claude-sonnet-5-5:high", why: "" }, planner: { model: "a/b", why: "x" } }), choices);
		assert.deepEqual(p.models, {});
		assert.match(p.problem ?? "", /planner/);
		assert.match(p.problem ?? "", /reviewer/);
	});

	describe("the worker's move after a round that came back (#414)", () => {
		const H = "anthropic/claude-haiku-5-5:medium";
		const S = "anthropic/claude-sonnet-5-5:high";
		const ask = (model: string, move?: unknown) => answer({ worker: { model, why: "w", ...(move === undefined ? {} : { move }) }, reviewer: { model: "openai/gpt-6-sol", why: "x" } });

		test("a move that fits the pick is kept, for every move", () => {
			for (const [model, move] of [[H, "same"], [H, "env"], [S, "model"]] as const) {
				const p = parsePicks(ask(model, move), choices, H);
				assert.equal(p.problem, undefined, `${model} ${move}`);
				assert.equal(p.move, move);
			}
			const lists = { worker: [H, "anthropic/claude-haiku-5-5:high"] };
			const up = parsePicks(answer({ worker: { model: lists.worker[1], why: "w", move: "level" } }), lists, H);
			assert.deepEqual([up.problem, up.move, up.models.worker], [undefined, "level", lists.worker[1]]);
		});

		test("a move that does not fit the pick: a problem, and the pick is kept", () => {
			for (const [model, move, text] of [
				[S, "level", /move level/],
				[S, "same", /move same/],
				[S, "env", /move env/],
				[H, "model", /move model/],
				[H, "jump", /is not one of same, level, model, env/],
			] as const) {
				const p = parsePicks(ask(model, move), choices, H);
				assert.match(p.problem ?? "", text, `${model} ${move}`);
				assert.equal(p.models.worker, model, "the pick stays");
				assert.equal(p.move, undefined, "a wrong move is not counted");
			}
		});

		test("no move, no tried entry, or a worker pick that failed: nothing is checked", () => {
			assert.deepEqual([parsePicks(ask(S), choices, H).problem, parsePicks(ask(S), choices, H).move], [undefined, undefined]);
			const none = parsePicks(ask(S, "level"), choices);
			assert.deepEqual([none.problem, none.move], [undefined, undefined]);
			const off = parsePicks(ask("a/b", "level"), choices, H);
			assert.equal(off.move, undefined);
			assert.doesNotMatch(off.problem ?? "", /move/);
		});
	});

	test("no block, two blocks, bad JSON, not an object: no picks and a problem", () => {
		for (const t of ["none", answer({}) + answer({}), "```crew-picks\n{oops\n```", "```crew-picks\n[1]\n```"]) {
			const p = parsePicks(t, choices);
			assert.deepEqual(p.models, {}, t);
			assert.ok(p.problem, t);
		}
	});

	test("routableChoices: not in CI, not twice, not over --model", () => {
		const cfg = { modelChoices: choices };
		assert.deepEqual(Object.keys(routableChoices(cfg, { models: { worker: "a/b" } })), ["reviewer"]);
		assert.deepEqual(routableChoices(cfg, { ci: {} as Job["ci"] }), {});
		assert.deepEqual(routableChoices(cfg, { picks: { asked: [], models: {}, why: {} } }), {});
		assert.deepEqual(routableChoices({}, {}), {});
	});

	test("routableChoices: a claude job drops levels Claude Code refuses", () => {
		const cfg = { modelChoices: { worker: ["anthropic/claude-haiku-5-5:minimal", "anthropic/claude-sonnet-5-5", "zai/glm-5.3:minimal"] } };
		assert.deepEqual(routableChoices(cfg, { engine: "claude" }).worker, ["anthropic/claude-sonnet-5-5", "zai/glm-5.3:minimal"]); // zai runs on Pi
		assert.equal(routableChoices(cfg, { engine: "pi" }).worker?.length, 3);
		assert.deepEqual(routableChoices({ modelChoices: { worker: ["anthropic/a:off", "anthropic/b"] } }, { engine: "claude" }), {}, "one entry left: nothing to pick");
	});

	test("applyPicks: a pick wins over settings, never over --model; the fallback becomes the role's own model", () => {
		const cfg = { ...DEFAULTS, fallbacks: { worker: "anthropic/claude-haiku-5-5:high" } };
		const job: { picks: Picks } = { picks: { asked: ["worker"], models: { worker: "anthropic/claude-haiku-5-5:medium" }, why: { worker: "small" } } };
		const out = applyPicks(cfg, job);
		assert.equal(out.models.worker, "anthropic/claude-haiku-5-5:medium");
		assert.equal(out.fallbacks?.worker, DEFAULTS.models.worker, "the old fallback was the picked model: it becomes the role's own, no error");
		assert.deepEqual(applyPicks(out, job), out, "idempotent");
		assert.equal(applyPicks(cfg, { ...job, models: { worker: "zai/glm-5.3" } }).models.worker, cfg.models.worker);
		const same = applyPicks({ ...DEFAULTS, fallbacks: { worker: "zai/glm-5.3" } }, { picks: { asked: ["worker"], models: { worker: "anthropic/claude-sonnet-5-5:high" }, why: {} } });
		assert.equal(same.fallbacks?.worker, "zai/glm-5.3", "a pick of the role's own model at another level keeps its fallback");
		assert.equal(jobConfig(cfg, job).models.worker, "anthropic/claude-haiku-5-5:medium", "jobConfig lays the picks on");
		assert.equal(applyPicks(cfg, {}), cfg);
	});

	test("pickedWhy says who chose", () => {
		const job = { picks: { asked: ["worker", "reviewer"] as Role[], models: { worker: "w/1" }, why: { worker: "small" }, problem: "no pick for reviewer" } };
		assert.match(pickedWhy(job, "worker", "w/1") ?? "", /chose it: small/);
		assert.match(pickedWhy(job, "reviewer", "r/0") ?? "", /did not pick \(no pick for reviewer\)/);
		assert.equal(pickedWhy(job, "planner", "p/0"), undefined);
		assert.equal(pickedWhy({}, "worker", "w/1"), undefined);
	});

	test("the picker step's why names the job's pick mode (#381)", () => {
		assert.equal(pickedWhy({ pickMode: "cost" }, "picker", "x"), "mode: cost effective (ADR 0037)");
		assert.equal(pickedWhy({}, "picker", "x"), "mode: the best (ADR 0037)");
	});
});

describe("allowSameModelReview: #181 off when the owner says so", () => {
	const W = "anthropic/claude-sonnet-5-5";
	const writer = () => ({ id: "j1", task: "t", repo: "/r", branch: "crew/j1", round: 2, status: "reviewing", costTotal: 0, costCap: 5, steps: [{ role: "worker", round: 1, sessionId: "s", model: W, status: "done", startedAt: "", cost: 0 }] }) as unknown as Job;
	const cfg = { ...DEFAULTS, models: { ...DEFAULTS.models, reviewer: W }, fallbacks: { reviewer: "zai/glm-5.3" } };

	test("on: the reviewer keeps the worker's model, and the PR body says so", () => {
		const job = writer();
		const r = stepModel(job, "reviewer", { ...cfg, allowSameModelReview: true });
		assert.equal(r.model, W);
		assert.match(r.modelWhy ?? "", /allowSameModelReview is on, so the review runs on it \(#181 off\)/);
		assert.equal(job.sameModelReview, "allowed");
		assert.match(prBody(job), /The review used the same model that wrote the code: allowSameModelReview is on \(#181 off\)\./);
		assert.doesNotMatch(prBody(job), /higher reasoning level/);
	});

	test("off (absent): #181 moves the review as before", () => {
		const job = writer();
		assert.equal(stepModel(job, "reviewer", cfg).model, "zai/glm-5.3");
		assert.equal(job.sameModelReview, undefined);
	});
});

describe("review fixes (ADR 0037)", () => {
	test("routableChoices: never once a work step ran (the picker runs at the job's first step only)", () => {
		const cfg = { modelChoices: choices };
		const step = (role: Role) => ({ role, round: 1, sessionId: "s", model: "m", status: "done" as const, startedAt: "", cost: 0 });
		assert.deepEqual(routableChoices(cfg, { steps: [step("planner")] }), {}, "lists added in the middle of a job never move it");
		assert.deepEqual(Object.keys(routableChoices(cfg, { steps: [step("triager")] })), ["worker", "reviewer"], "a triager step has no bash: still the first step");
	});

	test("laterPick: after the plan once, then each round that came back, from the first pick's lists only", () => {
		const step = (role: Role, round = 1) => ({ role, round, sessionId: "s", model: "m", status: "done" as const, startedAt: "", cost: 0 });
		const lists = { planner: ["p/1", "p/2"], ...choices };
		const first: Picks = { asked: ["planner", "worker", "reviewer"], models: {}, why: {}, lists, round: 1 };
		assert.equal(laterPick({ picks: first, steps: [], round: 1 }, false), undefined, "no plan yet");
		assert.deepEqual(laterPick({ picks: first, steps: [step("planner")], round: 1 }, false), { choices, after: "plan" }, "the planner is not asked again");
		const afterPlan: Picks = { ...first, after: "plan" };
		assert.equal(laterPick({ picks: afterPlan, steps: [step("planner")], round: 1 }, false), undefined, "after the plan only once");
		const ran = [step("planner"), step("worker"), step("reviewer")];
		assert.equal(laterPick({ picks: afterPlan, steps: ran, round: 2 }, false), undefined, "a round nobody sent back (a base merge) keeps the picks");
		assert.deepEqual(laterPick({ picks: afterPlan, steps: ran, round: 2 }, true), { choices, after: "review" });
		assert.equal(laterPick({ picks: { ...afterPlan, after: "review", round: 2 }, steps: ran, round: 2 }, true), undefined, "once per round");
		assert.equal(laterPick({ picks: { ...afterPlan, lists: { reviewer: choices.reviewer } }, steps: ran, round: 2 }, true), undefined, "no worker list: nothing to move up");
		assert.equal(laterPick({ picks: { asked: ["worker"], models: {}, why: {} }, steps: [step("planner")], round: 1 }, false), undefined, "a job from before the update: no lists saved, no later pick");
	});

	test("judgeModel lays the job's picks on: the judge never runs on the picked writer's model", () => {
		const job: { picks: Picks } = { picks: { asked: ["worker"], models: { worker: DEFAULTS.models.reviewer }, why: {} } };
		const judge = judgeModel(DEFAULTS, job);
		assert.notEqual(judge.model, DEFAULTS.models.reviewer);
		assert.equal(judgeModel(DEFAULTS).model, DEFAULTS.models.reviewer, "no picks: as before");
	});
});

describe("pastResults: each entry's past results in this folder (#374)", () => {
	const W1 = "anthropic/w1:high";
	const W2 = "anthropic/w2:low";
	const R1 = "openai/r1";
	const lists = { worker: [W1, W2], reviewer: [R1, "zai/r2"] };
	const now = { id: "now", repo: "/repo", createdAt: "2026-11-18T12:00:00.000Z" };
	const step = (role: Role, round: number, model: string, cost = 0, output = ""): Step => ({ role, round, sessionId: "s", model, status: "done", startedAt: "", cost, output });
	let n = 0;
	const past = (steps: Step[], o: Partial<Job> = {}): Job => {
		n++;
		const createdAt = `2026-11-01T00:00:${String(n % 60).padStart(2, "0")}.000Z`;
		return { id: `j${n}`, task: "t", repo: "/repo", branch: "b", status: "done", round: 1, steps, costTotal: 0, costCap: 1, createdAt, updatedAt: "", ...o };
	};
	const line = (lines: string[], entry: string) => lines.find((l) => l.startsWith(`- worker ${entry}:`) || l.startsWith(`- reviewer ${entry}:`));

	test("counts first-review approvals, review rounds and cost per role and entry", () => {
		const j1 = past([step("worker", 1, W1, 0.2), step("reviewer", 1, R1, 0.1, "Verdict: APPROVE")]);
		const j2 = past([step("worker", 1, W1, 0.3), step("reviewer", 1, R1, 0.1, "Verdict: REQUEST CHANGES\n- [must] x"), step("worker", 2, W2, 0.5), step("reviewer", 2, R1, 0.1, "Verdict: APPROVE")]);
		assert.deepEqual(pastResults([j1, j2], now, lists), [
			`- worker ${W1}: 2 jobs, 1 approved by their first review (1.33 expected from those reviewers), 1.5 review rounds, $0.25 per job`,
			`- worker ${W2}: 1 job, 1 approved by their first review (0.67 expected from those reviewers), 1 review rounds, $0.50 per job`,
			`- reviewer ${R1}: 2 jobs, 1 approved by their first review, 1.5 review rounds, $0.15 per job`,
			"- reviewer zai/r2: no past jobs",
		]);
	});

	test("#419: a job whose steps have cost 0 stays out of the mean cost, and an entry with only such jobs is cost unknown", () => {
		const j1 = past([step("worker", 1, W1, 0.4), step("reviewer", 1, R1, 0, "Verdict: APPROVE")]);
		const j2 = past([step("worker", 1, W1, 0), step("reviewer", 1, R1, 0, "Verdict: APPROVE")]);
		const lines = pastResults([j1, j2], now, lists);
		assert.equal(line(lines, W1), `- worker ${W1}: 2 jobs, 2 approved by their first review (2 expected from those reviewers), 1 review rounds, $0.40 per job (1 with no measured cost left out)`);
		assert.equal(line(lines, R1), `- reviewer ${R1}: 2 jobs, 2 approved by their first review, 1 review rounds, cost unknown`);
	});

	test("a planner line does not count the worker's first review (#412)", () => {
		const P1 = "anthropic/p1:high";
		const j1 = past([step("planner", 1, P1, 0.6), step("worker", 1, W1, 0.2), step("reviewer", 1, R1, 0.1, "Verdict: APPROVE")]);
		assert.deepEqual(pastResults([j1], now, { planner: [P1, "a/p2"] }), [`- planner ${P1}: 1 job, $0.60 per job`, "- planner a/p2: no past jobs"]);
		const j2 = past([step("planner", 1, P1, 0.6), step("worker", 1, W1, 0.2), step("reviewer", 1, R1, 0.1, "Verdict: REQUEST CHANGES\n- [must] x")]);
		const two = pastResults([j1, j2], now, { planner: [P1] })[0] ?? "";
		assert.equal(two, `- planner ${P1}: 2 jobs, $0.60 per job`);
		assert.doesNotMatch(two, /approved|review rounds/);
	});

	test("worker and reviewer lines do not change when the planner is in the lists (#412)", () => {
		const P1 = "anthropic/p1:high";
		const j1 = past([step("planner", 1, P1, 0.3), step("worker", 1, W1, 0.2), step("reviewer", 1, R1, 0.1, "Verdict: APPROVE")]);
		const j2 = past([step("planner", 1, P1, 0.3), step("worker", 1, W1, 0.3), step("reviewer", 1, R1, 0.1, "Verdict: REQUEST CHANGES\n- [must] x"), step("worker", 2, W2, 0.5), step("reviewer", 2, R1, 0.1, "Verdict: APPROVE")]);
		assert.deepEqual(pastResults([j1, j2], now, { planner: [P1], worker: [W1, W2], reviewer: [R1, "zai/r2"] }), [
			`- planner ${P1}: 2 jobs, $0.30 per job`,
			`- worker ${W1}: 2 jobs, 1 approved by their first review (1.33 expected from those reviewers), 1.5 review rounds, $0.25 per job`,
			`- worker ${W2}: 1 job, 1 approved by their first review (0.67 expected from those reviewers), 1 review rounds, $0.50 per job`,
			`- reviewer ${R1}: 2 jobs, 1 approved by their first review, 1.5 review rounds, $0.15 per job`,
			"- reviewer zai/r2: no past jobs",
		]);
	});

	test("only done jobs of this folder count", () => {
		const jobs = [past([step("worker", 1, W2)], { status: "needs_human" }), past([step("worker", 1, W2)], { status: "failed" }), past([step("worker", 1, W2)], { repo: "/other" })];
		assert.equal(line(pastResults(jobs, now, lists), W2), `- worker ${W2}: no past jobs`);
		const worktree = past([step("worker", 1, W2), step("reviewer", 1, R1, 0, "Verdict: APPROVE")], { repo: "/wt/x", baseRepo: "/repo" });
		assert.match(line(pastResults([...jobs, worktree], now, lists), W2) ?? "", /: 1 job, 1 approved/, "a worktree job counts for its main checkout");
		assert.match(line(pastResults([worktree], { ...now, repo: "/wt/y", baseRepo: "/repo" }, lists), W2) ?? "", /: 1 job/, "and for a worktree job of the same checkout");
	});

	test("never the job itself or a later job", () => {
		const self = past([step("worker", 1, W2)], { id: "now" });
		const later = past([step("worker", 1, W2)], { createdAt: "2026-11-19T00:00:00.000Z" });
		assert.equal(line(pastResults([self, later], now, lists), W2), `- worker ${W2}: no past jobs`);
	});

	test("only the last 20 done jobs", () => {
		const at = (i: number) => `2026-11-0${1 + Math.floor(i / 10)}T00:00:${String(i).padStart(2, "0")}.000Z`;
		const jobs = Array.from({ length: 21 }, (_, i) => past([step("worker", 1, i === 0 ? W2 : W1)], { createdAt: at(i) }));
		const lines = pastResults(jobs.reverse(), now, lists);
		assert.equal(line(lines, W2), `- worker ${W2}: no past jobs`, "the oldest of 21 is left out, whatever the list order");
		assert.match(line(lines, W1) ?? "", /: 20 jobs,/);
	});

	test("a fallback step counts for the model it ran on", () => {
		const j = past([{ ...step("worker", 1, W2, 0.4), fallbackFrom: { model: W1, reason: "down" } }, step("reviewer", 1, R1, 0, "Verdict: APPROVE")]);
		const lines = pastResults([j], now, lists);
		assert.equal(line(lines, W1), `- worker ${W1}: no past jobs`);
		assert.equal(line(lines, W2), `- worker ${W2}: 1 job, 1 approved by their first review (1 expected from those reviewers), 1 review rounds, $0.40 per job`);
	});

	test("#423: a worker's approvals are set against its reviewers' usual approve rate, so a strict reviewer does not make it look weak", () => {
		const R2 = "zai/r2";
		const W3 = "anthropic/w3:high";
		const ok = "Verdict: APPROVE";
		const no = "Verdict: REQUEST CHANGES\n- [must] x";
		// R1 is lenient (approves 3 of 4 first reviews here), R2 strict (1 of 4). W1 ran under R2 only, W2 under R1 only.
		const jobs = [
			past([step("worker", 1, W1), step("reviewer", 1, R2, 0, ok)]),
			past([step("worker", 1, W1), step("reviewer", 1, R2, 0, no)]),
			past([step("worker", 1, W2), step("reviewer", 1, R1, 0, ok)]),
			past([step("worker", 1, W2), step("reviewer", 1, R1, 0, ok)]),
			past([step("worker", 1, W3), step("reviewer", 1, R1, 0, ok)]),
			past([step("worker", 1, W3), step("reviewer", 1, R1, 0, no)]),
			past([step("worker", 1, W3), step("reviewer", 1, R2, 0, no)]),
			past([step("worker", 1, W3), step("reviewer", 1, R2, 0, no)]),
		];
		const lines = pastResults(jobs, now, { worker: [W1, W2, W3] });
		assert.equal(line(lines, W1), `- worker ${W1}: 2 jobs, 1 approved by their first review (0.5 expected from those reviewers), 1 review rounds, cost unknown`, "1 of 2 under a strict reviewer: above what it expects");
		assert.equal(line(lines, W2), `- worker ${W2}: 2 jobs, 2 approved by their first review (1.5 expected from those reviewers), 1 review rounds, cost unknown`);
		assert.equal(line(lines, W3), `- worker ${W3}: 4 jobs, 1 approved by their first review (2 expected from those reviewers), 1 review rounds, cost unknown`);
		const reviewer = pastResults(jobs, now, { reviewer: [R1, R2] });
		assert.doesNotMatch(reviewer.join("\n"), /expected/, "the reviewer lines do not change");
		// Two worker models in one round (a fallback) share one review: it counts once in the rate.
		const shared = past([step("worker", 1, W1), { ...step("worker", 1, W2), fallbackFrom: { model: W1, reason: "down" } }, step("reviewer", 1, R2, 0, ok)]);
		assert.match(line(pastResults([shared, jobs[1]], now, { worker: [W1] }), W1) ?? "", /\(1 expected from those reviewers\)/, "R2: 1 of 2, not 2 of 3");
	});

	test("a REQUEST CHANGES with no [must] item counts as approved", () => {
		const j = past([step("worker", 1, W1), step("reviewer", 1, R1, 0, "Verdict: REQUEST CHANGES\n- [nit] a name")]);
		assert.match(line(pastResults([j], now, lists), W1) ?? "", /: 1 job, 1 approved by their first review/);
		const unreviewed = past([step("worker", 1, W1)]);
		assert.match(line(pastResults([unreviewed], now, lists), W1) ?? "", /: 1 job, 0 approved by their first review, 0 review rounds/, "no review: not approved");
	});
});

describe("costRanks: each entry's relative cost (#410)", () => {
	let n = 0;
	const step = (role: Role, model: string, cost: number, status: Step["status"] = "done"): Step => ({ role, round: 1, sessionId: "s", model, status, startedAt: "", cost, output: "" });
	const job = (steps: Step[], o: Partial<Job> = {}): Job => {
		n++;
		return { id: `c${n}`, task: "t", repo: "/repo", branch: "b", status: "done", round: 1, steps, costTotal: 0, costCap: 1, createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "", ...o };
	};
	const W = ["a/cheap:high", "a/mid:high", "a/dear:high"];

	test("orders the entries by the median step cost of the role, over folders", () => {
		const jobs = [
			job([step("worker", W[0], 0.1)]),
			job([step("worker", W[1], 0.5)], { repo: "/other" }),
			job([step("worker", W[2], 0.9)]),
			job([step("worker", W[2], 0.3), step("worker", W[2], 0.5), step("worker", W[2], 2)]),
			job([step("worker", W[2], 0.7)]),
		];
		const r = costRanks(jobs, { worker: W }).worker;
		assert.deepEqual(r?.get(W[0]), { rank: 1, of: 3, median: 0.1 });
		assert.deepEqual(r?.get(W[1]), { rank: 2, of: 3, median: 0.5 });
		assert.equal(r?.get(W[2])?.median, 0.7, "five steps 0.9 0.3 0.5 2 0.7: the middle one is 0.7");
		assert.equal(r?.get(W[2])?.rank, 3);
	});

	test("an even count of steps: the median is the mean of the two middle values", () => {
		const r = costRanks([job([step("worker", W[0], 0.2), step("worker", W[0], 0.4), step("worker", W[0], 5), step("worker", W[0], 0.1)])], { worker: W }).worker;
		assert.ok(Math.abs((r?.get(W[0])?.median ?? 0) - 0.3) < 1e-9);
	});

	test("#419: a step with cost 0 is an unmeasured spend, not a cheap one: it stays out of the median", () => {
		const jobs = [job([step("worker", W[0], 0), step("worker", W[0], 0), step("worker", W[0], 0.8)]), job([step("worker", W[1], 0.5)]), job([step("worker", W[2], 0)])];
		const r = costRanks(jobs, { worker: W }).worker;
		assert.deepEqual(r?.get(W[1]), { rank: 1, of: 2, median: 0.5 }, "the measured entry ranks first");
		assert.deepEqual(r?.get(W[0]), { rank: 2, of: 2, median: 0.8 }, "two zeros and 0.8: the median is 0.8, not 0");
		assert.equal(r?.get(W[2]), undefined, "only unmeasured steps: cost unknown");
		assert.equal(costLines({ worker: r }).worker?.at(-1), `- ${W[2]} (cost unknown)`);
	});

	test("an entry with no steps ranks just above the same model at a lower level", () => {
		const list = ["a/m:low", "a/m:high", "a/n:high"];
		const r = costRanks([job([step("worker", "a/m:low", 0.3), step("worker", "a/n:high", 2)])], { worker: list }).worker;
		assert.deepEqual(r?.get("a/m:low"), { rank: 1, of: 3, median: 0.3 });
		assert.deepEqual(r?.get("a/m:high"), { rank: 2, of: 3, above: "a/m:low" });
		assert.equal(r?.get("a/n:high")?.rank, 3);
	});

	test("with only a higher level known, an entry with no steps ranks just below it", () => {
		const r = costRanks([job([step("worker", "a/m:high", 1)])], { worker: ["a/m:low", "a/m:high"] }).worker;
		assert.deepEqual(r?.get("a/m:low"), { rank: 1, of: 2, below: "a/m:high" });
		assert.equal(r?.get("a/m:high")?.rank, 2);
	});

	test("an entry with no steps and no same model with data has no rank", () => {
		const r = costRanks([job([step("worker", "a/m:low", 0.3)])], { worker: ["a/m:low", "z/other:high", "a/m"] }).worker;
		assert.equal(r?.has("z/other:high"), true);
		assert.equal(r?.get("z/other:high"), undefined);
		assert.equal(r?.get("a/m"), undefined, "no level on the entry: no rank");
		assert.equal(r?.get("a/m:low")?.of, 1);
	});

	test("only done steps of the role count, in every folder and every job status", () => {
		const jobs = [job([step("worker", W[0], 9, "failed")]), job([step("worker", W[0], 0.2)], { status: "failed", repo: "/other" }), job([step("reviewer", W[0], 7)])];
		assert.equal(costRanks(jobs, { worker: W }).worker?.get(W[0])?.median, 0.2);
	});

	test("equal medians share a rank", () => {
		const r = costRanks([job([step("worker", W[0], 0.5), step("worker", W[1], 0.5), step("worker", W[2], 1)])], { worker: W }).worker;
		assert.equal(r?.get(W[0])?.rank, 1);
		assert.equal(r?.get(W[1])?.rank, 1);
		assert.equal(r?.get(W[2])?.rank, 3);
	});
});

describe("costLines and readPickFacts (#410)", () => {
	const now = { id: "now", repo: "/repo", createdAt: "2026-11-18T12:00:00.000Z" };
	const S = "anthropic/claude-sonnet-5-5:high";
	const done = (model: string, cost: number): Step => ({ role: "worker", round: 1, sessionId: "s", model, status: "done", startedAt: "", cost, output: "" });
	const job = (id: string, steps: Step[]): Job => ({ id, task: "t", repo: "/repo", branch: "b", status: "done", round: 1, steps, costTotal: 0, costCap: 1, createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "" });
	const list = ["x/low:high", S, "x/top:high", "z/none:high"];
	const jobs = [job("a", [done("x/low:high", 0.1), done(S, 0.61), done("x/top:high", 3)])];

	test("a line per entry: cheapest first, the entries with no rank last", () => {
		assert.deepEqual(costLines(costRanks(jobs, { worker: list })).worker, [
			"- x/low:high (cost rank 1 of 3, median $0.10 per step)",
			`- ${S} (cost rank 2 of 3, median $0.61 per step)`,
			"- x/top:high (cost rank 3 of 3, median $3.00 per step)",
			"- z/none:high (cost unknown)",
		]);
	});

	test("an entry with no steps says which entry of the same model it is placed against", () => {
		const l = costLines(costRanks([job("b", [done("a/m:low", 0.3), done("a/n:high", 2)])], { worker: ["a/m:low", "a/m:high", "a/n:high"] })).worker;
		assert.equal(l?.[1], "- a/m:high (cost rank 2 of 3, no steps yet: it costs more than a/m:low, the same model at a lower level)");
		const h = costLines(costRanks([job("c", [done("a/m:high", 1)])], { worker: ["a/m:low", "a/m:high"] })).worker;
		assert.equal(h?.[0], "- a/m:low (cost rank 1 of 2, no steps yet: it costs less than a/m:high, the same model at a higher level)");
	});

	test("readPickFacts gives the past lines and the entry lines, and reads the job files once", () => {
		let reads = 0;
		const f = readPickFacts(() => (reads++, jobs), now, { worker: list, reviewer: ["r/a:low", "r/b:low"] });
		assert.equal(reads, 1);
		assert.equal(f.past.length, 6);
		assert.equal(f.entries.worker?.length, 4);
		assert.equal(f.ranks?.worker?.get(S)?.rank, 2, "the ladder's cost order (#414)");
		assert.deepEqual(f.entries.reviewer, ["- r/a:low (cost unknown)", "- r/b:low (cost unknown)"]);
	});

	test("job files crew cannot read: the past line says so, every entry is cost unknown, nothing throws", () => {
		const f = readPickFacts(() => {
			throw new Error("EACCES");
		}, now, { worker: list });
		assert.equal(f.past.length, 1);
		assert.match(f.past[0], /^past results unknown: .*EACCES/);
		assert.deepEqual(f.entries.worker, list.map((m) => `- ${m} (cost unknown)`));
	});

	test("a job file that parses but has no steps: every entry is cost unknown, the past lines stay, nothing throws", () => {
		const noSteps = { id: "bad", repo: "/other", status: "done", createdAt: "2026-11-01T00:00:00.000Z" } as unknown as Job;
		const f = readPickFacts(() => [...jobs, noSteps], now, { worker: list });
		assert.deepEqual(f.entries.worker, list.map((m) => `- ${m} (cost unknown)`));
		assert.equal(f.past.length, list.length, "a job of another folder never stopped the past lines, and still does not");
		assert.ok(f.past.every((l) => !l.startsWith("past results unknown")));
	});

	test("the job's own steps never count (a bench replay must not see its own result)", () => {
		const f = readPickFacts(() => [job("now", [done(S, 5)])], now, { worker: list });
		assert.ok(f.entries.worker?.every((l) => l.endsWith("(cost unknown)")));
	});
});
