import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { capLeftUsd, capText, checkCostCapValue, loadConfig, overCap, UNLIMITED } from "../src/config.ts";
import { ciPrBody } from "../src/flow-steps.ts";
import { capLabel } from "../src/panel/ui/budget.js";
import type { CiState, Job } from "../src/types.ts";
import { tempDir } from "./helpers/temp.ts";

describe("a job cost cap: a number up to 50, or the word unlimited (#396, ADR 0041)", () => {
	test("the exact word and a number above 0 and at most 50 pass; anything else is refused with the word in the message", () => {
		assert.equal(checkCostCapValue(UNLIMITED, "cap"), "unlimited");
		assert.equal(checkCostCapValue(50, "cap"), 50);
		assert.equal(checkCostCapValue(0.5, "cap"), 0.5);
		for (const bad of [0, -1, 51, "Unlimited", " unlimited", "unlimited ", "5", Number.NaN, Infinity, null, undefined]) {
			assert.throws(() => checkCostCapValue(bad, "cap"), /^Error: cap must be a number above 0 and at most 50, or "unlimited"$/, String(bad));
		}
		assert.throws(() => checkCostCapValue(51, "--cost-cap", "51"), /--cost-cap must be a number above 0 and at most 50, or "unlimited", got 51/);
	});

	test("an unlimited cap is never over and leaves Infinity; a number cap as before", () => {
		assert.equal(overCap(1e9, UNLIMITED), false);
		assert.equal(overCap(5.01, 5), true);
		assert.equal(overCap(5, 5), false);
		assert.equal(capLeftUsd(UNLIMITED, 3), Infinity);
		assert.equal(capLeftUsd(5, 3), 2);
	});

	test("the text of a cap: $5 or unlimited, the same in crew and in the panel", () => {
		assert.equal(capText(5), "$5");
		assert.equal(capText(2.5), "$2.5");
		assert.equal(capText(UNLIMITED), "unlimited");
		for (const cap of [5, 2.5, 50, UNLIMITED] as const) assert.equal(capLabel(cap), capText(cap), String(cap));
	});

	test("the CI PR body names the cap, or says there is no job cap; never $unlimited", () => {
		const job = { id: "j1", steps: [], costTotal: 3.5, costCap: 5, round: 1, verdict: "APPROVE" } as unknown as Job;
		const ci = { testCommand: "npm test", tests: {} } as unknown as CiState;
		assert.match(ciPrBody(job, ci), /- Cost: \$3\.50 of the \$5\.00 cap\. Crew job `j1`\./);
		const body = ciPrBody({ ...job, costCap: UNLIMITED }, ci);
		assert.match(body, /- Cost: \$3\.50 with no job cap \(unlimited\)\. Crew job `j1`\./);
		assert.doesNotMatch(body, /\$unlimited|Infinity|NaN/);
	});

	test(".crew.json costCapUsd may be unlimited; a number over 50 is still refused", () => {
		const repo = tempDir("crew-costcap-");
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ costCapUsd: "unlimited" }));
		assert.equal(loadConfig(repo).costCapUsd, UNLIMITED);
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ costCapUsd: 60 }));
		assert.throws(() => loadConfig(repo), /at most 50/);
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ costCapUsd: "Unlimited" }));
		assert.throws(() => loadConfig(repo), /costCapUsd must be a number above 0 and at most 50, or "unlimited"/);
	});
});
