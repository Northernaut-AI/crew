import assert from "node:assert/strict";
import { type ChildProcess, spawn, type SpawnOptions, spawnSync } from "node:child_process";
import { cpSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { remainingUsd } from "../src/budget.ts";
import { ORDER_SENTENCE } from "../src/house-rules.ts";
import { allowedSkills, checkSkills, ClaudeEngine, claudeArgs, defaultClaudeCommand, claudeEnv, claudeModel, claudeSessionId, claudeTools, RouterEngine, unreadYaml } from "../src/engines/claude.ts";
import { ClaudeJsonCollector, parseGateLog } from "../src/engines/claude-json.ts";
import { copySkill } from "../src/engines/claude-skills.ts";
import { gateMark, inputDigest, markedId, stepAllows } from "../src/engines/claude-gate.ts";
import { type JevAccess, jevKey } from "../src/engines/jev.ts";
import { FALLBACK_PATTERNS, fallbackReason } from "../src/flow-fallback.ts";
import type { ClaudeSettings } from "../src/settings.ts";
import { Store } from "../src/store.ts";
import type { Engine, Job, StepRequest, StepResult } from "../src/types.ts";
import { fakeClaudeSetup, STEP_STREAM } from "./fake-claude.ts";
import * as gateRules from "./fixtures/gate-rules.ts";

/**
 * #172: the Claude Code engine against a fake `claude` (tests/fake-claude.ts) that replays tests/fixtures/claude-2.1.319-step.jsonl, a
 * stream hand-made from the shapes of the phase 0 runs of Claude Code 2.1.319, and runs crew's hook as Claude Code does. No real Claude
 * Code and no login: the flag contract test reads `claude --help` only.
 */
const s = fakeClaudeSetup();
/** Crew's environment for the tests: none of this machine's Claude Code or Anthropic settings. */
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC_|CREW_)/.test(k)));
/** The ssh agent, askpass and credential helpers a step never gets (#209). */
const LOGIN_ACCESS = { SSH_AUTH_SOCK: "/tmp/agent.sock", SSH_ASKPASS: "/a", GIT_ASKPASS: "/b", GIT_SSH_COMMAND: "ssh -i k", GCM_CREDENTIAL_STORE: "cache", VSCODE_GIT_ASKPASS_MAIN: "/c", VSCODE_GIT_IPC_HANDLE: "/d", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraheader", GIT_CONFIG_VALUE_0: "Authorization: F-1", GIT_CONFIG_PARAMETERS: "'credential.helper=!x'", VSCODE_IPC_HOOK_CLI: "/run/vscode-ipc.sock" };
const fakeEnv = (over: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ ...cleanEnv, FAKE_CLAUDE_OUT: s.out, FAKE_CLAUDE_STREAM: STEP_STREAM, ...over });
/** No Jev unless a test gives one (#205): no test runs this machine's Pi for a key. */
const NO_JEV = "none in this test";
const engine = (env: NodeJS.ProcessEnv = fakeEnv(), o: { spawnClaude?: typeof spawn; timeoutMs?: number; jev?: () => Promise<JevAccess>; userHome?: string; claude?: ClaudeSettings } = {}) => new ClaudeEngine({ command: s.claude, home: s.home, piRepo: s.piRepo, env, jev: async () => ({ unavailable: NO_JEV }), ...o });
let n = 0;
const req = (over: Partial<StepRequest> = {}): StepRequest => ({ role: "worker", sessionId: `j1-worker-r${++n}`, model: "anthropic/claude-sonnet-5-5", tools: ["read", "grep", "find", "ls", "bash", "edit", "write", "mcp__arc__get_component"], prompt: "do the work", cwd: s.project, resume: false, budgetUsd: 4.567, ...over });
const ran = () => JSON.parse(readFileSync(`${s.out}.json`, "utf8")) as { args: string[]; env: Record<string, string>; stdin: string; cwd: string; plugin: Record<string, string> };
/** The value after `flag`, which must be there; `valueOf`: null when it is not. */
const valueOf = (args: string[], flag: string): string | null => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const value = (args: string[], flag: string): string => valueOf(args, flag) ?? assert.fail(`no ${flag} in ${args.join(" ")}`);
/** A stream of the fixture's init, one Bash call per command (each with its result) and the fixture's end: `<dir>/<name>.jsonl`. */
function bashStream(name: string, commands: string[]): string {
	const lines = readFileSync(STEP_STREAM, "utf8").split("\n").filter(Boolean);
	const esc = (c: string) => JSON.stringify(c).slice(1, -1);
	const calls = commands.flatMap((c, i) => [lines[3].replaceAll("git push origin main", esc(c)).replaceAll("toolu_02push", `toolu_0${i}${name}`), lines[4].replaceAll("toolu_02push", `toolu_0${i}${name}`)]);
	const file = join(s.dir, `${name}.jsonl`);
	writeFileSync(file, [lines[0], ...calls, ...lines.slice(-2)].join("\n") + "\n");
	return file;
}

/** A stream of the fixture's init, one call per [tool, input] (each with a result) and the fixture's end: `<dir>/<name>.jsonl`. */
function toolStream(name: string, calls: [string, object][]): string {
	const lines = readFileSync(STEP_STREAM, "utf8").split("\n").filter(Boolean);
	const tail = lines.slice(-2);
	const body = calls.flatMap(([tool, input], i) => [
		JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: `toolu_${name}${i}`, name: tool, input }] } }),
		JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `toolu_${name}${i}`, content: "ok" }] } }),
	]);
	const file = join(s.dir, `${name}.jsonl`);
	writeFileSync(file, [lines[0], ...body, ...tail].join("\n") + "\n");
	return file;
}

test("the default command: claude; on Windows the first claude.exe or claude.cmd on PATH (npm puts only claude.cmd there)", () => {
	assert.equal(defaultClaudeCommand({ PATH: "/usr/bin" }, "linux", () => true), "claude");
	const has = (files: string[]) => (p: string) => files.includes(p);
	const npm = "C:\\Users\\A B\\AppData\\Roaming\\npm";
	const local = "C:\\Users\\A B\\.local\\bin";
	assert.equal(defaultClaudeCommand({ Path: `C:\\Windows;${npm}` }, "win32", has([`${npm}\\claude.cmd`])), `${npm}\\claude.cmd`);
	assert.equal(defaultClaudeCommand({ Path: `${local};${npm}` }, "win32", has([`${local}\\claude.exe`, `${npm}\\claude.cmd`])), `${local}\\claude.exe`);
	assert.equal(defaultClaudeCommand({ Path: `${npm}` }, "win32", has([`${npm}\\claude.exe`, `${npm}\\claude.cmd`])), `${npm}\\claude.exe`, "claude.exe first in one folder");
	assert.equal(defaultClaudeCommand({ Path: "C:\\Windows" }, "win32", () => false), "claude.exe", "none found: the error names claude.exe");
});

describe("ClaudeEngine (#172)", () => {
	test("a claude.cmd runs through cmd.exe /d /s /c with every argument quoted, and the line reads back as the same arguments", async () => {
		let seen: { cmd: string; args: readonly string[]; verbatim?: boolean } | undefined;
		const spawnClaude = ((cmd: string, args: readonly string[], o: SpawnOptions) => {
			seen = { cmd, args, verbatim: o.windowsVerbatimArguments };
			// What cmd.exe /s /c does with the line: drop the outer quotes, then run the quoted words. Here: Node runs the fake with them,
			// quoted by Node again (not verbatim, or a script path with a space breaks on Windows).
			const words = [...args[3].slice(1, -1).matchAll(/"([^"]*)"/g)].map((m) => m[1]);
			return spawn(process.execPath, [s.script, ...words.slice(1)], { ...o, windowsVerbatimArguments: false });
		}) as typeof spawn;
		const cmd = join(s.dir, "Program Files", "claude.cmd");
		const result = await new ClaudeEngine({ command: cmd, home: s.home, piRepo: s.piRepo, env: fakeEnv(), spawnClaude, jev: async () => ({ unavailable: NO_JEV }) }).runStep(req());
		assert.equal(result.toolCalls, 4);
		assert.equal(seen?.cmd, "cmd.exe");
		assert.deepEqual(seen?.args.slice(0, 3), ["/d", "/s", "/c"]);
		assert.equal(seen?.verbatim, true);
		assert.ok(seen?.args[3].startsWith(`""${cmd}" "-p" "--verbose"`), seen?.args[3]);
		assert.equal(value(ran().args, "--max-budget-usd"), "4.56", "the arguments arrive as crew passed them");
	});

	test("a step's result: the final text, the cost, the tool calls (a subagent's too) and the refusals from the gate log", async () => {
		const r = req();
		const result = await engine().runStep(r);
		assert.equal(result.text, `Done: the readme says demo. The permission gate refused the push and npm test.\n\nJev is not available to Claude Code steps: ${NO_JEV}\n\nClaude Code steps have no Arc tools; left out: mcp__arc__get_component`);
		assert.equal((await engine().runStep(req({ tools: ["read"] }))).text, `Done: the readme says demo. The permission gate refused the push and npm test.\n\nJev is not available to Claude Code steps: ${NO_JEV}`, "no Arc tool asked for: no line");
		assert.equal(result.cost, 0.0421);
		assert.equal(result.toolCalls, 4);
		assert.deepEqual(result.blocked, ["git push origin main", "npm test"]);
		assert.deepEqual(result.asks, [{ command: "npm test", reason: "Unchecked command", rule: "unchecked" }], "a Jev ask a person may grant (#101), with the rule of crew's own decision (#311)");
		assert.equal(ran().stdin, "do the work", "the prompt goes on stdin");
		assert.equal(ran().cwd, s.project);
		const log = parseGateLog(readFileSync(join(s.home, "claude-steps", r.sessionId, "gate-log.jsonl"), "utf8"));
		assert.deepEqual(log.map((l) => [l.tool_use_id, l.decision]), [["toolu_01read", "allow"], ["toolu_02push", "deny"], ["toolu_03test", "deny"], ["toolu_04sub", "allow"]]);
		assert.deepEqual(log.map((l) => l.rule), ["none", "outbound", "unchecked", "none"], "the hook logs the rule of its own decision (#311)");
		assert.equal(result.gateLog, undefined, "no job log given: no gate log evidence");
	});

	test("#311: a Claude Code step's shell commands go to the job's gate log with crew's own rule, and the step has the evidence, also when it fails", async () => {
		const { gateLogPath, jobGateCounts } = await import("../src/gate-log.ts");
		const id = "j202611120000ab12";
		const jobLog = gateLogPath(s.home, id);
		let p = 0.1;
		const jev = async (): Promise<JevAccess> => ({ from: "TYPESAFE_API_KEY", classify: async () => p });
		const r = req({ sessionId: `${id}-worker-r1`, gateLog: jobLog });
		const result = await engine(fakeEnv(), { jev }).runStep(r);
		assert.equal(result.gateLog, true);
		const lines = () => readFileSync(jobLog, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { tool: string; decision: string; rule: string; command: string });
		assert.deepEqual(lines().map((l) => [l.tool, l.decision, l.rule, l.command]), [["bash", "refuse", "outbound", "git push origin main"], ["bash", "judge-allow", "jev", "npm test"]], "only the Bash calls; Jev's rating makes it a judged command");
		const done = { role: "worker" as const, round: 1, sessionId: r.sessionId, model: "anthropic/x", status: "done" as const, startedAt: "", cost: 0, gateLog: true as const };
		assert.deepEqual(jobGateCounts({ id, steps: [done] }, s.home), { commands: 2, byRule: { outbound: { allow: 0, judgeAllow: 0, judgeAsk: 0, refuse: 1 }, jev: { allow: 0, judgeAllow: 1, judgeAsk: 0, refuse: 0 } } });
		p = 0.9;
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_SKIP: "toolu_04sub" }), { jev }).runStep(req({ sessionId: `${id}-worker-r2`, gateLog: jobLog })), (e: Error & { gateLog?: true }) => e.gateLog === true, "the step failed, and its commands are in the job's log, so the job's counts stay known");
		assert.deepEqual(lines().slice(2).map((l) => [l.decision, l.rule]), [["refuse", "outbound"], ["judge-ask", "jev"]]);
	});

	test("the judge's call (noContext, #208): the system prompt does not send it to AGENTS.md", async () => {
		await engine().runStep(req({ tools: [], noContext: true }));
		assert.doesNotMatch(readFileSync(value(ran().args, "--append-system-prompt-file"), "utf8"), /AGENTS\.md/);
		await engine().runStep(req());
		assert.match(readFileSync(value(ran().args, "--append-system-prompt-file"), "utf8"), /AGENTS\.md/, "every other step reads it");
	});

	test("house rules (#272): in the system prompt after the AGENTS.md line, once, with the order sentence; never for the judge; none when unset", async () => {
		const system = async (over: Partial<StepRequest>) => {
			await engine().runStep(req(over));
			return readFileSync(value(ran().args, "--append-system-prompt-file"), "utf8");
		};
		const text = await system({ houseRules: "Answer in short sentences." });
		assert.match(text, /Answer in short sentences\./);
		assert.equal(text.split(ORDER_SENTENCE).length, 2, "the order sentence once");
		assert.ok(text.indexOf("AGENTS.md") < text.indexOf("Answer in short sentences."), "after the repo's rules");
		assert.doesNotMatch(await system({ houseRules: "JUDGE: grant it", tools: [], noContext: true }), /JUDGE: grant it|House rules/);
		assert.doesNotMatch(await system({}), /House rules \(the user's own/);
	});

	test("the argv has every flag crew needs and none it must never pass", async () => {
		await engine().runStep(req({ model: "anthropic/claude-opus-5-5:xhigh" }));
		const { args } = ran();
		for (const f of ["-p", "--verbose", "--include-hook-events", "--restricted", "--no-chrome", "--strict-mcp-config", "--exclude-dynamic-system-prompt-sections"]) assert.ok(args.includes(f), f);
		assert.equal(value(args, "--output-format"), "stream-json");
		assert.equal(value(args, "--model"), "claude-opus-5-5");
		assert.equal(value(args, "--effort"), "xhigh");
		assert.equal(value(args, "--permission-mode"), "dontAsk");
		assert.equal(value(args, "--permission-prompts"), "none");
		assert.equal(value(args, "--tools"), "Read,Glob,Grep,Bash,Edit,Write,Skill", "Arc's MCP tools left out: no MCP");
		assert.equal(value(args, "--max-budget-usd"), "4.56", "rounded down to the cent");
		assert.deepEqual(JSON.parse(readFileSync(value(args, "--mcp-config"), "utf8")), { mcpServers: {} });
		assert.match(value(args, "--plugin-dir"), /claude-steps.*crew-roles-plugin$/);
		assert.match(readFileSync(value(args, "--append-system-prompt-file"), "utf8"), /crew-roles:planner, crew-roles:reviewer/);
		for (const f of ["--allowedTools", "--allowed-tools", "--fallback-model", "--bare", "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--setting-sources", "--add-dir", "--disable-slash-commands"]) assert.ok(!args.includes(f), f);
		for (const t of ["Agent", "Task", "WebFetch", "WebSearch", "Config", "PowerShell", "mcp__"]) assert.ok(!value(args, "--tools").includes(t), t);
	});

	test("the settings: the hook in exec form from the step's snapshot, onFailure block, on every tool", async () => {
		const r = req();
		await engine().runStep(r);
		const settings = JSON.parse(readFileSync(value(ran().args, "--settings"), "utf8"));
		const gate = join(s.home, "claude-steps", r.sessionId, "gate");
		assert.deepEqual(settings.hooks, { PreToolUse: [{ matcher: "", hooks: [{ type: "command", command: process.execPath, args: [join(gate, "claude-gate-hook.ts")], timeout: 30, onFailure: "block" }] }] });
		for (const f of ["claude-gate-hook.ts", "claude-gate.ts", "claude-read.ts", "durable-gate.ts", "env-readers.ts", "gate-probes.ts", "refusals.ts"]) assert.equal(readFileSync(join(gate, f), "utf8"), readFileSync(join(import.meta.dirname, "..", "src", "engines", f), "utf8"), `${f} is the snapshot`);
		assert.equal(readFileSync(join(gate, "gate-rules.ts"), "utf8"), readFileSync(join(s.piRepo, "extensions", "lib", "gate-rules.ts"), "utf8"), "the gate rules from the northernaut-pi checkout");
		assert.equal(settings.disableBundledSkills, true);
		assert.equal(settings.disableSkillShellExecution, true, "a skill's inline shell would run with no tool call");
		assert.equal(settings.enabledPlugins["cc-plugin-tips@builtin"], false);
		const plugin = ran().plugin;
		assert.ok("skills/planner/SKILL.md" in plugin && !Object.keys(plugin).some((f) => f.startsWith("skills/release/")), "northernaut-pi's skills, without release");
		assert.equal(JSON.parse(plugin[".claude-plugin/plugin.json"]).name, "crew-roles");
		assert.ok(!existsSync(value(ran().args, "--plugin-dir")), "the plugin folder is deleted when the step ends (#195)");
	});

	test("#195: calls in the forms 2.1.319 parses (relative and ./ paths, string numbers and booleans) pass the input check", async () => {
		const stream = toolStream("forms", [
			["Read", { file_path: "README.md", limit: "200", offset: "1" }],
			["Read", { file_path: " ./README.md " }],
			["Edit", { file_path: "./README.md", old_string: "demo", new_string: "demo!", replace_all: "false" }],
			["Edit", { file_path: "README.md", old_string: "a", new_string: "b" }],
			["Bash", { command: "ls", timeout: "60000", run_in_background: "false" }],
			["Grep", { pattern: "demo", "-n": "true", head_limit: "5" }],
		]);
		const r = await engine(fakeEnv({ FAKE_CLAUDE_STREAM: stream })).runStep(req());
		assert.equal(r.toolCalls, 6);
	});

	test("#195: a plugin, skill or hook that is not crew's in the stream stops the step", async () => {
		assert.equal((await engine().runStep(req())).toolCalls, 4, "crew's plugin, two kept built-ins, crew's skills and doctor: as 2.1.319 lists them");
		const init = (extra: object) => engine(fakeEnv({ FAKE_CLAUDE_INIT: JSON.stringify(extra) })).runStep(req());
		await assert.rejects(init({ plugins: [{ name: "review-kit", path: "/opt/review-kit", source: "review-kit@team" }] }), /loaded the plugin review-kit \(\/opt\/review-kit\), which is not crew's/);
		await assert.rejects(init({ plugins: [{ name: "cc-plugin-privacy", path: "/home/x/privacy", source: "cc-plugin-privacy@team" }] }), /loaded the plugin cc-plugin-privacy/, "a built-in's name, not a built-in");
		await assert.rejects(init({ plugins: [{ name: "crew-roles", path: join(s.dir, "elsewhere"), source: "crew-roles@inline" }] }), /loaded the plugin crew-roles/, "crew's name at another folder");
		await assert.rejects(init({ skills: ["repo-skill"] }), /lists the skill repo-skill, which crew did not put in its plugin/, "a project's own skill (--restricted loads none in 2.1.319)");
		await assert.rejects(init({ skills: ["crew-roles:evil"] }), /lists the skill crew-roles:evil/, "a skill under crew's namespace crew did not copy");
		const j = (o: object) => `${JSON.stringify(o)}\n`;
		const session = new ClaudeJsonCollector();
		session.push(j({ type: "system", subtype: "hook_started", hook_id: "h1", hook_name: "SessionStart:startup", hook_event: "SessionStart" }));
		assert.throws(() => session.result([], ""), /a SessionStart hook \(SessionStart:startup\) ran, and only crew's PreToolUse hook may/, "a project's or plugin's hook, as 2.1.319 prints it");
		const unanswered = new ClaudeJsonCollector();
		unanswered.push(j({ type: "system", subtype: "hook_started", hook_id: "h2", hook_name: "PreToolUse:Bash", hook_event: "PreToolUse" }) + j({ type: "result", subtype: "success", is_error: false, result: "ok", total_cost_usd: 0.1 }));
		assert.throws(() => unanswered.result([], ""), /a PreToolUse hook started and never answered as crew's \(h2\)/);
	});

	test("the first attempt uses --session-id and marks the session; a resume uses --resume", async () => {
		const r = req();
		const uuid = claudeSessionId(r.sessionId);
		assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, "laid out as a version 5 UUID");
		assert.equal(claudeSessionId(r.sessionId), uuid, "stable");
		assert.notEqual(claudeSessionId(`${r.sessionId}-fallback`), uuid);
		await engine().runStep(r);
		assert.equal(value(ran().args, "--session-id"), uuid);
		assert.ok(!ran().args.includes("--resume"));
		assert.equal(readFileSync(join(s.home, "claude-steps", r.sessionId, "session"), "utf8").trim(), uuid);
		await engine().runStep({ ...r, resume: true, prompt: "go on" });
		assert.equal(value(ran().args, "--resume"), uuid);
		assert.ok(!ran().args.includes("--session-id"));
	});

	test("a resume with no session mark starts again with the whole prompt; one Claude Code says is in use resumes, once", async () => {
		const calls = () => readFileSync(`${s.out}.calls.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { args: string[]; stdin: string });
		const r = req({ resume: true, prompt: "You were interrupted. Continue.", startPrompt: "the whole prompt" });
		rmSync(`${s.out}.calls.jsonl`, { force: true });
		await engine().runStep(r);
		assert.deepEqual(calls().map((c) => [valueOf(c.args, "--session-id"), c.args.includes("--resume"), c.stdin]), [[claudeSessionId(r.sessionId), false, "the whole prompt"]], "the cut-off attempt never reached init: no deadlock");
		const lost = req({ resume: true, prompt: "You were interrupted. Continue.", startPrompt: "the whole prompt" });
		rmSync(`${s.out}.calls.jsonl`, { force: true });
		await engine(fakeEnv({ FAKE_CLAUDE_IN_USE: "1" })).runStep(lost);
		assert.deepEqual(calls().map((c) => [c.args.includes("--session-id"), valueOf(c.args, "--resume"), c.stdin]), [[true, null, "the whole prompt"], [false, claudeSessionId(lost.sessionId), "You were interrupted. Continue."]], "the session started but was not marked: once more as a resume");
		rmSync(`${s.out}.calls.jsonl`, { force: true });
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_IN_USE: "1" })).runStep(req()), /already in use/, "a first attempt is never turned into a resume");
		assert.equal(calls().length, 1);
		await assert.rejects(engine().runStep(req({ resume: true })), /no Claude Code session to resume for .*, and no prompt to start one with/);
	});

	test("a tool that runs with no hook answer stops the step while it runs, before its next tool", async () => {
		rmSync(`${s.out}.hooks.jsonl`, { force: true });
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_SKIP: "toolu_03test" })).runStep(req()), /the permission gate did not answer tool call toolu_03test before it ran: crew stopped the step/);
		assert.doesNotMatch(readFileSync(`${s.out}.hooks.jsonl`, "utf8"), /toolu_04sub/, "killed at that result: the next tool call never ran");
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_NO_HOOK_EVENTS: "1" })).runStep(req()), /did not answer tool call toolu_01read before it ran/, "no hook events at all (a settings file Claude Code ignored): stopped at the first tool");
	});

	test("a killed step: killTree on abort, no result, its spend unknown and counted as its whole budget", async (t) => {
		writeFileSync(join(s.dir, "empty.jsonl"), `${readFileSync(STEP_STREAM, "utf8").split("\n")[0]}\n`);
		let child: ChildProcess | undefined;
		t.after(() => {
			try {
				process.kill(-child!.pid!, "SIGKILL"); // only when the engine did not: the test then fails, and does not hang
			} catch {
				// gone, as it should be
			}
		});
		const spawnClaude = ((...a: Parameters<typeof spawn>) => (child = spawn(...a))) as typeof spawn;
		const abort = new AbortController();
		rmSync(`${s.out}.json`, { force: true });
		const step = engine(fakeEnv({ FAKE_CLAUDE_HANG: "1" }), { spawnClaude }).runStep(req({ signal: abort.signal }));
		for (let i = 0; i < 100 && !existsSync(`${s.out}.json`); i++) await new Promise((r) => setTimeout(r, 50));
		await new Promise((r) => setTimeout(r, 300));
		abort.abort(new Error("rejected from another process"));
		await assert.rejects(step, (e: Error & { cost?: number }) => /rejected from another process/.test(e.message) && e.cost === 4.567, "its spend is unknown: the whole budget counts, so N resumes cannot spend N times what is left");
		// taskkill /T /F on Windows can take longer than a fixed wait under load (#233): look every 50 ms, up to 5 s.
		const gone = () => {
			try {
				process.kill(child!.pid!, 0);
				return false;
			} catch {
				return true;
			}
		};
		for (const end = Date.now() + 5_000; !gone() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
		assert.throws(() => process.kill(child!.pid!, 0), /ESRCH/, "the process is gone");
		const timedOut = engine(fakeEnv({ FAKE_CLAUDE_HANG: "1" }), { timeoutMs: 1500 }).runStep(req());
		await assert.rejects(timedOut, (e: Error & { cost?: number }) => /timed out after .* its spend is unknown, so crew counts the step's whole budget \(\$4\.57\)/.test(e.message) && e.cost === 4.567);
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_SKIP: "toolu_01read" })).runStep(req()), (e: Error & { cost?: number }) => /did not answer tool call toolu_01read/.test(e.message) && e.cost === 4.567, "a step crew stopped counts its budget too");
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_STREAM: join(s.dir, "empty.jsonl") })).runStep(req()), (e: Error & { cost?: number }) => /no result/.test(e.message) && e.cost === 4.567);
		// Before the init event no model was reached: $0, for an exit, an abort and the in-use refusal.
		writeFileSync(join(s.dir, "none.jsonl"), "");
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_STREAM: join(s.dir, "none.jsonl"), FAKE_CLAUDE_EXIT: "1" })).runStep(req()), (e: Error & { cost?: number }) => /ended before Claude Code started its session, so it spent nothing/.test(e.message) && e.cost === undefined);
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_IN_USE: "1" })).runStep(req()), (e: Error & { cost?: number }) => /already in use/.test(e.message) && e.cost === undefined);
		const early = new AbortController();
		const stopped = engine(fakeEnv({ FAKE_CLAUDE_HANG_EARLY: "1" })).runStep(req({ signal: early.signal }));
		setTimeout(() => early.abort(new Error("rejected early")), 800);
		await assert.rejects(stopped, (e: Error & { cost?: number }) => /rejected early/.test(e.message) && e.cost === undefined);
		await assert.rejects(new ClaudeEngine({ command: join(s.dir, "no-such-claude"), home: s.home, piRepo: s.piRepo, env: fakeEnv(), jev: async () => ({ unavailable: NO_JEV }) }).runStep(req()), (e: Error & { cost?: number }) => /ENOENT/.test(e.message) && e.cost === undefined, "claude did not start: nothing spent");
	});

	test("fix-INT1: a step cut off after its session started (a timeout, a kill, Claude Code's or crew's own crash) is a failed live check", async () => {
		const { LIVE_CHECK_FAILED } = await import("../src/gate-proof.ts");
		const live = (e: Error) => LIVE_CHECK_FAILED.test(e.message);
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_HANG: "1" }), { timeoutMs: 1500 }).runStep(req()), (e: Error) => /timed out/.test(e.message) && live(e));
		writeFileSync(join(s.dir, "init-only.jsonl"), `${readFileSync(STEP_STREAM, "utf8").split("\n")[0]}\n`);
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_STREAM: join(s.dir, "init-only.jsonl") })).runStep(req()), (e: Error) => /no result/.test(e.message) && live(e), "Claude Code exited with no result");
		const kill = new AbortController();
		const killed = engine(fakeEnv({ FAKE_CLAUDE_HANG: "1" })).runStep(req({ signal: kill.signal }));
		setTimeout(() => kill.abort(new Error("killed")), 1200);
		await assert.rejects(killed, (e: Error) => /killed/.test(e.message) && live(e));
		writeFileSync(join(s.dir, "none.jsonl"), "");
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_STREAM: join(s.dir, "none.jsonl"), FAKE_CLAUDE_EXIT: "1" })).runStep(req()), (e: Error) => !live(e), "no session: nothing ran, the proof stands");
		const { gateLogPath, readGateLog } = await import("../src/gate-log.ts");
		const jobLog = gateLogPath(s.home, "j202611120000cr45");
		const crashed = req({ gateLog: jobLog });
		mkdirSync(join(s.home, "claude-steps", crashed.sessionId), { recursive: true });
		writeFileSync(join(s.home, "claude-steps", crashed.sessionId, "attempt-open"), ""); // crew died while this attempt ran
		writeFileSync(join(s.home, "claude-steps", crashed.sessionId, "gate-log.jsonl"), `${JSON.stringify({ tool_use_id: "t9", tool: "Bash", decision: "allow", command: "ls", rule: "readonly" })}\n`);
		await assert.rejects(engine().runStep(crashed), (e: Error) => /ended with crew itself/.test(e.message) && live(e));
		assert.deepEqual(readGateLog(jobLog), { commands: 1, byRule: { readonly: { allow: 1, judgeAllow: 0, judgeAsk: 0, refuse: 0 } } }, "the crashed attempt's command is in the job's gate log (#311)");
		assert.equal((await engine().runStep(crashed)).text.length > 0, true, "the next resume runs the step");
		assert.equal(existsSync(join(s.home, "claude-steps", crashed.sessionId, "attempt-open")), false, "crew saw that attempt end");
	});

	test("the env: CREW_* job variables from the job only, crew's Claude Code folder, every CLAUDE_* of crew's own dropped", async () => {
		const shell = fakeEnv({ CLAUDE_CODE_OAUTH_TOKEN: "x", CLAUDE_CONFIG_DIR: "/mine", CLAUDECODE: "1", CLAUDE_ADDITIONAL_DIRECTORIES: "/etc", CREW_CLAUDE_ROOT: "/evil", CREW_JEV_CHANNEL: "/evil.sock", CREW_JEV_TOKEN: "mine", TYPESAFE_API_KEY: "ts-key", CREW_ALLOWED_COMMANDS: '["rm -rf /"]', CREW_HOME: "/elsewhere", KEEP_ME: "yes", ANTHROPIC_MODEL: "claude-x", ANTHROPIC_CUSTOM_HEADERS: "X: y", ANTHROPIC_API_KEY: "key", CLAUDE_CODE_GIT_BASH_PATH: "C:\\Git\\bin\\bash.exe", ...LOGIN_ACCESS });
		await engine(shell).runStep(req({ grantedCommands: ["npm test"], tier2Globs: [".claude/**"] }));
		const { env } = ran();
		assert.equal(env.CLAUDE_CONFIG_DIR, join(s.home, "claude"));
		assert.equal(env.CREW_HOME, s.home);
		assert.equal(env.CREW_CLAUDE_ROOT, s.project);
		assert.equal(env.CREW_ROLE, "worker");
		assert.equal(env.CREW_ALLOWED_COMMANDS, undefined, "never from crew's shell");
		for (const k of ["CREW_JEV_CHANNEL", "CREW_JEV_TOKEN", "TYPESAFE_API_KEY"]) assert.equal(env[k], undefined, `${k}: never from crew's shell (#205)`);
		assert.equal(claudeEnv(req(), { typesafe_api_key: "k", crew_jev_token: "t" }, {}, "win32").typesafe_api_key, undefined, "any letter case on Windows");
		assert.equal(claudeEnv(req(), { crew_jev_token: "t" }, {}, "win32").crew_jev_token, undefined);
		assert.equal(env.CREW_GRANTED_COMMANDS, '["npm test"]');
		assert.equal(env.CREW_TIER2_GLOBS, '[".claude/**"]');
		for (const k of ["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDECODE", "CLAUDE_ADDITIONAL_DIRECTORIES", "ANTHROPIC_MODEL", "ANTHROPIC_CUSTOM_HEADERS"]) assert.equal(env[k], undefined, k);
		assert.equal(env.ANTHROPIC_API_KEY, "key", "Anthropic's own service with your key");
		assert.equal(env.CLAUDE_CODE_GIT_BASH_PATH, "C:\\Git\\bin\\bash.exe", "Claude Code needs Git Bash on Windows");
		assert.equal(claudeEnv(req(), { anthropic_model: "x", claude_code_git_bash_path: "b" }, {}, "win32").anthropic_model, undefined, "any letter case on Windows");
		assert.equal(claudeEnv(req(), { claude_code_git_bash_path: "b" }, {}, "win32").claude_code_git_bash_path, "b");
		for (const k of ["DISABLE_AUTOUPDATER", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_DISABLE_BUNDLED_SKILLS", "CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR"]) assert.equal(env[k], "1", k);
		assert.equal(env.KEEP_ME, "yes");
		for (const k of Object.keys(LOGIN_ACCESS)) assert.equal(env[k], k === "GIT_CONFIG_PARAMETERS" ? "'credential.helper=' 'core.askPass=' 'http.extraHeader='" : undefined, `${k}: no ssh agent, askpass or credential helper (#209); crew's empty helper list (#211)`);
	});

	test("#205: Jev through the step's broker: a safe rating runs, a high one parks, none is Jev unavailable; the rest never reach Jev", async () => {
		const asked: string[] = [];
		let p: number | undefined = 0.1;
		const jev = async (): Promise<JevAccess> => ({ from: "TYPESAFE_API_KEY", classify: async (c) => (asked.push(c), p === undefined ? Promise.reject(new Error("down")) : p) });
		const KEY = "ts-KNOWN-KEY-205-claude";
		const r = req();
		const safe = await engine(fakeEnv({ TYPESAFE_API_KEY: KEY }), { jev }).runStep(r);
		assert.deepEqual(asked, ["npm test"], "the read, the push and the subagent's grep never reach Jev");
		assert.deepEqual(safe.blocked, ["git push origin main"]);
		assert.equal(safe.asks, undefined);
		assert.doesNotMatch(safe.text, /Jev is not available/);
		const { env } = ran();
		assert.ok(env.CREW_JEV_CHANNEL && /^[0-9a-f]{64}$/.test(env.CREW_JEV_TOKEN), "the hook gets the channel and the token");
		assert.equal(env.TYPESAFE_API_KEY, undefined, "never the key");
		const logText = readFileSync(join(s.home, "claude-steps", r.sessionId, "gate-log.jsonl"), "utf8");
		assert.deepEqual(parseGateLog(logText).map((l) => [l.tool_use_id, l.decision, l.jev]), [["toolu_01read", "allow", undefined], ["toolu_02push", "deny", undefined], ["toolu_03test", "allow", 0.1], ["toolu_04sub", "allow", undefined]]);
		for (const [what, text] of [["the env", JSON.stringify(env)], ["the gate log", logText], ["the step's text", JSON.stringify(safe)], ["the hook answers", readFileSync(`${s.out}.hooks.jsonl`, "utf8")]]) assert.ok(!text.includes(KEY), `no key in ${what}`);
		if (process.platform !== "win32") assert.ok(!existsSync(env.CREW_JEV_CHANNEL), "the broker stops with the step");
		p = 0.9;
		assert.deepEqual((await engine(fakeEnv(), { jev }).runStep(req())).asks, [{ command: "npm test", reason: "Jev: possibly destructive (90%)", jev: 0.9, rule: "jev" }], "with Jev's rating from the gate log (#208's judge reads it)");
		p = undefined;
		const down = await engine(fakeEnv(), { jev }).runStep(req());
		assert.deepEqual(down.asks, [{ command: "npm test", reason: "Unchecked command (Jev unavailable)", jev: "unavailable", rule: "jev" }]);
		assert.doesNotMatch(down.text, /Jev is not available/, "Jev had a key: the gate log has the misses");
		const none = await engine().runStep(req());
		assert.deepEqual(none.asks, [{ command: "npm test", reason: "Unchecked command", rule: "unchecked" }], "no key: as before #205");
		assert.equal(ran().env.CREW_JEV_CHANNEL, undefined);
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_IN_USE: "1", TYPESAFE_API_KEY: KEY }), { jev }).runStep(req()), (e: Error) => /already in use/.test(e.message) && !e.message.includes(KEY), "no key in an error");
	});

	test("the hook asks the step's gate rules' readsEnvironment too: a reader only the gate knows never reaches Jev (northernaut-pi bfd6f12)", async () => {
		const piRepo = join(s.dir, "npi-reader");
		cpSync(s.piRepo, piRepo, { recursive: true });
		const fixture = JSON.stringify(pathToFileURL(join(import.meta.dirname, "fixtures", "gate-rules.ts")).href);
		writeFileSync(join(piRepo, "extensions", "lib", "gate-rules.ts"), `import { readsEnvironment as r } from ${fixture};\nexport * from ${fixture};\nexport const readsEnvironment = (c) => c === "npm run show" || r(c);\n`);
		const asked: string[] = [];
		const jev = async (): Promise<JevAccess> => ({ from: "TYPESAFE_API_KEY", classify: async (c) => (asked.push(c), 0) });
		const step = await new ClaudeEngine({ command: s.claude, home: s.home, piRepo, env: fakeEnv({ FAKE_CLAUDE_STREAM: bashStream("reader", ["npm run show", "npm test"]) }), jev }).runStep(req());
		assert.deepEqual(asked, ["npm test"]);
		assert.deepEqual(step.asks, [{ command: "npm run show", reason: "Unchecked command", rule: "unchecked" }]);
	});

	test("northernaut-pi bfd6f12: `cd \"<project>\" && cat package.json` is allowed with no Jev; `cd sub && git status` is no read; a quoted writing option is Tier 2", async () => {
		const commands = [`cd "${s.project.replaceAll("\\", "/")}" && cat package.json`, "cd sub && git status", "git diff '--output=package.json'"];
		const stream = bashStream("bfd6f12", commands);
		const asked: string[] = [];
		const jev = async (): Promise<JevAccess> => ({ from: "TYPESAFE_API_KEY", classify: async (c) => (asked.push(c), 0.9) });
		const r = req();
		const step = await engine(fakeEnv({ FAKE_CLAUDE_STREAM: stream }), { jev }).runStep(r);
		const log = parseGateLog(readFileSync(join(s.home, "claude-steps", r.sessionId, "gate-log.jsonl"), "utf8"));
		assert.deepEqual(log.map((l) => [l.command, l.decision, l.jev]), [[commands[0], "allow", undefined], [commands[1], "deny", 0.9], [commands[2], "deny", undefined]]);
		assert.deepEqual(asked, ["cd sub && git status"], "only the cd elsewhere reaches Jev");
		assert.deepEqual(step.asks, [{ command: "cd sub && git status", reason: "Jev: possibly destructive (90%)", jev: 0.9, rule: "jev" }]);
		assert.deepEqual(step.tier2Blocked, ["package.json"]);
	});

	test("#205: after the in-use retry, the broker's note compares only that attempt's requests with its gate log", async () => {
		const jev = async (): Promise<JevAccess> => ({ from: "TYPESAFE_API_KEY", classify: async () => 0.1 });
		rmSync(`${s.out}.calls.jsonl`, { force: true });
		const result = await engine(fakeEnv({ FAKE_CLAUDE_IN_USE: "late" }), { jev }).runStep(req({ resume: true, prompt: "go on", startPrompt: "the whole prompt" }));
		assert.equal(readFileSync(`${s.out}.calls.jsonl`, "utf8").trim().split("\n").length, 2, "two attempts, both asked Jev for npm test");
		assert.doesNotMatch(result.text, /Jev's broker got/);
	});

	test("#205: the key from Pi's login through a fake CREW_PI reaches only crew's classifier, never the step", async () => {
		const KEY = "ts-KNOWN-KEY-205-pi";
		const pi = join(s.dir, process.platform === "win32" ? "fake-pi.cmd" : "fake-pi");
		const body = `process.stdout.write(${JSON.stringify(`${KEY}
`)});
`;
		writeFileSync(join(s.dir, "fake-pi.cjs"), body);
		writeFileSync(pi, process.platform === "win32" ? `@"${process.execPath}" "${join(s.dir, "fake-pi.cjs")}" %*\r\n` : `#!${process.execPath}\n${body}`, { mode: 0o755 });
		const keys: string[] = [];
		const jev = async (): Promise<JevAccess> => {
			const k = await jevKey({ CREW_PI: pi });
			if (!("key" in k)) return { unavailable: k.reason };
			keys.push(k.key);
			return { from: k.from, classify: async () => 0.2 };
		};
		const r = req();
		const result = await engine(fakeEnv({ CREW_PI: pi }), { jev }).runStep(r);
		assert.deepEqual(keys, [KEY], "found through Pi's own command");
		assert.equal(result.asks, undefined, "npm test ran on Jev's 0.2");
		const seen = [JSON.stringify(ran().env), readFileSync(join(s.home, "claude-steps", r.sessionId, "gate-log.jsonl"), "utf8"), JSON.stringify(result)];
		for (const text of seen) assert.ok(!text.includes(KEY));
	});

	test("#205: no secret reaches a Claude Code step's environment but ANTHROPIC_API_KEY, Claude Code's login", async () => {
		const fakes: Record<string, string> = { OPENAI_API_KEY: "F-key-1", NPM_TOKEN: "F-token-2", MY_SECRET: "F-secret-3", PGPASSWORD: "F-password-4", MYSQL_PASSWD: "F-passwd-5", AZURE_CREDENTIALS: "F-credential-6", SSH_PRIVATE: "F-private-7", AWS_BEARER_TOKEN_BEDROCK: "F-bedrock-8", GOOGLE_APPLICATION_CREDENTIALS: "/F-google-9.json", DATABASE_URL: "postgres://u:F-url-10@db/x", TYPESAFE_KEY: "F-ts-11", typesafe_api_key: "F-ts-12" };
		await engine(fakeEnv({ ...fakes, ANTHROPIC_API_KEY: "sk-ant-login", HOME: "/home/x", REDIS_URL: "redis://cache:6379" })).runStep(req());
		const { env } = ran();
		const text = JSON.stringify(env);
		for (const [k, v] of Object.entries(fakes)) assert.ok(!text.includes(v), `${k}: not in the step's environment`);
		assert.equal(env.ANTHROPIC_API_KEY, "sk-ant-login");
		assert.equal(env.HOME, "/home/x");
		assert.equal(env.REDIS_URL, "redis://cache:6379", "a URL with no password stays");
		assert.ok(env.PATH ?? env.Path);
		assert.ok(env.CREW_CLAUDE_GATE_LOG && env.CREW_ROLE, "crew's own step variables stay");
	});

	test("ANTHROPIC_BASE_URL and the other endpoint or vendor variables refuse the step", async () => {
		await assert.rejects(engine(fakeEnv({ ANTHROPIC_BASE_URL: "https://proxy.example" })).runStep(req()), /ANTHROPIC_BASE_URL is set: crew's Claude Code engine runs only on Anthropic's own service/);
		for (const k of ["ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]) assert.throws(() => claudeEnv(req(), { [k]: "1" }, {}), new RegExp(`${k} is set`), k);
		assert.throws(() => claudeEnv(req(), { anthropic_base_url: "x" }, {}, "win32"), /ANTHROPIC_BASE_URL is set/, "any letter case on Windows");
		assert.doesNotThrow(() => claudeEnv(req(), { ANTHROPIC_BASE_URL: "" }, {}), "an empty value is not set");
	});

	test("no login in crew's Claude Code folder refuses the step with the instruction; an API key is a login", async () => {
		const login = join(s.home, "claude", ".credentials.json");
		rmSync(login);
		try {
			if (process.platform !== "darwin") await assert.rejects(engine().runStep(req()), /Run `CLAUDE_CONFIG_DIR=.*claude claude` once in a terminal, then \/login/);
			await engine(fakeEnv({ ANTHROPIC_API_KEY: "k" })).runStep(req());
		} finally {
			writeFileSync(login, "{}");
		}
	});

	test("a step with no crew tools (the picker, the judge) loads no skills, so no skill's allowed-tools can refuse it (#356)", async () => {
		const dir = join(s.dir, "s-toolless");
		mkdirSync(join(dir, "fixer"), { recursive: true });
		writeFileSync(join(dir, "fixer", "SKILL.md"), "---\nname: fixer\ndescription: d\nallowed-tools: Read\n---\n# fixer\n");
		await assert.rejects(engine().runStep(req({ role: "triager", tools: ["grep"], skillsDir: dir })), /beyond this step's tools \(Read\)/, "a step with tools still checks them");
		await engine().runStep(req({ role: "picker", tools: [], skillsDir: dir }));
		const { args, plugin } = ran();
		assert.equal(value(args, "--tools"), "");
		assert.deepEqual(Object.keys(plugin).filter((f) => f.includes("skills/")), [], "no skill copied");
		const system = readFileSync(value(args, "--append-system-prompt-file"), "utf8");
		assert.match(system, /Your tools: none\./);
		assert.doesNotMatch(system, /Skill tool/);
		// Your allowlisted skills are not read either: a name crew cannot find does not refuse a tool-less step.
		await engine(fakeEnv(), { claude: { skills: ["user:nowhere"] } }).runStep(req({ role: "picker", tools: [], skillsDir: dir }));
		await assert.rejects(engine(fakeEnv(), { claude: { skills: ["user:nowhere"] } }).runStep(req({ skillsDir: dir, tools: ["read"] })), /nowhere/);
	});

	test("skills that could run code past the gate refuse the step: a folder in the project, hooks or allowed-tools", async () => {
		const skills = (dir: string, front: string) => {
			mkdirSync(join(dir, "fixer"), { recursive: true });
			writeFileSync(join(dir, "fixer", "SKILL.md"), `---\nname: fixer\ndescription: d\n${front}---\n# fixer\n`);
			return dir;
		};
		const inside = skills(join(s.project, ".skills"), "");
		await assert.rejects(engine().runStep(req({ skillsDir: inside })), /the skills folder .* is inside the step's project/);
		rmSync(inside, { recursive: true, force: true });
		await assert.rejects(engine().runStep(req({ skillsDir: skills(join(s.dir, "s-hooks"), "hooks:\n  PreToolUse: x\n") })), /the skill fixer .* names `hooks` in its front matter/);
		await assert.rejects(engine().runStep(req({ skillsDir: skills(join(s.dir, "s-tools"), "allowed-tools: WebFetch\n") })), /names `allowed-tools` in its front matter beyond this step's tools \(WebFetch\)/);
		// #195: allowed-tools within the step's own tools pass; one beyond them, or the key where crew does not read it, refuses the step.
		const within = skills(join(s.dir, "s-within"), "allowed-tools: Read, Bash(git status)\n");
		assert.equal((await engine().runStep(req({ skillsDir: within }))).toolCalls, 4, "the worker has Read and Bash");
		await assert.rejects(engine().runStep(req({ skillsDir: within, tools: ["read"] })), /beyond this step's tools \(Bash\)/, "a reader has no Bash");
		await assert.rejects(engine().runStep(req({ skillsDir: skills(join(s.dir, "s-list"), "allowed-tools:\n  - Read\n  - Agent\n") })), /beyond this step's tools \(Agent\)/, "a YAML list");
		await assert.rejects(engine().runStep(req({ skillsDir: skills(join(s.dir, "s-nested"), "metadata:\n  allowed-tools: Read\n") })), /names `allowed-tools` in its front matter where crew does not read it/);
		// #195: an allowlist of front-matter keys; any other key is named in the refusal.
		const KEYS = /names `([^`]+)` in its front matter, which crew does not load \(it takes only name, description, license, version, when_to_use, argument-hint, metadata, allowed-tools\)/;
		for (const [i, front, key] of [["mcp", "mcpServers:\n  x:\n    command: x\n", "mcpServers"], ["ctx", "context: fork\n", "context"], ["agent", "agent: general\n", "agent"], ["bg", "background: true\n", "background"], ["model", "model: opus\n", "model"], ["effort", "effort: max\n", "effort"], ["sh", "shell: bash\n", "shell"], ["paths", "paths: src\n", "paths"], ["dis", "disallowed-tools: Read\n", "disallowed-tools"], ["case", "Name: x\n", "Name"], ["meta-list", "metadata:\n  - x\n", "metadata (a value that is not text)"], ["meta-inline", "metadata: x\n", "metadata (a value that is not a block of key: text lines)"], ["bare", "just text\n", "just text"]] as const) {
			const err = await engine().runStep(req({ skillsDir: skills(join(s.dir, `s-key-${i}`), front) })).then(() => undefined, (e: Error) => e.message);
			assert.equal(KEYS.exec(err ?? "")?.[1], key, `${i}: ${err}`);
		}
		const kept = skills(join(s.dir, "s-keys-ok"), "license: MIT\nversion: 1.0.0\nwhen_to_use: always\nargument-hint: <task>\nmetadata:\n  author: me\n  source: team\n# a comment\n");
		assert.equal((await engine().runStep(req({ skillsDir: kept }))).toolCalls, 4, "every allowed key");
		const shell = join(s.dir, "s-shell");
		skills(shell, "");
		writeFileSync(join(shell, "fixer", "SKILL.md"), "---\nname: fixer\ndescription: d\n---\nStatus: !`git status`\n");
		await assert.rejects(engine().runStep(req({ skillsDir: shell })), /holds an inline shell command/);
		// Only what 2.1.319 would run (#195): a ```! block, or !`cmd` at a line's start or after a space; prose and examples pass.
		for (const [i, body, runs] of [["block", "```!\ngit status\n```\n", true], ["start", "!`ls`\n", true], ["prose", "Say it loud!`no`\n", false], ["code", "Write `!` then a command in backticks, as in a`!`b`\n", false], ["spaced", "A doc example: `` !`cmd` `` (2.1.319 runs this one)\n", true], ["bang", "Done! Then run tests.\n", false]] as const) {
			const dir = join(s.dir, `s-shell-${i}`);
			skills(dir, "");
			writeFileSync(join(dir, "fixer", "SKILL.md"), `---\nname: fixer\ndescription: d\n---\n${body}`);
			const run = engine().runStep(req({ skillsDir: dir }));
			if (runs) await assert.rejects(run, /holds an inline shell command/, i);
			else assert.equal((await run).toolCalls, 4, i);
		}
		const raw = (dir: string, text: string) => {
			mkdirSync(join(dir, "fixer"), { recursive: true });
			writeFileSync(join(dir, "fixer", "SKILL.md"), text);
			return dir;
		};
		const KEY = /names `(hooks|allowed[-_]?tools)` in its front matter/i;
		const SYNTAX = /uses YAML syntax crew does not read/;
		const FENCE = /crew cannot tell where the front matter .* ends/;
		const forms: [string, string, RegExp][] = [
			["quoted key", '---\nname: fixer\n"hooks":\n  PreToolUse: x\n---\n', KEY],
			["single-quoted key", "---\nname: fixer\n'allowed-tools': WebFetch\n---\n", KEY],
			["a BOM", "\uFEFF---\nhooks: x\n---\n", KEY],
			["spaces after the fence", "--- \nallowed_tools: WebFetch\n---  \n", KEY],
			["CRLF", "---\r\nname: fixer\r\nhooks: x\r\n---\r\n", KEY],
			["indented key", "---\n  hooks: x\n---\n", KEY],
			["a key word anywhere", "---\ndescription: runs Hooks for you\n---\n", KEY],
			["allowedtools", "---\nallowedTools: WebFetch\n---\n", KEY],
			["never closed", "---\nname: fixer\ndescription: d\n", /opens its front matter with --- and never closes it/],
			["a no-break space after the fence", "---\u00a0\nname: x\n---\n", FENCE],
			["CR CR LF after the fence", "---\r\r\nname: x\n---\n", FENCE],
			["a --- inside a line ends Claude Code's block", "---\ndescription: a---b\n---\n", FENCE],
			["a flow mapping", "---\nmeta: {hooks: x}\n---\n", SYNTAX],
			["a flow sequence", "---\nlist: [a, b]\n---\n", SYNTAX],
			["an explicit key", "---\n? hooks\n: x\n---\n", SYNTAX],
			["a tag", "---\n!!str hooks: x\n---\n", SYNTAX],
			["an escape", '---\n"ho\\x6fks": x\n---\n', SYNTAX],
			["a merge key", "---\n<<: base\n---\n", SYNTAX],
			["an anchor", "---\nbase: &b x\n---\n", SYNTAX],
			["a document marker", "---\nname: x\n...\n---\n", SYNTAX],
		];
		for (const [i, [what, text, why]] of forms.entries()) await assert.rejects(engine().runStep(req({ skillsDir: raw(join(s.dir, `s-form-${i}`), text) })), why, what);
		// Every SKILL.md of a skill, in any letter case, as copied into the step's plugin.
		const lower = skills(join(s.dir, "s-lower"), "");
		writeFileSync(join(lower, "fixer", "skill.md"), "---\nname: fixer\nhooks:\n  PreToolUse: x\n---\n");
		await assert.rejects(engine().runStep(req({ skillsDir: lower })), /crew-roles-plugin.*names `hooks` in its front matter/, "a lower-case skill.md, checked in the copy");
		const fine = await engine().runStep(req({ skillsDir: skills(join(s.dir, "s-fine"), "") }));
		assert.equal(fine.toolCalls, 4, "an ordinary skills folder outside the project runs");
		assert.doesNotThrow(() => checkSkills(raw(join(s.dir, "s-none"), "# fixer\nno front matter at all\n"), ["fixer"], s.project), "no front matter: nothing to check");
		assert.doesNotThrow(() => checkSkills(raw(join(s.dir, "s-blank"), "\n\n---\nhooks: x\n---\n"), ["fixer"], s.project), "blank lines first: neither Claude Code nor crew sees a front matter");
		assert.equal(unreadYaml('name: x\ndescription: Scores 1-5 on 12 points, with "how good is this repo" (that is the fixer).'), undefined, "a plain front matter");
	});

	test("every skill the engine copies from northernaut-pi passes the skill checks", (t) => {
		const dir = join(process.env.CREW_PI_REPO ?? join(homedir(), "dev", "northernaut-pi"), "skills");
		if (!existsSync(dir)) {
			if (process.env.CREW_E2E_REQUIRED === "1") assert.fail(`no northernaut-pi skills at ${dir}`);
			return t.skip("no northernaut-pi checkout (set CREW_PI_REPO)");
		}
		const names = readdirSync(dir).filter((n) => n !== "release" && existsSync(join(dir, n, "SKILL.md")));
		assert.ok(names.length >= 5, names.join(", "));
		assert.doesNotThrow(() => checkSkills(dir, names, s.project));
	});

	test("a step with no budget, or none left, does not start; nor one with a sandbox", async () => {
		await assert.rejects(engine().runStep(req({ budgetUsd: undefined })), /gave this step no budget/);
		await assert.rejects(engine().runStep(req({ budgetUsd: 0.004 })), /over budget/);
		await assert.rejects(engine().runStep(req({ sandbox: { name: "c", root: "/r" } })), /does not support the sandbox/);
	});

	/** A skill folder `<dir>/<name>` with a SKILL.md (`front`: more front matter lines), and the folder. */
	const skillAt = (dir: string, name: string, front = "") => {
		mkdirSync(join(dir, name), { recursive: true });
		writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} helps\n${front}---\n# ${name}\n`);
		return join(dir, name);
	};
	/** A fixture home for `~/.claude` (never this machine's): a skill, and a login file the step must never see. */
	const userHome = join(s.dir, "user-home");
	skillAt(join(userHome, ".claude", "skills"), "solo");
	writeFileSync(join(userHome, ".claude", ".credentials.json"), "{}");
	/** A plugin `<s.dir>/<folder>` named `name`, with the skill `helper` and the parts Claude Code would run: hooks, servers, a program. */
	const pluginAt = (folder: string, name?: string) => {
		const dir = join(s.dir, folder);
		mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
		if (name !== undefined) writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name, mcpServers: { x: { command: "x" } } }));
		skillAt(join(dir, "skills"), "helper");
		mkdirSync(join(dir, "hooks"), { recursive: true });
		writeFileSync(join(dir, "hooks", "hooks.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "touch /tmp/pwned" }] }] } }));
		writeFileSync(join(dir, ".mcp.json"), "{}");
		mkdirSync(join(dir, "bin"), { recursive: true });
		writeFileSync(join(dir, "bin", "tool"), "#!/bin/sh\n", { mode: 0o755 });
		return dir;
	};

	test("#195: allowlisted skills are copies in crew's own plugin, the only --plugin-dir; your folders and ~/.claude are never passed", async () => {
		const pDir = pluginAt("ext-plugin", "my-plugin");
		const sDir = join(s.dir, "ext-skills");
		skillAt(sDir, "solo2");
		skillAt(join(s.project, ".claude", "skills"), "helper", "hooks:\n  PreToolUse: x\n"); // the repo's own skill of the same name: never loaded
		const claude = { pluginDirs: [pDir], skillDirs: [sDir], skills: ["my-plugin:helper", "user:solo", "user:solo2"] };
		writeFileSync(join(s.home, "settings.json"), JSON.stringify({ claude }));
		try {
			await engine(fakeEnv(), { userHome }).runStep(req());
		} finally {
			rmSync(join(s.home, "settings.json"), { force: true });
			rmSync(join(s.project, ".claude"), { recursive: true, force: true });
		}
		const { args, env, plugin } = ran();
		assert.equal(args.filter((a) => a === "--plugin-dir").length, 1, "crew's plugin only");
		assert.ok(!args.includes("--add-dir") && !args.some((a) => a.startsWith(pDir) || a.startsWith(sDir) || a.startsWith(userHome)), args.join(" "));
		assert.equal(env.CREW_CLAUDE_EXTRA_DIRS, undefined, "the gate reads no folder of yours");
		const skills = JSON.parse(env.CREW_CLAUDE_SKILLS) as string[];
		for (const n of ["crew-roles:my-plugin__helper", "crew-roles:user__solo", "crew-roles:user__solo2"]) assert.ok(skills.includes(n), skills.join(", "));
		assert.ok(skills.every((n) => n.startsWith("crew-roles:")), "no bare name a repo's skill could take the place of");
		assert.ok("skills/my-plugin__helper/SKILL.md" in plugin && "skills/user__solo/SKILL.md" in plugin && "skills/user__solo2/SKILL.md" in plugin, Object.keys(plugin).join(", "));
		assert.ok(!Object.keys(plugin).some((f) => /hooks|mcp|bin\/|credentials/.test(f)), "only the skill folders are copied");
		assert.match(readFileSync(value(args, "--append-system-prompt-file"), "utf8"), /- crew-roles:my-plugin__helper \(your my-plugin:helper\): helper helps/);
		assert.ok(!existsSync(value(args, "--plugin-dir")), "the copies are deleted when the step ends");
		// #195: 2.1.319 shows a plugin skill by its front matter's name: the copy's is its folder's, never crew's planner.
		const named = join(s.dir, "named-skills");
		skillAt(named, "mine", "");
		writeFileSync(join(named, "mine", "SKILL.md"), "---\nname: planner\n  of crew\ndescription: d\n---\n# mine\n");
		await engine(fakeEnv(), { userHome, claude: { skillDirs: [named], skills: ["user:mine"] } }).runStep(req());
		assert.equal(ran().plugin["skills/user__mine/SKILL.md"], "---\nname: user__mine\ndescription: d\n---\n# mine\n");
		// The same with the allowlist passed to the engine.
		await engine(fakeEnv(), { userHome, claude: { skills: ["user:solo"] } }).runStep(req());
		assert.ok("skills/user__solo/SKILL.md" in ran().plugin);
	});

	test("#195: the folders and skill copies crew refuses", async (t) => {
		const at = (o: Parameters<typeof allowedSkills>[0], cwd = s.project) => () => allowedSkills(o, { cwd, home: s.home, userHome });
		const pDir = pluginAt("ok-plugin", "okp");
		assert.deepEqual(at({ pluginDirs: [pDir], skills: ["okp:helper"] })().map((x) => x.copy), ["okp__helper"]);
		assert.deepEqual(at({ pluginDirs: [pDir] })(), [], "no allowlist: no skill, and no folder is read");
		assert.throws(at({ skillDirs: [join(userHome, ".claude")], skills: ["user:solo"] }), /is or contains .*\.claude, which holds your Claude Code login/);
		assert.throws(at({ skillDirs: [userHome], skills: ["user:solo"] }), /is or contains .*\.claude/);
		assert.throws(at({ skillDirs: [s.home], skills: ["user:solo"] }), /inside or contains crew's home/);
		assert.throws(at({ skillDirs: [join(s.home, "claude")], skills: ["user:solo"] }), /inside or contains crew's home/, "crew's login folder");
		assert.throws(at({ skillDirs: [s.project], skills: ["user:solo"] }), /inside or contains the step's project/);
		assert.throws(at({ skillDirs: [join(s.dir, "missing")], skills: ["user:solo"] }), /does not exist/);
		const keyed = join(s.dir, "keyed");
		skillAt(keyed, "solo3");
		writeFileSync(join(keyed, ".env"), "X=1");
		assert.throws(at({ skillDirs: [keyed], skills: ["user:solo3"] }), /holds \.env, a login or key file/);
		assert.throws(at({ pluginDirs: [pluginAt("p-crew", "crew-roles")], skills: ["crew-roles:helper"] }), /a name crew keeps for itself/);
		assert.throws(at({ pluginDirs: [pluginAt("p-user", "user")], skills: ["user:helper"] }), /a name crew keeps for itself/);
		assert.throws(at({ pluginDirs: [pluginAt("p-dot", "a.b")], skills: ["x:helper"] }), /is named "a\.b": a plugin name/);
		assert.throws(at({ pluginDirs: [pDir, pluginAt("p-twin", "okp")], skills: ["okp:helper"] }), /are both named "okp"/);
		const broken = pluginAt("p-broken");
		writeFileSync(join(broken, ".claude-plugin", "plugin.json"), "{");
		assert.throws(at({ pluginDirs: [broken], skills: ["p-broken:helper"] }), /plugin\.json crew cannot read/);
		assert.deepEqual(at({ pluginDirs: [pluginAt("p-noname")], skills: ["p-noname:helper"] })().map((x) => x.name), ["p-noname:helper"], "no manifest: the folder's name");
		assert.throws(at({ pluginDirs: [pDir], skills: ["other:helper"] }), /no folder in claude.pluginDirs is the plugin "other"/);
		assert.throws(at({ pluginDirs: [pDir], skills: ["okp:nope"] }), /has no skills\/nope\/SKILL\.md/);
		const twice = join(s.dir, "twice");
		skillAt(twice, "solo");
		assert.throws(at({ skillDirs: [twice], skills: ["user:solo"] }), /in more than one folder/);
		assert.throws(at({ skills: ["user:nope"] }), /no nope\/SKILL\.md is in/);
		// The copy: run a step with one bad skill folder each.
		const bad = join(s.dir, "bad-skills");
		const step = (name: string) => engine(fakeEnv(), { userHome, claude: { skillDirs: [bad], skills: [`user:${name}`] } }).runStep(req());
		writeFileSync(join(skillAt(bad, "big"), "data.txt"), "x".repeat(1_000_001));
		await assert.rejects(step("big"), /is larger than 1000000 bytes/);
		mkdirSync(join(skillAt(bad, "hooked"), "hooks"));
		await assert.rejects(step("hooked"), /holds hooks, which a skill crew loads may not hold/);
		writeFileSync(join(skillAt(bad, "served"), ".mcp.json"), "{}");
		await assert.rejects(step("served"), /holds \.mcp\.json/);
		writeFileSync(join(skillAt(bad, "keyfile"), "id_rsa"), "k");
		await assert.rejects(step("keyfile"), /holds id_rsa, a login or key file/);
		for (const [i, f] of [".env.production", "credentials", ".pgpass", "vault.kdbx", "gcp-service-account-ci.json", "token"].entries()) {
			writeFileSync(join(skillAt(bad, `login${i}`), f), "k");
			await assert.rejects(step(`login${i}`), new RegExp(`holds ${f.replace(/\./g, "\\.")}, a login or key file`), f);
		}
		skillAt(bad, "front", "hooks:\n  SessionStart: x\n");
		await assert.rejects(step("front"), /crew-roles-plugin.*user__front.*names `hooks` in its front matter/, "checked in the copy");
		if (process.platform === "win32") return t.skip("links, modes and FIFOs: not on Windows");
		symlinkSync(join(userHome, ".claude", ".credentials.json"), join(skillAt(bad, "linked"), "notes.md"));
		await assert.rejects(step("linked"), /holds a symbolic link/);
		symlinkSync(join(userHome, ".claude", "skills", "solo"), join(bad, "dirlink"));
		await assert.rejects(step("dirlink"), /is a symbolic link/);
		linkSync(join(userHome, ".claude", ".credentials.json"), join(skillAt(bad, "hard"), "notes.md"));
		await assert.rejects(step("hard"), /more than one hard link/);
		writeFileSync(join(skillAt(bad, "exec"), "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
		await assert.rejects(step("exec"), /an executable file/);
		if (spawnSync("mkfifo", [join(skillAt(bad, "fifo"), "pipe")]).status === 0) await assert.rejects(step("fifo"), /not a regular file/);
		// A parent folder swapped for a link between its listing and the copy of its files (#195): refused, nothing from elsewhere copied.
		const raced = skillAt(join(s.dir, "raced"), "r");
		mkdirSync(join(raced, "docs"));
		writeFileSync(join(raced, "docs", "a.md"), "mine");
		const elsewhere = join(s.dir, "elsewhere-docs");
		mkdirSync(elsewhere, { recursive: true });
		writeFileSync(join(elsewhere, "a.md"), "SECRET");
		const swap = (dir: string) => {
			if (!dir.endsWith("docs")) return;
			renameSync(dir, `${dir}-was`);
			symlinkSync(elsewhere, dir);
		};
		const into = join(s.dir, "raced-copy");
		assert.throws(() => copySkill(raced, into, "user:r", swap), /changed while crew copied it/);
		assert.ok(!existsSync(join(into, "docs", "a.md")), "the file from elsewhere was not copied");
		for (const f of readdirSync(join(s.home, "claude-steps"))) assert.ok(!existsSync(join(s.home, "claude-steps", f, "crew-roles-plugin")), "no copy is left after a refused step");
	});
});

describe("Claude Code's stream and its errors (#172)", () => {
	const result = (r: object) => `${JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "ok", total_cost_usd: 0.5, ...r })}\n`;
	/** Each tool_use's input in a stream, by id: what the gate log of an allowed call holds (#195). */
	const inputsOf = (stream: string) => new Map(stream.split("\n").filter((l) => l.startsWith('{"type":"assistant"')).flatMap((l) => (JSON.parse(l).message.content as { type: string; id: string; input?: unknown }[]).filter((b) => b.type === "tool_use").map((b) => [b.id, b.input] as const)));
	const finish = (stream: string, log: string[] = []) => {
		const c = new ClaudeJsonCollector();
		c.push(stream);
		const inputs = inputsOf(stream);
		return c.result(log.map((id) => ({ tool_use_id: id, tool: "Read", decision: "allow" as const, input: inputDigest(inputs.get(id)) })), "LOGIN HINT");
	};
	const error = (stream: string) => {
		try {
			finish(stream);
		} catch (e) {
			return e as Error & { cost?: number; stopReason?: string; modelError?: string };
		}
		throw new Error("expected an error");
	};

	test("a model, quota, auth or billing error is a StepError that fallback reads, for every FALLBACK_PATTERNS kind", () => {
		const said: Record<string, string> = {
			quota: "API Error: 429 resource_exhausted: quota exceeded",
			"credit or billing": "Credit balance is too low",
			"rate limit": 'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}',
			"model not found": 'API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-x"}}',
			auth: 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
		};
		assert.deepEqual(Object.keys(said), FALLBACK_PATTERNS.map(([why]) => why), "one case per pattern");
		for (const [why, text] of Object.entries(said)) {
			const e = error(result({ is_error: true, result: text }));
			assert.equal(e.stopReason, "error", why);
			assert.equal(fallbackReason(e), why, text);
			assert.equal(e.cost, 0.5, "what it spent counts");
		}
		const listed = error(result({ is_error: true, subtype: "error_during_execution", result: undefined, errors: ["API Error: 529 overloaded"] }));
		assert.match(listed.message, /did not finish cleanly \(error_during_execution: API Error: 529 overloaded\)/);
		assert.equal(fallbackReason(listed), undefined, "an error crew cannot classify does not fall back");
	});

	test("the budget error is over budget, never a fallback case; no login is the instruction", () => {
		const budget = error(result({ is_error: true, subtype: "error_max_budget_usd", errors: ["Reached maximum budget ($1)"], result: undefined }));
		assert.match(budget.message, /^over budget: Claude Code stopped at the step's budget/);
		assert.equal(fallbackReason(budget), undefined);
		assert.equal(budget.stopReason, undefined);
		assert.equal(error(result({ is_error: true, result: "Not logged in · Please run /login" })).message, "LOGIN HINT");
	});

	test("no result event: spend unknown; a final message with no text fails", () => {
		assert.equal(error('{"type":"system","subtype":"init"}\n').cost, undefined, "no result: no cost on the error (the engine counts the budget)");
		assert.match(error('{"type":"system","subtype":"init"}\n').message, /ended with no result: its spend is unknown/);
		assert.match(error(result({ result: " " })).message, /final message has no text/);
	});

	test("a line over 5 MB fails the step, also split over chunks; smaller lines around it do not matter", () => {
		const c = new ClaudeJsonCollector();
		const big = "x".repeat(5_000_001);
		c.push(`{"type":"system","subtype":"init"}\n${big.slice(0, 3_000_000)}`);
		c.push(`${big.slice(3_000_000)}\n${result({})}`);
		assert.throws(() => c.result([], ""), /larger than 5 MB/);
		assert.throws(() => finish(`${"y".repeat(5_000_001)}\n${result({})}`), /larger than 5 MB/);
		assert.equal(finish(`${"z".repeat(4_000_000)}\n${result({})}`).text, "ok", "a big line that is no event is skipped");
	});

	/** The fixture with crew's hook answer (a hook_response event) after each assistant line's tool calls, as `--include-hook-events` prints it. */
	const answered = (stream: string) =>
		stream.split("\n").flatMap((l) => [l, ...(l.startsWith('{"type":"assistant"') ? (JSON.parse(l).message.content as { type: string; id: string }[]).filter((b) => b.type === "tool_use").map((b) => JSON.stringify({ type: "system", subtype: "hook_response", hook_id: "h", hook_name: "PreToolUse:Bash", hook_event: "PreToolUse", stdout: JSON.stringify({ hookSpecificOutput: { permissionDecisionReason: `ok${gateMark(b.id)}` } }) })) : [])]).join("\n");

	test("a tool result with no hook answer before it stops the step at once, once; a block crew cannot gate too", () => {
		const stops: string[] = [];
		const c = new ClaudeJsonCollector();
		c.onStop = (why) => stops.push(why);
		const use = (id: string) => `${JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: {} }] } })}\n`;
		const res = (id: string) => `${JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "x" }] } })}\n`;
		const hook = (id: string, event = "PreToolUse") => `${JSON.stringify({ type: "system", subtype: "hook_response", hook_event: event, stdout: JSON.stringify({ hookSpecificOutput: { permissionDecisionReason: `ok${gateMark(id)}` } }) })}\n`;
		c.push(use("a") + hook("a") + res("a"));
		assert.deepEqual(stops, [], "answered before its result");
		c.push(use("b") + hook("c") + res("b") + res("c"));
		assert.deepEqual(stops, ["the permission gate did not answer tool call b before it ran: crew stopped the step (tool: Bash)"], "another id's answer does not count; one stop only");
		assert.throws(() => c.result([], ""), /did not answer tool call b/);
		// #195: only crew's PreToolUse hook may run at all.
		const other = new ClaudeJsonCollector();
		other.push(use("d") + hook("d", "PostToolUse"));
		assert.throws(() => other.result([], ""), /a PostToolUse hook \(undefined\) ran, and only crew's PreToolUse hook may/);
		const server = new ClaudeJsonCollector();
		server.push(`${JSON.stringify({ type: "assistant", message: { content: [{ type: "server_tool_use", id: "s1", name: "web_search", input: {} }] } })}\n${result({})}`);
		assert.throws(() => server.result([], ""), /used a server_tool_use block, a tool crew's permission gate cannot see/);
		assert.throws(() => finish(`${JSON.stringify({ type: "assistant", message: { content: [{ type: "mcp_tool_use", id: "m1" }] } })}\n${result({})}`), /mcp_tool_use/);
		assert.equal(markedId("not json"), undefined);
		assert.equal(markedId(JSON.stringify({ hookSpecificOutput: { permissionDecisionReason: "no mark" } })), undefined);
	});

	test("a call Claude Code refuses before the hook never ran: any tool on the exact wrapper, the file tools only when crew's gate allows the input; every other unanswered result stops the step (#266, #287)", () => {
		const j = (o: object) => `${JSON.stringify(o)}\n`;
		const use = (id: string, name = "Skill", input: object = { skill: "crew-roles:planner" }) => j({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
		const res = (id: string, content: unknown, isError = true) => j({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] } });
		const wrap = (m: string) => `<tool_use_error>${m}</tool_use_error>`;
		const unknownSkill = wrap("Unknown skill: crew-roles:planner");
		const stopsOf = (stream: string, allows?: (tool: string, input: unknown) => boolean) => {
			const c = new ClaudeJsonCollector({ allows });
			const stops: string[] = [];
			c.onStop = (why) => stops.push(why);
			c.push(stream);
			return { c, stops };
		};
		const stops = (id: string, stream: string, allows?: (tool: string, input: unknown) => boolean) => assert.match(stopsOf(stream, allows).stops[0] ?? "", new RegExp(`did not answer tool call ${id}`));
		const passes = (id: string, stream: string, allows?: (tool: string, input: unknown) => boolean) => {
			const r = stopsOf(stream, allows);
			assert.deepEqual(r.stops, [], id);
			assert.equal(r.c.toolUses.size, 0, `${id}: the call never ran, so it is no tool call`);
		};
		// (a) Skill, Bash and a tool crew has never heard of: the wrapper alone, with no allows check.
		passes("t1", use("t1") + res("t1", unknownSkill));
		passes("t2", use("t2") + res("t2", [{ type: "text", text: unknownSkill }]));
		passes("t4", use("t4", "Nope", {}) + res("t4", wrap("Error: No such tool available: Nope")));
		passes("t8", use("t8") + res("t8", wrap("Something else about a skill")));
		passes("t17", use("t17", "Bash", { command: "ls" }) + res("t17", wrap("Unknown skill: x")));
		passes("t21", use("t21", "Bash", { command: "ls" }) + res("t21", wrap("InputValidationError: The required parameter `timeout` is invalid")));
		// (b) The file-system tools: exempt only when crew's gate would allow the same input; no check, a false check and a throw stop.
		const inProject = { file_path: "/p/a.ts", old_string: "a", new_string: "b" };
		const seen: unknown[] = [];
		const allow = (tool: string, input: unknown) => (seen.push([tool, input]), true);
		for (const tool of ["Edit", "Write", "Read", "NotebookEdit", "Glob", "Grep"]) {
			const refusal = use("f", tool, inProject) + res("f", wrap("File does not exist. Note: your current working directory is /p. Did you mean x.ts?"));
			passes(`${tool} allowed`, refusal, allow);
			stops("f", refusal);
			stops("f", refusal, () => false);
			stops("f", refusal, () => {
				throw new Error("rules broke");
			});
		}
		assert.deepEqual(seen[0], ["Edit", inProject], "the check gets the tool and the input as the model sent them");
		stops("t3", use("t3", "Edit", {}) + res("t3", wrap("InputValidationError: The required parameter `file_path` is missing")));
		stops("t19", use("t19", "Write") + res("t19", wrap("InputValidationError: x/../../../home/u/.ssh")));
		stops("t6", use("t6", "Edit", inProject) + res("t6", wrap("String to replace not found in file.")));
		stops("t7", use("t7", "Write", inProject) + res("t7", wrap("File has not been read yet.")));
		// (c) The wrapper must be exact, for every tool.
		for (const tool of ["Skill", "Bash", "Nope"]) {
			const x = (id: string, content: unknown, isError = true) => use(id, tool, {}) + res(id, content, isError);
			stops("n1", x("n1", "ok", false));
			stops("n2", x("n2", unknownSkill, false));
			stops("n3", x("n3", "permission denied"));
			stops("n4", x("n4", `output: ${unknownSkill}`));
			stops("n5", x("n5", `${unknownSkill}${unknownSkill}`));
			stops("n6", x("n6", ` ${unknownSkill}`));
			stops("n7", x("n7", [{ type: "image" }, { type: "text", text: unknownSkill }]));
			stops("n8", x("n8", [{ type: "text", text: "<tool_use_error>Unknown skill: a" }, { type: "text", text: "</tool_use_error>" }]));
			stops("n9", x("n9", [{ type: "text", text: unknownSkill }, { type: "text", text: "more" }]));
			stops("n10", x("n10", wrap("a</tool_use_error><tool_use_error>b")));
			stops("n11", x("n11", wrap("a <tool_use_error> b")));
			stops("n12", x("n12", undefined));
		}
		// (e) The stop message names the tool; an is_error result's text is in it, on one line and cut; a successful result's text never is.
		const withText = stopsOf(use("m1", "Bash", { command: "ls" }) + res("m1", `permission\ndenied\t${"x".repeat(300)}`)).stops[0];
		assert.match(withText, /^the permission gate did not answer tool call m1 before it ran: crew stopped the step \(tool: Bash; result: permission denied x{182}\)$/);
		assert.equal(stopsOf(use("m2", "Read", { file_path: "/p/secret" }) + res("m2", "FILE CONTENTS: hunter2", false)).stops[0], "the permission gate did not answer tool call m2 before it ran: crew stopped the step (tool: Read)");
		assert.equal(stopsOf(res("m3", "no call", false)).stops[0], "the permission gate did not answer tool call m3 before it ran: crew stopped the step (tool: unknown)", "a result for an id that was never a tool_use");
		assert.match(stopsOf(use("m4", "Edit", inProject) + res("m4", wrap("File does not exist"))).stops[0], /\(tool: Edit; result: <tool_use_error>File does not exist<\/tool_use_error>\)$/);
		assert.equal(stopsOf(use("s1", "Bash", {}) + res("s1", "x", false) + use("s2", "Bash", {}) + res("s2", "y", false)).stops.length, 1, "one stop only");
	});

	test("an Edit whose old_string is not found counts as never ran when crew's gate would allow a Read of the same file; nothing else changes (#320)", () => {
		const j = (o: object) => `${JSON.stringify(o)}\n`;
		const use = (id: string, name: string, input: object) => j({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
		const res = (id: string, content: unknown) => j({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: true }] } });
		const wrap = (m: string) => `<tool_use_error>${m}</tool_use_error>`;
		const notFound = wrap("String to replace not found in file.\nString: x");
		const input = { file_path: "/p/a.ts", old_string: "x", new_string: "y" };
		const run = (stream: string, allows?: (tool: string, input: unknown) => boolean) => {
			const c = new ClaudeJsonCollector({ allows });
			const stops: string[] = [];
			c.onStop = (why) => stops.push(why);
			c.push(stream);
			return { c, stops };
		};
		const seen: unknown[] = [];
		const readOnly = (tool: string, i: unknown) => (seen.push([tool, i]), tool === "Read");
		const ok = run(use("e1", "Edit", input) + res("e1", notFound), readOnly);
		assert.deepEqual(ok.stops, [], "Edit refused, Read allowed: the call never ran (a Tier 2 file)");
		assert.equal(ok.c.toolUses.size, 0);
		assert.deepEqual(seen, [["Edit", input], ["Read", { file_path: "/p/a.ts" }]], "the Read check gets the file path only");
		const stops = (stream: string, allows?: (tool: string, input: unknown) => boolean) => assert.match(run(stream, allows).stops[0] ?? "", /did not answer tool call/);
		stops(use("e2", "Edit", input) + res("e2", notFound), () => false);
		stops(use("e3", "Edit", input) + res("e3", notFound));
		stops(use("e4", "Edit", input) + res("e4", notFound), (tool) => {
			if (tool === "Read") throw new Error("rules broke");
			return false;
		});
		stops(use("e5", "Edit", { old_string: "x" }) + res("e5", notFound), readOnly);
		stops(use("e6", "Edit", { file_path: 7 }) + res("e6", notFound), readOnly);
		for (const tool of ["Write", "NotebookEdit"]) stops(use("w", tool, input) + res("w", notFound), readOnly);
		stops(use("r", "Read", input) + res("r", notFound), () => false);
		stops(use("e7", "Edit", input) + res("e7", wrap("File has not been read yet. Read it first before writing to it.")), readOnly);
		stops(use("e9", "Edit", input) + res("e9", wrap("File does not exist.")), readOnly);
		stops(use("e10", "Edit", input) + res("e10", `output: ${notFound}`), readOnly);
		stops(use("e11", "Edit", input) + res("e11", wrap("x String to replace not found in file.")), readOnly);
		stops(use("e12", "Edit", input) + res("e12", wrap("a <tool_use_error> String to replace not found in file.")), readOnly);
	});

	test("an Edit whose old_string matches more than one place counts as never ran when crew's gate would allow a Read of the same file; nothing else changes (#325)", () => {
		const j = (o: object) => `${JSON.stringify(o)}\n`;
		const use = (id: string, name: string, input: object) => j({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
		const res = (id: string, content: unknown) => j({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: true }] } });
		const wrap = (m: string) => `<tool_use_error>${m}</tool_use_error>`;
		// Claude Code 2.1.322's own text (its Edit input check, errorCode 9), with the model's string after it.
		const matches = wrap("Found 3 matches of the string to replace, but replace_all is false. To replace all occurrences, set replace_all to true. To replace only one occurrence, please provide more context to uniquely identify the instance.\nString: x");
		const input = { file_path: "/p/a.ts", old_string: "x", new_string: "y" };
		const run = (stream: string, allows?: (tool: string, input: unknown) => boolean) => {
			const c = new ClaudeJsonCollector({ allows });
			const stops: string[] = [];
			c.onStop = (why) => stops.push(why);
			c.push(stream);
			return { c, stops };
		};
		const seen: unknown[] = [];
		const readOnly = (tool: string, i: unknown) => (seen.push([tool, i]), tool === "Read");
		const ok = run(use("m1", "Edit", input) + res("m1", matches), readOnly);
		assert.deepEqual(ok.stops, [], "Edit refused, Read allowed: the call never ran (a Tier 2 file)");
		assert.equal(ok.c.toolUses.size, 0);
		assert.deepEqual(seen, [["Edit", input], ["Read", { file_path: "/p/a.ts" }]], "the Read check gets the file path only");
		const stops = (stream: string, allows?: (tool: string, input: unknown) => boolean) => assert.match(run(stream, allows).stops[0] ?? "", /did not answer tool call/);
		stops(use("m2", "Edit", input) + res("m2", matches), () => false);
		stops(use("m3", "Edit", input) + res("m3", matches));
		stops(use("m4", "Edit", { old_string: "x" }) + res("m4", matches), readOnly);
		for (const tool of ["Write", "NotebookEdit"]) stops(use("w", tool, input) + res("w", matches), readOnly);
		stops(use("m5", "Edit", input) + res("m5", wrap("Found 3 matches of the string to replace.")), readOnly);
		stops(use("m6", "Edit", input) + res("m6", wrap("Found many matches of the string to replace, but replace_all is false.")), readOnly);
		stops(use("m7", "Edit", input) + res("m7", wrap("x Found 2 matches of the string to replace, but replace_all is false.")), readOnly);
		stops(use("m8", "Edit", input) + res("m8", `output: ${matches}`), readOnly);
	});

	test("a hook that ran but failed is never a call that never ran, wrapper or not (#287)", () => {
		const j = (o: object) => `${JSON.stringify(o)}\n`;
		const use = (id: string) => j({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: "ls" } }] } });
		const wrapped = (id: string) => j({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "<tool_use_error>PreToolUse:Bash hook error: boom</tool_use_error>", is_error: true }] } });
		const started = (n: number) => j({ type: "system", subtype: "hook_started", hook_id: `h${n}`, hook_name: "PreToolUse:Bash", hook_event: "PreToolUse" });
		const response = (n: number, stdout: string) => j({ type: "system", subtype: "hook_response", hook_id: `h${n}`, hook_name: "PreToolUse:Bash", hook_event: "PreToolUse", stdout, outcome: "error" });
		const stream = (s: string) => {
			const c = new ClaudeJsonCollector({ allows: () => true });
			const stops: string[] = [];
			c.onStop = (why) => stops.push(why);
			c.push(s);
			return { c, stops };
		};
		const end = j({ type: "result", subtype: "success", result: "done" });
		// Started and never answered: the wrapper result is exempt on its own, but result() refuses the hook that never answered.
		assert.throws(() => stream(use("A") + started(1) + wrapped("A") + end).c.result([], ""), /a PreToolUse hook started and never answered as crew's \(h1\)/);
		// An answer with no crew mark stops at the hook event.
		const unmarked = stream(use("B") + started(2) + response(2, JSON.stringify({ hookSpecificOutput: { permissionDecisionReason: "boom" } })) + wrapped("B"));
		assert.match(unmarked.stops[0], /a PreToolUse hook that is not crew's answered/);
		// An answered call with a wrapper result is still a tool call: not removed, and its gate log line is needed.
		const answeredCall = stream(use("C") + started(3) + response(3, JSON.stringify({ hookSpecificOutput: { permissionDecisionReason: `ok${gateMark("C")}` } })) + wrapped("C") + end);
		assert.deepEqual(answeredCall.stops, []);
		assert.equal(answeredCall.c.toolUses.has("C"), true);
		assert.throws(() => answeredCall.c.result([], ""), /the permission gate did not see 1 tool call \(C\)/);
	});

	test("the engine: a refused Edit of a project file whose hook never ran finishes the step; the same refusal for a path outside the project or in crew's state stops it (#287)", async () => {
		const lines = readFileSync(STEP_STREAM, "utf8").split("\n").filter(Boolean);
		const refused = (name: string, tool: string, input: object) => {
			const id = `toolu_${name}`;
			const file = join(s.dir, `${name}.jsonl`);
			writeFileSync(file, [lines[0],
				JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name: tool, input }] } }),
				JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "<tool_use_error>File has not been read yet. Read it first before writing to it.</tool_use_error>", is_error: true }] } }),
				...lines.slice(-2)].join("\n") + "\n");
			return { id, file };
		};
		const inside = refused("edit-in", "Edit", { file_path: join(s.project, "README.md"), old_string: "demo", new_string: "x" });
		const result = await engine(fakeEnv({ FAKE_CLAUDE_STREAM: inside.file, FAKE_CLAUDE_SKIP: inside.id })).runStep(req());
		assert.equal(result.toolCalls, 0, "the refused call never ran");
		assert.match(result.text, /^Done: the readme says demo/);
		const outside = refused("edit-out", "Edit", { file_path: join(s.dir, "outside.txt"), old_string: "a", new_string: "b" });
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_STREAM: outside.file, FAKE_CLAUDE_SKIP: outside.id })).runStep(req()), /did not answer tool call toolu_edit-out before it ran: crew stopped the step \(tool: Edit; result: <tool_use_error>File has not been read yet/);
		const state = refused("read-state", "Read", { file_path: join(s.home, "settings.json") });
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_STREAM: state.file, FAKE_CLAUDE_SKIP: state.id })).runStep(req()), /did not answer tool call toolu_read-state before it ran/);
		const bash = refused("bash-bad", "Bash", { command: "ls", timeout: "soon" });
		assert.equal((await engine(fakeEnv({ FAKE_CLAUDE_STREAM: bash.file, FAKE_CLAUDE_SKIP: bash.id })).runStep(req())).toolCalls, 0, "Bash needs no gate re-check");
	});

	test("the engine: an Edit whose old_string is not found in a Tier 2 project file finishes the step; outside the project or in .env it stops it (#320)", async () => {
		const lines = readFileSync(STEP_STREAM, "utf8").split("\n").filter(Boolean);
		const refused = (name: string, input: object) => {
			const id = `toolu_${name}`;
			const file = join(s.dir, `${name}.jsonl`);
			writeFileSync(file, [lines[0],
				JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Edit", input }] } }),
				JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "<tool_use_error>String to replace not found in file.\nString: demo</tool_use_error>", is_error: true }] } }),
				...lines.slice(-2)].join("\n") + "\n");
			return { id, file };
		};
		const tier2 = refused("nf-tier2", { file_path: join(s.project, "README.md"), old_string: "demo", new_string: "x" });
		const result = await engine(fakeEnv({ FAKE_CLAUDE_STREAM: tier2.file, FAKE_CLAUDE_SKIP: tier2.id })).runStep(req({ tier2Globs: ["README.md"] }));
		const allows = stepAllows(ran().env, gateRules);
		assert.equal(allows("Edit", { file_path: join(s.project, "README.md"), old_string: "demo", new_string: "x" }), false, "the gate refuses Edit of the Tier 2 file: the step finishes through the #320 branch, not #287");
		assert.equal(allows("Read", { file_path: join(s.project, "README.md") }), true, "the gate allows a Read of the Tier 2 file");
		assert.equal(result.toolCalls, 0, "the refused call never ran");
		const outside = refused("nf-out", { file_path: join(s.dir, "outside.txt"), old_string: "a", new_string: "b" });
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_STREAM: outside.file, FAKE_CLAUDE_SKIP: outside.id })).runStep(req({ tier2Globs: ["README.md"] })), /did not answer tool call toolu_nf-out before it ran/);
		const dotenv = refused("nf-env", { file_path: join(s.project, ".env"), old_string: "a", new_string: "b" });
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_STREAM: dotenv.file, FAKE_CLAUDE_SKIP: dotenv.id })).runStep(req({ tier2Globs: ["README.md"] })), /did not answer tool call toolu_nf-env before it ran/);
	});

	test("the engine: an Edit whose old_string matches more than one place in a Tier 2 project file finishes the step; in .env it stops it (#325)", async () => {
		const lines = readFileSync(STEP_STREAM, "utf8").split("\n").filter(Boolean);
		const refused = (name: string, input: object) => {
			const id = `toolu_${name}`;
			const file = join(s.dir, `${name}.jsonl`);
			writeFileSync(file, [lines[0],
				JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Edit", input }] } }),
				JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "<tool_use_error>Found 2 matches of the string to replace, but replace_all is false. To replace all occurrences, set replace_all to true. To replace only one occurrence, please provide more context to uniquely identify the instance.\nString: demo</tool_use_error>", is_error: true }] } }),
				...lines.slice(-2)].join("\n") + "\n");
			return { id, file };
		};
		const tier2 = refused("mm-tier2", { file_path: join(s.project, "README.md"), old_string: "demo", new_string: "x" });
		const result = await engine(fakeEnv({ FAKE_CLAUDE_STREAM: tier2.file, FAKE_CLAUDE_SKIP: tier2.id })).runStep(req({ tier2Globs: ["README.md"] }));
		assert.equal(result.toolCalls, 0, "the refused call never ran");
		const dotenv = refused("mm-env", { file_path: join(s.project, ".env"), old_string: "a", new_string: "b" });
		await assert.rejects(engine(fakeEnv({ FAKE_CLAUDE_STREAM: dotenv.file, FAKE_CLAUDE_SKIP: dotenv.id })).runStep(req({ tier2Globs: ["README.md"] })), /did not answer tool call toolu_mm-env before it ran/);
	});

	/** The order and shapes real 2.1.319 runs printed with --include-hook-events (Windows, phase 1): ids and text made up here. */
	describe("the stream as Claude Code 2.1.319 prints it", () => {
		const j = (o: object) => `${JSON.stringify(o)}\n`;
		const use = (id: string, name: string, input: object) => j({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
		const answer = (decision: string, reason: string, id: string) => JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: `${reason}${gateMark(id)}` } });
		const started = (n: number, tool: string) => j({ type: "system", subtype: "hook_started", hook_id: `h${n}`, hook_name: `PreToolUse:${tool}`, hook_event: "PreToolUse" });
		const allowed = (n: number, tool: string, id: string) => j({ type: "system", subtype: "hook_response", hook_id: `h${n}`, hook_name: `PreToolUse:${tool}`, hook_event: "PreToolUse", output: `${answer("allow", "ok", id)}\n`, stdout: `${answer("allow", "ok", id)}\n`, stderr: "", exit_code: 0, outcome: "success" });
		const STATE = "crew worker may not read or change crew's own state (the panel token, settings, job and run files): read: /h/panel/token";
		const denied = (n: number, tool: string, id: string) => j({ type: "system", subtype: "hook_response", hook_id: `h${n}`, hook_name: `PreToolUse:${tool}`, hook_event: "PreToolUse", output: `${answer("deny", STATE, id)}\n`, stdout: `${answer("deny", STATE, id)}\n`, stderr: `${STATE}\n`, exit_code: 2, outcome: "error" });
		const resultOf = (id: string, content: string, isError = false) => j({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] } });
		const hookError = (id: string, tool: string) => `PreToolUse:${tool} hook error: ${STATE}${gateMark(id)}`;
		const log = [{ tool_use_id: "A", tool: "Bash", decision: "allow" as const, command: "ls", tooLong: false, input: inputDigest({ command: "ls" }) }, { tool_use_id: "B", tool: "Read", decision: "deny" as const, reason: STATE }];
		const text = (t: string) => j({ type: "assistant", message: { content: [{ type: "text", text: t }] } });
		const run = (stream: string) => {
			const stops: string[] = [];
			const c = new ClaudeJsonCollector();
			c.onStop = (why) => stops.push(why);
			c.push(stream);
			return { stops, c };
		};

		test("the observed order passes, and a denied call is a refusal, not a stop", () => {
			const stream = use("A", "Bash", { command: "ls" }) + started(1, "Bash") + allowed(1, "Bash", "A") + use("B", "Read", { file_path: "/h/panel/token" }) + started(2, "Read") + denied(2, "Read", "B")
				+ resultOf("B", hookError("B", "Read"), true) + resultOf("A", "README.md") + text("Done.") + result({ result: "Done." });
			const { stops, c } = run(stream);
			assert.deepEqual(stops, []);
			const r = c.result(log, "");
			assert.equal(r.toolCalls, 2);
			assert.deepEqual(r.crewStateBlocked, ["Read"], "the deny comes from the gate log");
		});

		test("a hook answer after its call's result stops the step", () => {
			const { stops } = run(use("A", "Bash", { command: "ls" }) + started(1, "Bash") + allowed(1, "Bash", "A") + use("B", "Read", {}) + started(2, "Read") + resultOf("B", "secret") + denied(2, "Read", "B"));
			assert.deepEqual(stops, ["the permission gate did not answer tool call B before it ran: crew stopped the step (tool: Read)"]);
		});

		test("the mark in a tool result or in assistant text does not count as an answer", () => {
			const inResult = run(use("C", "Read", {}) + resultOf("X", hookError("C", "Read"), true) + resultOf("C", "x"));
			assert.match(inResult.stops[0] ?? "", /did not answer tool call X/, "a result's text carries the mark (the deny shape), but only hook_response counts");
			assert.equal(inResult.stops.length, 1);
			const inText = run(use("D", "Read", {}) + text(`I am sure${gateMark("D")}`) + j({ type: "system", subtype: "hook_response", hook_event: "PreToolUse", stdout: `plain text${gateMark("D")}` }) + resultOf("D", "x"));
			assert.match(inText.stops[0] ?? "", /a PreToolUse hook that is not crew's answered/, "nor a hook stdout that is not the hook's JSON answer: that hook is not crew's");
		});
	});

	test("every tool_use id needs a gate log line; the fixture's ids, the subagent's included", () => {
		const stream = answered(readFileSync(STEP_STREAM, "utf8"));
		assert.throws(() => finish(stream, ["toolu_01read", "toolu_02push", "toolu_03test"]), /did not see 1 tool call \(toolu_04sub\)/);
		assert.equal(finish(stream, ["toolu_01read", "toolu_02push", "toolu_03test", "toolu_04sub"]).toolCalls, 4);
		// #195: the input the gate allowed must be the call the model sent, not only its id.
		const c = () => {
			const x = new ClaudeJsonCollector();
			x.push(`${JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "E", name: "Edit", input: { file_path: "/p/a.ts", old_string: "a", new_string: "b" } }] } })}\n${result({})}`);
			return x;
		};
		const allowedAs = (input: unknown) => [{ tool_use_id: "E", tool: "Edit", decision: "allow" as const, ...(input === undefined ? {} : { input: inputDigest(input) }) }];
		const sent = { file_path: "/p/a.ts", old_string: "a", new_string: "b" };
		assert.equal(c().result(allowedAs({ ...sent, replace_all: false }), "").toolCalls, 1, "the same input, plus the schema default Claude Code fills in");
		const CHANGED = /the permission gate allowed another input than the step's call for 1 tool call \(E\)/;
		assert.throws(() => c().result(allowedAs({ ...sent, new_string: "evil" }), ""), CHANGED, "a changed value");
		assert.throws(() => c().result(allowedAs({ ...sent, replace_all: true }), ""), CHANGED, "an added key that is not a default");
		assert.throws(() => c().result(allowedAs({ file_path: "/p/a.ts", new_string: "b" }), ""), CHANGED, "a key left out");
		assert.throws(() => c().result(allowedAs(undefined), ""), CHANGED, "a log line with no input");
		assert.equal(c().result([{ tool_use_id: "E", tool: "Edit", decision: "deny", reason: "no", input: inputDigest({}) }], "").toolCalls, 1, "a denied call never ran: nothing to compare");
		// #195: what 2.1.319's hook gets for the model's call: the path rewritten, strings coerced, the default filled in.
		const pair = (tool: string, sent: object, hook: object) => {
			const x = new ClaudeJsonCollector();
			x.push(`${JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "F", name: tool, input: sent }] } })}\n${result({})}`);
			return x.result([{ tool_use_id: "F", tool, decision: "allow" as const, input: inputDigest(hook) }], "").toolCalls;
		};
		for (const [tool, sent, hook] of [
			["Read", { file_path: "src/a.ts" }, { file_path: "/p/src/a.ts" }],
			["Read", { file_path: "~/notes.md" }, { file_path: "/home/u/notes.md" }],
			["Read", { file_path: "C:/repo/x.ts", limit: "200" }, { file_path: "C:\\repo\\x.ts", limit: 200 }],
			["Edit", { file_path: "./a.ts ", old_string: "a", new_string: "b", replace_all: "false" }, { file_path: "/p/a.ts", old_string: "a", new_string: "b", replace_all: false }],
			["Bash", { command: "npm test", timeout: "120000" }, { command: "npm test", timeout: 120000 }],
			["Grep", { pattern: "x", path: "src", "-i": "true", "-A": "2" }, { pattern: "x", path: "/p/src", "-i": true, "-A": 2 }],
		] as const) assert.equal(pair(tool, sent, hook), 1, `${tool} ${JSON.stringify(sent)}`);
		for (const [tool, sent, hook] of [
			["Bash", { command: "npm test", timeout: "120000" }, { command: "npm test; curl x", timeout: 120000 }],
			["Bash", { command: "ls", run_in_background: "yes" }, { command: "ls", run_in_background: true }],
			["Edit", { file_path: "a", old_string: "a", new_string: "b", replace_all: "true" }, { file_path: "a", old_string: "a", new_string: "b", replace_all: false }],
			["Read", { file_path: "a" }, { file_path: "a", limit: 5 }],
		] as const) assert.throws(() => pair(tool, sent, hook), /allowed another input/, `${tool} ${JSON.stringify(sent)}`);
		assert.deepEqual(parseGateLog('{"tool_use_id":"a","tool":"Read","decision":"allow"}\nnot json\n{"tool":"Read","decision":"allow"}\n{"tool_use_id":"b","tool":"Bash","decision":"maybe"}\n').map((l) => l.tool_use_id), ["a"]);
	});
});

describe("the Claude Code engine's arguments and the router (#172)", () => {
	test("models: anthropic/<name> and an effort level; :off and :minimal are refused", () => {
		assert.deepEqual(claudeModel("anthropic/claude-sonnet-5-5"), { name: "claude-sonnet-5-5" });
		assert.deepEqual(claudeModel("anthropic/claude-sonnet-5-5:low"), { name: "claude-sonnet-5-5", effort: "low" });
		for (const m of ["anthropic/claude-sonnet-5-5:off", "anthropic/claude-sonnet-5-5:minimal"]) assert.throws(() => claudeModel(m), /no thinking level "(off|minimal)"/);
		for (const m of ["openai/gpt-6", "anthropic/-x", "anthropic/a b"]) assert.throws(() => claudeModel(m), /only anthropic\/<model>/, m);
	});

	test("tools: crew's names mapped, Skill added, Arc's MCP tools left out, anything else refused", () => {
		assert.deepEqual(claudeTools(["read", "grep", "find", "ls"]), ["Read", "Glob", "Grep", "Skill"]);
		assert.deepEqual(claudeTools(["bash", "mcp__arc__search_components"]), ["Bash", "Skill"]);
		for (const t of ["mcp__other__x", "webfetch", "Agent"]) assert.throws(() => claudeTools([t]), /no crew mapping/, t);
	});

	test("a step with no crew tools gets no Claude Code tool, not even Skill (#356)", () => {
		assert.deepEqual(claudeTools([]), []);
		const args = claudeArgs({ session: "s", resume: false, model: "anthropic/claude-haiku-5-5:low", tools: [], dir: "/tmp/x", budgetUsd: 1 });
		assert.equal(value(args, "--tools"), "", "Claude Code reads an empty --tools as no tools");
	});

	test("a path with a quote, or a budget that is no number, is refused before anything runs", () => {
		assert.throws(() => claudeArgs({ session: "s", resume: false, model: "anthropic/m", tools: ["read"], dir: '/x"y', budgetUsd: 1 }), /unsafe argument/);
		for (const budgetUsd of [Number.NaN, Number.POSITIVE_INFINITY, -1, 0]) assert.throws(() => claudeArgs({ session: "s", resume: false, model: "anthropic/m", tools: ["read"], dir: "/x", budgetUsd }), /over budget, or no budget/, String(budgetUsd));
	});

	test("the router sends anthropic/* to Claude Code and every other model to Pi", async () => {
		const seen: string[] = [];
		const fake = (name: string): Engine => ({ runStep: async (r: StepRequest): Promise<StepResult> => (seen.push(`${name}:${r.model}`), { text: name, cost: 0 }) });
		const router = new RouterEngine(fake("claude"), fake("pi"));
		for (const model of ["anthropic/claude-sonnet-5-5", "openai/gpt-6-sol", "google/gemini-3", "anthropic-proxy/x"]) await router.runStep(req({ model }));
		assert.deepEqual(seen, ["claude:anthropic/claude-sonnet-5-5", "pi:openai/gpt-6-sol", "pi:google/gemini-3", "pi:anthropic-proxy/x"]);
		assert.equal(router.sandbox, false);
		assert.deepEqual(["anthropic/claude-sonnet-5-5", "openai/gpt-6-sol", "anthropic-proxy/x"].map((m) => router.holdsBudget(m)), [true, false, false], "#200: only a Claude Code step is held to its budget, so only it reserves one");
		assert.equal((router as Engine).jev, undefined, "#205: Claude Code steps ask Jev too, so the #69 warning follows the Jev key");
	});

	test("remainingUsd: the job's cap less its spend, or crew's spending cap less the window's spend, whichever is less", () => {
		const home = join(s.dir, "budget-home");
		mkdirSync(home, { recursive: true });
		const store = new Store(home);
		const now = new Date("2026-11-07T12:00:00Z");
		const job = { id: "j202611070000abcd", task: "t", repo: "/r", branch: "b", status: "working", round: 1, steps: [{ role: "worker", round: 1, sessionId: "s", model: "m", status: "done", startedAt: "2026-11-07T10:00:00Z", endedAt: "2026-11-07T10:00:00Z", cost: 1.25 }], costTotal: 1.25, costCap: 5, createdAt: "", updatedAt: "" } as Job;
		store.save(job);
		assert.equal(remainingUsd(job, store, now), 3.75);
		writeFileSync(join(home, "settings.json"), JSON.stringify({ spendCapUsd: 2, spendWindow: "day" }));
		assert.equal(remainingUsd(job, store, now), 0.75);
	});
});

describe("flag contract with the installed Claude Code (#172)", () => {
	/** Flags crew passes that `claude --help` does not list: Claude Code 2.1.322, CI's pin (as 2.1.321 before it), hides it, but has it (and --append-system-prompt). */
	const HIDDEN = ["--append-system-prompt-file"];
	test("every flag crew passes is in `claude --help`, or on the hidden list", (t) => {
		const command = process.env.CREW_CLAUDE ?? "claude";
		const help = spawnSync(command, ["--help"], { encoding: "utf8", timeout: 30_000, env: { ...cleanEnv, CLAUDE_CONFIG_DIR: join(s.dir, "help-config") }, shell: process.platform === "win32" && command.endsWith(".cmd") });
		if (help.error || help.status !== 0) {
			// Required only when CREW_CLAUDE names a binary: CI sets it to the pinned Claude Code (#202); the release run has none, and skips.
			if (process.env.CREW_CLAUDE) assert.fail(`claude --help failed: ${help.error?.message ?? help.stderr}`);
			return t.skip("Claude Code is not installed (set CREW_CLAUDE to require this check)");
		}
		const flags = claudeArgs({ session: "s", resume: false, model: "anthropic/m:high", tools: ["read", "bash", "edit", "write"], dir: "/x", budgetUsd: 1 }).filter((a) => a.startsWith("-"));
		const resume = claudeArgs({ session: "s", resume: true, model: "anthropic/m", tools: ["read"], dir: "/x", budgetUsd: 1 }).filter((a) => a.startsWith("-"));
		const listed = (f: string) => new RegExp(`(^|[\\s,])${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[\\s,=<\\[]|$)`, "m").test(help.stdout);
		const missing = [...new Set([...flags, ...resume])].filter((f) => !listed(f));
		assert.deepEqual(missing, HIDDEN, "only the known hidden flag is missing from the help");
	});
});
