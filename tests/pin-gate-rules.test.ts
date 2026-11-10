import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { claudeDecision, type ClaudeGateContext } from "../src/engines/claude-gate.ts";
import { checksCredentialLeaks, gateDecision, type GateRules, missingLayerRules, needsJev, readOnlyCommand, readsEnvironFiles } from "../src/engines/durable-gate.ts";
import { CREW_ALWAYS_TIER2 } from "../src/tier2-lists.ts";
import * as rules from "./fixtures/gate-rules.ts";
import { tempDir } from "./helpers/temp.ts";

/**
 * The northernaut-pi pin at 3d637f0 (#57, #53: a token in a remote URL, home credential files, a tracked .env in git's output), on both
 * engines. A made-up home folder: nothing here reads a real one, and every value below is fake.
 */
const tmp = tempDir("crew-pin-gate-rules-");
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

describe("the northernaut-pi pin on both engines", () => {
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

	test("Claude Code's Grep: a .env alone refuses it; with a positive glob, a .env the globs name, ignored or not (rg's rule: the last matching glob wins)", () => {
		const repo = join(tmp, "plain"); // no token URL here: only the .env decides
		mkdirSync(join(repo, "src"), { recursive: true });
		writeFileSync(join(repo, "src", "a.ts"), "export const foo = 1;\n");
		writeFileSync(join(repo, "README.md"), "x\n");
		writeFileSync(join(repo, ".env"), "FAKE=dummy\n");
		execFileSync("git", ["init", "-q"], { cwd: repo, stdio: "ignore" });
		const cc = (input: Record<string, unknown>) => claudeDecision({ tool: "Grep", input: { pattern: "FAKE", ...input }, cwd: repo }, ctx([], repo), gate);
		const refused = /^Credential file .*\.env \(a Grep glob reads ignored files too\)/;
		assert.match(cc({}) ?? "", /^Credential file .*\.env/, "a .env git does not ignore");
		for (const glob of ["!*.ts", " "]) assert.match(cc({ glob }) ?? "", /^Credential file .*\.env/, `${glob}: no positive glob, rg's own rules`);
		assert.equal(cc({ glob: "*.md" }), undefined, "rg reads only the files a positive glob names: never this .env");
		writeFileSync(join(repo, ".gitignore"), ".env\n");
		assert.equal(cc({}), undefined, "a gitignored .env: rg --hidden skips it");
		assert.equal(cc({ path: "src", glob: "*.ts" }), undefined, "no credential file below src");
		assert.equal(cc({ pattern: "foo", glob: "*.ts" }), undefined, "oecer's repro on #243: rg --glob '*.ts' never opens .env");
		for (const glob of ["*.md", "*.ts,!*.d.ts", "*.ts !.env", "!*.ts", "* !.env", "* !**/.env", "src/*.ts", "{src,docs}/*.ts", "*.{md,ts}"]) assert.equal(cc({ glob }), undefined, glob);
		for (const glob of [".env", "*", "*.md,.env", "**/.env", ".env !*.ts", "* !*.ts", "!.env *", "*.{md,env}", "[.]env", ".e[!x]v", ".e[^x]v", "\\.env", "src/", "* ![.]env", "* !/.env"]) assert.match(cc({ glob }) ?? "", refused, glob);
		assert.match(cc({ path: ".env", glob: "*.ts" }) ?? "", refused, "rg reads a file it is given, whatever the globs");
	});

	test("Claude Code's Grep with a positive glob still runs grep's checks but its walk: crew state, a home credential file, a token URL", () => {
		const cc = (input: Record<string, unknown>, at = root) => claudeDecision({ tool: "Grep", input: { pattern: "x", glob: "*.ts", ...input }, cwd: at }, ctx([], at), gate);
		assert.match(cc({ path: "src", pattern: join(tmp, "crew-home", "panel", "token") }) ?? "", /^crew worker may not read or change crew's own state/);
		assert.match(cc({ path: join(home, ".aws") }, home) ?? "", /^Credential file \(blocked: no UI to confirm\): .*\.aws \(a credential file in the home folder\)$/);
		assert.match(cc({}) ?? "", /^Credential file \(blocked: no UI to confirm\): .*URLs hold a token\)$/, "the token URL in .git/config, not crew's walk");
		assert.equal(cc({ path: "src" }), undefined);
	});

	test("Claude Code's Grep: a glob that is not a string is refused; one resolver and one walk per call", () => {
		for (const glob of [["*.ts"], { a: 1 }, 1, null]) assert.match(claudeDecision({ tool: "Grep", input: { pattern: "x", path: "src", glob }, cwd: root }, ctx(), gate) ?? "", /^a Grep glob that is not a string cannot be checked: /, JSON.stringify(glob));
		const seen: string[] = [];
		class Counted extends rules.RealPaths {
			constructor(budget: number) {
				super(budget);
				seen.push("resolver");
			}
		}
		// toolReadsCredential walks for `grep` with `crew` only; with a positive glob crew's own call is the walk.
		const counted = { ...rules, RealPaths: Counted, toolReadsCredential: (...a: Parameters<typeof rules.toolReadsCredential>) => (seen.push(a[4] === false ? `${a[1]} (no walk)` : a[1]), rules.toolReadsCredential(...a)), recursiveCredentialRead: (...a: Parameters<typeof rules.recursiveCredentialRead>) => (seen.push("walk"), rules.recursiveCredentialRead(...a)) } as unknown as GateRules;
		for (const [glob, calls] of [[undefined, ["resolver", "grep"]], ["!*.ts", ["resolver", "grep"]], ["*.ts", ["resolver", "find", "grep (no walk)", "walk"]]] as const) {
			seen.length = 0;
			assert.equal(claudeDecision({ tool: "Grep", input: { pattern: "x", path: "src", ...(glob === undefined ? {} : { glob }) }, cwd: root }, ctx(), counted), undefined, String(glob));
			assert.deepEqual(seen, calls, String(glob));
		}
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
