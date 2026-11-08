import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { localPlanStop, unattendedPushStop } from "../src/flow-stops.ts";
import { gateTier2Globs, tier2Hits, tier2Sources } from "../src/ci-checks.ts";
import { listPlanStop, listStopNote, PUSH_GUARD_GLOBS, stopListPush } from "../src/list-stops.ts";
import { CREW_ALWAYS_TIER2 } from "../src/tier2-lists.ts";
import * as rules from "./fixtures/gate-rules.ts";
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
			assert.match((await unattendedPushStop(actions, j, "b", false, homeWith(settings))) ?? "", /^stop list: a Tier 2 path from settings \(web\/x\.ts\): a person decides$/);
		}
	});
});

describe("a list run's plan and push read Tier 2 globs from the settings", () => {
	test("listPlanStop", () => {
		const repo = folder();
		const j = job(repo, { listRun: "l202611060000abcd" });
		assert.equal(listPlanStop(j, PLAN, homeWith(undefined)), undefined);
		assert.equal(listPlanStop(j, PLAN, homeWith({ repos: { [folder()]: { tier2Paths: ["web/**"] } } })), undefined, "another folder's glob");
		for (const settings of [{ tier2Paths: ["web/**"] }, { repos: { [repo]: { tier2Paths: ["web/**"] } } }]) assert.match(listPlanStop(j, PLAN, homeWith(settings)) ?? "", /list run stop: a Tier 2 path from settings \(web\/x\.ts\)/);
	});

	test("stopListPush", async () => {
		const repo = folder();
		const j = job(repo, { listRun: "l202611060000abcd" });
		assert.equal(await stopListPush(actions, j, "a", "b", homeWith(undefined), ""), undefined);
		assert.equal(await stopListPush(actions, j, "a", "b", homeWith({ repos: { [folder()]: { tier2Paths: ["web/**"] } } }), ""), undefined, "another folder's glob");
		for (const settings of [{ tier2Paths: ["web/**"] }, { repos: { [repo]: { tier2Paths: ["web/**"] } } }]) assert.match((await stopListPush(actions, j, "a", "b", homeWith(settings), "")) ?? "", /a Tier 2 path from settings \(web\/x\.ts\)/);
	});
});

describe("Claude Code's config files are Tier 2 for every engine (#193)", () => {
	const CLAUDE_FILES = [".claude/settings.json", "web/.claude/agents/a.md", ".mcp.json", "web/.mcp.json", "CLAUDE.md", "src/CLAUDE.md", "CLAUDE.local.md", "web/CLAUDE.local.md"];

	test("crew's own checks flag them, with a risk-map.yml that leaves them out too, and the gate gets the globs", async () => {
		const repo = folder();
		writeFileSync(join(repo, "risk-map.yml"), "tier2:\n  - src/flow.ts\n");
		const home = homeWith(undefined);
		assert.deepEqual(tier2Hits([...CLAUDE_FILES, "src/a.ts", "docs/CLAUDE.md.bak"], tier2Sources(repo, home).map((s) => s.glob)), CLAUDE_FILES);
		const globs = gateTier2Globs(job(repo, { riskMap: { globs: ["src/flow.ts"] } }), home);
		assert.ok(CREW_ALWAYS_TIER2.every((g) => globs.includes(g)), "CREW_TIER2_GLOBS carries them");
		for (const f of CLAUDE_FILES) assert.ok(rules.isTier2Path(repo, f, globs), `the gate refuses a change of ${f} with crew's globs`);
		assert.equal(rules.isTier2Path(repo, ".claude/settings.json", []), undefined, "northernaut-pi alone does not: crew's globs are what protect them");
	});

	test("a list run stops for them, and so does an unattended push outside one", () => {
		for (const path of CLAUDE_FILES) {
			assert.match(listStopNote([{ path, status: "modified", removed: 0 }], []) ?? "", /Claude Code config/, path);
			assert.deepEqual(tier2Hits([path], PUSH_GUARD_GLOBS), [path], `${path} is in the #77 push guard`);
		}
	});
});
