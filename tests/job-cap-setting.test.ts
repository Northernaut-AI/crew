import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { DEFAULTS, MAX_COST_CAP_USD } from "../src/config.ts";
import { newJob } from "../src/flow-new-job.ts";
import { checkSettings, settingsConfigFor, updateSettings } from "../src/settings.ts";
import { jobCapUpdate } from "../src/panel/ui/budget.js";
import { MAX_COST_CAP_USD as UI_MAX } from "../src/panel/ui/render.js";
import { tempDir } from "./helpers/temp.ts";

describe("the default cost cap of a job, in the settings", () => {
	test("settings.json takes a number above 0 and at most the highest job cap; anything else is refused", () => {
		assert.deepEqual(checkSettings({ jobCostCapUsd: 20 }), { jobCostCapUsd: 20 });
		assert.deepEqual(checkSettings({ jobCostCapUsd: MAX_COST_CAP_USD }), { jobCostCapUsd: MAX_COST_CAP_USD });
		for (const bad of [0, -1, MAX_COST_CAP_USD + 1, "20", Number.NaN, Infinity, null, "Unlimited", " unlimited"]) assert.throws(() => checkSettings({ jobCostCapUsd: bad }), /jobCostCapUsd must be a number above 0 and at most 50/, String(bad));
	});

	test("#396: unlimited only with crew's spending cap; a save that removes the spending cap under it is refused", () => {
		assert.deepEqual(checkSettings({ spendCapUsd: 100, jobCostCapUsd: "unlimited" }), { spendCapUsd: 100, jobCostCapUsd: "unlimited" });
		assert.throws(() => checkSettings({ jobCostCapUsd: "unlimited" }), /jobCostCapUsd unlimited needs spendCapUsd/);
		const set = updateSettings({ spendCapUsd: 100 }, { jobCostCapUsd: "unlimited" });
		assert.equal(set.jobCostCapUsd, "unlimited");
		assert.throws(() => updateSettings(set, { spendCapUsd: null }), /needs spendCapUsd/);
		assert.throws(() => updateSettings({}, { jobCostCapUsd: "unlimited" }), /needs spendCapUsd/);
		const home = tempDir("crew-jobcap-home-");
		const repo = tempDir("crew-jobcap-repo-");
		writeFileSync(join(home, "settings.json"), JSON.stringify(set));
		assert.equal(newJob("a task", repo, settingsConfigFor(home)(repo), {}, home).costCap, "unlimited", "a new job takes the default");
		assert.throws(() => newJob("a task", repo, settingsConfigFor(home)(repo), { costCap: "unlimited" }, tempDir("crew-jobcap-nocap-")), /no new job: an unlimited job cost cap needs crew's spending cap/);
	});

	test("the panel's save sets, changes and removes it; it stays global with a folder in the save", () => {
		const set = updateSettings({ fileIssues: false }, { jobCostCapUsd: 20 });
		assert.deepEqual(set, { fileIssues: false, jobCostCapUsd: 20 });
		assert.deepEqual(updateSettings(set, { jobCostCapUsd: null }), { fileIssues: false }, "null removes it: the built-in cap again");
		assert.equal(updateSettings({}, { jobCostCapUsd: 9, repo: "/r", models: {} }).jobCostCapUsd, 9);
		assert.throws(() => updateSettings({}, { jobCostCapUsd: 0 }), /jobCostCapUsd must be/);
		assert.throws(() => updateSettings({}, { jobCostCapUsd: 51 }), /jobCostCapUsd must be/);
	});

	test("a new job's config takes it, but a `.crew.json` costCapUsd of the folder beats it, and with neither the cap is the built-in one", () => {
		const home = tempDir("crew-jobcap-home-");
		const repo = tempDir("crew-jobcap-repo-");
		const configFor = settingsConfigFor(home);
		assert.equal(configFor(repo).costCapUsd, DEFAULTS.costCapUsd, "no setting, no file: 5");
		writeFileSync(join(home, "settings.json"), JSON.stringify({ jobCostCapUsd: 20 }));
		assert.equal(configFor(repo).costCapUsd, 20);
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ costCapUsd: 2 }));
		assert.equal(configFor(repo).costCapUsd, 2, "the folder's own value");
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ maxReviewRounds: 2 }));
		assert.equal(configFor(repo).costCapUsd, 20, "a `.crew.json` with no costCapUsd leaves it to the settings");
	});

	test("a new job, local or board, saves the cap from the settings; --cost-cap still beats it", () => {
		const home = tempDir("crew-jobcap-home-");
		const repo = tempDir("crew-jobcap-repo-");
		writeFileSync(join(home, "settings.json"), JSON.stringify({ jobCostCapUsd: 20 }));
		const configFor = settingsConfigFor(home);
		assert.equal(newJob("a task", repo, configFor(repo), {}, home).costCap, 20);
		assert.equal(newJob("a task", repo, configFor(repo), { issue: 7 }, home).costCap, 20, "a board job");
		assert.equal(newJob("a task", repo, configFor(repo), { costCap: 3 }, home).costCap, 3);
	});

	test("the page: blank means the built-in cap, a bad number is said, a good one is sent", () => {
		assert.equal(UI_MAX, MAX_COST_CAP_USD, "the page uses crew's own bound");
		assert.deepEqual(jobCapUpdate(" ", false), { update: { jobCostCapUsd: null } });
		assert.deepEqual(jobCapUpdate("12.5", false), { update: { jobCostCapUsd: 12.5 } });
		assert.match(jobCapUpdate("", true).error ?? "", /number of dollars/);
		assert.match(jobCapUpdate("0", false).error ?? "", /above 0/);
		assert.match(jobCapUpdate("51", false).error ?? "", /at most \$50/);
	});
});
