import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ALLOWED_TOOLS, ARC_TOOLS, DEFAULTS, validateConfig } from "../src/config.ts";
import { PiJsonCollector, PiEngine, parsePiJson, piArgs } from "../src/engine.ts";

test("piArgs keeps MCP off when a role has no Arc tools", () => {
	const a = piArgs("j-coach-r1", "m/x", ["read", "grep"]);
	assert.ok(a.includes("--no-mcp"));
	assert.equal(a[a.indexOf("--tools") + 1], "read,grep");
});

test("piArgs turns MCP on only for the exact Arc tools listed", () => {
	const a = piArgs("j-worker-r1", "m/x", ["read", ...ARC_TOOLS]);
	assert.ok(!a.includes("--no-mcp"));
	assert.equal(a[a.indexOf("--tools") + 1], ["read", ...ARC_TOOLS].join(","));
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
	assert.ok(r.blocked!.every((b) => b.length <= 120 && !/[\r\n]/.test(b)));
});

// Recorded from Pi 1.4.0 (tests/e2e.test.ts first test, --mode json): a Pi upgrade that changes the events breaks this.
test("parses a real Pi 1.4.0 stream", () => {
	const r = parsePiJson(readFileSync(new URL("./fixtures/pi-1.4.0-step.jsonl", import.meta.url), "utf8"));
	assert.equal(r.text, "PLAN OK");
	assert.equal(r.cost, 0);
});
