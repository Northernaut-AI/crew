import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, test } from "node:test";
import {
	CiGitActions, ciAllowedCommands, ciCostCap, ciExitCode, ciMain, ciPlan, ciResult, ciStatus, fetchIssue, parseCiArgs, plannedTier2, publishMain, readTaskFile, redact, reproTestEdits,
	planScenarios, resolveTestCommand, safeMarkdown, scenarioProblems, scrubbedEnv, shellTestRunner, splitPrSummary, TEST_FILE, tier2Builtins, tier2Globs, tier2Hits, settingsTier2Globs, tier2Sources, yamlValue,
} from "../src/ci.ts";
import { gitIn } from "../src/actions.ts";
import { DEFAULTS } from "../src/config.ts";
import { pinConfig } from "../src/git-guard.ts";
import { PiEngine } from "../src/engine.ts";
import { Crew } from "../src/flow.ts";
import { workerPrompt } from "../src/prompts.ts";
import * as gateRules from "./fixtures/gate-rules.ts";
import { CREW_ALWAYS_TIER2, excludeProblem } from "../src/tier2-lists.ts";
import { GATE_DANGEROUS, GATE_OTHER, GATE_OUTBOUND } from "../src/gate-rows.ts";
import { Store } from "../src/store.ts";
import { type CrewSettings, MAX_GLOB_LENGTH, MAX_TIER2_GLOBS, saveSettings } from "../src/settings.ts";
import type { Actions, Engine, Job, StepRequest, StepResult } from "../src/types.ts";
import { PLAN6 } from "./fake-crew.ts";
import { tempDir } from "./helpers/temp.ts";

const tmp = tempDir("crew-ci-");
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
const PLAN =
	"## Plan: fix x\nRead: AGENTS.md ok | product-pack.yml ok | risk-map.yml ok\n\n| # | Step | Files | Test | Tier |\n|---|---|---|---|---|\n| 1 | test | tests/bug.test.ts | bug | 1 |\n| 2 | fix | src/app.ts | bug | 1 |\n\nTier 2 steps: none\n\n" +
	"## Scenarios\n| # | Scenario | Steps in the app | Data | Expected |\n|---|---|---|---|---|\n| S1 | Exactly 10 pens | Add pens to the cart, open checkout | 10 pens at 1.00 | Total 9.00 |\n| S2 | 9 pens | Add pens, open checkout | 9 pens at 1.00 | Total 9.00, no discount |";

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
	/** Crew's own commit of the dirt (`?? path`, `M path`); messages recorded. */
	commits: string[] = [];
	hookChoices: (boolean | undefined)[] = [];
	async commitAll(_r: string, message: string, runHooks?: boolean) {
		this.hookChoices.push(runHooks);
		if (!this.dirty.length) return false;
		this.commit(`crew${this.history.length}`, this.dirty.map((l) => l.replace(/^\S+\s+/, "")));
		this.dirty = [];
		this.commits.push(message);
		return true;
	}
	async changedFiles(_r: string, from: string, to: string) {
		return [...new Set(this.history.slice(this.idx(from) + 1, this.idx(to) + 1).flatMap((c) => c.files))];
	}
	/** Hunk body every changed file gets in `diff`: a changed line by default (reproduction commit to fix). */
	testEdit = "-old\n+new";
	/** Hunk body from the job's base (the scenario check): the plan's two scenario tests by default. */
	scenarioEdit = '+test("scenario-1: x", () => {});\n+test("scenario-2: y", () => {});';
	async diff(r: string, from: string, to: string, paths: string[]) {
		const changed = await this.changedFiles(r, from, to);
		const body = from === "base" ? this.scenarioEdit : this.testEdit;
		return paths.filter((p) => changed.includes(p)).map((p) => `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n${body}`).join("\n");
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
	/** The checkout's branch, as CiGitActions learns it in prepareBranch. */
	base?: string;
	prBases: (string | undefined)[] = [];
	async createPr(_r: string, _b: string, title: string, body: string, base?: string) {
		this.prs.push({ title, body });
		this.prBases.push(base);
		return "https://github.com/o/r/pull/9";
	}
	async findIssue() {
		return undefined;
	}
	filed: string[] = [];
	async createIssue(_r: string, title: string): Promise<string> {
		this.filed.push(title);
		return "https://github.com/o/r/issues/1";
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

describe("crew run --ci: park and ask (#101)", () => {
	test("a CI step's commands the gate could not check never park the job, and nothing grants them", async () => {
		const { engine, start } = ci();
		const run = engine.runStep.bind(engine);
		engine.runStep = async (req) => ({ ...(await run(req)), asks: [{ command: "npm run lint", reason: "Unchecked command (Jev unavailable)" }] });
		const job = await start();
		assert.equal(job.status, "done", job.note ?? "(none)");
		assert.equal(job.pendingCommands, undefined);
		assert.equal(job.gateWarning, undefined, "no #69 warning in CI");
		assert.ok(engine.calls.every((c) => !c.allowedCommands?.includes("npm run lint")));
	});
});

describe("crew run --ci: arguments, outcome, result", () => {
	test("parseCiArgs: --model is not the task; --auto-approve is refused: CI asks only with --confirm-pr", () => {
		const a = parseCiArgs(["--ci", "--model", "worker=a/b:high", "Fix", "it"], "/cwd");
		assert.equal(a.task, "Fix it");
		assert.deepEqual(a.models, { worker: "a/b:high" });
		assert.throws(() => parseCiArgs(["--ci", "x", "--model", "boss=a/b"], "/cwd"), /--model/);
		for (const f of ["--auto-approve", "--no-auto-approve", "--skip-plan-approval", "--no-skip-plan-approval", "--skip-push-approval", "--no-skip-push-approval"]) assert.throws(() => parseCiArgs(["--ci", "x", f], "/cwd"), /for local jobs/);
	});

	test("parseCiArgs: an option crew does not know is refused, so its value never joins the task (#393)", () => {
		assert.throws(() => parseCiArgs(["--ci", "--base", "dev", "Fix X"], "/cwd"), /unknown option --base for crew run --ci/);
		assert.throws(() => parseCiArgs(["--ci", "Fix X", "--bogus"], "/cwd"), /unknown option --bogus/);
		const a = parseCiArgs(["--ci", "Fix", "--confirm-pr", "--run-hooks", "--file-issues", "X"], "/cwd");
		assert.equal(a.task, "Fix X");
		assert.deepEqual([a.confirmPr, a.runHooks, a.fileIssues], [true, true, true]);
		assert.throws(() => parseCiArgs(["--ci", "x", "--engine", "pi"], "/cwd"), /--engine is for local jobs/, "the local-job reason still comes first");
		assert.throws(() => parseCiArgs(["--ci"], "/cwd"), /--cost-cap <usd or unlimited>/, "the usage names unlimited (#402)");
	});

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

	test("--cost-cap: a positive number up to 50; the job's cap is the lowest of it, the pack budget and .crew.json costCapUsd", async () => {
		assert.equal(parseCiArgs(["--ci", "x", "--cost-cap", "2.50"], "/cwd").costCap, 2.5);
		assert.equal(parseCiArgs(["--ci", "x", "--cost-cap", "2"], "/cwd").task, "x", "the value is not part of the task");
		assert.equal(parseCiArgs(["--ci", "x"], "/cwd").costCap, undefined);
		for (const v of ["0", "-1", "abc", "50.01", "Infinity", "NaN"]) assert.throws(() => parseCiArgs(["--ci", "x", "--cost-cap", v], "/cwd"), /--cost-cap must be/, v);
		assert.throws(() => parseCiArgs(["--ci", "x", "--cost-cap"], "/cwd"), /needs a value/);
		assert.equal(ciCostCap(repo(), 5, 20), 20, "no pack budget, no .crew.json: the operator's cap, not the default");
		assert.equal(ciCostCap(repo({ "product-pack.yml": PACK }), 5, 10), 2, "the pack may lower it");
		assert.equal(ciCostCap(repo({ "product-pack.yml": PACK }), 5, 1), 1, "never raise it");
		assert.equal(ciCostCap(repo({ "product-pack.yml": PACK.replace("2.00", "500"), ".crew.json": '{"costCapUsd": 0.5}' }), 0.5, 3), 0.5, ".crew.json may lower it");
		assert.equal(ciCostCap(repo({ ".crew.json": '{"costCapUsd": 50}' }), 50, 2), 2, ".crew.json may not raise it");
		// #396: unlimited only from the operator; the pack and a number in .crew.json still lower it.
		assert.equal(parseCiArgs(["--ci", "x", "--cost-cap", "unlimited"], "/cwd").costCap, "unlimited");
		assert.throws(() => parseCiArgs(["--ci", "x", "--cost-cap", "Unlimited"], "/cwd"), /--cost-cap must be/);
		assert.equal(ciCostCap(repo(), 5, "unlimited"), "unlimited", "no pack, no .crew.json cap");
		assert.equal(ciCostCap(repo({ "product-pack.yml": PACK.replace("2.00", "3") }), 5, "unlimited"), 3, "the pack lowers it");
		assert.equal(ciCostCap(repo({ ".crew.json": '{"costCapUsd": 4}' }), 4, "unlimited"), 4, "a number in .crew.json lowers it");
		assert.equal(ciCostCap(repo({ ".crew.json": '{"costCapUsd": "unlimited"}' }), "unlimited", 2), 2, ".crew.json unlimited never raises it");
		assert.throws(() => ciCostCap(repo({ ".crew.json": '{"costCapUsd": "unlimited"}' }), "unlimited"), /a CI job is unlimited only with --cost-cap unlimited/);
		assert.equal(ciCostCap(repo({ "product-pack.yml": PACK }), "unlimited"), 2, "a pack budget bounds it with no operator cap");
		const { crew, dir } = ci();
		const job = await crew.start("t", dir, { ci: { costCap: 1.5 } });
		assert.equal(job.costCap, 1.5, "PACK budget 2 > operator cap 1.5");
	});

	test("Tier 2: globs from risk-map.yml (gate defaults without one); planned and made changes", () => {
		const globs = tier2Globs(repo({ "risk-map.yml": RISK }), settingsHome());
		assert.deepEqual(globs, ["risk-map.yml", ".pi/**", "**/product-pack.yml", ...CREW_ALWAYS_TIER2, "src/payments/**", "package.json"]);
		assert.ok(tier2Globs(repo(), settingsHome()).includes("**/auth/**"), "defaults when there is no map");
		assert.deepEqual(tier2Hits(["src/app.ts", "src/payments/charge.ts", "./package.json", "src\\payments\\x.ts", "docs/package.json"], globs), ["src/payments/charge.ts", "./package.json", "src\\payments\\x.ts"]);
		assert.deepEqual(plannedTier2(PLAN, globs), [], "the Read: line naming risk-map.yml is not a planned change");
		assert.deepEqual(plannedTier2(PLAN.replace("| src/app.ts |", "| src/app.ts, `src/payments/charge.ts` |"), globs), ["src/payments/charge.ts"]);
		assert.deepEqual(plannedTier2(PLAN.replace("| bug | 1 |\n\nTier", "| bug | 2 |\n\nTier"), globs), ["step 2 (tier 2)"]);
		assert.deepEqual(plannedTier2("1. change auth **TIER 2 - needs human approval**", globs), ["a step marked TIER 2"]);
	});
});

/** A crew home with these settings. */
function settingsHome(settings?: CrewSettings): string {
	const home = join(tmp, `home${n++}`);
	mkdirSync(home, { recursive: true });
	if (settings) saveSettings(home, settings);
	return home;
}

describe("Tier 2 globs from the settings", () => {
	const src = (r: string, h: string) => Object.fromEntries(tier2Sources(r, h).map((s) => [s.glob, s.source]));

	test("always, then the repo file, the folder and the global list, each glob once with its source", () => {
		const r = repo({ "risk-map.yml": RISK });
		const home = settingsHome({ tier2Paths: ["g/**", "package.json"], repos: { [r]: { tier2Paths: ["f/**", "g/**"] } } });
		assert.deepEqual(tier2Sources(r, home), [
			{ glob: "risk-map.yml", source: "always" }, { glob: ".pi/**", source: "always" }, { glob: "**/product-pack.yml", source: "always" },
			...CREW_ALWAYS_TIER2.map((glob) => ({ glob, source: "always" })),
			{ glob: "src/payments/**", source: "risk-map.yml" }, { glob: "package.json", source: "risk-map.yml" },
			{ glob: "f/**", source: "folder" }, { glob: "g/**", source: "folder" },
		]);
		assert.deepEqual(tier2Globs(r, home), tier2Sources(r, home).map((s) => s.glob));
		assert.deepEqual(tier2Hits(["f/a.ts", "g/b.ts", "src/app.ts"], tier2Globs(r, home)), ["f/a.ts", "g/b.ts"]);
	});

	test("the global list applies to every folder; a folder's list only to its own", () => {
		const a = repo({ "risk-map.yml": RISK });
		const b = repo({ "risk-map.yml": RISK });
		const home = settingsHome({ tier2Paths: ["g/**"], repos: { [a]: { tier2Paths: ["only-a/**"] } } });
		assert.equal(src(a, home)["only-a/**"], "folder");
		assert.equal(src(b, home)["only-a/**"], undefined);
		assert.equal(src(a, home)["g/**"], "global");
		assert.equal(src(b, home)["g/**"], "global");
	});

	test("with no repo file the defaults apply, and a settings list adds to them, as in the gate (#153)", () => {
		const none = repo();
		assert.equal(src(none, settingsHome())["**/auth/**"], "defaults");
		assert.equal(src(none, settingsHome())["risk-map.yml"], "always");
		// The #153 example: tier2Paths ["web/**"], no risk-map.yml. package.json and .env still stop crew's checks, as the gate refuses them.
		const home = settingsHome({ tier2Paths: ["web/**"] });
		assert.equal(src(none, home)["**/auth/**"], "defaults", "a list never replaces the defaults");
		assert.equal(src(none, home)["web/**"], "global");
		assert.deepEqual(tier2Hits(["package.json", ".env", "web/a.ts", "src/app.ts"], tier2Globs(none, home)), ["package.json", ".env", "web/a.ts"]);
		assert.equal(src(none, settingsHome({ repos: { [none]: { tier2Paths: ["f/**"] } } }))["package.json"], "defaults", "nor does a folder list");
		// The same list as the gate's, given crew's own always list (#193) and the settings' globs (CREW_TIER2_GLOBS).
		assert.deepEqual(new Set(tier2Globs(none, home)), new Set(gateRules.tier2Globs(none, [...CREW_ALWAYS_TIER2, ...settingsTier2Globs(none, home)])));
	});

	test("a repo file with an empty tier2 gets no defaults, with or without settings", () => {
		const r = repo({ "risk-map.yml": "tier2:\n" });
		assert.deepEqual(tier2Globs(r, settingsHome()), ["risk-map.yml", ".pi/**", "**/product-pack.yml", ...CREW_ALWAYS_TIER2]);
		assert.deepEqual(tier2Globs(r, settingsHome({ tier2Paths: ["g/**"] })), ["risk-map.yml", ".pi/**", "**/product-pack.yml", ...CREW_ALWAYS_TIER2, "g/**"]);
	});

	test("a folder key with a trailing slash still matches", () => {
		const r = repo();
		const home = settingsHome();
		writeFileSync(join(home, "settings.json"), JSON.stringify({ repos: { [`${r}/`]: { tier2Paths: ["f/**"] } } }));
		assert.equal(src(r, home)["f/**"], "folder");
	});

	test("a broken settings file stops the check, not falls back to the defaults", () => {
		const home = settingsHome();
		writeFileSync(join(home, "settings.json"), "{ nope");
		assert.throws(() => tier2Globs(repo(), home), /settings\.json/);
	});

	test("settingsTier2Globs: the folder's globs, then the global ones, once each, and nothing from the repo file or the built-ins (#145)", () => {
		const r = repo({ "risk-map.yml": RISK });
		const other = repo();
		const home = settingsHome({ tier2Paths: ["g/**", "f/**"], repos: { [r]: { tier2Paths: ["f/**", "src/payments/**"] } } });
		assert.deepEqual(settingsTier2Globs(r, home), ["f/**", "src/payments/**", "g/**"], "a glob the repo file also has is still passed: the gate reads the worktree's file");
		assert.deepEqual(settingsTier2Globs(other, home), ["g/**", "f/**"], "another folder's list does not apply");
		assert.deepEqual(settingsTier2Globs(other, settingsHome()), []);
		assert.deepEqual(settingsTier2Globs(other, settingsHome({ tier2Paths: ["risk-map.yml", "x/**"] })), ["x/**"], "an always glob the gate has anyway");
	});

	test("crew's list equals the gate's for a repo with a risk-map.yml too, and crew's glob limits are the gate's (#145)", () => {
		const r = repo({ "risk-map.yml": RISK });
		const home = settingsHome({ tier2Paths: ["g/**", "package.json"], repos: { [r]: { tier2Paths: ["f/**"] } } });
		assert.deepEqual(new Set(tier2Globs(r, home)), new Set(gateRules.tier2Globs(r, [...CREW_ALWAYS_TIER2, ...settingsTier2Globs(r, home)])));
		assert.equal(MAX_TIER2_GLOBS, gateRules.MAX_TIER2_GLOBS, "tests/fixtures/gate-rules.ts MAX_TIER2_GLOBS");
		assert.equal(MAX_GLOB_LENGTH, gateRules.MAX_GLOB_LENGTH, "tests/fixtures/gate-rules.ts MAX_GLOB_LENGTH");
	});

	test("the built-in lists are readable for the panel", () => {
		const { defaults, always } = tier2Builtins();
		assert.deepEqual(always, ["risk-map.yml", ".pi/**", "**/product-pack.yml"]);
		assert.ok(defaults.includes("**/auth/**") && defaults.includes("package.json"));
	});

	test("the built-in lists equal the permission gate's, so crew never passes a path the gate refuses (#144)", () => {
		const { defaults, always } = tier2Builtins();
		// The gate's always list is not exported: with an empty risk-map.yml, its tier2Globs is exactly that list.
		assert.deepEqual(always, gateRules.tier2Globs(repo({ "risk-map.yml": "tier2:\n" })), "tests/fixtures/gate-rules.ts ALWAYS_TIER2");
		assert.deepEqual(defaults, gateRules.DEFAULT_TIER2, "tests/fixtures/gate-rules.ts DEFAULT_TIER2");
		// The never-removable set (#143, northernaut-pi ADR 0004): asked to exclude every default, the gate keeps exactly crew's always list, and crew refuses exactly those.
		assert.deepEqual(gateRules.tier2Globs(repo(), { add: [], exclude: [...defaults] }), always, "tests/fixtures/gate-rules.ts: what CREW_TIER2_EXCLUDE never removes");
		assert.deepEqual(defaults.filter((g) => excludeProblem(g)?.includes("can never be removed")), always);
		assert.deepEqual(tier2Hits(["product-pack.yml", "web/product-pack.yml"], tier2Globs(repo({ "risk-map.yml": RISK }), settingsHome())), ["product-pack.yml", "web/product-pack.yml"]);
	});

	test("the Rules view's gate rows equal the permission gate's patterns, each with a reason (#278)", () => {
		assert.deepEqual(GATE_DANGEROUS.map((r) => r.pattern), gateRules.DANGEROUS.map(String), "tests/fixtures/gate-rules.ts DANGEROUS");
		assert.deepEqual(GATE_OUTBOUND.map((r) => r.pattern), gateRules.OUTBOUND.map(String), "tests/fixtures/gate-rules.ts OUTBOUND");
		for (const row of [...GATE_DANGEROUS, ...GATE_OUTBOUND, ...GATE_OTHER]) assert.ok(row.reason.length > 10, `a reason for ${row.pattern}`);
	});
});

describe("crew run --ci: the flow", () => {
	test("happy path: no approvals; crew's own test run fails before and passes after; draft PR with evidence section", async () => {
		const { engine, actions, testRuns, start } = ci();
		const job = await start();
		assert.equal(job.status, "done", job.note ?? "(none)");
		assert.deepEqual(roles(engine), ["planner", "reproducer", "worker", "reviewer"]);
		for (const c of engine.calls) assert.deepEqual(c.allowedCommands, ["npm ci", "npm test"], `${c.role} gets the pack's commands for the gate`);
		assert.deepEqual(testRuns, ["npm test", "npm test"]);
		assert.equal(job.costCap, 2, "budget from product-pack.yml");
		assert.deepEqual(actions.pushes, [job.reviewedSha]);
		assert.equal(job.prUrl, "https://github.com/o/r/pull/9");
		const pr = actions.prs[0];
		assert.equal(pr.title, "crew: #7 Totals are wrong");
		assert.match(pr.body, /^Closes o\/r#7$/m);
		assert.match(pr.body, /^- \[x\] Reproduced: `npm test` exited 1 with the new failing test/m);
		assert.match(pr.body, /^- \[x\] Fixed: `npm test` exited 0 on the reviewed commit/m);
		assert.match(pr.body, /^- Files changed: `tests\/bug\.test\.ts`, `src\/app\.ts`$/m);
		assert.match(pr.body, /^## Before you merge$/m);
		assert.match(pr.body, /_The reviewer wrote no summary/, "no PR summary section: a fallback line, not an empty section");
		assert.doesNotMatch(pr.body, /^body$/m, "the issue body is not copied into the PR");
		assert.match(engine.calls[3].prompt, /Plan check:[\s\S]*Approved plan:\n## Plan: fix x/, "the reviewer checks the plan was followed");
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

	test("PR body: the reviewer's summary first, sanitized; plan without the approval line; review collapsed without the summary", async () => {
		const review = [
			"## Review: #7", "Verdict: APPROVE", "Items: none", "",
			"PR summary:", "What was wrong: totals skip tax. Fixes other/repo#3, ask @someone <!-- hidden -->", "How to test in dev:", "1. Add 2 items", "Plan check:", "- Step 1: done",
		].join("\n");
		const { actions, start } = ci({ replies: { planner: [`${PLAN}\n\nWaiting for "go".`], reviewer: [review] } });
		const job = await start();
		assert.equal(job.status, "done", job.note ?? "(none)");
		const body = actions.prs[0].body;
		const summaryAt = body.indexOf("## Summary\n\nWhat was wrong: totals skip tax.");
		assert.ok(summaryAt > 0 && summaryAt < body.indexOf("## Evidence"), "the summary leads");
		assert.match(body, /Fixes `other\/repo#3`, ask @\u200bsomeone/, "model text closes no other issue and pings nobody");
		assert.doesNotMatch(body, /hidden|Waiting for/);
		assert.match(body, /<summary>Review<\/summary>\n\n## Review: #7\nVerdict: APPROVE\nItems: none\n\n<\/details>/, "the summary is not repeated in the review");
		assert.equal((body.match(/^Closes /gm) ?? []).length, 1);
	});

	test("scenarios: a plan without them stops; a missing or skipped scenario test stops; the PR lists them for staging", async () => {
		const none = ci({ replies: { planner: [PLAN.split("## Scenarios")[0]] } });
		let job = await none.start();
		assert.equal(job.status, "needs_human");
		assert.equal(job.note, "the plan lists no test scenarios (| S1 | ... | rows)");
		assert.deepEqual(roles(none.engine), ["planner"]);
		const missing = ci();
		missing.actions.scenarioEdit = '+test("scenario-1: x", () => {});';
		job = await missing.start();
		assert.equal(job.note, "scenario tests: no scenario-<n> test for S2");
		assert.equal(missing.testRuns.length, 1, "after-run skipped");
		const skipped = ci();
		skipped.actions.scenarioEdit = '+test("scenario-1: x", () => {});\n+test.skip("scenario-2: y", () => {});';
		assert.equal((await skipped.start()).note, "scenario tests: a test is skipped, focused or todo in tests/bug.test.ts");
		const ok = ci();
		job = await ok.start();
		assert.equal(job.status, "done", job.note ?? "(none)");
		const body = ok.actions.prs[0].body;
		assert.match(body, /## Test in staging\n[\s\S]*- \[ \] \*\*S1: Exactly 10 pens\*\*\n {2}- Steps: Add pens to the cart, open checkout\n {2}- Data: 10 pens at 1\.00\n {2}- Expected: Total 9\.00\n- \[ \] \*\*S2: 9 pens\*\*/);
		assert.match(body, /Every scenario has its test \(`scenario-1`, `scenario-2`\)/);
		assert.match(ok.engine.calls[0].prompt, /\| S1 \|/, "the planner is asked for the table");
		assert.match(ok.engine.calls[1].prompt, /one automated test per scenario/);
		// An unrelated open bug must not block a low-risk fix (Telloop sandbox, 2026-10-26).
		assert.match(ok.engine.calls[0].prompt, /no scenario expects something another part of the app owns/);
		const review = ok.engine.calls.find((c) => /You are the REVIEWER/.test(c.prompt))?.prompt ?? "";
		// The reviewer skill's steps 10 and 11 now say code the diff does not touch never blocks (#183); crew keeps the scenario case.
		assert.match(review, /Use the reviewer skill/);
		assert.match(review, /A scenario test that can only pass once a problem outside this change is fixed is a \[must\] item to narrow it/);
	});

	test("planScenarios and scenarioProblems", () => {
		assert.deepEqual(planScenarios(PLAN).map((s) => [s.n, s.name, s.expected]), [[1, "Exactly 10 pens", "Total 9.00"], [2, "9 pens", "Total 9.00, no discount"]]);
		assert.deepEqual(plannedTier2(PLAN.replace("Total 9.00 |", "2 items, see src/payments/x.ts |"), tier2Globs(repo({ "risk-map.yml": RISK }), settingsHome())), [], "scenario rows are not plan steps");
		assert.deepEqual(planScenarios("| 1 | a | b | c | d |\n| **S3** | x | y | z | w |\n| S3 | dup | | | |"), [{ n: 3, name: "x", steps: "y", data: "z", expected: "w" }]);
		const s = planScenarios("| S1 | a | b | c | d |\n| S2 | a | b | c | d |");
		const d = (body: string) => `diff --git a/t.test.ts b/t.test.ts\n--- a/t.test.ts\n+++ b/t.test.ts\n@@ -0,0 +1,2 @@\n${body}`;
		assert.deepEqual(scenarioProblems(d('+test("scenario-1: a")\n+def test_scenario_2():'), s), []);
		assert.deepEqual(scenarioProblems(d('+test("scenario-12: a")\n+func TestScenario2(t *testing.T) {'), s), ["no scenario-<n> test for S1"], "scenario-12 is not scenario-1");
		assert.deepEqual(scenarioProblems(d('-test("scenario-1: a")\n+test("scenario-2: a")'), s), ["no scenario-<n> test for S1"], "a removed line does not count");
		assert.deepEqual(scenarioProblems(d('+test("scenario-1: a")\n+it.only("scenario-2: a")'), s), ["a test is skipped, focused or todo in t.test.ts"]);
		assert.ok(TEST_FILE.test("src/cart.test.ts") && TEST_FILE.test("tests/x.py") && TEST_FILE.test("pkg/a_test.go") && !TEST_FILE.test("src/todo.ts"));
	});

	test("safeMarkdown: a mention stays broken whatever the text around it does", () => {
		const live = /(^|[^A-Za-z0-9])@[A-Za-z0-9]/;
		for (const t of ["`x @octocat`", "``@octocat", "_@octocat_", "*@octocat*", "@org/team", "see /@octocat", "[a](https://x.io)@octocat", "<https://x.io>@octocat", "(@octocat)", "`https://x.io/`@octocat", "`https://x.io/`/@octocat", "| https://x.io/|@octocat |", "\"https://x.io/\"@octocat", "'https://x.io/'@octocat"]) {
			assert.doesNotMatch(safeMarkdown(t, 1000), live, t);
		}
	});

	test("safeMarkdown: an entity spelling of @ is no way around that", () => {
		for (const t of ["&#64;octocat", "&#064;octocat", "&#x40;octocat", "&#X40;octocat", "&commat;octocat", "`https://x.io/`&#64;octocat"]) {
			assert.ok(safeMarkdown(t, 1000).endsWith("@\u200boctocat"), t);
		}
	});

	test("redact: secret names in any case, ordinary code untouched", () => {
		assert.equal(redact("api_key=abc and Token=xyz --api-key=q PASSWORD=p MY_KEY=k"), "api_key=*** and Token=*** --api-key=*** PASSWORD=*** MY_KEY=***");
		for (const code of ["monkey=5", "key===x", "token==x", "--sort-key=name", "primary_key=id", "max_tokens=5"]) assert.equal(redact(code), code);
	});

	test("CiGitActions.push refuses an unsafe branch, as GitActions does", async () => {
		await assert.rejects(new CiGitActions().push(tmp, "a..b", "a".repeat(40)), /refusing to push/);
	});

	test("safeMarkdown, splitPrSummary, ciPlan", () => {
		assert.equal(safeMarkdown("a <details><summary>x</summary> b </details> close #4, resolved: o/r#5 cc @x-y", 1000), "a <summary>x</summary> b  close `#4`, resolved: `o/r#5` cc @\u200bx-y");
		assert.equal(safeMarkdown("mail me a@b.com or see https://x.io/@me", 1000), "mail me a@b.com or see https://x.io/@me", "emails and URLs are not mentions");
		assert.match(safeMarkdown("x".repeat(50), 10), /^x{10}\n\n_\(cut: longer than 10 characters\)_$/);
		assert.deepEqual(splitPrSummary("r\n**PR summary:**\ns"), { review: "r", summary: "s" });
		assert.deepEqual(splitPrSummary("r only"), { review: "r only" });
		assert.equal(ciPlan('## Plan\nstep\nWaiting for "go".\n'), "## Plan\nstep");
	});

	test("the test passes before the fix: not reproduced, needs_human, nothing else runs", async () => {
		const { engine, actions, start } = ci({ exits: [0] });
		const job = await start();
		assert.equal(job.status, "needs_human");
		assert.match(job.note ?? "", /could not reproduce: `npm test` passes/);
		assert.deepEqual(roles(engine), ["planner", "reproducer"]);
		assert.equal(actions.pushes.length, 0);
	});

	test("the reproducer makes no changes: needs_human, tests never run; the worker makes none: stops", async () => {
		const a = ci({ repro: [] });
		let job = await a.start();
		assert.equal(job.status, "needs_human");
		assert.equal(job.note, "could not reproduce: the reproducer made no changes");
		assert.deepEqual(a.testRuns, []);
		assert.deepEqual(a.actions.commits, []);
		const b = ci({ work: [] });
		job = await b.start();
		assert.equal(job.status, "needs_human");
		assert.equal(job.note, "worker made no new commits in round 2", "the worker was asked again once (#179: an automatic answer that grants nothing runs for CI too)");
		assert.equal(job.answers?.find((x) => x.cause === "commit")?.result, "failed");
		assert.equal(b.actions.pushes.length, 0);
	});

	test("agents only edit (the gate blocks git add/commit headless): crew commits the reproducer's and each worker round's work", async () => {
		const { engine, actions, testRuns, start } = ci({ repro: [], work: [], replies: { reviewer: ["Verdict: REQUEST CHANGES\n- Must: x", "Verdict: APPROVE"] } });
		const orig = engine.runStep.bind(engine);
		engine.runStep = async (req) => {
			if (req.role === "reproducer") actions.dirty = ["?? tests/bug.test.ts", "?? tests/helper.ts"];
			if (req.role === "worker") actions.dirty = ["M src/app.ts"];
			return orig(req);
		};
		const job = await start();
		assert.equal(job.status, "done", job.note ?? "(none)");
		assert.deepEqual(actions.commits, ["test: reproduce the reported bug (crew)", "fix: make the reproduction test pass (crew round 1)", "fix: make the reproduction test pass (crew round 2)"]);
		assert.equal(job.ci?.reproSha, actions.history[1].sha);
		assert.deepEqual(await actions.changedFiles("", "base", job.ci!.reproSha!), ["tests/bug.test.ts", "tests/helper.ts"]);
		assert.deepEqual(job.steps.filter((s) => s.role === "worker").map((s) => s.headAfter), [actions.history[2].sha, actions.history[3].sha]);
		assert.deepEqual(testRuns, ["npm test", "npm test"]);
		assert.deepEqual(actions.pushes, [actions.history[3].sha]);
		for (const c of engine.calls.filter((c) => c.role === "reproducer" || c.role === "worker")) {
			assert.match(c.prompt, /Do NOT run git add or git commit: the crew commits/, c.role);
			assert.doesNotMatch(c.prompt, /Commit (the test|your changes)/, c.role);
		}
	});

	test("crew's commits keep the checks: a worker editing the reproduction test, or Tier 2, is still caught", async () => {
		const a = ci({ work: [] });
		const origA = a.engine.runStep.bind(a.engine);
		a.engine.runStep = async (req) => {
			if (req.role === "worker") a.actions.dirty = ["M src/app.ts", "M tests/bug.test.ts"];
			return origA(req);
		};
		let job = await a.start();
		assert.match(job.note ?? "", /changed the reproduction test: tests\/bug\.test\.ts/);
		assert.equal(a.actions.pushes.length, 0);
		const b = ci({ work: [] });
		const orig = b.engine.runStep.bind(b.engine);
		b.engine.runStep = async (req) => {
			if (req.role === "worker") b.actions.dirty = ["?? src/payments/charge.ts"];
			return orig(req);
		};
		job = await b.start();
		assert.equal(job.status, "proposal");
		assert.equal(b.actions.pushes.length, 0);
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
		assert.match(job.note ?? "", /changed the reproduction test: tests\/bug\.test\.ts \(changed or removed lines\)/);
		assert.equal(actions.pushes.length, 0);
		assert.equal(testRuns.length, 1, "after-run skipped");
	});

	test("the fix adds tests to the reproduction test's file: allowed; an added skip or only is not", async () => {
		const ok = ci({ work: ["src/app.ts", "tests/bug.test.ts"] });
		ok.actions.testEdit = '+test("9 items pay full price", () => {\n+  expect(total(9)).toBe(900);\n+});';
		const job = await ok.start();
		assert.equal(job.status, "done", job.note ?? "(none)");
		const bad = ci({ work: ["src/app.ts", "tests/bug.test.ts"] });
		bad.actions.testEdit = '+test.only("other", () => {});';
		assert.match((await bad.start()).note ?? "", /tests\/bug\.test\.ts \(adds a skip, only or todo\)/);
	});

	test("reproTestEdits: only added lines pass", () => {
		const d = (body: string, file = "t.test.ts") => `diff --git a/${file} b/${file}\nindex 1..2 100644\n--- a/${file}\n+++ b/${file}\n@@ -3,0 +4,2 @@\n${body}`;
		assert.deepEqual(reproTestEdits(""), []);
		assert.deepEqual(reproTestEdits(d('+test("x", () => {});\n+// -- not a removal\n\\ No newline at end of file')), []);
		assert.deepEqual(reproTestEdits(d("-expect(a).toBe(1);\n+expect(a).toBe(2);")), ["t.test.ts (changed or removed lines)"]);
		assert.deepEqual(reproTestEdits(d("--- a removed line that looks like a header")), ["t.test.ts (changed or removed lines)"]);
		for (const w of ["test.skip(", "it.todo(", "describe.only(", "xit(", "fdescribe(", "test.skipIf(true)("]) assert.equal(reproTestEdits(d(`+${w}"x", () => {});`)).length, 1, w);
		assert.deepEqual(reproTestEdits("diff --git a/t.bin b/t.bin\nindex 1..2 100644\nBinary files a/t.bin and b/t.bin differ"), ["t.bin (binary change)"]);
		assert.deepEqual(reproTestEdits("diff --git a/gone.ts b/gone.ts\ndeleted file mode 100644\n--- a/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-x"), ["gone.ts (changed or removed lines)"]);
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

	test("a review that crosses the budget still opens its draft PR: a push costs no model money", async () => {
		const { start } = ci({ files: { "product-pack.yml": PACK.replace("2.00", "0.35") } });
		const job = await start();
		assert.equal(job.status, "done");
		assert.ok(job.costTotal > Number(job.costCap));
		assert.equal(ciExitCode(ciResult(job).status), 0);
		assert.equal(ciResult(job).costCap, 0.35, "a runner can see that costUsd went past the cap");
	});

	test("over the product-pack budget: over_budget, exit 3", async () => {
		const { engine, start } = ci({ files: { "product-pack.yml": PACK.replace("2.00", "0.15") } });
		const job = await start();
		assert.equal(job.status, "over_budget");
		assert.equal(engine.calls.length, 2);
		assert.equal(ciExitCode(ciResult(job).status), 3);
	});

	test("interactive jobs are unchanged: no reproducer, no test runs, waits for plan approval", async () => {
		const { crew, engine, testRuns, dir } = ci({ replies: { planner: [PLAN6] } }); // the planner template's plan (#231)
		const job = await crew.start("t", dir);
		assert.equal(job.status, "awaiting_plan_approval");
		assert.equal(job.ci, undefined);
		assert.equal(job.costCap, DEFAULTS.costCapUsd);
		assert.deepEqual(roles(engine), ["planner"]);
		assert.equal(engine.calls[0].allowedCommands, undefined, "no allowlist without a sandbox or the runTests opt-in: an allowed command runs worker-written files (#69)");
		const opted = ci();
		await opted.crew.start("t", opted.dir, { runTests: true });
		assert.deepEqual(opted.engine.calls[0].allowedCommands, ["npm ci", "npm test"], "with runTests on, the repo's own commands, as in CI (#69)");
		const board = ci();
		await board.crew.start("t", board.dir, { runTests: true, issue: 7 });
		assert.equal(board.engine.calls[0].allowedCommands, undefined, "never a board job: other people write its issue");
		assert.deepEqual(testRuns, []);
		const worker = workerPrompt(job, "plan");
		assert.match(worker, /Commit your changes there with clear messages\./, "interactive workers still commit themselves");
		assert.doesNotMatch(worker, /Do NOT run git add/);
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
		const capped = ci();
		assert.equal(await ciMain(["--ci", "x", "--repo", capped.dir, "--cost-cap", "0.15"], () => capped.crew), 3, "--cost-cap reaches the job");
		const badModels = join(tmp, "models.json");
		assert.equal(await ciMain(["--ci", "x", "--result", badModels], () => { throw new Error("CREW_MODELS must be a JSON object {role: model}"); }), 1);
		assert.match(JSON.parse(readFileSync(badModels, "utf8")).reason, /CREW_MODELS/, "a crew that cannot be made is a failed result");
	});

	test("CI step summary on stderr: role, round, status, cost, tool calls, blocked commands; no model text, issue text or file content", async () => {
		const { crew, engine, dir } = ci();
		writeFileSync(join(dir, "app.ts"), "FILE-CONTENT-XYZ");
		const orig = engine.runStep.bind(engine);
		engine.runStep = async (req) => {
			const r = await orig(req);
			if (req.role !== "reproducer") return { ...r, toolCalls: 2 };
			return { ...r, text: "MODEL-TEXT-XYZ", toolCalls: 7, blocked: ["git add -A", "git commit -m 'x' ghp_abcdefghijklmnopqrstuvwxyz0123"] };
		};
		const lines: string[] = [];
		const saved = console.error;
		console.error = (...a: unknown[]) => void lines.push(a.join(" "));
		let code: number;
		try {
			code = await ciMain(["--ci", "--issue", "o/r#7", "--repo", dir], () => crew, async () => "#7 Totals are wrong\n\nISSUE-BODY-XYZ");
		} finally {
			console.error = saved;
		}
		assert.equal(code, 0);
		assert.deepEqual(lines, [
			"crew ci step: planner round 1 done $0.100 tools 2",
			"crew ci step: reproducer round 1 done $0.100 tools 7  blocked: git add -A | git commit -m 'x' ***",
			"crew ci step: worker round 1 done $0.100 tools 2",
			"crew ci step: reviewer round 1 done $0.100 tools 2",
		]);
		assert.doesNotMatch(lines.join("\n"), /XYZ|Totals|Verdict|Plan/);
	});

	test("commitAll with real git: tracked and untracked files (.gitignore honoured), fixed message and identity, no repo hook runs", async () => {
		const dir = repo({ "a.txt": "a", ".gitignore": "ignored.txt\n" });
		const marker = join(tmp, `hook-ran${n++}`).replace(/\\/g, "/");
		const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" }).trim();
		git("init", "-q", "-b", "trunk");
		git("add", ".");
		git("commit", "-q", "-m", "base");
		const hook = (folder: string) => {
			mkdirSync(folder, { recursive: true });
			for (const h of ["pre-commit", "commit-msg", "post-commit"]) {
				writeFileSync(join(folder, h), `#!/bin/sh\necho ${h} >> "${marker}"\nexit 1\n`);
				chmodSync(join(folder, h), 0o755);
			}
		};
		hook(join(dir, ".git", "hooks"));
		await pinConfig(gitIn, dir);
		const actions = new CiGitActions();
		assert.equal(await actions.commitAll(dir, "nothing"), false, "clean tree: no commit");
		writeFileSync(join(dir, "a.txt"), "changed");
		writeFileSync(join(dir, "b.txt"), "new");
		writeFileSync(join(dir, "ignored.txt"), "ignored");
		// Explicit, so a global core.hooksPath on the dev machine cannot hide the repo's hook.
		assert.throws(() => git("-c", "core.hooksPath=.git/hooks", "commit", "-q", "--allow-empty", "-m", "plain"), "the repo's hook would block a normal commit");
		assert.equal(existsSync(marker), true);
		rmSync(marker, { force: true });
		assert.equal(await actions.commitAll(dir, "test: reproduce the reported bug (crew)"), true);
		assert.equal(git("log", "-1", "--format=%s|%an <%ae>|%cn <%ce>"), "test: reproduce the reported bug (crew)|Northernaut fix team <fix-team@users.noreply.github.com>|Northernaut fix team <fix-team@users.noreply.github.com>");
		assert.deepEqual(git("show", "--name-only", "--format=", "HEAD").split("\n"), ["a.txt", "b.txt"]);
		assert.deepEqual(await actions.uncommitted(dir), [], "ignored.txt stays ignored and uncommitted");
		// core.hooksPath set in the repo's own config is overridden too.
		hook(join(dir, "myhooks"));
		git("config", "core.hooksPath", "myhooks");
		git("add", "myhooks");
		git("-c", "core.hooksPath=.git/none", "commit", "-q", "-m", "hooks");
		assert.throws(() => git("commit", "-q", "--allow-empty", "-m", "plain"), "core.hooksPath from the repo config would block it");
		rmSync(marker, { force: true });
		await pinConfig(gitIn, dir); // the person set it: a new job pins it
		writeFileSync(join(dir, "c.txt"), "c");
		assert.equal(await actions.commitAll(dir, "fix: make the reproduction test pass (crew round 1)"), true);
		assert.equal(git("log", "-1", "--format=%s"), "fix: make the reproduction test pass (crew round 1)");
		assert.equal(existsSync(marker), false, "no hook ran during crew's commits");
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
		assert.equal(await actions.diff(dir, base, sha, []), "", "no paths: no diff of the whole tree");
		writeFileSync(join(dir, "a.txt"), "a\n");
		git("commit", "-qam", "newline");
		const before = (await actions.head(dir)).sha;
		writeFileSync(join(dir, "a.txt"), "a\nmore\n");
		git("commit", "-qam", "append");
		const appended = (await actions.head(dir)).sha;
		assert.deepEqual(reproTestEdits(await actions.diff(dir, before, appended, ["a.txt"])), [], "real git: an appended line passes");
		writeFileSync(join(dir, "a.txt"), "changed\nmore\n");
		git("commit", "-qam", "change");
		const last = (await actions.head(dir)).sha;
		assert.deepEqual(reproTestEdits(await actions.diff(dir, appended, last, ["a.txt"])), ["a.txt (changed or removed lines)"]);
		await actions.push(dir, "crew/j1", last);
		assert.equal(await actions.remoteSha(dir, "crew/j1"), last);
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

	test("review I5: the host test run gets a step's git credential clearing: no helper, no askpass, no GIT_ASKPASS, no ssh agent", async () => {
		const dir = repo();
		const out = join(dir, "env.json");
		writeFileSync(join(dir, "dump.cjs"), `require("fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.env))`);
		const mine = { GIT_ASKPASS: "/x/askpass.sh", SSH_ASKPASS: "/x/ssh-askpass", SSH_AUTH_SOCK: "/tmp/agent.sock", GIT_CONFIG_PARAMETERS: "'credential.helper=!evil'", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "credential.helper", GIT_CONFIG_VALUE_0: "!evil" };
		const was = Object.fromEntries(Object.keys(mine).map((k) => [k, process.env[k]]));
		Object.assign(process.env, mine);
		try {
			assert.equal((await shellTestRunner(dir, "node dump.cjs")).exitCode, 0);
		} finally {
			for (const [k, v] of Object.entries(was)) v === undefined ? delete process.env[k] : (process.env[k] = v);
		}
		const seen = JSON.parse(readFileSync(out, "utf8")) as Record<string, string>;
		for (const k of ["GIT_ASKPASS", "SSH_ASKPASS", "SSH_AUTH_SOCK", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]) assert.equal(seen[k], undefined, k);
		assert.deepEqual([seen.GIT_CONFIG_PARAMETERS, seen.GIT_TERMINAL_PROMPT, seen.CI], ["'credential.helper=' 'core.askPass=' 'http.extraHeader='", "0", "1"]);
	});

	test("PiEngine: CI drops the GitHub token from Pi's environment, sets CREW_ROLE and the job's allowlist, grants and Tier 2 globs (Windows and Linux)", async () => {
		const dir = repo();
		const script = join(dir, "fakepi.mjs");
		writeFileSync(script, [
			'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {',
			"  const text = JSON.stringify({ gh: process.env.GH_TOKEN ?? null, role: process.env.CREW_ROLE, allowed: process.env.CREW_ALLOWED_COMMANDS ?? null, granted: process.env.CREW_GRANTED_COMMANDS ?? null, tier2: process.env.CREW_TIER2_GLOBS ?? null });",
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
		// Values in crew's own shell never reach a step: a step must not get, or pass on, an allowlist, grants or globs crew did not set.
		const inherited = ["CREW_ALLOWED_COMMANDS", "CREW_GRANTED_COMMANDS", "CREW_TIER2_GLOBS"];
		for (const k of inherited) process.env[k] = '["inherited; must not reach pi"]';
		try {
			const ciReq = { ...req, allowedCommands: ["npm ci", "npm test"], grantedCommands: ["npm test\nnpm run x"], tier2Globs: ["web/**"] };
			assert.deepEqual(JSON.parse((await new PiEngine(cmd, 60_000, ["GH_TOKEN"]).runStep(ciReq)).text), { gh: null, role: "reproducer", allowed: '["npm ci","npm test"]', granted: '["npm test\\nnpm run x"]', tier2: '["web/**"]' });
			assert.deepEqual(JSON.parse((await new PiEngine(cmd, 60_000).runStep(req)).text), { gh: "not-a-real-token", role: "reproducer", allowed: null, granted: null, tier2: null }, "interactive default unchanged, nothing inherited");
			assert.deepEqual(JSON.parse((await new PiEngine(cmd, 60_000).runStep({ ...req, grantedCommands: [], tier2Globs: [] })).text).granted, null, "an empty list is not passed");
		} finally {
			if (saved === undefined) delete process.env.GH_TOKEN;
			else process.env.GH_TOKEN = saved;
			for (const k of inherited) delete process.env[k];
		}
	});
});

describe("crew run --ci --handoff and crew publish (real git, local bare remote)", () => {
	const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" }).trim();

	/** The agent job has no token: anything that would reach GitHub is recorded and refused. */
	class NoNetActions extends CiGitActions {
		calls: string[] = [];
		private refuse(what: string): never {
			this.calls.push(what);
			throw new Error(`${what} in the agent job`);
		}
		async push(): Promise<void> {
			this.refuse("push");
		}
		async remoteSha(): Promise<string | undefined> {
			this.refuse("remoteSha");
		}
		async findPr(): Promise<string | undefined> {
			this.refuse("findPr");
		}
		async createPr(): Promise<string> {
			this.refuse("createPr");
		}
	}

	/** The publish job: real git push to the bare remote, fake gh. */
	class FakeGhActions extends CiGitActions {
		prs: { base: string; branch: string; title: string; body: string }[] = [];
		async findPr(): Promise<string | undefined> {
			return undefined;
		}
		async createPr(_r: string, branch: string, title: string, body: string): Promise<string> {
			this.prs.push({ base: this.base, branch, title, body });
			return "https://github.com/o/r/pull/11";
		}
	}

	/** Fake Pi that writes real files, the reproducer a test, the worker a fix; with `commit`, it also commits them. */
	function gitEngine(commit = true) {
		const calls: StepRequest[] = [];
		const engine: Engine = {
			async runStep(req) {
				calls.push(req);
				const file = ({ reproducer: "tests/bug.test.ts", worker: "src/app.ts" } as Record<string, string>)[req.role];
				if (file) {
					mkdirSync(dirname(join(req.cwd, file)), { recursive: true });
					writeFileSync(join(req.cwd, file), req.role === "reproducer" ? 'test("scenario-1: x");\ntest("scenario-2: y");\n' : req.role);
					if (commit) {
						g(req.cwd, "add", ".");
						g(req.cwd, "commit", "-q", "-m", req.role);
					}
				}
				return { text: ({ planner: PLAN, reviewer: "Verdict: APPROVE" } as Record<string, string>)[req.role] ?? "ok", cost: 0.1 };
			},
		};
		return { engine, calls };
	}

	/** Agent job: a repo on trunk pushed to a bare remote; `crew run --ci --task-file --handoff`. `agentCommits: false`: the gate blocked git commit. */
	async function agentJob(agentCommits = true, setup = (_dir: string) => {}) {
		const dir = repo({ "product-pack.yml": PACK, "risk-map.yml": RISK, "src/app.ts": "bug" });
		const bare = join(tmp, `remote${n++}.git`);
		execFileSync("git", ["init", "-q", "--bare", bare]);
		g(dir, "init", "-q", "-b", "trunk");
		g(dir, "add", ".");
		g(dir, "commit", "-q", "-m", "base");
		g(dir, "remote", "add", "origin", bare);
		g(dir, "push", "-q", "origin", "trunk");
		setup(dir);
		const taskFile = join(tmp, `task${n++}.json`);
		writeFileSync(taskFile, JSON.stringify({ repo: "o/r", number: 7, title: "Totals are wrong", body: "Steps: ..." }));
		const handoff = join(tmp, `handoff${n++}`);
		const result = join(tmp, `result${n++}.json`);
		const actions = new NoNetActions();
		const { engine, calls } = gitEngine(agentCommits);
		const exits = [1, 0];
		const crew = new Crew(new Store(tmp), engine, actions, () => DEFAULTS, async () => ({ exitCode: exits.shift() ?? 0 }));
		const code = await ciMain(["--ci", "--task-file", taskFile, "--handoff", handoff, "--repo", dir, "--result", result], () => crew, async () => {
			throw new Error("gh in the agent job");
		});
		return { code, dir, bare, baseSha: g(dir, "rev-parse", "trunk"), handoff, result, actions, calls };
	}

	function publishCheckout(bare: string): string {
		const pub = join(tmp, `pub${n++}`);
		execFileSync("git", ["clone", "-q", "--branch", "trunk", bare, pub]);
		return pub;
	}
	const crewBranches = (bare: string) => g(bare, "for-each-ref", "refs/heads/crew");

	test("parseCiArgs and readTaskFile: --task-file and --handoff; exactly one task source", () => {
		const a = parseCiArgs(["--ci", "--task-file", "t.json", "--handoff", "out", "--repo", "/w/r"], "/cwd");
		assert.equal(a.taskFile, resolve("t.json"));
		assert.equal(a.handoff, resolve("out"));
		assert.equal(a.task, undefined);
		assert.equal(a.issue, undefined);
		for (const bad of [["--ci", "--task-file", "t.json", "--issue", "o/r#1"], ["--ci", "--task-file", "t.json", "a task"], ["--ci", "--handoff", "out"], ["--ci", "x", "--handoff"]]) {
			assert.throws(() => parseCiArgs(bad, "/cwd"), JSON.stringify(bad));
		}
		const f = join(tmp, "tf.json");
		writeFileSync(f, JSON.stringify({ repo: "o/r", number: 7, title: "T", body: null }));
		const t = readTaskFile(f);
		assert.equal(t.issue, "o/r#7");
		assert.match(t.task, /^#7 T\n\nGitHub issue https:\/\/github\.com\/o\/r\/issues\/7:/);
		for (const bad of [{ repo: "o/r;x", number: 7, title: "T" }, { repo: "o/r", number: 7.5, title: "T" }, { repo: "o/r", number: 7 }]) {
			writeFileSync(f, JSON.stringify(bad));
			assert.throws(() => readTaskFile(f), JSON.stringify(bad));
		}
	});

	test("--handoff: bundle + handoff.json, result ready (exit 0); never pushes or calls gh", async () => {
		const a = await agentJob();
		assert.equal(a.code, 0);
		assert.deepEqual(a.actions.calls, [], "no push, ls-remote or gh");
		assert.deepEqual(a.calls.map((c) => c.role), ["planner", "reproducer", "worker", "reviewer"]);
		assert.match(a.calls[0].prompt, /#7 Totals are wrong\n\nGitHub issue https:\/\/github\.com\/o\/r\/issues\/7:\nSteps: \.\.\./, "same task wording as --issue");
		const r = JSON.parse(readFileSync(a.result, "utf8"));
		assert.equal(r.status, "ready");
		assert.match(r.branch, /^crew\/j\w+$/);
		assert.equal(r.prUrl, undefined);
		const h = JSON.parse(readFileSync(join(a.handoff, "handoff.json"), "utf8"));
		assert.deepEqual(Object.keys(h).sort(), ["base", "baseSha", "body", "branch", "closes", "headSha", "jobId", "title"]);
		assert.equal(h.branch, r.branch);
		assert.equal(h.branch, `crew/${h.jobId}`);
		assert.equal(h.base, "trunk");
		assert.equal(h.baseSha, a.baseSha);
		assert.equal(h.headSha, g(a.dir, "rev-parse", h.branch));
		assert.equal(h.closes, "o/r#7");
		assert.equal(h.title, "crew: #7 Totals are wrong");
		assert.match(h.body, /^Closes o\/r#7$/m);
		assert.match(h.body, /^- \[x\] Reproduced: `npm test` exited 1 /m);
		assert.match(h.body, /^- \[x\] Fixed: `npm test` exited 0 /m);
		assert.match(h.body, /^## Evidence \(checked by crew/m);
		assert.equal(g(a.dir, "bundle", "list-heads", join(a.handoff, "fix.bundle")), `${h.headSha} refs/heads/${h.branch}`);
		assert.equal(crewBranches(a.bare), "", "nothing reached the remote");
	});

	test("agents that cannot commit, in a repo whose hooks would fail: crew commits each step, the hand-off is ready", async () => {
		const marker = join(tmp, `hook-ran${n++}`).replace(/\\/g, "/");
		const a = await agentJob(false, (dir) => {
			for (const folder of [join(dir, ".git", "hooks"), join(dir, ".git", "myhooks")]) {
				mkdirSync(folder, { recursive: true });
				writeFileSync(join(folder, "pre-commit"), `#!/bin/sh\necho ran >> "${marker}"\nexit 1\n`);
				chmodSync(join(folder, "pre-commit"), 0o755);
			}
			g(dir, "config", "core.hooksPath", ".git/myhooks");
		});
		assert.equal(a.code, 0);
		const r = JSON.parse(readFileSync(a.result, "utf8"));
		assert.equal(r.status, "ready", r.reason ?? "(none)");
		assert.equal(g(a.dir, "log", "--format=%s|%an|%ce", `trunk..${r.branch}`), [
			"fix: make the reproduction test pass (crew round 1)|Northernaut fix team|fix-team@users.noreply.github.com",
			"test: reproduce the reported bug (crew)|Northernaut fix team|fix-team@users.noreply.github.com",
		].join("\n"));
		assert.deepEqual(g(a.dir, "diff", "--name-only", `trunk..${r.branch}`).split("\n"), ["src/app.ts", "tests/bug.test.ts"]);
		assert.equal(existsSync(marker), false, "no repo hook ran");
	});

	test("crew publish: verifies, pushes exactly headSha, opens the draft PR; result keeps the agent job's cost and tests", async () => {
		const a = await agentJob();
		const h = JSON.parse(readFileSync(join(a.handoff, "handoff.json"), "utf8"));
		const pub = publishCheckout(a.bare);
		const actions = new FakeGhActions();
		assert.equal(await publishMain(["--handoff", a.handoff, "--repo", pub, "--result", a.result], actions), 0);
		assert.equal(crewBranches(a.bare).split(/\s/)[0], h.headSha);
		assert.deepEqual(actions.prs, [{ base: "trunk", branch: h.branch, title: h.title, body: h.body }]);
		const r = JSON.parse(readFileSync(a.result, "utf8"));
		assert.equal(r.status, "pr_opened");
		assert.equal(r.prUrl, "https://github.com/o/r/pull/11");
		assert.equal(r.branch, h.branch);
		assert.ok(Math.abs(r.costUsd - 0.4) < 1e-9);
		assert.deepEqual(r.tests, { before: { command: "npm test", exitCode: 1 }, after: { command: "npm test", exitCode: 0 } });
		assert.equal(r.steps.length, 4);
	});

	test("crew publish refuses a moved or different base, a bundle head that is not headSha, a bad branch; nothing pushed", async () => {
		const a = await agentJob();
		const file = join(a.handoff, "handoff.json");
		const good = readFileSync(file, "utf8");
		const h = JSON.parse(good);
		const edit = (patch: object) => () => writeFileSync(file, JSON.stringify({ ...h, ...patch }));
		const cases: [string, (pub: string) => void, RegExp][] = [
			["base moved on", (pub) => {
				writeFileSync(join(pub, "x.txt"), "x");
				g(pub, "add", ".");
				g(pub, "commit", "-q", "-m", "x");
			}, /refusing: the fix is based on trunk at \w+, this checkout is trunk at/],
			["other baseSha", edit({ baseSha: "1".repeat(40) }), /refusing: the fix is based on trunk/],
			["other base branch", edit({ base: "main" }), /refusing: the fix is based on main/],
			["head is not headSha", edit({ headSha: "2".repeat(40) }), /bundle does not hold just crew\//],
			["branch is the base", edit({ branch: "trunk" }), /branch must be crew\/<job>/],
			["branch with ;", edit({ branch: "crew/x;rm" }), /branch must be crew\/<job>/],
			["branch with ..", edit({ branch: "crew/../trunk" }), /branch must be crew\/<job>/],
		];
		for (const [name, setup, err] of cases) {
			writeFileSync(file, good);
			const pub = publishCheckout(a.bare);
			setup(pub);
			const res = join(tmp, `res${n++}.json`);
			writeFileSync(res, readFileSync(a.result));
			const actions = new FakeGhActions();
			assert.equal(await publishMain(["--handoff", a.handoff, "--repo", pub, "--result", res], actions), 1, name);
			const r = JSON.parse(readFileSync(res, "utf8"));
			assert.equal(r.status, "failed", name);
			assert.match(r.reason, err, name);
			assert.ok(Math.abs(r.costUsd - 0.4) < 1e-9, `${name}: cost kept`);
			assert.equal(r.tests.after.exitCode, 0, `${name}: tests kept`);
			assert.equal(typeof r.costCap, "number", `${name}: cap kept`);
			assert.deepEqual(actions.prs, [], name);
			assert.equal(crewBranches(a.bare), "", `${name}: nothing pushed`);
		}
		const usage = join(tmp, `res${n++}.json`);
		assert.equal(await publishMain(["--repo", a.dir, "--result", usage], new FakeGhActions()), 1);
		assert.match(JSON.parse(readFileSync(usage, "utf8")).reason, /usage: crew publish/);
	});
});

describe("CI flags", () => {
	const task = "#7 Totals are wrong\n\nbody";

	test("--no-issues is refused with --ci, not ignored", () => {
		assert.throws(() => parseCiArgs(["--ci", "t", "--no-issues"]), /--no-issues is for local jobs/);
	});

	test("parseCiArgs reads the flags; flags not given stay out", () => {
		const a = parseCiArgs(["--ci", "x", "--confirm-pr", "--run-hooks", "--file-issues"], "/cwd");
		assert.deepEqual([a.confirmPr, a.runHooks, a.fileIssues, a.task], [true, true, true, "x"]);
		const b = parseCiArgs(["--ci", "x"], "/cwd");
		assert.ok(!("confirmPr" in b) && !("runHooks" in b) && !("fileIssues" in b));
	});

	test("ciMain passes the flags to the job", async () => {
		let opts: unknown;
		const crew = {
			store: new Store(tempDir("crew-ci-flags-")), // ciMain checks crew's spending cap with it (#112)
			start: async (_t: string, _r: string, o: unknown) => {
				opts = o;
				return { status: "done", prUrl: "u", steps: [], costTotal: 0 } as unknown as Job;
			},
		} as unknown as Crew;
		assert.equal(await ciMain(["--ci", "x", "--confirm-pr", "--run-hooks", "--file-issues", "--repo", tmp], () => crew), 0);
		assert.deepEqual(opts, { ci: { confirmPr: true, runHooks: true, fileIssues: true } });
	});

	const reported = 'Verdict: APPROVE\n\n```crew-issues\n[{"kind":"bug","title":"Totals round down","where":"a.ts:1","impact":"i","fix":"f"}]\n```';

	test("a CI push files nothing unless asked; a human can still ask", async () => {
		const { crew, actions, dir } = ci({ replies: { reviewer: [reported] } });
		const j = await crew.start(task, dir, { ci: {} });
		assert.equal(j.status, "done");
		assert.equal(actions.pushes.length, 1);
		assert.equal(j.findings!.length, 1);
		assert.deepEqual(actions.filed, []);
		await crew.fileIssues(j.id);
		assert.deepEqual(actions.filed, ["Totals round down"]);
	});

	test("--file-issues: a CI push files what the steps reported", async () => {
		const { crew, actions, dir } = ci({ replies: { reviewer: [reported] } });
		const j = await crew.start(task, dir, { ci: { fileIssues: true } });
		assert.equal(j.status, "done");
		assert.deepEqual(actions.filed, ["Totals round down"]);
	});

	test("--file-issues files nothing on the hand-off path: it has no token", async () => {
		const { crew, actions, dir } = ci({ replies: { reviewer: [reported] } });
		Object.assign(actions, { handoff: async () => {} });
		const j = await crew.start(task, dir, { ci: { handoff: join(dir, "handoff"), fileIssues: true } });
		assert.equal(j.status, "ready");
		assert.deepEqual(actions.filed, []);
	});

	test("--confirm-pr: every check runs, then crew waits; nothing is pushed until a human approves", async () => {
		const { crew, actions, dir } = ci();
		let j = await crew.start(task, dir, { ci: { confirmPr: true } });
		assert.equal(j.status, "awaiting_push_approval");
		assert.equal(j.ci!.tests.after!.exitCode, 0);
		assert.deepEqual(actions.pushes, []);
		assert.deepEqual(actions.prs, []);
		assert.equal(ciStatus(j), "needs_human");
		j = await crew.approve(j.id);
		assert.equal(j.status, "done");
		assert.equal(actions.pushes.length, 1);
		assert.equal(actions.prs.length, 1);
	});

	test("--confirm-pr: a failing check still stops at needs_human, never at the approval", async () => {
		const { crew, actions, dir } = ci({ exits: [1, 1] });
		const j = await crew.start(task, dir, { ci: { confirmPr: true } });
		assert.equal(j.status, "needs_human");
		assert.deepEqual(actions.pushes, []);
	});

	test("--run-hooks reaches every crew commit; by default it does not", async () => {
		const off = ci();
		await off.start();
		assert.ok(off.actions.hookChoices.length && off.actions.hookChoices.every((c) => !c));
		const on = ci();
		await on.crew.start(task, on.dir, { ci: { runHooks: true } });
		assert.ok(on.actions.hookChoices.length && on.actions.hookChoices.every((c) => c === true));
	});

	test("the PR base is saved: an approval in a later process opens the PR into the right branch", async () => {
		const { crew, actions, dir } = ci();
		actions.base = "develop";
		const j = await crew.start(task, dir, { ci: { confirmPr: true } });
		assert.equal(j.prBase, "develop");
		await crew.approve(j.id);
		assert.deepEqual(actions.prBases, ["develop"]);
	});

	test("a job that is not CI takes a cost cap", async () => {
		const { crew, dir } = ci();
		const j = await crew.start("t", dir, { costCap: 9 });
		assert.equal(j.costCap, 9);
		assert.equal(j.status, "awaiting_plan_approval");
	});

	test("CiGitActions.createPr refuses when no base is known, rather than a PR to nowhere", async () => {
		await assert.rejects(new CiGitActions().createPr("/x", "b", "t", "body"), /PR into/);
	});
});
