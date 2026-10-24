import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import {
	CiGitActions, ciAllowedCommands, ciCostCap, ciExitCode, ciMain, ciResult, ciStatus, fetchIssue, parseCiArgs, plannedTier2, redact,
	resolveTestCommand, scrubbedEnv, shellTestRunner, tier2Globs, tier2Hits, yamlValue,
} from "../src/ci.ts";
import { DEFAULTS } from "../src/config.ts";
import { PiEngine } from "../src/engine.ts";
import { Crew } from "../src/flow.ts";
import { Store } from "../src/store.ts";
import type { Actions, Engine, Job, StepRequest, StepResult } from "../src/types.ts";

const tmp = mkdtempSync(join(tmpdir(), "crew-ci-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
/** A target repo folder with the given files. */
function repo(files: Record<string, string> = {}): string {
	const dir = join(tmp, `repo${n++}`);
	mkdirSync(dir, { recursive: true });
	for (const [f, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, f)), { recursive: true });
		writeFileSync(join(dir, f), body);
	}
	return dir;
}

const PACK = "name: x\ncommands:\n  install: npm ci\n  test: npm test   # unit tests\nbudgets:\n  per_ticket_usd: 2.00\n";
const RISK = 'tier1:\n  - "src/**"\ntier2:\n  - "src/payments/**"\n  - "package.json"   # deps\n';
const PLAN = "## Plan: fix x\nRead: AGENTS.md ok | product-pack.yml ok | risk-map.yml ok\n\n| # | Step | Files | Test | Tier |\n|---|---|---|---|---|\n| 1 | test | tests/bug.test.ts | bug | 1 |\n| 2 | fix | src/app.ts | bug | 1 |\n\nTier 2 steps: none";

/** Fake git: commits carry the files they change. */
class FakeActions implements Actions {
	branch = "";
	sha = "base";
	history: { sha: string; files: string[] }[] = [{ sha: "base", files: [] }];
	dirty: string[] = [];
	remote?: string;
	pushes: string[] = [];
	prs: { title: string; body: string }[] = [];
	async prepareBranch(_r: string, branch: string) {
		this.branch = branch;
	}
	async prepareWorktree(): Promise<string> {
		throw new Error("not in CI");
	}
	async removeWorktree() {}
	commit(sha: string, files: string[]) {
		this.history.push({ sha, files });
		this.sha = sha;
	}
	async head() {
		return { branch: this.branch, sha: this.sha };
	}
	private idx = (sha: string) => this.history.findIndex((c) => c.sha === sha);
	async isAncestor(_r: string, older: string, newer: string) {
		return this.idx(older) >= 0 && this.idx(older) <= this.idx(newer);
	}
	async uncommitted() {
		return this.dirty;
	}
	async changedFiles(_r: string, from: string, to: string) {
		return [...new Set(this.history.slice(this.idx(from) + 1, this.idx(to) + 1).flatMap((c) => c.files))];
	}
	async remoteSha() {
		return this.remote;
	}
	async push(_r: string, _b: string, sha: string) {
		this.pushes.push(sha);
		this.remote = sha;
	}
	async findPr() {
		return undefined;
	}
	async createPr(_r: string, _b: string, title: string, body: string) {
		this.prs.push({ title, body });
		return "https://github.com/o/r/pull/9";
	}
}

/** Fake Pi: scripted replies; the reproducer and worker commit the files given. */
class FakeEngine implements Engine {
	calls: StepRequest[] = [];
	actions: FakeActions;
	replies: Partial<Record<string, string[]>>;
	reproFiles: string[];
	workerFiles: string[];
	constructor(actions: FakeActions, replies: Partial<Record<string, string[]>>, reproFiles = ["tests/bug.test.ts"], workerFiles = ["src/app.ts"]) {
		this.actions = actions;
		this.replies = replies;
		this.reproFiles = reproFiles;
		this.workerFiles = workerFiles;
	}
	async runStep(req: StepRequest): Promise<StepResult> {
		this.calls.push(req);
		if (req.role === "reproducer" && this.reproFiles.length) this.actions.commit(`repro${this.calls.length}`, this.reproFiles);
		if (req.role === "worker" && this.workerFiles.length) this.actions.commit(`fix${this.calls.length}`, this.workerFiles);
		return { text: this.replies[req.role]?.shift() ?? "", cost: 0.1 };
	}
}

/** CI job against a fake repo; `exits` are the test command's exit codes, in order (before, after). */
function ci(o: { files?: Record<string, string>; exits?: number[]; replies?: Partial<Record<string, string[]>>; repro?: string[]; work?: string[] } = {}) {
	const actions = new FakeActions();
	const engine = new FakeEngine(actions, { planner: [PLAN], reproducer: ["Reproduced: yes"], worker: ["fixed"], reviewer: ["Verdict: APPROVE"], ...o.replies }, o.repro, o.work);
	const exits = [...(o.exits ?? [1, 0])];
	const testRuns: string[] = [];
	const runner = async (_repo: string, command: string) => {
		testRuns.push(command);
		return { exitCode: exits.shift() ?? 0 };
	};
	const crew = new Crew(new Store(tmp), engine, actions, () => DEFAULTS, runner);
	const dir = repo(o.files ?? { "product-pack.yml": PACK, "risk-map.yml": RISK });
	const start = () => crew.start("#7 Totals are wrong\n\nGitHub issue https://github.com/o/r/issues/7:\nbody", dir, { ci: { issue: "o/r#7" } });
	return { crew, engine, actions, testRuns, start, dir };
}
const roles = (e: FakeEngine) => e.calls.map((c) => c.role);

describe("crew run --ci: arguments, outcome, result", () => {
	test("parseCiArgs: --issue or a task, --repo and --result resolved; bad input refused", () => {
		const a = parseCiArgs(["--ci", "--issue", "o/r#12", "--repo", "/w/r", "--result", "out.json"], "/cwd");
		assert.equal(a.issue, "o/r#12");
		assert.equal(a.repo, resolve("/w/r"));
		assert.equal(a.result, resolve("out.json"));
		assert.equal(a.task, undefined);
		const b = parseCiArgs(["--ci", "Fix", "the", "totals"], "/cwd");
		assert.equal(b.task, "Fix the totals");
		assert.equal(b.repo, resolve("/cwd"));
		for (const bad of [["--ci"], ["--ci", "--issue", "o/r#1", "also a task"], ["--ci", "--issue", "o/r"], ["--ci", "--issue", "o/r#1;rm"], ["--ci", "x", "--repo"], ["--ci", "x", "--result", "--repo"]]) {
			assert.throws(() => parseCiArgs(bad, "/cwd"), JSON.stringify(bad));
		}
	});

	test("exit codes: 0 PR, 2 needs_human or proposal, 3 over budget, 1 anything else", () => {
		const job = (status: Job["status"], prUrl?: string) => ({ status, prUrl }) as Job;
		assert.equal(ciStatus(job("done", "https://x")), "pr_opened");
		assert.equal(ciStatus(job("done")), "failed", "done without a PR is not success");
		assert.equal(ciStatus(job("proposal")), "proposal");
		assert.equal(ciStatus(job("needs_human")), "needs_human");
		assert.equal(ciStatus(job("over_budget")), "over_budget");
		for (const s of ["failed", "cancelled", "working"] as const) assert.equal(ciStatus(job(s)), "failed");
		assert.deepEqual(["pr_opened", "needs_human", "proposal", "over_budget", "failed"].map((s) => ciExitCode(s as never)), [0, 2, 2, 3, 1]);
	});

	test("redact hides credentials git or gh may echo", () => {
		const s = redact("push https://x-access-token:ghs_abcdefghijklmnopqrstuvwxyz0123@github.com/o/r failed; key sk-ant-abcdefghijklmnopqrstuvwx");
		assert.doesNotMatch(s, /ghs_|sk-ant|x-access-token/);
		assert.match(s, /https:\/\/\*\*\*@github\.com/);
	});
});

describe("crew run --ci: what is read from the target repo", () => {
	test("yamlValue: sections, comments, quotes; template placeholders count as unset", () => {
		assert.equal(yamlValue(PACK, "commands", "test"), "npm test");
		assert.equal(yamlValue(PACK, "budgets", "per_ticket_usd"), "2.00");
		assert.equal(yamlValue('commands:\n  test: "bun run test # not a comment"\n', "commands", "test"), "bun run test # not a comment");
		assert.equal(yamlValue("commands:\n  test: <npm test>\n", "commands", "test"), undefined);
		assert.equal(yamlValue("other:\n  test: x\ncommands:\n  build: y\n", "commands", "test"), undefined);
	});

	test("test command: pack first, then package.json via the lockfile's package manager, else none", () => {
		const pkg = JSON.stringify({ scripts: { test: "vitest run" } });
		assert.equal(resolveTestCommand(repo({ "product-pack.yml": PACK, "package.json": pkg, "bun.lock": "" })), "npm test", "pack wins");
		assert.equal(resolveTestCommand(repo({ "product-pack.yml": "commands:\n  test: <npm test>\n", "package.json": pkg })), "npm test", "placeholder falls through");
		assert.equal(resolveTestCommand(repo({ "package.json": pkg, "bun.lock": "" })), "bun run test");
		assert.equal(resolveTestCommand(repo({ "package.json": pkg, "bun.lockb": "" })), "bun run test");
		assert.equal(resolveTestCommand(repo({ "package.json": pkg, "pnpm-lock.yaml": "" })), "pnpm test");
		assert.equal(resolveTestCommand(repo({ "package.json": pkg, "yarn.lock": "" })), "yarn test");
		assert.equal(resolveTestCommand(repo({ "package.json": pkg })), "npm test");
		assert.equal(resolveTestCommand(repo({ "package.json": JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) })), undefined);
		assert.equal(resolveTestCommand(repo({ "package.json": JSON.stringify({ scripts: { build: "tsc" } }) })), undefined);
		assert.equal(resolveTestCommand(repo({ "package.json": "{not json" })), undefined);
		assert.equal(resolveTestCommand(repo()), undefined);
	});

	test("allowed commands for the gate: real pack commands plus the test command, no templates, no duplicates", () => {
		const pack = "commands:\n  install: npm ci\n  test: npm test\n  e2e: <npm run e2e>\n  build: cd web && npm run build  # comment\n  repro: npm run repro -- {ticket}\n  lint:\nother:\n  x: y\n";
		assert.deepEqual(ciAllowedCommands(repo({ "product-pack.yml": pack }), "npm test"), ["npm ci", "npm test", "cd web && npm run build"]);
		assert.deepEqual(ciAllowedCommands(repo({ "product-pack.yml": "commands:\n  run: npm run x -- <ticket>\n" }), "bun run test"), ["bun run test"]);
		assert.deepEqual(ciAllowedCommands(repo(), "npm test"), ["npm test"]);
		assert.deepEqual(ciAllowedCommands(repo(), undefined), []);
	});

	test("budget: per_ticket_usd when valid (capped at 50), else the config cap", () => {
		assert.equal(ciCostCap(repo({ "product-pack.yml": PACK }), 5), 2);
		assert.equal(ciCostCap(repo({ "product-pack.yml": "budgets:\n  per_ticket_usd: 500\n" }), 5), 50);
		for (const v of ["0", "-1", "abc", "<2.00>"]) assert.equal(ciCostCap(repo({ "product-pack.yml": `budgets:\n  per_ticket_usd: ${v}\n` }), 5), 5, v);
		assert.equal(ciCostCap(repo(), 5), 5);
	});

	test("Tier 2: globs from risk-map.yml (gate defaults without one); planned and made changes", () => {
		const globs = tier2Globs(repo({ "risk-map.yml": RISK }));
		assert.deepEqual(globs, ["risk-map.yml", ".pi/**", "src/payments/**", "package.json"]);
		assert.ok(tier2Globs(repo()).includes("**/auth/**"), "defaults when there is no map");
		assert.deepEqual(tier2Hits(["src/app.ts", "src/payments/charge.ts", "./package.json", "src\\payments\\x.ts", "docs/package.json"], globs), ["src/payments/charge.ts", "./package.json", "src\\payments\\x.ts"]);
		assert.deepEqual(plannedTier2(PLAN, globs), [], "the Read: line naming risk-map.yml is not a planned change");
		assert.deepEqual(plannedTier2(PLAN.replace("| src/app.ts |", "| src/app.ts, `src/payments/charge.ts` |"), globs), ["src/payments/charge.ts"]);
		assert.deepEqual(plannedTier2(PLAN.replace("| bug | 1 |\n\nTier", "| bug | 2 |\n\nTier"), globs), ["step 2 (tier 2)"]);
		assert.deepEqual(plannedTier2("1. change auth **TIER 2 - needs human approval**", globs), ["a step marked TIER 2"]);
	});
});

describe("crew run --ci: the flow", () => {
	test("happy path: no approvals; crew's own test run fails before and passes after; draft PR with evidence section", async () => {
		const { engine, actions, testRuns, start } = ci();
		const job = await start();
		assert.equal(job.status, "done", job.note);
		assert.deepEqual(roles(engine), ["planner", "reproducer", "worker", "reviewer"]);
		for (const c of engine.calls) assert.deepEqual(c.allowedCommands, ["npm ci", "npm test"], `${c.role} gets the pack's commands for the gate`);
		assert.deepEqual(testRuns, ["npm test", "npm test"]);
		assert.equal(job.costCap, 2, "budget from product-pack.yml");
		assert.deepEqual(actions.pushes, [job.reviewedSha]);
		assert.equal(job.prUrl, "https://github.com/o/r/pull/9");
		const pr = actions.prs[0];
		assert.equal(pr.title, "crew: #7 Totals are wrong");
		assert.match(pr.body, /^Closes o\/r#7$/m);
		assert.match(pr.body, /`npm test` exited 1 .* and 0 after the fix/);
		assert.match(pr.body, /^## Evidence pack$/m);
		assert.doesNotMatch(pr.body, /^body$/m, "the issue body is not copied into the PR");
		assert.match(engine.calls[1].prompt, /reproducer skill[\s\S]*`npm test`[\s\S]*FAIL/);
		assert.match(engine.calls[2].prompt, /never change, skip or delete that test/);
		assert.match(engine.calls[3].prompt, /git diff base\.\.\.crew\//, "review against the commit the job branched from");
		const r = ciResult(job);
		assert.equal(r.status, "pr_opened");
		assert.equal(r.branch, job.branch);
		assert.deepEqual(r.tests, { before: { command: "npm test", exitCode: 1 }, after: { command: "npm test", exitCode: 0 } });
		assert.deepEqual(r.steps.map((s) => s.role), ["planner", "reproducer", "worker", "reviewer"]);
		assert.ok(Math.abs(r.costUsd - 0.4) < 1e-9);
	});

	test("the test passes before the fix: not reproduced, needs_human, nothing else runs", async () => {
		const { engine, actions, start } = ci({ exits: [0] });
		const job = await start();
		assert.equal(job.status, "needs_human");
		assert.match(job.note ?? "", /could not reproduce: `npm test` passes/);
		assert.deepEqual(roles(engine), ["planner", "reproducer"]);
		assert.equal(actions.pushes.length, 0);
	});

	test("the reproducer commits nothing, or leaves files uncommitted: needs_human, tests never run", async () => {
		const a = ci({ repro: [] });
		let job = await a.start();
		assert.equal(job.status, "needs_human");
		assert.match(job.note ?? "", /committed no failing test/);
		assert.deepEqual(a.testRuns, []);
		const b = ci();
		b.engine.runStep = async (req) => {
			b.engine.calls.push(req);
			if (req.role === "reproducer") {
				b.actions.commit("r1", ["tests/bug.test.ts"]);
				b.actions.dirty = ["?? tests/helper.ts"];
			}
			return { text: req.role === "planner" ? PLAN : "x", cost: 0.1 };
		};
		job = await b.start();
		assert.match(job.note ?? "", /uncommitted changes: \?\? tests\/helper\.ts/);
		assert.deepEqual(b.testRuns, []);
	});

	test("tests still fail after an approved fix: needs_human, never pushed (the model's verdict is not enough)", async () => {
		const { actions, start } = ci({ exits: [1, 1] });
		const job = await start();
		assert.equal(job.status, "needs_human");
		assert.match(job.note ?? "", /still fails after the fix \(exit 1\)/);
		assert.equal(actions.pushes.length, 0);
		assert.equal(ciResult(job).tests.after.exitCode, 1);
	});

	test("the fix edits the reproduction test: needs_human, never pushed", async () => {
		const { actions, testRuns, start } = ci({ work: ["src/app.ts", "tests/bug.test.ts"] });
		const job = await start();
		assert.match(job.note ?? "", /changed the reproduction test: tests\/bug\.test\.ts/);
		assert.equal(actions.pushes.length, 0);
		assert.equal(testRuns.length, 1, "after-run skipped");
	});

	test("Tier 2 in the plan: proposal (the plan), no reproduction, no code", async () => {
		const plan = PLAN.replace("| src/app.ts |", "| src/payments/charge.ts |");
		const { engine, actions, start } = ci({ replies: { planner: [plan] } });
		const job = await start();
		assert.equal(job.status, "proposal");
		assert.match(job.note ?? "", /plan touches Tier 2: src\/payments\/charge\.ts/);
		assert.deepEqual(roles(engine), ["planner"]);
		assert.equal(actions.pushes.length, 0);
		const r = ciResult(job);
		assert.equal(r.proposal, plan);
		assert.equal(ciExitCode(r.status), 2);
	});

	test("Tier 2 in the change made (or a NEEDS HUMAN review): proposal, never pushed", async () => {
		const a = ci({ work: ["src/payments/charge.ts"] });
		let job = await a.start();
		assert.equal(job.status, "proposal");
		assert.match(job.ci?.proposal ?? "", /Tier 2 files the change touched \(not pushed\): src\/payments\/charge\.ts/);
		assert.equal(a.actions.pushes.length, 0);
		assert.equal(a.testRuns.length, 1);
		const b = ci({ replies: { reviewer: ["Verdict: NEEDS HUMAN (Tier 2)"] } });
		job = await b.start();
		assert.equal(job.status, "proposal");
		assert.match(job.ci?.proposal ?? "", /Review:\nVerdict: NEEDS HUMAN/);
		assert.equal(b.actions.pushes.length, 0);
	});

	test("Tier 2 globs are read before any step: a worker emptying risk-map.yml still ends in a proposal", async () => {
		const { dir, engine, start } = ci({ work: ["src/payments/charge.ts"] });
		const orig = engine.runStep.bind(engine);
		engine.runStep = async (req) => {
			if (req.role === "worker") writeFileSync(join(dir, "risk-map.yml"), "tier2: []\n");
			return orig(req);
		};
		assert.equal((await start()).status, "proposal");
	});

	test("no test command: needs_human before any model call", async () => {
		const { engine, start } = ci({ files: { "risk-map.yml": RISK } });
		const job = await start();
		assert.equal(job.status, "needs_human");
		assert.match(job.note ?? "", /no test command/);
		assert.equal(engine.calls.length, 0);
	});

	test("over the product-pack budget: over_budget, exit 3", async () => {
		const { engine, start } = ci({ files: { "product-pack.yml": PACK.replace("2.00", "0.15") } });
		const job = await start();
		assert.equal(job.status, "over_budget");
		assert.equal(engine.calls.length, 2);
		assert.equal(ciExitCode(ciResult(job).status), 3);
	});

	test("interactive jobs are unchanged: no reproducer, no test runs, waits for plan approval", async () => {
		const { crew, engine, testRuns, dir } = ci();
		const job = await crew.start("t", dir);
		assert.equal(job.status, "awaiting_plan_approval");
		assert.equal(job.ci, undefined);
		assert.equal(job.costCap, DEFAULTS.costCapUsd);
		assert.deepEqual(roles(engine), ["planner"]);
		assert.equal(engine.calls[0].allowedCommands, undefined, "no allowlist outside CI");
		assert.deepEqual(testRuns, []);
	});
});

describe("crew run --ci: entry point, gh, processes", () => {
	test("ciMain writes the result file and returns the exit code; errors become a failed result", async () => {
		const { crew, dir } = ci();
		const out = join(tmp, "result.json");
		const asked: string[] = [];
		const code = await ciMain(["--ci", "--issue", "o/r#7", "--repo", dir, "--result", out], () => crew, async (ref) => {
			asked.push(ref);
			return "#7 Totals are wrong\n\nbody";
		});
		assert.equal(code, 0);
		assert.deepEqual(asked, ["o/r#7"]);
		const r = JSON.parse(readFileSync(out, "utf8"));
		assert.equal(r.status, "pr_opened");
		assert.equal(r.prUrl, "https://github.com/o/r/pull/9");
		assert.equal(typeof r.costUsd, "number");
		assert.deepEqual(Object.keys(r.tests), ["before", "after"]);

		const bad = join(tmp, "bad.json");
		const failed = await ciMain(["--ci", "--issue", "o/r#8", "--result", bad], () => crew, async () => {
			throw new Error("gh issue view -> 1: https://x-access-token:ghs_abcdefghijklmnopqrstuvwxyz0123@github.com denied");
		});
		assert.equal(failed, 1);
		const f = JSON.parse(readFileSync(bad, "utf8"));
		assert.equal(f.status, "failed");
		assert.doesNotMatch(f.reason, /ghs_/);
		assert.equal(await ciMain(["--ci", "--result", join(tmp, "usage.json")], () => crew), 1, "usage error");
		assert.equal(JSON.parse(readFileSync(join(tmp, "usage.json"), "utf8")).status, "failed");
	});

	test("CiGitActions with real git (local bare remote): branch from the checkout, changed files, dirt, plain push", async () => {
		const dir = repo({ "a.txt": "a" });
		const bare = join(tmp, `remote${n++}.git`);
		const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" }).trim();
		execFileSync("git", ["init", "-q", "--bare", bare]);
		git("init", "-q", "-b", "trunk");
		git("add", ".");
		git("commit", "-q", "-m", "base");
		git("remote", "add", "origin", bare);
		const actions = new CiGitActions();
		await actions.prepareBranch(dir, "crew/j1");
		assert.equal(actions.base, "trunk", "PR base is the branch that was checked out, not a hard-coded main");
		const base = (await actions.head(dir)).sha;
		writeFileSync(join(dir, "b.txt"), "b");
		assert.deepEqual(await actions.uncommitted(dir), ["?? b.txt"]);
		git("add", ".");
		git("commit", "-q", "-m", "fix");
		const { branch, sha } = await actions.head(dir);
		assert.equal(branch, "crew/j1");
		assert.deepEqual(await actions.uncommitted(dir), []);
		assert.deepEqual(await actions.changedFiles(dir, base, sha), ["b.txt"]);
		await actions.push(dir, "crew/j1", sha);
		assert.equal(await actions.remoteSha(dir, "crew/j1"), sha);
		await assert.rejects(actions.push(dir, "crew/j1;x", sha), /refusing/);
	});

	test("fetchIssue: gh issue view on the named repo, as a crew task", async () => {
		let args: string[] = [];
		const task = await fetchIssue("o/r#12", async (a) => {
			args = a;
			return JSON.stringify({ number: 12, title: "Totals wrong", body: "Steps: ...", url: "https://github.com/o/r/issues/12" });
		});
		assert.deepEqual(args, ["issue", "view", "12", "--repo", "o/r", "--json", "number,title,body,url"]);
		assert.match(task, /^#12 Totals wrong\n\nGitHub issue https:\/\/github\.com\/o\/r\/issues\/12:\nSteps: \.\.\.$/);
	});

	test("shellTestRunner: real exit codes through the platform shell; secrets not passed on", async () => {
		const dir = repo();
		assert.equal((await shellTestRunner(dir, `node -e "process.exit(3)"`)).exitCode, 3);
		assert.equal((await shellTestRunner(dir, `node -e "process.exit(0)"`)).exitCode, 0);
		process.env.CREW_TEST_API_KEY = "not-a-real-key";
		try {
			assert.equal((await shellTestRunner(dir, `node -e "process.exit(process.env.CREW_TEST_API_KEY ? 5 : 0)"`)).exitCode, 0);
		} finally {
			delete process.env.CREW_TEST_API_KEY;
		}
		const env = scrubbedEnv({ PATH: "p", GH_TOKEN: "x", ANTHROPIC_API_KEY: "x", AWS_SECRET_ACCESS_KEY: "x", NPM_CONFIG_PASSWORD: "x", HOME: "h" });
		assert.deepEqual(Object.keys(env), ["PATH", "HOME"]);
	});

	test("PiEngine: CI drops the GitHub token from Pi's environment, sets CREW_ROLE and the job's allowlist (Windows and Linux)", async () => {
		const dir = repo();
		const script = join(dir, "fakepi.mjs");
		writeFileSync(script, [
			'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {',
			"  const text = JSON.stringify({ gh: process.env.GH_TOKEN ?? null, role: process.env.CREW_ROLE, allowed: process.env.CREW_ALLOWED_COMMANDS ?? null });",
			'  process.stdout.write(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop", usage: { cost: { total: 0.01 } } } }) + "\\n");',
			"});",
		].join("\n"));
		const win = process.platform === "win32";
		const cmd = join(dir, win ? "fakepi.cmd" : "fakepi");
		writeFileSync(cmd, win ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
		if (!win) chmodSync(cmd, 0o755);
		const req = { role: "reproducer" as const, sessionId: "s1", model: "a/b", tools: ["read"], prompt: "p", cwd: dir, resume: false };
		const saved = process.env.GH_TOKEN;
		process.env.GH_TOKEN = "not-a-real-token";
		process.env.CREW_ALLOWED_COMMANDS = '["inherited; must not reach pi"]';
		try {
			const ciReq = { ...req, allowedCommands: ["npm ci", "npm test"] };
			assert.deepEqual(JSON.parse((await new PiEngine(cmd, 60_000, ["GH_TOKEN"]).runStep(ciReq)).text), { gh: null, role: "reproducer", allowed: '["npm ci","npm test"]' });
			assert.deepEqual(JSON.parse((await new PiEngine(cmd, 60_000).runStep(req)).text), { gh: "not-a-real-token", role: "reproducer", allowed: null }, "interactive default unchanged, no inherited allowlist");
		} finally {
			if (saved === undefined) delete process.env.GH_TOKEN;
			else process.env.GH_TOKEN = saved;
			delete process.env.CREW_ALLOWED_COMMANDS;
		}
	});
});
