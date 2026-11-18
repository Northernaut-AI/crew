import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { gateTier2Globs, jobTier2Exclude } from "../src/ci-checks.ts";
import { stepEnv } from "../src/engine.ts";
import { tryAuto } from "../src/flow-auto.ts";
import { pushNeedsPerson } from "../src/flow-stops.ts";
import { type FileChange, needsPerson } from "../src/list-stops.ts";
import { ADVISORY_VARS } from "../src/pi-markers.ts";
import { resolveRunOptions } from "../src/settings.ts";
import { STEP_VARS } from "../src/step-guard.ts";
import type { Job } from "../src/types.ts";
import { tempDir } from "./helpers/temp.ts";

const tmp = tempDir("crew-stops-guards-");
let n = 0;
const home = (settings?: object): string => {
	const h = join(tmp, `h${n++}`);
	mkdirSync(join(h, "jobs"), { recursive: true });
	if (settings) writeFileSync(join(h, "settings.json"), JSON.stringify(settings));
	return h;
};
mkdirSync(join(tmp, "repo"), { recursive: true });
const job = (over: Partial<Job> = {}): Job => ({ id: "j202611130000abcd", task: "t", repo: join(tmp, "repo"), branch: "b", status: "reviewing", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", riskMap: {}, ...over });
const f = (path: string, o: Partial<FileChange> = {}): FileChange => ({ path, status: "modified", removed: 0, ...o });

describe("the guards read their rows (ADR 0036)", () => {
	test("the push checks: each row on stops, off goes on, headless goes on for all", () => {
		const j = job({ pushUrlWas: "git@a:x", pushUrl: "git@b:x", costTotal: 9 });
		const opts = { rewritten: true, gateOff: true };
		assert.match(pushNeedsPerson(j, opts) ?? "", /no permission gate/);
		assert.match(pushNeedsPerson(j, { ...opts, settings: { askFor: { noGate: false } } }) ?? "", /push URL changed/);
		assert.match(pushNeedsPerson(j, { ...opts, settings: { askFor: { noGate: false, pushUrl: false } } }) ?? "", /counted it as APPROVE/);
		assert.match(pushNeedsPerson(j, { ...opts, settings: { askFor: { noGate: false, pushUrl: false, verdictRewritten: false } } }) ?? "", /> cap/);
		assert.equal(pushNeedsPerson(j, { ...opts, settings: { askFor: { noGate: false, pushUrl: false, verdictRewritten: false, overCap: false } } }), undefined);
		assert.equal(pushNeedsPerson(j, { ...opts, settings: { headless: true } }), undefined);
	});

	test("the stop list: crew files, deletes and secrets each follow their row; a list job keeps its checks", () => {
		const files = [f("AGENTS.md"), f("src/gone.ts", { status: "deleted", removed: 3 }), f("deploy/server.pem", { status: "added" })]; // .pem: a secret, not Tier 2
		assert.match(needsPerson(job(), files, home()) ?? "", /AGENTS\.md.*src\/gone\.ts.*server\.pem/);
		const some = needsPerson(job(), files, home({ askFor: { crewFiles: false, secrets: false } })) ?? "";
		assert.match(some, /src\/gone\.ts/);
		assert.doesNotMatch(some, /AGENTS\.md|server\.pem/);
		assert.equal(needsPerson(job(), files, home({ askFor: { crewFiles: false, deletes: false, secrets: false } })), undefined);
		assert.equal(needsPerson(job(), files, home({ headless: true })), undefined);
		assert.ok(needsPerson(job({ listRun: "l202611130000abcd" }), [f(".github/workflows/ci.yml")], home()));
		assert.ok(needsPerson(job({ listRun: "l202611130000abcd" }), [f(".github/workflows/ci.yml")], home({ askFor: { listRun: false } })), "listRun is for the run's pauses only: the file checks stay");
	});

	test("a tier2Off job has no Tier 2 glob and no exclude; its steps get CREW_TIER2_OFF=1 and nothing else can set it", () => {
		const h = home({ tier2Paths: ["web/**"] });
		assert.ok(gateTier2Globs(job(), h).includes("web/**"));
		assert.ok(gateTier2Globs(job(), h).includes("**/package.json"));
		assert.deepEqual(gateTier2Globs(job({ tier2Off: true }), h), []);
		assert.deepEqual(jobTier2Exclude(job({ tier2Off: true, riskMap: { globs: ["src/pay/**"] } }), h), []);
		const env = stepEnv({ role: "worker", prompt: "p", cwd: "/r", resume: false, tier2Off: true } as Parameters<typeof stepEnv>[0], { CREW_TIER2_OFF: "1" }, []);
		assert.equal(env.CREW_TIER2_OFF, "1");
		assert.equal(stepEnv({ role: "worker", prompt: "p", cwd: "/r", resume: false } as Parameters<typeof stepEnv>[0], { CREW_TIER2_OFF: "1" }, []).CREW_TIER2_OFF, undefined, "your shell never sets it");
		assert.ok(STEP_VARS.includes("CREW_TIER2_OFF") && ADVISORY_VARS.includes("CREW_TIER2_OFF"));
	});

	test("headless skips both approvals unless the job's own flag says no; noGate off lets a run with no gate skip", () => {
		assert.deepEqual(resolveRunOptions({ headless: true }, {}), { skipPlanApproval: true, skipPushApproval: true });
		assert.deepEqual(resolveRunOptions({ headless: true }, { skipPushApproval: false }), { skipPlanApproval: true });
		assert.deepEqual(resolveRunOptions({ skipPlanApproval: true }, {}, true), {}, "no gate, row on: both off as before");
		assert.throws(() => resolveRunOptions({}, { skipPlanApproval: true }, true), /needs the permission gate/);
		assert.deepEqual(resolveRunOptions({ askFor: { noGate: false }, skipPlanApproval: true }, {}, true), { skipPlanApproval: true });
	});

	test("retries off: crew answers the same cause again", () => {
		const once = job();
		const h = home();
		assert.equal(tryAuto(h, once, "verdict", "a"), true);
		assert.equal(tryAuto(h, once, "verdict", "b"), false);
		const many = job();
		const h2 = home({ askFor: { retries: false } });
		for (const t of ["a", "b", "c"]) assert.equal(tryAuto(h2, many, "verdict", t), true, t);
	});
});
