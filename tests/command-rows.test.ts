import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { ClaudeEngine } from "../src/engines/claude.ts";
import { DurableEngine } from "../src/engines/durable.ts";
import { newJob } from "../src/flow-new-job.ts";
import type { RowsApi } from "../src/gate-rows-api.ts";
import { MAX_ROWS, commandRulesFor, runsWorkerCode } from "../src/owner-rows.ts";
import { checkSettings } from "../src/settings.ts";
import { stepEnv } from "../src/engine.ts";
import { stepRequest } from "../src/step-request.ts";
import type { Job, Step, StepRequest } from "../src/types.ts";
import * as gate from "./fixtures/gate-rules.ts";
import { tempDir } from "./helpers/temp.ts";

/** CREW_COMMAND_RULES built from the owner's settings (northernaut-pi ADR 0008 phase 2b), checked with the pinned gate's own parser (tests/fixtures/gate-rules.ts). */
const api = gate as unknown as RowsApi;
const home = (settings: object) => {
	const dir = tempDir("crew-rows-home-");
	writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
	return dir;
};
const job = (over: Partial<Job> = {}): Job => ({ ...newJob("t", tempDir("crew-rows-repo-"), DEFAULTS, {}, home({})), ...over });
const build = async (settings: object, over: Partial<Job> = {}) => {
	const built = await commandRulesFor(job(over), home(settings), undefined, api);
	return built && { ...built, value: JSON.parse(built.json) as Record<string, unknown> };
};
const step = (): Step => ({ role: "worker", round: 1, sessionId: "s", model: "m", cost: 0, startedAt: "", status: "running" } as unknown as Step);

describe("CREW_COMMAND_RULES from the settings", () => {
	test("no rows: nothing is built, so no variable is sent and the gate behaves as before", async () => {
		assert.equal(await build({}), undefined);
		assert.equal(await build({ allowedCommands: ["x *"], approvals: "ask" }), undefined, "a prefix stays in CREW_ALLOWED_COMMANDS");
		const req = stepRequest(job(), step(), DEFAULTS, "p", false, home({}));
		assert.equal(req.commandRules, undefined);
	});

	test("block, ask, outside and off rows map onto v1; list is 0, exposes and runsCode are never sent", async () => {
		const settings = {
			commandRows: [{ id: "no-tf", do: "block", cmd: "terraform apply", note: "ask the platform team" }, { id: "ask-make", do: "ask", cmd: "make deploy*" }],
			outsideRows: [{ id: "apps", path: "/Applications", do: "allow" }, { id: "tmp", path: "/private/tmp/crewdiag*", do: "ask", note: "scratch" }],
			turnedOff: ["danger:git-reset-hard", "danger:git-clean"],
		};
		const built = await build(settings);
		assert.deepEqual(built?.value, {
			v: 1, list: 0, run: 0,
			rows: [{ id: "no-tf", do: "block", cmd: "terraform apply", note: "ask the platform team" }, { id: "ask-make", do: "ask", cmd: "make deploy*" }],
			off: ["danger:git-reset-hard", "danger:git-clean"],
			outside: [{ id: "apps", path: "/Applications", do: "allow" }, { id: "tmp", path: "/private/tmp/crewdiag*", do: "ask", note: "scratch" }],
		});
		assert.ok(!("exposes" in (built?.value ?? {})) && !("runsCode" in (built?.value ?? {})));
		assert.deepEqual(built?.moved, []);
	});

	test("the owner's exact allowed commands are allow rows and leave the grants; a prefix stays on the allowed list", async () => {
		const settings = { allowedCommands: ["docker context ls", "flutter test *"], commandRows: [{ id: "b", do: "block", cmd: "terraform" }] };
		const j = job();
		const dir = home(settings);
		const rules = await commandRulesFor(j, dir, undefined, api);
		assert.deepEqual(JSON.parse(rules?.json ?? "{}").rows, [{ id: "b", do: "block", cmd: "terraform" }, { id: "crew.allow.0", do: "allow", cmd: "docker context ls" }]);
		const req = stepRequest(j, step(), DEFAULTS, "p", false, dir, undefined, rules);
		assert.equal(req.grantedCommands, undefined, "no second copy as a grant");
		assert.equal(req.commandRules, rules?.json);
		assert.deepEqual(stepRequest(j, step(), DEFAULTS, "p", false, dir).grantedCommands, ["docker context ls"], "with no rules sent, the grant stays as before");
	});

	test("an askOnly command pattern is an ask row, only in a list mode job", async () => {
		const settings = { allowedCommands: ["ls"], askOnly: ["docker *", "push"] };
		assert.equal(await build({ askOnly: ["docker *"] }), undefined, "no list mode on the job: nothing");
		const built = await build(settings, { askOnly: ["docker *", "push"] });
		assert.deepEqual((built?.value.rows as unknown[]).slice(0, 1), [{ id: "crew.ask.0", do: "ask", cmd: "docker *" }]);
	});

	test("run is 1 only where crew runs worker code with no person (testsLocally or a no-network sandbox), never for CI, fix or plain jobs", async () => {
		const local = { testCommand: "npm test", runTests: true };
		const rows = { commandRows: [{ id: "b", do: "block", cmd: "terraform" }] };
		assert.equal((await build(rows, local))?.value.run, 1);
		assert.equal((await build(rows))?.value.run, 0);
		assert.equal((await build(rows, { ...local, pushTo: "x" } as Partial<Job>))?.value.run, 0);
		assert.equal(runsWorkerCode(job({ ...local, ci: { allowedCommands: [] } } as unknown as Partial<Job>)), false);
		assert.equal(runsWorkerCode(job({ ...local, plain: true })), false);
	});

	test("an off id of a locked or unknown row, or a folder deleter, is never sent; the file refuses a deleter", async () => {
		const built = await build({ commandRows: [{ id: "b", do: "block", cmd: "terraform" }], turnedOff: ["danger:sudo", "danger:nope", "danger:git-branch-d"] });
		assert.deepEqual(built?.value.off, ["danger:git-branch-d"]);
		for (const id of ["danger:rm-rf", "danger:find-delete", "danger:xargs-rm", "danger:rmdir-s", "danger:remove-item"]) {
			assert.throws(() => checkSettings({ turnedOff: [id] }), /waits for northernaut-pi #101/, id);
			assert.throws(() => checkSettings({ repos: { "/r": { turnedOff: [id] } } }), /waits for northernaut-pi #101/, id);
		}
	});

	test("a CI, fix or plain job gets block and ask rows only: no allow row, no off, no outside allow", async () => {
		const settings = { allowedCommands: ["docker context ls"], commandRows: [{ id: "b", do: "block", cmd: "terraform" }], outsideRows: [{ id: "a", path: "/Applications", do: "allow" }, { id: "k", path: "/opt/x", do: "block" }], turnedOff: ["danger:git-clean"] };
		for (const over of [{ pushTo: "x" }, { plain: true }] as Partial<Job>[]) {
			const built = await build(settings, over);
			assert.deepEqual(built?.value, { v: 1, list: 0, run: 0, rows: [{ id: "b", do: "block", cmd: "terraform" }], outside: [{ id: "k", path: "/opt/x", do: "block" }] }, JSON.stringify(over));
		}
	});

	test("a folder's row with the same id replaces the global one; the folder's others add", async () => {
		const repo = tempDir("crew-rows-repo-");
		const j = { ...newJob("t", repo, DEFAULTS, {}, home({})) };
		const dir = home({ commandRows: [{ id: "x", do: "block", cmd: "a b" }, { id: "y", do: "block", cmd: "c d" }], repos: { [repo]: { commandRows: [{ id: "x", do: "ask", cmd: "e f" }] } } });
		const built = JSON.parse((await commandRulesFor(j, dir, undefined, api))?.json ?? "{}");
		assert.deepEqual(built.rows, [{ id: "x", do: "ask", cmd: "e f" }, { id: "y", do: "block", cmd: "c d" }]);
	});

	test("a value the gate's parser calls unreadable stops the step with the parser's why, and is never built", async () => {
		await assert.rejects(build({ commandRows: [{ id: "bad", do: "block", cmd: "a | b" }] }), /crew refuses this step: northernaut-pi's parser cannot read.*cmd is over 160 characters, not printable ASCII, or holds a shell operator/);
		await assert.rejects(build({ commandRows: [{ id: "bad id", do: "block", cmd: "a b" }] }), /no valid id/);
		await assert.rejects(build({ outsideRows: [{ id: "h", path: "/", do: "allow" }] }), /allow path may not reach/);
		await assert.rejects(build({ commandRows: Array.from({ length: 61 }, (_, n) => ({ id: `r${n}`, do: "block", cmd: `x${n}` })) }), /at most 60/);
	});

	test("a gate whose rules cannot be loaded stops the step (fail closed), but only when there is something to send", async () => {
		const settings = { commandRows: [{ id: "b", do: "block", cmd: "terraform" }] };
		const was = process.env.CREW_PI_REPO;
		process.env.CREW_PI_REPO = join(tempDir("crew-rows-nogate-"), "missing");
		try {
			await assert.rejects(commandRulesFor(job(), home(settings), undefined), /could not load the installed gate's rules/);
			assert.equal(await commandRulesFor(job(), home({}), undefined), undefined);
		} finally {
			if (was === undefined) delete process.env.CREW_PI_REPO;
			else process.env.CREW_PI_REPO = was;
		}
	});

	test("more rows than the gate takes: block and ask first, the extra exact allows stay grants", async () => {
		const allowedCommands = Array.from({ length: 40 }, (_, n) => `ls a${n}`);
		const repo = tempDir("crew-rows-repo-");
		const dir = home({ allowedCommands, repos: { [repo]: { allowedCommands: Array.from({ length: 30 }, (_, n) => `ls b${n}`) } }, commandRows: [{ id: "b", do: "block", cmd: "terraform" }] });
		const built = await commandRulesFor({ ...newJob("t", repo, DEFAULTS, {}, home({})) }, dir, undefined, api);
		assert.equal((JSON.parse(built?.json ?? "{}").rows as unknown[]).length, MAX_ROWS);
		assert.equal(built?.moved.length, MAX_ROWS - 1);
		const req = stepRequest({ ...newJob("t", repo, DEFAULTS, {}, home({})) }, step(), DEFAULTS, "p", false, dir, undefined, built);
		assert.equal(req.grantedCommands?.length, 70 - (MAX_ROWS - 1), "the rest go as grants, as before");
	});

	test("CREW_COMMAND_RULES is the step's own: the one crew built is set, and one in crew's process environment is never inherited", () => {
		const req = { role: "worker", sessionId: "s", model: "m", tools: ["bash"], prompt: "p", cwd: tmpdir(), resume: false } as StepRequest;
		assert.equal(stepEnv(req, { CREW_COMMAND_RULES: '{"v":1}' }, []).CREW_COMMAND_RULES, undefined);
		assert.equal(stepEnv({ ...req, commandRules: '{"v":1,"list":0}' }, { CREW_COMMAND_RULES: '{"v":1}' }, []).CREW_COMMAND_RULES, '{"v":1,"list":0}');
	});

	test("ids that start with crew. are crew's own: the file refuses one", () => {
		assert.throws(() => checkSettings({ commandRows: [{ id: "crew.allow.0", do: "block", cmd: "x y" }] }), /ids starting with crew\. are crew's own/);
		assert.throws(() => checkSettings({ outsideRows: [{ id: "a", path: "/x", do: "maybe" }] }), /do must be allow, ask, block/);
		assert.throws(() => checkSettings({ commandRows: [{ id: "a", do: "block", cmd: "x y", extra: 1 }] }), /unknown field/);
	});
});

describe("an engine whose gate cannot read the rows refuses the step", () => {
	test("DurableEngine and the Claude Code engine refuse a step with CREW_COMMAND_RULES", async () => {
		const req: StepRequest = { role: "worker", sessionId: "j1-worker-r1", model: "a/b", tools: ["bash"], prompt: "p", cwd: tmpdir(), resume: false, commandRules: "{}" };
		await assert.rejects(new DurableEngine({ home: tempDir("crew-rows-durable-") }).runStep(req), /cannot read the owner's command rows/);
		await assert.rejects(new ClaudeEngine({ home: tempDir("crew-rows-claude-") }).runStep({ ...req, budgetUsd: 1 }), /cannot read the owner's command rows/);
	});
});
