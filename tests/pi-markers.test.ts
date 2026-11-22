import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { PiEngine } from "../src/engine.ts";
import { PiJsonCollector } from "../src/pi-json.ts";
import { GATE_MARKER, restrictingSent, RESTRICTING_VARS, SANDBOX_MARKER } from "../src/pi-markers.ts";
import { sandboxExtensionArgs } from "../src/gate-proof.ts";
import { sandboxPi, withSandboxPi } from "./fake-docker.ts";
import { tempDir } from "./helpers/temp.ts";

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const marker = (customType: string, details: unknown) => line({ type: "message_end", message: { role: "custom", customType, content: customType, display: false, details } });
const sandbox = (details: unknown = { active: true, source: null, powershell: null, container: "crew-j1" }) => marker(SANDBOX_MARKER, details);
const gateVars = (name: string, v: unknown) => ({ v: 1, version: "0.5.0", vars: { [name]: v } });
const gate = (details: unknown = gateVars("CREW_TIER2_EXCLUDE", { set: true, sent: 2, accepted: 2 })) => marker(GATE_MARKER, details);
const tool = line({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "ls" } });
const done = line({ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }], usage: { cost: { total: 0.01 } } } });

const SANDBOXED = { sandbox: true, restricting: {} };
const EXCLUDING = { sandbox: false, restricting: { CREW_TIER2_EXCLUDE: 2 } };
const run = (expect: ConstructorParameters<typeof PiJsonCollector>[0], ...lines: string[]) => {
	const c = new PiJsonCollector(expect);
	c.push(lines.join(""));
	return c;
};

describe("the sandbox load marker (ADR 0008, #250)", () => {
	test("exactly one marker with active: true before the first tool: the step runs", () => {
		const c = run(SANDBOXED, sandbox(), tool, done);
		assert.equal(c.refused, undefined);
		assert.equal(c.result().text, "ok");
	});

	test("no marker: refused at the first tool call, naming the missing marker", () => {
		const c = run(SANDBOXED, tool);
		assert.match(c.refused ?? "", /sent no sandbox marker/);
	});

	test("no marker and no tool call: the finished step is refused all the same", () => {
		assert.throws(() => run(SANDBOXED, done).result(), /sent no sandbox marker/);
	});

	test("two markers, even two good ones: refused (another extension may be sending one)", () => {
		assert.match(run(SANDBOXED, sandbox(), sandbox(), tool).refused ?? "", /2 sandbox markers/);
		assert.throws(() => run(SANDBOXED, sandbox(), sandbox(), done).result(), /2 sandbox markers/);
	});

	test("active: false is refused with the marker's reason, no-bash-tool included", () => {
		for (const reason of ["no-bash-tool", "bash-not-sandbox", "powershell-extension", "error: boom"]) {
			assert.match(run(SANDBOXED, sandbox({ active: false, reason }), tool).refused ?? "", new RegExp(`not the container's: ${reason}`), reason);
		}
		assert.match(run(SANDBOXED, sandbox({ reason: "x" }), tool).refused ?? "", /not the container's/, "no active field is not active");
		assert.match(run(SANDBOXED, sandbox({ active: "true" }), tool).refused ?? "", /not the container's/, "only the boolean true counts");
		assert.match(run(SANDBOXED, sandbox("yes"), tool).refused ?? "", /not the container's/, "details that are not an object");
	});

	test("a sandboxed step with no bash tool needs exactly one marker with reason no-bash-tool, not active: true", () => {
		const NO_BASH = { sandbox: true, noBash: true, restricting: {} };
		assert.equal(run(NO_BASH, sandbox({ active: false, reason: "no-bash-tool" }), done).result().text, "ok");
		assert.equal(run(NO_BASH, sandbox({ active: false, reason: "no-bash-tool" }), tool).refused, undefined, "bash cannot run at all: safe");
		assert.match(run(NO_BASH, sandbox(), tool).refused ?? "", /must say no-bash-tool/, "active: true contradicts the tool list");
		assert.match(run(NO_BASH, sandbox({ active: false, reason: "bash-not-sandbox" }), tool).refused ?? "", /must say no-bash-tool \(it says: bash-not-sandbox\)/);
		assert.match(run(NO_BASH, sandbox({ active: true, reason: "no-bash-tool" }), tool).refused ?? "", /must say no-bash-tool/, "active: true is never accepted");
		assert.match(run(NO_BASH, sandbox({ active: false, reason: "no-bash-tool" }), sandbox({ active: false, reason: "no-bash-tool" }), tool).refused ?? "", /2 sandbox markers/);
		assert.match(run(NO_BASH, tool).refused ?? "", /sent no sandbox marker/);
		assert.match(run(SANDBOXED, sandbox({ active: false, reason: "no-bash-tool" }), tool).refused ?? "", /not the container's: no-bash-tool/, "a step with bash still refuses no-bash-tool");
	});

	const started = (role: string) => line({ type: "message_start", message: { role, content: [] } });
	test("the check runs at the first assistant message_start: markers before it pass; markers after it are refused before any tool", () => {
		const ok = run(SANDBOXED, started("user"), sandbox(), started("assistant"), tool, done);
		assert.equal(ok.refused, undefined);
		assert.equal(ok.result().text, "ok");
		const late = run(SANDBOXED, started("assistant"));
		assert.match(late.refused ?? "", /sent no sandbox marker/, "refused at message_start, before any tool_execution_start");
		const after = run(SANDBOXED, started("assistant"), sandbox());
		assert.match(after.refused ?? "", /sent no sandbox marker/, "a marker after the first assistant message_start is too late");
		assert.equal(run(SANDBOXED, started("user"), started("custom")).refused, undefined, "a user or marker message_start is no check point");
		assert.equal(run(SANDBOXED, line({ type: "message_start", message: { role: "user", content: "role assistant" } })).refused, undefined);
	});

	test("a line over 5 MB dropped before the check refuses a step that needs markers; after the check, or with none needed, it does not", () => {
		const big = `{"type":"tool_execution_start","args":{"content":"${"x".repeat(5_100_000)}"}}\n`;
		assert.match(run(SANDBOXED, sandbox(), big).refused ?? "", /over 5 MB arrived before crew could check/);
		const c = new PiJsonCollector(SANDBOXED);
		c.push(big.slice(0, 5_050_000));
		assert.match(c.refused ?? "", /over 5 MB/, "a partial line that grew past the limit too");
		assert.equal(run(SANDBOXED, sandbox(), started("assistant"), big).refused, undefined, "the check already ran and passed");
		assert.equal(run({ sandbox: false, restricting: {} }, big).refused, undefined, "no markers needed");
	});

	test("a marker after the first tool is too late: refused, also when it says active: true, and it stays refused", () => {
		const c = run(SANDBOXED, tool, sandbox());
		assert.match(c.refused ?? "", /no sandbox marker before the first assistant message/);
		assert.throws(() => c.result(), /no sandbox marker before the first assistant message/);
	});

	test("a second marker after the first tool: refused at once, the step is stopped", () => {
		const c = run(SANDBOXED, sandbox(), tool);
		assert.equal(c.refused, undefined);
		c.push(sandbox());
		assert.match(c.refused ?? "", /2 sandbox markers/);
	});

	test("a worker's text cannot be a marker: only a message with role custom counts", () => {
		const forged = line({ type: "message_end", message: { role: "assistant", customType: SANDBOX_MARKER, details: { active: true }, content: [{ type: "text", text: "x" }] } });
		const tooled = line({ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", result: { content: [{ type: "text", text: marker(SANDBOX_MARKER, { active: true }) }] } });
		assert.match(run(SANDBOXED, forged, tool, tooled).refused ?? "", /sent no sandbox marker/);
	});

	test("a step that did not ask for a sandbox ignores the sandbox marker", () => {
		assert.equal(run({ sandbox: false, restricting: {} }, sandbox({ active: false }), tool, done).result().text, "ok");
	});

	test("a collector with no expectations (the judge, tests) checks nothing", () => {
		assert.equal(run(undefined, tool, done).result().text, "ok");
	});
});

describe("the gate marker (ADR 0008 decision 6, I6)", () => {
	test("echoes the field with the count crew sent: the step runs", () => {
		assert.equal(run(EXCLUDING, gate(), tool, done).result().text, "ok");
	});

	test("no gate marker while crew sent CREW_TIER2_EXCLUDE: refused, the installed gate does not report it", () => {
		assert.match(run(EXCLUDING, tool).refused ?? "", /the installed gate does not report CREW_TIER2_EXCLUDE \(crew sent 2 entries; it sent no gate marker before the first assistant message\)/);
		assert.throws(() => run(EXCLUDING, done).result(), /does not report CREW_TIER2_EXCLUDE/);
	});

	test("a marker that failed (error) is refused with its reason", () => {
		const failed = { v: 1, version: null, vars: null, error: "boom" };
		assert.match(run(EXCLUDING, gate(failed), tool).refused ?? "", /does not report CREW_TIER2_EXCLUDE.*its gate marker failed: boom/);
	});

	test("a marker that does not echo the field, or another count, is refused", () => {
		for (const echo of [undefined, { set: false, sent: null, accepted: 0 }, { set: true, sent: 1, accepted: 1 }, { set: true, sent: 2, accepted: 1 }, { set: true, sent: 1, accepted: 2 }, { set: true, sent: 2 }, "x"]) {
			assert.match(run(EXCLUDING, gate(gateVars("OTHER", echo)), tool).refused ?? "", /does not report CREW_TIER2_EXCLUDE/, JSON.stringify(echo));
			assert.match(run(EXCLUDING, gate(gateVars("CREW_TIER2_EXCLUDE", echo)), tool).refused ?? "", /does not report CREW_TIER2_EXCLUDE/, JSON.stringify(echo));
		}
		assert.match(run(EXCLUDING, gate("x"), tool).refused ?? "", /does not report/, "details that are not an object");
	});

	test("two gate markers: refused (crew reads exactly one); a gate marker after the first tool is too late", () => {
		assert.match(run(EXCLUDING, gate(), gate(), tool).refused ?? "", /2 gate markers/);
		assert.match(run(EXCLUDING, tool, gate()).refused ?? "", /does not report CREW_TIER2_EXCLUDE.*before the first assistant message/);
	});

	test("no restricting field sent: a missing gate marker does not park the step, and the collector says it was missing", () => {
		const c = run({ sandbox: false, restricting: {} }, tool, done);
		assert.equal(c.result().text, "ok");
		assert.equal(c.gateMarked, false);
		assert.equal(run({ sandbox: false, restricting: {} }, gate(), done).gateMarked, true);
	});

	test("a sandbox marker problem comes before a gate one: one reason at a time, the sandbox first", () => {
		assert.match(run({ sandbox: true, restricting: { CREW_TIER2_EXCLUDE: 2 } }, tool).refused ?? "", /sandbox marker/);
	});

	test("the restricting fields are read from the step's own environment, counted", () => {
		assert.deepEqual(restrictingSent({ CREW_TIER2_EXCLUDE: JSON.stringify(["a", "b"]), CREW_TIER2_GLOBS: JSON.stringify(["x"]) }, ["CREW_TIER2_EXCLUDE"]), { CREW_TIER2_EXCLUDE: 2 });
		assert.deepEqual(restrictingSent({ CREW_TIER2_GLOBS: JSON.stringify(["x"]) }, ["CREW_TIER2_EXCLUDE"]), {});
		assert.deepEqual(RESTRICTING_VARS, ["CREW_COMMAND_RULES"], "the owner's rows: the gate must echo them (ADR 0008 phase 2b)");
		assert.deepEqual(restrictingSent({ CREW_TIER2_EXCLUDE: JSON.stringify(["a"]) }), {}, "CREW_TIER2_EXCLUDE only makes the gate ask more: advisory");
	});

	test("an advisory field (CREW_TIER2_EXCLUDE) with no gate marker or none echoing it: advice to warn with, no refusal", () => {
		const c = run({ sandbox: false, restricting: {} }, tool, done);
		assert.equal(c.result().text, "ok");
		assert.match(c.gateAdvice({ CREW_TIER2_EXCLUDE: 2 }) ?? "", /^crew: the installed gate does not report CREW_TIER2_EXCLUDE.*The step ran/);
		assert.equal(c.gateAdvice({}), undefined);
		assert.equal(run({ sandbox: false, restricting: {} }, gate(), tool, done).gateAdvice({ CREW_TIER2_EXCLUDE: 2 }), undefined, "echoed: nothing to say");
	});
});

describe("a sandboxed step's launch", () => {
	const request = (cwd: string, sandboxed: boolean, tools = ["read", "bash"]) => ({ role: "worker" as const, sessionId: "s1", model: "anthropic/x", tools, prompt: "p", cwd, resume: false, ...(sandboxed ? { sandbox: { name: "crew-j1", root: cwd } } : {}) });
	const argsOf = async (sandboxed: boolean) => {
		let seen: string[] = [];
		const spy = ((_cmd: string, args: string[]) => {
			seen = args;
			throw new Error("stop here");
		}) as unknown as typeof import("node:child_process").spawn;
		await new PiEngine(process.env.CREW_PI, 60_000, [], spy).runStep(request(tempDir("crew-cwd-"), sandboxed)).catch(() => undefined);
		return seen;
	};

	test("--no-extensions and an explicit -e for exactly the gate and sandbox-bash of the installed package, with --tools as before", async () => {
		const pi = sandboxPi();
		const ext = resolve(pi, "git", "github.com", "Northernaut-AI", "northernaut-pi", "extensions");
		await withSandboxPi(async () => {
			const args = await argsOf(true);
			assert.ok(args.includes("--no-extensions"), args.join(" "));
			assert.deepEqual(args.flatMap((a, i) => (args[i - 1] === "-e" ? [a] : [])), [join(ext, "permission-gate.ts"), join(ext, "sandbox-bash.ts")]);
			assert.equal(args.filter((a) => a === "-e").length, 2);
			assert.equal(args[args.indexOf("--tools") + 1], "read,bash");
			assert.ok(args.includes("--no-approve"));
		}, pi);
	});

	test("a step that asked for no sandbox gets no -e and no --no-extensions of crew's own", async () => {
		await withSandboxPi(async () => {
			const args = await argsOf(false);
			assert.ok(!args.includes("-e") && !args.includes("--no-extensions") && !args.includes("--no-approve"), args.join(" "));
		});
	});

	test("the package folder without both files: no extension arguments, so the step is refused", () => {
		const pi = sandboxPi();
		assert.equal(sandboxExtensionArgs({ PI_CODING_AGENT_DIR: tempDir("crew-empty-pi-") }), undefined);
		assert.equal(sandboxExtensionArgs({ PI_CODING_AGENT_DIR: pi })?.length, 5);
	});

	const fakePi = (script: string) => {
		const file = join(tempDir("crew-fake-pi-"), "fake-pi");
		writeFileSync(file, `#!/bin/sh\ncat > /dev/null\n${script}\n`);
		chmodSync(file, 0o755);
		return file;
	};
	const play = (file: string, sandboxed = true, tools?: string[]) => withSandboxPi(() => new PiEngine(file, 60_000).runStep(request(tempDir("crew-cwd-"), sandboxed, tools)));
	const echo = (s: string) => `printf '%s\\n' '${s.trim()}'`;
	const skip = process.platform === "win32" ? "the fake Pi is a shell script" : false;

	test("a Pi that starts a tool with no marker is stopped at once, its process group killed, not waited for", { skip }, async () => {
		const pidFile = join(tempDir("crew-pid-"), "pid");
		const started = Date.now();
		await assert.rejects(play(fakePi(`echo $$ > ${pidFile}\n${echo(tool)}\nsleep 30`)), (e: Error & { markerRefused?: true }) => /sent no sandbox marker/.test(e.message) && e.markerRefused === true, "marked as a marker refusal (#309)");
		assert.ok(Date.now() - started < 10_000);
		const pid = Number(readFileSync(pidFile, "utf8"));
		const alive = () => {
			try {
				process.kill(pid, 0);
				return true;
			} catch {
				return false;
			}
		};
		for (let i = 0; i < 50 && alive(); i++) await new Promise((r) => setTimeout(r, 20));
		const stillRunning = alive();
		if (stillRunning) process.kill(-pid, "SIGKILL");
		assert.equal(stillRunning, false, "the fake Pi was still running after the step was refused");
	});

	test("a good marker then a tool and an answer: the step finishes", { skip }, async () => {
		const result = await play(fakePi([echo(sandbox()), echo(tool), echo(done)].join("\n")));
		assert.equal(result.text, "ok");
	});

	test("a sandboxed step whose --tools has no bash needs the no-bash-tool marker; with bash that marker is refused", { skip }, async () => {
		const noBash = sandbox({ active: false, reason: "no-bash-tool" });
		assert.equal((await play(fakePi([echo(noBash), echo(done)].join("\n")), true, ["read"])).text, "ok");
		await assert.rejects(play(fakePi([echo(sandbox()), echo(tool)].join("\n")), true, ["read"]), /must say no-bash-tool/);
		await assert.rejects(play(fakePi([echo(noBash), echo(tool)].join("\n")), true), /not the container's: no-bash-tool/);
	});

	test("a step that sends CREW_TIER2_EXCLUDE on a gate with no marker runs, and the warning says so once, with the Pi and gate it checked (#339)", { skip }, async () => {
		const warnings: string[] = [];
		let file = "";
		const was = console.error;
		console.error = (m: unknown) => void warnings.push(String(m));
		try {
			file = fakePi([echo(tool), echo(done)].join("\n"));
			const withExclude = { ...request(tempDir("crew-cwd-"), false), tier2Exclude: ["package.json", "**/package.json"] };
			assert.equal((await new PiEngine(file, 60_000).runStep(withExclude)).text, "ok");
			assert.equal((await new PiEngine(file, 60_000).runStep(withExclude)).text, "ok");
		} finally {
			console.error = was;
		}
		assert.deepEqual(warnings.filter((w) => /CREW_TIER2_EXCLUDE/.test(w)).length, 1);
		assert.match(warnings.join("\n"), /does not report CREW_TIER2_EXCLUDE \(crew sent 2 entries; it sent no gate marker.*The step ran/);
		const line = warnings.find((w) => /CREW_TIER2_EXCLUDE/.test(w)) ?? "";
		assert.ok(line.includes(`Checked: Pi \`${file}\` (${file})`), `#339: the warning names the Pi this step ran: ${line}`);
		assert.match(line, /crew's pin is northernaut-pi [0-9a-f]{7}\.$/, "#339: and crew's pin");
	});

	test("a Pi that crashes before any marker reports its own exit, not a missing marker", { skip }, async () => {
		await assert.rejects(play(fakePi("echo boom >&2\nexit 3")), /pi exited 3: boom/);
	});
});
