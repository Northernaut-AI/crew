import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { newJob } from "../src/flow-new-job.ts";
import type { RowsApi } from "../src/gate-rows-api.ts";
import { commandRulesFor, rowsProblem } from "../src/owner-rows.ts";
import { stepRequest } from "../src/step-request.ts";
import { LIST_GROUP, LIST_OFF, OFF_RISK, rulesSection } from "../src/panel/ui/rules.js";
import { rulesView, saveChecked } from "../src/panel/rules-save.ts";
import { PiJsonCollector } from "../src/pi-json.ts";
import { commandRulesSent, GATE_MARKER, listLiveNote, listRunNote, NO_CLASS_X } from "../src/pi-markers.ts";
import { PI_PIN } from "../src/rules-age.ts";
import { readSettings, updateSettings } from "../src/settings.ts";
import type { Job, Step } from "../src/types.ts";
import * as gate from "./fixtures/gate-rules.ts";
import { tempDir } from "./helpers/temp.ts";

/** The allow list since northernaut-pi e9a7596 (ADR 0008 phase 3b), at CI's pin 766fc32 (3c adds class X, ADR 0010 drops list:sed): its rows in the Rules view, in `turnedOff`, and the marker's `listClasses`. */
const api = gate as unknown as RowsApi;
const view = { schema: gate.GATE_RULES_SCHEMA, rows: gate.GATE_ROWS, readOnly: () => false };
const home = (settings: object) => {
	const dir = tempDir("crew-3b-home-");
	writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
	return dir;
};
const job = (over: Partial<Job> = {}): Job => ({ ...newJob("t", tempDir("crew-3b-repo-"), DEFAULTS, {}, home({})), ...over });
const parsed = (json: string | undefined) => JSON.parse(json ?? "null") as { off?: string[]; list?: number; run?: number } | null;
const noRead = () => false;
const LIST_IDS = ["find", "uniq", "cut", "tr", "nl", "diff", "cmp", "stat", "file", "basename", "dirname", "realpath", "du", "df", "date", "uname", "arch", "whoami", "docker-ps", "docker-images", "docker-info", "docker-version", "docker-context-ls", "docker-volume-ls", "docker-network-ls", "gofmt", "npm-test", "npm-run", "pnpm-test", "pnpm-run", "yarn-test", "yarn-run", "yarn", "npx", "make", "pytest", "python-pytest", "python3-pytest", "go-test", "go-vet", "go-build", "cargo-test", "cargo-check", "cargo-clippy", "cargo-build", "cargo-fmt", "rustfmt", "tsc", "flutter-test", "flutter-analyze", "dart-test", "dart-analyze", "eslint", "prettier", "mypy", "ruff"].map((n) => `list:${n}`);

describe("the gate pin at northernaut-pi (ADR 0010: nested-repo, worktree-delete; list:sed gone)", () => {
	test("the pin, CI's two checkouts and the fixture name the same commit; the schema is 6", () => {
		const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
		assert.match(PI_PIN, /^[0-9a-f]{40}$/);
		assert.equal(read(".github/workflows/ci.yml").split(`ref: ${PI_PIN}`).length, 3, "both checkouts");
		assert.ok(read("tests/fixtures/gate-rules.ts").split("\n")[0].includes(`at commit ${PI_PIN.slice(0, 7)} (crew#338`), "the fixture's header");
		assert.equal(gate.GATE_RULES_SCHEMA, 6);
		assert.ok(gate.GATE_ROWS.some((r) => r.id === "nested-repo") && gate.GATE_ROWS.some((r) => r.id === "worktree-delete"));
	});

	test("the pinned gate has 56 allow-list rows (26 R and T, 30 X), none locked, and no sed, xargs, column, sw_vers, shfmt or dart format row", () => {
		const rows = gate.GATE_ROWS.filter((r) => r.kind === "list");
		assert.deepEqual(rows.map((r) => r.id), LIST_IDS);
		assert.ok(rows.every((r) => r.locked === false && r.reason.length > 0));
		assert.deepEqual(gate.LIST_CLASSES, ["R", "T"], "X is named per step, only when the gate lets it apply");
		assert.ok(!rows.some((r) => /dart-format/.test(r.id)), "#273: dart format is not listed");
	});
});

describe("the allow list in the Rules view", () => {
	test("each list row is a gate row that allows, with the gate's reason, and can be turned off; no other gate row changed", () => {
		const rows = rulesView({ turnedOff: ["list:nl"] }, undefined, view).rows.filter((r) => r.source === "gate");
		const listed = rows.filter((r) => r.kind === "list");
		assert.deepEqual(listed.map((r) => r.id), LIST_IDS);
		assert.ok(listed.every((r) => r.action === "allow" && r.canTurnOff === true && !r.locked));
		assert.deepEqual(listed.find((r) => r.id === "list:nl"), { id: "list:nl", source: "gate", action: "allow", kind: "list", pattern: "list:nl", reason: "nl with the options the gate knows only reads", canTurnOff: true, off: true });
		assert.equal(listed.find((r) => r.id === "list:gofmt")?.reason, "gofmt formats files inside the project");
		assert.ok(rows.filter((r) => r.kind !== "list" && r.id !== "worktree-delete").every((r) => r.action !== "allow"), "a row of another kind still refuses or asks");
		assert.equal(rows.find((r) => r.id === "worktree-delete")?.action, "allow", "but worktree-delete allows (crew#389)");
		const folder = tempDir("crew-3b-folder-");
		const inFolder = rulesView(updateSettings({ turnedOff: ["list:nl"] }, { repo: folder, turnedOff: ["list:du"] }), folder, view).rows;
		assert.equal(inFolder.find((r) => r.id === "list:nl")?.inherited, true, "off for all folders shows in a folder");
		assert.equal(inFolder.find((r) => r.id === "list:du")?.off, true, "and the folder's own");
	});

	test("the section shows them in their own group, with what turning one off does; the group is absent with a gate that has no list", () => {
		const html = rulesSection(rulesView({ turnedOff: ["list:nl"] }, undefined, view), "");
		assert.equal(LIST_GROUP, "Allow list (with compound commands per part)");
		const group = html.slice(html.indexOf(`<summary>${LIST_GROUP} (56)</summary>`));
		assert.ok(group.startsWith("<summary>"), "the group with its count");
		assert.match(group, /<li data-rule="list:nl"><span class="chip">Gate<\/span> <code>list:nl<\/code> <span class="chip">Allowed<\/span> <span class="muted">nl with the options the gate knows only reads<\/span> <label class="check"><input type="checkbox" data-off-id="list:nl" checked> /);
		assert.equal((group.match(/data-off-id="list:/g) ?? []).length, 56, "a checkbox for each");
		assert.ok(!group.includes('data-rule="danger:'), "no refusing row in it");
		const locked = html.slice(html.indexOf("<summary>Gate, locked"), html.indexOf(`<summary>${LIST_GROUP}`));
		assert.ok(locked.includes('data-rule="danger:') && !locked.includes('data-rule="list:'), "and no list row among the refusing rows");
		assert.ok(html.includes(`<p class="muted" id="s-list-off">${LIST_OFF}</p>`));
		assert.match(LIST_OFF, /only with gateList on.*A row you turn off goes to Jev again/);
		const none = rulesSection(rulesView({}, undefined, { ...view, rows: gate.GATE_ROWS.filter((r) => r.kind !== "list") }), "");
		assert.ok(!none.includes(LIST_GROUP) && !none.includes("s-list-off"));
		assert.ok(!rulesSection(rulesView({}), "").includes(LIST_GROUP), "nor when the gate's rules did not load");
	});

	test("the turn-off risk line is about the refusing rows: list rows alone do not show it", () => {
		const only = rulesSection(rulesView({}, undefined, { ...view, rows: gate.GATE_ROWS.filter((r) => r.kind === "list") }), "");
		assert.ok(only.includes(`<p class="note warn" id="s-off-risk" hidden>${OFF_RISK}`));
		assert.ok(rulesSection(rulesView({}, undefined, view), "").includes(`<p class="note warn" id="s-off-risk" >${OFF_RISK}`));
	});
});

describe("a list id in turnedOff", () => {
	test("a save takes an id the pinned gate has, and refuses one it has not", async () => {
		const rows = (turnedOff: string[]) => ({ commandRows: [], outsideRows: [], turnedOff });
		assert.equal(await rowsProblem(rows(["list:nl", "list:gofmt", "list:docker-info"]), api, {}), undefined);
		for (const id of ["list:xargs", "list:column", "list:sw_vers", "list:shfmt", "list:cat", "list:", "list:NL"]) assert.equal(await rowsProblem(rows([id]), api, {}), `turnedOff: ${JSON.stringify(id)} is not a built-in row the installed gate lets you turn off`);
		const was = process.env.CREW_PI_REPO;
		const repo = tempDir("crew-3b-pi-");
		mkdirSync(join(repo, "extensions", "lib"), { recursive: true });
		writeFileSync(join(repo, "extensions", "lib", "gate-rules.ts"), readFileSync(new URL("./fixtures/gate-rules.ts", import.meta.url)));
		process.env.CREW_PI_REPO = repo;
		try {
			const dir = home({});
			await saveChecked(dir, readSettings(dir), { turnedOff: ["list:nl"] });
			assert.deepEqual(readSettings(dir).turnedOff, ["list:nl"]);
			await assert.rejects(saveChecked(dir, readSettings(dir), { turnedOff: ["list:nl", "list:xargs"] }), /command rows: turnedOff: "list:xargs" is not a built-in row the installed gate lets you turn off/);
			assert.deepEqual(readSettings(dir).turnedOff, ["list:nl"], "a refused save changes nothing");
		} finally {
			if (was === undefined) delete process.env.CREW_PI_REPO;
			else process.env.CREW_PI_REPO = was;
		}
	});

	test("with gateList on it reaches the gate's off in the Pi value, and the gate reads it", async () => {
		const built = await commandRulesFor(job(), home({ gateList: true, turnedOff: ["list:nl", "danger:git-reset-hard"] }), api, {}, noRead);
		assert.deepEqual(parsed(built?.list)?.off, ["danger:git-reset-hard", "list:nl"]);
		assert.deepEqual(parsed(built?.json)?.off, ["danger:git-reset-hard"], "the list 0 value has no list id: the list is not read there");
		const read = api.parseCommandRules(built?.list, {});
		assert.ok(read.status === "ok" && read.offIgnored.length === 0 && read.rules.off.join() === "danger:git-reset-hard,list:nl");
	});

	test("without gateList a list id sends nothing, so every engine's step is as before", async () => {
		assert.equal(await commandRulesFor(job(), home({ turnedOff: ["list:nl"] }), api, {}, noRead), undefined);
		assert.deepEqual(await commandRulesFor(job(), home({ gateList: true, turnedOff: ["list:nl"] }), api, {}, noRead), { list: '{"v":1,"list":1,"run":0,"off":["list:nl"]}' }, "and with it, no value for another engine");
	});

	test("with gateList off a list id alone does not load the gate's rules; a danger id still does", async () => {
		const broken = { GATE_ROWS: undefined } as unknown as RowsApi;
		assert.equal(await commandRulesFor(job(), home({ turnedOff: ["list:nl"] }), broken, {}, noRead), undefined);
		await assert.rejects(commandRulesFor(job(), home({ turnedOff: ["danger:git-reset-hard"] }), broken, {}, noRead));
	});

	test("listLeft is 0 only when every allow-list row is turned off", async () => {
		assert.equal((await commandRulesFor(job(), home({ gateList: true }), api, {}, noRead))?.listLeft, undefined);
		assert.equal((await commandRulesFor(job(), home({ gateList: true, turnedOff: LIST_IDS.slice(1) }), api, {}, noRead))?.listLeft, undefined);
		assert.equal((await commandRulesFor(job(), home({ gateList: true, turnedOff: LIST_IDS }), api, {}, noRead))?.listLeft, 0);
	});

	test("a CI or fix job sends the list ids too (they only ask more), never an id that lowers a refusal", async () => {
		const settings = { gateList: true, turnedOff: ["danger:git-reset-hard", "list:nl"] };
		for (const over of [{ ci: { allowedCommands: [] } }, { pushTo: "x" }] as unknown as Partial<Job>[]) {
			const built = await commandRulesFor(job(over), home(settings), api, {}, noRead);
			assert.deepEqual(built, { list: '{"v":1,"list":1,"run":0,"off":["list:nl"]}' });
		}
		assert.equal(await commandRulesFor(job({ ci: { allowedCommands: [] } } as unknown as Partial<Job>), home({ turnedOff: ["danger:git-reset-hard", "list:nl"] }), api, {}, noRead), undefined);
	});

	test("the pinned gate: a part on the list is allowed with list 1, and goes to Jev when its row is off", () => {
		const repo = tempDir("crew-3b-gate-");
		writeFileSync(join(repo, "a.txt"), "a\n");
		// the gate turns the list off for an empty, relative or project PATH entry: on Windows keep only the absolute entries of this process's PATH
		const env = { PATH: process.platform === "win32" ? (process.env.PATH ?? "").split(delimiter).filter((e) => e && isAbsolute(e)).join(delimiter) : ["/usr/bin", "/bin"].join(delimiter) };
		const verdict = (command: string, rules: object) => {
			const v = gate.commandVerdict({ tool: "bash", input: { command }, cwd: repo, role: "worker", env: { ...env, CREW_COMMAND_RULES: JSON.stringify({ v: 1, run: 0, ...rules }) } });
			return [v.verdict, v.rule, ...("parts" in v && v.parts ? [v.parts.join(",")] : [])].join(" ");
		};
		assert.equal(gate.perPartBlocker(env, repo, new gate.RealPaths(gate.FS_BUDGET)), undefined, "the gate's own rule must not turn the list off for this env");
		assert.equal(verdict("nl a.txt | head -3", { list: 1 }), "allow parts list:nl,readonly");
		assert.equal(verdict("date && uname -s", { list: 1 }), "allow parts list:date,list:uname");
		assert.equal(verdict("nl a.txt | head -3", { list: 1, off: ["list:nl"] }), "judge jev");
		assert.equal(verdict("date && uname -s", { list: 1, off: ["list:nl"] }), "allow parts list:date,list:uname", "another row stays");
		assert.equal(verdict("nl a.txt | head -3", { list: 0 }), "judge jev");
	});
});

describe("the gate marker's listClasses", () => {
	const sent = commandRulesSent({ CREW_COMMAND_RULES: '{"v":1,"list":1,"run":0}' })!;
	const echo = (over: object = {}) => ({ v: 1, schema: 4, rules: "ok", list: 1, run: 0, listLive: true, listClasses: ["R", "T"], path: null, ...over });
	const LIVE = "gateList: the gate judged each command of this step per part: read-only, listed R/T programs";

	test("list in force: the note names the classes the marker lists; schema 4 is accepted, and nothing is warned", () => {
		assert.equal(listLiveNote(echo(), sent), LIVE);
		assert.equal(listRunNote(echo(), sent), undefined);
		assert.equal(listLiveNote(echo({ listClasses: ["R"] }), sent), "gateList: the gate judged each command of this step per part: read-only, listed R programs");
		assert.equal(listLiveNote(echo({ schema: 5, listClasses: ["R", "T", "X"] }), sent), "gateList: the gate judged each command of this step per part: read-only, listed R/T/X programs", "a later schema is read the same way");
	});

	test("a gate before e9a7596 (no listClasses), or one with none: said with what to do", () => {
		const none = "gateList: the gate judged each command of this step per part: read-only (the installed gate has no allow list: update northernaut-pi)";
		assert.equal(listLiveNote(echo({ schema: 3, listClasses: undefined }), sent), none);
		assert.equal(listLiveNote(echo({ listClasses: [] }), sent), none);
		assert.equal(listLiveNote(echo({ listClasses: "RT" }), sent), none, "not a list");
		assert.equal(listLiveNote(echo({ listClasses: ["<b>", 1, "r", "RT", "T"] }), sent), "gateList: the gate judged each command of this step per part: read-only, listed T programs", "only one capital letter is a class");
	});

	test("run 1 sent and no X named by a schema 5 gate: the note says why the repo's scripts and tests still go to Jev (#273)", () => {
		const run = commandRulesSent({ CREW_COMMAND_RULES: '{"v":1,"list":1,"run":1}' })!;
		const x = (over: object = {}) => echo({ schema: 5, run: 1, ...over });
		assert.equal(listLiveNote(x(), run), `${LIVE}${NO_CLASS_X}`);
		assert.match(NO_CLASS_X, /class X\) are not listed in this step.*no secret by name and no git login.*shellCommandPrefix.*sandbox-bash$/);
		assert.equal(listLiveNote(x({ listClasses: ["R", "T", "X"] }), run), "gateList: the gate judged each command of this step per part: read-only, listed R/T/X programs", "X listed: nothing to say");
		assert.equal(listLiveNote(x({ schema: 4 }), run), LIVE, "a schema 4 gate has no class X at all");
		assert.equal(listLiveNote(x(), sent), LIVE, "run 0 sent: X was not asked for");
		assert.equal(listLiveNote(x(), run, 0), "gateList: the gate judged each command of this step per part: read-only", "every list row off: no class to explain");
	});

	test("repeated classes are named once, a class only from schema 4, and unknown letters not at all", () => {
		assert.equal(listLiveNote(echo({ listClasses: ["T", "R", "R", "T", "R"] }), sent), LIVE);
		assert.equal(listLiveNote(echo({ schema: 2 }), sent), "gateList: the gate judged each command of this step per part: read-only (the installed gate has no allow list: update northernaut-pi)");
		assert.equal(listLiveNote(echo({ schema: "4" }), sent), "gateList: the gate judged each command of this step per part: read-only (the installed gate has no allow list: update northernaut-pi)");
		assert.equal(listLiveNote(echo({ listClasses: ["Q", "R"] }), sent), "gateList: the gate judged each command of this step per part: read-only, listed R programs");
	});

	test("the line names what applies: rows turned off, your exact allowed commands, and no listed program when every row is off", () => {
		const some = commandRulesSent({ CREW_COMMAND_RULES: '{"v":1,"list":1,"run":0,"off":["list:nl"]}' })!;
		const allow = commandRulesSent({ CREW_COMMAND_RULES: '{"v":1,"list":1,"run":0,"rows":[{"id":"crew.allow.0","do":"allow","cmd":"npm test"}],"off":["danger:git-reset-hard"]}' })!;
		const base = "gateList: the gate judged each command of this step per part: read-only";
		assert.equal(listLiveNote(echo(), some), `${base}, listed R/T programs (rows you turned off excluded)`);
		assert.equal(listLiveNote(echo(), allow), `${base}, listed R/T programs, your exact allowed commands`, "a danger id is not a list row");
		assert.equal(listLiveNote(echo(), some, 0), base);
		assert.equal(listLiveNote(echo(), allow, 0), `${base}, your exact allowed commands`);
	});

	test("not in force, not sent, or no usable marker: no live note (the warning says it)", () => {
		assert.equal(listLiveNote(echo({ listLive: false, listClasses: [], path: "CDPATH" }), sent), undefined);
		assert.equal(listLiveNote(echo({ listLive: undefined }), sent), undefined);
		assert.equal(listLiveNote(echo({ list: 0 }), sent), undefined);
		assert.equal(listLiveNote(echo({ rules: "unreadable" }), sent), undefined);
		assert.equal(listLiveNote({ ...echo(), error: "x" }, sent), undefined);
		assert.equal(listLiveNote(undefined, sent), undefined);
		assert.equal(listLiveNote(echo(), commandRulesSent({ CREW_COMMAND_RULES: '{"v":1,"list":0,"run":0}' })!), undefined, "crew did not send list 1");
	});

	test("the Pi stream: the collector gives the live note for a schema 4 marker and refuses nothing", () => {
		const line = (o: unknown) => `${JSON.stringify(o)}\n`;
		const run = (details: unknown) => {
			const c = new PiJsonCollector({ sandbox: false, restricting: {}, rules: sent });
			c.push(line({ type: "message_end", message: { role: "custom", customType: GATE_MARKER, content: GATE_MARKER, display: false, details } }) + line({ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }], usage: { cost: { total: 0.01 } } } }));
			return c;
		};
		const live = run(echo());
		assert.equal(live.refused, undefined);
		assert.equal(live.gateLogs, true);
		assert.equal(live.liveNote(sent), LIVE);
		assert.equal(live.rulesNote(sent), undefined);
		assert.equal(live.liveNote(undefined), undefined);
		const off = run(echo({ listLive: false, listClasses: [], path: "BASH_ENV" }));
		assert.equal(off.liveNote(sent), undefined);
		assert.match(off.rulesNote(sent) ?? "", /as a whole in this step \(BASH_ENV\)/);
	});
});

describe("npm's script shell with run 1 (ADR 0008 phase 3, #273)", () => {
	const worker: Step = { role: "worker", round: 1, sessionId: "j1-worker-r1", model: "fauxa/m1", status: "running", startedAt: "", cost: 0 };
	test("a gateList value with run 1 pins npm's script shell, so class X's npm test cannot run a .npmrc's shell; run 0 or no gateList does not", async () => {
		const h = home({ gateList: true });
		const local = job({ runTests: true, testCommand: "npm test" });
		const rules = await commandRulesFor(local, h, api, {}, noRead);
		assert.equal(parsed(rules?.list)?.run, 1, "crew's own test run: run 1");
		assert.equal(stepRequest(local, worker, DEFAULTS, "go", false, h, noRead, rules).scriptShell, true);
		const plain = job();
		const without = await commandRulesFor(plain, h, api, {}, noRead);
		assert.equal(parsed(without?.list)?.run, 0);
		assert.equal(stepRequest(plain, worker, DEFAULTS, "go", false, h, noRead, without).scriptShell, undefined, "run 0: npm's own config");
		assert.equal(stepRequest(local, worker, DEFAULTS, "go", false, home({}), noRead, undefined).scriptShell, undefined, "no gateList: no list value, no class X");
	});
});
