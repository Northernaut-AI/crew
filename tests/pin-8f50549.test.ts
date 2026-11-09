import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { claudeDecision, type ClaudeGateContext } from "../src/engines/claude-gate.ts";
import { gateDecision, type GateRules, missingGateRules, missingLayerRules } from "../src/engines/durable-gate.ts";
import { CREW_ALWAYS_TIER2 } from "../src/tier2-lists.ts";
import * as rules from "./fixtures/gate-rules.ts";

/** The northernaut-pi pin at 8f50549 (#51: search patterns are not paths, Tier 2 globs read whole folders): what crew follows of it, on both engines. */
const tmp = mkdtempSync(join(tmpdir(), "crew-pin-8f50549-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const root = join(tmp, "repo");
mkdirSync(join(root, "src"), { recursive: true });
writeFileSync(join(root, "src", "a.ts"), "export const x = process.env.X;\n");
writeFileSync(join(root, "x"), "x\n");
const gate = rules as unknown as GateRules;
const durable = (command: string) => gateDecision({ tool: "bash", command, cwd: root, role: "worker", input: {} }, gate);
const ctx: ClaudeGateContext = { role: "worker", root, pluginDir: join(tmp, "plugin"), skills: [], crewHome: join(tmp, "home"), allowedCommands: [], grantedCommands: [], tier2Globs: [...CREW_ALWAYS_TIER2], tier2Exclude: [] };
const claude = (command: string) => claudeDecision({ tool: "Bash", input: { command }, cwd: root }, ctx, gate);

describe("northernaut-pi 8f50549 on both engines", () => {
	test("the rules still have every export crew calls", () => {
		assert.deepEqual(missingGateRules(rules as unknown as Record<string, unknown>), []);
		assert.deepEqual(missingLayerRules(rules as unknown as Record<string, unknown>), []);
	});

	test('`grep -rn "process.env" src | sort` runs with no stop: a search pattern is not a path', () => {
		for (const c of ['grep -rn "process.env" src | sort', "grep -rn .env src", 'rg "import.meta.env" src']) {
			assert.equal(durable(c), undefined, `durable: ${c}`);
			assert.equal(claude(c), undefined, `Claude Code: ${c}`);
		}
	});

	test("`cp x .github` is Tier 2: a writer's target is caught in every form", () => {
		for (const c of ["cp x .github", "cp x .env", "mv x package.json", 'sh -c "cp x .github"']) {
			assert.match(durable(c)?.reason ?? "", /Tier 2/, `durable: ${c}`);
			assert.match(claude(c) ?? "", /Tier 2/, `Claude Code: ${c}`);
		}
	});
});

test("crew's own Tier 2 matcher reads `**/` as the gate does: whole folders", async () => {
	const { globToRegex } = await import("../src/ci-checks.ts");
	const env = globToRegex("**/.env*");
	for (const p of [".env", "sub/.env.local", "a/b/.env"]) assert.ok(env.test(p), p);
	for (const p of ["src/process.env.ts", "import.meta.env", "x.env"]) assert.ok(!env.test(p), p);
	assert.ok(globToRegex(".github/**").test(".github/workflows/ci.yml"));
	assert.ok(globToRegex("**/package.json").test("package.json") && globToRegex("**/package.json").test("web/package.json"));
	assert.ok(!globToRegex("**/package.json").test("web/mypackage.json"));
});
