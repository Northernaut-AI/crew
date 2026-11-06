import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { localPlanStop, unattendedPushStop } from "../src/flow-stops.ts";
import { listPlanStop, listPushStop } from "../src/list-stops.ts";
import type { Actions, Job } from "../src/types.ts";

/** The checks every crew path makes against Tier 2 read the settings of the crew home they are given. */
const tmp = mkdtempSync(join(tmpdir(), "crew-tier2-stops-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const folder = () => {
	const d = join(tmp, `repo${n++}`);
	mkdirSync(d);
	return d;
};
const homeWith = (settings: object | undefined): string => {
	const d = join(tmp, `home${n++}`);
	mkdirSync(d);
	if (settings) writeFileSync(join(d, "settings.json"), JSON.stringify(settings));
	return d;
};
const job = (baseRepo: string, over: Partial<Job> = {}): Job => ({ id: "j202611060000abcd", task: "t", repo: "/wt", baseRepo, branch: "b", status: "planning", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", ...over });

const PLAN = "| # | Step | Files | Test | Tier |\n|---|---|---|---|---|\n| 1 | Change the page | web/x.ts | t | 1 |";
const WEB = [{ path: "web/x.ts", status: "modified" as const, removed: 0 }];
const actions = { diffChanges: async () => WEB, changedFiles: async () => ["web/x.ts"] } as unknown as Actions;

describe("a local job's plan and push read Tier 2 globs from the settings", () => {
	test("localPlanStop: a global or folder glob stops a plan that skips approval; no glob, or another folder's, does not", () => {
		const repo = folder();
		const skip = job(repo, { skipPlanApproval: true });
		assert.equal(localPlanStop(skip, PLAN, homeWith(undefined)), undefined);
		assert.equal(localPlanStop(skip, PLAN, homeWith({ repos: { [folder()]: { tier2Paths: ["web/**"] } } })), undefined, "another folder's glob");
		for (const settings of [{ tier2Paths: ["web/**"] }, { repos: { [repo]: { tier2Paths: ["web/**"] } } }]) {
			const stop = localPlanStop(skip, PLAN, homeWith(settings));
			assert.equal(stop?.status, "awaiting_plan_approval");
			assert.match(stop?.note ?? "", /plan touches Tier 2 \(web\/x\.ts\)/);
		}
	});

	test("localPlanStop: tier2 proposal ends the job with the plan as the proposal", () => {
		const repo = folder();
		const stop = localPlanStop(job(repo, { tier2: "proposal" }), PLAN, homeWith({ tier2Paths: ["web/**"] }));
		assert.equal(stop?.status, "proposal");
	});

	test("unattendedPushStop: a glob in the settings makes a person decide on the push", async () => {
		const repo = folder();
		const j = job(repo, { syncedSha: "a" });
		assert.equal(await unattendedPushStop(actions, j, "b", false, homeWith(undefined)), undefined);
		assert.equal(await unattendedPushStop(actions, j, "b", false, homeWith({ repos: { [folder()]: { tier2Paths: ["web/**"] } } })), undefined, "another folder's glob");
		for (const settings of [{ tier2Paths: ["web/**"] }, { repos: { [repo]: { tier2Paths: ["web/**"] } } }]) {
			assert.match((await unattendedPushStop(actions, j, "b", false, homeWith(settings))) ?? "", /protected files \(web\/x\.ts\)/);
		}
	});
});

describe("a list run's plan and push read Tier 2 globs from the settings", () => {
	test("listPlanStop", () => {
		const repo = folder();
		const j = job(repo, { listRun: "l202611060000abcd" });
		assert.equal(listPlanStop(j, PLAN, homeWith(undefined)), undefined);
		assert.equal(listPlanStop(j, PLAN, homeWith({ repos: { [folder()]: { tier2Paths: ["web/**"] } } })), undefined, "another folder's glob");
		for (const settings of [{ tier2Paths: ["web/**"] }, { repos: { [repo]: { tier2Paths: ["web/**"] } } }]) assert.match(listPlanStop(j, PLAN, homeWith(settings)) ?? "", /list run stop: a Tier 2 path in risk-map\.yml \(web\/x\.ts\)/);
	});

	test("listPushStop", async () => {
		const repo = folder();
		const j = job(repo, { listRun: "l202611060000abcd" });
		assert.equal(await listPushStop(actions, j, "a", "b", homeWith(undefined)), undefined);
		assert.equal(await listPushStop(actions, j, "a", "b", homeWith({ repos: { [folder()]: { tier2Paths: ["web/**"] } } })), undefined, "another folder's glob");
		for (const settings of [{ tier2Paths: ["web/**"] }, { repos: { [repo]: { tier2Paths: ["web/**"] } } }]) assert.match((await listPushStop(actions, j, "a", "b", homeWith(settings))) ?? "", /Tier 2 path in risk-map\.yml \(web\/x\.ts\)/);
	});
});
