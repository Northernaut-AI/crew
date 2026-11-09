import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { ClaudeEngine } from "../src/engines/claude.ts";
import { DurableEngine } from "../src/engines/durable.ts";
import { gateRulesSource } from "../src/gate-proof.ts";
import { checkHealth, type Exec } from "../src/panel/health.ts";
import { fakeClaudeSetup, STEP_STREAM } from "./fake-claude.ts";

/**
 * #221 review N3: one resolver for every place crew loads gate rules. The owner's PC: `~/dev/northernaut-pi` is an old checkout, Pi's
 * installed package is new. Both engines, the System tab and the layers must use the installed one.
 */
const tmp = mkdtempSync(join(tmpdir(), "crew-rules-source-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const userHome = join(tmp, "user");
const piDir = join(userHome, ".pi", "agent");
const installed = join(piDir, "git", "github.com", "Northernaut-AI", "northernaut-pi");
const dev = join(userHome, "dev", "northernaut-pi");
const project = join(tmp, "project");
for (const [dir, rules] of [[installed, "gate-rules.ts"], [dev, "gate-rules-ab2a368.ts"]] as const) {
	mkdirSync(join(dir, "extensions", "lib"), { recursive: true });
	copyFileSync(join(import.meta.dirname, "fixtures", rules), join(dir, "extensions", "lib", "gate-rules.ts"));
	writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "northernaut-pi" }));
	for (const s of ["planner", "reviewer", "release"]) {
		mkdirSync(join(dir, "skills", s), { recursive: true });
		writeFileSync(join(dir, "skills", s, "SKILL.md"), `---\nname: ${s}\ndescription: The ${s} skill.\n---\n\n# ${s}\n`);
	}
}
mkdirSync(piDir, { recursive: true });
writeFileSync(join(piDir, "settings.json"), JSON.stringify({ packages: ["git:github.com/Northernaut-AI/northernaut-pi"] }));
mkdirSync(project);
writeFileSync(join(project, "README.md"), "# demo\nOne line.\n");

/** No CREW_PI_REPO, Pi's agent folder and the home of this fixture, for one test. */
function onTheOwnersPc(t: { after: (fn: () => void) => void }): void {
	const was = { CREW_PI_REPO: process.env.CREW_PI_REPO, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
	delete process.env.CREW_PI_REPO;
	Object.assign(process.env, { PI_CODING_AGENT_DIR: piDir, HOME: userHome, USERPROFILE: userHome });
	t.after(() => {
		for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	});
}

describe("one resolver for the gate rules (#221 N3)", () => {
	test("the package Pi installed wins over an old ~/dev checkout; CREW_PI_REPO wins over both", (t) => {
		onTheOwnersPc(t);
		assert.deepEqual(gateRulesSource(), { dir: resolve(installed), from: "package" });
		assert.deepEqual(gateRulesSource({ ...process.env, CREW_PI_REPO: dev }), { dir: resolve(dev), from: "CREW_PI_REPO" }, "tests and CI: as before");
		assert.deepEqual(gateRulesSource({ PI_CODING_AGENT_DIR: join(tmp, "no-pi") }, dev), { dir: resolve(dev), from: "dev" }, "no package: ~/dev last");
	});

	test("the durable engine runs the installed gate: `od -c README.md` is read-only there, not in the old checkout", async (t) => {
		onTheOwnersPc(t);
		const run = async (piRepo?: string) => {
			const models = createModels();
			const f = fauxProvider({ provider: "fauxa", models: [{ id: "m1" }] });
			f.setResponses([fauxAssistantMessage(fauxToolCall("bash", { command: "od -c README.md" }), { stopReason: "toolUse" }), fauxAssistantMessage("done")]);
			models.setProvider(f.provider);
			return new DurableEngine({ home: mkdtempSync(join(tmp, "home-")), models, ...(piRepo ? { piRepo } : {}), jev: async () => ({ unavailable: "none in this test" }) }).runStep({ role: "worker", sessionId: "j1-worker-r1", model: "fauxa/m1", tools: ["bash"], prompt: "p", cwd: project, resume: false });
		};
		assert.deepEqual((await run()).blocked, [], "the installed (new) rules");
		assert.deepEqual((await run(dev)).blocked, ["od -c README.md"], "the old checkout would refuse it");
	});

	test("the Claude Code hook gets the installed gate rules", async (t) => {
		onTheOwnersPc(t);
		const s = fakeClaudeSetup();
		const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC_|CREW_)/.test(k)));
		const engine = new ClaudeEngine({ command: s.claude, home: s.home, env: { ...cleanEnv, FAKE_CLAUDE_OUT: s.out, FAKE_CLAUDE_STREAM: STEP_STREAM }, jev: async () => ({ unavailable: "none in this test" }) });
		const sessionId = "j1-worker-r1";
		await engine.runStep({ role: "worker", sessionId, model: "anthropic/claude-sonnet-5-5", tools: ["read", "bash"], prompt: "go", cwd: s.project, resume: false, budgetUsd: 1 });
		const copied = readFileSync(join(s.home, "claude-steps", sessionId, "gate", "gate-rules.ts"), "utf8");
		assert.equal(copied, readFileSync(join(installed, "extensions", "lib", "gate-rules.ts"), "utf8"));
		assert.notEqual(copied, readFileSync(join(dev, "extensions", "lib", "gate-rules.ts"), "utf8"));
	});

	test("the System tab names the source and its commit, and says the dev checkout differs", async (t) => {
		onTheOwnersPc(t);
		const commits: Record<string, string> = { [installed]: "59840fb", [dev]: "bfd6f12" };
		const exec: Exec = async (cmd, args) => (cmd === "git" && commits[args[1]] ? { code: 0, out: `${commits[args[1]]}\n` } : { code: -1, out: "not found" });
		const checks = await checkHealth({ home: mkdtempSync(join(tmp, "crew-")), piDir, exec, env: {}, piRepo: dev });
		const gate = checks.find((c) => c.id === "gate")!;
		assert.equal(gate.status, "ok", gate.detail);
		assert.match(gate.detail, new RegExp(`from the northernaut-pi package Pi runs \\(${installed.replaceAll("\\", "\\\\")}, commit 59840fb\\)`));
		assert.match(gate.detail, new RegExp(`${dev.replaceAll("\\", "\\\\")} differs \\(commit bfd6f12\\): crew does not use it`));
		assert.equal(checks.find((c) => c.id === "layers")?.status, "ok", "the layers read the same rules");
	});
});
