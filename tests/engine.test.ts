import assert from "node:assert/strict";
import { test } from "node:test";
import { PiJsonCollector } from "../src/engine.ts";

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
