import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { MAX_HOUSE_RULES, ORDER_SENTENCE } from "../src/house-rules.ts";
import { effectiveRules, houseRulesApi, importClaudeMd, MAX_AGENTS_VIEW_BYTES, SETTINGS_BODY_MAX } from "../src/panel/house-rules-api.ts";
import { startPanel } from "../src/panel/server.ts";
import { countLine, effectiveRulesView, houseRulesSection, overrideRemoval, rulesRowValue, rulesToSave } from "../src/panel/ui/house-rules.js";
import { SECTIONS, settingsHome } from "../src/panel/ui/settings-sections.js";
import { tempDir } from "./helpers/temp.ts";

/** The panel's two reads for house rules (#272, ADR 0030): the Import button and the effective rules view. A fake HOME: no test reads a real ~/.claude. */
const fakeHome = () => {
	const home = tempDir("crew-hr-userhome-");
	mkdirSync(join(home, ".claude"));
	return home;
};
const crewHome = (settings: object) => {
	const home = tempDir("crew-hr-home-");
	for (const d of ["jobs", "improve", "panel/runs"]) mkdirSync(join(home, d), { recursive: true });
	writeFileSync(join(home, "settings.json"), JSON.stringify(settings));
	return home;
};
/** Folders must be absolute and local; each test gets its own. */
const folder = () => join(tempDir("crew-hr-folder-"), "repo");
const withRepo = (path: string, files: Record<string, string> = {}) => {
	mkdirSync(path, { recursive: true });
	for (const [name, text] of Object.entries(files)) writeFileSync(join(path, name), text);
	return path;
};
/** Can this machine make a symlink (Windows needs a privilege)? */
const canLink = (() => {
	const dir = tempDir("crew-hr-link-");
	try {
		writeFileSync(join(dir, "a"), "x");
		symlinkSync(join(dir, "a"), join(dir, "b"));
		return true;
	} catch {
		return false;
	}
})();
const noLinks = canLink ? false : "this machine cannot make symlinks";
type Body = { text?: string; error?: string; effective?: { source: string; text: string }; override?: string | null; global?: string; limit?: number; order?: string; agents?: { text?: string; size?: number; absent?: true; unknown?: true; problem?: string; source?: string } | null };
const body = (r: { body: unknown }) => r.body as Body;

describe("Import from ~/.claude/CLAUDE.md (#272)", () => {
	test("returns the file's text, and only that file; saves nothing", () => {
		const userHome = fakeHome();
		writeFileSync(join(userHome, ".claude", "CLAUDE.md"), "Be brief.\nUse tabs.\n");
		const r = importClaudeMd(userHome);
		assert.equal(r.status, 200);
		assert.equal(body(r).text, "Be brief.\nUse tabs.\n");
	});

	test("the limit is the house rules' limit: one character over is refused and says what to do", () => {
		const userHome = fakeHome();
		writeFileSync(join(userHome, ".claude", "CLAUDE.md"), "x".repeat(MAX_HOUSE_RULES));
		assert.equal(importClaudeMd(userHome).status, 200);
		writeFileSync(join(userHome, ".claude", "CLAUDE.md"), "x".repeat(MAX_HOUSE_RULES + 1));
		const r = importClaudeMd(userHome);
		assert.equal(r.status, 400);
		assert.match(body(r).error ?? "", /8001 characters; house rules take at most 8000\. Trim that file/);
		writeFileSync(join(userHome, ".claude", "CLAUDE.md"), "é".repeat(MAX_HOUSE_RULES)); // 16000 bytes, 8000 characters
		assert.equal(importClaudeMd(userHome).status, 200, "the limit counts characters");
		writeFileSync(join(userHome, ".claude", "CLAUDE.md"), "x".repeat(MAX_HOUSE_RULES * 4 + 1));
		assert.match(body(importClaudeMd(userHome)).error ?? "", /more than the 32000/, "a huge file is not read at all");
	});

	test("no file: a plain refusal", () => {
		assert.equal(importClaudeMd(fakeHome()).status, 404);
	});

	test("a link that leaves ~/.claude is refused, and so is a link to another file inside it", { skip: noLinks }, () => {
		const userHome = fakeHome();
		const outside = join(tempDir("crew-hr-outside-"), "secret.md");
		writeFileSync(outside, "TOP SECRET");
		symlinkSync(outside, join(userHome, ".claude", "CLAUDE.md"));
		const refused = importClaudeMd(userHome);
		assert.equal(refused.status, 400);
		assert.doesNotMatch(JSON.stringify(refused.body), /TOP SECRET/);
		assert.match(body(refused).error ?? "", /is a link, so it is not read/);
		const inside = fakeHome();
		writeFileSync(join(inside, ".claude", "rules.md"), "inside rules");
		symlinkSync(join(inside, ".claude", "rules.md"), join(inside, ".claude", "CLAUDE.md"));
		const linked = importClaudeMd(inside);
		assert.equal(linked.status, 400);
		assert.match(body(linked).error ?? "", /is a link, so it is not read/);
		assert.doesNotMatch(JSON.stringify(linked.body), /inside rules/);
	});

	test("~/.claude itself may be a link: the file must stay inside what it points to", { skip: noLinks }, () => {
		const real = tempDir("crew-hr-dotfiles-");
		writeFileSync(join(real, "CLAUDE.md"), "from dotfiles");
		const userHome = tempDir("crew-hr-userhome2-");
		symlinkSync(real, join(userHome, ".claude"), "dir");
		assert.equal(body(importClaudeMd(userHome)).text, "from dotfiles");
	});

	test("a FIFO named CLAUDE.md does not hang the panel", { skip: process.platform === "win32" }, () => {
		const userHome = fakeHome();
		execFileSync("mkfifo", [join(userHome, ".claude", "CLAUDE.md")]);
		const r = importClaudeMd(userHome);
		assert.equal(r.status, 400);
		assert.match(body(r).error ?? "", /not a regular file/);
	});
});

describe("Rules this folder's job will use (#272)", () => {
	test("the folder's own rules replace the global ones; an empty override means none; the AGENTS.md of a known folder is read", () => {
		const repo = withRepo(folder(), { "AGENTS.md": "Repo rules: <b>tabs</b>." });
		const other = withRepo(folder());
		const home = crewHome({ houseRules: "Global.", repos: { [repo]: { houseRules: "Mine only." }, [other]: { houseRules: "" } } });
		const mine = body(effectiveRules(home, repo));
		assert.deepEqual([mine.effective?.source, mine.effective?.text, mine.override, mine.global], ["this folder", "Mine only.", "Mine only.", "Global."]);
		assert.equal(mine.order, ORDER_SENTENCE);
		assert.equal(mine.limit, MAX_HOUSE_RULES);
		assert.deepEqual([mine.agents?.text, mine.agents?.size], ["Repo rules: <b>tabs</b>.", 24], "raw text: the page escapes it");
		const none = body(effectiveRules(home, other));
		assert.deepEqual([none.effective?.source, none.effective?.text, none.override], ["this folder", "", ""]);
		assert.equal(none.agents?.absent, true, "no AGENTS.md there");
		const all = body(effectiveRules(home, undefined));
		assert.deepEqual([all.effective?.source, all.effective?.text, all.agents], ["all folders", "Global.", null]);
	});

	test("a folder crew does not know shows its rules from settings but reads no AGENTS.md", () => {
		const stranger = withRepo(folder(), { "AGENTS.md": "STRANGER RULES" });
		const home = crewHome({ houseRules: "Global." });
		const r = body(effectiveRules(home, stranger));
		assert.deepEqual(r.agents, { unknown: true });
		assert.equal(r.effective?.text, "Global.");
	});

	test("a link out of the folder is refused and its target never shown; a link inside is shown", { skip: noLinks }, () => {
		const outside = join(tempDir("crew-hr-outside-"), "passwd");
		writeFileSync(outside, "ROOT:SECRET");
		const repo = withRepo(folder());
		symlinkSync(outside, join(repo, "AGENTS.md"));
		const home = crewHome({ repos: { [repo]: { houseRules: "x" } } });
		const r = effectiveRules(home, repo);
		assert.doesNotMatch(JSON.stringify(r.body), /ROOT:SECRET/);
		assert.match(body(r).agents?.problem ?? "", /link to a file outside its folder/);
		const inner = withRepo(folder(), { "docs.md": "inner rules" });
		symlinkSync(join(inner, "docs.md"), join(inner, "AGENTS.md"));
		assert.equal(body(effectiveRules(crewHome({ repos: { [inner]: { houseRules: "x" } } }), inner)).agents?.text, "inner rules");
	});

	test("a known folder matches by real path, whichever spelling the settings and the request use (macOS /var is /private/var)", { skip: noLinks }, () => {
		const real = withRepo(folder(), { "AGENTS.md": "VIA LINK" });
		const link = join(tempDir("crew-hr-linkdir-"), "tmp-link");
		symlinkSync(join(real, ".."), link, "dir");
		const viaLink = join(link, "repo");
		for (const [key, ask] of [[real, viaLink], [viaLink, real]]) {
			const r = body(effectiveRules(crewHome({ repos: { [key]: { houseRules: "x" } } }), ask));
			assert.equal(r.agents?.text, "VIA LINK", `settings key ${key}, request ${ask}`);
		}
		assert.deepEqual(body(effectiveRules(crewHome({ repos: { [real]: { houseRules: "x" } } }), withRepo(folder(), { "AGENTS.md": "OTHER" }))).agents, { unknown: true });
	});

	test("a big AGENTS.md is not shown, and not cut; a FIFO does not hang", () => {
		const repo = withRepo(folder(), { "AGENTS.md": "x".repeat(MAX_AGENTS_VIEW_BYTES + 1) });
		const home = crewHome({ repos: { [repo]: { houseRules: "x" } } });
		assert.match(body(effectiveRules(home, repo)).agents?.problem ?? "", /more than the 65536 that crew reads/);
		if (process.platform === "win32") return;
		const fifo = withRepo(folder());
		execFileSync("mkfifo", [join(fifo, "AGENTS.md")]);
		assert.match(body(effectiveRules(crewHome({ repos: { [fifo]: { houseRules: "x" } } }), fifo)).agents?.problem ?? "", /not a regular file/);
	});

	test("the folder comes from the request only as a name to match: a path with .. or a relative one is refused", () => {
		const home = crewHome({});
		for (const repo of ["../etc", "relative/dir", "/a/../b"]) assert.equal(houseRulesApi("GET", "/api/house-rules", new URLSearchParams({ repo }), home)?.status, 400, repo);
	});

	test("other paths and methods are not its business", () => {
		const home = crewHome({});
		assert.equal(houseRulesApi("GET", "/api/house-rules/import", new URLSearchParams(), home), undefined, "Import is a POST");
		assert.equal(houseRulesApi("POST", "/api/house-rules", new URLSearchParams(), home), undefined);
		assert.equal(houseRulesApi("GET", "/api/settings", new URLSearchParams(), home), undefined);
	});
});

describe("the panel server (#272)", () => {
	const started: { close: () => Promise<void> }[] = [];
	after(async () => {
		for (const p of started) await p.close();
	});
	async function boot(settings: object, userHome: string) {
		const home = crewHome(settings);
		const cli = join(home, "fake.js");
		writeFileSync(cli, "console.log('ok');");
		const p = await startPanel({ home, port: 0, piDir: join(home, "pi"), cli, piRepo: join(home, "nopi"), exec: async () => ({ code: 1, out: "" }), browseRoot: home });
		started.push(p);
		return { home, base: `http://127.0.0.1:${(p.server.address() as AddressInfo).port}`, auth: { "x-panel-token": p.token }, userHome };
	}
	/** Runs `fn` with HOME (and USERPROFILE) pointed at a fake home, and every open of a CLAUDE.md or an AGENTS.md recorded. */
	async function watching<T>(userHome: string, fn: () => Promise<T>): Promise<{ result: T; opened: string[] }> {
		const opened: string[] = [];
		const { openSync, readFileSync: read } = fs;
		const old = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
		Object.assign(process.env, { HOME: userHome, USERPROFILE: userHome });
		const note = (p: unknown) => typeof p === "string" && /(CLAUDE|AGENTS)\.md$/.test(p) && opened.push(p);
		fs.openSync = ((p: string, ...rest: unknown[]) => (note(p), (openSync as (...a: unknown[]) => number)(p, ...rest))) as typeof fs.openSync;
		fs.readFileSync = ((p: string, ...rest: unknown[]) => (note(p), (read as (...a: unknown[]) => unknown)(p, ...rest))) as typeof fs.readFileSync;
		syncBuiltinESMExports();
		try {
			return { result: await fn(), opened };
		} finally {
			Object.assign(fs, { openSync, readFileSync: read });
			syncBuiltinESMExports();
			for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	}

	test("the token is required for the view and for Import, as for every panel action", async () => {
		const { base } = await boot({}, fakeHome());
		assert.equal((await fetch(`${base}/api/house-rules`)).status, 401);
		assert.equal((await fetch(`${base}/api/house-rules/import`, { method: "POST", body: "{}" })).status, 401);
		assert.equal((await fetch(`${base}/api/house-rules/import`, { method: "POST", headers: { "x-panel-token": "wrong" }, body: "{}" })).status, 401);
		const evil = await fetch(`${base}/api/house-rules/import`, { method: "POST", headers: { origin: "http://evil.example" }, body: "{}" });
		assert.ok([401, 403].includes(evil.status), "a page from another site gets nothing");
	});

	test("Import reads ~/.claude/CLAUDE.md only on its own call, never a path from the request, and saves nothing; every other call leaves it alone", async () => {
		const userHome = fakeHome();
		writeFileSync(join(userHome, ".claude", "CLAUDE.md"), "Imported rules.");
		const decoy = join(tempDir("crew-hr-decoy-"), "CLAUDE.md");
		writeFileSync(decoy, "DECOY");
		const repo = withRepo(folder());
		const { base, auth, home } = await boot({ houseRules: "Mine.", repos: { [repo]: { houseRules: "Folder." } } }, userHome);
		const quiet = await watching(userHome, async () => {
			await fetch(`${base}/api/house-rules`, { headers: auth });
			await fetch(`${base}/api/house-rules?repo=${encodeURIComponent(repo)}`, { headers: auth });
			await fetch(`${base}/api/settings`, { headers: auth });
			await fetch(`${base}/api/settings`, { method: "POST", headers: auth, body: JSON.stringify({ houseRules: "Mine." }) });
			return fetch(`${base}/api/config`, { headers: auth });
		});
		assert.deepEqual(quiet.opened.filter((p) => p.endsWith("CLAUDE.md")), [], "no read of any CLAUDE.md without a click");
		const before = readFileSync(join(home, "settings.json"), "utf8");
		const click = await watching(userHome, async () => (await fetch(`${base}/api/house-rules/import`, { method: "POST", headers: auth, body: JSON.stringify({ path: decoy, file: decoy, home: "/" }) })).json() as Promise<Body>);
		assert.equal(click.result.text, "Imported rules.", "the fixed path, whatever the request names");
		assert.equal(click.opened.length, 1, "one open, of one file");
		assert.ok(click.opened[0].endsWith(join(".claude", "CLAUDE.md")) || click.opened[0].endsWith("CLAUDE.md"));
		assert.ok(click.opened.every((p) => !p.includes("decoy")), "no path from the request");
		assert.equal(readFileSync(join(home, "settings.json"), "utf8"), before, "Import saves nothing");
	});

	test("the view reads AGENTS.md only of a known folder, and never one named by the request", async () => {
		const known = withRepo(folder(), { "AGENTS.md": "KNOWN RULES" });
		const stranger = withRepo(folder(), { "AGENTS.md": "STRANGER RULES" });
		const { base, auth } = await boot({ repos: { [known]: { houseRules: "x" } } }, fakeHome());
		const run = await watching(fakeHome(), async () => ({
			known: (await (await fetch(`${base}/api/house-rules?repo=${encodeURIComponent(known)}`, { headers: auth })).json()) as Body,
			stranger: (await (await fetch(`${base}/api/house-rules?repo=${encodeURIComponent(stranger)}`, { headers: auth })).json()) as Body,
		}));
		assert.equal(run.result.known.agents?.text, "KNOWN RULES");
		assert.deepEqual(run.result.stranger.agents, { unknown: true });
		assert.deepEqual(run.opened.filter((p) => p.endsWith("AGENTS.md")).map((p) => realpathSync(join(p, ".."))), [realpathSync(known)], "compared as real paths: macOS /var is /private/var");
	});

	test("a save of 8000 characters fits however they escape in JSON; a body past that gets a clear message, not 'invalid JSON body'", async () => {
		const { base, auth, home } = await boot({}, fakeHome());
		const save = (b: string) => fetch(`${base}/api/settings`, { method: "POST", headers: auth, body: b });
		const saved = () => (JSON.parse(readFileSync(join(home, "settings.json"), "utf8")) as { houseRules?: string }).houseRules;
		for (const text of ["\n".repeat(MAX_HOUSE_RULES), "€".repeat(MAX_HOUSE_RULES), "\u0001".repeat(MAX_HOUSE_RULES), "\"".repeat(MAX_HOUSE_RULES), "😀".repeat(MAX_HOUSE_RULES / 2)]) {
			const raw = JSON.stringify({ houseRules: text });
			assert.equal((await save(raw)).status, 200, `${raw.length} bytes of JSON`);
			assert.equal(saved(), text.trim() || undefined);
		}
		assert.ok(SETTINGS_BODY_MAX >= JSON.stringify({ houseRules: "\u0001".repeat(MAX_HOUSE_RULES) }).length, "the worst escape fits");
		const huge = await save(JSON.stringify({ houseRules: "x".repeat(SETTINGS_BODY_MAX + 1) }));
		assert.equal(huge.status, 400);
		assert.match(((await huge.json()) as Body).error ?? "", /too large.*8000 characters/);
	});

	test("a save through /api/settings: all folders, one folder, an empty override and its removal; a text over the limit is refused with the message", async () => {
		const repo = withRepo(folder());
		const { base, auth, home } = await boot({}, fakeHome());
		const save = async (b: object) => ({ status: (await fetch(`${base}/api/settings`, { method: "POST", headers: auth, body: JSON.stringify(b) })).status });
		const file = () => JSON.parse(readFileSync(join(home, "settings.json"), "utf8")) as { houseRules?: string; repos?: Record<string, { houseRules?: string }> };
		assert.equal((await save({ houseRules: "Global." })).status, 200);
		assert.equal((await save({ houseRules: "", repo })).status, 200);
		assert.deepEqual([file().houseRules, file().repos?.[repo]?.houseRules], ["Global.", ""]);
		assert.equal((await save({ houseRules: null, repo })).status, 200);
		assert.equal(file().repos, undefined);
		const big = await fetch(`${base}/api/settings`, { method: "POST", headers: auth, body: JSON.stringify({ houseRules: "z".repeat(MAX_HOUSE_RULES + 1) }) });
		assert.equal(big.status, 400);
		assert.match(((await big.json()) as Body).error ?? "", /the limit is 8000/);
		assert.equal(file().houseRules, "Global.", "a refused save changes nothing");
	});
});

describe("the House rules section of Settings (#272)", () => {
	const ui = (f: string) => readFileSync(new URL(`../src/panel/ui/${f}`, import.meta.url), "utf8");
	const data = (over: object = {}) => ({ limit: 8000, order: ORDER_SENTENCE, global: "Global rules.", override: null, effective: { source: "all folders", text: "Global rules." }, agents: { source: "/r/AGENTS.md", text: "Repo: <script>alert(1)</script> & \"x\"", size: 35 }, ...over });

	test("the effective view is collapsible and shows, in order, the crew order note, the user's rules and the repo's AGENTS.md, each with its source and size", () => {
		const html = effectiveRulesView(data(), "/r");
		assert.match(html, /^<details class="more" id="hr-effective"><summary>Rules this folder's job will use<\/summary>/);
		assert.doesNotMatch(html, /<details[^>]* open/);
		const at = (t: string) => html.indexOf(t);
		assert.ok(at("1. Crew") > -1 && at("1. Crew") < at("2. Your house rules") && at("2. Your house rules") < at("3. The repo"));
		assert.ok(html.includes(`<p id="hr-view-order">${ORDER_SENTENCE.replace("'", "&#39;")}</p>`) || html.includes("hr-view-order"), "the order note");
		assert.match(html, /2\. Your house rules<\/b> <span class="chip">all folders<\/span> <span class="muted">13 characters<\/span>/);
		assert.match(html, /3\. The repo&#39;s AGENTS\.md<\/b> <span class="chip">\/r\/AGENTS\.md<\/span> <span class="muted">35 characters<\/span>/);
	});

	test("the repo's AGENTS.md and the rules are escaped text in a <pre>, never HTML", () => {
		const html = effectiveRulesView(data({ effective: { source: "this folder", text: "</pre><img src=x onerror=alert(1)>" } }), "/r");
		assert.doesNotMatch(html, /<script|<img|<\/pre><img/);
		assert.match(html, /<pre id="hr-view-agents">Repo: &lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;x&quot;<\/pre>/);
		assert.match(html, /<pre id="hr-view-rules">&lt;\/pre&gt;&lt;img src=x onerror=alert\(1\)&gt;<\/pre>/);
	});

	test("an AGENTS.md that is absent, refused, or of an unknown folder says so, with no text", () => {
		assert.match(effectiveRulesView(data({ agents: { source: "/r/AGENTS.md", absent: true } }), "/r"), /This folder has no AGENTS\.md/);
		assert.match(effectiveRulesView(data({ agents: { source: "/r/AGENTS.md", problem: "AGENTS.md is a link to a file outside its folder, so it is not read." } }), "/r"), /bad-text">AGENTS\.md is a link to a file outside its folder/);
		assert.match(effectiveRulesView(data({ agents: { unknown: true } }), "/r"), /only for a folder it has a job or settings for/);
		assert.match(effectiveRulesView(data({ agents: null }), ""), /Choose a folder under Applies to/);
	});

	test("the editor: the text is escaped in the box, the count and limit show, the secrets note is beside it, and Import names its file", () => {
		const html = houseRulesSection(data({ global: "</textarea><b>x</b>" }), "");
		assert.match(html, /<textarea id="hr-text"[^>]*data-limit="8000">&lt;\/textarea&gt;&lt;b&gt;x&lt;\/b&gt;<\/textarea>/);
		assert.match(html, /id="hr-count"[^>]*>19 of 8000 characters</);
		assert.match(html, /goes to the model provider[^<]*Put no API key, token or password in it/);
		assert.match(html, /data-hr-import>Import CLAUDE\.md<\/button>/);
		assert.match(html, /Copies the text of ~\/\.claude\/CLAUDE\.md into the box once/);
		assert.match(html, /Crew reads that file only when you tap this button/);
	});

	test("buttons follow the scope: all folders saves globally; a folder saves its own set and offers Remove the override only when it has one", () => {
		const all = houseRulesSection(data(), "");
		assert.match(all, /data-hr-save>Save for all folders</);
		assert.doesNotMatch(all, /data-hr-remove/);
		const inherited = houseRulesSection(data(), "/r");
		assert.match(inherited, /data-hr-save>Save for this folder only</);
		assert.doesNotMatch(inherited, /data-hr-remove/);
		assert.match(inherited, /uses the rules for all folders/);
		const own = houseRulesSection(data({ override: "Own.", effective: { source: "this folder", text: "Own." } }), "/r");
		assert.match(own, /data-hr-remove>Remove the override</);
		assert.match(own, />Own\.<\/textarea>/, "the box starts from the folder's own text");
	});

	test("what Save sends: the text for the scope, or nothing when it is over the limit", () => {
		assert.deepEqual(rulesToSave("abc", "", 8000), { body: { houseRules: "abc" } });
		assert.deepEqual(rulesToSave("abc", "/r", 8000), { body: { houseRules: "abc", repo: "/r" } });
		assert.deepEqual(rulesToSave("", "/r", 8000), { body: { houseRules: "", repo: "/r" } }, "empty for a folder: no rules there");
		assert.match(rulesToSave("x".repeat(8001), "", 8000).problem ?? "", /8001 characters; the limit is 8000\. Shorten it by 1/);
		assert.equal(rulesToSave("x".repeat(8001), "", 8000).body, undefined);
		assert.deepEqual(overrideRemoval("/r"), { houseRules: null, repo: "/r" });
		assert.deepEqual(countLine(8001, 8000), { text: "8001 of 8000 characters", over: true });
	});

	test("the section is on the list with its value", () => {
		assert.ok(SECTIONS.some((x) => x.id === "house-rules" && x.title === "House rules"));
		assert.equal(rulesRowValue(data(), ""), "13 characters, all folders");
		assert.equal(rulesRowValue(data({ global: "" }), ""), "No rules");
		assert.equal(rulesRowValue(data({ override: "" }), "/r"), "Off for this folder");
		assert.match(settingsHome({ approvals: "", answers: "", issues: "", models: "", spend: "", tier2: "", rules: "Asks as usual", "house-rules": "No rules", earlier: "" }), /House rules<\/b>[^]*No rules/);
	});

	test("Save changes never sends the rules; Import is called from a tap only; the page shell lists the new files", () => {
		const main = /export async function saveSettingsForm\(\) \{[^]*?\n\}/.exec(ui("settings.js"))![0];
		assert.doesNotMatch(main, /houseRules/);
		const edit = ui("house-rules-edit.js");
		assert.equal(edit.match(/importFile\(/g)?.length, 2, "its definition and the one tap");
		assert.match(edit, /"hrImport" in t\.dataset\) return void importFile\(\)/);
		assert.match(ui("sw.js"), /"\/house-rules\.js", "\/house-rules-edit\.js"/);
	});
});
