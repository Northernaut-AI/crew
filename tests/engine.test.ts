import assert from "node:assert/strict";
import { test } from "node:test";
import { ALLOWED_TOOLS, ARC_TOOLS, DEFAULTS } from "../src/config.ts";
import { PiJsonCollector, PiEngine, piArgs } from "../src/engine.ts";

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
