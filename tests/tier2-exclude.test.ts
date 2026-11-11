import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { gateTier2Globs, jobTier2Exclude, jobTier2Globs, mergeTier2, riskMapGlobs, settingsTier2Exclude, tier2Builtins, tier2Globs } from "../src/ci-checks.ts";
import { DEFAULTS } from "../src/config.ts";
import { stepEnv } from "../src/engine.ts";
import { gateDecision, type GateRules, takesTier2Exclude } from "../src/engines/durable-gate.ts";
import { addWorktreeMap, newJob } from "../src/flow-new-job.ts";
import { stepRequest } from "../src/flow-steps.ts";
import { saveAnswer } from "../src/panel/risk-map.ts";
import { checkSettings, readSettings, settingsTier2, updateSettings } from "../src/settings.ts";
import { ALWAYS_TIER2, builtinTier2, CREW_ALWAYS_TIER2, DEFAULT_TIER2, excludeProblem, TIER2_PAIRS } from "../src/tier2-lists.ts";
import { BUILTIN_PAIRS } from "../src/panel/ui/riskmap.js";
import * as gateRules from "./fixtures/gate-rules.ts";
import * as oldGateRules from "./fixtures/gate-rules-ab2a368.ts";
import { AHEAD_OF_PIN } from "./helpers/ahead-of-pin.ts";
import { tempDir } from "./helpers/temp.ts";

/** #143: `tier2Exclude` leaves built-in Tier 2 entries out, in crew's checks and in the gate (CREW_TIER2_EXCLUDE, northernaut-pi ADR 0004). */

const fresh = (name: string) => tempDir(`crew-${name}-`);
const home = (settings?: object) => {
	const h = fresh("t2xhome");
	if (settings) writeFileSync(join(h, "settings.json"), JSON.stringify(settings));
	return h;
};
const folder = (map?: string) => {
	const r = fresh("t2xrepo");
	if (map !== undefined) writeFileSync(join(r, "risk-map.yml"), map);
	return r;
};
const PKG = ["package.json", "**/package.json"];
const REMOVABLE = DEFAULT_TIER2.filter((g) => !ALWAYS_TIER2.includes(g));
const step = { role: "worker", round: 1, sessionId: "s", model: "m", status: "running", startedAt: "", cost: 0 } as const;

describe("tier2Exclude in settings.json (#143)", () => {
	test("takes only exact entries of the built-in list, never the gate's own rules, globally and per folder", () => {
		const repo = folder();
		assert.deepEqual(checkSettings({ tier2Exclude: REMOVABLE, repos: { [repo]: { tier2Exclude: PKG } } }).tier2Exclude, REMOVABLE);
		for (const always of ALWAYS_TIER2) {
			assert.throws(() => checkSettings({ tier2Exclude: [always] }), /permission gate's own rules and can never be removed/, always);
			assert.throws(() => checkSettings({ repos: { [repo]: { tier2Exclude: [always] } } }), /repos: .*tier2Exclude: .*can never be removed/, always);
		}
		for (const bad of ["*.json", "package.*", "PACKAGE.JSON", "src/auth/**", ".git", "**"]) assert.throws(() => checkSettings({ tier2Exclude: [bad] }), /not an entry of the built-in list/, bad);
		assert.throws(() => checkSettings({ tier2Exclude: " package.json" }), /must be a list/);
		assert.throws(() => checkSettings({ tier2Exclude: [" package.json"] }), /trimmed and listed once/, "the file's own list as it stands");
		assert.throws(() => checkSettings({ tier2Exclude: ["package.json", "package.json"] }), /trimmed and listed once/);
		assert.throws(() => checkSettings({ tier2Exclude: [1] }), /must be a string/);
		assert.deepEqual(REMOVABLE.filter((g) => excludeProblem(g)), [], "every other built-in entry can be removed");
	});

	test("half a pair is refused: alone, and split between the global list and a folder's (#143)", () => {
		const repo = folder();
		assert.throws(() => checkSettings({ tier2Exclude: ["**/package.json"] }), /tier2Exclude: list both package\.json and \*\*\/package\.json, or neither/);
		assert.throws(() => checkSettings({ tier2Exclude: [".env*"] }), /list both \.env\* and \*\*\/\.env\*/);
		assert.throws(() => checkSettings({ tier2Exclude: ["**/.npmrc"] }), /list both \.npmrc and \*\*\/\.npmrc/, "northernaut-pi bfd6f12's pair");
		assert.throws(() => checkSettings({ repos: { [repo]: { tier2Exclude: ["**/package.json"] } } }), /repos: .*tier2Exclude, with the global tier2Exclude: list both package\.json/);
		assert.throws(() => checkSettings({ tier2Exclude: ["package.json"], repos: { [repo]: { tier2Exclude: ["**/package.json"] } } }), /list both package\.json and \*\*\/package\.json/);
		assert.throws(() => updateSettings({}, { tier2Exclude: ["package.json"] }), /list both/, "a save too");
		assert.doesNotThrow(() => checkSettings({ tier2Exclude: PKG, repos: { [repo]: { tier2Exclude: [".env*", "**/.env*"] } } }));
		assert.deepEqual(TIER2_PAIRS, BUILTIN_PAIRS, "the panel's rows pair the same entries");
	});

	test("the panel saves it like tier2Paths: global, or the folder's, merged into the folder's entry; empty clears it", () => {
		const repo = folder();
		const s = updateSettings({}, { tier2Exclude: [" .env*", "**/.env*", ".env*"] });
		assert.deepEqual(s.tier2Exclude, [".env*", "**/.env*"], "trimmed, once each");
		const t = updateSettings(updateSettings(s, { repo, tier2Paths: ["x/**"] }), { repo, tier2Exclude: PKG });
		assert.deepEqual(t.repos, { [repo]: { tier2Paths: ["x/**"], tier2Exclude: PKG } });
		assert.deepEqual(settingsTier2(t, repo).exclude, [".env*", "**/.env*", ...PKG], "the two scopes add up");
		assert.deepEqual(settingsTier2(t, folder()).exclude, [".env*", "**/.env*"]);
		assert.equal(updateSettings(t, { tier2Exclude: [] }).tier2Exclude, undefined);
		assert.deepEqual(updateSettings(t, { repo, tier2Exclude: [] }).repos, { [repo]: { tier2Paths: ["x/**"] } });
		assert.throws(() => updateSettings(t, { repo, tier2Exclude: [".pi/**"] }), /can never be removed/);
		assert.doesNotThrow(() => updateSettings({}, { repo, tier2Exclude: PKG }), "a folder save of excludes alone");
	});

	test("a save that only puts protection back is not refused for another folder's half pair; its orphan half is dropped (#167)", () => {
		const a = folder();
		const b = folder();
		const current = checkSettings({ tier2Exclude: PKG, repos: { [a]: { tier2Exclude: ["package.json"] }, [b]: { tier2Paths: ["x/**"], tier2Exclude: ["package.json"] } } });
		const after = updateSettings(current, { tier2Exclude: [] });
		assert.equal(after.tier2Exclude, undefined);
		assert.deepEqual(after.repos, { [b]: { tier2Paths: ["x/**"] } }, "the orphan half is gone, an entry left empty goes, other settings stay");
		assert.deepEqual(saveAnswer(current, after, undefined).dropped, [{ folder: a, entries: ["package.json"] }, { folder: b, entries: ["package.json"] }], "the answer names what was dropped");
		assert.deepEqual(saveAnswer(current, after, undefined).excluded, { global: [], folder: [] });
		const some = updateSettings(checkSettings({ tier2Exclude: [...PKG, ".github/**"], repos: { [a]: { tier2Exclude: ["package.json"] } } }), { tier2Exclude: [".github/**"] });
		assert.deepEqual([some.tier2Exclude, some.repos], [[".github/**"], undefined], "a put back of one pair, with another entry kept");
		const unchanged = checkSettings({ tier2Exclude: PKG, repos: { [a]: { tier2Exclude: ["package.json"] } } });
		assert.deepEqual(updateSettings(unchanged, { tier2Exclude: PKG }).repos, unchanged.repos, "nothing put back: nothing dropped");
		assert.deepEqual(saveAnswer(unchanged, updateSettings(unchanged, { tier2Exclude: PKG }), undefined).dropped, []);
	});

	test("a save that removes protection keeps the full half-pair check, also when it puts something back too (#167)", () => {
		const a = folder();
		const current = checkSettings({ tier2Exclude: PKG, repos: { [a]: { tier2Exclude: ["package.json"] } } });
		assert.throws(() => updateSettings(current, { tier2Exclude: [".github/**"] }), /list both package\.json and \*\*\/package\.json/, "global: the pair out, .github in: adds an entry, so the folder's half is still refused");
		assert.throws(() => updateSettings({}, { tier2Exclude: ["package.json"] }), /list both/);
		assert.throws(() => updateSettings(checkSettings({ tier2Exclude: PKG }), { tier2Exclude: ["package.json"] }), /list both/, "a put back that leaves the global list itself half a pair is still refused");
	});

	test("never from .crew.json: a worker can write that file", () => {
		const repo = folder();
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ tier2Exclude: PKG }));
		assert.ok(tier2Globs(repo, home()).includes("package.json"));
	});
});

describe("crew's checks and the gate leave out the same entries (#143)", () => {
	test("no risk-map.yml: the built-in list less the excludes, never the always list; a map is never changed", () => {
		assert.deepEqual(new Set(mergeTier2(undefined, [], [], PKG).map((s) => s.glob)), new Set([...builtinTier2(PKG), ...CREW_ALWAYS_TIER2]), "with crew's own always list (#193), which no exclude removes");
		assert.ok(CREW_ALWAYS_TIER2.every((g) => excludeProblem(g)), "nor can an exclude name one");
		assert.ok(!builtinTier2(PKG).includes("package.json") && !builtinTier2(PKG).includes("**/package.json"));
		assert.deepEqual(builtinTier2(DEFAULT_TIER2), [...ALWAYS_TIER2], "never less than the gate's own rules");
		const mapped = folder('tier2:\n  - "package.json"\n');
		assert.ok(tier2Globs(mapped, home({ tier2Exclude: PKG })).includes("package.json"), "a repo map is the repo owners' decision");
		assert.ok(tier2Globs(folder(), home({ tier2Exclude: PKG, tier2Paths: ["package.json"] })).includes("package.json"), "a settings glob puts it back, as in the gate");
	});

	test("the built-in and never-removable lists equal the gate's (tests/fixtures/gate-rules.ts)", () => {
		const bare = folder();
		assert.deepEqual(tier2Builtins().defaults.filter((g) => !AHEAD_OF_PIN.includes(g)), gateRules.DEFAULT_TIER2, "less what the pinned gate has not got yet (tests/helpers/ahead-of-pin.ts)");
		// Asked to remove everything, the gate keeps exactly its never-removable entries: crew's ALWAYS_TIER2.
		assert.deepEqual(gateRules.tier2Globs(bare, { add: [], exclude: [...gateRules.DEFAULT_TIER2] }), [...ALWAYS_TIER2]);
		for (const g of REMOVABLE) assert.ok(!gateRules.tier2Globs(bare, { add: [], exclude: [g] }).includes(g), `the gate removes ${g}`);
	});

	test("a .gitattributes in any folder is Tier 2 with no risk-map.yml, as northernaut-pi phase 0b has it, and an exclude can still free it", () => {
		const repo = folder();
		for (const path of [".gitattributes", "web/.gitattributes"]) assert.ok(tier2Globs(repo, home()).some((g) => g === "**/.gitattributes"), path);
		assert.ok(DEFAULT_TIER2.includes("**/.gitattributes") && !ALWAYS_TIER2.includes("**/.gitattributes"));
		assert.equal(excludeProblem("**/.gitattributes"), undefined, "a built-in entry, not one of the gate's own rules");
		assert.ok(!builtinTier2(["**/.gitattributes"]).includes("**/.gitattributes"));
		const h = home();
		const req = stepRequest(newJob("t", repo, DEFAULTS, {}, h), step, DEFAULTS, "p", false, h);
		assert.ok(req.tier2Globs?.includes("**/.gitattributes"), "the gate gets it in CREW_TIER2_GLOBS too, until the pinned gate has it itself");
	});

	test("a job with no risk-map.yml: the joined list crew sends in CREW_TIER2_GLOBS leaves the excluded entries out, so the gate does not put them back", () => {
		const repo = folder();
		const h = home({ tier2Exclude: PKG, tier2Paths: ["web/**"] });
		const job = newJob("t", repo, DEFAULTS, {}, h);
		const req = stepRequest(job, step, DEFAULTS, "p", false, h);
		assert.deepEqual(req.tier2Exclude, PKG);
		const gate = gateRules.tier2Globs(repo, { add: req.tier2Globs ?? [], exclude: req.tier2Exclude ?? [] });
		const crew = jobTier2Globs(job, h);
		assert.ok(crew.every((g) => gate.includes(g) || gate.includes(`**/${g}`)), "crew checks what the gate checks (a root form is covered by its double-star form)");
		assert.ok(gate.every((g) => crew.includes(g)), "and the gate checks nothing more");
		assert.ok(!gate.includes("package.json") && gate.includes("web/**"));
		assert.equal(stepRequest(newJob("t", folder(), DEFAULTS, {}, home()), step, DEFAULTS, "p", false, home()).tier2Exclude, undefined, "none: not passed");
	});

	test("a job that saw a risk-map.yml at its start gets no excludes, even when a step deletes the map (the gate picks its branch at each call)", () => {
		const repo = folder('tier2:\n  - "secret/**"\n');
		const h = home({ tier2Exclude: PKG });
		const job = newJob("t", repo, DEFAULTS, {}, h);
		rmSync(join(repo, "risk-map.yml"));
		const req = stepRequest(job, step, DEFAULTS, "p", false, h);
		assert.equal(req.tier2Exclude, undefined);
		assert.ok(gateRules.tier2Globs(repo, { add: req.tier2Globs ?? [], exclude: req.tier2Exclude ?? [] }).includes("package.json"), "the gate, now with no map, keeps package.json");
		assert.deepEqual(jobTier2Exclude({ ...job, riskMap: undefined }, h), [], "a job saved before #159: none");
	});

	test("a worktree job with a map on either side gets no excludes, and the side with none takes the whole built-in list", () => {
		const h = home({ tier2Exclude: PKG });
		for (const [main, here] of [['tier2:\n  - "main/**"\n', undefined], [undefined, 'tier2:\n  - "origin/**"\n']]) {
			const job = newJob("t", folder(main), DEFAULTS, { worktree: true }, h);
			addWorktreeMap(Object.assign(job, { repo: folder(here) }), h, riskMapGlobs(job.repo));
			assert.ok(job.riskMap?.globs?.includes("package.json") && job.riskMap.globs.includes("**/package.json"));
			assert.ok(gateTier2Globs(job, h).includes("**/package.json"), "package.json itself is covered by its double-star form");
			assert.equal(stepRequest(job, step, DEFAULTS, "p", false, h).tier2Exclude, undefined);
		}
		const neither = newJob("t", folder(), DEFAULTS, { worktree: true }, h);
		addWorktreeMap(Object.assign(neither, { repo: folder() }), h, undefined);
		assert.deepEqual(stepRequest(neither, step, DEFAULTS, "p", false, h).tier2Exclude, PKG, "no map on either side");
	});

	test("a CI job saves its excludes with its list at the start, and only with no risk-map.yml", () => {
		const repo = folder();
		const h = home({ tier2Exclude: [".github/**"] });
		const job = newJob("t", repo, DEFAULTS, { ci: {} }, h);
		assert.ok(!job.ci?.tier2Globs.includes(".github/**") && job.ci?.tier2Globs.includes("package.json"));
		assert.deepEqual(job.ci?.tier2Exclude, [".github/**"]);
		assert.deepEqual(stepRequest(job, step, DEFAULTS, "p", false, home()).tier2Exclude, [".github/**"], "the saved ones, not the settings now");
		assert.equal(newJob("t", folder('tier2:\n  - "x/**"\n'), DEFAULTS, { ci: {} }, h).ci?.tier2Exclude, undefined);
		assert.deepEqual(settingsTier2Exclude(repo, h), [".github/**"]);
	});

	test("CREW_TIER2_EXCLUDE comes only from the job: JSON when set, absent when empty, never from crew's own environment", () => {
		const req = { role: "worker" as const, sessionId: "s", model: "a/b", tools: ["read"], prompt: "p", cwd: ".", resume: false };
		const base = { CREW_TIER2_EXCLUDE: '["package.json","**/package.json"]', PATH: "/bin" };
		assert.equal(stepEnv(req, base, []).CREW_TIER2_EXCLUDE, undefined);
		assert.equal(stepEnv({ ...req, tier2Exclude: [] }, base, []).CREW_TIER2_EXCLUDE, undefined);
		assert.equal(stepEnv({ ...req, tier2Exclude: [".env*"] }, base, []).CREW_TIER2_EXCLUDE, '[".env*"]');
		// Windows: a name in another letter case is the same variable, so it is dropped too (#82).
		const mixed = { crew_tier2_exclude: '["package.json"]', Crew_Allowed_Commands: '["x"]', crew_role: "planner", gh_token: "t", PATH: "/bin" };
		const win = stepEnv(req, mixed, ["GH_TOKEN"], "win32");
		assert.deepEqual(Object.keys(win).filter((k) => /crew_|gh_token/i.test(k)), ["CREW_ROLE"]);
		assert.equal(win.CREW_ROLE, "worker");
		assert.ok(win.GH_CONFIG_DIR, "dropping a token still takes the GitHub login away");
		assert.equal(stepEnv(req, mixed, [], "linux").crew_tier2_exclude, '["package.json"]', "elsewhere it is another variable, which the gate never reads");
	});
});

describe("the durable engine's gate applies the excludes through the gate's own rules (#143)", () => {
	const cwd = folder();
	const write = (path: string, tier2Exclude?: string[], r: GateRules = gateRules) => gateDecision({ tool: "write", path, cwd, role: "worker", ...(tier2Exclude ? { tier2Exclude } : {}), input: { path } }, r);
	const sed = (path: string, tier2Exclude: string[], r: GateRules = gateRules) => gateDecision({ tool: "bash", command: `sed -i s/a/b/ ${path}`, cwd, role: "worker", grantedCommands: [`sed -i s/a/b/ ${path}`], tier2Exclude, input: {} }, r);

	test("an excluded built-in is not Tier 2 for a write or a command; the gate's own rules stay", () => {
		assert.ok(takesTier2Exclude(gateRules));
		assert.match(write("package.json")?.reason ?? "", /^Tier 2 file/);
		assert.equal(write("package.json", PKG), undefined);
		assert.equal(sed("web/package.json", PKG), undefined);
		assert.match(write("package.json", ["package.json"])?.reason ?? "", /^Tier 2 file/, "`**/package.json` still matches the root file");
		assert.match(write(".pi/x", [".pi/**", ...PKG])?.reason ?? "", /^Tier 2 file/);
		assert.match(sed("package.json", [...PKG, "x".repeat(201)]) ? "blocked" : "allowed", /allowed/, "the gate's own parse: a bad entry is dropped");
	});

	test("rules from before CREW_TIER2_EXCLUDE (ab2a368) get the plain list: the excludes do nothing, crew's globs still apply", () => {
		const oldRules = oldGateRules as unknown as GateRules;
		assert.ok(!takesTier2Exclude(oldRules));
		assert.match(write("package.json", PKG, oldRules)?.reason ?? "", /^Tier 2 file/);
		const d = gateDecision({ tool: "write", path: "web/a.ts", cwd, role: "worker", tier2Globs: ["web/**"], tier2Exclude: PKG, input: {} }, oldRules);
		assert.match(d?.reason ?? "", /^Tier 2 file/, "an object would make the old rules drop crew's globs: the plain list keeps them");
	});
});

test("readSettings returns tier2Exclude as saved", () => {
	const h = home({ tier2Exclude: PKG });
	assert.deepEqual(readSettings(h).tier2Exclude, PKG);
});
