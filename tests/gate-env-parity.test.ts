import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_GIT_LOGIN, NO_GITHUB_LOGIN } from "../src/engine.ts";
import { LOGIN_ACCESS } from "../src/engines/secrets.ts";
import { SECRET_ENV } from "../src/run.ts";
import * as gate from "./fixtures/gate-rules.ts";

// The gate lists class X on a host step only when the step's environment is what crew's scrub leaves (northernaut-pi ADR 0008 decision 4.5, rule `env-not-scrubbed`).
// It keeps its own copies of crew's lists, so a change on one side must reach the other: else crew scrubs a step the gate still calls unscrubbed, or the reverse.
test("the gate's copies of crew's scrub lists are crew's (ADR 0008 phase 3, #273)", () => {
	assert.equal(gate.SECRET_ENV.source, SECRET_ENV.source);
	assert.equal(gate.SECRET_ENV.flags, SECRET_ENV.flags);
	assert.equal(gate.LOGIN_ACCESS.source, LOGIN_ACCESS.source);
	assert.equal(gate.LOGIN_ACCESS.flags, LOGIN_ACCESS.flags);
	assert.deepEqual(gate.NO_GIT_LOGIN, NO_GIT_LOGIN);
	assert.deepEqual(gate.NO_GITHUB_LOGIN, NO_GITHUB_LOGIN);
});
