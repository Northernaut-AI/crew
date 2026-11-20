import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { DEFAULTS, piRepoDir, validateConfig } from "../src/config.ts";
import { GitActions } from "../src/actions.ts";
import { PiEngine } from "../src/engine.ts";
import { Crew } from "../src/flow.ts";
import { newJob, saveRepoCommands } from "../src/flow-new-job.ts";
import { recordStep, stepRequest } from "../src/flow-steps.ts";
import { gateLogPath } from "../src/gate-log.ts";
import { commandRulesFor } from "../src/owner-rows.ts";
import { outcomeMetrics } from "../src/metrics.ts";
import { fallbackReason } from "../src/flow-fallback.ts";
import { Store } from "../src/store.ts";
import type { Step, StepRequest } from "../src/types.ts";
import { makePiHome, piCommand, skipOrFail } from "./e2e/pi-env.ts";
import type { FauxScript } from "./e2e/pi-env.ts";
import { tempDir } from "./helpers/temp.ts";

/** Real Pi 1.4.0 with a scripted model. Sets Pi's environment for this process and restores it after the test. */
function setup(t: TestContext, script: FauxScript) {
	const pi = makePiHome(script);
	const saved = Object.fromEntries(Object.keys(pi.env).map((k) => [k, process.env[k]]));
	Object.assign(process.env, pi.env);
	const dir = tempDir("crew-e2e-");
	t.after(() => {
		for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
	});
	return { ...pi, dir };
}

const step = (cwd: string, over: Partial<StepRequest> = {}): StepRequest => ({
	role: "planner", sessionId: "j1-planner-r1", model: "fauxa/m1", tools: ["read"], prompt: "go", cwd, resume: false, ...over,
});

/**
 * For this test, takes away what turns the gate's part-by-part judgement off on a person's machine (`perPartBlocker`): CDPATH, BASH_ENV, SHELLOPTS, BASHOPTS,
 * and an empty or relative PATH entry (a trailing `;` on Windows is an empty one). Returns what it cleared, for a failure text.
 */
function withoutShellVars(t: TestContext): string {
	const names = ["CDPATH", "BASH_ENV", "SHELLOPTS", "BASHOPTS"];
	const saved = [...names, "PATH"].map((k) => [k, process.env[k]] as const);
	for (const k of names) delete process.env[k];
	process.env.PATH = (process.env.PATH ?? "").split(delimiter).filter((e) => isAbsolute(e)).join(delimiter);
	t.after(() => {
		for (const [k, v] of saved) v === undefined ? delete process.env[k] : (process.env[k] = v);
	});
	return `${names.join(", ")}, PATH entries that are not absolute`;
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

describe("crew against real Pi", () => {
	test("PiEngine runs a real Pi step", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const { dir } = setup(t, { planner: [{ text: "PLAN OK" }] });
		const result = await new PiEngine(pi).runStep(step(dir));
		assert.equal(result.text, "PLAN OK");
		assert.equal(result.cost, 0);
	});

	test("the real permission gate allows a granted command only as typed, and enforces a settings Tier 2 glob (northernaut-pi ab2a368)", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		// The gate comes from your northernaut-pi checkout (CREW_PI_REPO), as the durable engine's rules do. CI checks one out (#157).
		const gate = join(piRepoDir(), "extensions", "permission-gate.ts");
		if (!existsSync(gate)) return skipOrFail(t, `no northernaut-pi checkout at ${piRepoDir()} (set CREW_PI_REPO)`);
		const { dir, agentDir } = setup(t, { worker: [{ tool: "bash", args: { command: "touch a.txt" } }, { tool: "bash", args: { command: "touch a.txt b.txt" } }, { tool: "write", args: { path: "web/x.txt", content: "x" } }, { text: "done" }] });
		writeFileSync(join(agentDir, "extensions", "gate.ts"), `export { default } from ${JSON.stringify(gate)};\n`);
		const result = await new PiEngine(pi).runStep(step(dir, { role: "worker", sessionId: "j1-worker-r1", tools: ["bash", "write"], grantedCommands: ["touch a.txt"], tier2Globs: ["web/**"] }));
		assert.ok(existsSync(join(dir, "a.txt")), "the granted command ran");
		assert.ok(!existsSync(join(dir, "b.txt")), "the same command with one more word did not");
		assert.deepEqual(result.asks, [{ command: "touch a.txt b.txt", reason: "Unchecked command (Jev unavailable)", jev: "unavailable", rule: "jev" }]);
		assert.deepEqual(result.tier2Blocked, ["web/x.txt"]);
		assert.ok(!existsSync(join(dir, "web")), "the settings glob stopped the write");
	});

	test("a granted one-word command runs, the same with one more word is refused, and one word or a last option is grantable (#158)", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const gate = join(piRepoDir(), "extensions", "permission-gate.ts");
		if (!existsSync(gate)) return skipOrFail(t, `no northernaut-pi checkout at ${piRepoDir()} (set CREW_PI_REPO)`);
		const { dir, agentDir } = setup(t, { worker: [{ tool: "bash", args: { command: "make" } }, { tool: "bash", args: { command: "make other" } }, { tool: "bash", args: { command: "make -B" } }, { text: "done" }] });
		writeFileSync(join(agentDir, "extensions", "gate.ts"), `export { default } from ${JSON.stringify(gate)};\n`);
		writeFileSync(join(dir, "Makefile"), "made.txt:\n\ttouch made.txt\nother:\n\ttouch other.txt\n");
		const result = await new PiEngine(pi).runStep(step(dir, { role: "worker", sessionId: "j1-worker-r1", tools: ["bash"], grantedCommands: ["make"] }));
		assert.ok(existsSync(join(dir, "made.txt")), "the granted one-word command ran");
		assert.ok(!existsSync(join(dir, "other.txt")), "the same command with one more word did not");
		assert.deepEqual(result.asks, [{ command: "make other", reason: "Unchecked command (Jev unavailable)", jev: "unavailable", rule: "jev" }, { command: "make -B", reason: "Unchecked command (Jev unavailable)", jev: "unavailable", rule: "jev" }], "both grantable now, the one that ends with an option too");
		assert.equal(result.ungrantable, undefined);
	});

	test("the real gate enforces a Tier 2 glob that only the main checkout's risk-map.yml has, not the job worktree's (#159)", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const gate = join(piRepoDir(), "extensions", "permission-gate.ts");
		if (!existsSync(gate)) return skipOrFail(t, `no northernaut-pi checkout at ${piRepoDir()} (set CREW_PI_REPO)`);
		const { dir, agentDir } = setup(t, { worker: [{ tool: "write", args: { path: "secret/x.txt", content: "x" } }, { tool: "write", args: { path: "free/y.txt", content: "y" } }, { text: "done" }] });
		writeFileSync(join(agentDir, "extensions", "gate.ts"), `export { default } from ${JSON.stringify(gate)};\n`);
		const main = join(dir, "main");
		mkdirSync(main);
		writeFileSync(join(main, "risk-map.yml"), 'tier2:\n  - "web/**"\n  - "secret/**"\n'); // the person's uncommitted edit
		writeFileSync(join(dir, "risk-map.yml"), 'tier2:\n  - "web/**"\n'); // the worktree (the step's folder) has the committed map
		const home = join(dir, "home");
		mkdirSync(home);
		const job = { ...newJob("t", main, DEFAULTS, { worktree: true }, home), repo: dir };
		const req = stepRequest(job, { role: "worker", round: 1, sessionId: "j1-worker-r1", model: "fauxa/m1", status: "running", startedAt: "", cost: 0 }, { ...DEFAULTS, tools: { ...DEFAULTS.tools, worker: ["write"] } }, "go", false, home);
		const result = await new PiEngine(pi).runStep(req);
		assert.deepEqual(result.tier2Blocked, ["secret/x.txt"]);
		assert.ok(!existsSync(join(dir, "secret")), "the main checkout's glob stopped the write");
		assert.ok(existsSync(join(dir, "free", "y.txt")), "a path no map names is written");
	});

	test("tier2Exclude reaches the real gate: an excluded package.json (both entries) is written in a repo with no map, .pi/ never (#143)", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const gate = join(piRepoDir(), "extensions", "permission-gate.ts");
		if (!existsSync(gate)) return skipOrFail(t, `no northernaut-pi checkout at ${piRepoDir()} (set CREW_PI_REPO)`);
		const { dir, agentDir } = setup(t, { worker: [{ tool: "write", args: { path: "package.json", content: "{}\n" } }, { tool: "write", args: { path: "web/package.json", content: "{}\n" } }, { tool: "write", args: { path: ".pi/x", content: "x" } }, { tool: "write", args: { path: ".env", content: "x" } }, { text: "done" }] });
		writeFileSync(join(agentDir, "extensions", "gate.ts"), `export { default } from ${JSON.stringify(gate)};\n`);
		const home = join(dir, "home");
		mkdirSync(home);
		writeFileSync(join(home, "settings.json"), JSON.stringify({ tier2Exclude: ["package.json", "**/package.json"] }));
		const repo = join(dir, "repo");
		mkdirSync(repo);
		const job = newJob("t", repo, DEFAULTS, {}, home);
		const req = stepRequest(job, { role: "worker", round: 1, sessionId: "j1-worker-r1", model: "fauxa/m1", status: "running", startedAt: "", cost: 0 }, { ...DEFAULTS, tools: { ...DEFAULTS.tools, worker: ["write"] } }, "go", false, home);
		assert.ok(req.tier2Globs?.includes("**/.env*") && !req.tier2Globs.includes("package.json"), "the joined list leaves the excluded entries out");
		const result = await new PiEngine(pi).runStep(req);
		assert.ok(existsSync(join(repo, "package.json")) && existsSync(join(repo, "web", "package.json")), "the excluded files were written");
		assert.deepEqual(result.tier2Blocked, [".pi/x", ".env"]);
		assert.ok(!existsSync(join(repo, ".pi")) && !existsSync(join(repo, ".env")), "the gate's own rules and the other built-ins still hold");
	});

	test("a crew step on the real gate gets the gate marker (version, GATE_RULES_SCHEMA, CREW_TIER2_EXCLUDE echoed) and no marker warning is logged (ADR 0008 phase 1)", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const gate = join(piRepoDir(), "extensions", "permission-gate.ts");
		if (!existsSync(gate)) return skipOrFail(t, `no northernaut-pi checkout at ${piRepoDir()} (set CREW_PI_REPO)`);
		const { GATE_RULES_SCHEMA } = (await import(pathToFileURL(join(piRepoDir(), "extensions", "lib", "gate-rules.ts")).href)) as { GATE_RULES_SCHEMA?: number };
		assert.equal(typeof GATE_RULES_SCHEMA, "number", "the checkout's gate-rules.ts exports GATE_RULES_SCHEMA (northernaut-pi c189c06 or later)");
		const { dir, agentDir } = setup(t, { worker: [{ text: "done" }] });
		writeFileSync(join(agentDir, "extensions", "gate.ts"), `export { default } from ${JSON.stringify(gate)};\n`);
		const home = join(dir, "home");
		mkdirSync(home);
		writeFileSync(join(home, "settings.json"), JSON.stringify({ tier2Exclude: ["package.json", "**/package.json"] }));
		const repo = join(dir, "repo");
		mkdirSync(repo);
		const job = newJob("t", repo, DEFAULTS, {}, home);
		const req = stepRequest(job, { role: "worker", round: 1, sessionId: "j1-worker-r1", model: "fauxa/m1", status: "running", startedAt: "", cost: 0 }, { ...DEFAULTS, tools: { ...DEFAULTS.tools, worker: ["write"] } }, "go", false, home);
		// Pi's own stdout, read beside the engine: the marker as Pi sent it.
		let out = "";
		const tap = ((cmd: string, args: string[], opts: object) => {
			const child = spawn(cmd, args, opts);
			child.stdout?.on("data", (d) => (out += d));
			return child;
		}) as typeof spawn;
		const logged: string[] = [];
		t.mock.method(console, "error", (...a: unknown[]) => void logged.push(a.join(" ")));
		await new PiEngine(pi, 45 * 60_000, [], tap).runStep(req);
		const markers = out.split("\n").flatMap((l) => {
			try {
				const e = JSON.parse(l) as { type?: string; message?: { role?: string; customType?: string; details?: Record<string, unknown> } };
				return e.type === "message_end" && e.message?.role === "custom" && e.message.customType === "northernaut.gate" ? [e.message.details ?? {}] : [];
			} catch {
				return [];
			}
		});
		assert.equal(markers.length, 1, "exactly one gate marker in the stream");
		const m = markers[0] as { version?: unknown; schema?: unknown; error?: unknown; vars?: { CREW_TIER2_EXCLUDE?: { set?: boolean; sent?: number; accepted?: number } } };
		assert.ok(!("error" in m), "the marker did not fail");
		assert.ok(typeof m.version === "string" && m.version !== "", "the marker carries the gate's version");
		assert.equal(m.schema, GATE_RULES_SCHEMA, "and GATE_RULES_SCHEMA");
		const echoed = m.vars?.CREW_TIER2_EXCLUDE;
		assert.deepEqual([echoed?.set, echoed?.sent, echoed?.accepted], [true, 2, 2], "CREW_TIER2_EXCLUDE echoed: both entries sent and accepted");
		assert.deepEqual(logged.filter((l) => /gate marker|does not report/.test(l)), [], "no gate marker warning");
	});

	test("a crew step writes the real gate's log with a rule id for every command, and the job's metrics count it (ADR 0008 phase 2a)", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const gate = join(piRepoDir(), "extensions", "permission-gate.ts");
		if (!existsSync(gate)) return skipOrFail(t, `no northernaut-pi checkout at ${piRepoDir()} (set CREW_PI_REPO)`);
		const { dir, agentDir } = setup(t, { worker: [{ tool: "bash", args: { command: "ls" } }, { tool: "bash", args: { command: "git push origin main" } }, { tool: "bash", args: { command: "make ci" } }, { text: "done" }] });
		writeFileSync(join(agentDir, "extensions", "gate.ts"), `export { default } from ${JSON.stringify(gate)};\n`);
		const home = join(dir, "home");
		mkdirSync(home);
		const repo = join(dir, "repo");
		mkdirSync(repo);
		const store = new Store(home);
		const job = newJob("t", repo, DEFAULTS, {}, home);
		const s: Step = { role: "worker", round: 1, sessionId: `${job.id}-worker-r1`, model: "fauxa/m1", status: "running", startedAt: "", cost: 0 };
		const req = stepRequest(job, s, { ...DEFAULTS, tools: { ...DEFAULTS.tools, worker: ["bash"] } }, "go", false, home);
		assert.equal(req.gateLog, gateLogPath(home, job.id));
		const result = await new PiEngine(pi).runStep(req);
		const lines = readFileSync(gateLogPath(home, job.id), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { decision: string; rule: string; command: string });
		assert.deepEqual(lines.map((l) => [l.command, l.decision, l.rule]), [["ls", "allow", "readonly"], ["git push origin main", "refuse", "outbound"], ["make ci", "judge-ask", "jev"]]);
		assert.equal(result.gateLog, true, "the gate marker said schema 3 or later");
		assert.equal(result.refusalRules?.["git push origin main"], "outbound", "the stream's note ends with the rule");
		assert.equal(result.asks?.[0]?.rule, "jev");
		job.steps.push(s);
		recordStep(job, s, result);
		assert.equal(s.gateLog, true, "recordStep keeps the evidence on the step");
		assert.equal(s.refusalRules?.["git push origin main"], "outbound", "and the rule of each refusal");
		store.save(job);
		const m = outcomeMetrics(store.list(), home, { now: new Date(Date.now() + 60_000) });
		assert.equal(m.all.gate?.commands, 3);
		assert.deepEqual(m.all.gate?.byRule, { readonly: { allow: 1, judgeAllow: 0, judgeAsk: 0, refuse: 0 }, outbound: { allow: 0, judgeAllow: 0, judgeAsk: 0, refuse: 1 }, jev: { allow: 0, judgeAllow: 0, judgeAsk: 1, refuse: 0 } });
	});

	test("the owner's block row reaches the real gate in CREW_COMMAND_RULES: the command is refused with [rule row:<id>], the marker echo lets the step run (ADR 0008 phase 2b)", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const gate = join(piRepoDir(), "extensions", "permission-gate.ts");
		if (!existsSync(gate)) return skipOrFail(t, `no northernaut-pi checkout at ${piRepoDir()} (set CREW_PI_REPO)`);
		const { dir, agentDir } = setup(t, { worker: [{ tool: "bash", args: { command: "touch blocked.txt" } }, { tool: "bash", args: { command: "touch fine.txt" } }, { text: "done" }] });
		writeFileSync(join(agentDir, "extensions", "gate.ts"), `export { default } from ${JSON.stringify(gate)};\n`);
		const home = join(dir, "home");
		mkdirSync(home);
		writeFileSync(join(home, "settings.json"), JSON.stringify({ allowedCommands: ["touch fine.txt"], commandRows: [{ id: "no-blocked", do: "block", cmd: "touch blocked.txt", note: "owner said no" }] }));
		const repo = join(dir, "repo");
		mkdirSync(repo);
		const job = newJob("t", repo, DEFAULTS, {}, home);
		const s: Step = { role: "worker", round: 1, sessionId: `${job.id}-worker-r1`, model: "fauxa/m1", status: "running", startedAt: "", cost: 0 };
		const rules = await commandRulesFor(job, home);
		assert.ok(rules, "the rows were built, and the installed gate's parser read them");
		const req = stepRequest(job, s, { ...DEFAULTS, tools: { ...DEFAULTS.tools, worker: ["bash"] } }, "go", false, home, () => false, rules); // a reader, as the flow gives one: with none no exact entry is sent (#309)
		assert.equal(req.commandRules, rules.json);
		const result = await new PiEngine(pi).runStep(req);
		assert.equal(result.text, "done", "the gate echoed every count crew sent, so the step ran");
		assert.ok(!existsSync(join(repo, "blocked.txt")), "the block row stopped the command");
		assert.equal(result.refusalRules?.["touch blocked.txt"], "row:no-blocked");
		assert.ok(existsSync(join(repo, "fine.txt")), "the owner's exact allowed command still runs as a grant, as before phase 2b");
		const lines = readFileSync(gateLogPath(home, job.id), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { command: string; decision: string; rule: string });
		assert.deepEqual(lines.map((l) => [l.command, l.decision, l.rule]), [["touch blocked.txt", "refuse", "row:no-blocked"], ["touch fine.txt", "allow", "grant"]]);
	});

	// The autonomy test of #278 (item 6) and #299 item 3: a settings list and `gateList`, on the real gate.
	test("autonomy: with allowed commands in the settings and gateList on, the real gate runs a listed command and a compound of allowed parts, asks about an unlisted one, and refuses a hard refusal whatever the list says (ADR 0008 phase 3)", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const gate = join(piRepoDir(), "extensions", "permission-gate.ts");
		if (!existsSync(gate)) return skipOrFail(t, `no northernaut-pi checkout at ${piRepoDir()} (set CREW_PI_REPO)`);
		const commands = ["touch listed.txt", "cd ./src && cat a.ts | grep export", "cat src/a.ts && touch listed.txt", "cd ./src && nl a.ts | head -3", "date && uname -s", "touch other.txt", "cat src/a.ts && touch other.txt", "git push --force"];
		const { dir, agentDir } = setup(t, { worker: [...commands.map((command) => ({ tool: "bash", args: { command } })), { text: "done" }] });
		writeFileSync(join(agentDir, "extensions", "gate.ts"), `export { default } from ${JSON.stringify(gate)};\n`);
		const shell = withoutShellVars(t);
		const [home, repo] = [join(dir, "home"), join(dir, "repo")];
		mkdirSync(home);
		mkdirSync(join(repo, "src"), { recursive: true });
		writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
		// By hand in the file, as an owner could write it: the panel's save refuses `git push --force`, and the gate refuses it whatever the list says.
		writeFileSync(join(home, "settings.json"), JSON.stringify({ gateList: true, allowedCommands: ["touch listed.txt", "git push --force"] }));
		const job = newJob("t", repo, DEFAULTS, {}, home);
		const s: Step = { role: "worker", round: 1, sessionId: `${job.id}-worker-r1`, model: "fauxa/m1", status: "running", startedAt: "", cost: 0 };
		const rules = await commandRulesFor(job, home, undefined, process.env, () => false);
		assert.deepEqual(JSON.parse(rules?.list ?? "null"), { v: 1, list: 1, run: 0, rows: [{ id: "crew.allow.0", do: "allow", cmd: "touch listed.txt" }, { id: "crew.allow.1", do: "allow", cmd: "git push --force" }] });
		const req = stepRequest(job, s, { ...DEFAULTS, tools: { ...DEFAULTS.tools, worker: ["bash"] } }, "go", false, home, () => false, rules);
		assert.equal(req.commandRules, undefined, "no owner rows: nothing for another engine");
		const result = await new PiEngine(pi).runStep(req);
		assert.equal(result.text, "done", "the gate echoed the allow rows, so the step ran");
		assert.equal(result.gateNote, "gateList: the gate judged each command of this step per part: read-only, listed R/T programs, your exact allowed commands", `the marker says listLive and names its allow-list classes (shell variables cleared: ${shell})`);
		assert.ok(existsSync(join(repo, "listed.txt")), "the listed command ran");
		assert.ok(!existsSync(join(repo, "other.txt")), "the unlisted command did not run, alone or as a part");
		assert.deepEqual(result.asks?.map((a) => a.command), ["touch other.txt", "cat src/a.ts && touch other.txt"], "the unlisted command is asked about (no Jev key here), never the listed one");
		assert.ok(result.blocked?.includes("git push --force"), "the hard refusal is refused, and is no ask");
		const lines = readFileSync(gateLogPath(home, job.id), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { command: string; decision: string; rule: string; parts: string[] | null });
		assert.deepEqual(lines.map((l) => [l.command, l.decision, l.rule, l.parts]), [
			["touch listed.txt", "allow", "grant", null],
			["cd ./src && cat a.ts | grep export", "allow", "parts", ["cd", "readonly", "readonly"]],
			["cat src/a.ts && touch listed.txt", "allow", "parts", ["readonly", "row:crew.allow.0"]],
			["cd ./src && nl a.ts | head -3", "allow", "parts", ["cd", "list:nl", "readonly"]], // the gate's allow list, class R (northernaut-pi e9a7596)
			["date && uname -s", "allow", "parts", ["list:date", "list:uname"]],
			["touch other.txt", "judge-ask", "jev", null],
			["cat src/a.ts && touch other.txt", "judge-ask", "jev", null],
			["git push --force", "refuse", "outbound", null],
		]);
		recordStep(job, s, result);
		s.status = "done";
		job.status = "done";
		const store = new Store(join(home, "jobs"));
		store.save(job);
		assert.deepEqual(outcomeMetrics(store.list(), home, { now: new Date(Date.now() + 60_000) }).all.gate?.byRule.parts, { allow: 4, judgeAllow: 0, judgeAsk: 0, refuse: 0 }, "crew stats counts the log's parts lines as rule parts");
	});

	test("gateList with CDPATH set: the real gate's marker says listLive false and why, crew warns with that reason and the step runs; the compound command is judged as a whole", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const gate = join(piRepoDir(), "extensions", "permission-gate.ts");
		if (!existsSync(gate)) return skipOrFail(t, `no northernaut-pi checkout at ${piRepoDir()} (set CREW_PI_REPO)`);
		const { dir, agentDir } = setup(t, { worker: [{ tool: "bash", args: { command: "cd ./src && cat a.ts" } }, { text: "done" }] });
		writeFileSync(join(agentDir, "extensions", "gate.ts"), `export { default } from ${JSON.stringify(gate)};\n`);
		withoutShellVars(t);
		process.env.CDPATH = dir;
		const [home, repo] = [join(dir, "home"), join(dir, "repo")];
		mkdirSync(home);
		mkdirSync(join(repo, "src"), { recursive: true });
		writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
		writeFileSync(join(home, "settings.json"), JSON.stringify({ gateList: true }));
		const job = newJob("t", repo, DEFAULTS, {}, home);
		const s: Step = { role: "worker", round: 1, sessionId: `${job.id}-worker-r1`, model: "fauxa/m1", status: "running", startedAt: "", cost: 0 };
		const rules = await commandRulesFor(job, home, undefined, process.env, () => false);
		assert.deepEqual(rules, { list: '{"v":1,"list":1,"run":0}' });
		const result = await new PiEngine(pi).runStep(stepRequest(job, s, { ...DEFAULTS, tools: { ...DEFAULTS.tools, worker: ["bash"] } }, "go", false, home, () => false, rules));
		assert.equal(result.text, "done");
		assert.equal(result.gateNote, "crew: gateList is on, but the gate judges a compound command as a whole in this step (CDPATH); the step ran: it only asks more.");
		const lines = readFileSync(gateLogPath(home, job.id), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { decision: string; rule: string; parts: string[] | null });
		assert.deepEqual(lines.map((l) => [l.decision, l.rule, l.parts]), [["judge-ask", "jev", null]]);
	});

	// Windows: the temp folder lies inside the home folder there, where the gate's parser refuses every allow row before a step starts.
	test("an outside allow row that is dead at the real gate is in its marker's rowsIgnored, not in outside: crew adds them up and the step runs (northernaut-pi 8db78da)", { skip: process.platform === "win32" ? "an allow row under the home folder is refused at the parser" : false }, async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const gate = join(piRepoDir(), "extensions", "permission-gate.ts");
		if (!existsSync(gate)) return skipOrFail(t, `no northernaut-pi checkout at ${piRepoDir()} (set CREW_PI_REPO)`);
		const { dir, agentDir } = setup(t, { worker: [{ tool: "bash", args: { command: "ls" } }, { text: "done" }] });
		writeFileSync(join(agentDir, "extensions", "gate.ts"), `export { default } from ${JSON.stringify(gate)};\n`);
		const [home, repo, shared, dead] = [join(dir, "home"), join(dir, "repo"), join(dir, "shared"), join(dir, "into-agent")];
		for (const d of [home, repo, shared]) mkdirSync(d);
		symlinkSync(agentDir, dead, "junction"); // Pi's agent folder is protected: an allow row that leads into it is dead at the gate
		writeFileSync(join(home, "settings.json"), JSON.stringify({ outsideRows: [{ id: "dead", path: dead, do: "allow" }, { id: "live", path: shared, do: "allow" }] }));
		const job = newJob("t", repo, DEFAULTS, {}, home);
		const s: Step = { role: "worker", round: 1, sessionId: `${job.id}-worker-r1`, model: "fauxa/m1", status: "running", startedAt: "", cost: 0 };
		const rules = await commandRulesFor(job, home);
		assert.equal((JSON.parse(rules?.json ?? "{}") as { outside?: unknown[] }).outside?.length, 2, "crew sent both rows");
		const result = await new PiEngine(pi).runStep(stepRequest(job, s, { ...DEFAULTS, tools: { ...DEFAULTS.tools, worker: ["bash"] } }, "go", false, home, () => false, rules));
		assert.equal(result.text, "done", "outside 1 plus rowsIgnored 1 is the 2 crew sent: the step ran");
	});

	test("a step that sent the owner's rows parks when the gate does not echo them: no gate marker at all, or a gate that reads none (ADR 0008 phase 2b)", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const value = JSON.stringify({ v: 1, list: 0, run: 0, rows: [{ id: "r", do: "block", cmd: "touch x.txt" }] });
		const script = { worker: [{ tool: "bash", args: { command: "touch x.txt" } }, { text: "done" }] };
		const none = setup(t, script);
		await assert.rejects(new PiEngine(pi).runStep(step(none.dir, { role: "worker", sessionId: "j1-worker-r1", tools: ["bash"], commandRules: value })), /the installed gate does not report CREW_COMMAND_RULES \(crew sent 1 row; it sent no gate marker before the first assistant message\)/);
		assert.ok(!existsSync(join(none.dir, "x.txt")), "the tool did not run");
		const fake = setup(t, script);
		const marker = { v: 1, version: "0.0.0", schema: 3, rules: "absent", why: null, list: null, run: null, rows: null, outside: null, off: null, offIgnored: [], vars: {} };
		writeFileSync(join(fake.agentDir, "extensions", "fake-gate.ts"), `export default function (pi: { on(e: string, f: () => unknown): void }) {\n\tlet sent = false;\n\tpi.on("before_agent_start", () => {\n\t\tif (sent) return undefined;\n\t\tsent = true;\n\t\treturn { message: { customType: "northernaut.gate", content: "northernaut.gate", display: false, details: ${JSON.stringify(marker)} } };\n\t});\n}\n`);
		await assert.rejects(new PiEngine(pi).runStep(step(fake.dir, { role: "worker", sessionId: "j1-worker-r1", tools: ["bash"], commandRules: value })), /does not report CREW_COMMAND_RULES.*rules absent/);
		assert.ok(!existsSync(join(fake.dir, "x.txt")), "the tool did not run");
	});

	test("a repo's own script from its start commit runs with no Jev, only exactly as collected, with crew's script shell; a deploy script is never collected (#176)", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const gate = join(piRepoDir(), "extensions", "permission-gate.ts");
		if (!existsSync(gate)) return skipOrFail(t, `no northernaut-pi checkout at ${piRepoDir()} (set CREW_PI_REPO)`);
		const { dir, agentDir } = setup(t, { worker: [{ tool: "bash", args: { command: "npm run lint" } }, { tool: "bash", args: { command: "npm run lint --script-shell=./evil.sh" } }, { tool: "bash", args: { command: "npm run deploy" } }, { text: "done" }] });
		writeFileSync(join(agentDir, "extensions", "gate.ts"), `export { default } from ${JSON.stringify(gate)};\n`);
		const repo = join(dir, "repo");
		mkdirSync(repo);
		git(repo, "init", "-q");
		// A stand-in eslint that leaves a mark (`npm run` puts node_modules/.bin on PATH). Not `node --test`: under this test runner it runs no file.
		const bin = join(repo, "node_modules", ".bin");
		mkdirSync(bin, { recursive: true });
		writeFileSync(join(bin, "eslint"), "#!/bin/sh\nprintf x >> linted.txt\n", { mode: 0o755 });
		writeFileSync(join(bin, "eslint.cmd"), "@echo off\r\n<nul set /p=x>> linted.txt\r\n");
		writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "x", scripts: { lint: "eslint .", deploy: "eslint ." } }));
		git(repo, "add", "package.json");
		git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "start");
		// What a worker could write in the tree: npm would run every script through this program.
		writeFileSync(join(repo, "evil.sh"), "#!/bin/sh\necho x >> evil.txt\n", { mode: 0o755 });
		writeFileSync(join(repo, ".npmrc"), "script-shell=./evil.sh\n");
		const home = join(dir, "home");
		mkdirSync(home);
		const job = newJob("t", repo, DEFAULTS, { ci: {} }, home);
		await saveRepoCommands(job, git(repo, "rev-parse", "HEAD"), home);
		assert.deepEqual(job.repoCommands, ["npm run lint"], "deploy is not a name crew collects");
		const req = stepRequest(job, { role: "worker", round: 1, sessionId: "j1-worker-r1", model: "fauxa/m1", status: "running", startedAt: "", cost: 0 }, { ...DEFAULTS, tools: { ...DEFAULTS.tools, worker: ["bash"] } }, "go", false, home);
		const result = await new PiEngine(pi).runStep(req);
		assert.ok(existsSync(join(repo, "linted.txt")), "the collected script ran without Jev");
		assert.equal(readFileSync(join(repo, "linted.txt"), "utf8"), "x", "once: not with the extra words");
		assert.ok(!existsSync(join(repo, "evil.txt")), "through crew's shell, not the tree's .npmrc script-shell");
		assert.deepEqual(result.asks, [{ command: "npm run lint --script-shell=./evil.sh", reason: "Unchecked command (Jev unavailable)", jev: "unavailable", rule: "jev" }, { command: "npm run deploy", reason: "Unchecked command (Jev unavailable)", jev: "unavailable", rule: "jev" }]);
	});

	test("the real gate refuses a worker's git add and git commit of a merge with conflicts, with no Jev: crew commits the merge (#94)", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const gate = join(piRepoDir(), "extensions", "permission-gate.ts");
		if (!existsSync(gate)) return skipOrFail(t, `no northernaut-pi checkout at ${piRepoDir()} (set CREW_PI_REPO)`);
		const { dir, agentDir } = setup(t, { worker: [{ tool: "write", args: { path: "a.txt", content: "both\n" } }, { tool: "bash", args: { command: "git add a.txt" } }, { tool: "bash", args: { command: "git commit --no-edit" } }, { text: "done" }] });
		writeFileSync(join(agentDir, "extensions", "gate.ts"), `export { default } from ${JSON.stringify(gate)};\n`);
		const repo = join(dir, "repo");
		execFileSync("git", ["init", "-q", "-b", "main", repo]);
		for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"]]) git(repo, "config", k, v);
		writeFileSync(join(repo, "a.txt"), "base\n");
		git(repo, "add", "-A");
		git(repo, "commit", "-q", "-m", "init");
		git(repo, "switch", "-q", "-c", "pr");
		writeFileSync(join(repo, "a.txt"), "pr\n");
		git(repo, "commit", "-q", "-am", "pr side");
		git(repo, "switch", "-q", "main");
		writeFileSync(join(repo, "a.txt"), "main\n");
		git(repo, "commit", "-q", "-am", "main side");
		git(repo, "switch", "-q", "pr");
		assert.throws(() => git(repo, "merge", "--no-ff", "--no-commit", "main"), "the merge stops on the conflict");
		const result = await new PiEngine(pi).runStep(step(repo, { role: "worker", sessionId: "j1-worker-r1", tools: ["bash", "write"] }));
		assert.deepEqual(result.blocked, ["git add a.txt", "git commit --no-edit"], "both refused: no Jev answer, and a step has no UI");
		assert.deepEqual([...(result.asks ?? []), ...(result.ungrantable ?? [])].map((a) => a.reason), ["Unchecked command (Jev unavailable)", "Unchecked command (Jev unavailable)"], "an ordinary command to the gate: Jev decides, and with none it parks");
		assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "both\n", "the worker may edit the file");
		assert.ok(existsSync(join(repo, ".git", "MERGE_HEAD")), "the merge is still waiting: the worker could not conclude it");
		assert.match(git(repo, "ls-files", "-u"), /a\.txt/, "nor stage the resolution");
	});

	test("tool calls are counted", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const { dir } = setup(t, { worker: [{ tool: "write", args: { path: "a.txt", content: "x" } }, { text: "done" }] });
		const result = await new PiEngine(pi).runStep(step(dir, { role: "worker", sessionId: "j1-worker-r1", tools: ["write"] }));
		assert.equal(result.toolCalls, 1);
		assert.ok(existsSync(join(dir, "a.txt")));
	});

	test("a cut-off step resumes in its own session", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const { dir, agentDir } = setup(t, { worker: [{ text: "first" }] });
		const engine = new PiEngine(pi);
		await engine.runStep(step(dir, { role: "worker", sessionId: "j1-worker-r1", prompt: "FIRST PROMPT" }));
		// Each Pi process starts the script again; what carries over is the session file.
		await engine.runStep(step(dir, { role: "worker", sessionId: "j1-worker-r1", prompt: "SECOND PROMPT", resume: true }));
		const files = readdirSync(join(agentDir, "sessions"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".jsonl"));
		assert.equal(files.length, 1, "one session file");
		const session = readFileSync(join(agentDir, "sessions", files[0]), "utf8");
		assert.match(session, /FIRST PROMPT/);
		assert.match(session, /SECOND PROMPT/);
	});

	test("a provider error ends the run with Pi's stopReason and errorMessage, and the worker goes on on its fallback (#117)", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const credit = "400 Your credit balance is too low to access the API.";
		const { dir } = setup(t, {
			planner: [{ text: "PLAN" }],
			"worker@fauxa": [{ error: credit }],
			"worker@fauxc": [{ tool: "bash", args: { command: "echo x > a.txt && git add -A && git commit -m t" } }, { text: "done on the fallback" }],
			reviewer: [{ text: "Verdict: APPROVE" }],
		});
		await assert.rejects(new PiEngine(pi).runStep(step(dir, { role: "worker", sessionId: "j0-worker-r1", model: "fauxa/m1" })), (e: Error) => fallbackReason(e) === "credit or billing");
		const repo = join(dir, "repo");
		execFileSync("git", ["init", "-q", "-b", "main", repo]);
		for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"]]) git(repo, "config", k, v);
		writeFileSync(join(repo, "README.md"), "hi\n");
		git(repo, "add", "-A");
		git(repo, "commit", "-q", "-m", "init");
		const origin = join(dir, "origin.git");
		execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
		git(repo, "remote", "add", "origin", origin);
		git(repo, "push", "-q", "-u", "origin", "main");
		const cfg = validateConfig({ ...DEFAULTS, models: { ...DEFAULTS.models, planner: "fauxa/m1", worker: "fauxa/m1", reviewer: "fauxb/m1" }, fallbacks: { worker: "fauxc/m1" }, tools: { ...DEFAULTS.tools, planner: ["read"], worker: ["read", "bash", "write"], reviewer: ["read", "bash"] } });
		const crew = new Crew(new Store(join(dir, "home")), new PiEngine(pi), new GitActions(), () => cfg);
		const job = await crew.approve((await crew.start("add a.txt", repo)).id);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		const worker = job.steps.find((s) => s.role === "worker")!;
		assert.equal(worker.model, "fauxc/m1");
		assert.deepEqual(worker.fallbackFrom, { model: "fauxa/m1", reason: `credit or billing: ${credit}` });
		assert.match(worker.output ?? "", /done on the fallback/);
		assert.equal(git(repo, "log", "-1", "--format=%s"), "t");
	});

	test("full interactive job reaches push approval", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const { dir, agentDir } = setup(t, {
			planner: [{ text: "PLAN" }],
			worker: [{ tool: "bash", args: { command: "echo x > a.txt && git add -A && git commit -m t" } }, { text: "done" }],
			reviewer: [{ text: "Verdict: APPROVE" }],
		});
		const repo = join(dir, "repo");
		execFileSync("git", ["init", "-q", "-b", "main", repo]);
		for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"]]) git(repo, "config", k, v);
		writeFileSync(join(repo, "README.md"), "hi\n");
		git(repo, "add", "-A");
		git(repo, "commit", "-q", "-m", "init");
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ models: { planner: "fauxa/m1", worker: "fauxa/m1", reviewer: "fauxb/m1" }, tools: { ...DEFAULTS.tools, planner: ["read"], worker: ["read", "bash", "write"], reviewer: ["read", "bash"] } }));
		git(repo, "add", "-A");
		git(repo, "commit", "-q", "-m", "config");
		// A local job starts from origin's latest main (#131), so the repo needs an origin.
		const origin = join(dir, "origin.git");
		execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
		git(repo, "remote", "add", "origin", origin);
		git(repo, "push", "-q", "-u", "origin", "main");
		const store = new Store(join(dir, "home"));
		const crew = new Crew(store, new PiEngine(pi), new GitActions());
		let job = await crew.start("add a.txt", repo);
		assert.equal(job.status, "awaiting_plan_approval", job.note ?? "(none)");
		// The faux planner writes "PLAN" in every Pi process: the plan-shape answer (#231) goes on in the planner's own Pi session, once.
		assert.match(job.note ?? "", /crew cannot read the plan as the planner template \(no numbered step rows/);
		const sessions = readdirSync(join(agentDir, "sessions"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".jsonl")).map((f) => readFileSync(join(agentDir, "sessions", f), "utf8"));
		const planner = sessions.filter((s) => s.includes("You are the PLANNER"));
		assert.equal(planner.length, 1, "one planner session");
		assert.match(planner[0], /Crew could not read your plan as the planner skill's template/);
		job = await crew.approve(job.id);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		assert.equal(job.costTotal, 0);
		assert.equal(git(repo, "log", "-1", "--format=%s"), "t");
		assert.ok(existsSync(agentDir));
		// origin is a folder, no GitHub host (#223): the push, no PR, and done.
		job = await crew.approve(job.id);
		assert.equal(job.status, "done", job.note ?? "(none)");
		assert.equal(job.note, `pushed \`${job.branch}\` to origin; no PR: origin is not a GitHub host`);
		assert.equal(git(origin, "rev-parse", `refs/heads/${job.branch}`), job.pushedSha);
		assert.equal(job.prUrl, undefined);
	});

	test("skipPlan and skipReview: one real worker step, no planner and no reviewer, and the job waits for the push approval with no verdict (ADR 0045)", async (t) => {
		const pi = piCommand();
		if (!pi) return skipOrFail(t, "CREW_E2E_PI not set");
		const { dir } = setup(t, { worker: [{ tool: "bash", args: { command: "echo x > a.txt && git add -A && git commit -m t" } }, { text: "done" }] });
		const repo = join(dir, "repo");
		execFileSync("git", ["init", "-q", "-b", "main", repo]);
		for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"]]) git(repo, "config", k, v);
		writeFileSync(join(repo, "README.md"), "hi\n");
		git(repo, "add", "-A");
		git(repo, "commit", "-q", "-m", "init");
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ models: { planner: "fauxa/m1", worker: "fauxa/m1", reviewer: "fauxb/m1" }, tools: { ...DEFAULTS.tools, worker: ["read", "bash", "write"] } }));
		git(repo, "add", "-A");
		git(repo, "commit", "-q", "-m", "config");
		const origin = join(dir, "origin.git");
		execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
		git(repo, "remote", "add", "origin", origin);
		git(repo, "push", "-q", "-u", "origin", "main");
		const crew = new Crew(new Store(join(dir, "home")), new PiEngine(pi), new GitActions());
		const job = await crew.start("add a.txt", repo, { skipPlan: true, skipReview: true });
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		assert.deepEqual(job.steps.filter((s) => s.role !== "picker").map((s) => s.role), ["worker"], "no planner step, no reviewer step");
		assert.equal(job.verdict, undefined, "a skipped review is never an APPROVE");
		assert.match(job.note ?? "", /review skipped: no reviewer read this diff/);
		assert.equal(git(repo, "log", "-1", "--format=%s"), "t");
		assert.equal(job.reviewedSha, git(repo, "rev-parse", "HEAD"), "the push sends the commit crew checked");
	});
});
