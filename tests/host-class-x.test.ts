import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { stepEnv } from "../src/engine.ts";
import { hostClassXBase } from "../src/host-class-x.ts";
import type { StepRequest } from "../src/types.ts";
import * as gate from "./fixtures/gate-rules.ts";

/** ADR 0040: a Pi step with `run: 1` and no sandbox starts scrubbed, when Pi still has its model and Jev, so the gate can list class X (#273). */
const LIST_RUN = '{"v":1,"list":1,"run":1}';
const req = (over: Partial<StepRequest> = {}): StepRequest => ({ role: "worker", sessionId: "s", model: "anthropic/claude-sonnet-5-5:low", tools: ["bash"], prompt: "p", cwd: "/r", resume: false, listRules: LIST_RUN, ...over });
const base = { PATH: "/bin", HOME: "/h", ANTHROPIC_API_KEY: "a", TYPESAFE_API_KEY: "t", GH_TOKEN: "g", SSH_AUTH_SOCK: "/s", GIT_ASKPASS: "/p", CREW_PI: "pi" };
const asked: string[][] = [];
const ready = (answer: (check: string[]) => boolean) => (_c: string, env: NodeJS.ProcessEnv, check: string[]) => {
	asked.push(check);
	assert.equal(env.ANTHROPIC_API_KEY, undefined, "Pi is asked in the scrubbed environment, never in crew's own");
	return answer(check);
};

describe("a scrubbed host step for class X (ADR 0040)", () => {
	test("both checks ready: the step's environment holds no secret and no login, and the pinned gate lists class X in it", () => {
		asked.length = 0;
		const host = hostClassXBase(req(), base, "pi", ready(() => true));
		assert.ok(host && "env" in host);
		assert.deepEqual(asked, [["--model", "anthropic/claude-sonnet-5-5:low"], ["--provider", "typesafe"]]);
		const env = stepEnv({ ...req(), commandRules: LIST_RUN }, host.env, []);
		assert.deepEqual([env.ANTHROPIC_API_KEY, env.TYPESAFE_API_KEY, env.GH_TOKEN, env.SSH_AUTH_SOCK, env.GIT_ASKPASS], [undefined, undefined, undefined, undefined, undefined]);
		assert.equal(env.PATH, "/bin");
		assert.equal(gate.unscrubbedName(env), undefined);
		assert.equal(gate.classXBlocker({ list: 1, run: 1 } as Parameters<typeof gate.classXBlocker>[0], env), undefined, "the gate's own check passes");
		assert.equal(gate.classXBlocker({ list: 1, run: 1 } as Parameters<typeof gate.classXBlocker>[0], stepEnv({ ...req(), commandRules: LIST_RUN }, base, [])), "env-not-scrubbed", "crew's own environment does not");
	});

	test("Pi has no login for the model, or none for Jev, without the keys: the step starts as before, and the reason names the check", () => {
		const model = hostClassXBase(req(), base, "pi", ready((c) => c[0] !== "--model"));
		assert.ok(model && "why" in model);
		assert.match(model.why, /no login for anthropic\/claude-sonnet-5-5:low.*pi auth check --model/);
		const jev = hostClassXBase(req(), base, "pi", ready((c) => c[0] === "--model"));
		assert.ok(jev && "why" in jev);
		assert.match(jev.why, /no Typesafe login for Jev/);
	});

	test("no class X asked for on the host: nothing is checked, and the step is not scrubbed", () => {
		asked.length = 0;
		const never = ready(() => assert.fail("not asked"));
		assert.equal(hostClassXBase(req({ listRules: undefined }), base, "pi", never), undefined, "no gateList");
		assert.equal(hostClassXBase(req({ listRules: '{"v":1,"list":1,"run":0}' }), base, "pi", never), undefined, "run 0: not crew's own test run, nor a sandbox");
		assert.equal(hostClassXBase(req({ sandbox: { name: "c", root: "/r" } }), base, "pi", never), undefined, "a sandbox: the gate needs sandbox-bash there, not a scrub");
		assert.deepEqual(asked, []);
	});
});

test("piAuthReady refuses an argument a step's command line would refuse, with no Pi run", async () => {
	const { piAuthReady } = await import("../src/engines/jev.ts");
	assert.equal(piAuthReady("/no/such/pi", {}, ["--model", "a b"]), false);
	assert.equal(piAuthReady("/no/such/pi", {}, ["--model", 'a"b']), false);
	assert.equal(piAuthReady("/no/such/pi", {}, ["--model", "a&b"]), false);
	assert.equal(piAuthReady("/no/such/pi", {}, ["--model", "anthropic/x"]), false, "no Pi: not ready");
});
