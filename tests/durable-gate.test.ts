import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { gateDecision, type GateRules, takesResolver, tier2Refused } from "../src/engines/durable-gate.ts";
import * as rules from "./fixtures/gate-rules.ts";
import * as rulesAb2a368 from "./fixtures/gate-rules-ab2a368.ts";
import { tempDir } from "./helpers/temp.ts";

const GATE_BLOCK = /blocked|may not send work outside|may not read or change crew's own state|not approved/i;
const cwd = tempDir("crew-gate-");

const bash = (command: string, over: { role?: string; allowedCommands?: string[]; grantedCommands?: string[]; tier2Globs?: string[] } = {}) =>
	gateDecision({ ...over, tool: "bash", command, cwd, role: over.role ?? "worker", input: { command } }, rules);
const file = (tool: string, path: string | undefined, tier2Globs?: string[]) => gateDecision({ tool, ...(path !== undefined ? { path } : {}), cwd, role: "worker", ...(tier2Globs ? { tier2Globs } : {}), input: { path } }, rules);

describe("gateDecision (permission-gate rules minus Jev)", () => {
	const blocks: { block: true; reason: string }[] = [];
	const blocked = (d: ReturnType<typeof gateDecision>) => {
		assert.ok(d, "expected a block");
		blocks.push(d);
		return d.reason;
	};

	test("dangerous command is blocked", () => {
		assert.match(blocked(bash("rm -rf x")), /^Dangerous command \(blocked: no UI to confirm\): rm -rf x$/);
	});

	test("read-only command is allowed", () => {
		assert.equal(bash("ls"), undefined);
	});

	test("outbound command from a crew role is blocked first", () => {
		assert.match(blocked(bash("git push origin crew/x")), /^crew worker may not send work outside/);
	});

	test("anything else is blocked as unchecked (no Jev)", () => {
		assert.equal(blocked(bash("echo a > f")), "Unchecked command (blocked: no UI to confirm): echo a > f");
	});

	test("an allowed product command is allowed", () => {
		assert.equal(bash("npm test", { allowedCommands: ["npm test"] }), undefined);
		assert.match(blocked(bash("npm test")), /^Unchecked command/);
	});

	test("a Tier 2 path in a command is blocked, even when allowed", () => {
		assert.match(blocked(bash("npm test > package.json", { allowedCommands: ["npm test"] })), /^Command touches Tier 2/);
	});

	test("edit or write to a Tier 2 path, outside the project, or with no path is blocked", () => {
		assert.match(blocked(file("edit", ".github/x")), /^Tier 2 file \(blocked: no UI to confirm\): \.github\/x$/);
		assert.match(blocked(file("write", "@.git/config")), /Tier 2 file .*\.git\/config/);
		assert.match(blocked(file("write", "../elsewhere.txt")), /outside the project/);
		assert.match(blocked(file("write", undefined)), /^File change with no path/);
	});

	test("ordinary edit and read are allowed", () => {
		assert.equal(file("edit", "src/a.ts"), undefined);
		assert.equal(file("read", ".github/x"), undefined);
	});

	test("crew's own state is refused first, for any tool, also when the command is allowed (#101: grants live in the job file)", () => {
		const home = "/home/me/.crew-x";
		const state = (tool: string, input: object, allowedCommands?: string[]) => gateDecision({ tool, cwd, role: "worker", input, crewHome: home, ...("command" in input ? { command: String(input.command) } : {}), ...(allowedCommands ? { allowedCommands } : {}) }, rules);
		assert.equal(blocked(state("read", { path: `${home}/panel/token` })), "crew worker may not read or change crew's own state (the panel token, settings, job and run files): read: named in the input");
		assert.match(blocked(state("bash", { command: `cat ${home}/jobs/j1.json` }, [`cat ${home}/jobs/j1.json`])), /^crew worker may not read or change crew's own state/);
		assert.match(blocked(state("write", { path: "/home/me/.crew/settings.json", content: "{}" })), /crew's own state/);
		assert.equal(state("read", { path: `${home}/worktrees/j1/src/a.ts` }), undefined, "a worktree job runs inside CREW_HOME");
	});

	test("crew's state by resolved path, from a job worktree: `../../panel/token`, a `cd`, and the read tool (northernaut-pi #22)", () => {
		const home = tempDir("crew-home-");
		const wt = join(home, "worktrees", "crew-j1");
		mkdirSync(join(home, "panel"), { recursive: true });
		mkdirSync(wt, { recursive: true });
		writeFileSync(join(home, "panel", "token"), "t");
		const at = (tool: string, input: { command?: string; path?: string }) => gateDecision({ tool, cwd: wt, role: "worker", input, crewHome: home, ...input }, rules);
		assert.match(blocked(at("bash", { command: "cat ../../panel/token" })), /^crew worker may not read or change crew's own state .*: bash: /);
		assert.match(blocked(at("bash", { command: "cd ../.. && cat panel/token" })), /crew's own state/);
		assert.match(blocked(at("read", { path: "../../panel/token" })), /crew's own state .*: read: /);
		assert.match(blocked(at("grep", { path: "../../lists" })), /crew's own state/, "lists/ too: all of the crew home but worktrees/ and trials/");
		assert.equal(at("read", { path: "src/a.ts" }), undefined);
	});

	test("a read-only command that leaves the project is not allowed outright for a crew role", () => {
		assert.match(blocked(bash("cat ../x")), /^Command touches Tier 2 or unchecked path\(s\): .*outside the project.* \(blocked: no UI to confirm\): cat \.\.\/x$/);
		assert.equal(bash("cat x"), undefined);
	});

	test("a grant allows only the exact command, trimmed; the allowed list still takes plain words (CREW_GRANTED_COMMANDS)", () => {
		assert.equal(bash("  npm test\n", { grantedCommands: ["npm test"] }), undefined);
		assert.match(blocked(bash("npm test --watch", { grantedCommands: ["npm test"] })), /^Unchecked command \(blocked: no UI to confirm\): npm test --watch$/);
		assert.equal(bash("npm test --watch", { allowedCommands: ["npm test"] }), undefined, "the product's own list keeps its rule");
		assert.match(blocked(bash("npm test > package.json", { grantedCommands: ["npm test > package.json"] })), /^Command touches Tier 2/, "Tier 2 comes first");
		assert.match(blocked(bash("git push", { grantedCommands: ["git push"] })), /may not send work outside/);
	});

	test("the settings' Tier 2 globs are added to the gate's list, for files and commands (CREW_TIER2_GLOBS)", () => {
		assert.equal(file("write", "web/a.ts"), undefined);
		assert.match(blocked(file("write", "web/a.ts", ["web/**"])), /^Tier 2 file \(blocked: no UI to confirm\): web\/a\.ts$/);
		assert.match(blocked(bash("echo x > web/a.ts", { tier2Globs: ["web/**"], grantedCommands: ["echo x > web/a.ts"] })), /^Command touches Tier 2 or unchecked path\(s\): web\/a\.ts/);
		assert.match(blocked(file("edit", ".github/x", ["web/**"])), /Tier 2 file/, "never removes one");
		assert.match(blocked(file("write", "src/a.ts", ["x".repeat(201), " ", " src/** "])), /Tier 2 file/, "the gate's own parse: bad entries are dropped, the others trimmed and used");
	});

	test("a read-only compound command is read-only for bash, with `cd` only to the project root; PowerShell and older rules keep one command (northernaut-pi bfd6f12, ADR 0007)", () => {
		assert.ok(takesResolver(rules));
		assert.equal(bash(`cd "${cwd.replaceAll("\\", "/")}" && ls && cat package.json`), undefined, "Claude Code's cd prefix (forward slashes, as it writes them on Windows): no Tier 2 refusal for a read");
		// northernaut-pi #64 (8e7fc96): on win32 the project root with `\` for `/` is the same folder (isProjectRoot swaps them); an escape that bash reads
		// differently (`\\`) never matches, so it stays not read-only. Elsewhere a backslash spelling is another folder.
		const back = cwd.replaceAll("/", "\\");
		if (process.platform === "win32") assert.equal(bash(`cd "${back}" && ls && cat package.json`), undefined, "win32: the root with backslashes is the root (#64)");
		assert.notEqual(bash(`cd "${back.replaceAll("\\", "\\\\")}" && ls && cat package.json`), undefined, "doubled backslashes in double quotes: never read-only (fails closed)");
		if (process.platform !== "win32") assert.notEqual(bash(`cd "${back}" && ls && cat package.json`), undefined, "a backslash spelling is another folder here");
		assert.equal(bash("git status; git diff --stat 2>/dev/null"), undefined);
		assert.equal(blocked(bash("cd sub && git status")), "Unchecked command (blocked: no UI to confirm): cd sub && git status", "a subfolder may hold a planted git repository");
		assert.match(blocked(bash("git diff '--output=package.json'")), /^Command touches Tier 2 or unchecked path\(s\): package\.json /, "a quoted writing option");
		assert.match(blocked(bash("cd . && cat ../x")), /outside the project/, "the outside check still runs first");
		const ps = gateDecision({ tool: "powershell", command: "cd . && ls", cwd, role: "worker", input: {} }, rules);
		assert.match(blocked(ps), /^Unchecked command/, "PowerShell reads operators its own way: one plain command only");
		assert.equal(takesResolver(rulesAb2a368 as unknown as GateRules), false);
		const old = gateDecision({ tool: "bash", command: "cd . && ls && cat package.json", cwd, role: "worker", input: {} }, rulesAb2a368 as unknown as GateRules);
		assert.match(blocked(old), /^Command touches Tier 2 or unchecked path\(s\): package\.json/, "older rules: the one-argument call, as before");
		assert.equal(takesResolver({ ...rules, isReadOnly: () => { throw new Error("boom"); } } as unknown as GateRules), false, "fails closed");
	});

	test("an error in the rules blocks the call, never allows it", () => {
		const broken = { ...rules, isOutbound: () => { throw new Error("boom"); } } as unknown as GateRules;
		const d = gateDecision({ tool: "bash", command: "ls", cwd, role: "worker", input: { command: "ls" } }, broken);
		assert.equal(blocked(d), "Tool call could not be checked (boom) (blocked: no UI to confirm): bash");
	});

	test("every block reason matches crew's GATE_BLOCK", () => {
		assert.ok(blocks.length >= 20);
		for (const b of blocks) assert.match(b.reason, GATE_BLOCK);
	});
});

test("tier2Refused reads the path out of the gate's Tier 2 reason, and nothing else (#99)", () => {
	assert.deepEqual(tier2Refused("Tier 2 file (blocked: no UI to confirm): src/auth/a.ts"), ["src/auth/a.ts"]);
	assert.deepEqual(tier2Refused("Command touches Tier 2 or unchecked path(s): m/1.sql, ../x (outside the project) (blocked: no UI to confirm): rm m/1.sql ../x"), ["m/1.sql"]);
	// An everyday command the gate cannot check is no Tier 2 change: it must not stop the round.
	assert.deepEqual(tier2Refused("Command touches Tier 2 or unchecked path(s): /tmp (outside the project) (blocked: no UI to confirm): cd /tmp"), []);
	assert.deepEqual(tier2Refused("Command touches Tier 2 or unchecked path(s): $HOME (built from a variable, cannot be checked) (blocked: no UI to confirm): echo $HOME"), []);
	assert.deepEqual(tier2Refused("Unchecked command (Jev unavailable) (blocked: no UI to confirm): git add -A"), []);
	assert.deepEqual(tier2Refused("Tier 2 file: not approved"), []);
});
