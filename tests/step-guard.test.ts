import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { keepable, personOnly } from "../src/decisions.ts";
import { judgeRefusal } from "../src/flow-judge.ts";
import { fixtureEnv } from "./fake-job.ts";
import { refusedInStep, STEP_VARS, stepAncestor } from "../src/step-guard.ts";
import type { Job } from "../src/types.ts";
import { personEnv } from "./fake-crew.ts";

const person = { stepAncestor: () => undefined };
const under = { stepAncestor: () => ({ pid: 30, role: "worker" }) };
const cli = join(import.meta.dirname, "..", "src", "cli.ts");

test("any variable crew gives a step marks one, even empty: a step cannot clear CREW_ROLE to pass (ADR 0025)", () => {
	for (const k of STEP_VARS) assert.match(refusedInStep("bench", [], { [k]: "" }, person) ?? "", new RegExp(`crew bench is for a person.*${k} is set`), k);
	assert.match(refusedInStep("precedents", [], { CREW_ROLE: "worker" }, person) ?? "", /inside a crew worker step/);
	assert.equal(refusedInStep("bench", [], {}, person), undefined);
	assert.equal(refusedInStep("stats", [], { CREW_ROLE: "worker" }, person), undefined, "a command that only reads");
});

test("a process above with CREW_ROLE marks a step: env -i does not hide it", () => {
	const procs: Record<string, string> = { "/proc/40/environ": "PATH=/bin\0", "/proc/40/stat": "40 (node (x)) S 30 1", "/proc/30/environ": "HOME=/h\0CREW_ROLE=reviewer\0", "/proc/30/stat": "30 (bash) S 1 1" };
	const read = (p: string) => (p in procs ? procs[p] : (() => { throw new Error("ENOENT"); })());
	assert.deepEqual(stepAncestor(40, read), { pid: 30, role: "reviewer" });
	assert.equal(stepAncestor(40, (p) => (p.endsWith("30/environ") ? "HOME=/h\0" : read(p))), undefined);
	assert.equal(stepAncestor(40, () => { throw new Error("no /proc"); }), undefined);
	assert.match(refusedInStep("bench", ["--yes"], {}, under) ?? "", /process 30 above it has CREW_ROLE/);
	assert.match(refusedInStep("precedents", ["--remove", "abc"], {}, under) ?? "", /process 30 above it has CREW_ROLE/);
	// Only those two: crew's own tests start the others as a person, also when a crew step runs them (review B2).
	for (const [cmd, rest] of [["approve", ["j1"]], ["run", ["x"]], ["resume", []], ["improve", ["j1"]], ["precedents", []]] as const) assert.equal(refusedInStep(cmd, [...rest], {}, under), undefined, cmd);
});

test("the real CLI: CREW_ROLE= and env -i do not get a step past it", { skip: process.platform !== "linux" }, () => {
	const home = mkdtempSync(join(tmpdir(), "crew-guard-"));
	const blank = spawnSync(process.execPath, [cli, "bench", "--yes"], { env: { ...personEnv(), CREW_HOME: home, CREW_ROLE: "" }, encoding: "utf8" });
	assert.equal(blank.status, 1);
	assert.match(blank.stderr, /crew bench is for a person.*CREW_ROLE is set/);
	// A step's shell (CREW_ROLE in its start environment) that starts crew with no environment at all.
	const cleared = spawnSync("sh", ["-c", `env -i PATH="$PATH" CREW_HOME="${home}" "${process.execPath}" "${cli}" precedents --remove abc`], { env: { ...personEnv(), CREW_ROLE: "worker" }, encoding: "utf8" });
	assert.equal(cleared.status, 1, cleared.stdout);
	assert.match(cleared.stderr, /crew precedents is for a person.*worker step \(process \d+ above it has CREW_ROLE\)/);
	// crew's own tests run as a person under a crew step's shell: a command other than bench and precedents --remove still runs (review B2).
	const asPerson = spawnSync("sh", ["-c", `env -u CREW_ROLE CREW_HOME="${home}" "${process.execPath}" "${cli}" precedents`], { env: { ...personEnv(), CREW_ROLE: "worker" }, encoding: "utf8" });
	assert.equal(asPerson.status, 0, asPerson.stderr);
});

test("every spelling of a person-only crew command is never kept and never the judge's to grant", () => {
	const job: Job = { id: "j1", task: "t", repo: "/r", branch: "b", status: "working", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", allowedCommands: [], repoCommands: [] };
	for (const c of ["CREW_ROLE= crew bench --yes", "env -u CREW_ROLE crew bench --yes", "env -i PATH=/bin crew precedents --remove x", "npx crew bench --yes", "node /x/src/cli.ts bench --yes", "node C:\\x\\src\\cli.ts approve j1", "'crew' bench", "\\crew bench", "crew -- bench", "cd x && crew bench --yes", "xargs -I {} crew bench --yes", "time -o f crew bench", "env -S 'crew bench --yes'", "sh -c 'crew approve j1'", "npm exec crew -- bench", "timeout 5m crew precedents --remove x"]) {
		assert.ok(personOnly(c), c);
		assert.equal(keepable(c), false, c);
		assert.equal(judgeRefusal(job, { command: c, reason: "r", jev: 0.1 }, mkdtempSync(join(tmpdir(), "crew-guard-")), fixtureEnv), "it is a crew command for a person", c);
	}
	for (const c of ["crew status", "npm test", "crewmate bench", "crew stats --json", 'git commit -m "crew run fixes"', "echo crew bench", "grep -n 'crew approve' README.md"]) assert.equal(personOnly(c), false, c);
});
