import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { gateDecision, tier2Refused } from "../src/engines/durable-gate.ts";
import * as rules from "./fixtures/gate-rules.ts";

const GATE_BLOCK = /blocked|may not send work outside|may not read or change crew's own state|not approved/i;
const cwd = mkdtempSync(join(tmpdir(), "crew-gate-"));
after(() => rmSync(cwd, { recursive: true, force: true }));

const bash = (command: string, over: { role?: string; allowedCommands?: string[] } = {}) =>
	gateDecision({ tool: "bash", command, cwd, role: over.role ?? "worker", ...(over.allowedCommands ? { allowedCommands: over.allowedCommands } : {}) }, rules);
const file = (tool: string, path: string | undefined) => gateDecision({ tool, ...(path !== undefined ? { path } : {}), cwd, role: "worker" }, rules);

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
		assert.equal(blocked(state("read", { path: `${home}/panel/token` })), "crew worker may not read or change crew's own state (the panel token, settings, job files): read");
		assert.match(blocked(state("bash", { command: `cat ${home}/jobs/j1.json` }, [`cat ${home}/jobs/j1.json`])), /^crew worker may not read or change crew's own state/);
		assert.match(blocked(state("write", { path: "/home/me/.crew/settings.json", content: "{}" })), /crew's own state/);
		assert.equal(state("read", { path: `${home}/worktrees/j1/src/a.ts` }), undefined, "a worktree job runs inside CREW_HOME");
	});

	test("every block reason matches crew's GATE_BLOCK", () => {
		assert.ok(blocks.length >= 8);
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
