import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { beats, countMusts, type Edit, Improver, parseEdits, type TrialEnv } from "../src/improve.ts";
import { Store } from "../src/store.ts";
import type { Engine, Job, StepRequest, StepResult } from "../src/types.ts";

const home = mkdtempSync(join(tmpdir(), "crew-imp-"));
const pi = join(home, "pi");
mkdirSync(join(pi, "skills", "writer"), { recursive: true });
writeFileSync(join(pi, "skills", "writer", "SKILL.md"), "# Writer\n- Plain words.\n- Commands in code blocks.\n");
after(() => rmSync(home, { recursive: true, force: true }));

const store = new Store(join(home, "crew"));
function finishedJob(): Job {
	const now = new Date().toISOString();
	const job: Job = {
		id: `j${Math.random().toString(36).slice(2, 8)}`, task: "add Quick start", repo: "/repo", branch: "crew/x", status: "done", round: 3,
		steps: [
			{ role: "planner", round: 1, sessionId: "p", model: "m", status: "done", startedAt: now, cost: 0.05, output: "PLAN" },
			{ role: "worker", round: 1, sessionId: "w", model: "m", status: "done", startedAt: now, cost: 0.05, output: "did it", headBefore: "base" },
			{ role: "reviewer", round: 1, sessionId: "r", model: "m", status: "done", startedAt: now, cost: 0.05, output: "Verdict: REQUEST CHANGES\n- [must] commands not runnable" },
		],
		costTotal: 0.28, costCap: 5, createdAt: now, updatedAt: now, verdict: "APPROVE",
	};
	store.save(job);
	return job;
}

const goodEdit = { file: "skills/writer/SKILL.md", find: "- Commands in code blocks.", replace: "- Commands in code blocks, copy-paste runnable (no <placeholders>).", reason: "reviewer asked twice for runnable commands" };

/** Coach replies with `coach`; trial reviewers answer per skills folder (edited or not). */
class FakeEngine implements Engine {
	calls: StepRequest[] = [];
	private readonly coach: string;
	private readonly review: (skillsDir?: string) => string;
	private readonly cost: number;
	constructor(coach: string, review: (skillsDir?: string) => string, cost = 0.1) {
		this.coach = coach;
		this.review = review;
		this.cost = cost;
	}
	async runStep(req: StepRequest): Promise<StepResult> {
		this.calls.push(req);
		if (req.role === "coach") return { text: this.coach, cost: this.cost };
		if (req.role === "reviewer") return { text: this.review(req.skillsDir), cost: this.cost };
		return { text: "worked", cost: this.cost };
	}
}

class FakeEnv implements TrialEnv {
	committed?: { branch: string; edits: Edit[]; message: string };
	async worktree(_repo: string, _base: string, _branch: string, name: string) {
		return `/trials/${name}`;
	}
	heads = new Map<string, number>();
	noCommits = false;
	async headOf(path: string) {
		const n = (this.heads.get(path) ?? 0) + (this.noCommits ? 0 : 1);
		this.heads.set(path, n);
		return `h${n}`;
	}
	async skillsCopy(_pi: string, name: string, edit?: Edit) {
		return edit ? `/trials/${name}-pi/EDITED` : `/trials/${name}-pi/plain`;
	}
	async commitEdits(_pi: string, branch: string, edits: Edit[], message: string) {
		this.committed = { branch, edits, message };
	}
}

const json = (edits: unknown) => "Here you go:\n```json\n" + JSON.stringify(edits) + "\n```";

describe("crew improve", () => {
	test("a winning edit is committed to a local branch with the evidence; nothing is pushed", async () => {
		const engine = new FakeEngine(json([goodEdit]), (dir) => (dir?.endsWith("EDITED") ? "Verdict: APPROVE" : "Verdict: REQUEST CHANGES\n- [must] x"));
		const env = new FakeEnv();
		const run = await new Improver(store, engine, env, () => DEFAULTS).run(finishedJob().id, pi);
		assert.equal(run.status, "proposed");
		assert.deepEqual(run.winners, [0]);
		assert.match(env.committed!.branch, /^improve\//);
		assert.match(env.committed!.message, /baseline: verdict REQUEST CHANGES, must 1/);
		assert.match(env.committed!.message, /edit 1: verdict APPROVE, must 0/);
		assert.deepEqual(engine.calls.map((c) => c.role), ["coach", "worker", "reviewer", "worker", "reviewer"]);
		assert.ok(engine.calls.filter((c) => c.role !== "coach").every((c) => c.skillsDir), "trials use their own skills folder");
		const workers = engine.calls.filter((c) => c.role === "worker");
		assert.ok(workers.every((c) => /read these skill files/.test(c.prompt) && c.prompt.replace(/\\/g, "/").includes("skills/writer/SKILL.md")), "baseline and edits read the same skill files");
		assert.equal(engine.calls[0].tools.some((t) => ["bash", "edit", "write"].includes(t)), false, "coach is read-only");
	});

	test("no edit beats the baseline -> no_winner, nothing committed", async () => {
		const engine = new FakeEngine(json([goodEdit]), () => "Verdict: APPROVE");
		const env = new FakeEnv();
		const run = await new Improver(store, engine, env, () => DEFAULTS).run(finishedJob().id, pi);
		assert.equal(run.status, "no_winner");
		assert.equal(env.committed, undefined);
	});

	test("trial workers run in their worktree, and a trial without commits is not scored (live run bug)", async () => {
		const engine = new FakeEngine(json([goodEdit]), () => "Verdict: APPROVE");
		const env = new FakeEnv();
		env.noCommits = true;
		const run = await new Improver(store, engine, env, () => DEFAULTS).run(finishedJob().id, pi);
		assert.ok(engine.calls.filter((c) => c.role === "worker").every((c) => c.cwd.startsWith("/trials/") && c.prompt.includes("/trials/")), "worker cwd and prompt use the trial folder");
		assert.ok(run.trials.every((t) => /no commits/.test(t.error ?? "")));
		assert.equal(run.status, "no_winner");
		assert.equal(env.committed, undefined);
	});

	test("cost cap stops trials", async () => {
		const engine = new FakeEngine(json([goodEdit]), () => "Verdict: APPROVE", 2);
		const run = await new Improver(store, engine, new FakeEnv(), () => DEFAULTS).run(finishedJob().id, pi);
		assert.equal(run.status, "over_budget");
	});

	test("coach edits outside skills, or with non-matching text, are rejected", () => {
		const read = (f: string) => (f === "skills/writer/SKILL.md" ? "# Writer\n- Plain words.\n- Plain words.\n" : undefined);
		const { edits, rejected } = parseEdits(
			json([
				{ file: "extensions/permission-gate.ts", find: "x", replace: "y", reason: "r" },
				{ file: "../../.pi/agent/AGENTS.md", find: "x", replace: "y", reason: "r" },
				{ file: "skills/writer/SKILL.md", find: "- Plain words.", replace: "y", reason: "appears twice" },
				{ file: "skills/writer/SKILL.md", find: "missing text", replace: "y", reason: "r" },
				{ file: "skills/nope/SKILL.md", find: "x", replace: "y", reason: "r" },
				{ file: "skills/writer/SKILL.md", find: "# Writer", replace: "z".repeat(700), reason: "too big" },
			]),
			read,
		);
		assert.equal(edits.length, 0);
		assert.equal(rejected.length, 3, "only the first 3 are considered");
		assert.match(rejected.map((r) => r.why).join("|"), /not an editable skill file/);
		const many = parseEdits(json([goodEdit, goodEdit, goodEdit, goodEdit]), () => "x\n- Commands in code blocks.\n");
		assert.equal(many.edits.length, 3, "at most 3 edits");
		assert.equal(parseEdits("no json here", () => "").edits.length, 0);
	});

	test("scoring: approve beats non-approve; fewer musts beats more; cost blow-up never wins; errors never win", () => {
		const base = { label: "b", musts: 2, cost: 0.2, verdict: "REQUEST CHANGES" };
		assert.equal(beats({ label: "c", musts: 0, cost: 0.2, verdict: "APPROVE" }, base), true);
		assert.equal(beats({ label: "c", musts: 1, cost: 0.2, verdict: "REQUEST CHANGES" }, base), true);
		assert.equal(beats({ label: "c", musts: 2, cost: 0.2, verdict: "REQUEST CHANGES" }, base), false);
		assert.equal(beats({ label: "c", musts: 0, cost: 0.9, verdict: "APPROVE" }, base), false);
		assert.equal(beats({ label: "c", musts: 0, cost: 0.1, verdict: "APPROVE", error: "x" }, base), false);
		assert.equal(countMusts("Verdict: REQUEST CHANGES\n- [must] a\n- [should] b\n1. **Must** c"), 2);
	});

	test("refuses jobs without a plan and a worker step", async () => {
		const job = finishedJob();
		job.steps = job.steps.filter((s) => s.role !== "worker");
		store.save(job);
		await assert.rejects(new Improver(store, new FakeEngine("", () => ""), new FakeEnv(), () => DEFAULTS).run(job.id, pi), /nothing|no completed plan or worker/);
	});
});
