import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { envReaderFor, precedentsFor, readsEnvAny, recordDecisions } from "../src/decisions.ts";
import { judgeRefusal } from "../src/flow-judge.ts";
import type { Job } from "../src/types.ts";
import { makeJob } from "./fake-job.ts";
import * as fixtureRules from "./fixtures/gate-rules.ts";

describe("#217: the judge and the precedents ask the gate's environment readers too", () => {
	/** A northernaut-pi checkout whose gate rules know one reader more than crew's copy: `show-config`. */
	function piRepoWithExtraReader(): string {
		const dir = mkdtempSync(join(tmpdir(), "crew-pi-"));
		mkdirSync(join(dir, "extensions", "lib"), { recursive: true });
		const fixture = resolve(import.meta.dirname, "fixtures", "gate-rules.ts");
		writeFileSync(join(dir, "extensions", "lib", "gate-rules.ts"), `export * from ${JSON.stringify(fixture)};\nimport { readsEnvironment as base } from ${JSON.stringify(fixture)};\nexport function readsEnvironment(c: string): boolean { return c === "show-config" || base(c); }\n`);
		return dir;
	}

	test("an environment reader only the gate knows is never granted by the judge nor replayed as a precedent", async () => {
		const env = await envReaderFor(mkdtempSync(join(tmpdir(), "crew-cwd-")), piRepoWithExtraReader());
		assert.equal(env("show-config"), true);
		assert.equal(env("npm test"), false);
		assert.equal(readsEnvAny("show-config", undefined, "/r"), false, "crew's own copy does not know it");
		const job = { id: "j1", repo: "/r", task: "t", steps: [], repoCommands: ["show-config"] } as unknown as Job;
		assert.equal(judgeRefusal(job, { command: "show-config", reason: "Unchecked command" }, mkdtempSync(join(tmpdir(), "crew-h-"))), undefined, "without the gate's reader the judge could grant it");
		assert.match(judgeRefusal(job, { command: "show-config", reason: "Unchecked command" }, mkdtempSync(join(tmpdir(), "crew-h-")), env) ?? "", /reads the environment/);
		const home = mkdtempSync(join(tmpdir(), "crew-prec-"));
		recordDecisions(home, { id: "j0", repo: "/r" }, ["show-config", "npm test"], "granted", "person");
		assert.deepEqual(precedentsFor(home, { repo: "/r" }).granted.sort(), ["npm test", "show-config"], "crew's copy alone would replay it");
		assert.deepEqual(precedentsFor(home, { repo: "/r" }, env).granted, ["npm test"]);
	});

	test("in a job: the judge may not grant it, and the worker's step gets no precedent for it (CREW_PI_REPO's rules)", async (t) => {
		const was = process.env.CREW_PI_REPO;
		process.env.CREW_PI_REPO = piRepoWithExtraReader();
		t.after(() => (was === undefined ? delete process.env.CREW_PI_REPO : (process.env.CREW_PI_REPO = was)));
		const m = makeJob({ rounds: [{ edit: true, asks: [{ command: "show-config", reason: "Jev: possibly destructive (10%)", jev: 0.1 }] }], start: { skipPlanApproval: true } });
		recordDecisions(m.home, { id: "j0", repo: "/repo" }, ["show-config", "npm test"], "granted", "person");
		const job = await m.run();
		assert.equal(job.status, "needs_human");
		assert.deepEqual(job.steps.find((s) => s.role === "worker")?.precedents, ["npm test"]);
		assert.match(job.answers?.find((a) => a.kind === "judge")?.text ?? "", /may not grant: show-config: it reads the environment/);
	});

	test("the on-disk check (readsEnvironFiles): a link to an environment file is a reader; rules that cannot load leave crew's own", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "crew-cwd-"));
		symlinkSync("/proc/self/environ", join(cwd, "notes.txt"));
		const env = await envReaderFor(cwd, piRepoWithExtraReader());
		assert.equal(env("cat notes.txt"), true);
		assert.equal(readsEnvAny("cat notes.txt", fixtureRules, cwd), true);
		const none = await envReaderFor(cwd, join(tmpdir(), "no-such-pi"));
		assert.equal(none("cat notes.txt"), false, "no rules: crew's word rules only, as before #217");
		assert.equal(none("printenv"), true);
	});
});
