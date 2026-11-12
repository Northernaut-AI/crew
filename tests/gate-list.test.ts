import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { LIST_PI_ONLY } from "../src/engine-types.ts";
import { stepEnv } from "../src/engine.ts";
import { ClaudeEngine, RouterEngine } from "../src/engines/claude.ts";
import { newJob } from "../src/flow-new-job.ts";
import { recordStep } from "../src/flow-steps.ts";
import type { RowsApi } from "../src/gate-rows-api.ts";
import { commandRulesFor } from "../src/owner-rows.ts";
import { ownerRulesFor } from "../src/owner-rules.ts";
import { GATE_LIST_RISK, rulesSection, rulesUpdate } from "../src/panel/ui/rules.js";
import { rulesView, saveChecked } from "../src/panel/rules-save.ts";
import { PiJsonCollector } from "../src/pi-json.ts";
import { commandRulesSent, GATE_MARKER, listRunNote, restrictingSent } from "../src/pi-markers.ts";
import { checkSettings, readSettings, updateSettings } from "../src/settings.ts";
import { stepRequest } from "../src/step-request.ts";
import type { Engine, Job, Step, StepRequest, StepResult } from "../src/types.ts";
import * as gate from "./fixtures/gate-rules.ts";
import { tempDir } from "./helpers/temp.ts";

/** The `gateList` setting (northernaut-pi ADR 0008 phase 3, crew #299 item 3): `list: 1` for Pi steps, judged by the pinned gate's own rules (tests/fixtures/gate-rules.ts). */
const api = gate as unknown as RowsApi;
const home = (settings: object) => {
	const dir = tempDir("crew-list-home-");
	writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
	return dir;
};
const job = (over: Partial<Job> = {}): Job => ({ ...newJob("t", tempDir("crew-list-repo-"), DEFAULTS, {}, home({})), ...over });
const step = (): Step => ({ role: "worker", round: 1, sessionId: "s", model: "m", cost: 0, startedAt: "", status: "running" } as unknown as Step);
const parsed = (json: string | undefined) => JSON.parse(json ?? "null") as Record<string, unknown> | null;
const noRead = () => false;

describe("the gateList setting", () => {
	test("true or false, for all folders and for one; a folder's own value wins; off for all folders clears the key", () => {
		assert.throws(() => checkSettings({ gateList: "yes" }), /gateList must be true or false/);
		assert.throws(() => checkSettings({ repos: { "/r": { gateList: 1 } } }), /repos: \/r: gateList must be true or false/);
		assert.equal(ownerRulesFor({}, undefined).gateList, false, "the default is off");
		assert.equal(ownerRulesFor({ gateList: true }, {}).gateList, true);
		assert.equal(ownerRulesFor({ gateList: true }, { gateList: false }).gateList, false);
		assert.equal(ownerRulesFor({}, { gateList: true }).gateList, true);
		const on = updateSettings({}, { gateList: true });
		assert.equal(on.gateList, true);
		assert.ok(!("gateList" in updateSettings(on, { gateList: false })));
		const repo = tempDir("crew-list-folder-");
		assert.deepEqual(Object.values(updateSettings(on, { repo, gateList: false }).repos ?? {}), [{ gateList: false }], "a folder keeps false: it overrides all folders");
		assert.throws(() => updateSettings({}, { gateList: "on" } as never), /gateList must be true or false/);
	});

	test("never from .crew.json: only the settings file of the crew home turns it on", async () => {
		const j = job();
		writeFileSync(join(j.repo, ".crew.json"), JSON.stringify({ gateList: true }));
		assert.equal(await commandRulesFor(j, home({}), api, {}, noRead), undefined);
	});

	test("the panel saves it, and the Rules view answers what applies to the scope", async () => {
		const dir = home({});
		const repo = tempDir("crew-list-folder-");
		await saveChecked(dir, readSettings(dir), { gateList: true });
		assert.equal(readSettings(dir).gateList, true);
		assert.equal(rulesView(readSettings(dir)).gateList, true);
		assert.equal(rulesView(readSettings(dir), repo).gateList, true, "a folder with no own value follows all folders");
		await saveChecked(dir, readSettings(dir), { repo, gateList: false });
		assert.equal(rulesView(readSettings(dir), repo).gateList, false);
		assert.equal(rulesView(readSettings(dir)).gateList, true);
	});

	test("the Rules section has the switch with its risk line, and Save sends the value only when it changed", () => {
		assert.equal(GATE_LIST_RISK, "Compound commands whose every part is read-only run without asking.");
		const off = rulesSection(rulesView({}), "");
		assert.match(off, /<p class="note warn" id="s-gate-list-risk">Compound commands whose every part is read-only run without asking\.<\/p>/);
		assert.match(off, /<input type="checkbox" role="switch" id="s-gate-list" class="switch" aria-describedby="s-gate-list-risk s-gate-list-off s-gate-list-on" data-initial="0" >/);
		assert.match(rulesSection(rulesView({ gateList: true }), ""), /id="s-gate-list"[^>]* data-initial="1" checked>/);
		const same = { approvals: "ask", approvalsInitial: "ask", ticked: [], patterns: "", initialAsk: [], allowed: "", initialAllowed: [] };
		assert.deepEqual(rulesUpdate({ ...same, gateList: false, initialGateList: false }), {});
		assert.deepEqual(rulesUpdate({ ...same, gateList: true, initialGateList: false }), { gateList: true });
		assert.deepEqual(rulesUpdate({ ...same, gateList: false, initialGateList: true }), { gateList: false });
		assert.deepEqual(rulesUpdate(same), {}, "a page without the switch sends nothing");
	});
});

describe("CREW_COMMAND_RULES with gateList on", () => {
	test("no rows: the Pi value is just v, list 1 and run; no value for the other engines", async () => {
		const built = await commandRulesFor(job(), home({ gateList: true }), api, {}, noRead);
		assert.deepEqual(built, { list: '{"v":1,"list":1,"run":0}' });
		assert.equal(parsed((await commandRulesFor(job({ testCommand: "npm test", runTests: true }), home({ gateList: true }), api, {}, noRead))?.list)?.run, 1, "run keeps the allowedFor rule");
		assert.equal(await commandRulesFor(job(), home({ gateList: false }), api, {}, noRead), undefined);
		assert.equal(await commandRulesFor(job({ plain: true }), home({ gateList: true }), api, {}, noRead), undefined, "crew-plain has no gate to read it");
	});

	test("the owner's exact allowed commands go as allow rows (crew.allow.<n>) in the Pi value only; a prefix, an environment reader and a command the gate cannot read do not", async () => {
		const settings = { gateList: true, allowedCommands: ["docker context ls", "flutter test *", "printenv HOME", 'echo ""', "git status"] };
		const reads = (c: string) => c.startsWith("printenv");
		const built = await commandRulesFor(job(), home(settings), api, {}, reads);
		assert.equal(built?.json, undefined, "allowedCommands alone are no rows for another engine");
		assert.deepEqual(parsed(built?.list), { v: 1, list: 1, run: 0, rows: [{ id: "crew.allow.0", do: "allow", cmd: "docker context ls" }, { id: "crew.allow.1", do: "allow", cmd: "git status" }] }); // `echo ""` holds an empty word, which the gate reads in no row
		assert.deepEqual(parsed((await commandRulesFor(job(), home(settings), api, {}))?.list), { v: 1, list: 1, run: 0 }, "no reader: no exact entry is sent (fails closed, #309)");
		for (const over of [{ pushTo: "x" }, { ci: { allowedCommands: [] } }] as unknown as Partial<Job>[]) assert.deepEqual(parsed((await commandRulesFor(job(over), home(settings), api, {}, reads))?.list), { v: 1, list: 1, run: 0 }, `a fix or CI job has no owner commands: ${JSON.stringify(over)}`);
		assert.deepEqual(parsed((await commandRulesFor(job({ askOnly: ["docker *"] }), home(settings), api, {}, reads))?.list)?.rows, [{ id: "crew.allow.0", do: "allow", cmd: "git status" }], "a list mode job's askOnly pattern takes the entry out");
	});

	test("with the owner's rows: the value for every engine is unchanged (list 0), and the Pi value adds list 1 and the allow rows after them", async () => {
		const rows = [{ id: "no-tf", do: "block", cmd: "terraform apply" }];
		const settings = { commandRows: rows, turnedOff: ["danger:git-branch-d"], allowedCommands: ["docker context ls"] };
		const j = job();
		const before = await commandRulesFor(j, home(settings), api, {}, noRead);
		const built = await commandRulesFor(j, home({ ...settings, gateList: true }), api, {}, noRead);
		assert.deepEqual(before, { json: JSON.stringify({ v: 1, list: 0, run: 0, rows, off: ["danger:git-branch-d"] }) });
		assert.equal(built?.json, before?.json);
		assert.deepEqual(parsed(built?.list), { v: 1, list: 1, run: 0, rows: [...rows, { id: "crew.allow.0", do: "allow", cmd: "docker context ls" }], off: ["danger:git-branch-d"] });
	});

	test("allow rows stop at the gate's 60 rows: the owner's own rows are never dropped for them", async () => {
		const rows = Array.from({ length: 58 }, (_, n) => ({ id: `r${n}`, do: "block", cmd: `tool${n} run` }));
		const built = await commandRulesFor(job(), home({ gateList: true, commandRows: rows, allowedCommands: ["a b", "c d", "e f"] }), api, {}, noRead);
		const sent = parsed(built?.list)?.rows as { id: string }[];
		assert.equal(sent.length, 60);
		assert.deepEqual(sent.slice(58).map((r) => r.id), ["crew.allow.0", "crew.allow.1"]);
		assert.equal(api.parseCommandRules(built?.list, {}).status, "ok");
	});

	test("the step's request and environment: Pi sends the list value, and without gateList both are what they were", async () => {
		const settings = { allowedCommands: ["docker context ls"], commandRows: [{ id: "b", do: "block", cmd: "terraform" }] };
		const j = job();
		const [plainHome, listHome] = [home(settings), home({ ...settings, gateList: true })];
		const before = stepRequest(j, step(), DEFAULTS, "p", false, plainHome, noRead, await commandRulesFor(j, plainHome, api, {}, noRead));
		const after = stepRequest(j, step(), DEFAULTS, "p", false, listHome, noRead, await commandRulesFor(j, listHome, api, {}, noRead));
		assert.equal(before.listRules, undefined);
		const { listRules, gateLog: listLog, ...rest } = after;
		const { gateLog: plainLog, ...was } = before;
		assert.deepEqual(rest, was, "everything but listRules (and the job's log path in the other home) is the same request");
		assert.notEqual(listLog, plainLog);
		assert.equal(stepEnv(before, {}, []).CREW_COMMAND_RULES, before.commandRules);
		assert.equal(stepEnv(after, {}, []).CREW_COMMAND_RULES, listRules);
		assert.equal(parsed(listRules)?.list, 1);
		assert.equal(stepEnv({ ...before, commandRules: undefined }, {}, []).CREW_COMMAND_RULES, undefined);
		assert.deepEqual(stepEnv(after, {}, []).CREW_GRANTED_COMMANDS, stepEnv(before, {}, []).CREW_GRANTED_COMMANDS, "the exact command stays a grant too");
	});

	test("an allow row needs the gate's echo like any row; list alone needs no marker", async () => {
		const withRow = { CREW_COMMAND_RULES: (await commandRulesFor(job(), home({ gateList: true, allowedCommands: ["git status"] }), api, {}, noRead))?.list };
		assert.deepEqual(restrictingSent(withRow), { CREW_COMMAND_RULES: 1 });
		assert.deepEqual(restrictingSent({ CREW_COMMAND_RULES: '{"v":1,"list":1,"run":0}' }), {});
	});
});

describe("what the pinned gate does with the value crew builds", () => {
	const repo = tempDir("crew-list-gate-");
	mkdirSync(join(repo, "src"));
	writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
	const env = { PATH: ["/usr/bin", "/bin"].join(delimiter) };
	const verdict = (command: string, rules: string | undefined) => {
		const v = gate.commandVerdict({ tool: "bash", input: { command }, cwd: repo, role: "worker", env: { ...env, ...(rules ? { CREW_COMMAND_RULES: rules } : {}) } });
		return [v.verdict, v.rule, ...("parts" in v && v.parts ? [v.parts.join(",")] : [])].join(" ");
	};
	// Part-by-part allowing is off by the gate's own rule where this process has CDPATH, BASH_ENV or the like (`perPartBlocker`): then every compound command stays with Jev.
	const blocked = gate.perPartBlocker(env, repo, new gate.RealPaths(gate.FS_BUDGET));
	const parts = (list: string) => (blocked ? "judge jev" : `allow parts ${list}`);

	test("a compound of read-only parts is allowed by rule parts with list 1, and judged without it", async () => {
		const built = await commandRulesFor(job({ repo }), home({ gateList: true, allowedCommands: ["docker context ls"], commandRows: [{ id: "no-tf", do: "block", cmd: "terraform apply" }] }), api, {}, noRead);
		const compound = "cd ./src && cat a.ts | grep export";
		assert.equal(verdict(compound, built?.list), parts("cd,readonly,readonly"));
		assert.equal(verdict(compound, built?.json), "judge jev", "list 0: the whole command goes to Jev, as before");
		assert.equal(verdict(compound, undefined), "judge jev");
		assert.equal(verdict("cat src/a.ts && docker context ls", built?.list), parts("readonly,row:crew.allow.0"), "a part may be the owner's exact allowed command");
		assert.equal(verdict("docker context ls", built?.list), "allow row:crew.allow.0");
		assert.equal(verdict("cat src/a.ts && docker ps", built?.list), "judge jev", "an unlisted part keeps the whole with Jev");
		assert.equal(verdict("cat src/a.ts && git push --force", built?.list).split(" ")[0], "refuse", "a hard refusal wins over every part");
		assert.equal(verdict("cat src/a.ts && terraform apply", built?.list), "refuse row:no-tf", "the owner's block row is matched in a part");
	});
});

describe("the gate marker and gateList", () => {
	const sent = commandRulesSent({ CREW_COMMAND_RULES: '{"v":1,"list":1,"run":0}' })!;
	const echo = (over: object = {}) => ({ v: 1, schema: 3, rules: "ok", list: 1, run: 0, listLive: true, path: null, ...over });

	test("listLive true: nothing to say; false: a warning with the marker's path reason, and the step runs", () => {
		assert.equal(listRunNote(echo(), sent), undefined);
		assert.equal(listRunNote(echo({ listLive: false, path: "PATH: project entry /repo/node_modules/.bin" }), sent), "crew: gateList is on, but the gate judges a compound command as a whole in this step (PATH: project entry /repo/node_modules/.bin); the step ran: it only asks more.");
		assert.match(listRunNote(echo({ listLive: false, path: "CDPATH" }), sent) ?? "", /\(CDPATH\)/);
		assert.match(listRunNote(echo({ listLive: undefined }), sent) ?? "", /the installed gate has no part-by-part judgement: update northernaut-pi/, "a gate before 8db78da echoes list and has no listLive");
		assert.match(listRunNote(undefined, sent) ?? "", /the installed gate sent no marker that read it: update northernaut-pi/);
		assert.match(listRunNote(echo({ list: 0 }), sent) ?? "", /did not echo list as sent \(list 0, sent 1\)/);
		assert.equal(listRunNote(echo({ list: 0, listLive: false }), commandRulesSent({ CREW_COMMAND_RULES: '{"v":1,"list":0,"run":0}' })!), undefined, "list 0 was asked for: no warning");
		assert.equal(listRunNote(undefined, commandRulesSent({ CREW_COMMAND_RULES: '{"v":1,"list":0,"run":0}' })!), undefined);
	});

	test("the Pi stream: a step with only list 1 is never refused for its marker, and the note is the collector's", () => {
		const line = (o: unknown) => `${JSON.stringify(o)}\n`;
		const marker = (details: unknown) => line({ type: "message_end", message: { role: "custom", customType: GATE_MARKER, content: GATE_MARKER, display: false, details } });
		const tool = line({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "ls" } });
		const done = line({ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }], usage: { cost: { total: 0.01 } } } });
		const run = (...lines: string[]) => {
			const c = new PiJsonCollector({ sandbox: false, restricting: {}, rules: sent });
			c.push(lines.join(""));
			return c;
		};
		const off = run(marker(echo({ listLive: false, path: "BASH_ENV" })), tool, done);
		assert.equal(off.refused, undefined);
		assert.equal(off.result().text, "ok");
		assert.match(off.rulesNote(sent) ?? "", /as a whole in this step \(BASH_ENV\)/);
		assert.equal(run(marker(echo()), tool, done).rulesNote(sent), undefined);
		assert.match(run(tool, done).rulesNote(sent) ?? "", /sent no marker/);
	});

	test("the note is kept on the step, and the job page shows each note once", () => {
		const j = job();
		const s = step();
		recordStep(j, s, { text: "ok", cost: 0, gateNote: "crew: gateList is on, but ..." });
		assert.equal(s.gateNote, "crew: gateList is on, but ...");
		const clean = step();
		recordStep(j, clean, { text: "ok", cost: 0 });
		assert.ok(!("gateNote" in clean));
		const view = readFileSync(join(import.meta.dirname, "..", "src", "panel", "ui", "thread-view.js"), "utf8");
		assert.ok(view.includes("const notes = [j.note, ...fallbackNotes(j), ...new Set((j.steps ?? []).map((s) => s.gateNote))].filter(Boolean)"), "the details drawer lists the steps' gate notes with the job's note");
	});
});

describe("gateList on the other engines", () => {
	const req = (over: Partial<StepRequest> = {}): StepRequest => ({ role: "worker", sessionId: "j1-worker-r1", model: "anthropic/m", tools: ["bash"], prompt: "p", cwd: tempDir("crew-list-cwd-"), resume: false, ...over });

	test("a Claude Code step says gateList applies to Pi steps; a Pi step of the same job does not", async () => {
		const fake = (name: string): Engine => ({ runStep: async (): Promise<StepResult> => ({ text: name, cost: 0 }) });
		const router = new RouterEngine(fake("claude"), fake("pi"));
		assert.deepEqual(await router.runStep(req({ listRules: '{"v":1,"list":1,"run":0}' })), { text: "claude", cost: 0, gateNote: LIST_PI_ONLY });
		assert.deepEqual(await router.runStep(req()), { text: "claude", cost: 0 });
		assert.deepEqual(await router.runStep(req({ model: "openai/m", listRules: '{"v":1,"list":1,"run":0}' })), { text: "pi", cost: 0 });
		assert.match(LIST_PI_ONLY, /^gateList applies to Pi steps/);
	});

	test("the Claude Code engine does not refuse a step for listRules: only the owner's rows need the Pi engine", async () => {
		const engine = new ClaudeEngine({ home: tempDir("crew-list-claude-") });
		await assert.rejects(engine.runStep(req({ budgetUsd: 1, commandRules: "{}", listRules: "{}" })), /command rows need the Pi engine/);
		await assert.rejects(engine.runStep(req({ listRules: "{}" })), (e: Error) => !/command rows need the Pi engine/.test(e.message) && /no budget/.test(e.message));
	});
});
