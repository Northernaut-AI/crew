import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PiJsonCollector } from "../src/pi-json.ts";
import { commandRulesSent, GATE_MARKER, restrictingSent } from "../src/pi-markers.ts";

/** The gate marker's echo of CREW_COMMAND_RULES (northernaut-pi c189c06 `gateMarker`) and the step it parks (ADR 0008 decision 6 item 4). */
const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const marker = (details: unknown) => line({ type: "message_end", message: { role: "custom", customType: GATE_MARKER, content: GATE_MARKER, display: false, details } });
const tool = line({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "ls" } });
const done = line({ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }], usage: { cost: { total: 0.01 } } } });

const value = (v: object): NodeJS.ProcessEnv => ({ CREW_COMMAND_RULES: JSON.stringify({ v: 1, ...v }) });
const ROWS = { rows: [{ id: "a", do: "block", cmd: "x y" }, { id: "b", do: "ask", cmd: "z w" }, { id: "c", do: "allow", cmd: "ls" }], outside: [{ id: "o", path: "/x", do: "ask" }], off: ["danger:git-clean", "danger:nope"], list: 0, run: 1 };
const echo = (over: object = {}) => ({ v: 1, version: "0.5.0", schema: 3, rules: "ok", why: null, list: 0, run: 1, listFlag: null, rows: { block: 1, ask: 1, allow: 1 }, outside: 1, off: 1, offIgnored: ["danger:nope"], vars: {}, ...over });
const start = (env: NodeJS.ProcessEnv) => {
	const sent = commandRulesSent(env);
	return { sandbox: false, restricting: restrictingSent(env), ...(sent ? { rules: sent } : {}) };
};
const run = (env: NodeJS.ProcessEnv, ...lines: string[]) => {
	const c = new PiJsonCollector(start(env));
	c.push(lines.join(""));
	return c;
};

describe("CREW_COMMAND_RULES and the gate marker", () => {
	test("what crew sent is counted from its own value; off and list/run alone are not restricting", () => {
		assert.deepEqual(commandRulesSent(value(ROWS)), { block: 1, ask: 1, allow: 1, outside: 1, rows: true, off: 2, list: 0, run: 1 });
		assert.deepEqual(restrictingSent(value(ROWS)), { CREW_COMMAND_RULES: 4 });
		assert.deepEqual(restrictingSent(value({ off: ["danger:git-clean"], list: 0, run: 0 })), {}, "an older gate that drops off only asks more");
		assert.deepEqual(restrictingSent({}), {});
	});

	test("a marker that echoes every count crew sent: the step runs", () => {
		const c = run(value(ROWS), marker(echo()), tool, done);
		assert.equal(c.refused, undefined);
		assert.equal(c.result().text, "ok");
	});

	test("no gate marker, or one that failed: parked with CREW_COMMAND_RULES named", () => {
		assert.match(run(value(ROWS), tool).refused ?? "", /the installed gate does not report CREW_COMMAND_RULES \(crew sent 4 rows; it sent no gate marker before the first assistant message\)\. Update northernaut-pi\./);
		assert.match(run(value(ROWS), marker({ v: 1, schema: null, rules: null, error: "boom" }), tool).refused ?? "", /does not report CREW_COMMAND_RULES.*its gate marker failed: boom/);
		assert.throws(() => run(value(ROWS), done).result(), /does not report CREW_COMMAND_RULES/);
	});

	test("rules other than ok, a schema below 3, or no schema: parked", () => {
		assert.match(run(value(ROWS), marker(echo({ rules: "unreadable", why: "v is not 1" })), tool).refused ?? "", /rules unreadable \(v is not 1\)/);
		assert.match(run(value(ROWS), marker(echo({ rules: "absent" })), tool).refused ?? "", /rules absent/);
		assert.match(run(value(ROWS), marker(echo({ schema: 2 })), tool).refused ?? "", /schema 2, below 3/);
		assert.match(run(value(ROWS), marker(echo({ schema: undefined })), tool).refused ?? "", /below 3/);
	});

	test("a count that is not the one crew sent: parked (rows by do, outside, off accepted plus ignored)", () => {
		for (const [over, text] of [
			[{ rows: { block: 0, ask: 1, allow: 1 } }, /echoed rows/],
			[{ rows: { block: 1, ask: 1, allow: 0 } }, /echoed rows/],
			[{ rows: null }, /echoed rows null/],
			[{ outside: 0 }, /echoed 0 outside rows/],
			[{ outside: null }, /outside rows/],
			[{ off: 2 }, /off ids/],
			[{ off: null }, /off ids/],
			[{ offIgnored: [] }, /off ids/],
		] as [object, RegExp][]) {
			assert.match(run(value(ROWS), marker(echo(over)), tool).refused ?? "", text, JSON.stringify(over));
		}
		assert.equal(run(value(ROWS), marker(echo({ off: 0, offIgnored: ["danger:git-clean", "danger:nope"] })), tool).refused, undefined, "accepted plus ignored equals sent");
	});

	test("a field crew did not send is not checked (the gate marker says null for it)", () => {
		const only = value({ rows: [{ id: "a", do: "block", cmd: "x y" }] });
		assert.equal(run(only, marker(echo({ rows: { block: 1, ask: 0, allow: 0 }, outside: null, off: null, offIgnored: [], list: null, run: null })), tool, done).refused, undefined);
	});

	test("two gate markers, or a marker after the first tool: parked", () => {
		assert.match(run(value(ROWS), marker(echo()), marker(echo()), tool).refused ?? "", /2 gate markers/);
		assert.match(run(value(ROWS), tool, marker(echo())).refused ?? "", /does not report CREW_COMMAND_RULES/);
	});

	test("a list or run the gate does not echo as sent only warns", () => {
		const c = run(value(ROWS), marker(echo({ run: 0, list: 1 })), tool, done);
		assert.equal(c.refused, undefined);
		assert.match(c.rulesNote(commandRulesSent(value(ROWS))) ?? "", /did not echo list and run as sent \(list 1, sent 0; run 0, sent 1\).*only asks more/);
		assert.equal(run(value(ROWS), marker(echo()), tool, done).rulesNote(commandRulesSent(value(ROWS))), undefined);
		assert.equal(c.rulesNote(undefined), undefined);
	});

	test("no rows sent: a step with no gate marker runs, as before", () => {
		assert.equal(run({}, tool, done).result().text, "ok");
	});
});
