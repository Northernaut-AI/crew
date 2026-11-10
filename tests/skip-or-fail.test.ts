import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { skipOrFail } from "./e2e/pi-env.ts";

/** A missing Docker fails only where CI says Docker is required; a missing Pi where CI says Pi is. The macOS job has Pi, no Docker. */
function run(env: Record<string, string>, kind?: "pi" | "docker"): string {
	const was = { r: process.env.CREW_E2E_REQUIRED, d: process.env.CREW_E2E_DOCKER_REQUIRED };
	delete process.env.CREW_E2E_REQUIRED;
	delete process.env.CREW_E2E_DOCKER_REQUIRED;
	Object.assign(process.env, env);
	try {
		let skipped = "";
		skipOrFail({ skip: (m?: string) => void (skipped = String(m)) } as unknown as TestContext, "why", kind);
		return `skip:${skipped}`;
	} catch (e) {
		return `fail:${(e as Error).message}`;
	} finally {
		for (const [k, v] of [["CREW_E2E_REQUIRED", was.r], ["CREW_E2E_DOCKER_REQUIRED", was.d]] as const) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	}
}

test("skipOrFail: Docker is required only by CREW_E2E_DOCKER_REQUIRED, Pi only by CREW_E2E_REQUIRED", () => {
	assert.equal(run({}, "docker"), "skip:why");
	assert.equal(run({ CREW_E2E_REQUIRED: "1" }, "docker"), "skip:why", "macOS job: Pi required, Docker may be absent");
	assert.match(run({ CREW_E2E_DOCKER_REQUIRED: "1" }, "docker"), /^fail:required end-to-end test cannot run: why/, "Linux job");
	assert.match(run({ CREW_E2E_REQUIRED: "1" }), /^fail:/, "Pi: the default kind");
	assert.equal(run({ CREW_E2E_DOCKER_REQUIRED: "1" }), "skip:why");
});
