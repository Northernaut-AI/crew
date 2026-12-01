import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { liftTier2 } from "../src/flow-stops.ts";
import { stepEndTier2Note } from "../src/tier2-step-end.ts";
import type { Actions, Job, Step } from "../src/types.ts";
import { tempDir } from "./helpers/temp.ts";

/** #273 item 6: a worker round that changed a Tier 2 file stops right after the round, not one review later at the push. */
const tmp = tempDir("crew-tier2-step-end-");
let n = 0;
const folder = () => {
	const d = join(tmp, `repo${n++}`);
	mkdirSync(d);
	return d;
};
const homeWith = (settings: object): string => {
	const d = join(tmp, `home${n++}`);
	mkdirSync(d);
	writeFileSync(join(d, "settings.json"), JSON.stringify(settings));
	return d;
};
const worker = (over: Partial<Step> = {}): Step => ({ role: "worker", round: 1, sessionId: "s", model: "m", status: "done", startedAt: "", cost: 0, headBefore: "a".repeat(40), ...over });
const job = (baseRepo: string, over: Partial<Job> = {}): Job => ({ id: "j202611300000abcd", task: "t", repo: "/wt", baseRepo, branch: "b", status: "working", round: 1, steps: [worker()], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", skipPushApproval: true, ...over });
const changes = (...paths: string[]) => ({ diffChanges: async () => paths.map((path) => ({ path, status: "modified" as const, removed: 0 })) }) as unknown as Actions;
const HEAD = "b".repeat(40);

describe("the step-end Tier 2 check (#273 item 6)", () => {
	test("a worker round that changed a Tier 2 file of an unattended push stops now, names the file, and keeps it on the step", async () => {
		const repo = folder();
		const j = job(repo);
		const step = j.steps[0];
		const note = await stepEndTier2Note(changes("web/x.ts", "src/a.ts"), j, step, HEAD, homeWith({ tier2Paths: ["web/**"] }));
		assert.match(note ?? "", /the worker changed Tier 2 file \(web\/x\.ts\)/);
		assert.deepEqual(step.tier2Changed, ["web/x.ts"]);
	});

	test("no Tier 2 file in the round's diff: no stop", async () => {
		const j = job(folder());
		assert.equal(await stepEndTier2Note(changes("src/a.ts"), j, j.steps[0], HEAD, homeWith({ tier2Paths: ["web/**"] })), undefined);
		assert.equal(j.steps[0].tier2Changed, undefined);
	});

	test("a push a person approves anyway, a CI job or a list run: no extra stop (the push or the run's own table decides)", async () => {
		const home = homeWith({ tier2Paths: ["web/**"] });
		// The CI value is cast: only whether `job.ci` is set matters to the check, so the test does not build a whole CiState.
		for (const over of [{ skipPushApproval: false }, { ci: { issue: 1, tier2Globs: [], tests: [] } as unknown as Job["ci"] }, { listRun: "l202611300000abcd" }] as Partial<Job>[]) {
			const j = job(folder(), over);
			assert.equal(await stepEndTier2Note(changes("web/x.ts"), j, j.steps[0], HEAD, home), undefined, JSON.stringify(over));
		}
	});

	test("a round with no commit, or no start commit: no stop", async () => {
		const home = homeWith({ tier2Paths: ["web/**"] });
		const noStart = job(folder(), { steps: [worker({ headBefore: undefined })] });
		assert.equal(await stepEndTier2Note(changes("web/x.ts"), noStart, noStart.steps[0], HEAD, home), undefined);
		const noCommit = job(folder());
		assert.equal(await stepEndTier2Note(changes("web/x.ts"), noCommit, noCommit.steps[0], noCommit.steps[0].headBefore!, home), undefined);
	});

	test("what the push would stop for anyway is left to the push, so a person is asked once: a file only a person may change, a secret, a rules file", async () => {
		const repo = folder();
		writeFileSync(join(repo, "risk-map.yml"), "tier2:\n  - web/**\n");
		const kept = job(repo);
		assert.equal(await stepEndTier2Note(changes("web/x.ts"), kept, kept.steps[0], HEAD, homeWith({})), undefined, "a risk-map.yml glob: only a person may change it");
		const home = homeWith({ tier2Paths: ["web/**"] });
		for (const other of [".env", ".npmrc", "AGENTS.md"]) {
			const j = job(folder());
			assert.equal(await stepEndTier2Note(changes("web/x.ts", other), j, j.steps[0], HEAD, home), undefined, other);
			assert.equal(j.steps[0].tier2Changed, undefined, other);
		}
	});

	test("a round with commands that wait for a person keeps that park: the push checks the files later", async () => {
		const j = job(folder(), { pendingCommands: [{ command: "curl x", reason: "Unchecked command", role: "worker", round: 1 }] as Job["pendingCommands"] });
		assert.equal(await stepEndTier2Note(changes("web/x.ts"), j, j.steps[0], HEAD, homeWith({ tier2Paths: ["web/**"] })), undefined);
	});

	test("a conflict-resolution round is left to the push: the base's own changes are in its diff until the round ends", async () => {
		const j = job(folder(), { syncMerge: { round: 1, base: "main", sha: "c".repeat(40), files: ["web/x.ts"] } as Job["syncMerge"] });
		assert.equal(await stepEndTier2Note(changes("web/x.ts"), j, j.steps[0], HEAD, homeWith({ tier2Paths: ["web/**"] })), undefined);
	});

	test("a later stop whose note carries the same words (a model's command in a park) frees nothing: only while the round is the last step", async () => {
		const home = homeWith({ tier2Paths: ["web/**"] });
		const j = job(folder());
		await stepEndTier2Note(changes("web/x.ts"), j, j.steps[0], HEAD, home);
		j.steps.push({ ...worker(), role: "reviewer" });
		Object.assign(j, { status: "needs_human", note: 'the reviewer ran commands the gate could not check: `echo "the worker changed Tier 2 file (web/x.ts)"`' });
		liftTier2(j, home);
		assert.equal(j.tier2Lifted, undefined);
	});

	test("a list mode job that does not ask for Tier 2 gets no stop it turned off (ADR 0029)", async () => {
		const j = job(folder(), { askOnly: ["deleted"] });
		assert.equal(await stepEndTier2Note(changes("web/x.ts"), j, j.steps[0], HEAD, homeWith({ tier2Paths: ["web/**"] })), undefined);
	});

	test("approving a later, other stop frees nothing of the round's files: only this stop's approve does", async () => {
		const home = homeWith({ tier2Paths: ["web/**"] });
		const j = job(folder());
		await stepEndTier2Note(changes("web/x.ts"), j, j.steps[0], HEAD, home);
		Object.assign(j, { status: "needs_human", note: "uncommitted changes after the review: x: commit or remove them, then approve" });
		liftTier2(j, home);
		assert.equal(j.tier2Lifted, undefined);
	});

	test("a diff crew cannot read does not stop here: the push check still reads it and stops", async () => {
		const j = job(folder());
		const broken = { diffChanges: async () => { throw new Error("no git"); } } as unknown as Actions;
		assert.equal(await stepEndTier2Note(broken, j, j.steps[0], HEAD, homeWith({ tier2Paths: ["web/**"] })), undefined);
	});

	test("a person's approve frees the changed file's glob for this job, so the push does not stop for it again", async () => {
		const repo = folder();
		const home = homeWith({ tier2Paths: ["web/**"] });
		const j = job(repo);
		Object.assign(j, { status: "needs_human", note: await stepEndTier2Note(changes("web/x.ts"), j, j.steps[0], HEAD, home) });
		liftTier2(j, home);
		assert.deepEqual(j.tier2Lifted, ["web/**"]);
		assert.equal(await stepEndTier2Note(changes("web/x.ts"), j, worker({ round: 2 }), HEAD, home), undefined, "freed: the next round does not stop for it");
	});
});
