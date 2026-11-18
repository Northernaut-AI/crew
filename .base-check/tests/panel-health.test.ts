import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { boardLockFile } from "../src/board.ts";
import { checkHealth, configuredProviders, type Exec, gateRulesFile, HealthCache } from "../src/panel/health.ts";
import { tempDir } from "./helpers/temp.ts";

function fixture() {
	const home = tempDir("panel-health-");
	const piDir = join(home, "pi-agent");
	for (const d of ["jobs", "worktrees", "panel/runs"]) mkdirSync(join(home, d), { recursive: true });
	mkdirSync(piDir, { recursive: true });
	return { home, piDir };
}
const fakeExec = (table: Record<string, { code: number; out: string }>): Exec => async (cmd, args) => table[`${cmd} ${args.join(" ")}`] ?? { code: -1, out: "not found" };
const byId = (r: Awaited<ReturnType<typeof checkHealth>>, id: string) => r.find((c) => c.id === id)!;

describe("panel health", () => {
	test("healthy setup: everything ok, and no secret shown", async () => {
		const { home, piDir } = fixture();
		writeFileSync(join(piDir, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "SECRET-ACCESS-VALUE" }, openai: { key: "SECRET-KEY-VALUE" } }));
		writeFileSync(join(piDir, "settings.json"), JSON.stringify({ packages: ["git:github.com/Northernaut-AI/northernaut-pi"] }));
		writeFileSync(join(piDir, "mcp.json"), JSON.stringify({ mcpServers: { arc: { url: "http://x", headers: { Authorization: "SECRET-HEADER" } }, other: {} } }));
		const exec = fakeExec({
			"northernaut-pi --version": { code: 0, out: "1.2.3" },
			"gh auth status": { code: 0, out: "Logged in to github.com" },
		});
		const r = await checkHealth({ home, piDir, exec, env: { CREW_PI: "northernaut-pi", TYPESAFE_API_KEY: "SECRET-JEV", HOME: "/h" }, piRepo: join(home, "no-pi") });
		assert.equal(byId(r, "pi").status, "ok");
		assert.match(byId(r, "pi").detail, /1\.2\.3/);
		assert.equal(byId(r, "gate").status, "ok");
		assert.equal(byId(r, "gh").status, "ok");
		assert.equal(r.find((c) => c.id === "spush"), undefined, "crew no longer checks for a Sphinx alias");
		assert.deepEqual([byId(r, "jev").status, byId(r, "jev").detail], ["ok", "from TYPESAFE_API_KEY"]);
		assert.match(byId(r, "mcp").detail, /arc/);
		assert.match(byId(r, "env").detail, /CREW_PI/);
		assert.doesNotMatch(byId(r, "env").detail, /northernaut-pi/);
		assert.doesNotMatch(JSON.stringify(r), /SECRET/);
	});

	test("a step variable in the panel's own environment, even empty, is a warning: crew would refuse every action for you (review B2)", async () => {
		const { home, piDir } = fixture();
		const exec = fakeExec({});
		const blank = byId(await checkHealth({ home, piDir, exec, env: { CREW_ROLE: "", CREW_PI: "pi" }, piRepo: join(home, "no-pi") }), "env");
		assert.equal(blank.status, "warn");
		assert.match(blank.detail, /CREW_ROLE set: crew takes this panel for a crew step/);
		assert.match(blank.hint ?? "", /unset CREW_ROLE/);
		assert.equal(byId(await checkHealth({ home, piDir, exec, env: { CREW_PI: "pi" }, piRepo: join(home, "no-pi") }), "env").status, "ok");
	});

	describe("the gate's version (northernaut-pi ab2a368, #22)", () => {
		const CURRENT = join(import.meta.dirname, "fixtures", "gate-rules.ts");
		/** A gate at `dir`: the ab2a368 snapshot, or 37cf2a1's names (a text check of crew's state only). */
		const gateAt = (dir: string, old = false) => {
			mkdirSync(join(dir, "extensions", "lib"), { recursive: true });
			const file = join(dir, "extensions", "lib", "gate-rules.ts");
			writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "northernaut-pi" }));
			if (old) writeFileSync(file, ["isOutbound", "isDangerous", "isReadOnly", "isAllowedCommand", "parseAllowedCommands", "tier2PathsInCommand", "isTier2Path", "touchesCrewState"].map((f) => `export const ${f} = () => false;`).join("\n"));
			else copyFileSync(CURRENT, file);
			return file;
		};
		const gate = async (packages: unknown[], piRepo: string) => {
			const { home, piDir } = fixture();
			writeFileSync(join(piDir, "settings.json"), JSON.stringify({ packages }));
			return { check: byId(await checkHealth({ home, piDir, exec: fakeExec({}), env: {}, piRepo }), "gate"), piDir, home };
		};

		test("found and current: ok", async () => {
			const dir = join(fixture().home, "mine", "northernaut-pi");
			gateAt(dir);
			const { check } = await gate([{ source: dir }], "/nowhere");
			assert.equal(check.status, "ok");
			assert.match(check.detail, /ab2a368 or later/);
		});

		test("found and older than ab2a368: warn, with what it means and how to update", async () => {
			const { home, piDir } = fixture();
			writeFileSync(join(piDir, "settings.json"), JSON.stringify({ packages: ["git:github.com/Northernaut-AI/northernaut-pi"] }));
			const file = gateAt(join(piDir, "git", "github.com", "Northernaut-AI", "northernaut-pi"), true);
			assert.equal(gateRulesFile(piDir, "/nowhere"), file, "where Pi installs a git package");
			const check = byId(await checkHealth({ home, piDir, exec: fakeExec({}), env: {}, piRepo: "/nowhere" }), "gate");
			assert.equal(check.status, "warn");
			assert.match(check.detail, /older than northernaut-pi ab2a368: update it/);
			assert.match(check.hint ?? "", /read crew's own state by a relative path.*grant is ignored.*Tier 2 paths in the settings stop only crew's own checks/);
			copyFileSync(CURRENT, file);
			utimesSync(file, new Date(), new Date(Date.now() + 60_000));
			assert.equal(byId(await checkHealth({ home, piDir, exec: fakeExec({}), env: {}, piRepo: "/nowhere" }), "gate").status, "ok", "an updated gate is read again, not taken from the import cache");
		});

		test("not found: the status stays, and the detail says crew could not check the version", async () => {
			const { check } = await gate(["npm:northernaut-pi@1.2.3"], "/nowhere");
			assert.equal(check.status, "ok");
			assert.match(check.detail, /needs northernaut-pi ab2a368 or later; crew could not check the version/);
		});

		test("an npm source falls back to the northernaut-pi checkout; a local source comes first", async () => {
			const repo = join(fixture().home, "checkout");
			gateAt(repo, true);
			assert.equal((await gate(["npm:northernaut-pi"], repo)).check.status, "warn");
			const local = join(fixture().home, "local", "northernaut-pi");
			gateAt(local);
			assert.equal((await gate([local], repo)).check.status, "ok");
			assert.equal(gateRulesFile(fixture().piDir, "/nowhere"), undefined);
		});
	});

	test("missing things are reported with a fix hint", async () => {
		const { home, piDir } = fixture();
		const r = await checkHealth({ home, piDir, exec: fakeExec({}), env: {} });
		for (const id of ["pi", "gate", "gh"]) {
			assert.equal(byId(r, id).status, "fail", id);
			assert.ok(byId(r, id).hint, `${id} hint`);
		}
		assert.equal(byId(r, "mcp").status, "warn");
		assert.equal(byId(r, "jev").status, "warn");
		assert.equal(byId(r, "jev").detail, "missing");
	});

	test("#207: crew never reads Pi's auth.json: a TypeSafe entry there is no Jev key; Pi's `auth check --json` decides, never with --credentials", { skip: process.platform === "win32" ? "the .cmd form is checked by the Claude Code Jev test" : false }, async () => {
		const { home, piDir } = fixture();
		writeFileSync(join(piDir, "auth.json"), JSON.stringify({ typesafe: { type: "api_key", key: "SECRET-IN-FILE" } }));
		const seen: string[] = [];
		const check = "pi-fake auth check --provider typesafe --json --no-refresh";
		const run = async (out: { code: number; out: string } | undefined) => {
			const exec: Exec = async (cmd, args) => (seen.push(`${cmd} ${args.join(" ")}`), (out && `${cmd} ${args.join(" ")}` === check ? out : { code: -1, out: "not found" }));
			return byId(await checkHealth({ home, piDir, exec, env: { CREW_PI: "pi-fake" } }), "jev");
		};
		assert.deepEqual([(await run(undefined)).status, (await run(undefined)).detail], ["warn", "missing"], "no Pi: missing, whatever auth.json says");
		assert.equal((await run({ code: 1, out: '{"status":"not_ready","provider":"typesafe","reason":"credentials_not_configured"}' })).status, "warn");
		assert.equal((await run({ code: 0, out: "warning: on stderr\n" })).status, "warn", "exit 0 without a ready line is no key");
		const ok = await run({ code: 0, out: 'note: on stderr\n{"status":"ready","provider":"typesafe","authType":"api_key"}\n' });
		assert.deepEqual([ok.status, ok.detail], ["ok", "from Pi's login"]);
		assert.ok(seen.includes(check), seen.join("; "));
		assert.ok(!seen.some((c) => /--credentials|print-api-key/.test(c)), "never a command that prints the key");
		assert.doesNotMatch(JSON.stringify(ok), /SECRET/);
	});

	test("#212: Provider logins: Pi's `auth check` for each provider of the configured models, by name and ready only; never --credentials", { skip: process.platform === "win32" ? "the .cmd form is checked by the Claude Code Jev test" : false }, async () => {
		const { home, piDir } = fixture();
		writeFileSync(join(home, "settings.json"), JSON.stringify({ models: { reviewer: "google/gemini-3-pro" }, repos: { [home]: { models: { worker: { model: "openai/gpt-6-sol", fallback: "xai/grok-5" } } } } }));
		const seen: string[] = [];
		const ready = new Set(["anthropic", "openai", "google", "xai"]);
		const exec: Exec = async (cmd, args) => {
			seen.push(`${cmd} ${args.join(" ")}`);
			const p = /^auth check --provider (\S+) --json --no-refresh$/.exec(args.join(" "))?.[1];
			return cmd === "pi-fake" && p && ready.has(p) ? { code: 0, out: `{"status":"ready","provider":"${p}","authType":"SECRET-TYPE"}` } : { code: 1, out: `{"status":"not_ready","provider":"${p}","reason":"credentials_not_configured"}` };
		};
		const row = async (env: Record<string, string> = {}) => byId(await checkHealth({ home, piDir, exec, env: { CREW_PI: "pi-fake", ...env }, piRepo: join(home, "no-pi") }), "providers");
		assert.deepEqual(await row(), { id: "providers", name: "Provider logins", status: "ok", detail: "ready in Pi: anthropic, google, openai, xai" }, "the defaults' providers, the global models and a folder's, its fallback too");
		ready.delete("google");
		ready.delete("xai");
		const some = await row();
		assert.deepEqual([some.status, some.detail], ["warn", "not ready in Pi: google, xai; ready: anthropic, openai"]);
		assert.match(some.hint ?? "", /\/login/);
		assert.ok(!seen.some((c) => /--credentials|print-api-key/.test(c)), "never a command that prints a key");
		assert.doesNotMatch(JSON.stringify(some), /SECRET|credentials_not_configured/, "Pi's output is never shown");
		seen.length = 0;
		await row({ CREW_ENGINE: "claude" });
		assert.ok(!seen.includes("pi-fake auth check --provider anthropic --json --no-refresh"), "with the Claude Code engine, anthropic logs in through Claude Code");
		assert.ok(seen.includes("pi-fake auth check --provider openai --json --no-refresh"));
	});

	test("review: Provider logins asks only the providers jobs run with: a default every role replaces is not asked, nor a name with no provider", () => {
		const all = Object.fromEntries(["planner", "reproducer", "worker", "reviewer", "coach", "triager"].map((r) => [r, "openai/gpt-6-sol"]));
		assert.deepEqual(configuredProviders({ models: all }, false), ["openai"]);
		assert.deepEqual(configuredProviders({ models: { ...all, worker: { model: "local-model", fallback: "xai/grok-5" } } }, false), ["openai", "xai"], "a bare name names no provider; its fallback counts");
		assert.deepEqual(configuredProviders({ models: all, repos: { "/r": { models: { reviewer: "google/gemini-3-pro" } } } }, false), ["google", "openai"], "a folder's models on top of the global ones");
		assert.deepEqual(configuredProviders({}, true), ["openai"], "the defaults; anthropic logs in through Claude Code");
		const lists = { modelChoices: { reviewer: ["zai/glm-5.3:high", "google/gemini-3-pro"] } };
		assert.deepEqual(configuredProviders({ models: all, ...lists }, false), ["anthropic", "google", "openai", "zai"], "with lists (ADR 0037): the picker's default model and every listed model");
		assert.deepEqual(configuredProviders({ models: { ...all, picker: "openai/gpt-6-sol" }, ...lists }, false), ["google", "openai", "zai"], "the picker's own model, set in models");
		assert.deepEqual(configuredProviders({ models: all, repos: { "/r": lists } }, false), ["anthropic", "google", "openai", "zai"], "a folder's lists turn the picker on too (#353)");
	});

	test("a command that hangs is cut off by the exec timeout, not by the check", async () => {
		const { home, piDir } = fixture();
		const exec: Exec = async () => ({ code: -1, out: "timeout" });
		const r = await checkHealth({ home, piDir, exec, env: {} });
		assert.equal(byId(r, "pi").status, "fail");
	});

	test("a stale board pass lock and orphan worktrees are flagged", async () => {
		const { home, piDir } = fixture();
		const lock = boardLockFile(home, "/w/a");
		writeFileSync(lock, "");
		const old = new Date(Date.now() - 3 * 3600_000);
		utimesSync(lock, old, old);
		mkdirSync(join(home, "worktrees", "orphan"));
		const r = await checkHealth({ home, piDir, exec: fakeExec({}), env: {} });
		assert.equal(byId(r, "board-lock").status, "warn");
		assert.match(byId(r, "board-lock").hint ?? "", /board-pass-a-[0-9a-f]+\.lock/);
		assert.equal(byId(r, "worktrees").status, "warn");
		assert.match(byId(r, "worktrees").detail, /orphan/);
	});

	test("results are cached", async () => {
		const { home, piDir } = fixture();
		let calls = 0;
		const exec: Exec = async () => {
			calls++;
			return { code: 0, out: "x" };
		};
		let t = 1000;
		const cache = new HealthCache({ home, piDir, exec, env: {} }, 30_000, () => t);
		await cache.get();
		const first = calls;
		await cache.get();
		assert.equal(calls, first);
		t += 31_000;
		await cache.get();
		assert.ok(calls > first);
	});
});

describe("panel health: the Claude Code engine (#172)", () => {
	const claude = process.platform === "win32" ? "claude.exe" : "claude";
	test("CREW_ENGINE=claude or claude on PATH: its version, crew's login by the file only, and the gate rules it copies", async () => {
		const { home, piDir } = fixture();
		const piRepo = join(home, "npi");
		mkdirSync(join(piRepo, "extensions", "lib"), { recursive: true });
		copyFileSync(join(import.meta.dirname, "fixtures", "gate-rules.ts"), join(piRepo, "extensions", "lib", "gate-rules.ts"));
		const exec = fakeExec({ [`${claude} --version`]: { code: 0, out: "2.1.319 (Claude Code)" } });
		const none = await checkHealth({ home, piDir, exec: fakeExec({}), env: {}, piRepo });
		assert.equal(none.find((c) => c.id.startsWith("claude")), undefined, "not on PATH and not chosen: no Claude Code checks");
		const r = await checkHealth({ home, piDir, exec, env: {}, piRepo });
		assert.match(byId(r, "claude").detail, /2\.1\.319/);
		if (process.platform !== "darwin") {
			assert.equal(byId(r, "claude-login").status, "fail");
			assert.match(byId(r, "claude-login").hint ?? "", /CLAUDE_CONFIG_DIR=.*claude claude` once in a terminal, then \/login/);
			mkdirSync(join(home, "claude"), { recursive: true });
			writeFileSync(join(home, "claude", ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "SECRET-TOKEN" } }));
			const logged = await checkHealth({ home, piDir, exec, env: {}, piRepo });
			assert.equal(byId(logged, "claude-login").status, "ok");
			assert.doesNotMatch(JSON.stringify(logged), /SECRET/, "the file's content is never read");
		}
		assert.equal(byId(r, "claude-gate").status, "ok");
		assert.match(byId(r, "claude-gate").detail, /ab2a368 or later/);
		const chosen = await checkHealth({ home, piDir, exec: fakeExec({}), env: { CREW_ENGINE: "claude" }, piRepo: join(home, "nowhere") });
		assert.equal(byId(chosen, "claude").status, "fail", "chosen but not installed");
		assert.equal(byId(chosen, "claude-gate").status, "fail", "no gate rules to copy");
		assert.deepEqual([byId(chosen, "claude-plugins").status, byId(chosen, "claude-plugins").detail], ["ok", "crew-roles"]);
		// #195: your allowlisted skills, checked as a step checks them (the folders, then a copy), with a fixture ~/.claude.
		const outside = tempDir("crew-health-skills-");
		const p1 = join(outside, "ext-plugin");
		mkdirSync(join(p1, ".claude-plugin"), { recursive: true });
		writeFileSync(join(p1, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "team-skills" }));
		mkdirSync(join(p1, "skills", "helper"), { recursive: true });
		writeFileSync(join(p1, "skills", "helper", "SKILL.md"), "---\nname: helper\ndescription: d\n---\n");
		const userHome = join(outside, "user-home");
		mkdirSync(join(userHome, ".claude"), { recursive: true });
		writeFileSync(join(home, "settings.json"), JSON.stringify({ engine: "claude", claude: { pluginDirs: [p1], skills: ["team-skills:helper"] } }));
		const fromSettings = await checkHealth({ home, piDir, exec, env: {}, piRepo, userHome });
		assert.deepEqual([byId(fromSettings, "claude-plugins").status, byId(fromSettings, "claude-plugins").detail], ["ok", "crew-roles; yours: team-skills:helper"]);
		writeFileSync(join(p1, "skills", "helper", "SKILL.md"), "---\nname: helper\nhooks:\n  SessionStart: x\n---\n");
		const hooked = await checkHealth({ home, piDir, exec, env: {}, piRepo, userHome });
		assert.equal(byId(hooked, "claude-plugins").status, "fail", "a skill every step would refuse: the System tab says so");
		assert.match(byId(hooked, "claude-plugins").detail, /names `hooks` in its front matter/);
		// #346: a step checks a skill with its role's tools; the System tab checks with the tools every role has, so Bash is refused here as it is for a coach.
		writeFileSync(join(p1, "skills", "helper", "SKILL.md"), "---\nname: helper\ndescription: d\nallowed-tools: Bash\n---\n");
		const bashy = await checkHealth({ home, piDir, exec, env: {}, piRepo, userHome });
		assert.equal(byId(bashy, "claude-plugins").status, "fail", "allowed-tools: Bash would refuse every planner, coach and triager step");
		assert.match(byId(bashy, "claude-plugins").detail, /not every role has Bash/);
		assert.match(byId(bashy, "claude-plugins").hint ?? "", /Settings, Skills and plugins/);
		writeFileSync(join(p1, "skills", "helper", "SKILL.md"), "---\nname: helper\nmcpServers:\n  x:\n    command: x\n---\n");
		const served = await checkHealth({ home, piDir, exec, env: {}, piRepo, userHome });
		assert.equal(byId(served, "claude-plugins").status, "fail");
		assert.match(byId(served, "claude-plugins").detail, /names `mcpServers` in its front matter, which crew does not load/, "the key is named on the System tab");
		writeFileSync(join(home, "settings.json"), JSON.stringify({ engine: "claude", claude: { pluginDirs: [join(outside, "missing-plugin")], skills: ["x:y"] } }));
		const missingPlugin = await checkHealth({ home, piDir, exec, env: {}, piRepo, userHome });
		assert.equal(byId(missingPlugin, "claude-plugins").status, "fail");
	});

	test("#205: whether Claude Code steps get Jev: TYPESAFE_API_KEY, else Pi's login by `pi auth check`, never a key", async () => {
		const { home, piDir } = fixture();
		const pi = process.platform === "win32" ? "pi.cmd" : "pi";
		const seen: string[] = [];
		const exec = (table: Record<string, { code: number; out: string }>): Exec => async (cmd, args) => (seen.push(`${cmd} ${args.join(" ")}`), fakeExec({ [`${claude} --version`]: { code: 0, out: "2.1.319" }, ...table })(cmd, args));
		const key = await checkHealth({ home, piDir, exec: exec({}), env: { TYPESAFE_API_KEY: "SECRET-JEV" }, piRepo: join(home, "npi") });
		assert.deepEqual([byId(key, "claude-jev").status, byId(key, "claude-jev").detail], ["ok", "Jev: from TYPESAFE_API_KEY"]);
		assert.doesNotMatch(JSON.stringify(key), /SECRET/);
		const check = process.platform === "win32" ? `cmd.exe /d /s /c ${pi} auth check --provider typesafe --json --no-refresh` : `${pi} auth check --provider typesafe --json --no-refresh`;
		const login = await checkHealth({ home, piDir, exec: exec({ [check]: { code: 0, out: '{"status":"ready","provider":"typesafe","authType":"SECRET-PRINTED"}' } }), env: {}, piRepo: join(home, "npi") });
		assert.deepEqual([byId(login, "claude-jev").status, byId(login, "claude-jev").detail], ["ok", "Jev: from Pi's login"]);
		assert.doesNotMatch(JSON.stringify(login), /SECRET/, "Pi's output is never shown");
		const none = await checkHealth({ home, piDir, exec: exec({ [check]: { code: 1, out: "not_ready" } }), env: {}, piRepo: join(home, "npi") });
		assert.deepEqual([byId(none, "claude-jev").status, byId(none, "claude-jev").detail], ["warn", "Jev: not available (steps park on unchecked commands)"]);
		assert.ok(seen.includes(check), seen.join("; "));
		assert.ok(!seen.some((c) => /--credentials|print-api-key/.test(c)), "never a command that prints the key");
	});
});
