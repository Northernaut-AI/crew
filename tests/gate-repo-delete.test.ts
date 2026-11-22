import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type ClaudeGateContext, claudeVerdict } from "../src/engines/claude-gate.ts";
import { type GateRules, gateVerdict } from "../src/engines/durable-gate.ts";
import * as pinned from "./fixtures/gate-rules.ts";
import * as older from "./fixtures/gate-rules-ab2a368.ts";
import { tempDir } from "./helpers/temp.ts";

/** #338, #335 and #389 on crew's own gate (the Claude Code and durable engines), with the pinned northernaut-pi rules (ADR 0010, crew ADR 0048). */

const rules = pinned as unknown as GateRules;
const crewHome = tempDir("crew-adr10-home-");
const wt = join(crewHome, "worktrees", "j202611220000test");
for (const d of [join(wt, "build", "deep"), join(wt, "cfg"), join(wt, "main")]) mkdirSync(d, { recursive: true });
writeFileSync(join(wt, ".git"), "gitdir: /x/.git/worktrees/j\n");
writeFileSync(join(wt, "build", "deep", "a.js"), "x");
writeFileSync(join(wt, "cfg", ".env"), "KEY=1\n");
writeFileSync(join(wt, "main", "x.py"), "x\n");
writeFileSync(join(wt, ".env.example"), "");
const plain = tempDir("crew-adr10-plain-");
let links = true;
try {
	symlinkSync(plain, join(wt, "lnk"), "junction");
} catch {
	links = false;
}
mkdirSync(join(plain, "build"));

const bash = (command: string, cwd = wt, r: GateRules = rules, tool = "bash") => gateVerdict({ tool, command, cwd, role: "worker", crewHome }, r);

describe("#389: a plain rm inside the job's worktree runs on crew's own gate", () => {
	test("allowed with rule worktree-delete", () => {
		for (const c of ["rm -r build", "rm -rf build/deep main/x.py"]) assert.deepEqual(bash(c), { rule: "worktree-delete" }, c);
	});
	test("dangerous as before: a credential file below, ., .., a plain checkout, PowerShell, older gate rules", () => {
		for (const c of ["rm -r cfg", "rm -rf .", "rm -rf ..", "rm -rf build/../cfg", "rm -rf .git", "rm -rf build && ls"]) assert.equal(bash(c).rule, "danger", c);
		assert.equal(bash("rm -r build", plain).rule, "danger", "not under <CREW_HOME>/worktrees");
		assert.equal(bash("rm -r build", wt, rules, "powershell").rule, "danger");
		assert.equal(bash("rm -r build", wt, older as unknown as GateRules).rule, "danger", "rules without worktreeDelete");
	});
	test("crew's own Tier 2 globs reach the check, and a link folder out of the worktree stays dangerous", () => {
		assert.equal(gateVerdict({ tool: "bash", command: "rm -r build", cwd: wt, role: "worker", crewHome, tier2Globs: ["build/**"] }, rules).rule, "danger");
		if (links) assert.equal(bash("rm -rf lnk/build").rule, "danger");
	});
	test("the Claude Code engine's gate agrees", () => {
		const ctx: ClaudeGateContext = { role: "worker", root: wt, pluginDir: join(crewHome, "plugin"), skills: [], crewHome, allowedCommands: [], grantedCommands: [], tier2Globs: [], tier2Exclude: [] };
		assert.deepEqual(claudeVerdict({ tool: "Bash", input: { command: "rm -r build" }, cwd: wt }, ctx, rules), { rule: "worktree-delete" });
		assert.equal(claudeVerdict({ tool: "Bash", input: { command: "rm -r cfg" }, cwd: wt }, ctx, rules).rule, "danger");
	});
});

describe("#335: a nested repository is refused at the start", () => {
	test("rule nested-repo, before the dangerous check and any grant", () => {
		for (const c of ["git worktree add .review-base HEAD", "git clone https://x/y.git y", "git init sub"]) {
			const v = gateVerdict({ tool: "bash", command: c, cwd: wt, role: "reviewer", crewHome, grantedCommands: [c] }, rules);
			assert.equal(v.rule, "nested-repo", c);
			assert.match(v.reason ?? "", /^Nested repository \(git (worktree add|clone|init) makes a git repository a step cannot remove again\) \(blocked: no UI to confirm\)/);
		}
		assert.notEqual(bash("git worktree list").rule, "nested-repo");
		assert.notEqual(bash("git worktree add x", wt, older as unknown as GateRules).rule, "nested-repo", "older rules: as before");
	});
});

describe("#338: the job's read is read-only, so .env* names no Tier 2 path", () => {
	test("sed -n, a grep with \\| and ls .env* in one compound", () => {
		const job = 'sed -n 1,30p main/x.py && ls && grep -n "^class \\|^import" main/x.py | head -60 && wc -l main/x.py && ls .env* 2>/dev/null';
		assert.deepEqual(bash(job), { rule: "readonly" });
		assert.equal(bash("sed -n 1p cfg/.env").reason !== undefined, true, "a credential file stays refused");
	});
});
