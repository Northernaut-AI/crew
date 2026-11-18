import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { PiEngine, stepEnv } from "../src/engine.ts";
import { runCounted } from "../src/flow-steps.ts";
import { tier2BlockNote } from "../src/flow-stops.ts";
import { Refusals, needsJev, splitRule, tier2Refused, type GateRules } from "../src/engines/durable-gate.ts";
import { GATE_LOG_CAP, gateLogPath, jobGateCounts, prepareGateLog, readGateLog, ruleParkRate } from "../src/gate-log.ts";
import { formatMetrics, outcomeMetrics } from "../src/metrics.ts";
import { PiJsonCollector } from "../src/pi-json.ts";
import { GATE_MARKER } from "../src/pi-markers.ts";
import { outcomeRows } from "../src/panel/ui/metrics.js";
import { stepRequest } from "../src/step-request.ts";
import { Store } from "../src/store.ts";
import type { Job, Step } from "../src/types.ts";
import * as rules from "./fixtures/gate-rules.ts";
import { tempDir } from "./helpers/temp.ts";

const NOW = new Date("2026-11-08T12:00:00Z");
const ID = "j202611081200aaaa";
const ID2 = "j202611081201bbbb";
const cwd = tempDir("crew-gl-cwd-");

/** The refusal note the real gate (the pinned fixture) writes for a shell command run by a crew worker. */
const gateVerdict = (command: string) => rules.commandVerdict({ tool: "bash", input: { command }, cwd, role: "worker", env: { CREW_HOME: tempDir("crew-gl-home-") } });
const logLine = (decision: string, rule: string) => `${JSON.stringify({ tool_use_id: "t", tool: "bash", decision, rule, parts: null, command: "x", tooLong: false, input: {} })}\n`;
const step = (o: Partial<Step> = {}): Step => ({ role: "worker", round: 1, sessionId: `${ID}-worker-r1`, model: "m/x", status: "done", startedAt: "", cost: 0, gateLog: true, ...o });
const job = (id: string, o: Partial<Job> = {}): Job => ({ id, task: "t", repo: "/r/a", branch: "b", status: "done", round: 1, steps: [step()], events: [], costTotal: 1, costCap: 5, createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), ...o });
const writeLog = (home: string, id: string, text: string) => {
	mkdirSync(dirname(gateLogPath(home, id)), { recursive: true });
	writeFileSync(gateLogPath(home, id), text);
};

describe("the gate's ` [rule <id>]` suffix (northernaut-pi c189c06, ADR 0008 phase 2a)", () => {
	test("only the end of a note names the rule: the text of a command in the middle of it does not", () => {
		assert.deepEqual(splitRule("Dangerous command (blocked: no UI to confirm): rm -rf x [rule danger:rm-rf]"), { note: "Dangerous command (blocked: no UI to confirm): rm -rf x", rule: "danger:rm-rf" });
		assert.deepEqual(splitRule("no suffix"), { note: "no suffix" });
		assert.deepEqual(splitRule("a [rule x] b"), { note: "a [rule x] b" }, "in the middle");
		assert.deepEqual(splitRule("echo ' [rule jev]' [rule crew-state]"), { note: "echo ' [rule jev]'", rule: "crew-state" }, "the real suffix is the last one");
		assert.deepEqual(splitRule("x [rule a b]"), { note: "x [rule a b]" }, "an id has no space");
		assert.deepEqual(splitRule(`x [rule ${"a".repeat(65)}]`), { note: `x [rule ${"a".repeat(65)}]` }, "at most 64 characters");
		assert.deepEqual(splitRule("x [rule jev]\n"), { note: "x [rule jev]\n" }, "nothing after the suffix");
	});

	test("every refusal the real gate writes splits into its text and the rule it names", () => {
		for (const command of ["rm -rf build", "git push origin main", "sudo ls", "printenv"]) {
			const v = gateVerdict(command);
			assert.equal(v.verdict, "refuse", command);
			const { note, rule } = splitRule(v.note ?? "");
			assert.equal(rule, v.rule, command);
			assert.ok(!note.includes("[rule "), `${command}: ${note}`);
		}
	});

	test("tier2Refused reads the path of a note that ends with the rule", () => {
		assert.deepEqual(tier2Refused(rules.ruleNote("Tier 2 file (blocked: no UI to confirm): web/x.txt", "tier2")), ["web/x.txt"]);
		assert.deepEqual(tier2Refused(rules.ruleNote("Command touches Tier 2 or unchecked path(s): a.yml, b/c (blocked: no UI to confirm): touch a.yml b/c", "tier2")), ["a.yml", "b/c"]);
		assert.deepEqual(tier2Refused("Tier 2 file (blocked: no UI to confirm): web/x.txt"), ["web/x.txt"], "an older gate's note, as before");
	});

	test("Refusals keeps the rule id of every kind of refusal as data, and the text without it", () => {
		const r = new Refusals();
		const rm = gateVerdict("rm -rf build");
		r.add("bash", rm.note!, "rm -rf build");
		const ask = rules.askVerdict("Unchecked command (Jev unavailable)", "make ci", "jev");
		r.add("bash", ask.note!, "make ci");
		r.add("write", rules.ruleNote("Tier 2 file (blocked: no UI to confirm): web/x.txt", "tier2"));
		r.add("bash", rules.crewStateNote("worker", "bash", "settings.json"), "cat settings.json");
		const out = r.result();
		assert.deepEqual(out.blocked, ["rm -rf build", "make ci", "cat settings.json"]);
		assert.deepEqual(out.crewStateBlocked, ["cat settings.json"]);
		assert.equal(out.refusalRules?.["cat settings.json"], "crew-state");
		assert.deepEqual(out.tier2Blocked, ["web/x.txt"], "the path, with no suffix");
		assert.deepEqual(out.asks, [{ command: "make ci", reason: "Unchecked command (Jev unavailable)", jev: "unavailable", rule: "jev" }]);
		assert.equal(out.refusalRules?.["rm -rf build"], "danger:rm-rf");
		assert.equal(out.refusalRules?.["make ci"], "jev");
		assert.equal(out.refusalRules?.["web/x.txt"], "tier2");
	});

	test("a note with no suffix (an older gate, crew's own copy of the rules) gives no rule and the same text", () => {
		const r = new Refusals();
		r.add("bash", "Unchecked command (blocked: no UI to confirm): make ci", "make ci");
		const out = r.result();
		assert.deepEqual(out.asks, [{ command: "make ci", reason: "Unchecked command" }]);
		assert.equal(out.refusalRules, undefined);
	});

	test("a command that holds the suffix text does not forge a rule for another command", () => {
		const r = new Refusals();
		const command = "echo ' [rule readonly]'";
		r.add("bash", rules.askVerdict("Unchecked command", command, "jev").note!, command);
		assert.equal(r.result().asks?.[0].rule, "jev");
	});

	test("needsJev compares crew's own reason exactly, as before: a command that ends in a rule suffix still goes to Jev", () => {
		const gate = rules as unknown as GateRules;
		const own = (command: string) => `Unchecked command (blocked: no UI to confirm): ${command}`;
		assert.equal(needsJev(own("echo a > f"), "echo a > f", gate, cwd), true);
		assert.equal(needsJev(own("echo a > f [rule danger:rm-rf]"), "echo a > f [rule danger:rm-rf]", gate, cwd), true, "crew's own reason never carries the suffix");
		assert.equal(needsJev(own("echo a > f"), "echo b > f", gate, cwd), false, "another command's refusal");
		assert.equal(needsJev(`${own("echo a > f")} [rule jev]`, "echo a > f", gate, cwd), false, "a note with a suffix is not crew's reason");
		assert.equal(needsJev(undefined, "ls", gate, cwd), false);
	});
});

describe("the Pi stream reads the gate's notes with the suffix", () => {
	const line = (o: unknown) => `${JSON.stringify(o)}\n`;
	const start = (id: string, command: string) => line({ type: "tool_execution_start", toolCallId: id, toolName: "bash", args: { command } });
	const refused = (id: string, text: string) => line({ type: "tool_execution_end", toolCallId: id, toolName: "bash", isError: true, result: { content: [{ type: "text", text }] } });
	const done = line({ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }], usage: { cost: { total: 0 } } } });
	const gate = (details: unknown) => line({ type: "message_end", message: { role: "custom", customType: GATE_MARKER, content: GATE_MARKER, display: false, details } });
	const run = (...lines: string[]) => {
		const c = new PiJsonCollector({ sandbox: false, restricting: {} });
		c.push(lines.join(""));
		return c.result();
	};

	test("a refusal carries its rule on the ask, the blocked line and the Tier 2 path", () => {
		const rm = gateVerdict("rm -rf build");
		const ask = rules.askVerdict("Jev: possibly destructive (45%)", "make ci", "jev");
		const out = run(start("1", "rm -rf build"), refused("1", rm.note!), start("2", "make ci"), refused("2", ask.note!), done);
		assert.deepEqual(out.blocked, ["rm -rf build", "make ci"]);
		assert.deepEqual(out.asks?.map((a) => [a.command, a.reason, a.jev, a.rule]), [["make ci", "Jev: possibly destructive (45%)", 0.45, "jev"]]);
		assert.deepEqual(out.refusalRules, { "rm -rf build": "danger:rm-rf", "make ci": "jev" });
	});

	test("the refusal pattern is tested on the note without the suffix", () => {
		const out = run(start("1", "ls"), refused("1", "something else failed [rule readonly]"), done);
		assert.deepEqual(out.blocked, [], "a tool error with no gate wording is no refusal, whatever it ends with");
	});

	test("the gate marker's schema 3 or later says the gate wrote the step's commands to the log", () => {
		assert.equal(run(gate({ v: 1, version: "0.6.0", schema: 3, rules: "absent", vars: {} }), done).gateLog, true);
		assert.equal(run(gate({ v: 1, version: "0.6.0", schema: 4, vars: {} }), done).gateLog, true, "later");
		assert.equal(run(gate({ v: 1, version: "0.5.0", schema: 2, vars: {} }), done).gateLog, undefined, "the gate of crew phase 1 writes no log");
		assert.equal(run(gate({ v: 1, version: "0.6.0", schema: "3", vars: {} }), done).gateLog, undefined, "only a number counts");
		assert.equal(run(gate({ v: 1, version: null, schema: null, error: "boom" }), done).gateLog, undefined, "a failed marker");
		assert.equal(run(gate({ schema: 3 }), gate({ schema: 3 }), done).gateLog, undefined, "two markers are no evidence");
		assert.equal(run(done).gateLog, undefined, "no marker");
	});

	test("the new marker fields (list, run, listLive, exposes, runsCode, rows, outside, off) change nothing in 2a", () => {
		const fields = { v: 1, version: "0.6.0", schema: 3, rules: "absent", why: null, list: null, run: null, listLive: false, exposes: null, runsCode: null, rows: null, outside: null, off: null, path: null, offIgnored: null, vars: {} };
		const c = new PiJsonCollector({ sandbox: false, restricting: { CREW_TIER2_EXCLUDE: 2 } });
		c.push([gate({ ...fields, vars: { CREW_TIER2_EXCLUDE: { set: true, sent: 2, accepted: 2 } } }), start("1", "ls"), done].join(""));
		assert.equal(c.refused, undefined);
		assert.equal(c.result().gateLog, true);
	});
});

describe("CREW_GATE_LOG is the job's own file in the crew home, never in the worktree", () => {
	test("the path is <crew home>/jobs/<job id>/gate.log", () => {
		const home = tempDir("crew-gl-home-");
		assert.equal(gateLogPath(home, ID), join(home, "jobs", ID, "gate.log"));
		assert.ok(isAbsolute(gateLogPath(home, ID)));
	});

	test("stepRequest sends it and stepEnv sets it, over any value in crew's own environment", () => {
		const home = tempDir("crew-gl-home-");
		const worktree = tempDir("crew-gl-wt-");
		const j = job(ID, { repo: worktree });
		const req = stepRequest(j, step({ status: "running" }), { ...DEFAULTS }, "p", false, home);
		assert.equal(req.gateLog, join(home, "jobs", ID, "gate.log"));
		assert.ok(relative(worktree, req.gateLog!).startsWith(".."), "outside the worktree");
		const env = stepEnv(req, { CREW_GATE_LOG: "/tmp/elsewhere", PATH: "/bin" }, []);
		assert.equal(env.CREW_GATE_LOG, req.gateLog);
		assert.equal(stepEnv({ ...req, gateLog: undefined }, { CREW_GATE_LOG: "/tmp/elsewhere" }, []).CREW_GATE_LOG, undefined, "no path of crew's own reaches a step");
	});

	test("prepareGateLog creates the folder and an empty file, and keeps what is in it", () => {
		const file = gateLogPath(tempDir("crew-gl-home-"), ID);
		assert.equal(prepareGateLog(file), true);
		assert.equal(readFileSync(file, "utf8"), "");
		appendFileSync(file, logLine("allow", "readonly"));
		assert.equal(prepareGateLog(file), true);
		assert.equal(readFileSync(file, "utf8"), logLine("allow", "readonly"));
		const blocked = join(tempDir("crew-gl-home-"), "jobs");
		writeFileSync(blocked, "a file where the folder should be");
		assert.equal(prepareGateLog(join(blocked, ID, "gate.log")), false);
	});

	test("deleting a job deletes its gate log folder", () => {
		const home = tempDir("crew-gl-home-");
		const store = new Store(home);
		store.save(job(ID));
		prepareGateLog(gateLogPath(home, ID));
		store.remove(ID);
		assert.equal(existsSync(join(home, "jobs", ID)), false);
	});
});

describe("reading a gate log: unknown, never zero", () => {
	const text = logLine("allow", "readonly") + logLine("allow", "readonly") + logLine("judge-allow", "jev") + logLine("judge-ask", "jev") + logLine("refuse", "danger:rm-rf") + logLine("refuse", "tier2");

	test("counts by rule and decision", () => {
		const file = join(tempDir("crew-gl-"), "gate.log");
		writeFileSync(file, text);
		const c = readGateLog(file)!;
		assert.equal(c.commands, 6);
		assert.deepEqual(c.byRule.readonly, { allow: 2, judgeAllow: 0, judgeAsk: 0, refuse: 0 });
		assert.deepEqual(c.byRule.jev, { allow: 0, judgeAllow: 1, judgeAsk: 1, refuse: 0 });
		assert.deepEqual(c.byRule["danger:rm-rf"], { allow: 0, judgeAllow: 0, judgeAsk: 0, refuse: 1 });
		assert.equal(ruleParkRate(c.byRule.jev), 0.5);
		assert.equal(ruleParkRate(c.byRule.readonly), 0);
	});

	test("an empty file is zero commands; a missing file is unknown", () => {
		const dir = tempDir("crew-gl-");
		writeFileSync(join(dir, "empty.log"), "");
		assert.deepEqual(readGateLog(join(dir, "empty.log")), { commands: 0, byRule: {} });
		assert.equal(readGateLog(join(dir, "missing.log")), undefined);
	});

	test("a cut-off last line, a broken line, a foreign decision or id, and a log near the 1 MiB cap are unknown", () => {
		const dir = tempDir("crew-gl-");
		const check = (name: string, content: string) => {
			writeFileSync(join(dir, name), content);
			assert.equal(readGateLog(join(dir, name)), undefined, name);
		};
		check("cut", text + logLine("allow", "readonly").slice(0, -12));
		check("broken", `${text}{not json}\n`);
		check("decision", text + logLine("maybe", "readonly"));
		check("id", text + logLine("allow", "no good"));
		check("noid", `${JSON.stringify({ decision: "allow" })}\n`);
		check("no newline", text + logLine("allow", "readonly").slice(0, -1));
		const one = logLine("allow", "readonly");
		const big = join(dir, "big.log");
		writeFileSync(big, one.repeat(Math.ceil((GATE_LOG_CAP - 1000) / one.length)));
		assert.ok(statSync(big).size > GATE_LOG_CAP - 4096 && statSync(big).size <= GATE_LOG_CAP, "whole lines up to the cap");
		assert.equal(readGateLog(big), undefined, "the gate stops writing at the cap: lines may be missing");
		const small = join(dir, "small.log");
		writeFileSync(small, one.repeat(Math.floor((GATE_LOG_CAP - 8192) / one.length)));
		assert.equal(readGateLog(small)?.commands, Math.floor((GATE_LOG_CAP - 8192) / one.length), "a log with room left is known");
	});

	test("a job's counts are unknown when a finished step ran under a gate that writes no log, or when its id is no job id", () => {
		const home = tempDir("crew-gl-home-");
		writeLog(home, ID, text);
		assert.equal(jobGateCounts(job(ID), home)?.commands, 6);
		assert.equal(jobGateCounts(job(ID, { steps: [step(), step({ role: "reviewer", gateLog: undefined })] }), home), undefined, "an older gate wrote nothing for that step");
		assert.equal(jobGateCounts(job(ID, { steps: [step(), step({ status: "failed", gateLog: undefined })] }), home), undefined, "one failed step with no evidence");
		assert.equal(jobGateCounts(job(ID, { steps: [step({ status: "failed", gateLog: undefined })] }), home), undefined, "all steps failed under an older gate: the empty file proves nothing");
		assert.equal(jobGateCounts(job(ID, { steps: [step({ status: "running", gateLog: undefined })] }), home), undefined, "a running step has not ended");
		assert.equal(jobGateCounts(job(ID, { steps: [step({ status: "failed" }), step({ status: "done" })] }), home)?.commands, 6, "every step, failed too, carries the evidence");
		writeLog(home, "../x", text);
		assert.ok(existsSync(join(home, "x", "gate.log")), "a log the id would reach");
		assert.equal(jobGateCounts(job("../x"), home), undefined);
		rmSync(gateLogPath(home, ID));
		assert.equal(jobGateCounts(job(ID), home), undefined, "removed after the step");
	});
});

describe("crew stats: the gate's commands by rule, per job and in total", () => {
	test("sums the known jobs, says how many are unknown, and never counts them as zero", () => {
		const home = tempDir("crew-gl-home-");
		writeLog(home, ID, logLine("allow", "readonly") + logLine("allow", "readonly") + logLine("judge-ask", "jev") + logLine("refuse", "tier2"));
		writeLog(home, ID2, logLine("allow", "readonly") + logLine("judge-allow", "jev"));
		const third = job("j202611081202cccc");
		const old = job("j202611081203dddd", { steps: [step({ gateLog: undefined })] });
		const m = outcomeMetrics([job(ID), job(ID2), third, old], home, { now: NOW });
		assert.equal(m.all.gateKnown, 2);
		assert.equal(m.all.gate?.commands, 6);
		assert.deepEqual(m.all.gate?.byRule.readonly, { allow: 3, judgeAllow: 0, judgeAsk: 0, refuse: 0 });
		assert.deepEqual(m.all.gate?.byRule.jev, { allow: 0, judgeAllow: 1, judgeAsk: 1, refuse: 0 });
		assert.equal(m.jobs[0].gate?.commands, 4, "per job");
		assert.equal(m.jobs[1].gate?.commands, 2);
		assert.equal(m.jobs[2].gate, undefined, "no log: unknown");
		assert.equal(m.jobs[3].gate, undefined, "an older gate: unknown");
		const text = formatMetrics(m);
		assert.match(text, /gate commands: 6 in 2 jobs; 2 jobs unknown \(no complete gate log\)/);
		assert.match(text, /gate decisions: 3 allowed by a rule, 2 judged \(1 asked\), 1 refused/);
		assert.match(text, /rule readonly: 3 allowed, 0 judged \(0 asked\), 0 refused, park rate 0%/);
		assert.match(text, /rule jev: 0 allowed, 2 judged \(1 asked\), 0 refused, park rate 50%/);
		assert.match(text, /rule tier2: 0 allowed, 0 judged \(0 asked\), 1 refused, park rate 100%/);
	});

	test("no known log at all: unknown, not 0", () => {
		const m = outcomeMetrics([job(ID)], tempDir("crew-gl-home-"), { now: NOW });
		assert.equal(m.all.gate, undefined);
		assert.match(formatMetrics(m), /gate commands: unknown/);
		assert.deepEqual(outcomeRows(m.all).filter(([k]) => k === "Gate commands"), [["Gate commands", "unknown"]]);
	});

	test("the panel's outcome rows show the same counts", () => {
		const home = tempDir("crew-gl-home-");
		writeLog(home, ID, logLine("allow", "readonly") + logLine("judge-ask", "jev"));
		const rows = Object.fromEntries(outcomeRows(outcomeMetrics([job(ID), job(ID2)], home, { now: NOW }).all));
		assert.equal(rows["Gate commands"], "2 in 1 job; 1 unknown (no complete gate log)");
		assert.equal(rows["Allowed by a rule"], "1");
		assert.equal(rows["Judged by Jev"], "1 (1 asked)");
		assert.equal(rows["· rule jev"], "0 allowed, 1 judged, 0 refused, park rate 100%");
	});
});

describe("a corrupt log never breaks crew stats or the panel", () => {
	test("a line that is JSON but no object, or half a line, makes the job unknown and throws nothing", () => {
		const home = tempDir("crew-gl-home-");
		const good = logLine("allow", "readonly");
		for (const bad of ["null\n", "[]\n", '"x"\n', "7\n", "true\n", '{"decision":"allow"', '{"decision":"all']) {
			writeLog(home, ID, good + bad);
			assert.equal(readGateLog(gateLogPath(home, ID)), undefined, JSON.stringify(bad));
			const m = outcomeMetrics([job(ID)], home, { now: NOW });
			assert.equal(m.all.gate, undefined);
			assert.match(formatMetrics(m), /gate commands: unknown/);
			assert.deepEqual(outcomeRows(m.all).filter(([k]) => k === "Gate commands"), [["Gate commands", "unknown"]]);
		}
	});
});

describe("the evidence that the gate wrote a step's log (round 2)", () => {
	const marker = JSON.stringify({ type: "message_end", message: { role: "custom", customType: GATE_MARKER, details: { v: 1, schema: 3, vars: {} } } });
	const answer = JSON.stringify({ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }], usage: { cost: { total: 0 } } } });
	/** A PiEngine whose Pi is a script that prints `lines` and exits with `code`. */
	const engine = (lines: string[], code: number) =>
		new PiEngine(process.execPath, 60_000, [], ((_c: string, _a: string[], o: object) => spawn(process.execPath, ["-e", `console.log(${JSON.stringify(lines.join("\n"))}); process.exit(${code})`], o)) as typeof spawn);
	const req = (gateLog?: string) => ({ role: "worker" as const, sessionId: "j1-worker-r1", model: "fauxa/m1", tools: ["read"], prompt: "go", cwd: tempDir("crew-gl-cwd-"), resume: false, ...(gateLog ? { gateLog } : {}) });
	const failure = async (p: Promise<unknown>) => (await p.then(() => assert.fail("expected a failure"), (e: unknown) => e)) as { gateLog?: true };

	test("a finished step has it only when crew gave the step a log and the gate marker says schema 3", async () => {
		const file = gateLogPath(tempDir("crew-gl-home-"), ID);
		assert.equal((await engine([marker, answer], 0).runStep(req(file))).gateLog, true);
		assert.equal((await engine([marker, answer], 0).runStep(req())).gateLog, undefined, "no log was given: the gate wrote none for crew");
		assert.equal((await engine([answer], 0).runStep(req(file))).gateLog, undefined, "no marker");
	});

	test("a failed step has it on its error under the same conditions", async () => {
		const file = gateLogPath(tempDir("crew-gl-home-"), ID);
		assert.equal((await failure(engine([marker], 1).runStep(req(file)))).gateLog, true);
		assert.equal((await failure(engine([marker], 1).runStep(req()))).gateLog, undefined);
		assert.equal((await failure(engine([], 1).runStep(req(file)))).gateLog, undefined);
	});

	test("a log crew could not create is not claimed: the step runs with no CREW_GATE_LOG", async (t) => {
		t.mock.method(console, "error", () => undefined);
		const home = tempDir("crew-gl-home-");
		writeFileSync(join(home, "jobs"), "a file where the folder should be");
		assert.equal((await engine([marker, answer], 0).runStep(req(gateLogPath(home, ID)))).gateLog, undefined);
	});

	test("runCounted keeps the evidence on a step that failed", async () => {
		const j = job(ID, { steps: [], status: "working" });
		const s = step({ status: "running", gateLog: undefined });
		j.steps.push(s);
		const failing = { runStep: () => Promise.reject(Object.assign(new Error("boom"), { gateLog: true })) };
		await assert.rejects(runCounted(failing, tempDir("crew-gl-locks-"), j, s, req(), () => undefined), /boom/);
		assert.equal(s.gateLog, true);
		const plain = step({ status: "running", gateLog: undefined });
		await assert.rejects(runCounted({ runStep: () => Promise.reject(new Error("x")) }, tempDir("crew-gl-locks-"), j, plain, req(), () => undefined), /x/);
		assert.equal(plain.gateLog, undefined);
	});
});

describe("round 2 minors", () => {
	test("prepareGateLog does not write through a link", { skip: process.platform === "win32" }, () => {
		const dir = tempDir("crew-gl-");
		const target = join(dir, "target");
		const file = join(dir, "gate.log");
		symlinkSync(target, file);
		assert.equal(prepareGateLog(file), false);
		assert.equal(existsSync(target), false, "the link's target was not created");
	});

	test("prepareGateLog does not write into a linked job folder (a junction on Windows)", () => {
		const dir = tempDir("crew-gl-");
		const target = join(dir, "elsewhere");
		mkdirSync(target);
		mkdirSync(join(dir, "jobs"));
		symlinkSync(target, join(dir, "jobs", ID), "junction");
		assert.equal(prepareGateLog(gateLogPath(dir, ID)), false);
		assert.equal(existsSync(join(target, "gate.log")), false, "nothing was created through the link");
	});

	test("a Tier 2 path that ends in the suffix text is kept whole, and read once", () => {
		const r = new Refusals();
		r.add("write", rules.ruleNote("Tier 2 file (blocked: no UI to confirm): odd [rule x]", "tier2"));
		assert.deepEqual(r.result().tier2Blocked, ["odd [rule x]"]);
		assert.deepEqual(tier2Refused(rules.ruleNote("Tier 2 file (blocked: no UI to confirm): [rule x]", "tier2")), ["[rule x]"]);
	});

	test("a refusal text that names an Object property has no rule of its own", () => {
		const step: Step = { ...(job(ID).steps[0]), tier2Blocked: ["constructor"], refusalRules: { "web/x.txt": "tier2" } };
		const [j, home] = [job(ID, { riskMap: {} }), tempDir("crew-t2note-")];
		assert.doesNotMatch(tier2BlockNote(step, j, home) ?? "", /rule: function/);
		assert.match(tier2BlockNote({ ...step, tier2Blocked: ["web/x.txt"] }, j, home) ?? "", /web\/x\.txt \(rule: tier2\)/);
	});
});

describe("a refused command that names a Tier 2 path is no refused change (job j2026111311561hws)", () => {
	const refusal = (path: string) => `Command touches Tier 2 or unchecked path(s): ${path} (blocked: no UI to confirm): ls ${path}`;

	test("Refusals keeps the paths of refused file changes apart from the paths a refused command names", () => {
		const r = new Refusals();
		r.add("bash", refusal(".env.example"), "ls .env*");
		assert.deepEqual(r.result().tier2Blocked, [".env.example"]);
		assert.deepEqual(r.result().tier2Files, [], "a command may only list or read the file: an empty list says so, absent means a step from before");
		r.add("write", "Tier 2 file (blocked: no UI to confirm): package.json");
		assert.deepEqual(r.result().tier2Files, ["package.json"]);
		assert.deepEqual(r.result().tier2Blocked, [".env.example", "package.json"]);
	});

	test("tier2BlockNote stops for a refused file change, and for a step from before the field", () => {
		const base: Step = { ...(job(ID).steps[0]), tier2Blocked: [".env.example"] };
		const [j, home] = [job(ID, { riskMap: {} }), tempDir("crew-t2cmd-")];
		assert.match(tier2BlockNote(base, j, home) ?? "", /\.env\.example/);
		assert.match(tier2BlockNote({ ...base, tier2Files: [".env.example"] }, j, home) ?? "", /\.env\.example/);
	});

	test("tier2BlockNote lets the job go on when only commands named the path", () => {
		const step: Step = { ...(job(ID).steps[0]), tier2Blocked: [".env.example"], tier2Files: [] };
		assert.equal(tier2BlockNote(step, job(ID, { riskMap: {} }), tempDir("crew-t2cmd-")), undefined);
	});
});

describe("a compound command allowed part by part (northernaut-pi 8db78da, ADR 0008 phase 3a): the log's `parts` is a list", () => {
	test("the line counts as one command of rule `parts`, in crew stats and in the panel's Outcomes card", () => {
		const home = tempDir("crew-gl-parts-");
		const parts = `${JSON.stringify({ tool_use_id: "t", tool: "bash", decision: "allow", rule: "parts", parts: ["cd", "readonly", "row:crew.allow.0"], command: "cd ./src && cat a.ts && docker context ls", tooLong: false, input: {} })}\n`;
		writeLog(home, ID, logLine("allow", "readonly") + parts + parts);
		assert.deepEqual(readGateLog(gateLogPath(home, ID)), { commands: 3, byRule: { readonly: { allow: 1, judgeAllow: 0, judgeAsk: 0, refuse: 0 }, parts: { allow: 2, judgeAllow: 0, judgeAsk: 0, refuse: 0 } } });
		const m = outcomeMetrics([job(ID)], home, { now: new Date(NOW.getTime() + 60_000) });
		assert.match(formatMetrics(m), /rule parts: 2 allowed, 0 judged \(0 asked\), 0 refused, park rate 0%/);
		assert.ok(outcomeRows(m.all).some(([name, value]) => name === "· rule parts" && /^2 allowed/.test(value)));
	});
});
