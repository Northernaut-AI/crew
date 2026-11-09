import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { claudeDecision, type ClaudeGateContext } from "../src/engines/claude-gate.ts";
import { gateDecision, type GateRules, missingGateRules, missingLayerRules, needsJev, readOnlyCommand, readsEnvironFiles, takesCrew } from "../src/engines/durable-gate.ts";
import { CREW_ALWAYS_TIER2 } from "../src/tier2-lists.ts";
import * as rules from "./fixtures/gate-rules.ts";

/** The northernaut-pi pin at 6438b4f (#54: commands that print stored credentials and recursive reads of a project .env are environment readers), on both engines. */
const tmp = mkdtempSync(join(tmpdir(), "crew-pin-6438b4f-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const root = join(tmp, "repo");
mkdirSync(join(root, "src"), { recursive: true });
writeFileSync(join(root, "src", "a.ts"), "export const foo = 1;\n");
writeFileSync(join(root, ".env"), ""); // empty: only its name counts
const gate = rules as unknown as GateRules;
const durable = (command: string, granted: string[] = []) => gateDecision({ tool: "bash", command, cwd: root, role: "worker", input: {}, grantedCommands: granted }, gate)?.reason;
const ctx = (granted: string[]): ClaudeGateContext => ({ role: "worker", root, pluginDir: join(tmp, "plugin"), skills: [], crewHome: join(tmp, "home"), allowedCommands: [], grantedCommands: granted, tier2Globs: [...CREW_ALWAYS_TIER2], tier2Exclude: [] });
const claude = (command: string, granted: string[] = []) => claudeDecision({ tool: "Bash", input: { command }, cwd: root }, ctx(granted), gate);
const engines = { durable, "Claude Code": claude };

describe("northernaut-pi 6438b4f on both engines", () => {
	test("the rules have every export crew calls, and take isReadOnly's `crew`", () => {
		assert.deepEqual(missingGateRules(rules as unknown as Record<string, unknown>), []);
		assert.deepEqual(missingLayerRules(rules as unknown as Record<string, unknown>), []);
		assert.equal(takesCrew(gate), true);
	});

	for (const command of ["gh auth token", "grep -r KEY ."]) {
		test(`\`${command}\` is refused before Jev, even when granted`, () => {
			for (const [name, decide] of Object.entries(engines)) {
				for (const granted of [[], [command]]) {
					const reason = decide(command, granted);
					assert.match(reason ?? "", /^Unchecked command \(blocked: no UI to confirm\)/, `${name}: ${command}`);
					assert.equal(needsJev(reason, command, gate, root), false, `${name}: ${command} never reaches Jev`);
				}
			}
			assert.equal(readsEnvironFiles(gate, command, root) || gate.readsEnvironment!(command), true, "the judge and the precedents see a reader");
		});
	}

	test("`grep -rn foo src` runs with no stop: no credential file below src", () => {
		for (const [name, decide] of Object.entries(engines)) assert.equal(decide("grep -rn foo src"), undefined, name);
		assert.equal(readsEnvironFiles(gate, "grep -rn foo src", root), false);
	});

	test("older rules that ignore `crew` give no read-only shortcut (fails closed)", () => {
		const old = { ...rules, recursiveCredentialRead: undefined, isReadOnly: (c: string, cwd?: string, bash?: boolean, p?: NodeJS.Platform, fsr?: unknown) => rules.isReadOnly(c, cwd, bash, p, fsr as never) } as unknown as GateRules;
		assert.equal(takesCrew(old), false);
		assert.equal(readOnlyCommand(gate, "grep -rn foo src", root, true), true);
		assert.equal(readOnlyCommand(old, "grep -rn foo src", root, true), false);
		assert.equal(readsEnvironFiles(old, "grep -rn foo src", root), true, "the layers allow nothing without recursiveCredentialRead");
	});
});
