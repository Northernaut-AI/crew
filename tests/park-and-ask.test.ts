import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PiJsonCollector } from "../src/engine.ts";
import { grantableAsk, MAX_ASK_CHARS, MAX_ASKS } from "../src/engines/durable-gate.ts";
import type { CommandAsk } from "../src/types.ts";

const JEV_DOWN = (c: string) => `Unchecked command (Jev unavailable) (blocked: no UI to confirm): ${c}`;
const ask = (command: string): CommandAsk => ({ command, reason: "Unchecked command (Jev unavailable)" });

describe("which refusals a person may grant (#101)", () => {
	test("only the gate's Jev asks, from Pi and from the durable engine", () => {
		assert.deepEqual(grantableAsk("npm test", JEV_DOWN("npm test")), ask("npm test"));
		assert.deepEqual(grantableAsk("rm a", "Jev: possibly destructive (42%) (blocked: no UI to confirm): rm a"), { command: "rm a", reason: "Jev: possibly destructive (42%)" });
		assert.deepEqual(grantableAsk("echo a > f", "Unchecked command (blocked: no UI to confirm): echo a > f"), { command: "echo a > f", reason: "Unchecked command" }, "DurableEngine's text");
	});

	test("a dangerous, Tier 2, outbound, crew-state or person-refused block is never grantable", () => {
		for (const reason of [
			"Dangerous command (blocked: no UI to confirm): rm -rf x",
			"Command touches Tier 2 or unchecked path(s): package.json (blocked: no UI to confirm): npm test > package.json",
			"Command touches Tier 2 or unchecked path(s): /tmp (outside the project) (blocked: no UI to confirm): cd /tmp",
			"Tier 2 file (blocked: no UI to confirm): src/auth/a.ts",
			"crew worker may not send work outside (the crew pushes after a human approves): git push",
			"crew worker may not read or change crew's own state (the panel token, settings, job files): bash",
			"Unchecked command (Jev unavailable): not approved",
			"File change with no path (blocked: no UI to confirm): edit",
		]) assert.equal(grantableAsk("x", reason), undefined, reason);
	});

	test("the full command is kept on one line; one longer than the cap is not grantable", () => {
		const long = `npm run build -- ${"a".repeat(300)}`;
		assert.equal(grantableAsk(long, JEV_DOWN(long))?.command, long, "not cut to 120");
		assert.equal(grantableAsk("git commit -m x\n\tmore", JEV_DOWN("x"))?.command, "git commit -m x more");
		const max = "b".repeat(MAX_ASK_CHARS);
		assert.equal(grantableAsk(max, JEV_DOWN(max))?.command, max);
		assert.equal(grantableAsk(`${max}c`, JEV_DOWN("x")), undefined);
	});

	test("Pi's event stream: grantable commands in full, at most MAX_ASKS; the 120-char blocked list as before", () => {
		const c = new PiJsonCollector();
		const ev = (o: object) => c.push(`${JSON.stringify(o)}\n`);
		const call = (id: string, command: string, text: string) => {
			ev({ type: "tool_execution_start", toolCallId: id, toolName: "bash", args: { command } });
			ev({ type: "tool_execution_end", toolCallId: id, toolName: "bash", result: { content: [{ type: "text", text }] }, isError: true });
		};
		const long = `npx vitest run ${"t/".repeat(100)}`;
		call("a", long, JEV_DOWN(long));
		call("b", "rm -rf build", "Dangerous command (blocked: no UI to confirm): rm -rf build");
		for (let i = 0; i < MAX_ASKS + 2; i++) call(`c${i}`, `make t${i}`, JEV_DOWN(`make t${i}`));
		ev({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" } });
		const r = c.result();
		assert.equal(r.asks?.length, MAX_ASKS);
		assert.deepEqual(r.asks?.[0], ask(long));
		assert.ok(!r.asks?.some((a) => a.command === "rm -rf build"), "a dangerous command is no ask");
		assert.equal(r.blocked?.[0], long.slice(0, 120));
		assert.ok(r.blocked?.includes("rm -rf build"));
	});
});
