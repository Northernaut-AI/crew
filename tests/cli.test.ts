import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { CI_DROP_ENV, CiGitActions } from "../src/ci.ts";
import { approveArgs, boardIssueArg, panelArgs, partsFor, positional, prArgs, refusedInStep, resumeArgs, runArgs } from "../src/cli.ts";

test("runArgs: task, repo and options, in any order", () => {
	assert.deepEqual(runArgs(["fix", "it", "--repo", "/r"], "/cwd"), { task: "fix it", repo: resolve("/r") });
	assert.deepEqual(runArgs(["--no-issues", "fix", "--cost-cap", "9"], "/cwd"), { task: "fix", repo: resolve("/cwd"), noIssues: true, costCap: 9 });
	assert.deepEqual(runArgs(["fix", "--run-tests"], "/cwd"), { task: "fix", repo: resolve("/cwd"), runTests: true });
	assert.deepEqual(runArgs(["fix", "--no-run-tests"], "/cwd"), { task: "fix", repo: resolve("/cwd"), runTests: false });
	assert.throws(() => runArgs(["fix", "--run-tests", "--no-run-tests"], "/cwd"), /choose one/);
});

test("runArgs: refuses what it cannot honour, instead of ignoring it", () => {
	assert.throws(() => runArgs(["--repo", "/r"], "/cwd"), /usage/);
	assert.throws(() => runArgs(["x", "--cost-cap", "lots"], "/cwd"), /--cost-cap/);
	assert.throws(() => runArgs(["x", "--cost-cap"], "/cwd"), /--cost-cap/);
	assert.throws(() => runArgs(["x", "--confirm-pr"], "/cwd"), /--ci/);
	assert.throws(() => runArgs(["x", "--run-hooks"], "/cwd"), /--ci/);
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
	assert.throws(() => panelArgs(["--port", "abc"]), /port/);
	assert.throws(() => panelArgs(["--port", "70000"]), /port/);
	assert.throws(() => panelArgs(["--host", "--port"]), /host/);
	assert.throws(() => panelArgs(["--host", "a b"]), /host/);
});

test("boardIssueArg: a whole number above 0, not with --dry-run", () => {
	assert.equal(boardIssueArg(["--repo", "/r"]), undefined);
	assert.equal(boardIssueArg(["--issue", "7"]), 7);
	for (const bad of [["--issue"], ["--issue", "x"], ["--issue", "0"], ["--issue", "1.5"]]) assert.throws(() => boardIssueArg(bad), /--issue/);
	assert.throws(() => boardIssueArg(["--issue", "7", "--dry-run"]), /--dry-run/);
});

test("prArgs reads a PR and a commit, and refuses what would read as an option", () => {
	assert.deepEqual(prArgs(["--repo", "/r", "--pr", "7", "--sha", "abc1234", "--method", "merge"]), { repo: "/r", pr: 7, sha: "abc1234", method: "merge" });
	assert.equal(prArgs(["--repo", "/r", "--pr", "7"]).sha, undefined);
	for (const bad of [["--repo", "/r"], ["--repo", "/r", "--pr", "x"], ["--pr", "7"]]) assert.throws(() => prArgs(bad), /usage/);
	assert.throws(() => prArgs(["--repo", "/r", "--pr", "7", "--sha", "--admin"]), /sha/);
	assert.throws(() => prArgs(["--repo", "/r", "--pr", "7", "--sha", "abc1234", "--method", "--admin"]), /method/);
});

test("a crew step cannot run the commands that act for a person (#78)", () => {
	const step = { CREW_ROLE: "worker" };
	for (const cmd of ["merge", "pr-ready", "approve", "reject", "resume", "delete", "publish", "run", "board", "fix-pr", "improve", "panel"]) {
		assert.match(refusedInStep(cmd, [], step) ?? "", new RegExp(`crew ${cmd} is for a person.*worker step`), cmd);
	}
	assert.match(refusedInStep("issues", ["j1", "--file"], step) ?? "", /is for a person/);
	for (const cmd of ["status", "log", "stats", "help"]) assert.equal(refusedInStep(cmd, [], step), undefined, `${cmd} only reads`);
	assert.equal(refusedInStep("issues", ["j1"], step), undefined);
	assert.equal(refusedInStep("merge", [], {}), undefined, "a person's shell has no CREW_ROLE");
	assert.equal(refusedInStep("merge", [], { CREW_ROLE: "" }), undefined);
});
