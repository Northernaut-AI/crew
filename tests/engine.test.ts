import assert from "node:assert/strict";
import { spawn, type SpawnOptions } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ALLOWED_TOOLS, ARC_TOOLS, DEFAULTS, validateConfig } from "../src/config.ts";
import { isClosedPipe, missingGate, PiJsonCollector, PiEngine, parsePiJson, piArgs, stepEnv } from "../src/engine.ts";

test("piArgs keeps MCP off when a role has no Arc tools", () => {
	const a = piArgs("j-coach-r1", "m/x", ["read", "grep"]);
	assert.ok(a.includes("--no-mcp"));
	assert.equal(a[a.indexOf("--tools") + 1], "read,grep");
});

test("piArgs with no tools (the judge's one call, #208): --no-tools, never an empty --tools", () => {
	const a = piArgs("j-judge-r1-1", "m/x", []);
	assert.ok(a.includes("--no-tools") && !a.includes("--tools") && a.includes("--no-mcp"));
	assert.ok(a.every((x) => x.length > 0), "every argument passes the engine's SAFE_ARG check");
});

test("the judge's call (noContext, #208): Pi gets --no-context-files, so no AGENTS.md or CLAUDE.md is read", async () => {
	let seen: string[] = [];
	const spy = ((_cmd: string, args: string[]) => {
		seen = args;
		throw new Error("stop here");
	}) as unknown as typeof import("node:child_process").spawn;
	const run = (noContext?: true) => new PiEngine("/x/fake-runner", 60_000, [], spy).runStep({ role: "reviewer", sessionId: "j-judge-r1-1", model: "m/x", tools: [], cwd: ".", prompt: "p", resume: false, ...(noContext ? { noContext } : {}) }).catch(() => undefined);
	await run(true);
	assert.ok(seen.includes("--no-context-files") && seen.includes("--no-tools"), seen.join(" "));
	await run();
	assert.ok(!seen.includes("--no-context-files"), "every other step keeps the repo's AGENTS.md");
});

test("piArgs turns MCP on only for the exact Arc tools listed", () => {
	const a = piArgs("j-worker-r1", "m/x", ["read", ...ARC_TOOLS]);
	assert.ok(!a.includes("--no-mcp"));
	assert.equal(a[a.indexOf("--tools") + 1], ["read", ...ARC_TOOLS].join(","));
});

test("piArgs refuses a model name that Pi would read as a flag (#82)", () => {
	for (const m of ["--no-extensions", "-x", "a b", ""]) assert.throws(() => piArgs("s", m, ["read"]), /unsafe model name/, m);
	assert.equal(piArgs("s", "anthropic/claude-sonnet-5-5:high", ["read"])[5], "anthropic/claude-sonnet-5-5:high");
});

test("a write to a Pi that already exited is no error of its own: EPIPE, and EOF and ECONNRESET as Windows reports it (#82)", () => {
	const err = (code: string) => Object.assign(new Error(`write ${code}`), { code });
	for (const code of ["EPIPE", "EOF", "ECONNRESET"]) assert.ok(isClosedPipe(err(code)), code);
	for (const code of ["EACCES", "ENOENT", "ERR_STREAM_DESTROYED"]) assert.ok(!isClosedPipe(err(code)), code);
	assert.ok(!isClosedPipe(new Error("no code")));
});

test("a pipe error on Pi's stdin after an early exit keeps the real \"pi exited N\" error, for EOF and ECONNRESET too (#82)", { skip: process.platform === "win32" ? "the fake Pi is a shell script" : false }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "crew-pipe-"));
	const fake = join(dir, "fake-pi");
	writeFileSync(fake, "#!/bin/sh\ncat > /dev/null\necho boom >&2\nexit 3\n", { mode: 0o755 });
	// Linux only ever reports EPIPE: the test makes the child's stdin report what Windows does, before Pi's exit is seen.
	const withPipeError = (code: string) => ((cmd: string, args: string[], opts: SpawnOptions) => {
		const child = spawn(cmd, args, opts);
		queueMicrotask(() => child.stdin?.emit("error", Object.assign(new Error(`write ${code}`), { code })));
		return child;
	}) as unknown as typeof spawn; // spawn's overloads cannot be written as one function type
	for (const code of ["EPIPE", "EOF", "ECONNRESET"]) {
		const req = { role: "worker", sessionId: "s", model: "m/x", tools: ["read"], cwd: dir, prompt: "p" } as never;
		await assert.rejects(new PiEngine(fake, 60_000, [], withPipeError(code)).runStep(req), /^Error: pi exited 3: boom/, code);
	}
	await assert.rejects(new PiEngine(fake, 60_000, [], withPipeError("EACCES")).runStep({ role: "worker", sessionId: "s", model: "m/x", tools: ["read"], cwd: dir, prompt: "p" } as never), /write EACCES/, "any other stdin error is the step's error");
});

test("piArgs refuses any MCP tool that is not on the Arc allowlist, including wildcards", () => {
	assert.throws(() => piArgs("s", "m/x", ["read", "mcp__arc__*"]), /not on the Arc allowlist/);
	assert.throws(() => piArgs("s", "m/x", ["mcp__github__create_issue"]), /not on the Arc allowlist/);
	assert.throws(() => piArgs("s", "m/x", ["mcp__arc__delete_everything"]), /not on the Arc allowlist/);
});

test("runStep rejects (does not throw) for a refused MCP tool", async () => {
	const e = new PiEngine();
	await assert.rejects(e.runStep({ sessionId: "s", model: "m/x", tools: ["mcp__other__x"], cwd: ".", prompt: "p" } as never), /Arc allowlist/);
});

test("Arc tools: planner, worker, reviewer may have them; coach never", () => {
	for (const r of ["planner", "worker", "reviewer"] as const) for (const t of ARC_TOOLS) assert.ok(ALLOWED_TOOLS[r].includes(t), `${r} ${t}`);
	assert.ok(!ALLOWED_TOOLS.coach.some((t) => t.startsWith("mcp__")));
	assert.ok(!DEFAULTS.tools.coach.some((t) => t.startsWith("mcp__")));
});

test(".crew.json cannot give the coach Arc or any role another MCP tool; removing Arc turns MCP off", () => {
	const withTools = (role: "coach" | "worker", tools: string[]) => ({ ...DEFAULTS, tools: { ...DEFAULTS.tools, [role]: tools } });
	assert.throws(() => validateConfig(withTools("coach", ["read", "mcp__arc__get_skill"])), /coach may not have/);
	assert.throws(() => validateConfig(withTools("worker", ["read", "mcp__github__create_issue"])), /worker may not have/);
	const narrowed = validateConfig(withTools("worker", ["read", "edit"]));
	assert.ok(piArgs("s", "m/x", narrowed.tools.worker).includes("--no-mcp"));
});

test("PiJsonCollector handles huge streams in chunks without keeping them (live improve crash)", () => {
	const c = new PiJsonCollector();
	const update = JSON.stringify({ type: "message_update", delta: "x".repeat(200_000) }) + "\n";
	for (let i = 0; i < 3000; i++) c.push(update); // ~600 MB in total, never held at once
	const end = JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop", usage: { cost: { total: 0.02 } } } }) + "\n";
	c.push(end.slice(0, 40));
	c.push(end.slice(40));
	const r = c.result();
	assert.equal(r.text, "done");
	assert.ok(Math.abs(r.cost - 0.02) < 1e-9);
});

test("PiJsonCollector rejects a single complete oversized final line (review round 3)", () => {
	const c = new PiJsonCollector();
	c.push('{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"' + "z".repeat(5_100_000) + '"}],"stopReason":"stop"}}\n');
	assert.throws(() => c.result(), /larger than 5 MB/);
});

test("PiJsonCollector refuses an oversized final message instead of keeping it (review round 2)", () => {
	const c = new PiJsonCollector();
	c.push('{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"' + "y".repeat(6_000_000));
	c.push('"}],"stopReason":"stop"}}\n');
	assert.throws(() => c.result(), /larger than 5 MB|no assistant message/);
});

test("PiJsonCollector counts tool calls and the shell commands the permission gate blocked (Pi 1.4 json events)", () => {
	const c = new PiJsonCollector();
	const ev = (o: object) => c.push(JSON.stringify(o) + "\n");
	const call = (id: string, toolName: string, args: object, end: { isError: boolean; text: string; durationMs?: number }) => {
		ev({ type: "tool_execution_start", toolCallId: id, toolName, args });
		ev({ type: "tool_execution_end", toolCallId: id, toolName, result: { content: [{ type: "text", text: end.text }], details: {} }, isError: end.isError, ...(end.durationMs === undefined ? {} : { durationMs: end.durationMs }) });
	};
	// Blocked by the gate: an error result and no durationMs (the tool never ran).
	call("1", "bash", { command: "git add -A" }, { isError: true, text: "Unchecked command (Jev unavailable) (blocked: no UI to confirm): git add -A" });
	call("2", "bash", { command: "git add -A" }, { isError: true, text: "Unchecked command (Jev unavailable) (blocked: no UI to confirm): git add -A" });
	const long = `git commit -m "x"\n${"y".repeat(200)}`;
	call("3", "bash", { command: long }, { isError: true, text: `crew worker may not send work outside (the crew pushes after a human approves): ${long}` });
	// Ran and failed, even with "blocked" in its output: not a gate block.
	call("4", "bash", { command: "npm test" }, { isError: true, text: "1 test blocked, exit 1", durationMs: 900 });
	// Never ran, but not a gate reason; and an allowed edit.
	call("5", "bash", { command: "ls" }, { isError: true, text: "Operation aborted" });
	call("6", "edit", { path: "src/a.ts", oldText: "a", newText: "b" }, { isError: false, text: "ok", durationMs: 3 });
	ev({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" } });
	const r = c.result();
	assert.equal(r.toolCalls, 6);
	assert.deepEqual(r.blocked, ["git add -A", `git commit -m "x" ${"y".repeat(102)}`]);
	assert.equal(r.tier2Blocked, undefined, "nothing refused as Tier 2");
	assert.ok(r.blocked!.every((b) => b.length <= 120 && !/[\r\n]/.test(b)));
});

// Recorded from Pi 1.4.0 (tests/e2e.test.ts first test, --mode json): a Pi upgrade that changes the events breaks this.
test("parses a real Pi 1.4.0 stream", () => {
	const r = parsePiJson(readFileSync(new URL("./fixtures/pi-1.4.0-step.jsonl", import.meta.url), "utf8"));
	assert.equal(r.text, "PLAN OK");
	assert.equal(r.cost, 0);
});

test("plain pi with no northernaut-pi package in Pi's settings: no step starts (#48)", async () => {
	const dir = mkdtempSync(join(tmpdir(), "crew-pidir-"));
	const env = { PI_CODING_AGENT_DIR: dir };
	assert.match(missingGate("pi", env) ?? "", /no northernaut-pi package, so this step would run with no permission gate/);
	assert.match(missingGate("C:\\Users\\me\\AppData\\Roaming\\npm\\pi.cmd", env) ?? "", /no northernaut-pi package/, "the real pi, by any path");
	writeFileSync(join(dir, "settings.json"), JSON.stringify({ packages: ["npm:other-package"] }));
	assert.ok(missingGate("pi", env), "another package is not the gate");
	for (const pkg of ["git:github.com/Northernaut-AI/northernaut-pi", "/opt/tools/northernaut-pi", { source: "npm:northernaut-pi@0.3.0" }]) {
		writeFileSync(join(dir, "settings.json"), JSON.stringify({ packages: [pkg] }));
		assert.equal(missingGate("pi", env), undefined, JSON.stringify(pkg));
	}
	writeFileSync(join(dir, "settings.json"), "{ broken");
	assert.ok(missingGate("pi", env), "a broken settings file fails closed");
	assert.equal(missingGate("pi", { ...env, CREW_PI_NO_EXTENSIONS: "1" }), undefined, "crew-plain on purpose");
	assert.equal(missingGate("/home/me/bin/pi-with-gate", env), undefined, "a wrapper of your own");
	const prev = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		await assert.rejects(new PiEngine("pi").runStep({ role: "worker", sessionId: "s", model: "m/x", tools: ["read"], cwd: ".", prompt: "p" } as never), /no permission gate/);
	} finally {
		if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = prev;
	}
});

test("a step that fails after a reply carries the cost Pi reported (#54)", { skip: process.platform === "win32" }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "crew-cost-"));
	const fake = join(dir, "fake-agent");
	const ev = JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "half" }], usage: { cost: { total: 0.25 } } } });
	writeFileSync(fake, `#!/bin/sh\ncat > /dev/null\necho '${ev}'\nexit 1\n`, { mode: 0o755 });
	const err = await new PiEngine(fake).runStep({ role: "worker", sessionId: "s", model: "m/x", tools: ["read"], cwd: dir, prompt: "p" } as never).then(() => undefined, (e) => e);
	assert.match(String(err?.message), /pi exited 1/);
	assert.equal(err.cost, 0.25);
});

test("PiJsonCollector names the Tier 2 paths the gate refused, for a file change and a command (#99)", () => {
	const c = new PiJsonCollector();
	const ev = (o: object) => c.push(JSON.stringify(o) + "\n");
	const call = (id: string, toolName: string, args: object, text: string) => {
		ev({ type: "tool_execution_start", toolCallId: id, toolName, args });
		ev({ type: "tool_execution_end", toolCallId: id, toolName, result: { content: [{ type: "text", text }], details: {} }, isError: true });
	};
	call("1", "edit", { path: "src/auth/login.ts", oldText: "a", newText: "b" }, "Tier 2 file (blocked: no UI to confirm): src/auth/login.ts");
	call("2", "write", { path: "src/auth/login.ts", content: "x" }, "Tier 2 file (blocked: no UI to confirm): src/auth/login.ts");
	call("3", "bash", { command: "sed -i s/a/b/ migrations/1.sql" }, "Command touches Tier 2 or unchecked path(s): migrations/1.sql (blocked: no UI to confirm): sed -i s/a/b/ migrations/1.sql");
	call("4", "bash", { command: "cd /tmp" }, "Command touches Tier 2 or unchecked path(s): /tmp (outside the project) (blocked: no UI to confirm): cd /tmp");
	ev({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" } });
	const r = c.result();
	assert.deepEqual(r.tier2Blocked, ["src/auth/login.ts", "migrations/1.sql"], "the paths, not the command; not a path outside the project");
	assert.deepEqual(r.blocked, ["sed -i s/a/b/ migrations/1.sql", "cd /tmp"]);
});

/** The ssh agent, askpass and credential helpers of #209, as a shell, VS Code and Git Credential Manager set them. */
const LOGIN_ACCESS_ENV = { SSH_AUTH_SOCK: "/tmp/agent.sock", SSH_ASKPASS: "/usr/bin/ssh-askpass", SSH_ASKPASS_REQUIRE: "force", GIT_ASKPASS: "/x/askpass.sh", GIT_SSH_COMMAND: "ssh -i ~/.ssh/id_work", GCM_CREDENTIAL_STORE: "secretservice", GCM_INTERACTIVE: "auto", VSCODE_GIT_ASKPASS_NODE: "/code/node", VSCODE_GIT_ASKPASS_MAIN: "/code/askpass-main.js", VSCODE_GIT_ASKPASS_EXTRA_ARGS: "", VSCODE_GIT_IPC_HANDLE: "/run/vscode-git.sock", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraheader", GIT_CONFIG_VALUE_0: "Authorization: F-1", GIT_CONFIG_PARAMETERS: "'credential.helper=!x'", VSCODE_IPC_HOOK_CLI: "/run/vscode-ipc.sock" };

test("#209: a Pi step gets no ssh agent, askpass or credential helper, in any letter case on Windows; the rest stays", { skip: process.platform === "win32" ? "the fake Pi is a shell script" : false }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "crew-access-"));
	const fake = join(dir, "fake-agent");
	const ev = JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop" } });
	writeFileSync(fake, `#!/bin/sh\ncat > /dev/null\nenv > "${join(dir, "env")}"\necho '${ev}'\n`, { mode: 0o755 });
	const was = Object.fromEntries(Object.keys(LOGIN_ACCESS_ENV).map((k) => [k, process.env[k]]));
	Object.assign(process.env, LOGIN_ACCESS_ENV, { KEEP_ME: "yes" });
	try {
		await new PiEngine(fake).runStep({ role: "worker", sessionId: "s", model: "m/x", tools: ["read"], cwd: dir, prompt: "p" } as never);
	} finally {
		for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k];
		else process.env[k] = v;
		delete process.env.KEEP_ME;
	}
	const seen = readFileSync(join(dir, "env"), "utf8");
	const crewOwn: Record<string, string> = { GIT_CONFIG_PARAMETERS: "'credential.helper=' 'core.askPass=' 'http.extraHeader='", GCM_INTERACTIVE: "never" }; // #211: crew's no-login values, not yours
	for (const k of Object.keys(LOGIN_ACCESS_ENV)) if (crewOwn[k]) assert.ok(seen.split("\n").includes(`${k}=${crewOwn[k]}`), k);
	else assert.doesNotMatch(seen, new RegExp(`^${k}=`, "m"), k);
	assert.match(seen, /^KEEP_ME=yes$/m);
	const win = stepEnv({ role: "worker", sessionId: "s", model: "m/x", tools: [], prompt: "p", cwd: "/r", resume: false }, { ssh_auth_sock: "/a", Git_AskPass: "/b", gcm_x: "c", Path: "C:\\bin" }, [], "win32");
	assert.deepEqual(Object.keys(win).sort(), ["CREW_ROLE", "GCM_INTERACTIVE", "GIT_CONFIG_PARAMETERS", "GIT_TERMINAL_PROMPT", "Path"]);
	const ci = stepEnv({ role: "worker", sessionId: "s", model: "m/x", tools: [], prompt: "p", cwd: "/r", resume: false }, LOGIN_ACCESS_ENV, ["GH_TOKEN"]);
	assert.deepEqual([ci.GCM_INTERACTIVE, ci.GCM_CREDENTIAL_STORE, ci.SSH_AUTH_SOCK], ["never", undefined, undefined], "a step that drops tokens: crew's own no-login values only");
	assert.match(ci.GIT_SSH_COMMAND ?? "", /IdentityAgent=none/);
});

test("no step of any engine gets RIPGREP_CONFIG_PATH: a person's rg config could make Claude Code's Grep read ignored files", async () => {
	const { claudeEnv } = await import("../src/engines/claude.ts");
	const { durableStepEnv } = await import("../src/engines/durable.ts");
	const req = { role: "worker" as const, sessionId: "s", model: "m/x", tools: [], prompt: "p", cwd: "/r", resume: false };
	const base = { RIPGREP_CONFIG_PATH: "/home/x/.ripgreprc", KEEP_ME: "yes" };
	for (const [name, env] of [["pi", stepEnv(req, base, [])], ["durable", durableStepEnv(req, base)], ["claude", claudeEnv(req, base, {})], ["windows", stepEnv(req, { ripgrep_config_path: "x", KEEP_ME: "yes" }, [], "win32")]] as const) {
		assert.equal(Object.keys(env).some((k) => k.toUpperCase() === "RIPGREP_CONFIG_PATH"), false, name);
		assert.equal(env.KEEP_ME, "yes", name);
	}
});
