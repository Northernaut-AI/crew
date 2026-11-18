import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { claudePluginsCheck } from "../src/panel/health.ts";
import { claudeSkillsView, saveClaudeSkills, type SkillsSaved } from "../src/panel/claude-skills-api.ts";
import { startPanel } from "../src/panel/server.ts";
import { readSettings } from "../src/settings.ts";
import { tempDir } from "./helpers/temp.ts";

/** The panel's skills section (#346, ADR 0038). A fake HOME and a fake crew home: no test reads a real ~/.claude or ~/.crew. */
const GOOD = "---\nname: x\ndescription: a good one\n---\n";
const HOOKED = "---\nname: x\ndescription: bad\nhooks:\n  SessionStart: x\n---\n";
const BASHY = "---\nname: x\ndescription: needs bash\nallowed-tools: Bash\n---\n";

const world = (userSkills: Record<string, string> = {}) => {
	const userHome = tempDir("crew-cs-user-");
	mkdirSync(join(userHome, ".claude", "plugins"), { recursive: true });
	for (const [name, text] of Object.entries(userSkills)) {
		mkdirSync(join(userHome, ".claude", "skills", name), { recursive: true });
		writeFileSync(join(userHome, ".claude", "skills", name, "SKILL.md"), text);
	}
	const home = tempDir("crew-cs-home-");
	return { userHome, home, cache: tempDir("crew-cs-cache-") };
};
const plugin = (dir: string, name: string, skills: Record<string, string>) => {
	mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
	writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name }));
	for (const [s, text] of Object.entries(skills)) {
		mkdirSync(join(dir, "skills", s), { recursive: true });
		writeFileSync(join(dir, "skills", s, "SKILL.md"), text);
	}
	return dir;
};
const install = (userHome: string, plugins: Record<string, string>) =>
	writeFileSync(join(userHome, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: Object.fromEntries(Object.entries(plugins).map(([k, installPath]) => [k, [{ scope: "user", installPath, version: "1" }]])) }));
const saved = (r: { status: number; body: unknown }) => r.body as SkillsSaved;
const health = (w: { home: string; userHome: string }) => claudePluginsCheck(readSettings(w.home).claude, w.home, w.userHome);

describe("saveClaudeSkills (#346)", () => {
	test("import all saves only the entries that pass and lists each skipped one with its reason", () => {
		const w = world({ a: GOOD, b: GOOD, c: GOOD, d: HOOKED });
		const r = saveClaudeSkills(w.home, { add: ["user:a", "user:b", "user:c", "user:d"] }, w.userHome);
		assert.equal(r.status, 200);
		assert.equal(saved(r).saved.length, 3);
		assert.equal(saved(r).skipped.length, 1);
		assert.equal(saved(r).skipped[0].name, "user:d");
		assert.match(saved(r).skipped[0].problem, /hooks/);
		assert.deepEqual(readSettings(w.home).claude?.skills, ["user:a", "user:b", "user:c"]);
		assert.equal(health(w).status, "ok", "after a save the System check is ok");
	});

	test("two plugins with one plugin.json name: the second is skipped", () => {
		const w = world();
		const one = plugin(join(w.cache, "kit-a", "1"), "kit", { x: GOOD });
		const two = plugin(join(w.cache, "kit-b", "1"), "kit", { y: GOOD });
		install(w.userHome, { "kit@m1": one, "kit@m2": two });
		const r = saveClaudeSkills(w.home, { add: ["kit:x", "kit:y"] }, w.userHome);
		assert.deepEqual(saved(r).saved, ["kit:x"]);
		assert.deepEqual(saved(r).skipped.map((s) => s.name), ["kit:y"]);
		assert.match(saved(r).skipped[0].problem, /plugin named "kit"/);
		assert.deepEqual(readSettings(w.home).claude, { pluginDirs: [one], skills: ["kit:x"] });
		assert.equal(health(w).status, "ok");
	});

	test("two entries that pass alone and fail together: a user skill that is in two folders is skipped", () => {
		const w = world({ a: GOOD });
		const dir = tempDir("crew-cs-extra-");
		mkdirSync(join(dir, "a"));
		writeFileSync(join(dir, "a", "SKILL.md"), GOOD);
		writeFileSync(join(w.home, "settings.json"), JSON.stringify({ claude: { skillDirs: [dir] } }));
		// user:a is now in two folders: allowedSkills refuses it ("more than one folder"), so the add is skipped, not saved
		const r = saveClaudeSkills(w.home, { add: ["user:a"] }, w.userHome);
		assert.equal(r.status, 200);
		assert.deepEqual(saved(r).saved, []);
		assert.match(saved(r).skipped[0].problem, /more than one folder/);
	});

	test("a name discovery did not find is refused, and nothing is saved", () => {
		const w = world({ a: GOOD });
		writeFileSync(join(w.home, "settings.json"), `${JSON.stringify({ autoApprove: true })}\n`);
		const before = readFileSync(join(w.home, "settings.json"), "utf8");
		const r = saveClaudeSkills(w.home, { add: ["user:a", "user:nope"] }, w.userHome);
		assert.equal(r.status, 400);
		assert.match((r.body as { error: string }).error, /user:nope is not a skill crew found/);
		assert.equal(readFileSync(join(w.home, "settings.json"), "utf8"), before);
	});

	test("a body with a path or an unknown key is refused", () => {
		const w = world({ a: GOOD });
		for (const body of [{ add: ["/etc"] }, { add: ["../../etc/passwd"] }, { pluginDirs: ["/tmp/x"] }, { add: "user:a" }, { skills: ["user:a"] }, [], null, "x"]) {
			assert.equal(saveClaudeSkills(w.home, body, w.userHome).status, 400, JSON.stringify(body));
		}
		assert.equal(existsSync(join(w.home, "settings.json")), false, "nothing was saved");
	});

	test("remove drops the plugin folder when no skill of it is left", () => {
		const w = world();
		const dir = plugin(join(w.cache, "kit", "1"), "kit", { x: GOOD, z: GOOD });
		install(w.userHome, { "kit@m": dir });
		saveClaudeSkills(w.home, { add: ["kit:x", "kit:z"] }, w.userHome);
		assert.deepEqual(readSettings(w.home).claude?.pluginDirs, [dir]);
		saveClaudeSkills(w.home, { remove: ["kit:x"] }, w.userHome);
		assert.deepEqual(readSettings(w.home).claude, { pluginDirs: [dir], skills: ["kit:z"] });
		saveClaudeSkills(w.home, { remove: ["kit:z"] }, w.userHome);
		assert.equal(readSettings(w.home).claude, undefined, "no skill left: no claude at all");
	});

	test("update moves a stale plugin path to the installPath after a dry run", () => {
		const w = world();
		const old = plugin(join(w.cache, "kit", "7.0.0"), "kit", { x: GOOD });
		const fresh = plugin(join(w.cache, "kit", "7.0.2"), "kit", { x: GOOD, y: GOOD });
		install(w.userHome, { "kit@m": fresh });
		writeFileSync(join(w.home, "settings.json"), JSON.stringify({ claude: { pluginDirs: [old], skills: ["kit:x"] } }));
		const view = claudeSkillsView(w.home, w.userHome);
		assert.equal(view.found.find((f) => f.name === "kit:x")?.newer, fresh);
		assert.equal(view.found.find((f) => f.name === "kit:y")?.status, "refused", "adding from the new folder while the old one is saved: press Update first");
		assert.match(view.found.find((f) => f.name === "kit:y")?.problem ?? "", /Update/);
		const r = saveClaudeSkills(w.home, { update: ["kit"] }, w.userHome);
		assert.equal(r.status, 200);
		assert.deepEqual(readSettings(w.home).claude, { pluginDirs: [fresh], skills: ["kit:x"] });
		assert.equal(claudeSkillsView(w.home, w.userHome).found.find((f) => f.name === "kit:x")?.newer, undefined);
	});

	test("update is refused, nothing saved, when the new version has lost a skill the allowlist names", () => {
		const w = world();
		const old = plugin(join(w.cache, "kit", "1"), "kit", { x: GOOD });
		const fresh = plugin(join(w.cache, "kit", "2"), "kit", { other: GOOD });
		install(w.userHome, { "kit@m": fresh });
		writeFileSync(join(w.home, "settings.json"), JSON.stringify({ claude: { pluginDirs: [old], skills: ["kit:x"] } }));
		const r = saveClaudeSkills(w.home, { update: ["kit"] }, w.userHome);
		assert.equal(r.status, 400);
		assert.match((r.body as { error: string }).error, /kit:x/);
		assert.deepEqual(readSettings(w.home).claude, { pluginDirs: [old], skills: ["kit:x"] });
	});

	test("update of a plugin that is not in the allowlist is refused", () => {
		const w = world();
		const dir = plugin(join(w.cache, "kit", "1"), "kit", { x: GOOD });
		install(w.userHome, { "kit@m": dir });
		assert.equal(saveClaudeSkills(w.home, { update: ["kit"] }, w.userHome).status, 400);
		assert.equal(saveClaudeSkills(w.home, { update: ["nope"] }, w.userHome).status, 400);
	});

	test("a settings.json that is hand-broken is not saved over", () => {
		const w = world({ a: GOOD });
		writeFileSync(join(w.home, "settings.json"), "{ not json");
		assert.equal(saveClaudeSkills(w.home, { add: ["user:a"] }, w.userHome).status, 400);
		assert.equal(readFileSync(join(w.home, "settings.json"), "utf8"), "{ not json");
	});

	test("other settings are kept when the skills change", () => {
		const w = world({ a: GOOD });
		writeFileSync(join(w.home, "settings.json"), JSON.stringify({ autoApprove: true, engine: "claude" }));
		saveClaudeSkills(w.home, { add: ["user:a"] }, w.userHome);
		assert.deepEqual(readSettings(w.home), { autoApprove: true, engine: "claude", claude: { skills: ["user:a"] } });
	});
});

describe("claudeSkillsView (#346)", () => {
	test("a skill with allowed-tools: Bash is shown as refused with the reason; a good one is ok", () => {
		const w = world({ bashy: BASHY, fine: GOOD });
		const view = claudeSkillsView(w.home, w.userHome);
		const bashy = view.found.find((f) => f.name === "user:bashy");
		assert.equal(bashy?.status, "refused");
		assert.match(bashy?.problem ?? "", /not every role has Bash/);
		assert.deepEqual([view.found.find((f) => f.name === "user:fine")?.status, view.found.find((f) => f.name === "user:fine")?.added], ["ok", false]);
	});

	test("the allowlist lists each name with its status: ok, refused, or missing", () => {
		const w = world({ fine: GOOD, bashy: BASHY });
		writeFileSync(join(w.home, "settings.json"), JSON.stringify({ claude: { skills: ["user:fine", "user:gone"] } }));
		const view = claudeSkillsView(w.home, w.userHome);
		assert.deepEqual(view.allowlist.map((a) => [a.name, a.status]), [["user:fine", "ok"], ["user:gone", "missing"]]);
		assert.match(view.allowlist[1].problem ?? "", /no gone\/SKILL\.md/);
		assert.equal(view.found.find((f) => f.name === "user:fine")?.added, true);
	});

	test("a hand-saved skill with allowed-tools: Bash is refused here and the System check is red", () => {
		const w = world({ bashy: BASHY });
		writeFileSync(join(w.home, "settings.json"), JSON.stringify({ claude: { skills: ["user:bashy"] } }));
		assert.equal(claudeSkillsView(w.home, w.userHome).allowlist[0].status, "refused");
		assert.equal(health(w).status, "fail");
	});
});

describe("the panel server, POST /api/claude-skills (#346)", () => {
	const started: { close: () => Promise<void> }[] = [];
	after(async () => {
		for (const p of started) await p.close();
	});
	async function boot() {
		const home = tempDir("crew-cs-srv-");
		for (const d of ["jobs", "improve", "panel/runs"]) mkdirSync(join(home, d), { recursive: true });
		const cli = join(home, "fake.js");
		writeFileSync(cli, "console.log('ok');");
		const p = await startPanel({ home, port: 0, piDir: join(home, "pi"), cli, piRepo: join(home, "nopi"), exec: async () => ({ code: 1, out: "" }), browseRoot: home });
		started.push(p);
		return { home, base: `http://127.0.0.1:${(p.server.address() as AddressInfo).port}`, token: p.token };
	}
	const post = (base: string, path: string, body: unknown, headers: Record<string, string>) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

	test("the server answers 401 without the token and 403 from another origin", async () => {
		const { base, token, home } = await boot();
		assert.equal((await post(base, "/api/claude-skills", { add: [] }, {})).status, 401);
		assert.equal((await post(base, "/api/claude-skills", { add: [] }, { "x-panel-token": token, origin: "http://evil.example" })).status, 403);
		assert.equal((await fetch(`${base}/api/claude-skills`)).status, 401);
		assert.equal(existsSync(join(home, "settings.json")), false);
	});

	test("with the token it answers: GET lists, POST validates the body", async () => {
		const { base, token } = await boot();
		const got = await fetch(`${base}/api/claude-skills`, { headers: { "x-panel-token": token } });
		assert.equal(got.status, 200);
		const view = (await got.json()) as { found: unknown[]; allowlist: unknown[] };
		assert.ok(Array.isArray(view.found) && Array.isArray(view.allowlist));
		assert.equal((await post(base, "/api/claude-skills", { pluginDirs: ["/tmp/x"] }, { "x-panel-token": token })).status, 400);
	});

	test("POST /api/settings with claude is still refused", async () => {
		const { base, token, home } = await boot();
		const r = await post(base, "/api/settings", { claude: { skills: ["user:a"] } }, { "x-panel-token": token });
		assert.equal(r.status, 400);
		assert.match(((await r.json()) as { error: string }).error, /unknown field: claude/);
		assert.equal(existsSync(join(home, "settings.json")), false);
	});
});
