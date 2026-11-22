import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { claudeDecision, type ClaudeGateContext, claudeVerdict, gateLogLine } from "../src/engines/claude-gate.ts";
import { copyGateLines, parseGateLog } from "../src/engines/claude-json.ts";
import { type GateRules, gateDecision, gateVerdict, jevAsk, loggedDecision, Refusals } from "../src/engines/durable-gate.ts";
import { newJob } from "../src/flow-new-job.ts";
import { appendGateLine, GATE_LOG_CAP, gateLogPath, prepareGateLog, readGateLog } from "../src/gate-log.ts";
import { sandboxExtensionArgs } from "../src/gate-proof.ts";
import type { RowsApi } from "../src/gate-rows-api.ts";
import { GATE_DANGEROUS } from "../src/gate-rows.ts";
import { gateView } from "../src/gate-view.ts";
import { trialRules } from "../src/improve/trial.ts";
import { FOLDER_DELETERS } from "../src/owner-row-keys.ts";
import { backslashProblem, commandRulesFor, rowsProblem } from "../src/owner-rows.ts";
import { replacedNotes, rulesView, saveChecked } from "../src/panel/rules-save.ts";
import { markerError, PiJsonCollector } from "../src/pi-json.ts";
import { commandRulesSent, GATE_MARKER, ignoredRows, restrictingSent, warnNoGateMarker } from "../src/pi-markers.ts";
import { DEAD_ROW } from "../src/rules-view.ts";
import { checkSettings, readSettings } from "../src/settings.ts";
import type { Job } from "../src/types.ts";
import { PLAN6, tinyCrew } from "./fake-crew.ts";
import { fakePiRepo } from "./fake-job.ts";
import * as gate from "./fixtures/gate-rules.ts";
import { tempDir } from "./helpers/temp.ts";

/** The cleanup of #309, #311 and #313, and the gate pin at northernaut-pi 8db78da. */
const api = gate as unknown as RowsApi;
const rules = gate as unknown as GateRules;
const home = (settings: object) => {
	const dir = tempDir("crew-clean-home-");
	writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
	return dir;
};
const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const marker = (details: unknown) => line({ type: "message_end", message: { role: "custom", customType: GATE_MARKER, content: GATE_MARKER, display: false, details } });
const started = line({ type: "message_start", message: { role: "assistant" } });
const tool = line({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "ls" } });
const done = line({ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }], usage: { cost: { total: 0.01 } } } });

describe("what crew follows of northernaut-pi 8db78da", () => {
	test("doas is dangerous in the gate and in crew's copy", () => {
		assert.equal(gate.isDangerous("doas ls"), true);
		assert.ok(GATE_DANGEROUS.some((r) => r.pattern === String.raw`/\b(sudo|doas)\b/i`));
	});

	test("a row command with a backslash: the save says which row and to write /, and a step does not start", async () => {
		const row = { id: "tool", do: "block" as const, cmd: String.raw`C:\tools\deploy.exe run` };
		assert.equal(gate.parseCommandRules(JSON.stringify({ v: 1, rows: [row] }), {}).status, "unreadable", "the gate reads no \\ in a row's command");
		assert.match(backslashProblem([row]) ?? "", /row "tool": its command holds a \\, which the gate does not read in a row\. Write the path with \//);
		assert.match((await rowsProblem({ commandRows: [row], outsideRows: [], turnedOff: [] }, api)) ?? "", /Write the path with \//);
		const dir = home({});
		await assert.rejects(saveChecked(dir, readSettings(dir), { commandRows: [row] }), /command rows: row "tool": its command holds a \\/);
		assert.deepEqual(readSettings(dir), {}, "nothing was saved");
		const job = newJob("t", tempDir("crew-clean-repo-"), DEFAULTS, {}, home({}));
		await assert.rejects(commandRulesFor(job, home({ commandRows: [row] }), api), /crew refuses this step: .*row "tool": its command holds a \\/);
		assert.equal(backslashProblem([{ id: "ok", do: "block", cmd: "C:/tools/deploy.exe run" }]), undefined);
	});

	const OUTSIDE = { outside: [{ id: "dead", path: "/a", do: "allow" }, { id: "live", path: "/b", do: "allow" }, { id: "asks", path: "/c", do: "ask" }] };
	const env = (v: object): NodeJS.ProcessEnv => ({ CREW_COMMAND_RULES: JSON.stringify({ v: 1, ...v }) });
	const echo = (over: object) => ({ v: 1, version: "0.5.0", schema: 3, rules: "ok", why: null, rows: null, outside: 3, off: null, offIgnored: [], rowsIgnored: [], vars: {}, ...over });
	const refused = (sent: NodeJS.ProcessEnv, details: object) => {
		const rulesSent = commandRulesSent(sent);
		const c = new PiJsonCollector({ sandbox: false, restricting: restrictingSent(sent), ...(rulesSent ? { rules: rulesSent } : {}) });
		c.push(marker(details) + tool);
		return c.refused;
	};

	test("the marker's rowsIgnored: a dead allow row is not counted in outside, and the step still runs", () => {
		assert.deepEqual(commandRulesSent(env(OUTSIDE))?.outsideAllow, ["dead", "live"]);
		assert.equal(refused(env(OUTSIDE), echo({})), undefined, "no dead row");
		assert.equal(refused(env(OUTSIDE), echo({ outside: 2, rowsIgnored: ["dead"] })), undefined, "live plus ignored is what crew sent");
		assert.equal(refused(env(OUTSIDE), echo({ outside: 1, rowsIgnored: ["dead", "live"] })), undefined);
		assert.equal(refused(env(OUTSIDE), echo({ rowsIgnored: undefined })), undefined, "a gate before 8db78da has no such field");
	});

	test("a marker whose counts do not add up, or that ignores a row it may not, parks the step", () => {
		assert.match(refused(env(OUTSIDE), echo({ outside: 2 })) ?? "", /it echoed 2 outside rows \(0 ignored\), crew sent 3/);
		assert.match(refused(env(OUTSIDE), echo({ outside: 3, rowsIgnored: ["dead"] })) ?? "", /it echoed 3 outside rows \(1 ignored\), crew sent 3/);
		for (const bad of [["asks"], ["nope"], ["dead", "dead"], [7], "dead"]) {
			assert.match(refused(env(OUTSIDE), echo({ outside: 2, rowsIgnored: bad })) ?? "", /rowsIgnored .* names a row that is no outside allow row crew sent/, JSON.stringify(bad));
		}
		assert.deepEqual(ignoredRows({ rowsIgnored: ["dead"] }, { outsideAllow: ["dead"] }), ["dead"]);
		assert.equal(ignoredRows({ rowsIgnored: ["asks"] }, { outsideAllow: ["dead"] }), undefined, "an ask or block row is never ignored: that would loosen the step");
	});

	test("a repeated off id: the gate keeps it, so accepted plus ignored is the count crew sent", () => {
		const sent = env({ rows: [{ id: "b", do: "block", cmd: "x y" }], off: ["danger:git-reset-hard", "danger:git-reset-hard", "danger:nope"] });
		const parsed = gate.parseCommandRules(sent.CREW_COMMAND_RULES, {});
		assert.equal(parsed.status, "ok");
		if (parsed.status !== "ok") return;
		assert.equal(refused(sent, echo({ rows: { block: 1, ask: 0, allow: 0 }, outside: null, off: parsed.rules.off.length, offIgnored: parsed.offIgnored })), undefined);
		assert.equal(parsed.rules.off.length + parsed.offIgnored.length, 3);
	});

	test("the Rules view shows an outside row the gate ignores as inactive, with the gate's own check", async (t) => {
		const rows = { outsideRows: [{ id: "dead", path: "/a", do: "allow" }, { id: "live", path: "/b", do: "allow" }] };
		const view = (dead?: (r: { id: string }[]) => string[]) => rulesView(checkSettings(rows), undefined, { schema: 3, rows: gate.GATE_ROWS, readOnly: () => false, ...(dead ? { dead } : {}) });
		const byId = (v: ReturnType<typeof view>, id: string) => v.rows.find((r) => r.id === `row:all folders:${id}`);
		const v = view((r) => r.filter((x) => x.id === "dead").map((x) => x.id));
		assert.equal(byId(v, "dead")?.inactive, DEAD_ROW);
		assert.equal(byId(v, "live")?.inactive, undefined);
		assert.equal(byId(view(), "dead")?.inactive, undefined, "a gate with no such check ignores none");
		// The real check: a junction into crew's home is dead at the gate, and `gateView` asks the installed gate's `deadOutsideRows`.
		const root = tempDir("crew-clean-dead-");
		const [crewHome, shared] = [join(root, "crew-home"), join(root, "shared")];
		for (const d of [crewHome, shared, join(root, "user")]) mkdirSync(d);
		try {
			symlinkSync(crewHome, join(root, "into-crew"), "junction");
		} catch {
			return t.skip("this system refuses the link");
		}
		// The home folder is this test's own: on Windows the temp folder lies inside the real one, and every allow row there would be dead.
		const live = await gateView(fakePiRepo(), { HOME: join(root, "user"), USERPROFILE: join(root, "user"), CREW_HOME: crewHome });
		const saved = [process.env.HOME, process.env.USERPROFILE];
		[process.env.HOME, process.env.USERPROFILE] = [join(root, "user"), join(root, "user")];
		t.after(() => {
			for (const [k, old] of [["HOME", saved[0]], ["USERPROFILE", saved[1]]] as const) old === undefined ? delete process.env[k] : (process.env[k] = old);
		});
		assert.deepEqual(live.dead?.([{ id: "dead", path: join(root, "into-crew"), do: "allow" }, { id: "live", path: shared, do: "allow" }, { id: "asks", path: join(root, "into-crew"), do: "ask" }]), ["dead"]);
	});
});

describe("#309: the phase 1 marker minors", () => {
	test("-e paths come only from a folder whose package.json names northernaut-pi", () => {
		const pi = tempDir("crew-clean-pi-");
		const pkg = join(pi, "git", "github.com", "Northernaut-AI", "northernaut-pi");
		mkdirSync(join(pkg, "extensions"), { recursive: true });
		for (const f of ["permission-gate.ts", "sandbox-bash.ts"]) writeFileSync(join(pkg, "extensions", f), "");
		writeFileSync(join(pi, "settings.json"), JSON.stringify({ packages: ["git:github.com/Northernaut-AI/northernaut-pi"] }));
		assert.equal(sandboxExtensionArgs({ PI_CODING_AGENT_DIR: pi }), undefined, "no package.json: not the gate's folder");
		writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "another-package" }));
		assert.equal(sandboxExtensionArgs({ PI_CODING_AGENT_DIR: pi }), undefined, "another package's files are never loaded as the gate");
		writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "northernaut-pi" }));
		assert.deepEqual(sandboxExtensionArgs({ PI_CODING_AGENT_DIR: pi }), ["--no-extensions", "-e", join(pkg, "extensions", "permission-gate.ts"), "-e", join(pkg, "extensions", "sandbox-bash.ts")]);
		const local = tempDir("crew-clean-local-");
		mkdirSync(join(local, "extensions"));
		for (const f of ["permission-gate.ts", "sandbox-bash.ts"]) writeFileSync(join(local, "extensions", f), "");
		writeFileSync(join(local, "package.json"), JSON.stringify({ name: "decoy" }));
		writeFileSync(join(pi, "settings.json"), JSON.stringify({ packages: [local] }));
		assert.equal(sandboxExtensionArgs({ PI_CODING_AGENT_DIR: pi }), undefined, "a local path entry with both files and another name");
	});

	test("a marker refusal is marked on its error, and the job then keeps no proof of the gate (gateUnseen)", async () => {
		const c = new PiJsonCollector({ sandbox: true, restricting: {} });
		c.push(tool);
		const thrown = (() => {
			try {
				return c.result();
			} catch (e) {
				return e as Error & { markerRefused?: true };
			}
		})();
		assert.equal((thrown as { markerRefused?: true }).markerRefused, true);
		const refusal = () => {
			throw markerError("crew refuses this step: Pi sent no sandbox marker before the first assistant message, so crew cannot see that bash runs in the container");
		};
		const t = tinyCrew({ planner: [refusal, PLAN6] });
		const failed = await t.crew.start("task", "/repo");
		assert.equal(failed.status, "failed");
		assert.equal(t.store.load(failed.id).gateUnseen, true);
		const same = () => {
			throw new Error("crew refuses this step: Pi sent no sandbox marker before the first assistant message, so crew cannot see that bash runs in the container");
		};
		const other = tinyCrew({ planner: [same] });
		assert.equal(other.store.load((await other.crew.start("task", "/repo")).id).gateUnseen, undefined, "only the mark counts, never the words");
	});

	test("the no-gate-marker warning is said once for each job, not once for the process", () => {
		const said: string[] = [];
		const was = console.error;
		console.error = (m: unknown) => void said.push(String(m));
		try {
			for (const job of ["jA", "jA", "jB", "jA", "jB"]) warnNoGateMarker(job);
		} finally {
			console.error = was;
		}
		assert.deepEqual(said, Array(2).fill("crew: Pi sent no northernaut.gate marker (an older northernaut-pi); steps run. Update northernaut-pi."));
	});

	test("gateAdvice reads the markers as they stood at the checkpoint: a gate marker that comes later is no echo", () => {
		const echoing = marker({ v: 1, version: "0.5.0", vars: { CREW_TIER2_EXCLUDE: { set: true, sent: 2, accepted: 2 } } });
		const run = (...lines: string[]) => {
			const c = new PiJsonCollector({ sandbox: false, restricting: {} });
			c.push(lines.join(""));
			return c;
		};
		assert.equal(run(echoing, started, tool, done).gateAdvice({ CREW_TIER2_EXCLUDE: 2 }), undefined, "in time: echoed");
		assert.match(run(started, echoing, tool, done).gateAdvice({ CREW_TIER2_EXCLUDE: 2 }) ?? "", /it sent no gate marker before the first assistant message.*The step ran/, "after the first assistant message");
		assert.match(run(tool, echoing, done).gateAdvice({ CREW_TIER2_EXCLUDE: 2 }) ?? "", /it sent no gate marker/, "after the first tool");
		assert.equal(run(echoing, done).gateAdvice({ CREW_TIER2_EXCLUDE: 2 }), undefined, "a run with no checkpoint reads the stream as it stands");
	});
});

describe("#311: the gate log and rule ids on crew's own gate", () => {
	const root = tempDir("crew-clean-root-");
	const crewHome = tempDir("crew-clean-crew-");
	const input = (command: string, over: object = {}) => ({ tool: "bash", command, cwd: root, role: "worker", crewHome, ...over });

	test("crew's own decision names its rule, for an allow and for a refusal", () => {
		const of = (command: string, over: object = {}) => gateVerdict(input(command, over), rules);
		assert.deepEqual(of("ls"), { rule: "readonly" });
		assert.equal(of("git push origin main").rule, "outbound");
		assert.equal(of("doas ls").rule, "danger");
		assert.equal(of("touch a.txt", { grantedCommands: ["touch a.txt"] }).rule, "grant");
		assert.equal(of("npm run build", { allowedCommands: ["npm run build"] }).rule, "allowed");
		assert.equal(of("echo x > /etc/hosts").rule, "outside");
		assert.equal(of("echo x > package.json", { tier2Globs: ["package.json"] }).rule, "tier2");
		assert.deepEqual([of("touch a.txt").rule, of("touch a.txt").reason], ["jev", "Unchecked command (blocked: no UI to confirm): touch a.txt"]);
		assert.equal(gateVerdict({ tool: "write", path: "a.txt", cwd: root, role: "worker", crewHome }, rules).rule, "none");
		assert.equal(gateVerdict({ tool: "write", path: "x/a.txt", cwd: root, role: "worker", crewHome, tier2Globs: ["x/**"] }, rules).rule, "tier2");
		assert.deepEqual(gateDecision(input("ls"), rules), undefined);
		assert.deepEqual(gateDecision(input("git push origin main"), rules)?.rule, "outbound");
	});

	test("the logged decision: Jev's outcome when Jev was asked, else crew's own; a command left for Jev that nobody asked is a refusal of unchecked", () => {
		const left = gateVerdict(input("touch a.txt"), rules);
		assert.deepEqual(loggedDecision(left, true, undefined), { decision: "judge-allow", rule: "jev" });
		assert.deepEqual(loggedDecision(left, true, "Jev: possibly destructive (90%) (blocked: no UI to confirm): touch a.txt"), { decision: "judge-ask", rule: "jev" });
		assert.deepEqual(loggedDecision(left, false, left.reason), { decision: "refuse", rule: "unchecked" });
		assert.deepEqual(loggedDecision(gateVerdict(input("ls"), rules), false, undefined), { decision: "allow", rule: "readonly" });
		assert.deepEqual(loggedDecision(gateVerdict(input("doas ls"), rules), false, "x"), { decision: "refuse", rule: "danger" });
	});

	test("an ask's rule is the one of crew's own decision: a command that ends with a rule suffix names none", () => {
		const forged = "touch a.txt [rule danger:forged]";
		const refusal = `Unchecked command (blocked: no UI to confirm): ${forged}`;
		assert.equal(jevAsk(forged, refusal)?.rule, "danger:forged", "the Pi gate's note: its own suffix is the last thing in it, so the end is read");
		assert.deepEqual(jevAsk(forged, refusal, false, undefined, { rule: "unchecked" }), { command: forged, reason: "Unchecked command", rule: "unchecked" });
		assert.deepEqual(jevAsk(forged, refusal, false, undefined, {}), { command: forged, reason: "Unchecked command" }, "crew's own text with no rule: none, never the text's");
		const r = new Refusals();
		r.add("bash", refusal, forged, false, undefined, { rule: "jev" });
		r.add("write", "Tier 2 file (blocked: no UI to confirm): docs/x [rule a]", undefined, false, undefined, { rule: "tier2" });
		const out = r.result();
		assert.deepEqual(out.asks, [{ command: forged, reason: "Unchecked command", rule: "jev" }]);
		assert.deepEqual(out.tier2Blocked, ["docs/x [rule a]"], "a path is kept whole: nothing is cut from crew's own text");
		assert.deepEqual(out.refusalRules, { "docs/x [rule a]": "tier2", [forged]: "jev" });
	});

	test("the Claude Code gate: its verdict names the rule, the hook's log line carries it, and a bad rule in a log is dropped", () => {
		const ctx: ClaudeGateContext = { role: "worker", root, pluginDir: join(crewHome, "plugin"), skills: [], crewHome, allowedCommands: [], grantedCommands: ["make all"], tier2Globs: [], tier2Exclude: [] };
		const of = (tool: string, call: object) => claudeVerdict({ tool, input: call, cwd: root }, ctx, rules);
		assert.deepEqual(of("Bash", { command: "ls" }), { rule: "readonly" });
		assert.equal(of("Bash", { command: "make all" }).rule, "grant");
		assert.equal(of("Bash", { command: "git push origin main" }).rule, "outbound");
		assert.equal(of("Bash", { command: "claude -p hi" }).rule, "nested-agent");
		// #337: a command crew only could not read (a $ expansion) is no agent launch, and its log line says so.
		const unread = of("Bash", { command: "cat AGENTS.md | head -50; echo DB_ENGINE=${DB_ENGINE-unset}" });
		assert.equal(unread.rule, "unchecked-expansion");
		assert.match(unread.reason ?? "", /uses a \$ expansion, which crew cannot check for a nested agent: crew could not check it for an agent/);
		assert.doesNotMatch(unread.reason ?? "", /an agent would run/);
		assert.equal(of("Bash", { command: "$(printf claude) -p" }).rule, "nested-agent", "it names claude: an agent launch, still refused");
		assert.equal(of("Bash", { command: "claude -p $x" }).rule, "nested-agent", "a command that names an agent is logged as one, also with a $ expansion");
		assert.equal(of("Bash", { command: "$(printf cl)aude -p" }).rule, "unchecked-expansion", "no agent word crew can see: not read, still refused");
		assert.equal(of("Skill", { skill: "x" }).rule, "skill");
		assert.equal(of("WebFetch", { url: "x" }).rule, "tool");
		assert.equal(of("Bash", {}).rule, "unchecked");
		for (const [tool, call] of [["Bash", { command: "ls" }], ["Bash", { command: "git push origin main" }], ["WebFetch", { url: "x" }]] as const) assert.equal(claudeDecision({ tool, input: call, cwd: root }, ctx, rules), of(tool, call).reason);
		assert.equal(gateLogLine("t1", "Bash", undefined, { command: "ls" }, undefined, "readonly").rule, "readonly");
		assert.equal("rule" in gateLogLine("t1", "Bash", undefined, { command: "ls" }), false);
		const parsed = parseGateLog(['{"tool_use_id":"a","tool":"Bash","decision":"allow","rule":"readonly"}', '{"tool_use_id":"b","tool":"Bash","decision":"deny","rule":"x y"}', '{"tool_use_id":"c","tool":"Bash","decision":"deny","rule":7}'].join("\n"));
		assert.deepEqual(parsed.map((l) => l.rule), ["readonly", undefined, undefined]);
	});

	test("appendGateLine writes one line the counts read; a bad rule, a link, a missing file or a full log write nothing", () => {
		const file = gateLogPath(tempDir("crew-clean-log-"), "j202611120000ab12");
		assert.equal(appendGateLine(file, { tool: "bash", decision: "allow", rule: "readonly", command: "ls" }), false, "no file: crew made none for this step");
		assert.equal(prepareGateLog(file), true);
		assert.equal(appendGateLine(file, { tool: "bash", decision: "allow", rule: "readonly", command: `  ${"x".repeat(300)}  ` }), true);
		assert.equal(appendGateLine(file, { tool: "bash", decision: "judge-ask", rule: "jev", command: "make" }), true);
		assert.equal(appendGateLine(file, { tool: "bash", decision: "refuse", rule: "a rule", command: "make" }), false, "no rule id");
		const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { command: string; parts: null });
		assert.deepEqual([lines.length, lines[0].command, lines[0].parts], [2, "x".repeat(120), null]);
		assert.deepEqual(readGateLog(file), { commands: 2, byRule: { readonly: { allow: 1, judgeAllow: 0, judgeAsk: 0, refuse: 0 }, jev: { allow: 0, judgeAllow: 0, judgeAsk: 1, refuse: 0 } } });
		const full = gateLogPath(tempDir("crew-clean-log-"), "j202611120000cd34");
		mkdirSync(join(full, ".."), { recursive: true });
		writeFileSync(full, "x".repeat(GATE_LOG_CAP - 10));
		assert.equal(appendGateLine(full, { tool: "bash", decision: "allow", rule: "readonly", command: "ls" }), false, "never past the cap");
		assert.equal(statSync(full).size, GATE_LOG_CAP - 10);
		const linked = gateLogPath(tempDir("crew-clean-log-"), "j202611120000ef56");
		mkdirSync(join(linked, "..", "..", "real"), { recursive: true });
		writeFileSync(join(linked, "..", "..", "real", "gate.log"), "");
		try {
			symlinkSync(join(linked, "..", "..", "real"), join(linked, ".."), "junction");
		} catch {
			return; // this system refuses the link
		}
		assert.equal(appendGateLine(linked, { tool: "bash", decision: "allow", rule: "readonly", command: "ls" }), false, "a linked job folder is not written through");
	});

	test("copyGateLines: only Bash lines, each with the hook's rule; a line with no rule, or no hook log, leaves the step without the evidence", () => {
		const dir = tempDir("crew-clean-copy-");
		const hookLog = join(dir, "gate-log.jsonl");
		const jobLog = gateLogPath(dir, "j202611120000ab12");
		const bash = (id: string, over: object) => ({ tool_use_id: id, tool: "Bash", decision: "allow", command: "ls", rule: "readonly", ...over });
		writeFileSync(hookLog, [{ tool_use_id: "r", tool: "Read", decision: "allow", rule: "none" }, bash("a", {}), bash("b", { decision: "deny", rule: "danger", command: "rm -rf x" }), bash("c", { jev: 0.1, rule: "jev", command: "make" }), bash("d", { decision: "deny", jev: "unavailable", rule: "jev", command: "make x" })].map((l) => JSON.stringify(l)).join("\n"));
		assert.equal(copyGateLines(jobLog, hookLog), true);
		assert.deepEqual(readFileSync(jobLog, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { decision: string; rule: string }).map((l) => [l.decision, l.rule]), [["allow", "readonly"], ["refuse", "danger"], ["judge-allow", "jev"], ["judge-ask", "jev"]]);
		assert.equal(copyGateLines(undefined, hookLog), false, "no job log");
		assert.equal(copyGateLines(jobLog, join(dir, "none.jsonl")), false, "no hook log");
		writeFileSync(hookLog, JSON.stringify({ tool_use_id: "a", tool: "Bash", decision: "allow", command: "ls" }));
		assert.equal(copyGateLines(jobLog, hookLog), false, "a Bash line with no rule: unknown, never a short count");
	});
});

describe("#313: the command rows follow-ups", () => {
	const row = (id: string, cmd = `tool ${id}`) => ({ id, do: "block" as const, cmd });
	const many = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => row(`${prefix}${i}`));

	test("improve and bench steps get the owner's rows as a job step does; with none, nothing is sent", async (t) => {
		const was = process.env.CREW_PI_REPO;
		process.env.CREW_PI_REPO = fakePiRepo();
		t.after(() => (was === undefined ? delete process.env.CREW_PI_REPO : (process.env.CREW_PI_REPO = was)));
		const repo = tempDir("crew-clean-repo-");
		const other = tempDir("crew-clean-pi-repo-");
		const dir = home({ commandRows: [row("global")], repos: { [repo]: { commandRows: [row("folder")], outsideRows: [{ id: "apps", path: "/Applications", do: "allow" }] } } });
		const job: Job = { ...newJob("t", repo, DEFAULTS, {}, dir), repo: join(repo, "trial"), baseRepo: repo };
		const sent = JSON.parse((await trialRules(job, dir, repo)).commandRules ?? "{}") as { rows: { id: string }[]; outside?: unknown[]; list: number };
		assert.deepEqual([sent.rows.map((r) => r.id), sent.outside?.length, sent.list], [["global", "folder"], 1, 0]);
		assert.deepEqual(sent, JSON.parse((await commandRulesFor({ ...job, repo, baseRepo: undefined }, dir))?.json ?? "{}"), "the same value a job step in that folder gets");
		const coach = JSON.parse((await trialRules(job, dir, other)).commandRules ?? "{}") as { rows: { id: string }[]; outside?: unknown[] };
		assert.deepEqual([coach.rows.map((r) => r.id), coach.outside], [["global"], undefined], "the coach works in northernaut-pi: the job folder's own rows do not follow it");
		assert.deepEqual(await trialRules(job, home({}), repo), {}, "no rows: no value, as before");
		await assert.rejects(trialRules(job, home({ commandRows: [row("bad", String.raw`C:\x`)] }), repo), /crew refuses this step/, "an unreadable value stops the step");
	});

	test("the 60-row limit counts the rows of all folders and of the folder together, at save", async (t) => {
		const was = process.env.CREW_PI_REPO;
		process.env.CREW_PI_REPO = fakePiRepo();
		t.after(() => (was === undefined ? delete process.env.CREW_PI_REPO : (process.env.CREW_PI_REPO = was)));
		const repo = tempDir("crew-clean-repo-");
		const dir = home({ commandRows: many("g", 40) });
		await assert.rejects(saveChecked(dir, readSettings(dir), { repo, commandRows: many("f", 21) }), /command rows: rows is not a list of at most 60 \(the rows of all folders and of .* count together\)/);
		assert.equal(readSettings(dir).repos, undefined, "nothing was saved");
		const saved = await saveChecked(dir, readSettings(dir), { repo, commandRows: many("f", 20) });
		assert.equal(Object.values(saved.repos ?? {})[0]?.commandRows?.length, 20, "60 together: saved");
		await assert.rejects(saveChecked(dir, readSettings(dir), { commandRows: many("g", 41) }), /command rows: rows is not a list of at most 60 \(the rows of all folders and of .* count together\)/, "a save for all folders counts each folder's set too");
		assert.equal(readSettings(dir).commandRows?.length, 40, "the global rows stay as they were");
		assert.equal((await saveChecked(dir, readSettings(dir), { commandRows: many("g", 39) })).commandRows?.length, 39);
	});

	test("a folder row with the id of an All folders row replaces it there, and the save says so", async (t) => {
		const was = process.env.CREW_PI_REPO;
		process.env.CREW_PI_REPO = fakePiRepo();
		t.after(() => (was === undefined ? delete process.env.CREW_PI_REPO : (process.env.CREW_PI_REPO = was)));
		const repo = tempDir("crew-clean-repo-");
		const dir = home({ commandRows: [row("tf", "terraform apply"), row("other")], outsideRows: [{ id: "apps", path: "/Applications", do: "ask" }] });
		const body = { repo, commandRows: [{ id: "tf", do: "ask", cmd: "terraform apply" }, row("mine")], outsideRows: [{ id: "apps", path: "/Applications", do: "block" }] };
		const saved = await saveChecked(dir, readSettings(dir), body);
		const notes = replacedNotes(saved, body);
		assert.equal(notes.length, 2);
		assert.match(notes[0], /^In .*, the folder's own "tf" of commandRows replaces the All folders row with the same id\.$/);
		assert.match(notes[1], /"apps" of outsideRows replaces the All folders row/);
		assert.deepEqual(replacedNotes(saved, { commandRows: saved.commandRows }).length, 2, "a save for all folders names the folders whose rows replace its own");
		assert.deepEqual(replacedNotes(saved, { repo, tier2: "x" }), [], "a save with no rows says nothing");
		const view = rulesView(saved, repo, { schema: 3, rows: gate.GATE_ROWS, readOnly: () => false });
		assert.match(view.rows.find((r) => r.id === "row:all folders:tf")?.replaced ?? "", /a row of this folder has the same id and replaces it here/);
		assert.equal(view.rows.find((r) => r.id === "row:this folder:tf")?.replaced, undefined);
		const fresh = home({ commandRows: [row("a")] });
		assert.deepEqual(replacedNotes(await saveChecked(fresh, readSettings(fresh), { repo, commandRows: [row("b")] }), { repo, commandRows: [row("b")] }), []);
	});

	test("danger:git-clean is a folder deleter: it cannot be turned off in the file, at save or in the view", async () => {
		assert.ok(FOLDER_DELETERS.includes("danger:git-clean"));
		assert.equal(gate.GATE_ROWS.find((r) => r.id === "danger:git-clean")?.locked, false, "the gate would let an owner turn it off: crew does not");
		assert.throws(() => checkSettings({ turnedOff: ["danger:git-clean"] }), /turnedOff: "danger:git-clean": it deletes folders or untracked files: crew keeps it on, it cannot be turned off/);
		const dir = home({});
		await assert.rejects(saveChecked(dir, readSettings(dir), { turnedOff: ["danger:git-clean"] }), /crew keeps it on/);
		const v = rulesView({}, undefined, { schema: 3, rows: gate.GATE_ROWS, readOnly: () => false });
		const shown = v.rows.find((r) => r.id === "danger:git-clean");
		assert.deepEqual([shown?.canTurnOff, shown?.locked], [undefined, "it deletes folders or untracked files: crew keeps it on, it cannot be turned off"]);
	});
});
