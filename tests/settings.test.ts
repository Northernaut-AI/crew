import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { DEFAULTS, loadConfig, operatorModels, parseModelArgs, validateConfig, withJobModels } from "../src/config.ts";
import { checkSettings, folderKey, globProblem, MAX_SETTINGS_TIER2_GLOBS, MAX_TIER2_GLOBS, readSettings, repoEntry, repoKey, resolveRunOptions, saveSettings, settingsConfigFor, settingsFile, updateSettings } from "../src/settings.ts";
import { gateTier2Globs } from "../src/ci-checks.ts";
import { configModels } from "../src/gate-proof.ts";
import { ALWAYS_TIER2, CREW_ALWAYS_TIER2, DEFAULT_TIER2, dropCovered } from "../src/tier2-lists.ts";
import { globMatcher } from "./fixtures/gate-rules.ts";
import { proofOnlySkips } from "../src/run-options.ts";
import { tempDir } from "./helpers/temp.ts";

const root = tempDir("crew-settings-");
let n = 0;
const dir = () => {
	const d = join(root, `d${n++}`);
	mkdirSync(d);
	return d;
};

describe("the settings file", () => {
	test("no file means no settings", () => {
		assert.deepEqual(readSettings(dir()), {});
	});

	test("a save reads back, in a file only you can read", () => {
		const home = dir();
		// The key as checkSettings saves it, resolved (#82): `C:\r` on Windows.
		const s = { autoApprove: true, fileIssues: false, models: { worker: "anthropic/claude-sonnet-5-5:high" }, repos: { [resolve("/r")]: { models: { planner: "zai/glm-5.3" } } } };
		saveSettings(home, s);
		assert.deepEqual(readSettings(home), s);
		if (process.platform !== "win32") assert.equal(statSync(settingsFile(home)).mode & 0o777, 0o600);
	});

	test("a broken file stops the command and names the file: falling back could flip an approval", () => {
		const home = dir();
		writeFileSync(settingsFile(home), "{ nope");
		assert.throws(() => readSettings(home), /settings\.json/);
	});

	test("refused: anything outside the shape", () => {
		const bad: [unknown, RegExp][] = [
			[[], /object/],
			[{ nope: 1 }, /unknown setting: nope/],
			[{ autoApprove: "yes" }, /autoApprove/],
			[{ fileIssues: 1 }, /fileIssues/],
			[{ models: { boss: "a/b" } }, /boss/],
			[{ models: { worker: "a b" } }, /worker/],
			[{ models: { worker: "--api-key" } }, /worker/],
			[{ models: { worker: 3 } }, /worker/],
			[{ repos: { "relative/path": {} } }, /absolute/],
			[{ repos: { "/a/../b": {} } }, /absolute/],
			[{ repos: { "/r": { models: { worker: "$(id)" } } } }, /worker/],
			[{ repos: { "/r": { autoApprove: true } } }, /autoApprove/],
		];
		for (const [v, why] of bad) assert.throws(() => checkSettings(v), why, JSON.stringify(v));
	});
});

describe("which model a step gets", () => {
	const writeRepo = (models: object) => {
		const repo = dir();
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ models }));
		return repo;
	};

	test("defaults < global < .crew.json < folder", () => {
		const home = dir();
		const repo = writeRepo({ planner: "repo/planner", worker: "repo/worker" });
		saveSettings(home, { models: { planner: "global/planner", worker: "global/worker", coach: "global/coach" }, repos: { [repo]: { models: { worker: "folder/worker" } } } });
		const cfg = settingsConfigFor(home)(repo);
		assert.equal(cfg.models.reproducer, DEFAULTS.models.reproducer);
		assert.equal(cfg.models.coach, "global/coach");
		assert.equal(cfg.models.planner, "repo/planner");
		assert.equal(cfg.models.worker, "folder/worker");
	});

	test("a job in a worktree gets its folder's override, and .crew.json from the worktree", () => {
		const home = dir();
		const base = dir();
		const worktree = writeRepo({ planner: "worktree/planner" });
		saveSettings(home, { repos: { [base]: { models: { worker: "folder/worker" } } } });
		const cfg = settingsConfigFor(home)(worktree, base);
		assert.equal(cfg.models.worker, "folder/worker");
		assert.equal(cfg.models.planner, "worktree/planner");
	});

	test("a change to the settings reaches the next step of a running job", () => {
		const home = dir();
		const configFor = settingsConfigFor(home);
		const repo = dir();
		assert.equal(configFor(repo).models.worker, DEFAULTS.models.worker);
		saveSettings(home, { models: { worker: "global/worker" } });
		assert.equal(configFor(repo).models.worker, "global/worker");
	});

	test("CREW_MODELS replaces every layer", () => {
		const home = dir();
		const repo = dir();
		saveSettings(home, { models: { worker: "global/worker" }, repos: { [repo]: { models: { reviewer: "folder/reviewer" } } } });
		const ops = operatorModels(JSON.stringify({ planner: "o/p", reproducer: "o/r", worker: "o/w", reviewer: "o/v" }));
		assert.deepEqual(settingsConfigFor(home, ops)(repo).models, ops);
	});

	test("any model vendor, and the same model for worker and reviewer, is allowed across every layer (#170)", () => {
		const repo = dir();
		assert.equal(loadConfig(repo, undefined, { global: { worker: "openai/gpt-6-sol" } }).models.worker, "openai/gpt-6-sol");
		assert.equal(loadConfig(repo, undefined, { folder: { reviewer: "anthropic/claude-sonnet-5-5" } }).models.reviewer, "anthropic/claude-sonnet-5-5");
		const sameRepo = writeRepo({ worker: "anthropic/claude-opus-5-5", reviewer: "anthropic/claude-opus-5-5" });
		assert.equal(loadConfig(sameRepo).models.reviewer, "anthropic/claude-opus-5-5");
	});

	test("loadConfig with no layers keeps the shared defaults and the .crew.json wording", () => {
		assert.equal(loadConfig(dir()), DEFAULTS);
		const repo = writeRepo({ reviewer: "a b" });
		assert.throws(() => loadConfig(repo), /^Error: \.crew\.json: invalid model name for reviewer/);
	});

	test("job models win, including same vendor and same model (#170)", () => {
		assert.equal(withJobModels(DEFAULTS, undefined), DEFAULTS);
		const cfg = withJobModels(DEFAULTS, { planner: "zai/glm-5.3:max", reviewer: DEFAULTS.models.worker });
		assert.equal(cfg.models.planner, "zai/glm-5.3:max");
		assert.equal(cfg.models.reviewer, DEFAULTS.models.worker);
		assert.equal(DEFAULTS.models.planner, "anthropic/claude-opus-5-5", "the shared defaults stay as they were");
	});

	test("--model with CREW_MODELS: any valid model works, including same vendor and same model (#82, #170)", () => {
		const ops = operatorModels(JSON.stringify({ planner: "anthropic/p", reproducer: "anthropic/r", worker: "anthropic/claude-sonnet-5-5", reviewer: "anthropic/claude-sonnet-5-5" }))!;
		const cfg = loadConfig(dir(), ops);
		assert.equal(withJobModels(cfg, { planner: "zai/glm-5.3" }).models.planner, "zai/glm-5.3");
		assert.equal(withJobModels(cfg, { triager: "zai/glm-5.3" }).models.worker, "anthropic/claude-sonnet-5-5");
		assert.equal(withJobModels(cfg, { worker: "anthropic/claude-haiku-5" }).models.worker, "anthropic/claude-haiku-5");
		assert.equal(withJobModels(cfg, { worker: "openai/gpt-6-sol" }).models.worker, "openai/gpt-6-sol");
		assert.throws(() => withJobModels(DEFAULTS, { planner: "-x" }), /job models: invalid model name for planner/, "the other checks still run");
	});

	test("model names in .crew.json and settings are never a flag (#82)", () => {
		for (const bad of ["--no-extensions", "-x"]) {
			assert.throws(() => loadConfig(writeRepo({ planner: bad })), /\.crew\.json: invalid model name for planner/, bad);
			assert.throws(() => validateConfig({ ...DEFAULTS, models: { ...DEFAULTS.models, worker: bad } }), /invalid model name for worker/, bad);
		}
	});

	test("--model role=model: repeatable, checked, and only for roles a job runs", () => {
		assert.equal(parseModelArgs(["fix", "--repo", "/r"]), undefined);
		assert.deepEqual(parseModelArgs(["--model", "planner=a/b:high", "x", "--model", "worker=c/d"]), { planner: "a/b:high", worker: "c/d" });
		for (const bad of [["--model"], ["--model", "worker"], ["--model", "worker="], ["--model", "=a/b"], ["--model", "boss=a/b"], ["--model", "coach=a/b"], ["--model", "worker=a b"], ["--model", "worker=-x"], ["--model", "worker=--api-key"]]) {
			assert.throws(() => parseModelArgs(bad), /--model/, bad.join(" "));
		}
	});
});

describe("saving from the panel", () => {
	test("flags, global models and folder models each land in their place", () => {
		const repo = dir();
		const s = updateSettings({}, { autoApprove: true, fileIssues: false, models: { worker: "zai/glm-5.3" } });
		assert.deepEqual(s, { autoApprove: true, fileIssues: false, models: { worker: "zai/glm-5.3" } });
		const t = updateSettings(s, { repo, models: { planner: "zai/glm-5.2" } });
		assert.deepEqual(t.repos, { [repo]: { models: { planner: "zai/glm-5.2" } } });
		assert.deepEqual(t.models, s.models, "a folder save leaves the global models");
		assert.equal(t.autoApprove, true);
	});

	test("no models clears that override", () => {
		const repo = dir();
		const s = updateSettings({ models: { worker: "zai/glm-5.3" }, repos: { [repo]: { models: { worker: "zai/glm-5.2" } } } }, { repo, models: {} });
		assert.equal(s.repos, undefined);
		assert.equal(updateSettings(s, { models: {} }).models, undefined);
	});

	test("refused: what no job could run with, and what the panel has no business sending", () => {
		const repo = dir();
		assert.throws(() => updateSettings({}, { models: { reviewer: "--bad" } }), /models: invalid model name for reviewer/);
		assert.throws(() => updateSettings({}, { repo, models: { reviewer: "a b" } }), /models: invalid model name for reviewer/);
		assert.throws(() => updateSettings({}, { repo }), /repo needs models/);
		assert.throws(() => updateSettings({}, { repos: {} } as never), /unknown field: repos/);
		assert.throws(() => updateSettings({}, { autoApprove: "yes" } as never), /autoApprove/);
		assert.throws(() => updateSettings({}, { repo: "relative", models: {} }), /repo/);
	});

	test("same-vendor and same-model worker and reviewer save cleanly globally and per folder (#170)", () => {
		const repo = dir();
		const s = updateSettings({}, { repo, models: { reviewer: "zai/glm-5.3" } });
		const both = updateSettings(s, { models: { worker: "zai/glm-5.3", reviewer: "zai/glm-5.3" } });
		assert.deepEqual(both.models, { worker: "zai/glm-5.3", reviewer: "zai/glm-5.3" });
		assert.deepEqual(both.repos, { [repo]: { models: { reviewer: "zai/glm-5.3" } } });
	});

	test("folder keys: one helper matches them, with a trailing slash, and on Windows with / and any letter case (#82)", () => {
		const repo = dir();
		const s = checkSettings({ repos: { [`${repo}/`]: { tier2Paths: ["a/**"] } } });
		assert.deepEqual(Object.keys(s.repos!), [repo], "saved resolved, with no trailing slash");
		assert.equal(repoKey({ repos: { [`${repo}//`]: {} } }, repo), `${repo}//`, "a hand-edited key still matches as written");
		assert.throws(() => checkSettings({ repos: { [repo]: {}, [`${repo}/`]: {} } }), /are the same folder/);
		assert.equal(folderKey("C:/Users/Me/App/", "win32"), folderKey("c:\\users\\me\\app", "win32"));
		assert.equal(repoKey({ repos: { "C:/Work/App/": { models: { planner: "a/b" } } } }, "c:\\work\\app", "win32"), "C:/Work/App/");
		assert.equal(repoEntry({ repos: { "C:/Work/App/": { models: { planner: "a/b" } } } }, "C:\\Work\\App", "win32")?.models?.planner, "a/b");
		assert.equal(repoKey({ repos: { "C:/Work/App": {} } }, "C:\\Work\\Apps", "win32"), undefined);
		assert.notEqual(folderKey("/Work/App", "linux"), folderKey("/work/app", "linux"), "letter case counts off Windows");
		const home = dir();
		saveSettings(home, { repos: { [`${repo}/`]: { models: { planner: "zai/glm-5.2" } } } });
		assert.equal(settingsConfigFor(home)(repo).models.planner, "zai/glm-5.2", "a step reads the override");
		const merged = updateSettings(readSettings(home), { repo: `${repo}/`, tier2Paths: ["b/**"] });
		assert.deepEqual(merged.repos, { [repo]: { models: { planner: "zai/glm-5.2" }, tier2Paths: ["b/**"] } }, "a save for the folder merges into its entry");
	});

	test("the file is unchanged when a save is refused", () => {
		const home = dir();
		saveSettings(home, { autoApprove: false });
		const before = readFileSync(settingsFile(home), "utf8");
		assert.throws(() => saveSettings(home, { autoApprove: "yes" } as never), /autoApprove/);
		assert.equal(readFileSync(settingsFile(home), "utf8"), before);
	});
});

describe("what a new job starts with", () => {
	const SKIPS = { skipPlanApproval: true, skipPushApproval: true } as const;
	test("nothing set: both approvals skipped with a gate (#188, ADR 0024), none with no gate, and issues filed", () => {
		assert.deepEqual(resolveRunOptions({}, {}, false, true), SKIPS);
		assert.deepEqual(proofOnlySkips({}, {}, false, resolveRunOptions({}, {}, false, true)), ["plan", "push"], "both from the proof alone (fix round 4)");
		assert.deepEqual(proofOnlySkips({ skipPushApproval: true }, { skipPlanApproval: true }, false, SKIPS), [], "chosen by the person: kept");
		assert.deepEqual(proofOnlySkips({ skipPushApproval: true }, {}, false, SKIPS), ["plan"]);
		assert.deepEqual(resolveRunOptions({}, {}), {}, "no proof of the gate (unknown): both off, fail closed");
		assert.deepEqual(resolveRunOptions({}, {}, true), {}, "no gate: a person approves both");
	});

	test("the global flags are the default", () => {
		assert.deepEqual(resolveRunOptions({ skipPlanApproval: true, skipPushApproval: true, fileIssues: false }, {}, false, true), { ...SKIPS, noIssues: true });
		assert.deepEqual(resolveRunOptions({ skipPlanApproval: false, fileIssues: true }, {}, false, true), { skipPushApproval: true });
		assert.deepEqual(resolveRunOptions({ skipPlanApproval: false, skipPushApproval: false }, {}, false, true), {}, "a person turns them off");
	});

	test("each approval has its own default, and the old autoApprove means both", () => {
		assert.deepEqual(resolveRunOptions({ skipPlanApproval: false }, {}, false, true), { skipPushApproval: true });
		assert.deepEqual(resolveRunOptions({ skipPushApproval: false }, {}, false, true), { skipPlanApproval: true });
		assert.deepEqual(resolveRunOptions({ autoApprove: false }, {}, false, true), {}, "the old shorthand off turns both off");
		assert.deepEqual(resolveRunOptions({ autoApprove: true, skipPushApproval: false }, {}, false, true), { skipPlanApproval: true }, "the settings' own skip beats the old shorthand");
	});

	test("crew runs the tests on the host only when asked: the setting, or the job's own flag (#76)", () => {
		assert.deepEqual(resolveRunOptions({ runTests: true }, {}, false, true), { ...SKIPS, runTests: true });
		assert.deepEqual(resolveRunOptions({}, { runTests: true }, false, true), { ...SKIPS, runTests: true });
		assert.deepEqual(resolveRunOptions({ runTests: true }, { runTests: false }, false, true), SKIPS, "the job's own flag beats the setting");
		assert.throws(() => checkSettings({ runTests: "yes" }), /runTests must be true or false/);
		assert.deepEqual(updateSettings({}, { runTests: true }), { runTests: true }, "the panel sets it too (ADR 0036)");
	});

	test("skipPlan and skipReview: the setting is the default, the job's own flag beats it, and nothing else turns them on", () => {
		assert.deepEqual(checkSettings({ skipPlan: true, skipReview: false }), { skipPlan: true, skipReview: false });
		assert.throws(() => checkSettings({ skipPlan: "yes" }), /skipPlan must be true or false/);
		assert.throws(() => checkSettings({ skipReview: 1 }), /skipReview must be true or false/);
		assert.deepEqual(updateSettings({}, { skipPlan: true, skipReview: true }), { skipPlan: true, skipReview: true }, "the panel sets both");
		assert.deepEqual(resolveRunOptions({ skipPlan: true }, {}), { skipPlan: true });
		assert.deepEqual(resolveRunOptions({ skipReview: true }, {}), { skipReview: true });
		assert.deepEqual(resolveRunOptions({ skipPlan: true, skipReview: true }, { skipPlan: false, skipReview: false }), {}, "the job's own flag beats the setting");
		assert.deepEqual(resolveRunOptions({}, { skipPlan: true, skipReview: true }), { skipPlan: true, skipReview: true });
		assert.deepEqual(resolveRunOptions({ headless: true, autoApprove: true }, { autoApprove: true }, false, true), SKIPS, "neither headless, the old shorthand nor the proof of the gate skips a phase");
	});

	test("no gate: skipping a phase is refused like an approval, and the setting does not apply (ADR 0045)", () => {
		assert.throws(() => resolveRunOptions({}, { skipReview: true }, true), /skipping an approval or a step needs the permission gate/);
		assert.throws(() => resolveRunOptions({}, { skipPlan: true }, true), /needs the permission gate/);
		assert.deepEqual(resolveRunOptions({ skipPlan: true, skipReview: true }, {}, true), {}, "no gate: the global default is not applied");
		assert.deepEqual(resolveRunOptions({ skipPlan: true, skipReview: true }, { skipPlan: false }, true), {}, "an opt-out is no skip, so it is no error");
	});

	test("pickSkips (ADR 0046): a global setting, a job's own flag beats it, and it never meets a pinned phase or no gate", () => {
		assert.deepEqual(checkSettings({ pickSkips: true }), { pickSkips: true });
		assert.throws(() => checkSettings({ pickSkips: "yes" }), /pickSkips must be true or false/);
		assert.deepEqual(updateSettings({}, { pickSkips: true }), { pickSkips: true });
		assert.throws(() => checkSettings({ repos: { "/a": { pickSkips: true } } }), /repos: pickSkips cannot be set for one folder/);
		assert.deepEqual(resolveRunOptions({ pickSkips: true }, {}), { pickSkips: true });
		assert.deepEqual(resolveRunOptions({}, { pickSkips: true }), { pickSkips: true });
		assert.deepEqual(resolveRunOptions({ pickSkips: true }, { pickSkips: false }), {}, "the job's own flag beats the setting");
		assert.deepEqual(resolveRunOptions({ pickSkips: true }, {}, true), {}, "no gate: the picker decides no skip");
		assert.throws(() => resolveRunOptions({ pickSkips: true }, { skipPlan: false }), /pin a phase/);
		assert.throws(() => resolveRunOptions({}, { pickSkips: true, skipReview: false }), /pin a phase/);
		assert.deepEqual(resolveRunOptions({ pickSkips: true }, { pickSkips: false, skipPlan: false }), {}, "switched off for this job: no conflict");
	});

	test("skipMergeApproval is no setting: neither the file nor the panel can carry it (#267, ADR 0028)", () => {
		assert.throws(() => updateSettings({}, { skipMergeApproval: true } as never), /unknown field: skipMergeApproval/);
		assert.throws(() => checkSettings({ skipMergeApproval: true } as never), /unknown setting: skipMergeApproval/, "a file with the key is refused whole, never read");
	});

	test("the job's own flags beat them, both ways", () => {
		assert.deepEqual(resolveRunOptions({ skipPlanApproval: true, skipPushApproval: true, fileIssues: false }, { autoApprove: false, noIssues: false }), {});
		assert.deepEqual(resolveRunOptions({}, { autoApprove: true, noIssues: true }), { skipPlanApproval: true, skipPushApproval: true, noIssues: true });
		assert.deepEqual(resolveRunOptions({ skipPlanApproval: true }, { skipPlanApproval: false, skipPushApproval: true }), { skipPushApproval: true });
		assert.deepEqual(resolveRunOptions({}, { autoApprove: true, skipPlanApproval: false }), { skipPushApproval: true }, "an own flag beats the job's shorthand");
	});

	test("no gate means no skipped approval: the global flag does not apply, and asking for it is refused", () => {
		assert.deepEqual(resolveRunOptions({ autoApprove: true, skipPlanApproval: true }, {}, true), {});
		for (const flags of [{ autoApprove: true }, { skipPlanApproval: true }, { skipPushApproval: true }]) assert.throws(() => resolveRunOptions({}, flags, true), /permission gate/);
	});

	test("a save from the panel with the two skips replaces the old autoApprove", () => {
		const s = updateSettings({ autoApprove: true }, { skipPlanApproval: false, skipPushApproval: true });
		assert.deepEqual(s, { skipPlanApproval: false, skipPushApproval: true });
		assert.throws(() => updateSettings({}, { skipPlanApproval: "yes" } as never), /skipPlanApproval/);
	});
});

describe("tier2Paths and a run with no gate", () => {
	test("not refused: a list in the settings only adds to the built-in one, also with no risk-map.yml (#153)", () => {
		assert.deepEqual(resolveRunOptions({ tier2Paths: ["web/**"], repos: { [dir()]: { tier2Paths: ["web/**"] } } }, {}, true), {});
	});
});

describe("tier2Paths", () => {
	test("accepted at the top and per folder, and read back", () => {
		const s = { tier2Paths: ["src/pay/**", "*.sql"], repos: { [resolve("/r")]: { tier2Paths: ["infra/**"], models: { planner: "zai/glm-5.3" } } } };
		assert.deepEqual(checkSettings(s), s);
		const home = dir();
		saveSettings(home, s);
		assert.deepEqual(readSettings(home), s);
	});

	test("refused: each glob that would never match or is not a glob", () => {
		const globs: [unknown, RegExp][] = [
			["src/**", /tier2Paths must be a list/],
			[[3], /tier2Paths/],
			[["  "], /tier2Paths/],
			[[""], /tier2Paths/],
			[["/abs/**"], /tier2Paths.*\//],
			[["!src/**"], /tier2Paths/],
			[["a/../b"], /\.\./],
			[[".."], /\.\./],
			[["a\u0000b"], /control/],
			[["a\nb"], /control/],
			[["x".repeat(201)], /200/],
			[Array.from({ length: 101 }, (_, i) => `d${i}/**`), /100/],
		];
		for (const [v, why] of globs) {
			assert.throws(() => checkSettings({ tier2Paths: v }), why, JSON.stringify(v).slice(0, 60));
			assert.throws(() => checkSettings({ repos: { "/r": { tier2Paths: v } } }), why, JSON.stringify(v).slice(0, 60));
		}
		assert.doesNotThrow(() => checkSettings({ tier2Paths: ["a..b/**", "x".repeat(200)] }), "..inside a name is fine");
		// One glob, as the panel checks a row (#149): the same rule and words as a save.
		for (const [g, why] of [["", /cannot be empty/], ["/abs/**", /must not start with \/ or !/], ["!x", /must not start/], ["a/../b", /\.\. segment/], ["a\tb", /control character/], ["x".repeat(201), /at most 200/]] as const) {
			assert.match(globProblem(g) ?? "", why, g.slice(0, 20));
			assert.throws(() => updateSettings({}, { tier2Paths: [g] }), new RegExp(`tier2Paths: ${(globProblem(g) ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
		}
		for (const g of ["src/payments/**", "**/*.sql", " a/** ", "a..b"]) assert.equal(globProblem(g), undefined, g);
	});

	test("a folder's list and the global one together hold at most 83 globs: the gate uses only the first 100 of CREW_TIER2_GLOBS (#145), and the built-in and always lists take 17 once a root form is left out for its `**/` form (#193)", () => {
		assert.equal(MAX_SETTINGS_TIER2_GLOBS, MAX_TIER2_GLOBS - dropCovered([...new Set([...DEFAULT_TIER2, ...ALWAYS_TIER2, ...CREW_ALWAYS_TIER2])]).length);
		assert.equal(MAX_SETTINGS_TIER2_GLOBS, 83);
		const globs = (from: number, n: number) => Array.from({ length: n }, (_, i) => `d${from + i}/**`);
		assert.doesNotThrow(() => checkSettings({ tier2Paths: globs(0, 60), repos: { "/r": { tier2Paths: globs(0, 83) } } }), "a glob in both counts once");
		assert.doesNotThrow(() => checkSettings({ tier2Paths: globs(0, 40), repos: { "/r": { tier2Paths: globs(40, 43) } } }));
		assert.throws(() => checkSettings({ tier2Paths: globs(0, 84) }), /tier2Paths: at most 83 globs \(the gate takes 100, and 17 go to the built-in and always-Tier-2 files\): remove 1$/);
		assert.throws(() => checkSettings({ tier2Paths: globs(0, 93) }), /: remove 10$/, "says how many to remove");
		assert.throws(() => checkSettings({ tier2Paths: globs(0, 40), repos: { "/r": { tier2Paths: globs(40, 44) } } }), /repos: \/r: tier2Paths: with the global tier2Paths, at most 83 globs \(84\): remove 1/);
		assert.throws(() => updateSettings({ repos: { "/r": { tier2Paths: globs(0, 60) } } }, { tier2Paths: globs(60, 24) }), /at most 83 globs/, "a panel save of the global list too");
		const repo = tempDir("crew-limit-");
		const home = tempDir("crew-limit-home-");
		saveSettings(home, { tier2Paths: globs(0, 83) });
		assert.equal(gateTier2Globs({ repo, riskMap: {} }, home).length, 100, "no risk-map.yml: the most the settings take still fits the gate, with the built-in and always lists");
		writeFileSync(join(repo, "risk-map.yml"), "tier2:\n");
		assert.equal(gateTier2Globs({ repo, riskMap: { globs: [] } }, home).length, 90, "an empty map: the always lists and the settings");
	});

	test("a settings file with 77 tier2Paths still loads and, with the built-in and always lists, still fits the gate's 100 (a built-in entry never shrinks an owner's list)", () => {
		const home = tempDir("crew-77-home-");
		const repo = tempDir("crew-77-");
		const owner = Array.from({ length: 77 }, (_, i) => `d${i}/**`);
		writeFileSync(settingsFile(home), JSON.stringify({ tier2Paths: owner }));
		assert.deepEqual(readSettings(home).tier2Paths, owner);
		assert.ok(MAX_SETTINGS_TIER2_GLOBS >= 77);
		const sent = gateTier2Globs({ repo, riskMap: {} }, home);
		assert.ok(sent.length <= MAX_TIER2_GLOBS, `${sent.length} globs`);
		assert.ok(owner.every((g) => sent.includes(g)) && sent.includes("**/.gitattributes"), "every owner glob and the new built-in entry reach the gate");
		assert.ok(JSON.stringify(sent).length < 32_000, "and the variable is small");
	});

	test("a root form left out for its `**/` form matches nothing the `**/` form does not (the gate reads `**/` as zero or more folders)", () => {
		const all = [...new Set([...DEFAULT_TIER2, ...CREW_ALWAYS_TIER2])];
		const dropped = all.filter((g) => !dropCovered(all).includes(g));
		assert.deepEqual(dropped, [".env*", "package.json", ".npmrc", ".claude/**", ".mcp.json", "CLAUDE.md", "CLAUDE.local.md"]);
		for (const g of dropped) {
			const path = g.replace(/\*\*/g, "x").replace(/\*/g, "y");
			assert.ok(globMatcher(`**/${g}`).test(path), `**/${g} matches ${path}`);
			assert.ok(globMatcher(g).test(path), `${g} matches ${path}`);
		}
	});

	test("the exceptions to Skip Tier 2 rules (ADR 0034): set by the panel, trimmed, cleared when empty, checked as globs, counted with tier2Paths", () => {
		const s = updateSettings({}, { skipTier2: true, skipTier2Except: [" src/pay/ ".trim() + "**", "db/schema.sql"] });
		assert.deepEqual(s, { skipTier2: true, skipTier2Except: ["src/pay/**", "db/schema.sql"] });
		assert.deepEqual(updateSettings(s, { skipTier2Except: [] }), { skipTier2: true });
		assert.throws(() => updateSettings({}, { skipTier2Except: ["/x"] }), /skipTier2Except/);
		assert.throws(() => updateSettings({}, { repo: "/r", skipTier2Except: ["a"] }), /repo needs/, "for all folders only");
		const many = (p: string) => Array.from({ length: MAX_SETTINGS_TIER2_GLOBS }, (_, i) => `${p}${i}/**`);
		assert.throws(() => checkSettings({ tier2Paths: many("a"), skipTier2Except: ["b/**"] }), /skipTier2Except with tier2Paths/, "both go to the gate");
	});

	test("the panel sets the global list, trimmed; an empty list clears the key", () => {
		const s = updateSettings({ autoApprove: true }, { tier2Paths: [" src/pay/** "] });
		assert.deepEqual(s, { autoApprove: true, tier2Paths: ["src/pay/**"] });
		assert.deepEqual(updateSettings(s, { tier2Paths: [] }), { autoApprove: true });
		assert.throws(() => updateSettings({}, { tier2Paths: ["/x"] }), /tier2Paths/);
	});

	test("with repo it sets the folder's list; an empty list deletes the key and then the folder", () => {
		const repo = dir();
		const s = updateSettings({ tier2Paths: ["g/**"] }, { repo, tier2Paths: ["f/**"] });
		assert.deepEqual(s, { tier2Paths: ["g/**"], repos: { [repo]: { tier2Paths: ["f/**"] } } });
		assert.deepEqual(updateSettings(s, { repo, tier2Paths: [] }), { tier2Paths: ["g/**"] });
	});

	test("a folder's models save keeps its tier2Paths, and the other way round", () => {
		const repo = dir();
		const a = updateSettings({}, { repo, tier2Paths: ["f/**"] });
		const b = updateSettings(a, { repo, models: { planner: "zai/glm-5.2" } });
		assert.deepEqual(b.repos, { [repo]: { tier2Paths: ["f/**"], models: { planner: "zai/glm-5.2" } } });
		assert.deepEqual(updateSettings(b, { repo, models: {} }).repos, { [repo]: { tier2Paths: ["f/**"] } }, "clearing the models keeps the globs");
		assert.deepEqual(updateSettings(b, { repo, tier2Paths: [] }).repos, { [repo]: { models: { planner: "zai/glm-5.2" } } }, "clearing the globs keeps the models");
		assert.deepEqual(updateSettings(b, { repo, models: { planner: "zai/glm-5.2" }, tier2Paths: ["g/**"] }).repos, { [repo]: { tier2Paths: ["g/**"], models: { planner: "zai/glm-5.2" } } }, "both in one save");
	});

	test("repo needs models or tier2Paths", () => {
		assert.throws(() => updateSettings({}, { repo: dir() }), /repo needs models/);
	});

	test("a folder key with a trailing slash lands on the same folder", () => {
		const repo = dir();
		assert.deepEqual(updateSettings({}, { repo: `${repo}/`, tier2Paths: ["f/**"] }).repos, { [repo]: { tier2Paths: ["f/**"] } });
	});
});

test("tier2: ask, proposal or skip; the panel may set it; only proposal is saved on a job (#100)", () => {
	assert.deepEqual(checkSettings({ tier2: "skip" }), { tier2: "skip" });
	assert.throws(() => checkSettings({ tier2: "draft-pr" }), /tier2 must be one of ask, proposal, skip/);
	assert.deepEqual(updateSettings({}, { tier2: "proposal" }), { tier2: "proposal" });
	assert.deepEqual(updateSettings({ tier2: "proposal" }, { tier2: "ask" }), {}, "ask is the default: nothing saved");
	assert.throws(() => updateSettings({}, { tier2: "yes" } as never), /tier2 must be/);
	assert.deepEqual(resolveRunOptions({ tier2: "proposal" }, {}, true), { tier2: "proposal" });
	assert.deepEqual(resolveRunOptions({ tier2: "skip" }, {}, true), {}, "skip is for board passes");
});

describe("modelChoices: the lists the model picker may choose from (ADR 0037)", () => {
	test("two to ten distinct names for planner, worker or reviewer", () => {
		const ok = { modelChoices: { worker: ["anthropic/claude-haiku-5-5:medium", "anthropic/claude-sonnet-5-5:high"] } };
		assert.deepEqual(checkSettings(ok).modelChoices, ok.modelChoices);
		assert.throws(() => checkSettings({ modelChoices: { worker: ["anthropic/claude-sonnet-5-5"] } }), /use models\.worker for one model/);
		assert.throws(() => checkSettings({ modelChoices: { coach: ["a/b", "a/c"] } }), /modelChoices: no role coach/);
		assert.throws(() => checkSettings({ modelChoices: { worker: ["a/b", "a/b"] } }), /twice/);
		assert.throws(() => checkSettings({ modelChoices: { worker: ["a/b", "-x"] } }), /invalid model name/);
		assert.throws(() => checkSettings({ modelChoices: { worker: Array.from({ length: 11 }, (_, i) => `a/m${i}`) } }), /at most 10/);
		assert.throws(() => checkSettings({ modelChoices: ["a/b"] }), /modelChoices must be an object/);
		assert.throws(() => checkSettings({ modelChoices: { worker: "a/b" } }), /modelChoices: worker must be a list/);
		const app = resolve("/w/app");
		assert.deepEqual(checkSettings({ repos: { [app]: { modelChoices: { worker: ["a/b", "a/c"] } } } }).repos?.[app]?.modelChoices, { worker: ["a/b", "a/c"] }, "a folder may have its own lists (#353)");
		assert.throws(() => checkSettings({ repos: { [app]: { modelChoices: { worker: ["a/b"] } } } }), /repos: .*app: modelChoices: worker needs two models or more/);
		assert.throws(() => checkSettings({ repos: { [app]: { modelChoices: { coach: ["a/b", "a/c"] } } } }), /repos: .*app: modelChoices: no role coach/);
	});

	test("a folder's lists replace the global list role by role; .crew.json still sets none; the gate proof sees them (#353)", () => {
		const home = tempDir("crew-choices-folder-");
		const app = tempDir("crew-choices-app-");
		const other = tempDir("crew-choices-other-");
		const [W, R, W2, P] = [["a/w1", "a/w2"], ["a/r1", "a/r2"], ["b/w3", "b/w4"], ["c/p1", "c/p2"]];
		writeFileSync(join(home, "settings.json"), JSON.stringify({ modelChoices: { worker: W, reviewer: R }, repos: { [app]: { modelChoices: { worker: W2, planner: P } } } }));
		writeFileSync(join(app, ".crew.json"), JSON.stringify({ modelChoices: { worker: ["x/y", "x/z"] } }));
		assert.deepEqual(settingsConfigFor(home)(app).modelChoices, { worker: W2, reviewer: R, planner: P });
		assert.deepEqual(settingsConfigFor(home)(other).modelChoices, { worker: W, reviewer: R });
		for (const m of [...W2, ...P, ...R]) assert.ok(configModels(settingsConfigFor(home)(app)).includes(m), m);
		writeFileSync(join(home, "settings.json"), JSON.stringify({ repos: { [app]: { modelChoices: { worker: W2 } } } }));
		assert.deepEqual(settingsConfigFor(home)(app).modelChoices, { worker: W2 }, "a folder's lists with no global ones");
		assert.equal(settingsConfigFor(home)(other).modelChoices, undefined);
		assert.deepEqual(updateSettings(readSettings(home), { repo: app, models: { worker: "a/w1" } }).repos?.[app]?.modelChoices, { worker: W2 }, "a panel save of the folder keeps its lists");
	});

	test("reaches the config from settings only, never from .crew.json", () => {
		const home = tempDir("crew-choices-");
		const repo = tempDir("crew-choices-repo-");
		const fromSettings = { worker: ["anthropic/claude-haiku-5-5:medium", "anthropic/claude-sonnet-5-5:high"] };
		writeFileSync(join(home, "settings.json"), JSON.stringify({ modelChoices: fromSettings }));
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ modelChoices: { worker: ["x/y", "x/z"] } }));
		assert.deepEqual(settingsConfigFor(home)(repo).modelChoices, fromSettings);
		assert.equal(loadConfig(repo).modelChoices, undefined);
	});

	test("a panel save keeps the lists", () => {
		const lists = { reviewer: ["openai/gpt-6-sol", "zai/glm-5.3:high"] };
		assert.deepEqual(updateSettings({ modelChoices: lists }, { fileIssues: false }).modelChoices, lists);
	});

	test("a panel save sets them for all folders, also with repo; empty clears; a bad list saves nothing (#352)", () => {
		const lists = { worker: ["anthropic/claude-haiku-5-5:medium", "anthropic/claude-sonnet-5-5:high"] };
		assert.deepEqual(updateSettings({ modelChoices: { reviewer: ["a/b", "a/c"] } }, { modelChoices: lists }).modelChoices, lists);
		const folder = updateSettings({}, { modelChoices: lists, repo: "/r", models: {} });
		assert.deepEqual(folder.modelChoices, lists);
		assert.equal(folder.repos, undefined);
		assert.equal("modelChoices" in updateSettings({ modelChoices: lists }, { modelChoices: {} }), false);
		assert.throws(() => updateSettings({}, { modelChoices: { worker: ["a/b"] } }), /two models or more/);
	});

	test("modelPicker false turns the picker off and keeps the lists; on is the default, so it removes the key", () => {
		const home = tempDir("crew-picker-off-");
		const app = tempDir("crew-picker-off-app-");
		const lists = { worker: ["a/w1", "a/w2"] };
		writeFileSync(join(home, "settings.json"), JSON.stringify({ modelPicker: false, modelChoices: lists, repos: { [app]: { modelChoices: { planner: ["c/p1", "c/p2"] } } } }));
		assert.equal(settingsConfigFor(home)(app).modelChoices, undefined, "off: no step gets a list, a folder's neither");
		const off = updateSettings({ modelChoices: lists }, { modelPicker: false });
		assert.equal(off.modelPicker, false);
		assert.deepEqual(off.modelChoices, lists, "off keeps the lists");
		assert.equal("modelPicker" in updateSettings(off, { modelPicker: true }), false);
		assert.equal(updateSettings(off, { fileIssues: false }).modelPicker, false, "a save of other settings keeps it");
		assert.throws(() => checkSettings({ modelPicker: "no" }), /modelPicker must be true or false/);
	});
});

test("pickMode: checked, global only, and best removes the key (#381)", () => {
	assert.equal(checkSettings({ pickMode: "moderate" }).pickMode, "moderate");
	assert.throws(() => checkSettings({ pickMode: "cheap" }), /pickMode must be one of cost, moderate, best/);
	assert.throws(() => checkSettings({ repos: { "/a": { pickMode: "cost" } } }), /repos: pickMode cannot be set for one folder/);
	assert.equal(updateSettings({}, { pickMode: "moderate" }).pickMode, "moderate");
	assert.equal(updateSettings({ pickMode: "cost" }, { pickMode: "best" }).pickMode, undefined);
	assert.equal(updateSettings({ pickMode: "cost" }, { fileIssues: false }).pickMode, "cost");
	assert.throws(() => updateSettings({}, { pickMode: "cheap" } as never), /pickMode must be one of/);
});

test("a panel save sets allowSameModelReview; off removes the key (#352)", () => {
	assert.equal(updateSettings({}, { allowSameModelReview: true }).allowSameModelReview, true);
	assert.equal("allowSameModelReview" in updateSettings({ allowSameModelReview: true }, { allowSameModelReview: false }), false);
	assert.equal(updateSettings({ allowSameModelReview: true }, { fileIssues: false }).allowSameModelReview, true);
	assert.throws(() => updateSettings({}, { allowSameModelReview: "yes" } as never), /allowSameModelReview must be true or false/);
});

test("allowSameModelReview comes from settings only (ADR 0037)", () => {
	assert.equal(checkSettings({ allowSameModelReview: true }).allowSameModelReview, true);
	assert.throws(() => checkSettings({ allowSameModelReview: "yes" }), /allowSameModelReview must be true or false/);
	const home = tempDir("crew-same-");
	const repo = tempDir("crew-same-repo-");
	writeFileSync(join(home, "settings.json"), JSON.stringify({ allowSameModelReview: true }));
	writeFileSync(join(repo, ".crew.json"), JSON.stringify({ allowSameModelReview: true }));
	assert.equal(settingsConfigFor(home)(repo).allowSameModelReview, true);
	assert.equal(loadConfig(repo).allowSameModelReview, undefined, "a worker can write .crew.json");
});
