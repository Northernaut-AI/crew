import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { CI_DROP_ENV, CiGitActions, parseCiArgs } from "../src/ci.ts";
import { spawnSync } from "node:child_process";
import { personEnv } from "./fake-crew.ts";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { approveArgs, rejectArgs, boardIssueArg, exitCodeFor, panelArgs, partsFor, positional, prArgs, printable, refusedInStep, resumeArgs, runArgs, UNFINISHED } from "../src/cli.ts";
import { boardJobOptions, listArgs } from "../src/board-cli.ts";
import { piRepoDir } from "../src/config.ts";
import type { Job } from "../src/types.ts";
import { tempDir } from "./helpers/temp.ts";
import { phaseSkipNotes } from "../src/phase-skips.ts";

test("runArgs: task, repo and options, in any order", () => {
	assert.deepEqual(runArgs(["fix", "it", "--repo", "/r"], "/cwd"), { task: "fix it", repo: resolve("/r") });
	assert.deepEqual(runArgs(["--no-issues", "fix", "--cost-cap", "9"], "/cwd"), { task: "fix", repo: resolve("/cwd"), noIssues: true, costCap: 9 });
	assert.deepEqual(runArgs(["fix", "--run-tests"], "/cwd"), { task: "fix", repo: resolve("/cwd"), runTests: true });
	assert.deepEqual(runArgs(["fix", "--no-run-tests"], "/cwd"), { task: "fix", repo: resolve("/cwd"), runTests: false });
	assert.throws(() => runArgs(["fix", "--run-tests", "--no-run-tests"], "/cwd"), /choose one/);
});

test("runArgs: refuses what it cannot honour, instead of ignoring it", () => {
	assert.throws(() => runArgs(["--repo", "/r"], "/cwd"), /usage: .*\[--cost-cap <usd or unlimited>\]/, "#402: as the help says");
	assert.throws(() => runArgs(["x", "--cost-cap", "lots"], "/cwd"), /--cost-cap/);
	assert.throws(() => runArgs(["x", "--cost-cap"], "/cwd"), /--cost-cap/);
	assert.equal(runArgs(["x", "--cost-cap", "unlimited"], "/cwd").costCap, "unlimited", "#396");
	assert.throws(() => runArgs(["x", "--cost-cap", "51"], "/cwd"), /at most 50, or "unlimited", got 51/);
	assert.throws(() => runArgs(["x", "--confirm-pr"], "/cwd"), /--ci/);
	assert.throws(() => runArgs(["x", "--run-hooks"], "/cwd"), /--ci/);
	// A typo in an opt-out must not leave the global skip on (#77).
	for (const typo of ["--no-auto-aprove", "--skip-plan-aproval", "--no-skip-push", "--dry-run"]) assert.throws(() => runArgs(["x", typo], "/cwd"), new RegExp(`unknown option ${typo}`), typo);
});

test("runArgs: --base is the branch the job starts from; it must be a branch name (#41); --engine picks pi or claude (#195)", () => {
	assert.deepEqual(runArgs(["fix", "--base", "develop"], "/cwd"), { task: "fix", repo: resolve("/cwd"), base: "develop" });
	assert.throws(() => runArgs(["fix", "--base", "a b"], "/cwd"), /--base must be a branch name/);
	assert.throws(() => runArgs(["fix", "--base"], "/cwd"), /--base needs a value/);
	assert.deepEqual(runArgs(["fix", "--engine", "claude"], "/cwd"), { task: "fix", repo: resolve("/cwd"), engine: "claude" });
	assert.deepEqual(runArgs(["--engine", "pi", "fix"], "/cwd"), { task: "fix", repo: resolve("/cwd"), engine: "pi" });
	for (const bad of [["fix", "--engine"], ["fix", "--engine", "durable"], ["fix", "--engine", "--repo"]]) {
		assert.throws(() => runArgs(bad, "/cwd"), /--engine/, bad.join(" "));
	}
});

test("runArgs: --skip-plan and --skip-review skip a phase, each with its own opt-out (ADR 0045)", () => {
	assert.deepEqual(runArgs(["x", "--skip-plan", "--no-skip-review"], "/cwd"), { task: "x", repo: resolve("/cwd"), skipPlan: true, skipReview: false });
	assert.deepEqual(runArgs(["x", "--no-skip-plan", "--skip-review"], "/cwd"), { task: "x", repo: resolve("/cwd"), skipPlan: false, skipReview: true });
	for (const name of ["skip-plan", "skip-review"]) assert.throws(() => runArgs(["x", `--${name}`, `--no-${name}`], "/cwd"), new RegExp(`choose one of --${name} and --no-${name}`));
	assert.throws(() => runArgs(["x", "--skip-planning"], "/cwd"), /unknown option --skip-planning/, "a typo never leaves a phase skipped by luck");
});

test("phaseSkipNotes: says what a job skips, with a warning when review and push approval both go (ADR 0045)", () => {
	assert.deepEqual(phaseSkipNotes({}), []);
	assert.deepEqual(phaseSkipNotes({ skipPlan: true }), ["Plan is skipped: no planner step runs, and the worker gets the task."]);
	assert.deepEqual(phaseSkipNotes({ skipReview: true }), ["Review is skipped: no reviewer reads the diff. Push approval still waits for a person."]);
	assert.deepEqual(phaseSkipNotes({ skipReview: true, skipPushApproval: true }), ["Review is skipped: no reviewer reads the diff.", "WARNING: review and push approval are both skipped: nobody reads this code before the PR opens."]);
});

test("boardJobOptions: --skip-plan and --skip-review go with --issue only, and never come from the settings (ADR 0045)", () => {
	assert.deepEqual(boardJobOptions({ skipPlan: true, skipReview: true }, ["--issue", "7"], false), {}, "the global phase skips never reach a board job");
	assert.deepEqual(boardJobOptions({}, ["--issue", "7", "--skip-plan", "--skip-review"], false), { skipPlan: true, skipReview: true });
	assert.deepEqual(boardJobOptions({}, ["--issue", "7", "--skip-review", "--seen", "7=2026-11-06T10:00:00Z"], false), { skipReview: true, seen: "2026-11-06T10:00:00Z" }, "a skip needs the time the person read the issue");
	for (const args of [["--skip-plan"], ["--max", "2", "--skip-review"], ["--list", "l1", "--skip-plan"]]) assert.throws(() => boardJobOptions({}, args, false), /go with --issue <n> only/, args.join(" "));
});

test("runArgs: each skip has its own choice, and a conflict is an error (#77)", () => {
	assert.deepEqual(runArgs(["x", "--skip-plan-approval", "--no-skip-push-approval"], "/cwd"), { task: "x", repo: resolve("/cwd"), skipPlanApproval: true, skipPushApproval: false });
	assert.deepEqual(runArgs(["x", "--no-skip-plan-approval", "--skip-push-approval"], "/cwd"), { task: "x", repo: resolve("/cwd"), skipPlanApproval: false, skipPushApproval: true });
	assert.deepEqual(runArgs(["x", "--skip-merge-approval"], "/cwd"), { task: "x", repo: resolve("/cwd"), skipMergeApproval: true }, "#267");
	assert.deepEqual(runArgs(["x", "--no-skip-merge-approval"], "/cwd"), { task: "x", repo: resolve("/cwd"), skipMergeApproval: false });
	for (const name of ["skip-plan-approval", "skip-push-approval", "skip-merge-approval"]) assert.throws(() => runArgs(["x", `--${name}`, `--no-${name}`], "/cwd"), new RegExp(`choose one of --${name} and --no-${name}`));
});

test("--skip-merge-approval goes with the duplicate check: the issue crew opens for your task keeps the job yours (#317)", () => {
	assert.deepEqual(runArgs(["x", "--skip-merge-approval", "--triage"], "/cwd"), { task: "x", repo: resolve("/cwd"), skipMergeApproval: true, triage: true });
});

test("printable: GitHub text loses escape sequences and control characters, keeps tab, newline and ordinary text (#279)", () => {
	assert.equal(printable("a\u001b[31mred\u001b[0m.ts"), "ared.ts");
	assert.equal(printable("x\u001b]0;owned title\u0007y"), "xy", "an OSC title sequence");
	assert.equal(printable("x\u001b]8;;http://e\u001b\\link\u001b]8;;\u001b\\"), "xlink", "an OSC link, ended by ESC backslash");
	assert.equal(printable("a\u009b31mb\u0085\u007f\r\u0000c"), "a31mbc", "C1, DEL, CR and NUL");
	assert.equal(printable("src/ü file.ts\tx\ny"), "src/ü file.ts\tx\ny");
});

test("crew status prints a job's auto merge result with no escape sequence from a GitHub file name (#279)", () => {
	const home = tempDir("crew-status-esc-");
	mkdirSync(join(home, "jobs"), { recursive: true });
	const id = "j202611060758esc1";
	const result = "crew does not merge PR #7 itself: it touches Tier 2: \u001b[2J\u001b]0;pwned\u0007src/auth\u001b[31m.ts";
	writeFileSync(join(home, "jobs", `${id}.json`), JSON.stringify({ id, task: "t", repo: "/wt", baseRepo: "/repo", branch: "crew/x", status: "done", round: 1, costTotal: 0.1, costCap: 5, createdAt: "2026-11-06T07:58:00Z", updatedAt: "", steps: [], autoMerge: { result } }));
	const status = spawnSync(process.execPath, [join(import.meta.dirname, "..", "src", "cli.ts"), "status", id], { cwd: home, env: { ...personEnv(), CREW_HOME: home, CREW_ENGINE: "" }, encoding: "utf8" });
	assert.match(status.stdout, /auto merge: crew does not merge PR #7 itself: it touches Tier 2: src\/auth\.ts/, status.stdout + status.stderr);
	assert.doesNotMatch(status.stdout, /\u001b|\u0007/);
});

test("crew status prints an unlimited cap as the word, never $unlimited or a number (#396)", () => {
	const home = tempDir("crew-status-unlimited-");
	mkdirSync(join(home, "jobs"), { recursive: true });
	const id = "j202611190000unl1";
	writeFileSync(join(home, "jobs", `${id}.json`), JSON.stringify({ id, task: "t", repo: "/wt", branch: "crew/x", status: "needs_human", round: 1, costTotal: 60, costCap: "unlimited", createdAt: "2026-11-19T00:00:00Z", updatedAt: "", steps: [] }));
	const status = spawnSync(process.execPath, [join(import.meta.dirname, "..", "src", "cli.ts"), "status", id], { cwd: home, env: { ...personEnv(), CREW_HOME: home, CREW_ENGINE: "" }, encoding: "utf8" });
	assert.match(status.stdout, /\$60\.00\/unlimited /, status.stdout + status.stderr);
	assert.doesNotMatch(status.stdout, /\$unlimited|Infinity|NaN/);
});

test("partsFor: a CI job keeps its rules when a later process approves or resumes it", () => {
	const plain = partsFor({});
	assert.ok(!(plain.actions instanceof CiGitActions));
	assert.deepEqual(plain.dropEnv, []);
	const ci = partsFor({ ci: { tier2Globs: [], tests: {} }, prBase: "develop" });
	assert.ok(ci.actions instanceof CiGitActions);
	assert.equal((ci.actions as CiGitActions).base, "develop");
	assert.deepEqual(ci.dropEnv, CI_DROP_ENV);
});

test("approveArgs: job id with an optional --base, in any order", () => {
	assert.deepEqual(approveArgs(["j1"]), { id: "j1" });
	assert.deepEqual(approveArgs(["j1", "--base", "develop"]), { id: "j1", base: "develop" });
	assert.deepEqual(approveArgs(["--base", "develop", "j1"]), { id: "j1", base: "develop" });
	assert.throws(() => approveArgs([]), /job id/);
	// Silently falling back to main would open the PR against the wrong branch.
	assert.throws(() => approveArgs(["j1", "--base"]), /--base/);
	assert.throws(() => approveArgs(["j1", "--base", "--other"]), /--base/);
});

test("approveArgs: --flag=value works, and an unknown option is refused, not dropped (#151)", () => {
	assert.deepEqual(approveArgs(["j1", "--base=dev"]), { id: "j1", base: "dev" });
	assert.deepEqual(approveArgs(["--result=ran it: a=b", "j1"]), { id: "j1", result: "ran it: a=b" });
	assert.throws(() => approveArgs(["j1", "--base="]), /--base needs/);
	assert.throws(() => approveArgs(["j1", "--base=-x"]), /--base needs/);
	assert.throws(() => approveArgs(["j1", "--bsae", "dev"]), /unknown option --bsae \(crew approve takes --base, --asks, --result, --post, --once\)/);
	assert.deepEqual(approveArgs(["j1", "--post"]), { id: "j1", post: true }, "a board proposal (#137)");
	assert.deepEqual(approveArgs(["j1", "--once"]), { id: "j1", once: true }, "a grant for this job only: no precedent (#180)");
	assert.throws(() => approveArgs(["j1", "--post=yes"]), /unknown option --post /, "a flag, with no value");
	assert.throws(() => approveArgs(["j1", "--bsae=dev"]), /unknown option --bsae /);
	assert.throws(() => approveArgs(["j1", "--"]), /unknown option --/);
});

test("approveArgs: --asks takes the 12-character hash of the commands the person saw (#101)", () => {
	assert.deepEqual(approveArgs(["j1", "--asks", "0123456789ab"]), { id: "j1", asks: "0123456789ab" });
	assert.deepEqual(approveArgs(["--asks", "0123456789ab", "j1", "--base", "dev"]), { id: "j1", base: "dev", asks: "0123456789ab" });
	assert.throws(() => approveArgs(["j1", "--asks"]), /--asks needs/);
	assert.throws(() => approveArgs(["j1", "--asks", "npm test"]), /asks must be the 12-character hash/);
	assert.deepEqual(approveArgs(["j1", "--asks", "none"]), { id: "j1", asks: "none" });
	assert.deepEqual(approveArgs(["j1", "--result", "-ran npm test by hand"]), { id: "j1", result: "-ran npm test by hand" });
	assert.throws(() => approveArgs(["j1", "--result", "x".repeat(1001)]), /at most 1000/);
	assert.throws(() => approveArgs(["j1", "--result"]), /--result needs/);
	assert.deepEqual(approveArgs(["j1", "--result", "--base"]), { id: "j1", result: "--base" }, "a flag's value is taken once, left to right");
	assert.deepEqual(approveArgs(["--result", "--asks none", "j1", "--base", "dev"]), { id: "j1", base: "dev", result: "--asks none" });
});

test("rejectArgs: the job, the reason words, and --asks with the commands the page showed (#101)", () => {
	assert.deepEqual(rejectArgs(["j1"]), { id: "j1" });
	assert.deepEqual(rejectArgs(["j1", "not", "needed"]), { id: "j1", reason: "not needed" });
	assert.deepEqual(rejectArgs(["j1", "--asks", "0123456789ab", "--", "no"]), { id: "j1", reason: "no", asks: "0123456789ab" });
	assert.throws(() => rejectArgs(["j1", "--asks"]), /asks must be/);
	// R6: the flag only right after the job; `--` ends flags, and a reason may be the word --asks itself.
	assert.deepEqual(rejectArgs(["j1", "--", "--asks"]), { id: "j1", reason: "--asks" });
	assert.deepEqual(rejectArgs(["j1", "--asks", "none", "--", "--asks", "0123456789ab"]), { id: "j1", reason: "--asks 0123456789ab", asks: "none" });
	assert.throws(() => rejectArgs(["j1", "why", "--asks", "0123456789ab"]), /put --asks right after the job/, "the old order fails loudly, never a lost hash check");
	assert.deepEqual(rejectArgs(["j1", "--", "why", "--asks", "x"]), { id: "j1", reason: "why --asks x" }, "after `--` it is just a word");
	assert.throws(() => rejectArgs([]), /job id/);
});

test("runArgs: filing, approval and models each have an explicit choice", () => {
	assert.equal(runArgs(["fix", "--file-issues"], "/cwd").noIssues, false, "beats a global off");
	assert.equal(runArgs(["fix", "--auto-approve"], "/cwd").autoApprove, true);
	assert.equal(runArgs(["fix", "--no-auto-approve"], "/cwd").autoApprove, false, "beats a global on");
	assert.equal(runArgs(["fix"], "/cwd").autoApprove, undefined);
	const r = runArgs(["--model", "worker=a/b:high", "fix", "it"], "/cwd");
	assert.equal(r.task, "fix it", "a model is no part of the task");
	assert.deepEqual(r.models, { worker: "a/b:high" });
	assert.throws(() => runArgs(["fix", "--no-issues", "--file-issues"], "/cwd"), /--no-issues.*--file-issues/);
	assert.throws(() => runArgs(["fix", "--auto-approve", "--no-auto-approve"], "/cwd"), /--auto-approve.*--no-auto-approve/);
	assert.throws(() => runArgs(["fix", "--model", "boss=a/b"], "/cwd"), /--model/);
});

test("a plain crew resume continues a CI job cut off while reproducing (#49)", () => {
	assert.ok(UNFINISHED.includes("reproducing"));
	for (const s of ["awaiting_plan_approval", "over_budget", "done", "cancelled"] as const) assert.ok(!UNFINISHED.includes(s), s);
});

test("resumeArgs: a job with an optional --cost-cap; a bad cap is an error, never a resume at the old one", () => {
	assert.equal(resumeArgs([]).id, undefined);
	assert.deepEqual(resumeArgs(["j1"]), { id: "j1" });
	assert.deepEqual(resumeArgs(["j1", "--cost-cap", "10"]), { id: "j1", costCap: 10 });
	assert.deepEqual(resumeArgs(["--cost-cap", "10", "j1"]), { id: "j1", costCap: 10 });
	assert.throws(() => resumeArgs(["j1", "--cost-cap"]), /--cost-cap/);
	assert.throws(() => resumeArgs(["j1", "--cost-cap", "lots"]), /--cost-cap/);
	assert.throws(() => resumeArgs(["j1", "--cost-cap", "-5"]), /--cost-cap/);
	assert.throws(() => resumeArgs(["j1", "--cost-cap", "51"]), /at most 50/);
	assert.throws(() => resumeArgs(["--cost-cap", "10"]), /needs a job/);
	assert.deepEqual(resumeArgs(["j1", "--cost-cap", "10", "--cap-only"]), { id: "j1", costCap: 10, capOnly: true });
	assert.throws(() => resumeArgs(["j1", "--cap-only"]), /--cap-only needs --cost-cap/);
	assert.deepEqual(resumeArgs(["j1", "--cost-cap", "unlimited"]), { id: "j1", costCap: "unlimited" }, "#396");
	for (const bad of ["Unlimited", "UNLIMITED", "none"]) assert.throws(() => resumeArgs(["j1", "--cost-cap", bad]), /--cost-cap must be a number above 0 and at most 50, or "unlimited"/, bad);
});

test("crew board --pick-mode: for --issue, --issues and Auto-pick (#381)", () => {
	assert.equal(boardJobOptions({}, ["--pick-mode", "moderate"], false).pickMode, "moderate");
	assert.equal(boardJobOptions({}, ["--issue", "3", "--pick-mode", "cost"], false).pickMode, "cost");
	assert.equal("pickMode" in boardJobOptions({}, [], false), false);
	assert.throws(() => boardJobOptions({}, ["--pick-mode", "cheap"], false), /--pick-mode must be one of/);
});

test("crew board --pick-skips: for --issue, --issues and Auto-pick, and a list run keeps its own (ADR 0046)", () => {
	assert.equal(boardJobOptions({}, ["--pick-skips"], false).pickSkips, true);
	assert.equal(boardJobOptions({}, ["--issue", "3", "--pick-skips", "--skip-plan"], false).pickSkips, true);
	assert.equal(boardJobOptions({ pickSkips: true }, [], false).pickSkips, true, "the setting is the default");
	assert.equal("pickSkips" in boardJobOptions({ pickSkips: true }, ["--no-pick-skips"], false), false, "the job's own flag beats it");
	assert.equal("pickSkips" in boardJobOptions({ pickSkips: true }, [], true), false, "no gate: none");
	assert.equal("pickSkips" in boardJobOptions({}, [], false), false);
	assert.throws(() => boardJobOptions({}, ["--pick-skips", "--no-pick-skips"], false), /choose one of/);
	assert.throws(() => listArgs(["--list", "l202611060000abcd", "--pick-skips"]), /--list does not go with --pick-skips/);
	assert.throws(() => listArgs(["--list", "l202611060000abcd", "--no-pick-skips"]), /--list does not go with --no-pick-skips/);
});

test("--pick-skips on run: the flag, its opt-out and the refusals (ADR 0046)", () => {
	assert.equal(runArgs(["t", "--pick-skips"], "/r").pickSkips, true);
	assert.equal(runArgs(["t", "--no-pick-skips"], "/r").pickSkips, false);
	assert.equal("pickSkips" in runArgs(["t"], "/r"), false);
	assert.throws(() => runArgs(["t", "--pick-skips", "--no-pick-skips"], "/r"), /choose one of --pick-skips and --no-pick-skips/);
	assert.throws(() => runArgs(["t", "--pick-skips", "--no-skip-plan"], "/r"), /pin a phase/);
	assert.throws(() => runArgs(["t", "--pick-skips", "--no-skip-review"], "/r"), /pin a phase/);
	assert.equal(runArgs(["t", "--pick-skips", "--skip-plan"], "/r").skipPlan, true, "a phase skipped by hand is not asked: no conflict");
	assert.throws(() => parseCiArgs(["--ci", "--pick-skips", "task"], "/r"), /--pick-skips is for local jobs/);
	assert.throws(() => parseCiArgs(["--ci", "--no-pick-skips", "task"], "/r"), /--no-pick-skips is for local jobs/);
});

test("--pick-mode on run and resume; crew run --ci refuses it (#381)", () => {
	assert.deepEqual(runArgs(["t", "--pick-mode", "cost"], "/r"), { task: "t", repo: resolve("/r"), pickMode: "cost" });
	assert.deepEqual(runArgs(["--pick-mode", "moderate", "fix", "it"], "/r"), { task: "fix it", repo: resolve("/r"), pickMode: "moderate" });
	assert.throws(() => runArgs(["t", "--pick-mode", "cheap"], "/r"), /--pick-mode must be one of cost, moderate, best/);
	assert.deepEqual(resumeArgs(["j1", "--pick-mode", "best"]), { id: "j1", pickMode: "best" });
	assert.deepEqual(resumeArgs(["--pick-mode", "cost", "j1", "--cap-only"]), { id: "j1", pickMode: "cost", capOnly: true });
	assert.deepEqual(resumeArgs(["j1", "--cost-cap", "9", "--pick-mode", "cost"]), { id: "j1", costCap: 9, pickMode: "cost" });
	assert.throws(() => resumeArgs(["--pick-mode", "cost"]), /needs a job/);
	assert.throws(() => resumeArgs(["j1", "--pick-mode", "x"]), /--pick-mode must be one of/);
	assert.throws(() => resumeArgs(["j1", "--cap-only"]), /--cap-only needs --cost-cap or --pick-mode/);
	assert.throws(() => parseCiArgs(["--ci", "--pick-mode", "cost", "task"], "/r"), /--pick-mode is for local jobs; the model picker never runs in a CI job/);
	assert.throws(() => parseCiArgs(["--ci", "--engine", "pi", "task"], "/r"), /--engine is for local jobs; a CI job runs on pi/);
});

test("positional: options and their values are skipped, first word kept (Phase 4/5 bugs)", () => {
	assert.deepEqual(positional(["j123"], ["--pi"]), ["j123"]);
	assert.deepEqual(positional(["j123", "--pi", "C:/x"], ["--pi"]), ["j123"]);
	assert.deepEqual(positional(["--pi", "C:/x", "j123"], ["--pi"]), ["j123"]);
	assert.deepEqual(positional(["Add", "a", "README", "--repo", "C:/r"], ["--repo"]), ["Add", "a", "README"]);
});

test("panelArgs: localhost and port 4317 by default; --host and --port checked", () => {
	assert.deepEqual(panelArgs([]), { port: 4317, host: "127.0.0.1", exposed: false });
	assert.deepEqual(panelArgs(["--port", "8080"]), { port: 8080, host: "127.0.0.1", exposed: false });
	assert.deepEqual(panelArgs(["--host", "100.64.0.5"]), { port: 4317, host: "100.64.0.5", exposed: true });
	assert.equal(panelArgs(["--host", "localhost"]).exposed, false);
	assert.equal(panelArgs(["--new-token"]).newToken, true);
	assert.equal(panelArgs([]).newToken, undefined);
	assert.throws(() => panelArgs(["--new-tokn"]), /unknown option --new-tokn/, "a typo must not keep the old token silently");
	assert.throws(() => panelArgs(["--port", "abc"]), /port/);
	assert.throws(() => panelArgs(["--port", "70000"]), /port/);
	assert.throws(() => panelArgs(["--host", "--port"]), /host/);
	assert.throws(() => panelArgs(["--host", "a b"]), /host/);
});

test("piRepoDir: --pi, then CREW_PI_REPO, then ~/dev/northernaut-pi, the same for the CLI, the panel and the engine (#56)", () => {
	const was = process.env.CREW_PI_REPO;
	try {
		delete process.env.CREW_PI_REPO;
		assert.equal(piRepoDir(), join(homedir(), "dev", "northernaut-pi"));
		process.env.CREW_PI_REPO = resolve("/elsewhere/pi");
		assert.equal(piRepoDir(), resolve("/elsewhere/pi"));
		assert.equal(piRepoDir("/given"), resolve("/given"));
		process.env.CREW_PI_REPO = "";
		assert.equal(piRepoDir(), join(homedir(), "dev", "northernaut-pi"), "an empty value is not the current folder");
	} finally {
		if (was === undefined) delete process.env.CREW_PI_REPO;
		else process.env.CREW_PI_REPO = was;
	}
});

test("boardIssueArg: a whole number above 0, not with --dry-run", () => {
	assert.equal(boardIssueArg(["--repo", "/r"]), undefined);
	assert.equal(boardIssueArg(["--issue", "7"]), 7);
	for (const bad of [["--issue"], ["--issue", "x"], ["--issue", "0"], ["--issue", "1.5"]]) assert.throws(() => boardIssueArg(bad), /--issue/);
	assert.throws(() => boardIssueArg(["--issue", "7", "--dry-run"]), /--dry-run/);
});

test("boardJobOptions: a skip only from --issue's own flags, never from the settings, and never with no gate (#123)", () => {
	const on = { skipPlanApproval: true, skipPushApproval: true, autoApprove: true, fileIssues: false, tier2: "skip" as const };
	assert.deepEqual(boardJobOptions(on, ["--issue", "7"], false), { noIssues: true, tier2: "skip" }, "the global skips never reach a board job");
	assert.deepEqual(boardJobOptions(on, ["--max", "2"], false), { noIssues: true, tier2: "skip" });
	assert.deepEqual(boardJobOptions({}, ["--issue", "7", "--skip-plan-approval"], false), { skipPlanApproval: true });
	assert.deepEqual(boardJobOptions({}, ["--issue", "7", "--skip-push-approval"], false), { skipPushApproval: true });
	assert.deepEqual(boardJobOptions({ skipPlanApproval: false }, ["--issue", "7", "--skip-plan-approval", "--skip-push-approval"], false), { skipPlanApproval: true, skipPushApproval: true });
	for (const args of [["--skip-plan-approval"], ["--max", "2", "--skip-push-approval"], ["--issues", "1,2", "--skip-plan-approval"], ["--list", "l1", "--skip-push-approval"]]) assert.throws(() => boardJobOptions({}, args, false), /go with --issue <n> only/, args.join(" "));
	assert.throws(() => boardJobOptions({}, ["--issue", "7", "--skip-plan-approval"], true), /needs the permission gate/);
	assert.deepEqual(boardJobOptions(on, ["--issue", "7"], true), { noIssues: true, tier2: "skip" }, "no gate and no flag: nothing to refuse");
	assert.deepEqual(boardJobOptions({}, ["--issue", "7", "--skip-push-approval", "--seen", "7=2026-11-06T10:00:00Z"], false), { skipPushApproval: true, seen: "2026-11-06T10:00:00Z" });
	assert.throws(() => boardJobOptions({}, ["--issue", "7", "--seen", "7=2026-11-06T10:00:00Z"], false), /--seen with --issue goes with a skip/);
	for (const seen of ["8=2026-11-06T10:00:00Z", "7=2026-11-06T10:00:00Z,8=2026-11-06T10:00:00Z", "7=yesterday"]) assert.throws(() => boardJobOptions({}, ["--issue", "7", "--skip-plan-approval", "--seen", seen], false), /--seen/, seen);
});

test("crew board refuses --issue beside --issues or --list, and --seen alone (#123)", () => {
	assert.throws(() => listArgs(["--issues", "1,2", "--issue", "3"]), /--issues does not go with --issue/);
	assert.throws(() => listArgs(["--list", "l202611060000abcd", "--issue", "3"]), /--list does not go with --issue/);
	assert.throws(() => listArgs(["--seen", "1=2026-11-06T10:00:00Z"]), /--seen goes with --issue, --issues or --list/);
	assert.equal(listArgs(["--issue", "3", "--seen", "3=2026-11-06T10:00:00Z"]), undefined, "--seen with --issue is for boardJobOptions");
});

test("prArgs reads a PR and a commit, and refuses what would read as an option", () => {
	const sha = "abc1234".padEnd(40, "0");
	assert.deepEqual(prArgs(["--repo", "/r", "--pr", "7", "--sha", sha, "--method", "merge"]), { repo: resolve("/r"), pr: 7, sha, method: "merge" });
	// GitHub compares the full headRefOid: a short id would always read as "PR moved" (#78).
	for (const short of ["abc1234", sha.slice(0, 39), sha.toUpperCase()]) assert.throws(() => prArgs(["--repo", "/r", "--pr", "7", "--sha", short]), /full commit id/, short);
	assert.equal(prArgs(["--repo", "/r", "--pr", "7"]).sha, undefined);
	for (const bad of [["--repo", "/r"], ["--repo", "/r", "--pr", "x"], ["--pr", "7"]]) assert.throws(() => prArgs(bad), /usage/);
	assert.throws(() => prArgs(["--repo", "/r", "--pr", "7", "--sha", "--admin"]), /sha/);
	assert.throws(() => prArgs(["--repo", "/r", "--pr", "7", "--sha", sha, "--method", "--admin"]), /method/);
});

test("a crew step cannot run the commands that act for a person (#78)", () => {
	const step = { CREW_ROLE: "worker" };
	for (const cmd of ["merge", "pr-ready", "approve", "reject", "resume", "delete", "publish", "run", "board", "fix-pr", "improve", "panel"]) {
		assert.match(refusedInStep(cmd, [], step) ?? "", new RegExp(`crew ${cmd} is for a person.*worker step`), cmd);
	}
	assert.match(refusedInStep("issues", ["j1", "--file"], step) ?? "", /is for a person/);
	for (const cmd of ["status", "log", "stats", "help"]) assert.equal(refusedInStep(cmd, [], step), undefined, `${cmd} only reads`);
	assert.equal(refusedInStep("issues", ["j1"], step), undefined);
	const person = { stepAncestor: () => undefined };
	assert.equal(refusedInStep("merge", [], {}, person), undefined, "a person's shell has no CREW_ROLE");
	assert.match(refusedInStep("merge", [], { CREW_ROLE: "" }, person) ?? "", /CREW_ROLE is set/, "an empty CREW_ROLE is a step that cleared it (ADR 0025)");
});

test("exitCodeFor: 1 when a job ended failed; a stop that waits for a person is not a failure (#38)", () => {
	const job = (status: Job["status"]) => ({ status }) as Job;
	assert.equal(exitCodeFor([job("failed")]), 1);
	assert.equal(exitCodeFor([job("done"), job("failed")]), 1, "a plain resume of several jobs");
	for (const s of ["done", "awaiting_plan_approval", "awaiting_push_approval", "needs_human", "over_budget", "cancelled"] as const) assert.equal(exitCodeFor([job(s)]), 0, s);
	assert.equal(exitCodeFor([]), 0, "nothing to resume");
});

// A shell-script Pi stand-in: not on Windows.
test("crew run and crew resume exit 1 when the job ends failed (#38)", { skip: process.platform === "win32" }, () => {
	const tmp = tempDir("crew-exit-");
	const repo = join(tmp, "repo");
	const git = (...args: string[]) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
	spawnSync("git", ["init", "-q", "-b", "main", repo]);
	writeFileSync(join(repo, "a.txt"), "a\n");
	git("add", ".");
	git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
	spawnSync("git", ["init", "-q", "--bare", join(tmp, "origin.git")]); // a local job fetches its base first (#131)
	git("remote", "add", "origin", join(tmp, "origin.git"));
	git("push", "-q", "origin", "main");
	mkdirSync(join(tmp, "home"));
	writeFileSync(join(tmp, "home", "settings.json"), JSON.stringify({ sandbox: "off" })); // the real CLI reads crew's settings: no container on a machine with Docker (#186)
	const pi = join(tmp, "fake-pi");
	writeFileSync(pi, "#!/bin/sh\nexit 0\n"); // prints nothing: the planner step fails
	chmodSync(pi, 0o755);
	const cli = (...args: string[]) =>
		spawnSync(process.execPath, [join(import.meta.dirname, "..", "src", "cli.ts"), ...args], { cwd: tmp, env: { ...personEnv(), CREW_HOME: join(tmp, "home"), CREW_PI: pi, CREW_ENGINE: "" }, encoding: "utf8" });
	const run = cli("run", "fix it", "--repo", repo, "--no-issues");
	assert.match(run.stdout, / failed /, run.stdout + run.stderr);
	assert.equal(run.status, 1);
	const id = run.stdout.match(/^(j\w+)\s/m)?.[1] ?? "";
	const resume = cli("resume", id);
	assert.match(resume.stdout, / failed /, resume.stdout + resume.stderr);
	assert.equal(resume.status, 1);
});

test("crew fix-pr --reviews reads the review, and starts the job with its threads and the person's note (#132); --conflicts its base (#94)", () => {
	// shortcut: a source check, as a real run needs a stub gh and a GitHub-shaped origin; tests/flow.test.ts covers the job itself.
	const src = readFileSync(join(import.meta.dirname, "..", "src", "cli.ts"), "utf8");
	assert.match(src, /await \(rest\.includes\("--reviews"\) \? readReviewFix : rest\.includes\("--conflicts"\) \? readConflictFix : readFixablePr\)\(repo, pr, realExec, home, lookedAt\)/);
	assert.match(src, /fixBranch: branch, fixSha: sha, fixPr: pr, \.\.\.\(base \? \{ mergeBase: base \} : \{\}\), \.\.\.\(comments \? \{ reviewComments: comments, \.\.\.\(note \? \{ reviewNote: note \} : \{\}\) \} : \{\}\)/);
});

test("crew approve of a board proposal without --post prints the comment and the --post command, exits 0 and changes nothing (#137)", () => {
	const home = tempDir("crew-preview-");
	mkdirSync(join(home, "jobs"), { recursive: true });
	const id = "j202611060758loqk";
	const job = { id, task: "t", repo: "/wt", baseRepo: "/repo", branch: "crew/x", status: "proposal", round: 1, costTotal: 0.33, costCap: 5, createdAt: "2026-11-06T07:58:00Z", updatedAt: "", issue: 13, proposed: true, steps: [{ role: "planner", round: 1, sessionId: "s", model: "m", status: "done", startedAt: "", cost: 0.33, output: "1. Change auth. TIER 2 - needs human, ping @oecer" }] };
	const file = join(home, "jobs", `${id}.json`);
	writeFileSync(file, JSON.stringify(job));
	const crew = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, "..", "src", "cli.ts"), ...args], { cwd: home, env: { ...personEnv(), CREW_HOME: home, CREW_ENGINE: "" }, encoding: "utf8" });
	const before = readFileSync(file, "utf8");
	const shown = crew("approve", id);
	assert.equal(shown.status, 0, shown.stderr);
	assert.match(shown.stdout, /Nothing was posted\. This is the comment crew would post on issue #13 under your gh login:\n\n\*\*Tier 2 proposal from crew job `j202611060758loqk`/);
	assert.match(shown.stdout, /Change auth/);
	assert.doesNotMatch(shown.stdout, /@oecer/, "the preview is the cleaned comment");
	assert.match(shown.stdout, /Read it, then run: crew approve j202611060758loqk --post\n$/);
	assert.equal(readFileSync(file, "utf8"), before, "nothing changed");
	writeFileSync(file, JSON.stringify({ ...job, issue: undefined }));
	const local = crew("approve", id);
	assert.equal(local.status, 1);
	assert.match(local.stderr, /only a board job's proposal can be posted on its issue: copy it by hand/);
});

test("crew approve goes on into auto merge for a job with the merge skip that the approval finished (#267, review I1)", () => {
	const src = readFileSync(join(import.meta.dirname, "..", "src", "cli.ts"), "utf8");
	assert.match(src, /\.approve\(id, base, asks, result, post, once\)\.then\(async \(j\) => mergeAfterApprove\(await merges\(\), j\)\)/);
});

test("crew board --issue goes on into auto merge when its job ends at done, as crew run does (ADR 0044)", () => {
	const src = readFileSync(join(import.meta.dirname, "..", "src", "board-cli.ts"), "utf8");
	assert.match(src, /const \{ job, warnings \} = await startIssue\([^]*?driveAutoMerge\(await o\.merges\(\), job\.id\)/);
	assert.match(readFileSync(join(import.meta.dirname, "..", "src", "cli.ts"), "utf8"), /boardMain\(rest, \{ store, home, getCrew, summary, merges \}\)/);
});

test("board --issue with the push skip says the PR opens, not a draft one: crew opens it ready and may merge it (#425)", () => {
	const cli = readFileSync(new URL("../src/board-cli.ts", import.meta.url), "utf8");
	assert.match(cli, /Push approval is skipped for this job: an approving review opens the PR with no person\./);
	assert.doesNotMatch(cli, /draft PR with no person/);
	const ui = readFileSync(new URL("../src/panel/ui/board.js", import.meta.url), "utf8");
	const on = /id="si-skip-push-on">([^<]*)</.exec(ui)?.[1] ?? "";
	assert.match(on, /opens the PR/);
	assert.match(on, /Merge my PRs/);
	assert.doesNotMatch(on, /draft|never merges/i);
});
