import assert from "node:assert/strict";
import { get, type IncomingMessage, request } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import type { Exec } from "../src/panel/health.ts";
import { loadToken, riskMap, startPanel } from "../src/panel/server.ts";
import { ARCHIVE_BODY_MAX } from "../src/panel/archive.ts";
import { readSettings } from "../src/settings.ts";
import { tempDir } from "./helpers/temp.ts";

const ID = "j202611021906ab12";
const job = { id: ID, task: "hello <b>", repo: "/r/a", branch: "crew/x", status: "awaiting_plan_approval", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "2026-11-02T10:00:00Z", updatedAt: "" };

/** What the routes answer, as far as these tests read it (Response.json() gives unknown). */
type SettingsBody = { settings: { tier2Paths?: string[] }; modelChoices: string[]; modelsError?: string; defaults: Record<string, string>; warning?: string; error: string; riskMap: { always: string[]; defaults: string[]; lowers?: unknown; sources: { glob: string; source: string }[] } };
type BoardBody = { github: { slug: string; viewer: string; issues: { blockers: number[]; labels: string[]; assignees: string[] }[]; prs: { blockers: number[]; sha: string; review: string; conflicted: boolean; hold: boolean }[]; methods: string[]; issuesNotShown: number; error: string }; jobs: { id: string }[]; lock: { locked: boolean } };
const settingsOf = async (r: Response | Promise<Response>) => (await (await r).json()) as SettingsBody;
const boardOf = async (r: Response | Promise<Response>) => (await (await r).json()) as BoardBody;

const started: { close: () => Promise<void> }[] = [];

async function boot(opts: { host?: string; exec?: Exec; browseRoot?: string } = {}) {
	const home = tempDir("panel-srv-");
	for (const d of ["jobs", "improve", "panel/runs"]) mkdirSync(join(home, d), { recursive: true });
	writeFileSync(join(home, "jobs", `${ID}.json`), JSON.stringify(job));
	const cli = join(home, "fake.js");
	writeFileSync(cli, "console.log('ok');");
	const p = await startPanel({ home, port: 0, piDir: join(home, "pi"), cli, piRepo: join(home, "nopi"), exec: async () => ({ code: 1, out: "" }), ...opts, browseRoot: opts.browseRoot ?? home });
	started.push(p);
	const base = `http://127.0.0.1:${(p.server.address() as AddressInfo).port}`;
	return { home, p, base, auth: { "x-panel-token": p.token } };
}

describe("panel server", () => {
	// In the suite, not the file: the file's own `after` runs after tempDir's removal of the panels' folders, with the watchers still open (#270).
	after(async () => {
		for (const s of started) await s.close();
	});

	test("a panel on this machine answers only to a localhost Host, so a rebinding site gets nothing (#36)", async () => {
		const { base, auth } = await boot();
		const status = (host: string) =>
			new Promise<number>((done, fail) => {
				const r = request(`${base}/api/jobs`, { headers: { ...auth, host } }, (res) => {
					res.resume();
					done(res.statusCode ?? 0);
				});
				r.on("error", fail);
				r.end();
			});
		assert.equal(await status("evil.example:4317"), 421);
		for (const h of ["127.0.0.1:4317", "127.0.0.2", "localhost:4317", "localhost.", "[::1]:4317", "LOCALHOST"]) assert.equal(await status(h), 200, h);
		for (const h of ["evil.example", "127.0.0.1.evil.example", "localhost.evil.example"]) assert.equal(await status(h), 421, h);
	});

	const post = (base: string, body: unknown, headers: Record<string, string>) => fetch(`${base}/api/settings`, { method: "POST", headers, body: JSON.stringify(body) });

	test("settings: read and saved through the API, with the models Pi lists", async () => {
		const exec: Exec = async (_cmd, args) => (args.join(" ").endsWith("--list-models") ? { code: 0, out: "provider  model  context\nzai  glm-5.3  1M\nanthropic  claude-opus-5-5  1M\n" } : { code: 1, out: "" });
		const { home, base, auth } = await boot({ exec });
		const first = await settingsOf(fetch(`${base}/api/settings`, { headers: auth }));
		assert.deepEqual(first.settings, {});
		assert.deepEqual(first.modelChoices, ["zai/glm-5.3", "anthropic/claude-opus-5-5"]);
		assert.equal(first.defaults.planner, "anthropic/claude-opus-5-5");
		const saved = await post(base, { autoApprove: true, models: { planner: "zai/glm-5.3:high", worker: "anthropic/claude-opus-5-5", reviewer: "anthropic/claude-opus-5-5" } }, auth);
		assert.equal(saved.status, 200);
		assert.deepEqual((await settingsOf(saved)).settings, { autoApprove: true, models: { planner: "zai/glm-5.3:high", worker: "anthropic/claude-opus-5-5", reviewer: "anthropic/claude-opus-5-5" } });
		assert.deepEqual(readSettings(home), { autoApprove: true, models: { planner: "zai/glm-5.3:high", worker: "anthropic/claude-opus-5-5", reviewer: "anthropic/claude-opus-5-5" } });
	});

	test("settings: the spend has running Claude Code steps' reservations apart, never in the spend (#200)", async () => {
		const { home, base, auth } = await boot();
		writeFileSync(join(home, "settings.json"), JSON.stringify({ spendCapUsd: 10, spendWindow: "total" }));
		writeFileSync(join(home, "spend-reservations.json"), JSON.stringify([{ job: "j202611080000aaaa", step: "s", usd: 2, at: new Date().toISOString(), pid: process.pid }]));
		const { spend } = (await (await fetch(`${base}/api/settings`, { headers: auth })).json()) as { spend: { spentUsd: number; reservedUsd?: number } };
		assert.deepEqual([spend.spentUsd, spend.reservedUsd], [0, 2]);
	});

	test("settings: no token, another site, or a bad value changes nothing", async () => {
		const { home, base, auth } = await boot();
		assert.equal((await fetch(`${base}/api/settings`)).status, 401);
		assert.equal((await post(base, { autoApprove: true }, {})).status, 401);
		assert.equal((await post(base, { autoApprove: true }, { ...auth, origin: "https://evil.example" })).status, 403);
		for (const bad of [{ autoApprove: "yes" }, { nope: 1 }, { models: { worker: "--x" } }, { repo: "relative", models: {} }, { models: { worker: { model: "a/b", fallback: "a/b" } } }, { engine: "durable" }, { claude: { pluginDirs: ["/opt/p"] } }]) {
			const r = await post(base, bad, auth);
			assert.equal(r.status, 400, JSON.stringify(bad));
			assert.ok((await settingsOf(r)).error);
		}
		assert.deepEqual(readSettings(home), {});
		const eng = await post(base, { engine: "claude" }, auth);
		assert.equal(eng.status, 200);
		assert.deepEqual(readSettings(home), { engine: "claude" });
		const clearEng = await post(base, { engine: "pi" }, auth);
		assert.equal(clearEng.status, 200);
		assert.deepEqual(readSettings(home), {});
	});

	test("settings: Tier 2 paths are saved globally and per folder, with no warning: they only add, also with no risk-map.yml (#153)", async () => {
		const { home, base, auth } = await boot();
		const bare = join(home, "bare");
		const mapped = join(home, "mapped");
		for (const d of [bare, mapped]) mkdirSync(d);
		writeFileSync(join(mapped, "risk-map.yml"), "tier2:\n  - a/**\n");
		const global = await post(base, { tier2Paths: [" web/** "] }, auth);
		assert.equal(global.status, 200);
		const saved = await settingsOf(global);
		assert.deepEqual(saved.settings.tier2Paths, ["web/**"]);
		assert.equal(saved.warning, undefined);
		assert.deepEqual(readSettings(home).tier2Paths, ["web/**"]);
		const withFile = await settingsOf(post(base, { repo: mapped, tier2Paths: ["f/**"] }, auth));
		assert.equal(withFile.warning, undefined);
		const noFile = await settingsOf(post(base, { repo: bare, tier2Paths: ["f/**"] }, auth));
		assert.equal(noFile.warning, undefined, "a folder with no risk-map.yml keeps the built-in list");
		assert.deepEqual(readSettings(home).repos, { [mapped]: { tier2Paths: ["f/**"] }, [bare]: { tier2Paths: ["f/**"] } });
		const cleared = await settingsOf(post(base, { tier2Paths: [] }, auth));
		assert.equal(cleared.warning, undefined);
		assert.equal(readSettings(home).tier2Paths, undefined);
	});

	test("settings: a bad Tier 2 glob is refused and changes nothing", async () => {
		const { home, base, auth } = await boot();
		for (const bad of [{ tier2Paths: ["/abs"] }, { tier2Paths: ["a/../b"] }, { tier2Paths: "web/**" }, { tier2Paths: [3] }, { repo: join(home, "r"), tier2Paths: ["!x"] }]) {
			const r = await post(base, bad, auth);
			assert.equal(r.status, 400, JSON.stringify(bad));
			assert.match((await settingsOf(r)).error, /tier2Paths/);
		}
		assert.deepEqual(readSettings(home), {});
	});

	test("settings: the risk map says what applies, with where each glob comes from", async () => {
		const { home, base, auth } = await boot();
		const mapped = join(home, "mapped");
		mkdirSync(mapped);
		writeFileSync(join(mapped, "risk-map.yml"), "tier2:\n  - a/**\n");
		const get = async (query = "") => fetch(`${base}/api/settings${query}`, { headers: auth });
		const first = (await settingsOf(get())).riskMap;
		assert.deepEqual(first.always, ["risk-map.yml", ".pi/**", "**/product-pack.yml"]);
		assert.ok(first.defaults.includes("**/auth/**"));
		assert.equal(first.lowers, undefined);
		assert.deepEqual(first.sources.find((s: { glob: string }) => s.glob === "**/auth/**"), { glob: "**/auth/**", source: "defaults" }, "nothing set: the built-in list applies");
		await post(base, { tier2Paths: ["g/**"] }, auth);
		await post(base, { repo: mapped, tier2Paths: ["f/**"] }, auth);
		const global = (await settingsOf(get())).riskMap;
		assert.deepEqual(global.sources.at(-1), { glob: "g/**", source: "global" });
		assert.deepEqual(global.sources.find((s: { glob: string }) => s.glob === "**/auth/**"), { glob: "**/auth/**", source: "defaults" }, "a list adds to the built-in one (#153)");
		const folder = (await settingsOf(get(`?repo=${encodeURIComponent(mapped)}`))).riskMap;
		assert.deepEqual(folder.sources.map((s: { glob: string; source: string }) => `${s.source}:${s.glob}`), ["always:risk-map.yml", "always:.pi/**", "always:**/product-pack.yml", "always:.claude/**", "always:**/.claude/**", "always:.mcp.json", "always:**/.mcp.json", "always:CLAUDE.md", "always:**/CLAUDE.md", "always:CLAUDE.local.md", "always:**/CLAUDE.local.md", "risk-map.yml:a/**", "folder:f/**", "global:g/**"]);
		assert.equal((await get("?repo=relative%2Fpath")).status, 400);
		assert.equal((await get(`?repo=${encodeURIComponent(`${mapped}/../x`)}`)).status, 400);
	});

	test("settings: tier2Exclude is saved per scope, refused for the gate's own rules, and the risk map shows what is left out (#143)", async () => {
		const { home, base, auth } = await boot();
		const bare = join(home, "bare");
		mkdirSync(bare);
		const get = async (query = "") => (await settingsOf(fetch(`${base}/api/settings${query}`, { headers: auth }))).riskMap as SettingsBody["riskMap"] & { excluded: { global: string[]; folder: string[] } };
		assert.deepEqual(((await (await post(base, { tier2Exclude: [".github/**"] }, auth)).json()) as { excluded: object }).excluded, { global: [".github/**"], folder: [] }, "a save answers the scope's list");
		assert.deepEqual(((await (await post(base, { repo: `${bare}/`, tier2Exclude: ["package.json", "**/package.json"] }, auth)).json()) as { excluded: object }).excluded, { global: [".github/**"], folder: ["package.json", "**/package.json"] });
		const global = await get();
		assert.deepEqual(global.excluded, { global: [".github/**"], folder: [] });
		assert.ok(!global.sources.some((x) => x.glob === ".github/**") && global.sources.some((x) => x.glob === "package.json"));
		const folder = await get(`?repo=${encodeURIComponent(bare)}`);
		assert.deepEqual(folder.excluded, { global: [".github/**"], folder: ["package.json", "**/package.json"] });
		assert.ok(!folder.sources.some((x) => [".github/**", "package.json", "**/package.json"].includes(x.glob)), "both scopes apply in the folder");
		assert.match((await settingsOf(post(base, { tier2Exclude: [".pi/**"] }, auth))).error, /can never be removed/);
		assert.deepEqual(readSettings(home).tier2Exclude, [".github/**"], "a refused save changes nothing");
	});

	test("settings: Put back for all folders succeeds when a folder holds half a pair, and the answer names the dropped half (#167)", async () => {
		const { home, base, auth } = await boot();
		const folder = join(home, "half");
		mkdirSync(folder);
		writeFileSync(join(home, "settings.json"), JSON.stringify({ tier2Exclude: ["package.json", "**/package.json"], repos: { [folder]: { tier2Exclude: ["package.json"] } } }));
		const res = await post(base, { tier2Exclude: [] }, auth);
		assert.equal(res.status, 200);
		const body = (await res.json()) as { excluded: object; dropped: object };
		assert.deepEqual([body.excluded, body.dropped], [{ global: [], folder: [] }, [{ folder, entries: ["package.json"] }]]);
		assert.deepEqual(readSettings(home), {}, "saved, with the folder's orphan half gone");
	});

	test("settings: a risk-map.yml that cannot be read does not turn a saved change into an error (#167)", async () => {
		const { home, base, auth } = await boot();
		const repo = join(home, "mapdir");
		mkdirSync(join(repo, "risk-map.yml"), { recursive: true }); // a folder where the file should be: reading it fails
		assert.throws(() => riskMap({}, repo), /EISDIR/, "the map is unreadable here, as the test needs");
		const res = await post(base, { repo, tier2Exclude: ["package.json", "**/package.json"] }, auth);
		assert.equal(res.status, 200);
		assert.deepEqual(((await res.json()) as { excluded: object }).excluded, { global: [], folder: ["package.json", "**/package.json"] });
		assert.deepEqual(readSettings(home).repos?.[repo]?.tier2Exclude, ["package.json", "**/package.json"], "and it is saved");
	});

	test("settings: the page gets each scope's own entry as the server matches it, also a Windows key in another letter case (#82)", async () => {
		const settings = { tier2Exclude: [".github/**"], repos: { "C:\\Work\\App": { tier2Paths: ["f/**"], tier2Exclude: ["package.json", "**/package.json"], models: { planner: "zai/glm-5.2" } } } };
		const map = riskMap(settings, "c:\\work\\app", "win32");
		assert.deepEqual(map.own, settings.repos["C:\\Work\\App"], "the entry, though the key differs in case");
		assert.deepEqual(map.excluded, { global: [".github/**"], folder: ["package.json", "**/package.json"] });
		assert.ok(map.sources.some((x) => x.glob === "f/**" && x.source === "folder"));
		assert.deepEqual(riskMap(settings, "c:\\work\\app", "linux").own, {}, "letter case counts off Windows");
		assert.deepEqual(riskMap(settings, undefined).own, {});
		const { home, base, auth } = await boot();
		const folder = join(home, "app");
		mkdirSync(folder);
		writeFileSync(join(home, "settings.json"), JSON.stringify({ repos: { [folder]: { tier2Paths: ["f/**"], models: { planner: "zai/glm-5.2" } } } }));
		const r = (await (await fetch(`${base}/api/settings?repo=${encodeURIComponent(`${folder}/`)}&models=${encodeURIComponent(`${folder}/`)}`, { headers: auth })).json()) as { riskMap: { own: object }; modelsEntry: object };
		assert.deepEqual([r.riskMap.own, r.modelsEntry], [{ tier2Paths: ["f/**"], models: { planner: "zai/glm-5.2" } }, { tier2Paths: ["f/**"], models: { planner: "zai/glm-5.2" } }], "a scope written another way gets its entry");
		assert.equal((await fetch(`${base}/api/settings?models=relative`, { headers: auth })).status, 400);
		const ui = readFileSync(new URL("../src/panel/ui/settings.js", import.meta.url), "utf8");
		assert.match(ui, /scopeValues\(settings, scope, modelsEntry\)/);
		assert.match(readFileSync(new URL("../src/panel/ui/riskmap.js", import.meta.url), "utf8"), /ownGlobs\(settings, scope, riskMap\.own\)/);
		assert.doesNotMatch(ui + readFileSync(new URL("../src/panel/ui/models.js", import.meta.url), "utf8"), /settings\.repos\?\.\[/, "no lookup of a folder in repos on the page");
	});

	test("globs: each path is checked by the save's rule, needs the token, and changes nothing (#149)", async () => {
		const { home, base, auth } = await boot();
		const check = (globs: unknown, headers: Record<string, string> = auth) => fetch(`${base}/api/globs`, { method: "POST", headers, body: JSON.stringify({ globs }) });
		const r = await check(["src/**", "/abs", "a/../b", ""]);
		assert.equal(r.status, 200);
		const { problems } = (await r.json()) as { problems: (string | null)[] };
		assert.equal(problems[0], null);
		assert.match(problems[1] ?? "", /must not start with \/ or !/);
		assert.match(problems[2] ?? "", /\.\. segment/);
		assert.match(problems[3] ?? "", /cannot be empty/);
		assert.deepEqual(((await (await check([])).json()) as { problems: unknown[] }).problems, []);
		assert.equal((await check(["a"], {})).status, 401);
		assert.equal((await check(Array.from({ length: 101 }, (_, i) => `d${i}`))).status, 400);
		for (const bad of ["a", [3], null]) assert.equal((await check(bad)).status, 400, JSON.stringify(bad));
		assert.equal((await check(Array.from({ length: 100 }, () => "x".repeat(200)))).status, 200, "100 long rows fit in one body");
		assert.equal((await fetch(`${base}/api/globs?glob=a`, { headers: auth })).status, 404, "no GET: a long query would not fit (431)");
		assert.deepEqual(readSettings(home), {}, "a check saves nothing");
	});

	test("settings: a Pi that cannot list models is reported, and the form still works", async () => {
		const { base, auth } = await boot();
		const r = await settingsOf(fetch(`${base}/api/settings`, { headers: auth }));
		assert.deepEqual(r.modelChoices, []);
		assert.match(r.modelsError ?? "", /list-models/);
	});

	test("#227: a .cmd Pi is listed through cmd.exe, and a spawn that throws still gives a 200 with modelsError, so Settings loads on Windows", async () => {
		const seen: string[] = [];
		// A spawn that throws at once, as Node's refusal of a .cmd with no shell (CVE-2024-27980) did; then cmd.exe that cannot find pi.cmd.
		let mode: "throw" | "missing" = "throw";
		const exec: Exec = async (cmd, args) => {
			seen.push([cmd, ...args].join(" "));
			if (mode === "throw") throw Object.assign(new Error("spawn EINVAL"), { code: "EINVAL", syscall: "spawn" });
			return { code: 1, out: "'C:\\npm\\pi.cmd' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n" };
		};
		const was = process.env.CREW_PI;
		process.env.CREW_PI = "C:\\npm\\pi.cmd";
		try {
			const { base, auth } = await boot({ exec });
			const res = await fetch(`${base}/api/settings`, { headers: auth });
			assert.equal(res.status, 200);
			const r = (await res.json()) as SettingsBody;
			assert.deepEqual(r.modelChoices, []);
			assert.match(r.modelsError ?? "", /^pi --list-models gave no models \(exit -1\): spawn EINVAL$/, "fix round 1 (I2): the cause reaches the page");
			assert.deepEqual(seen, ["cmd.exe /d /s /c C:\\npm\\pi.cmd --list-models"]);
			mode = "missing";
			const again = (await (await fetch(`${base}/api/settings`, { headers: auth })).json()) as SettingsBody;
			assert.equal(again.modelsError, "pi --list-models gave no models (exit 1): 'C:\\npm\\pi.cmd' is not recognized as an internal or external command,", "its first line, redacted");
		} finally {
			if (was === undefined) delete process.env.CREW_PI;
			else process.env.CREW_PI = was;
		}
	});

	test("#228: /api/health gives the System checks alone (for the Jobs page's banner), with the token only", async () => {
		const { base, auth } = await boot();
		assert.equal((await fetch(`${base}/api/health`)).status, 401);
		const { checks } = (await (await fetch(`${base}/api/health`, { headers: auth })).json()) as { checks: { id: string; status: string }[] };
		assert.ok(checks.some((c) => c.id === "pi" && c.status === "fail"), "the fake Pi fails its check");
	});

	test("#228: /api/bench gives the Run benchmark sheet what crew bench would replay and its estimate; a job that is not finished is not in it", async () => {
		const { home, base, auth } = await boot();
		assert.equal((await fetch(`${base}/api/bench`)).status, 401);
		assert.deepEqual(await (await fetch(`${base}/api/bench`, { headers: auth })).json(), { jobs: [], estimateUsd: 0, capUsd: 5, testsOnHost: [] });
		const done = { ...job, id: "j202611021907cd34", status: "done", verdict: "APPROVE", costTotal: 1.25, steps: [{ role: "planner", round: 1, status: "done", output: "plan", cost: 0.25 }, { role: "worker", round: 1, status: "done", headBefore: "abc1234", cost: 1 }] };
		writeFileSync(join(home, "jobs", `${done.id}.json`), JSON.stringify(done));
		assert.deepEqual(await (await fetch(`${base}/api/bench`, { headers: auth })).json(), { jobs: [done.id], estimateUsd: 1.25, capUsd: 5, testsOnHost: [] });
	});

	test("#228: Clear finished archives finished, failed and over-budget jobs, in the panel's own list; never one that waits on a decision; the job file never changes, and Put back undoes it", async () => {
		const { home, base, auth } = await boot();
		const archive = (body: unknown) => fetch(`${base}/api/archive`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) });
		const done = { ...job, id: "j202611021907cd34", status: "done" };
		const file = join(home, "jobs", `${done.id}.json`);
		writeFileSync(file, JSON.stringify(done));
		const before = readFileSync(file, "utf8");
		assert.equal((await fetch(`${base}/api/archive`, { method: "POST", body: JSON.stringify({ ids: [done.id], archived: true }) })).status, 401);
		const refused = await archive({ ids: [ID], archived: true });
		assert.equal(refused.status, 400);
		assert.match(((await refused.json()) as { error: string }).error, /awaiting_plan_approval: it waits for your decision, so it cannot be cleared/);
		const failed = { ...job, id: "j202611021908ef56", status: "failed" };
		const parked = { ...job, id: "j202611021909ab78", status: "needs_human", pendingCommands: [{ command: "npm x", reason: "r", role: "worker", round: 1 }] };
		const review = { ...job, id: "j202611021910cd90", status: "awaiting_push_approval" };
		for (const j of [failed, parked, review]) writeFileSync(join(home, "jobs", `${j.id}.json`), JSON.stringify(j));
		for (const j of [parked, review]) assert.equal((await archive({ ids: [j.id], archived: true })).status, 400, `fix round 1 (I3): ${j.status} is never archived`);
		for (const bad of [{ ids: ["../x"], archived: true }, { ids: [], archived: true }, { ids: [done.id] }, { ids: ["j202611021999zz99"], archived: true }]) assert.equal((await archive(bad)).status, 400, JSON.stringify(bad));
		assert.deepEqual(await (await archive({ ids: [done.id, failed.id], archived: true })).json(), { archived: [done.id, failed.id] }, "a failed job too (I3)");
		const jobs = (await (await fetch(`${base}/api/jobs`, { headers: auth })).json()) as { id: string; archived?: boolean }[];
		assert.deepEqual(jobs.map((j) => [j.id, j.archived ?? false]).sort(), [[ID, false], [done.id, true], [failed.id, true], [parked.id, false], [review.id, false]]);
		assert.equal(readFileSync(file, "utf8"), before, "the job file is untouched");
		assert.deepEqual(await (await archive({ ids: [done.id], archived: false })).json(), { archived: [failed.id] });
		assert.deepEqual(await (await archive({ all: true, archived: false })).json(), { archived: [] }, "Put all back: one small body");
		for (const bad of [{ all: true, archived: true }, { all: true, archived: false, ids: [done.id] }, { all: 1, archived: false }]) assert.equal((await archive(bad)).status, 400, JSON.stringify(bad));
		// A job deleted since leaves the list at the next write (M2).
		writeFileSync(join(home, "panel", "archived.json"), JSON.stringify([done.id, "j202611021999aa11"]));
		assert.deepEqual(await (await archive({ ids: [failed.id], archived: true })).json(), { archived: [done.id, failed.id] });
		// A broken file hides nothing and breaks no page (M1); System and the Jobs line say what to do.
		for (const broken of ["{}", "[\"j2026", ""]) {
			writeFileSync(join(home, "panel", "archived.json"), broken);
			const listed = await fetch(`${base}/api/jobs`, { headers: auth });
			assert.equal(listed.status, 200, JSON.stringify(broken));
			assert.ok(((await listed.json()) as { archived?: boolean }[]).every((j) => !j.archived));
			const { checks } = (await (await fetch(`${base}/api/health`, { headers: auth })).json()) as { checks: { id: string; status: string; detail: string }[] };
			assert.match(checks.find((c) => c.id === "archive")?.detail ?? "", /archived\.json is not a list of job ids: fix or remove it/);
		}
		assert.deepEqual(await (await archive({ all: true, archived: false })).json(), { archived: [] }, "Put all back repairs it");
	});

	test("fix round 2 (N1): an archived failed job that waits for a decision again shows again and counts in Needs you", async () => {
		const { home, base, auth } = await boot();
		const failed = { ...job, id: "j202611021908ef56", status: "failed" };
		const file = join(home, "jobs", `${failed.id}.json`);
		writeFileSync(file, JSON.stringify(failed));
		await fetch(`${base}/api/archive`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ ids: [failed.id], archived: true }) });
		const list = async () => ((await (await fetch(`${base}/api/jobs`, { headers: auth })).json()) as { id: string; archived?: boolean; next: string }[]).find((j) => j.id === failed.id);
		assert.equal((await list())?.archived, true);
		writeFileSync(file, JSON.stringify({ ...failed, status: "awaiting_push_approval", verdict: "APPROVE" }));
		const back = await list();
		assert.equal(back?.archived, undefined);
		assert.equal(back?.next, "approve");
	});

	test("fix round 1 (I1): Clear finished takes 900 jobs and Put back takes MAX_IDS ids in one body; one more is refused", async () => {
		const { home, base, auth } = await boot();
		const archive = (body: unknown) => fetch(`${base}/api/archive`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) });
		const id = (n: number) => `j20261102${String(n).padStart(4, "0")}aa${String(n % 100).padStart(2, "0")}`;
		const ids = Array.from({ length: 900 }, (_, n) => id(n));
		for (const i of ids) writeFileSync(join(home, "jobs", `${i}.json`), JSON.stringify({ ...job, id: i, status: "done" }));
		const cleared = await archive({ ids, archived: true });
		assert.equal(cleared.status, 200, "900 ids are over the default 16 KB body");
		assert.equal(((await cleared.json()) as { archived: string[] }).archived.length, 900);
		const max = Array.from({ length: 2000 }, (_, n) => id(n));
		assert.ok(JSON.stringify({ ids: max, archived: false }).length <= ARCHIVE_BODY_MAX);
		const back = await archive({ ids: max, archived: false });
		assert.equal(back.status, 200);
		assert.deepEqual(await back.json(), { archived: [] });
		assert.equal((await archive({ ids: [...max, id(2000)], archived: false })).status, 400, "MAX_IDS + 1");
	});

	const fakeGitHub = (calls: { cmd: string; cwd?: string; args: string[] }[], origin = "https://github.com/o/r.git\n"): Exec => async (cmd, args, o) => {
		calls.push({ cmd, cwd: o?.cwd, args });
		if (cmd === "git") return { code: 0, out: origin };
		if (args[1] === "graphql") return { code: 0, out: JSON.stringify({ data: { viewer: { login: "me" }, repository: { issues: { totalCount: 103, nodes: [{ number: 3, title: "<b>x</b>", body: "b", url: "https://github.com/o/r/issues/3", labels: { nodes: [{ name: "bug" }] }, assignees: { nodes: [{ login: "me" }] }, blockedBy: { nodes: [{ number: 1, state: "OPEN" }, { number: 2, state: "CLOSED" }] } }] } } } }) };
		if (args[0] === "pr") return { code: 0, out: JSON.stringify([{ number: 7, title: "p", author: { login: "a" }, isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "", headRefName: "crew/x", headRefOid: "abc1234000000000000000000000000000000000", baseRefName: "main", isCrossRepository: false, url: "https://github.com/o/r/pull/7", statusCheckRollup: [], latestReviews: [{ state: "COMMENTED" }, { state: "CHANGES_REQUESTED" }], labels: [{ name: "bug" }, { name: "crew:hold" }] }, { number: 8, title: "q", author: { login: "a" }, isDraft: false, mergeable: "CONFLICTING", mergeStateStatus: "DIRTY", reviewDecision: "", headRefName: "feature/q", headRefOid: "abc1234000000000000000000000000000000001", baseRefName: "main", isCrossRepository: false, url: "https://github.com/o/r/pull/8", statusCheckRollup: [] }]) };
		return { code: 0, out: JSON.stringify({ squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: false, viewerPermission: "WRITE" }) };
	};

	test("the board reads GitHub for a folder, with blockers and merge state, and runs nothing inside the repo", async () => {
		const calls: { cmd: string; cwd?: string; args: string[] }[] = [];
		const { base, auth, home } = await boot({ exec: fakeGitHub(calls) });
		const r = await boardOf(fetch(`${base}/api/board?repo=${encodeURIComponent("/r/a")}`, { headers: auth }));
		assert.equal(r.github.slug, "o/r");
		assert.equal(r.github.viewer, "me");
		assert.deepEqual(r.github.issues[0].blockers, [1]);
		assert.deepEqual(r.github.issues[0].labels, ["bug"]);
		assert.deepEqual(r.github.issues[0].assignees, ["me"]);
		assert.deepEqual(r.github.prs[0].blockers, []);
		assert.equal(r.github.prs[0].sha, "abc1234000000000000000000000000000000000");
		assert.equal(r.github.prs[0].review, "CHANGES_REQUESTED", "a change request counts without required reviews, so Fix review shows (#132)");
		assert.deepEqual(r.github.prs.map((p) => p.conflicted), [false, true], "Fix conflicts shows from this flag, not from the blocker text (#94)");
		assert.deepEqual(r.github.prs[1].blockers, ["Conflicts"]);
		assert.deepEqual(r.github.prs.map((p) => p.hold), [true, false], "the crew:hold label is read, and a PR with no labels field has none (#268: the thread's Merge says why)");
		assert.ok(calls.some((c) => c.args[0] === "pr" && c.args.at(-1)?.endsWith(",latestReviews,labels")));
		assert.deepEqual(r.github.methods, ["squash"]);
		assert.equal(r.github.issuesNotShown, 102, "103 open, 1 read: the Board says the list is cut (#85)");
		assert.equal(r.jobs[0].id, ID);
		const slash = await boardOf(fetch(`${base}/api/board?repo=${encodeURIComponent("/r/a/")}`, { headers: auth }));
		assert.equal(slash.jobs[0]?.id, ID, "a trailing slash is the same folder (#78)");
		const before = calls.length;
		const lockOnly = await boardOf(fetch(`${base}/api/board?repo=${encodeURIComponent("/r/a")}&lockOnly=1`, { headers: auth }));
		assert.equal(lockOnly.lock.locked, false);
		assert.equal(lockOnly.github, undefined);
		assert.equal(calls.length, before, "the Auto-pick sheet does not wait on GitHub");
		for (const c of calls.filter((x) => x.cmd === "gh")) {
			assert.equal(c.cwd, home);
			assert.ok(c.args.includes("-R") || c.args[1] === "graphql" || c.args[1] === "view", c.args.join(" "));
		}
		for (const c of calls.filter((x) => x.cmd === "git")) assert.deepEqual(c.args, ["-C", resolve("/r/a"), "config", "--get", "remote.origin.url"]);
	});

	test("the board keeps GitHub's answer for a while; fresh=1 asks again", async () => {
		const calls: { cmd: string; cwd?: string; args: string[] }[] = [];
		const { base, auth } = await boot({ exec: fakeGitHub(calls) });
		const url = `${base}/api/board?repo=${encodeURIComponent("/r/a")}`;
		await fetch(url, { headers: auth });
		const n = calls.length;
		await fetch(url, { headers: auth });
		assert.equal(calls.length, n);
		await fetch(`${url}&fresh=1`, { headers: auth });
		assert.ok(calls.length > n);
	});

	test("a folder with no GitHub origin gets a message, not an error status", async () => {
		const { base, auth } = await boot({ exec: fakeGitHub([], "/tmp/local\n") });
		const res = await fetch(`${base}/api/board?repo=${encodeURIComponent("/r/a")}`, { headers: auth });
		assert.equal(res.status, 200);
		assert.match((await boardOf(res)).github.error, /origin/);
	});

	test("the board refuses a relative path", async () => {
		const { base, auth } = await boot();
		assert.equal((await fetch(`${base}/api/board?repo=../x`, { headers: auth })).status, 400);
	});

	test("a gh failure reaches the page with secrets hidden", async () => {
		const exec: Exec = async (cmd) => (cmd === "git" ? { code: 0, out: "https://github.com/o/r" } : { code: 1, out: "bad GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz012345\nmore" });
		const { base, auth } = await boot({ exec });
		const r = await boardOf(fetch(`${base}/api/board?repo=${encodeURIComponent("/r/a")}`, { headers: auth }));
		assert.doesNotMatch(r.github.error, /ghp_/);
	});

	test("the folder route needs the token, lists inside the root and refuses outside", async () => {
		const { base, auth, home } = await boot({ browseRoot: undefined });
		assert.equal((await fetch(`${base}/api/folders`)).status, 401);
		const inside = await fetch(`${base}/api/folders?path=${encodeURIComponent(home)}`, { headers: auth });
		assert.equal(inside.status, 200);
		assert.ok(((await inside.json()) as { entries: { name: string }[] }).entries.some((e) => e.name === "jobs"));
		const outside = await fetch(`${base}/api/folders?path=${encodeURIComponent(tmpdir())}`, { headers: auth });
		assert.equal(outside.status, 400);
	});

	test("binds to 127.0.0.1 by default", async () => {
		const { p } = await boot();
		assert.equal((p.server.address() as AddressInfo).address, "127.0.0.1");
	});

	test("token file is created once with mode 0600", async () => {
		const home = tempDir("panel-tok-");
		const a = loadToken(home);
		assert.match(a, /^[0-9a-f]{48}$/);
		assert.equal(loadToken(home), a);
		if (process.platform !== "win32") assert.equal(statSync(join(home, "panel", "token")).mode & 0o777, 0o600);
		const b = loadToken(home, true);
		assert.notEqual(b, a, "--new-token replaces it (#36)");
		assert.equal(loadToken(home), b, "and the new one is kept");
	});

	test("API needs the token", async () => {
		const { base, auth } = await boot();
		assert.equal((await fetch(`${base}/api/jobs`)).status, 401);
		assert.equal((await fetch(`${base}/api/jobs`, { headers: { "x-panel-token": "wrong" } })).status, 401);
		const ok = await fetch(`${base}/api/jobs`, { headers: auth });
		assert.equal(ok.status, 200);
		const jobs = (await ok.json()) as { id: string; next: string }[];
		assert.equal(jobs[0].id, ID);
		assert.equal(jobs[0].next, "approve");
	});

	test("JSON routes", async () => {
		const { base, auth } = await boot();
		const j = async (path: string) => (await fetch(`${base}${path}`, { headers: auth })).json() as Promise<{ id: string; lock: { locked: boolean }; checks: unknown; metrics: { days: number } }>;
		assert.equal((await j(`/api/jobs/${ID}`)).id, ID);
		assert.equal((await fetch(`${base}/api/jobs/not-an-id`, { headers: auth })).status, 400);
		assert.equal((await fetch(`${base}/api/jobs/j000000000000zzzz`, { headers: auth })).status, 404);
		assert.ok(Array.isArray(await j("/api/log")));
		assert.ok(Array.isArray(await j("/api/improve")));
		assert.equal((await j("/api/board")).lock.locked, false);
		assert.ok(Array.isArray((await j("/api/system")).checks));
		assert.equal((await j("/api/system")).metrics.days, 30, "the System page's Outcomes card (#177)");
		assert.ok(Array.isArray(await j("/api/runs")));
	});

	test("branches route: lists origin's branches for the job's main checkout", async () => {
		let asked: string[] = [];
		const { base, auth, home } = await boot({
			exec: async (_cmd, args) => {
				if (args.includes("config")) {
					asked = args;
					return { code: 0, out: "https://x.io/o/r\n" };
				}
				return { code: 0, out: "a\trefs/heads/main\nb\trefs/heads/crew/x\nc\trefs/heads/develop\n" };
			},
		});
		writeFileSync(join(home, "jobs", `${ID}.json`), JSON.stringify({ ...job, repo: "/worktrees/x", baseRepo: "/r/a" }));
		const r = await fetch(`${base}/api/jobs/${ID}/branches`, { headers: auth });
		assert.equal(r.status, 200);
		assert.deepEqual(await r.json(), { branches: ["main", "develop"] }, "the job's own crew/x is left out");
		assert.deepEqual(asked.slice(0, 2), ["-C", "/r/a"]);
		assert.equal((await fetch(`${base}/api/jobs/${ID}/branches`)).status, 401);
		assert.equal((await fetch(`${base}/api/jobs/x;ls/branches`, { headers: auth })).status, 400);
		assert.equal((await fetch(`${base}/api/jobs/j000000000000zzzz/branches`, { headers: auth })).status, 404);
	});

	test("branches route: a git failure is a 502 with the reason, secrets hidden", async () => {
		const { base, auth } = await boot({ exec: async (_cmd, args) => (args.includes("config") ? { code: 0, out: "https://x.io/o/r" } : { code: 128, out: "fatal: bad GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz012345" }) });
		const r = await fetch(`${base}/api/jobs/${ID}/branches`, { headers: auth });
		assert.equal(r.status, 502);
		const { error } = (await r.json()) as { error: string };
		assert.match(error, /fatal: bad/);
		assert.doesNotMatch(error, /ghp_/);
	});

	test("POST needs the token header, not a query token, and the same origin", async () => {
		const { base, auth } = await boot();
		const body = JSON.stringify({ action: "log", profile: "crew", jobId: ID });
		const post = (headers: Record<string, string>, url = `${base}/api/actions`) => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
		assert.equal((await post({})).status, 401);
		assert.equal((await post({}, `${base}/api/actions?token=${auth["x-panel-token"]}`)).status, 401);
		assert.equal((await post({ ...auth, origin: "http://evil.example" })).status, 403);
		const ok = await post({ ...auth, origin: base });
		assert.equal(ok.status, 202);
		assert.match(((await ok.json()) as { run: { id: string } }).run.id, /^r/);
	});

	test("bad actions are 400", async () => {
		const { base, auth } = await boot();
		const r = await fetch(`${base}/api/actions`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ action: "approve", profile: "crew", jobId: "x; ls" }) });
		assert.equal(r.status, 400);
		const r3 = await fetch(`${base}/api/actions`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ action: "run", profile: "crew", task: "x", repo: "/tmp/x", ci: "yes" }) });
		assert.equal(r3.status, 400);
		const r2 = await fetch(`${base}/api/actions`, { method: "POST", headers: auth, body: "{not json" });
		assert.equal(r2.status, 400);
	});

	/**
	 * Opens the event stream and writes the job file every 250 ms until a `jobs` change arrives that came after a write. Not the first
	 * change: macOS's FSEvents reports a folder crew made a moment ago (jobs, lists, improve) at once, and the test must not end, and the
	 * folders go, with a write still to come (#270). The timer is cleared however the wait ends.
	 */
	async function jobChange(base: string, home: string, token: string): Promise<void> {
		let timer: NodeJS.Timeout | undefined;
		let res: IncomingMessage | undefined;
		try {
			await new Promise<void>((resolve, reject) => {
				const t = setTimeout(() => reject(new Error("no jobs event after a job write")), 8000);
				let writes = 0;
				let buf = "";
				get(`${base}/api/events?token=${token}`, (r) => {
					res = r;
					assert.equal(r.statusCode, 200);
					assert.match(String(r.headers["content-type"]), /text\/event-stream/);
					r.on("data", (c) => {
						buf += c;
						if (writes && /"kind":"jobs"/.test(buf)) (clearTimeout(t), resolve());
					});
					// Give the watcher a moment to attach, then change a job.
					setTimeout(() => {
						timer = setInterval(() => {
							buf = writes++ ? buf : "";
							writeFileSync(join(home, "jobs", `${ID}.json`), JSON.stringify({ ...job, status: "working", n: writes }));
						}, 250);
					}, 300);
				}).on("error", () => undefined);
			});
		} finally {
			clearInterval(timer);
			res?.destroy();
		}
	}

	test("SSE sends an event when a job file changes", async () => {
		const { base, home, auth } = await boot();
		await jobChange(base, home, auth["x-panel-token"]);
	});

	test("a job file deleted right after its change event throws nothing and leaves the panel answering (#270)", async () => {
		const { base, home, auth } = await boot();
		const thrown: Error[] = [];
		const onThrow = (e: Error) => thrown.push(e);
		process.on("uncaughtException", onThrow);
		try {
			await jobChange(base, home, auth["x-panel-token"]);
			rmSync(join(home, "jobs", `${ID}.json`), { force: true });
			await new Promise((r) => setTimeout(r, 500)); // the debounced change fires with the file gone
			assert.deepEqual(thrown, []);
			assert.equal((await fetch(`${base}/api/jobs`, { headers: auth })).status, 200);
		} finally {
			process.off("uncaughtException", onThrow);
		}
	});

	test("events need the token", async () => {
		const { base } = await boot();
		assert.equal((await fetch(`${base}/api/events`)).status, 401);
	});

	test("static files are served and cannot escape the UI folder", async () => {
		const { base } = await boot();
		const index = await fetch(`${base}/`);
		assert.equal(index.status, 200);
		assert.match(await index.text(), /viewport/);
		assert.equal((await fetch(`${base}/app.css`)).status, 200);
		for (const evil of ["/../server.ts", "/%2e%2e/server.ts", "/..%2f..%2fpackage.json", "/%00", "/ui/../../x", "/app.css%00.js"]) {
			const r = await fetch(`${base}${evil}`);
			assert.ok([400, 403, 404].includes(r.status), `${evil} -> ${r.status}`);
		}
	});

	test("/docs serves the handbook with no token, from its own folder only", async () => {
		const { base } = await boot();
		for (const path of ["/docs", "/docs/"]) {
			const page = await fetch(`${base}${path}`);
			assert.equal(page.status, 200);
			assert.match(page.headers.get("content-type") ?? "", /text\/html/);
			assert.match(await page.text(), /docs\.js/);
		}
		assert.equal((await fetch(`${base}/docs.js`)).status, 200);
		const chapter = await fetch(`${base}/docs/budget.md`);
		assert.equal(chapter.status, 200);
		assert.match(chapter.headers.get("content-type") ?? "", /text\/markdown/);
		assert.equal(chapter.headers.get("x-content-type-options"), "nosniff");
		assert.match(await chapter.text(), /# Budget and cost cap/);
		for (const evil of ["/docs/nope.md", "/docs/..%2f..%2fREADME.md", "/docs/%2e%2e/adr/0001-pi-as-engine.md", "/docs/../../README.md", "/docs/budget.md%00.js", "/docs/budget", "/docs/sub/budget.md"]) {
			const r = await fetch(`${base}${evil}`);
			assert.ok([400, 404].includes(r.status), `${evil} -> ${r.status}`);
		}
		assert.equal((await fetch(`${base}/docs/budget.md`, { method: "POST" })).status, 405);
	});

	test("the handbook route opens no API: the API still needs the token", async () => {
		const { base } = await boot();
		assert.equal((await fetch(`${base}/api/jobs`)).status, 401);
	});

	test("job text is JSON, never HTML", async () => {
		const { base, auth } = await boot();
		const r = await fetch(`${base}/api/jobs`, { headers: auth });
		assert.match(r.headers.get("content-type") ?? "", /application\/json/);
		assert.equal(r.headers.get("x-content-type-options"), "nosniff");
	});
});
