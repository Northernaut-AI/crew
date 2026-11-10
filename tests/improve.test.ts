import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { TEST_CHECK, validateCheck } from "../src/improve/checks.ts";
import { editKind, MAX_SKILL_CHARS, parseCoach } from "../src/improve/coach.ts";
import { applyEdit, safeGitArgs } from "../src/improve/env.ts";
import { Improver, knownBad, knownGood, SAMPLES, SMALL_EDIT_CHARS, SMALL_EDIT_SAMPLES } from "../src/improve/index.ts";
import { countMusts, judgeReviewerArm, judgeWorkerArm } from "../src/improve/score.ts";
import type { Check, Edit, ReviewSample, Sample, TrialEnv } from "../src/improve/types.ts";
import { Store } from "../src/store.ts";
import { FakeDocker } from "./fake-docker.ts";
import type { Engine, Job, StepRequest, StepResult } from "../src/types.ts";
import { isLesson, judgePrompt, MANY_ROUNDS } from "../src/improve/jobs.ts";

const home = mkdtempSync(join(tmpdir(), "crew-imp2-"));
const pi = join(home, "pi");
for (const s of ["writer", "planner", "reviewer"]) {
	mkdirSync(join(pi, "skills", s), { recursive: true });
	writeFileSync(join(pi, "skills", s, "SKILL.md"), `# ${s}\n- Rule A for ${s}.\n- Rule B for ${s}.\n`);
}
after(() => rmSync(home, { recursive: true, force: true }));
const store = new Store(join(home, "crew"));
const trials = join(realpathSync(home), "trials");

function finishedJob(extra: Partial<Job> = {}): Job {
	const now = new Date().toISOString();
	const job: Job = {
		id: `j${Math.random().toString(36).slice(2, 8)}`, task: "add Quick start", repo: "/repo", branch: "crew/x", status: "done", round: 2,
		steps: [
			{ role: "planner", round: 1, sessionId: "p", model: "m", status: "done", startedAt: now, cost: 0.05, output: "PLAN" },
			{ role: "worker", round: 1, sessionId: "w1", model: "m", status: "done", startedAt: now, cost: 0.05, output: "did it", headBefore: "base", headAfter: "bad1" },
			{ role: "reviewer", round: 1, sessionId: "r1", model: "m", status: "done", startedAt: now, cost: 0.05, output: "Verdict: REQUEST CHANGES\n- [must] setup fails" },
			{ role: "worker", round: 2, sessionId: "w2", model: "m", status: "done", startedAt: now, cost: 0.05, output: "fixed", headBefore: "bad1", headAfter: "good1" },
			{ role: "reviewer", round: 2, sessionId: "r2", model: "m", status: "done", startedAt: now, cost: 0.05, output: "Verdict: APPROVE" },
		],
		costTotal: 0.25, costCap: 5, createdAt: now, updatedAt: now, verdict: "APPROVE", reviewedSha: "good1", ...extra,
	};
	store.save(job);
	return job;
}

const writerEdit = { file: "skills/writer/SKILL.md", find: "- Rule A for writer.", replace: "- Rule A for writer, runnable.", reason: "r" };
const plannerEdit = { file: "skills/planner/SKILL.md", find: "- Rule A for planner.", replace: "- Rule A for planner, run the steps.", reason: "r" };
const reviewerEdit = { file: "skills/reviewer/SKILL.md", find: "- Rule A for reviewer.", replace: "- Rule A for reviewer, try a fresh clone.", reason: "r" };
const reply = (edits: unknown[], checks: unknown[] = [{ name: "setup parses", command: "bash -n scripts/setup.sh" }]) =>
	"```json\n" + JSON.stringify({ edits, checks }) + "\n```";

/**
 * Fake model: the coach returns `coachReply`. Workers "commit". A run's quality depends on whether its
 * skills folder is EDITED: `quality(edited, role, target)` returns the reviewer/judge text.
 */
class FakeEngine implements Engine {
	calls: StepRequest[] = [];
	coachReply: string;
	quality: (edited: boolean, role: string, cwd: string) => string;
	env?: FakeEnv;
	/** The worker leaves its changes uncommitted: the permission gate blocked git commit (Jev unavailable, #69). */
	gateBlocksCommit = false;
	constructor(coachReply: string, quality: (edited: boolean, role: string, cwd: string) => string) {
		this.coachReply = coachReply;
		this.quality = quality;
	}
	async runStep(req: StepRequest): Promise<StepResult> {
		this.calls.push(req);
		// Edited skills, or work that was done with edited skills (what the fixed judge sees).
		const edited = !!req.skillsDir?.includes("EDITED") || !!this.env?.editedWork.has(req.cwd);
		if (req.role === "coach") return { text: this.coachReply, cost: 0.1 };
		if (req.role === "worker") {
			// Sandboxed: .git is read-only in the container, so the worker only leaves changes; improve commits them.
			const leaves = req.sandbox || this.gateBlocksCommit;
			if (leaves) this.env?.dirty.add(req.cwd);
			else this.env?.commit(req.cwd, edited);
			if (leaves && edited) this.env?.editedWork.add(req.cwd);
			return { text: "worked", cost: 0.05 };
		}
		if (req.role === "planner") return { text: edited ? "PLAN+" : "PLAN", cost: 0.05 };
		return { text: this.quality(edited, req.role, req.cwd), cost: 0.05 };
	}
}

class FakeEnv implements TrialEnv {
	heads = new Map<string, string>();
	editedWork = new Set<string>();
	committed?: { branch: string; edits: Edit[]; message: string };
	checksPassForEdited = true;
	branches = new Map<string, string>();
	tamperAfter = Infinity;
	prints = 0;
	async fingerprint(repo: string) {
		this.prints++;
		return this.prints > this.tamperAfter ? `${repo}:changed` : `${repo}:clean`;
	}
	async worktree(_repo: string, sha: string, branch: string, name: string) {
		const p = join(trials, name);
		mkdirSync(join(p, ".git"), { recursive: true }); // a sandbox trial needs a top folder with .git
		this.heads.set(p, sha);
		this.branches.set(p, branch);
		return p;
	}
	async branchOf(p: string) { return this.branches.get(p) ?? ""; }
	async headOf(p: string) { return this.heads.get(p) ?? "x"; }
	dirty = new Set<string>();
	crewCommits: string[] = [];
	async commitAll(p: string, message: string) {
		if (!this.dirty.delete(p)) return false;
		this.crewCommits.push(message);
		this.heads.set(p, `${this.heads.get(p)}+c`);
		return true;
	}
	commit(p: string, edited: boolean) {
		this.heads.set(p, `${this.heads.get(p)}+c`);
		if (edited) this.editedWork.add(p);
	}
	async skillsCopy(_pi: string, name: string, edit?: Edit) {
		return edit ? `/trials/${name}-pi/EDITED/skills` : `/trials/${name}-pi/skills`;
	}
	async runCheck(cwd: string, _c: Check) {
		return this.checksPassForEdited && this.editedWork.has(cwd);
	}
	async commitEdits(_pi: string, branch: string, edits: Edit[], message: string) { this.committed = { branch, edits, message }; }
}

function make(coachReply: string, quality: (edited: boolean, role: string, cwd: string) => string) {
	const engine = new FakeEngine(coachReply, quality);
	const env = new FakeEnv();
	engine.env = env;
	return { engine, env, improver: new Improver(store, engine, env, () => DEFAULTS, 3) };
}

test("the judge reads the job's own change: a three-dot diff leaves out a base merged in (#131)", () => {
	assert.match(judgePrompt("t", "abc1234"), /Review git diff abc1234\.\.\.HEAD in this folder/);
});

describe("crew improve v2", () => {
	test("worker edit that passes more objective checks wins; 3 samples per arm; nothing pushed", async () => {
		const { engine, env, improver } = make(reply([writerEdit]), () => "Verdict: APPROVE");
		const run = await improver.run(finishedJob().id, pi);
		assert.equal(run.status, "proposed", run.note);
		assert.deepEqual(run.winners, [0]);
		assert.equal(run.arms.length, 2);
		assert.ok(run.arms.every((a) => a.samples.length === 3));
		assert.match(run.arms[1].why, /passes at least one more check/);
		assert.match(env.committed!.branch, /^improve\//);
		assert.match(env.committed!.message, /Each arm: 3 runs/);
	});

	test("the judge is fixed: every judge run uses the unchanged skills, even for edited arms", async () => {
		const { engine, improver } = make(reply([writerEdit]), () => "Verdict: APPROVE");
		await improver.run(finishedJob().id, pi);
		const judges = engine.calls.filter((c) => c.sessionId.endsWith("-judge") && !c.sessionId.includes("-replay-"));
		assert.equal(judges.length, 6);
		assert.ok(judges.every((c) => !c.skillsDir!.includes("EDITED") && c.skillsDir!.includes("-judge-pi")), "judge never uses edited skills");
		const workers = engine.calls.filter((c) => c.role === "worker");
		assert.ok(workers.every((c) => /read these skill files/.test(c.prompt)), "baseline and edit read the same files");
	});

	test("planner edit reruns the planner in every sample (v1 reused the old plan)", async () => {
		const { engine, improver } = make(reply([plannerEdit]), () => "Verdict: APPROVE");
		const run = await improver.run(finishedJob().id, pi);
		const planners = engine.calls.filter((c) => c.role === "planner" && !c.sessionId.includes("-replay-"));
		assert.equal(planners.length, 6, "3 baseline + 3 edited");
		assert.equal(run.arms[0].label, "baseline (planner)");
	});

	test("reviewer edit is scored on catching the known-bad commit without false alarms on the known-good one", async () => {
		const quality = (edited: boolean, _role: string, cwd: string) =>
			cwd.includes("-bad") ? (edited ? "Verdict: REQUEST CHANGES\n- [must] setup fails" : "Verdict: APPROVE") : "Verdict: APPROVE";
		const { engine, improver } = make(reply([reviewerEdit], []), quality);
		const run = await improver.run(finishedJob().id, pi);
		assert.equal(run.status, "proposed", run.note);
		assert.match(run.arms[1].why, /catches the real problems clearly more often/);
		assert.equal(engine.calls.filter((c) => c.role === "worker").length, 0, "reviewer edits need no worker runs");
	});

	test("a stricter reviewer that also flags the good commit does not win", async () => {
		const quality = (edited: boolean) => (edited ? "Verdict: REQUEST CHANGES\n- [must] nitpick" : "Verdict: APPROVE");
		const run = await make(reply([reviewerEdit], []), quality).improver.run(finishedJob().id, pi);
		assert.equal(run.status, "no_winner");
	});

	test("no difference between arms -> no_winner, nothing committed", async () => {
		const { env, improver } = make(reply([writerEdit]), () => "Verdict: APPROVE");
		env.checksPassForEdited = false;
		const run = await improver.run(finishedJob().id, pi);
		assert.equal(run.status, "no_winner");
		assert.equal(env.committed, undefined);
		assert.match(run.arms[1].why, /not clearly better/);
	});

	test("replay drops a winner that makes another past job worse", async () => {
		finishedJob({ repo: "/other" });
		const quality = (edited: boolean, _r: string, cwd: string) => (cwd.includes("replay") && edited ? "Verdict: REQUEST CHANGES\n- [must] broke it" : "Verdict: APPROVE");
		const run = await make(reply([writerEdit]), quality).improver.run(finishedJob().id, pi);
		assert.ok(run.replay.some((r) => r.worse));
		assert.equal(run.status, "no_winner");
	});

	test("only finished, approved jobs can be learned from (review round 1)", async () => {
		const { improver } = make(reply([writerEdit]), () => "Verdict: APPROVE");
		await assert.rejects(improver.run(finishedJob({ status: "needs_human", verdict: "REQUEST CHANGES" }).id, pi), /finished, approved/);
	});

	test("a worker that leaves its trial branch is not scored (review round 1)", async () => {
		const { engine, env, improver } = make(reply([writerEdit]), () => "Verdict: APPROVE");
		const orig = engine.runStep.bind(engine);
		engine.runStep = async (req) => {
			const r = await orig(req);
			if (req.role === "worker") env.branches.set(req.cwd, "main");
			return r;
		};
		const run = await improver.run(finishedJob().id, pi);
		assert.ok(run.arms.flatMap((a) => a.samples).every((x) => /left its trial branch/.test(x.error ?? "")));
		assert.equal(run.status, "no_winner");
	});

	test("a sandboxed worker on another branch: crew commits nothing, as that branch is the person's (review B)", async () => {
		const { engine, env, improver } = make(reply([writerEdit]), () => "Verdict: APPROVE");
		engine.gateBlocksCommit = true; // the worker leaves its changes: crew would commit them
		const orig = engine.runStep.bind(engine);
		engine.runStep = async (req) => {
			const r = await orig(req);
			if (req.role === "worker") env.branches.set(req.cwd, "feature-x");
			return r;
		};
		const run = await improver.run(finishedJob().id, pi);
		assert.ok(run.arms.flatMap((a) => a.samples).every((x) => /nothing committed/.test(x.error ?? "")));
		assert.deepEqual(env.crewCommits, []);
	});

	test("a trial that changes the real repo stops the whole run (review round 2)", async () => {
		const { env, improver } = make(reply([writerEdit]), () => "Verdict: APPROVE");
		env.tamperAfter = 3;
		const run = await improver.run(finishedJob().id, pi);
		assert.equal(run.status, "failed");
		assert.match(run.note ?? "", /changed the real repo/);
		assert.equal(env.committed, undefined);
	});

	test("a judge without a verdict is not scored (review round 2)", async () => {
		const run = await make(reply([writerEdit]), () => "looks fine to me").improver.run(finishedJob().id, pi);
		assert.ok(run.arms.flatMap((a) => a.samples).every((x) => /no verdict/.test(x.error ?? "")));
		assert.equal(run.status, "no_winner");
	});

	test("replay errors are inconclusive and drop the winner (review round 2)", async () => {
		finishedJob({ repo: "/other2" });
		const { engine, improver } = make(reply([writerEdit]), () => "Verdict: APPROVE");
		const orig = engine.runStep.bind(engine);
		engine.runStep = async (req) => {
			if (req.sessionId.includes("-replay-") && req.role === "worker") throw new Error("pi exited 1");
			return orig(req);
		};
		const run = await improver.run(finishedJob().id, pi);
		assert.ok(run.replay.length > 0 && run.replay.every((r) => r.inconclusive));
		assert.equal(run.status, "no_winner");
		assert.ok(run.failedStepCost > 0, "failed steps are counted toward the cap");
	});

	test("cost cap stops the run", async () => {
		const { engine, improver } = make(reply([writerEdit, plannerEdit, reviewerEdit]), () => "Verdict: APPROVE");
		engine.runStep = async (req) => ({ text: req.role === "coach" ? engine.coachReply : "Verdict: APPROVE", cost: 3 });
		const run = await improver.run(finishedJob().id, pi);
		assert.equal(run.status, "over_budget");
	});
});

describe("edit application safety (review round 2)", () => {
	test("refuses to edit through a symlinked skill folder", (t) => {
		const root = mkdtempSync(join(tmpdir(), "crew-sym-"));
		const outside = mkdtempSync(join(tmpdir(), "crew-out-"));
		mkdirSync(join(root, "skills"));
		writeFileSync(join(outside, "SKILL.md"), "- Rule A for writer.\n");
		try {
			symlinkSync(outside, join(root, "skills", "writer"), "junction");
		} catch {
			t.skip("cannot create junctions here");
			return;
		}
		assert.throws(() => applyEdit(root, writerEdit), /symlink|escapes/);
		assert.equal(readFileSync(join(outside, "SKILL.md"), "utf8"), "- Rule A for writer.\n", "file outside skills untouched");
		rmSync(root, { recursive: true, force: true });
		rmSync(outside, { recursive: true, force: true });
	});
	test("applies a normal edit", () => {
		const root = mkdtempSync(join(tmpdir(), "crew-ok-"));
		mkdirSync(join(root, "skills", "writer"), { recursive: true });
		writeFileSync(join(root, "skills", "writer", "SKILL.md"), "x\n- Rule A for writer.\n");
		applyEdit(root, writerEdit);
		assert.match(readFileSync(join(root, "skills", "writer", "SKILL.md"), "utf8"), /runnable/);
		rmSync(root, { recursive: true, force: true });
	});
});

describe("review round 3", () => {
	test("git checks disable external diff, textconv, fsmonitor, hooks and pager", () => {
		const a = safeGitArgs(["diff", "--check"]);
		for (const x of ["diff.external=", "core.fsmonitor=false", "--no-ext-diff", "--no-textconv", "core.pager=cat"]) assert.ok(a.includes(x), x);
		assert.ok(a.some((x) => x.startsWith("core.hooksPath=")));
		assert.equal(a[a.indexOf("diff") + 1], "--no-ext-diff");
		assert.ok(!safeGitArgs(["status"]).includes("--no-ext-diff"), "status gets no diff-only flags");
	});
	test("an edit cannot win against a baseline whose runs all failed", () => {
		const ok = (checksPassed: number): Sample => ({ n: 0, checksPassed, checksTotal: 2, verdict: "APPROVE", musts: 0, cost: 0.1 });
		const failed: Sample = { n: 0, checksPassed: 0, checksTotal: 2, musts: 0, cost: 0.1, error: "pi exited 1" };
		assert.equal(judgeWorkerArm({ samples: [ok(2), ok(2), ok(2)] }, { samples: [failed, failed, failed] }).wins, false);
		const rv = (target: "bad" | "good", verdict?: string, error?: string): ReviewSample => ({ target, n: 0, verdict, cost: 0, error });
		const edited = [rv("bad", "REQUEST CHANGES"), rv("bad", "REQUEST CHANGES"), rv("good", "APPROVE"), rv("good", "APPROVE")];
		assert.equal(judgeReviewerArm({ reviews: edited }, { reviews: [rv("bad", undefined, "x"), rv("bad", undefined, "x"), rv("good", undefined, "x"), rv("good", undefined, "x")] }).wins, false);
	});
	test("budget is checked before every step: the run stops as over_budget, never overspends by a whole arm", async () => {
		const { engine, improver } = make(reply([writerEdit]), () => "Verdict: APPROVE");
		engine.runStep = async (req) => ({ text: req.role === "coach" ? engine.coachReply : "Verdict: APPROVE", cost: req.role === "coach" ? 0.1 : 1.2 });
		const run = await improver.run(finishedJob().id, pi);
		assert.equal(run.status, "over_budget");
		assert.ok(run.costTotal <= run.costCap + 1.2, `spent ${run.costTotal}`);
	});
});

describe("coach parsing and check safety", () => {
	const read = (f: string) => ({ "skills/writer/SKILL.md": "x\n- Rule A for writer.\n", "skills/planner/SKILL.md": "- dup\n- dup\n" })[f];
	test("edits outside skills, ambiguous or missing text, and unsafe checks are refused", () => {
		const r = parseCoach(
			reply(
				[
					{ file: "extensions/permission-gate.ts", find: "x", replace: "y", reason: "r" },
					{ file: "skills/planner/SKILL.md", find: "- dup", replace: "y", reason: "r" },
					writerEdit,
				],
				[
					{ name: "ok", command: "bash -n scripts/setup.sh" },
					{ name: "runs repo code", command: "sh scripts/setup.sh" },
					{ name: "pipe", command: "cat x | sh" },
					{ name: "push", command: "git push origin main" },
					{ name: "outside", command: "grep x ../secret" },
					{ name: "curl", command: "curl https://x" },
				],
			),
			read,
		);
		assert.deepEqual(r.edits.map((e) => e.file), ["skills/writer/SKILL.md"]);
		assert.deepEqual(r.checks.map((c) => c.name), ["ok"]);
		assert.equal(r.rejected.length, 6, "2 edits + 4 checks (only the first 5 checks are read)");
	});
	test("check allowlist", () => {
		for (const ok of ["bash -n scripts/setup.sh", "sh -n scripts/setup.sh", "test -f README.md", "grep -q 'Quick start' README.md", "grep -nE '^## ' README.md docs/guide.md", "git diff --check", "git diff --stat HEAD~1"]) {
			assert.equal(validateCheck(ok), undefined, ok);
		}
		// review round 1: anything that executes repository code is refused
		for (const bad of ["rm -rf .", "sh -c 'rm x'", "sh scripts/setup.sh", "bash scripts/setup.sh", "npm test", "bun run lint", "node --test tests/", "npm publish", "git diff --output=x", "git diff --ext-diff", "echo $HOME", "node -e x", "sh -n ../x.sh", "test -f /etc/passwd", "grep x ../secret", "grep -r x", "git log ..HEAD"]) {
			assert.ok(validateCheck(bad), bad);
		}
	});
	test("edit kinds, known-bad/good commits, musts, and scoring", () => {
		assert.equal(editKind("skills/planner/SKILL.md"), "planner");
		assert.equal(editKind("skills/reviewer/SKILL.md"), "reviewer");
		assert.equal(editKind("skills/writer/SKILL.md"), "worker");
		const job = finishedJob();
		assert.equal(knownBad(job), "bad1");
		assert.equal(knownGood(job), "good1");
		assert.equal(countMusts("- [must] a\n- [should] b\n1. **Must** c"), 2);
		const s = (checksPassed: number, verdict = "APPROVE", musts = 0): Sample => ({ n: 0, checksPassed, checksTotal: 2, verdict, musts, cost: 0.1 });
		assert.equal(judgeWorkerArm({ samples: [s(2), s(2), s(2)] }, { samples: [s(1), s(1), s(1)] }).wins, true, "+1 check on average");
		assert.equal(judgeWorkerArm({ samples: [s(2), s(2), s(1)] }, { samples: [s(1), s(1), s(1)] }).wins, false, "+0.7 checks is not clearly better");
		assert.equal(judgeWorkerArm({ samples: [s(2, "REQUEST CHANGES"), s(2, "REQUEST CHANGES"), s(2, "REQUEST CHANGES")] }, { samples: [s(1), s(1), s(1)] }).wins, false, "more checks but approvals collapse (review round 1)");
		assert.equal(judgeWorkerArm({ samples: [s(2, "APPROVE", 2), s(2, "APPROVE", 2), s(2, "APPROVE", 2)] }, { samples: [s(1), s(1), s(1)] }).wins, false, "more checks but more must-fix items");
		assert.equal(judgeWorkerArm({ samples: [s(2), s(2), s(0)] }, { samples: [s(1), s(1), s(1)] }).wins, false, "one clearly worse sample blocks the win");
		assert.equal(judgeWorkerArm({ samples: [s(1), s(1), s(1)] }, { samples: [s(1), s(1), s(1)] }).wins, false);
		assert.equal(judgeWorkerArm({ samples: [s(1), s(1), s(1)] }, { samples: [s(1), s(1), s(1, "REQUEST CHANGES")] }).wins, false, "3/3 vs 2/3 approvals is noise (live run)");
		assert.equal(judgeWorkerArm({ samples: [s(1), s(1), s(1)] }, { samples: [s(1), s(1, "REQUEST CHANGES"), s(1, "REQUEST CHANGES")] }).wins, true, "3/3 vs 1/3 is a clear margin");
		const rv = (target: "bad" | "good", verdict: string): ReviewSample => ({ target, n: 0, verdict, cost: 0 });
		assert.equal(judgeReviewerArm({ reviews: [rv("bad", "REQUEST CHANGES"), rv("bad", "REQUEST CHANGES"), rv("good", "APPROVE"), rv("good", "APPROVE")] }, { reviews: [rv("bad", "APPROVE"), rv("bad", "APPROVE"), rv("good", "APPROVE"), rv("good", "APPROVE")] }).wins, true, "+2 catches");
		assert.equal(judgeReviewerArm({ reviews: [rv("bad", "REQUEST CHANGES"), rv("bad", "REQUEST CHANGES"), rv("good", "APPROVE"), rv("good", "APPROVE")] }, { reviews: [rv("bad", "APPROVE"), rv("bad", "REQUEST CHANGES"), rv("good", "APPROVE"), rv("good", "APPROVE")] }).wins, false, "+1 catch is noise (review round 1)");
	});

	test("every model step, the coach too, gets the settings' Tier 2 globs for the gate, and no grant (#145)", async () => {
		const settings = join(dirname(store.dir), "settings.json"); // crew's home, where settings.json is: not the jobs folder
		writeFileSync(settings, JSON.stringify({ tier2Paths: ["web/**"], repos: { "/repo": { tier2Paths: ["infra/**"] } } }));
		try {
			const { engine, improver } = make(reply([writerEdit]), () => "Verdict: APPROVE");
			await improver.run(finishedJob().id, pi);
			assert.ok(engine.calls.length > 2);
			for (const c of engine.calls) {
				assert.deepEqual(c.tier2Globs, c.role === "coach" ? ["web/**"] : ["infra/**", "web/**"], c.sessionId);
				assert.equal(c.grantedCommands, undefined);
			}
		} finally {
			rmSync(settings, { force: true });
		}
	});

	test("sandbox: every trial step gets a fresh container in its trial worktree (root = cwd); improve commits the worker's changes; all removed; no Docker fails before any step", async () => {
		const sandboxed = { ...DEFAULTS, sandbox: { image: "node:24-bookworm-slim", network: "none" as const } };
		const { engine, env } = make(reply([writerEdit]), () => "Verdict: APPROVE");
		const docker = new FakeDocker();
		const run = await new Improver(store, engine, env, () => sandboxed, 3, docker).run(finishedJob().id, pi);
		assert.equal(run.status, "proposed", run.note);
		const steps = engine.calls.filter((c) => c.role !== "coach");
		assert.ok(steps.length > 0);
		for (const c of steps) assert.deepEqual(c.sandbox, { name: `crew-${basename(c.cwd)}`, root: c.cwd });
		assert.equal(engine.calls.find((c) => c.role === "coach")!.sandbox, undefined, "the coach is read-only and runs in the Pi repo");
		assert.equal(docker.count("run"), steps.length, "a fresh container per step: the judge never shares the worker's container");
		assert.equal(docker.count("rm"), steps.length);
		assert.deepEqual(docker.running(), []);
		const workers = steps.filter((c) => c.role === "worker");
		assert.equal(env.crewCommits.length, workers.length, "every sandboxed worker trial is committed on the host");
		for (const w of workers) assert.match(w.prompt, /Do NOT run git add or git commit/);

		const down = make(reply([writerEdit]), () => "Verdict: APPROVE");
		const off = new FakeDocker();
		off.available = false;
		const failed = await new Improver(store, down.engine, down.env, () => sandboxed, 1, off).run(finishedJob().id, pi);
		assert.equal(failed.status, "failed");
		assert.match(failed.note ?? "", /sandbox is configured but Docker is not available/);
		assert.equal(down.engine.calls.length, 0);
	});

	test("sandbox: an engine that cannot run in the sandbox fails the run before any step or docker call", async () => {
		const sandboxed = { ...DEFAULTS, sandbox: { image: "node:24-bookworm-slim", network: "none" as const } };
		const { engine, env } = make(reply([writerEdit]), () => "Verdict: APPROVE");
		Object.assign(engine, { sandbox: false });
		const docker = new FakeDocker();
		const run = await new Improver(store, engine, env, () => sandboxed, 1, docker).run(finishedJob().id, pi);
		assert.equal(run.status, "failed");
		assert.match(run.note ?? "", /FakeEngine does not support the sandbox yet/);
		assert.equal(engine.calls.length, 0);
		assert.deepEqual(docker.calls, []);
	});

	test("sandbox: a container that cannot be removed fails the run, and the final cleanup error is added to the note", async () => {
		const sandboxed = { ...DEFAULTS, sandbox: { image: "node:24-bookworm-slim", network: "none" as const } };
		const { engine, env } = make(reply([writerEdit]), () => "Verdict: APPROVE");
		const docker = new FakeDocker();
		const plain = docker.run.bind(docker);
		docker.run = async (args) => (args[0] === "rm" ? { code: 1, stdout: "", stderr: "permission denied" } : plain(args));
		const run = await new Improver(store, engine, env, () => sandboxed, 1, docker).run(finishedJob().id, pi);
		assert.equal(run.status, "failed");
		assert.match(run.note ?? "", /could not remove sandbox container .*permission denied; could not remove sandbox container/);
	});

	test("plain Pi whose gate blocks git commit: improve commits each trial, so it is scored (#72)", async () => {
		const { engine, env, improver } = make(reply([writerEdit]), () => "Verdict: APPROVE");
		engine.gateBlocksCommit = true;
		assert.equal((await improver.run(finishedJob().id, pi)).status, "proposed");
		const workers = engine.calls.filter((c) => c.role === "worker");
		assert.ok(workers.length > 0 && env.crewCommits.length === workers.length);
		assert.ok(workers.every((w) => /Do NOT run git add or git commit/.test(w.prompt)), "the worker is told crew commits");
	});
});

describe("a stronger crew improve (#187)", () => {
	const sandboxed = { ...DEFAULTS, sandbox: { image: "node:24-bookworm-slim", network: "none" as const } };
	const rounds = (n: number, status: Job["status"] = "done"): Partial<Job> => {
		const now = new Date().toISOString();
		const steps = Array.from({ length: n }, (_, i) => ({ role: "reviewer" as const, round: i + 1, sessionId: `r${i}`, model: "m", status: "done" as const, startedAt: now, cost: 0.05, output: `Verdict: REQUEST CHANGES\n- [must] lesson ${n}-${i}` }));
		return { status, steps: [...finishedJob().steps.slice(0, 2), ...steps], round: n };
	};
	const bigReplace = `- Rule A for writer: ${"x".repeat(SMALL_EDIT_CHARS)}`;

	test("rule 1: the coach also reads failed and many-round jobs; a two-round job is no lesson; trials and replay stay on approved jobs", async () => {
		const failed = finishedJob({ status: "failed", verdict: undefined, task: "lesson: failed job", note: "worker crashed" });
		const many = finishedJob({ ...rounds(MANY_ROUNDS), task: "lesson: many rounds" });
		const two = finishedJob({ ...rounds(MANY_ROUNDS - 1, "needs_human"), verdict: "REQUEST CHANGES", task: "no lesson: two rounds" });
		assert.equal(isLesson(failed), true);
		assert.equal(isLesson(many), true);
		assert.equal(isLesson(two), false, "below the threshold");
		const { engine, improver } = make(reply([writerEdit]), () => "Verdict: APPROVE");
		const target = finishedJob();
		const run = await improver.run(target.id, pi);
		const prompt = engine.calls.find((c) => c.role === "coach")!.prompt;
		assert.match(prompt, /Other jobs that failed or needed many review rounds/);
		assert.match(prompt, /lesson: failed job/);
		assert.match(prompt, /worker crashed/);
		assert.match(prompt, new RegExp(`lesson ${MANY_ROUNDS}-2`));
		assert.doesNotMatch(prompt, /no lesson: two rounds/);
		assert.deepEqual([...run.lessons!].sort(), [failed.id, many.id].sort(), "the same createdAt keeps no order");
		assert.ok(!run.replay.some((r) => r.jobId === failed.id), "a failed job is never replayed");
		await assert.rejects(improver.run(failed.id, pi), /finished, approved/, "nor is it the run's own trial");
	});

	test("rule 2: the test check is refused outside a sandbox, and in one it runs the repo's test command in its own container, never on the host", async () => {
		assert.match(validateCheck(TEST_CHECK) ?? "", /only when the trial runs in a sandbox/);
		assert.equal(validateCheck(TEST_CHECK, true), undefined);
		assert.ok(validateCheck(`${TEST_CHECK} --all`, true), "exactly the check word");
		const testCheck = [{ name: "tests pass", command: TEST_CHECK }];
		const plain = make(reply([writerEdit], testCheck), () => "Verdict: APPROVE");
		const off = await plain.improver.run(finishedJob({ testCommand: "npm test" }).id, pi);
		assert.deepEqual(off.checks, []);
		assert.match(off.rejected.map((r) => r.why).join(";"), /crew-test-command runs repository code/);
		assert.equal(off.testCommand, undefined);
		assert.doesNotMatch(plain.engine.calls[0].prompt, /crew-test-command/, "not offered without a sandbox");

		const { engine, env } = make(reply([writerEdit], testCheck), () => "Verdict: APPROVE");
		env.checksPassForEdited = false; // only the test check can tell the arms apart
		const docker = new FakeDocker();
		const plainRun = docker.run.bind(docker);
		docker.run = async (args) => (args[0] === "exec" ? (docker.calls.push(args), { code: args.some((a) => a.includes("-a1-")) ? 0 : 1, stdout: "", stderr: "" }) : plainRun(args));
		const run = await new Improver(store, engine, env, () => sandboxed, 3, docker).run(finishedJob({ testCommand: "npm test" }).id, pi);
		assert.match(engine.calls[0].prompt, /"crew-test-command" \(exactly that\)/);
		assert.equal(run.status, "proposed", run.note);
		assert.equal(run.testCommand, "npm test");
		assert.match(run.arms[1].why, /passes at least one more check/);
		const execs = docker.calls.filter((c) => c[0] === "exec");
		assert.equal(execs.length, 6, "one test run per sample");
		assert.ok(execs.every((c) => c.at(-1) === "exec 2>&1\nnpm test" && /^crew-.*-tests$/.test(c[5])), "in a container of its own");
		assert.deepEqual(docker.running(), [], "every test container removed");
	});

	test("rule 3: 5 runs per arm for a small edit, 3 for a larger one, scored on the baseline's first runs; the cap still holds", async () => {
		const small = make(reply([writerEdit]), () => "Verdict: APPROVE");
		const s = await new Improver(store, small.engine, small.env, () => DEFAULTS).run(finishedJob().id, pi);
		assert.equal(s.status, "proposed", s.note);
		assert.ok(s.arms.every((a) => a.samples.length === SMALL_EDIT_SAMPLES), "baseline and edit");
		assert.equal(s.samplesPerArm, SMALL_EDIT_SAMPLES);
		assert.match(small.env.committed!.message, /Each arm: 5 runs/);

		const large = { ...writerEdit, find: "- Rule B for writer.", replace: bigReplace };
		const mixed = make(reply([writerEdit, large]), () => "Verdict: APPROVE");
		const m = await new Improver(store, mixed.engine, mixed.env, () => DEFAULTS).run(finishedJob().id, pi);
		assert.deepEqual(m.arms.map((a) => a.samples.length), [SMALL_EDIT_SAMPLES, SMALL_EDIT_SAMPLES, SAMPLES], "baseline runs as many as its biggest need");
		assert.match(m.arms[2].why, /baseline: checks 0\.0, approvals 3\/3/, "the larger edit is compared with 3 baseline runs");
		assert.match(mixed.env.committed!.message, /Each arm: 5 or 3 runs/);

		const costly = make(reply([writerEdit]), () => "Verdict: APPROVE");
		costly.engine.runStep = async (req) => ({ text: req.role === "coach" ? costly.engine.coachReply : "Verdict: APPROVE", cost: req.role === "coach" ? 0.1 : 0.6 });
		const c = await new Improver(store, costly.engine, costly.env, () => DEFAULTS).run(finishedJob().id, pi);
		assert.equal(c.status, "over_budget", "10 runs at $0.60 pass the $5 cap, where 6 would not");
		assert.ok(c.costTotal <= c.costCap + 0.6, `spent ${c.costTotal}`);
	});

	test("rule 4: an edit that would take a skill past the cap is refused, at parse and when winners are applied together", () => {
		const near = `# writer\n- Rule A for writer.\n${"y".repeat(MAX_SKILL_CHARS - 60)}\n`;
		const r = parseCoach(reply([{ ...writerEdit, replace: `- Rule A for writer. ${"z".repeat(100)}` }]), () => near);
		assert.deepEqual(r.edits, []);
		assert.match(r.rejected[0].why, /over the cap of 6000/);
		const over = `${near}${"y".repeat(200)}`;
		assert.equal(parseCoach(reply([{ ...writerEdit, replace: "- A." }]), () => over).edits.length, 1, "a file over the cap may still get shorter");
		const root = mkdtempSync(join(tmpdir(), "crew-cap-"));
		mkdirSync(join(root, "skills", "writer"), { recursive: true });
		writeFileSync(join(root, "skills", "writer", "SKILL.md"), near);
		applyEdit(root, { ...writerEdit, replace: "- Rule A for writer, $$ and $& kept." });
		assert.match(readFileSync(join(root, "skills", "writer", "SKILL.md"), "utf8"), /\$\$ and \$& kept/, "replace text is taken as it is");
		assert.throws(() => applyEdit(root, { ...writerEdit, find: "- Rule A for writer, $$ and $& kept.", replace: "z".repeat(100) }), /over the cap/);
		rmSync(root, { recursive: true, force: true });
	});

	test("rule 4: --compact proposes one shorter version of one skill, which is kept only when it wins the same trial", async () => {
		const file = readFileSync(join(pi, "skills", "writer", "SKILL.md"), "utf8");
		const shorter = "```json\n" + JSON.stringify({ text: "# writer\n- Rule A for writer.\n", reason: "B said what A says", checks: [{ name: "setup parses", command: "bash -n scripts/setup.sh" }] }) + "\n```";
		const { engine, env, improver } = make(shorter, () => "Verdict: APPROVE");
		const run = await improver.run(finishedJob().id, pi, undefined, "writer");
		assert.match(engine.calls[0].prompt, /merge-and-cut mode/);
		assert.ok(engine.calls[0].prompt.includes(file), "the coach sees the current version");
		assert.equal(run.compact, "skills/writer/SKILL.md");
		assert.equal(run.candidates[0].find, file);
		assert.equal(run.status, "proposed", run.note);
		assert.equal(env.committed!.edits[0].replace, "# writer\n- Rule A for writer.\n");
		assert.match(env.committed!.edits[0].reason, /^merge and cut: /);

		const lose = make(shorter, () => "Verdict: APPROVE");
		lose.env.checksPassForEdited = false;
		const lost = await lose.improver.run(finishedJob().id, pi, undefined, "writer");
		assert.equal(lost.status, "no_winner", "equal is not a win: the current version stays");
		assert.equal(lose.env.committed, undefined);

		const longer = make("```json\n" + JSON.stringify({ text: `${file}- Rule C.\n`, reason: "r" }) + "\n```", () => "Verdict: APPROVE");
		const l = await longer.improver.run(finishedJob().id, pi, undefined, "writer");
		assert.equal(l.status, "no_candidates");
		assert.match(l.rejected[0].why, /not shorter/);
		await assert.rejects(improver.run(finishedJob().id, pi, undefined, "../writer"), /--compact: no skill/);
		await assert.rejects(improver.run(finishedJob().id, pi, undefined, "nosuch"), /--compact: no skill nosuch/);
	});
});
