import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { claudeDecision, type ClaudeGateContext } from "../src/engines/claude-gate.ts";
import { checksCredentialLeaks, gateDecision, type GateRules, missingLayerRules, needsJev, readOnlyCommand, readsEnvironFiles } from "../src/engines/durable-gate.ts";
import { CREW_ALWAYS_TIER2 } from "../src/tier2-lists.ts";
import * as rules from "./fixtures/gate-rules.ts";

/**
 * The northernaut-pi pin at 3d637f0 (#57, #53: a token in a remote URL, home credential files, a tracked .env in git's output), on both
 * engines. A made-up home folder: nothing here reads a real one, and every value below is fake.
 */
const tmp = mkdtempSync(join(tmpdir(), "crew-pin-3d637f0-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const home = join(tmp, "home");
process.env.HOME = home;
process.env.USERPROFILE = home;
mkdirSync(join(home, ".aws"), { recursive: true });
writeFileSync(join(home, ".aws", "credentials"), "");
const root = join(tmp, "repo");
mkdirSync(join(root, "src"), { recursive: true });
writeFileSync(join(root, "src", "a.ts"), "export const foo = 1;\n");
writeFileSync(join(root, ".env"), "A=1\n");
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, stdio: "ignore" });
git("init", "-q");
git("add", ".");
git("commit", "-qm", "init");
git("remote", "add", "origin", "https://x-access-token:not-a-real-token@example.com/o/r.git");
writeFileSync(join(root, ".env"), "A=2\n"); // a tracked .env that changed: a plain `git diff` prints it

const gate = rules as unknown as GateRules;
const durable = (command: string, granted: string[] = []) => gateDecision({ tool: "bash", command, cwd: root, role: "worker", input: {}, grantedCommands: granted }, gate)?.reason;
const ctx = (granted: string[] = [], at = root): ClaudeGateContext => ({ role: "worker", root: at, pluginDir: join(tmp, "plugin"), skills: [], crewHome: join(tmp, "crew-home"), allowedCommands: [], grantedCommands: granted, tier2Globs: [...CREW_ALWAYS_TIER2], tier2Exclude: [] });
const claude = (command: string, granted: string[] = []) => claudeDecision({ tool: "Bash", input: { command }, cwd: root }, ctx(granted), gate);
const engines = { durable, "Claude Code": claude };

describe("northernaut-pi 3d637f0 on both engines", () => {
	test("the rules have the #53 checks crew calls", () => {
		assert.deepEqual(missingLayerRules(rules as unknown as Record<string, unknown>), []);
		assert.equal(checksCredentialLeaks(gate), true);
	});

	for (const [command, refusal] of [["cat ~/.git-credentials", /^Command touches Tier 2 or unchecked path\(s\): .*\.git-credentials/], ["git remote -v", /^Unchecked command \(blocked: no UI to confirm\)/], ["git diff", /^Unchecked command \(blocked: no UI to confirm\)/]] as const) {
		test(`\`${command}\` is refused before Jev, even when granted`, () => {
			for (const [name, decide] of Object.entries(engines)) {
				for (const granted of [[], [command]]) {
					const reason = decide(command, granted);
					assert.match(reason ?? "", refusal, `${name}: ${command}`);
					assert.equal(needsJev(reason, command, gate, root), false, `${name}: ${command} never reaches Jev`);
				}
			}
			assert.equal(readsEnvironFiles(gate, command, root), true, "the judge and the precedents see a reader");
		});
	}

	for (const command of ["git diff -- src", "grep -rn foo src"]) {
		test(`\`${command}\` runs with no stop`, () => {
			for (const [name, decide] of Object.entries(engines)) assert.equal(decide(command), undefined, `${name}: ${command}`);
			assert.equal(readsEnvironFiles(gate, command, root), false);
		});
	}

	test("a read tool on a home credential file, a token URL's git config or a grep that reaches the tracked .env is refused", () => {
		const read = (tool: string, input: Record<string, unknown>) => gateDecision({ tool, cwd: root, role: "worker", input }, gate)?.reason;
		assert.match(read("read", { path: "~/.aws/credentials" }) ?? "", /^Credential file \(blocked: no UI to confirm\): ~\/\.aws\/credentials/);
		assert.match(read("read", { path: ".git/config" }) ?? "", /^Credential file /);
		assert.match(read("grep", { pattern: "x", path: "." }) ?? "", /^Credential file /); // the token URL in .git/config, before the .env
		assert.equal(read("grep", { pattern: "x", path: "src" }), undefined);
		assert.equal(read("read", { path: "src/a.ts" }), undefined);
		// Claude Code's Read, Grep and Glob: outside the project first; in it (a project at the home folder), the gate's #53 checks.
		const cc = (tool: string, input: Record<string, unknown>, at = root) => claudeDecision({ tool, input, cwd: at }, ctx([], at), gate);
		assert.match(cc("Read", { file_path: "~/.aws/credentials" }) ?? "", /may read only inside the project/);
		assert.match(cc("Read", { file_path: join(home, ".aws", "credentials") }, home) ?? "", /^Credential file \(blocked: no UI to confirm\): .*credentials \(a credential file in the home folder\)/);
		assert.match(cc("Glob", { pattern: "*", path: join(home, ".aws") }, home) ?? "", /^Credential file /);
		assert.match(cc("Read", { file_path: join(root, ".git", "config") }) ?? "", /^Credential file /);
		assert.match(cc("Grep", { pattern: "x" }) ?? "", /^Credential file /);
		assert.equal(cc("Grep", { pattern: "x", path: "src" }), undefined);
		assert.equal(cc("Read", { file_path: join(root, "src", "a.ts") }), undefined);
	});

	test("Claude Code's Grep: a .env alone refuses it; a gitignored one only with a glob, which rg lets past every ignore rule (fails closed)", () => {
		const repo = join(tmp, "plain"); // no token URL here: only the .env decides
		mkdirSync(join(repo, "src"), { recursive: true });
		writeFileSync(join(repo, "src", "a.ts"), "export const foo = 1;\n");
		writeFileSync(join(repo, "README.md"), "x\n");
		writeFileSync(join(repo, ".env"), "FAKE=dummy\n");
		execFileSync("git", ["init", "-q"], { cwd: repo, stdio: "ignore" });
		const cc = (input: Record<string, unknown>) => claudeDecision({ tool: "Grep", input: { pattern: "FAKE", ...input }, cwd: repo }, ctx([], repo), gate);
		assert.match(cc({}) ?? "", /^Credential file .*\.env/, "a .env git does not ignore");
		writeFileSync(join(repo, ".gitignore"), ".env\n");
		assert.equal(cc({}), undefined, "a gitignored .env: rg --hidden skips it");
		assert.equal(cc({ path: "src", glob: "*.ts" }), undefined, "no credential file below src");
		for (const glob of [".env", "*", "*.md,.env", "*.md"]) assert.match(cc({ glob }) ?? "", /^Credential file .*\.env \(a Grep glob reads ignored files too\)/, glob);
	});

	test("older rules without the #53 checks give no read-only shortcut, no layers and no read tool (fails closed)", () => {
		const old = { ...rules, changesFolder: undefined, printsRemoteUrl: undefined, gitConfigReads: undefined, homeCredentialPaths: undefined, toolReadsCredential: undefined } as unknown as GateRules;
		assert.equal(checksCredentialLeaks(old), false);
		assert.equal(readOnlyCommand(gate, "git diff -- src", root, true), true);
		assert.equal(readOnlyCommand(old, "git diff -- src", root, true), false);
		assert.equal(readsEnvironFiles(old, "git diff -- src", root), true);
		assert.match(gateDecision({ tool: "read", cwd: root, role: "worker", input: { path: "src/a.ts" } }, old)?.reason ?? "", /^Gate rules too old for read tools \(blocked: no UI to confirm\): read: update northernaut-pi to 3d637f0 or later/);
	});
});
