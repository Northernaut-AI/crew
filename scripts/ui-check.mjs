// The panel in a real browser (#228): every screen at phone (390x844) and PC (1440x900) size, light and dark, against a scratch crew home
// with one fake job per state. Fails on a console error, an error banner (spawn EINVAL, Try again), sideways scroll of the page, and text cut
// off: a control whose words are wider than it, or a sheet or card whose content runs past its edge. Limit: text that an inner box with
// overflow: hidden cuts off on purpose (a clamped title) is not checked.
//   npm run test:ui                      -> exit 0 pass, 1 fail; skips (exit 0) when Playwright is not installed, unless CREW_UI_REQUIRED=1
//   npm run test:ui -- --shots <folder>  -> also saves a screenshot of each screen
// The panel token never leaves this process: the page gets it through localStorage, never a URL, and every printed line is redacted.
// No shell and no POSIX path: it runs on Windows too.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const require = createRequire(import.meta.url);
let chromium;
try {
	// require, not import: it also finds a Playwright installed outside this repo through NODE_PATH (CI installs it with --prefix).
	({ chromium } = require("playwright"));
} catch {
	const msg = "ui check: Playwright is not installed. Install it outside the repo (npm install --prefix <dir> playwright@1.63.0, as CI, then <dir>/node_modules/.bin/playwright install chromium) and set NODE_PATH=<dir>/node_modules.";
	if (process.env.CREW_UI_REQUIRED === "1") {
		console.error(`${msg} CREW_UI_REQUIRED=1, so this fails.`);
		process.exit(1);
	}
	console.log(`${msg} Skipped.`);
	process.exit(0);
}

const shotsAt = process.argv.indexOf("--shots");
const shots = shotsAt > 0 ? resolve(process.argv[shotsAt + 1] ?? "") : undefined;
if (shots) mkdirSync(shots, { recursive: true });

// A scratch home for crew, Pi, gh and Claude Code: no real setting, login or credential is read (gh reads GH_CONFIG_DIR, else %APPDATA% on
// Windows or XDG_CONFIG_HOME, not HOME). Your CREW_* variables (CREW_PI, CREW_ENGINE, CREW_CLAUDE...) are dropped too.
const tmp = mkdtempSync(join(tmpdir(), "crew-ui-check-"));
const home = join(tmp, "crew");
const repo = join(tmp, "repo");
for (const d of [join(home, "jobs"), repo, join(tmp, "user"), join(tmp, "pi-agent")]) mkdirSync(d, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("CREW_") && k !== "CREW_UI_REQUIRED") delete process.env[k];
const user = join(tmp, "user");
Object.assign(process.env, { GH_CONFIG_DIR: join(user, "gh"), XDG_CONFIG_HOME: join(user, "config"), APPDATA: join(user, "appdata"), LOCALAPPDATA: join(user, "localappdata"), CLAUDE_CONFIG_DIR: join(user, "claude") });
Object.assign(process.env, { CREW_HOME: home, HOME: join(tmp, "user"), USERPROFILE: join(tmp, "user"), PI_CODING_AGENT_DIR: join(tmp, "pi-agent") });
for (const k of ["TYPESAFE_API_KEY", "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "CREW_PI", "CREW_ENGINE"]) delete process.env[k];

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const PLAN = "## Plan\n\n1. Read `src/auth/login.ts` and find where the session cookie is set.\n2. Add `SameSite=Lax` and `Secure` to the cookie options.\n3. Add a test in `tests/login.test.ts`.\n4. Run `npm test`.\n\n**Risk:** low.";
const REVIEW = "VERDICT: APPROVE\n\nThe change sets both cookie flags, and the new test fails without it.";
const step = (role, min, extra = {}) => ({ role, round: 1, sessionId: "s", model: "anthropic/claude-opus-5-5", status: "done", startedAt: ago(min), endedAt: ago(min - 3), cost: 0.4, ...extra });
const CMD = "curl -sS https://registry.npmjs.org/left-pad";
const JOBS = {
	plan: ["j202611091001aaaa", "Add SameSite and Secure flags to the session cookie\n\nThe login cookie has no SameSite flag.", "awaiting_plan_approval", [step("planner", 20, { output: PLAN })], {}],
	run: ["j202611091002bbbb", "Fix flaky retry test in the HTTP client", "working", [step("planner", 40, { output: PLAN }), { ...step("worker", 10, { status: "running", cost: 0 }), endedAt: undefined }], {}],
	park: ["j202611091003cccc", "Update the dependency check script", "needs_human", [step("planner", 60, { output: PLAN }), step("worker", 30, { output: "I need to read the registry." })], { pendingCommands: [{ command: CMD, reason: "Unchecked command", role: "worker", round: 1 }], resumeFrom: "working" }],
	push: ["j202611091004dddd", "Add dark mode toggle to the settings page", "awaiting_push_approval", [step("planner", 120, { output: PLAN }), step("worker", 100, { output: "Done." }), step("reviewer", 60, { output: REVIEW })], { verdict: "APPROVE" }],
	fail: ["j202611091005eeee", "Migrate config loader to YAML", "failed", [step("planner", 200, { output: PLAN }), step("worker", 180, { status: "failed", error: "Provider error: 529 overloaded" })], { resumeFrom: "working" }],
	done: ["j202611091006ffff", "Fix typo in README", "done", [step("planner", 300, { output: PLAN }), step("worker", 290, { headBefore: "abc1234" }), step("reviewer", 280, { output: REVIEW })], { verdict: "APPROVE", prUrl: "https://github.com/example/demo/pull/12" }],
};
for (const [id, task, status, steps, extra] of Object.values(JOBS)) {
	const job = { id, task, repo, branch: `crew/${id}`, status, round: 1, steps, costTotal: steps.reduce((a, s) => a + s.cost, 0), costCap: 5, createdAt: ago(steps.length * 60), updatedAt: ago(1), engine: "pi", ...extra };
	writeFileSync(join(home, "jobs", `${id}.json`), JSON.stringify(job));
}

const { startPanel } = await import("../src/panel/server.ts");
const panel = await startPanel({ home, port: 0, piDir: join(tmp, "pi-agent"), piRepo: join(tmp, "no-northernaut-pi"), browseRoot: tmp });
const base = panel.url;
const redact = (s) => String(s).split(panel.token).join("<token>");

const SIZES = { phone: [390, 844], pc: [1440, 900] };
const { SECTIONS } = await import("../src/panel/ui/settings-sections.js");
// Settings is a list of sections, each its own page (S6); Tools holds Logs, Improve, System, Board auto-pick and Docs. #more is Tools' old address.
const SCREENS = ["jobs", ...Object.keys(JOBS).map((k) => `job/${JOBS[k][0]}`), "board", "settings", ...SECTIONS.map((s) => `settings/${s.id}`), "tools", "more", "logs", "improve", "system"];
/** Words that only an error shows: the error view (Try again), a spawn failure, a server error, no token. */
const ERROR_WORDS = /\bTry again\b|spawn E[A-Z]+|\bE(INVAL|NOENT|ACCES)\b|Cannot reach the panel|HTTP 5\d\d|Token missing or wrong|token required|is not defined|Cannot read propert/;
/** The one failed request the page expects: the branch list of a review-ready job whose folder has no origin. The page says so in its own words. */
const expected = (url) => /\/api\/jobs\/j\d{12}[a-z0-9]{4}\/branches$/.test(url ?? "");

const problems = [];
let checked = 0;
const browser = await chromium.launch();
try {
	for (const scheme of ["light", "dark"]) {
		for (const [size, [width, height]] of Object.entries(SIZES)) {
			const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, reducedMotion: "reduce", deviceScaleFactor: 1 }); // no sheet animation: a check or a screenshot sees the sheet as it stays
			await ctx.addInitScript((t) => localStorage.setItem("crew.token", t), panel.token);
			const page = await ctx.newPage();
			let errors = [];
			page.on("pageerror", (e) => errors.push(`page error: ${e.message}`));
			page.on("console", (m) => m.type() === "error" && !expected(m.location().url) && errors.push(`console: ${m.text()}`));
			page.on("requestfailed", (r) => !/ERR_ABORTED/.test(r.failure()?.errorText ?? "") && errors.push(`request failed: ${r.url()} ${r.failure()?.errorText ?? ""}`));
			const settle = () => page.waitForFunction(() => !document.querySelector("#view[aria-busy]") && !/^Loading/.test(document.querySelector("#view")?.textContent?.trim() ?? ""), null, { timeout: 30_000 }).then(() => page.waitForTimeout(400));
			const check = async (name) => {
				const found = await page.evaluate((words) => {
					const el = document.documentElement;
					// No Pi in the scratch home, so Settings says why it lists no models, with the spawn error (fix round 1, I2): expected here.
					const text = document.body.innerText.replace(/pi --list-models gave no models \(exit -?\d+\): spawn pi ENOENT/g, "");
					const root = document.querySelector("dialog[open]") ?? document;
					const seen = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
					const what = (e) => `${e.tagName.toLowerCase()}${e.className ? `.${String(e.className).trim().split(/\s+/).join(".")}` : ""} "${(e.textContent ?? "").trim().slice(0, 30)}"`;
					// Cut text (M7): words wider than their control, or a sheet or card whose content runs past its edge. Screen-reader-only text (1 px) is not.
					const cut = [...root.querySelectorAll("button, a.btn, label, .chip, .sheet-body, .card, .next, .action-bar")].filter((e) => seen(e) && e.clientWidth > 1 && e.scrollWidth > e.clientWidth + 1).map(what);
					return { cut, sideways: el.scrollWidth > el.clientWidth ? `${el.scrollWidth} px wide in ${el.clientWidth} px` : "", error: new RegExp(words).exec(text)?.[0] ?? "", retry: !!document.querySelector("[data-retry]") };
				}, ERROR_WORDS.source);
				const label = `${name} (${size}, ${scheme})`;
				if (found.sideways) problems.push(`${label}: sideways scroll, ${found.sideways}`);
				for (const c of found.cut) problems.push(`${label}: text cut off in ${c}`);
				if (found.error || found.retry) problems.push(`${label}: error on screen: ${found.error || "Try again button"}`);
				for (const e of errors) problems.push(`${label}: ${e}`);
				errors = [];
				if (shots) await page.screenshot({ path: join(shots, `${name.replace(/[^\w-]+/g, "-")}-${size}-${scheme}.png`), fullPage: true });
				checked++;
			};
			/** Opens a screen and checks it. A screen that does not open is a problem too, and the next one is still checked. */
			const visit = async (name, open) => {
				try {
					await open();
				} catch (e) {
					problems.push(`${name} (${size}, ${scheme}): did not open: ${String(e.message).split("\n")[0]}`);
				}
				await check(name);
			};
			const go = async (hash) => {
				await page.evaluate((h) => (location.hash = h), hash);
				await settle();
			};
			await page.goto(`${base}/#jobs`);
			await settle();
			for (const s of SCREENS) await visit(s.startsWith("job/") ? `job-${Object.keys(JOBS).find((k) => s.endsWith(JOBS[k][0]))}` : s, () => go(s));
			// A section page shows its own title and no other section's; Models fails soft with no model list (#227: this scratch Pi has none).
			for (const { id } of SECTIONS) {
				await visit(`settings-${id}-only`, async () => {
					await go(`settings/${id}`);
					const shown = await page.evaluate(() => [...document.querySelectorAll("[id^=s-head-]")].filter((h) => h.offsetParent).map((h) => h.id));
					if (shown.join() !== `s-head-${id}`) throw new Error(`titles on screen: ${shown.join(", ") || "none"}`);
				});
			}
			await visit("settings-models-soft-fail", async () => {
				await go("settings/models");
				await page.getByText("Could not read models. Type a model name.").waitFor({ timeout: 5000 });
				await page.fill("#s-worker-model", "anthropic/claude-sonnet-5-5");
				if ((await page.inputValue("#s-worker-model")) !== "anthropic/claude-sonnet-5-5") throw new Error("the model field does not take a typed name");
			});
			await visit("tools-nav", async () => {
				await go("logs");
				const tools = await page.locator('[data-tab="tools"]').isVisible();
				if (tools !== (size === "pc")) throw new Error(`Tools in the nav: ${tools}, on a ${size}`);
				const current = await page.locator('.tabs [aria-current="page"]').getAttribute("data-tab");
				if (current !== (size === "pc" ? "tools" : "settings")) throw new Error(`marked: ${current}`);
			});
			await visit("tools-autopick-sheet", async () => {
				await go("tools");
				await page.locator("[data-board-auto]").click();
				await page.waitForSelector("dialog[open] [data-board]", { timeout: 10_000 });
			});
			await page.keyboard.press("Escape");
			// C1: Agent engine sits over the skips it changes. Here every role runs on anthropic/*, so Claude Code has its gate proof, and Pi
			// (the saved engine) has none: picking Claude Code turns both skips on, a line under the menu says so, and Save writes no skip.
			const settingsFile = join(home, "settings.json");
			await visit("settings-engine-skips", async () => {
				const { DEFAULTS } = await import("../src/config.ts");
				writeFileSync(settingsFile, JSON.stringify({ models: Object.fromEntries(Object.keys(DEFAULTS.models).map((r) => [r, "anthropic/claude-sonnet-5-5"])) }));
				try {
					await go("jobs");
					await go("settings/approvals");
					if (await page.isChecked("#s-skip-plan")) throw new Error("Pi has no proof here, so the skips start off");
					await page.selectOption("#s-engine", "claude");
					const line = page.locator("#s-engine-skips");
					await line.waitFor({ state: "visible", timeout: 5000 });
					if (!/plan approval skipped, push approval skipped/.test(await line.textContent())) throw new Error(`the line under the engine says: ${await line.textContent()}`);
					if (!(await page.isChecked("#s-skip-plan")) || !(await page.isChecked("#s-skip-push"))) throw new Error("the switches did not follow Claude Code's proof");
					await page.click("[data-save-settings]");
					await page.getByText("Changes saved.").waitFor({ timeout: 10_000 });
					const saved = JSON.parse(readFileSync(settingsFile, "utf8"));
					if (saved.engine !== "claude" || "skipPlanApproval" in saved || "skipPushApproval" in saved) throw new Error(`settings.json after the save: ${JSON.stringify({ ...saved, models: "..." })}`);
				} finally {
					rmSync(settingsFile, { force: true });
				}
			});
			// I1 and I2: a change you did not save is marked, named next to Save changes, and kept through a data change and a section change.
			const doneFile = join(home, "jobs", `${JOBS.done[0]}.json`);
			const doneJob = readFileSync(doneFile, "utf8");
			await visit("settings-unsaved-kept", async () => {
				await go("jobs");
				await go("settings/spend");
				await page.fill("#s-spend-cap", "7");
				writeFileSync(doneFile, JSON.stringify({ ...JSON.parse(doneJob), costTotal: 3.3 })); // the spend changes: the panel gets a change event
				await page.waitForTimeout(1500);
				await go("settings/approvals");
				const also = page.locator("#s-also");
				await also.waitFor({ state: "visible", timeout: 5000 });
				if (!/Also saves: Spending cap/.test(await also.textContent())) throw new Error(`next to Save changes: ${await also.textContent()}`);
				await go("settings");
				await page.locator('[data-unsaved="spend"]').waitFor({ state: "visible", timeout: 5000 });
				await go("settings/spend");
				const cap = await page.inputValue("#s-spend-cap");
				if (cap !== "7") throw new Error(`the cap you typed is gone: "${cap}"`);
			});
			writeFileSync(doneFile, doneJob);
			await visit("settings-error-goes-to-field", async () => {
				await go("jobs");
				await go("settings/answers");
				await page.fill("#s-summary", "5000");
				await go("settings/issues");
				await page.click("[data-save-settings]");
				await page.waitForFunction(() => location.hash === "#settings/answers" && document.activeElement?.id === "s-summary", null, { timeout: 10_000 });
				if (!/whole number of minutes/.test(await page.locator("#s-error").textContent())) throw new Error("no reason under Save changes");
				if (existsSync(settingsFile)) throw new Error("a refused save wrote settings.json");
			});
			await go("jobs");
			// The sheets: New job and the plan's Approve, the ones a person opens most; Run benchmark with its estimate; Clear finished.
			await visit("new-job", async () => {
				await go("jobs");
				await page.locator("[data-new-job]").first().click();
				await page.waitForSelector("dialog[open] #nj-task", { timeout: 10_000 });
			});
			await page.keyboard.press("Escape");
			await visit("approve-sheet", async () => {
				await go(`job/${JOBS.plan[0]}`);
				await page.locator('[data-confirm="approve"]').first().click();
				await page.waitForSelector("dialog[open] [data-do]", { timeout: 10_000 });
			});
			await page.keyboard.press("Escape");
			await visit("bench-sheet", async () => {
				await go("system");
				await page.locator("[data-bench]").click();
				await page.waitForSelector("dialog[open] [data-bench-jobs]", { timeout: 10_000 });
			});
			await page.keyboard.press("Escape");
			await visit("clear-finished-sheet", async () => {
				await go("jobs");
				await page.locator("[data-clear-finished]").first().click();
				await page.waitForSelector("dialog[open] [data-archive-now]", { timeout: 10_000 });
			});
			await page.keyboard.press("Escape");
			await visit("docs", async () => {
				await page.goto(`${base}/docs`);
				await page.waitForSelector("#doc h1", { timeout: 30_000 });
			});
			await ctx.close();
		}
	}
} finally {
	await browser.close();
	await panel.close();
	try {
		rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
	} catch (e) {
		console.error(`ui check: could not remove the scratch folder ${tmp}: ${e.message}`);
	}
}

if (problems.length) {
	console.error(`ui check: ${problems.length} problem${problems.length === 1 ? "" : "s"} in ${checked} screens:`);
	for (const p of problems) console.error(`- ${redact(p)}`);
	process.exit(1);
}
console.log(`ui check: ${checked} screens, no console error, error banner, sideways scroll or cut text.${shots ? ` Screenshots in ${shots}.` : ""}`);
