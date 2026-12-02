// The panel in a real browser (#228): every screen at phone (390x844) and PC (1440x900) size, light and dark, against a scratch crew home
// with one fake job per state. Fails on a console error, an error banner (spawn EINVAL, Try again), sideways scroll of the page, and text cut
// off: a control whose words are wider than it, or a sheet or card whose content runs past its edge. Limit: text that an inner box with
// overflow: hidden cuts off on purpose (a clamped title) is not checked. Job threads: each job's thread, its decision card, the composer,
// the Options sheet and the details drawer; a target under 44 px; a header and note field that take more than half a phone screen; a note
// that does not reach the answer's sheet; job text that becomes an element. Settings: a change not saved is asked about before you leave, and
// kept through a redraw. The composer keeps its element when the thread pane comes or goes. Pick for (#381) on Settings, the job sheets and
// the thread: what each one shows and sends, with the request caught before it reaches crew. Every screen again at 200% text (WCAG 1.4.4).
//   npm run test:ui                      -> exit 0 pass, 1 fail; skips (exit 0) when Playwright is not installed, unless CREW_UI_REQUIRED=1
//   npm run test:ui -- --shots <folder>  -> also saves a screenshot of each screen
// The panel token never leaves this process: the page gets it through localStorage, never a URL, and every printed line is redacted.
// No shell and no POSIX path: it runs on Windows too.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
const repoGh = join(tmp, "repo-gh"); // the folder of the jobs with a PR: the fake GitHub below answers for it only
for (const d of [join(home, "jobs"), repo, repoGh, join(tmp, "user"), join(tmp, "pi-agent")]) mkdirSync(d, { recursive: true });
for (const k of Object.keys(process.env)) if (k.startsWith("CREW_") && k !== "CREW_UI_REQUIRED") delete process.env[k];
const user = join(tmp, "user");
Object.assign(process.env, { GH_CONFIG_DIR: join(user, "gh"), XDG_CONFIG_HOME: join(user, "config"), APPDATA: join(user, "appdata"), LOCALAPPDATA: join(user, "localappdata"), CLAUDE_CONFIG_DIR: join(user, "claude") });
Object.assign(process.env, { CREW_HOME: home, HOME: join(tmp, "user"), USERPROFILE: join(tmp, "user"), PI_CODING_AGENT_DIR: join(tmp, "pi-agent") });
for (const k of ["TYPESAFE_API_KEY", "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "CREW_PI", "CREW_ENGINE"]) delete process.env[k];
process.env.CREW_PI = join(tmp, "no-pi"); // no Pi, also on a machine with one on PATH: Settings, Models shows its soft fail and text fields (#227)

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const PLAN = "## Plan\n\n1. Read `src/auth/login.ts` and find where the session cookie is set.\n2. Add `SameSite=Lax` and `Secure` to the cookie options.\n3. Add a test in `tests/login.test.ts`.\n4. Run `npm test`.\n\n**Risk:** low.";
const REVIEW = "VERDICT: APPROVE\n\nThe change sets both cookie flags, and the new test fails without it.";
const step = (role, min, extra = {}) => ({ role, round: 1, sessionId: "s", model: "anthropic/claude-opus-5-5", status: "done", startedAt: ago(min), endedAt: ago(min - 3), cost: 0.4, ...extra });
const CMD = "curl -sS https://registry.npmjs.org/left-pad";
const sha = (c) => c.repeat(40);
const GREEN = sha("a"), RED = sha("b");
// #381: the plan job is one the model picker picks for, on Moderate: its picker step saved the mode line (modelWhy) and the picks.
const PICKS = "```crew-picks\n" + JSON.stringify({ planner: { model: "anthropic/claude-opus-5-5", why: "The change touches the login cookie." } }) + "\n```";
const JOBS = {
	plan: ["j202611091001aaaa", "Add SameSite and Secure flags to the session cookie\n\nThe login cookie has no SameSite flag.", "awaiting_plan_approval", [step("picker", 24, { output: PICKS, cost: 0.02, modelWhy: "mode: moderate (ADR 0037)" }), step("planner", 20, { output: PLAN })], { pickMode: "moderate" }],
	run: ["j202611091002bbbb", "Fix flaky retry test in the HTTP client", "working", [step("planner", 40, { output: PLAN }), { ...step("worker", 10, { status: "running", cost: 0 }), endedAt: undefined }], {}],
	park: ["j202611091003cccc", "Update the dependency check script", "needs_human", [step("planner", 60, { output: PLAN }), step("worker", 30, { output: "I need to read the registry." })], { pendingCommands: [{ command: CMD, reason: "Unchecked command", role: "worker", round: 1 }], resumeFrom: "working", events: [{ time: ago(57), kind: "stop", cause: "plan" }, { time: ago(55), kind: "person", cause: "plan", act: "approve" }, { time: ago(32), kind: "stop", cause: "park" }], answers: [{ kind: "precedent", round: 1, time: ago(40), text: "Allowed `npm test` (your answer of Nov 6)." }] }],
	push: ["j202611091004dddd", "Add dark mode toggle to the settings page", "awaiting_push_approval", [step("planner", 120, { output: PLAN }), step("worker", 100, { output: "Done." }), step("reviewer", 60, { output: REVIEW })], { verdict: "APPROVE" }],
	fail: ["j202611091005eeee", "Migrate config loader to YAML", "failed", [step("planner", 200, { output: PLAN }), step("worker", 180, { status: "failed", error: "Provider error: 529 overloaded" })], { resumeFrom: "working" }],
	done: ["j202611091006ffff", "Fix typo in README", "done", [step("planner", 300, { output: PLAN }), step("worker", 290, { headBefore: "abc1234" }), step("reviewer", 280, { output: REVIEW })], { repo: repoGh, reviewedSha: GREEN, verdict: "APPROVE", sandboxCfg: { image: "node:24-bookworm-slim", network: "none" }, prUrl: "https://github.com/example/demo/pull/12", findings: [{ kind: "bug", title: "The retry count is read twice", where: "src/http.ts:40", impact: "One retry too many.", fix: "Read it once." }] }],
	// #268: the PR of the job above is open and green; this one has a failing check; this one is merged (auto merge says so).
	red: ["j202611091011aaaa", "Retry the upload when the network drops", "done", [step("planner", 150, { output: PLAN }), step("worker", 140), step("reviewer", 130, { output: REVIEW })], { repo: repoGh, reviewedSha: RED, verdict: "APPROVE", prUrl: "https://github.com/example/demo/pull/13" }],
	merged: ["j202611091012bbbb", "Rename the config loader", "done", [step("planner", 250, { output: PLAN }), step("worker", 240), step("reviewer", 230, { output: REVIEW })], { repo: repoGh, verdict: "APPROVE", prUrl: "https://github.com/example/demo/pull/14", autoMerge: { phase: "end", since: ago(200), polls: 3, pr: 14, merged: { sha: sha("c") }, result: "merged PR #14 (squash) at the reviewed commit" } }],
	over: ["j202611091007aaaa", "Rewrite the cache layer", "over_budget", [step("planner", 90, { output: PLAN }), step("worker", 70, { cost: 4.8 })], { resumeFrom: "working" }],
	other: ["j202611091008bbbb", "Make the date parser strict", "needs_human", [step("planner", 80, { output: PLAN }), step("worker", 60), step("reviewer", 50, { output: "VERDICT: REQUEST CHANGES" })], { note: "The tests still fail after 3 fix rounds." }],
	// Job and model text with markup in every field the thread shows: none of it may become an element.
	xss: ["j202611091010dddd", `Fix <img src=x onerror="window.__xss=1"> in the header\n\n<img src=x onerror="window.__xss=2">`, "failed", [step("planner", 30, { output: `<img src=x onerror="window.__xss=3">`, model: "<b>m</b>" }), step("worker", 20, { status: "failed", error: `<img src=x onerror="window.__xss=4">` })], { branch: `<img src=x onerror="window.__xss=5">`, note: `<img src=x onerror="window.__xss=6">`, sandboxOff: `<img src=x onerror="window.__xss=8">`, answers: [{ kind: "auto", round: 1, time: ago(25), text: "`<img src=x onerror=\"window.__xss=7\">`" }], resumeFrom: "working" }],
	// #265: a job with a saved chat, its texts with markup: a question and an answer are text, never elements. Its answer holds markdown and a cost.
	chat: ["j202611091013cccc", "Explain the retry loop", "done", [step("planner", 330, { output: PLAN }), step("worker", 320), step("reviewer", 310, { output: REVIEW })], { verdict: "APPROVE", events: [{ time: ago(300), kind: "stop", cause: "verdict" }, { time: ago(5), kind: "chat", from: "person", text: `Where is <img src=x onerror="window.__xss=9"> set?` }, { time: ago(4), kind: "chat", from: "crew", text: `It is set in \`src/http.ts:40\`.\n\n- one\n- two\n\n<img src=x onerror="window.__xss=10">`, cost: 0.03, model: "<b>m</b>" }] }],
	cancel: ["j202611091009cccc", "Try a second logger", "cancelled", [step("planner", 400, { output: PLAN })], { events: [{ time: ago(396), kind: "stop", cause: "plan" }, { time: ago(390), kind: "person", cause: "plan", act: "reject" }] }],
};
for (const [id, task, status, steps, extra] of Object.values(JOBS)) {
	const job = { id, task, repo, branch: `crew/${id}`, status, round: 1, steps, costTotal: steps.reduce((a, s) => a + s.cost, 0), costCap: 5, createdAt: ago(steps.length * 60), updatedAt: ago(1), engine: "pi", ...extra };
	writeFileSync(join(home, "jobs", `${id}.json`), JSON.stringify(job));
}
// A paused list run in repoGh: the Board shows a yellow status button, not a strip of cards over the columns, and the button opens the runs.
mkdirSync(join(home, "lists"));
const LIST_ENTRY = (number, extra = {}) => ({ number, title: `Issue ${number}`, body: "", fixes: 0, ...extra });
writeFileSync(join(home, "lists", "l202611091200abcd.json"), JSON.stringify({ id: "l202611091200abcd", repo: repoGh, status: "paused", note: "PR #13 has a failing check.", index: 1, issues: [LIST_ENTRY(10, { outcome: "merged", pr: 12 }), LIST_ENTRY(11, { pr: 13 }), LIST_ENTRY(15)], createdAt: ago(30), updatedAt: ago(2) }));

const { startPanel } = await import("../src/panel/server.ts");
const { realExec } = await import("../src/panel/health.ts");
const { appendChat } = await import("../src/chat-store.ts");
// GitHub for the folder repoGh: origin example/demo with two open PRs (12 green, 13 with a failing check; 14 is merged, so not listed). Nothing else is faked.
const ghPr = (n, head, rollup, extra = {}) => ({ number: n, title: `PR ${n}`, author: { login: "me" }, isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "", headRefName: `crew/pr-${n}`, headRefOid: head, baseRefName: "main", isCrossRepository: false, url: `https://github.com/example/demo/pull/${n}`, statusCheckRollup: rollup, latestReviews: [], labels: [], ...extra });
const check = (conclusion) => [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion }];
const OPEN_PRS = [ghPr(12, GREEN, check("SUCCESS")), ghPr(13, RED, check("FAILURE"), { mergeStateStatus: "UNSTABLE" })];
const FAKE_GH = { issues: { data: { viewer: { login: "me" }, repository: { issues: { totalCount: 0, nodes: [] } } } }, prs: OPEN_PRS, repo: { squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: true, viewerPermission: "WRITE" } };
// #381: one open issue, in the fake's answer only while the Board's job sheets are checked.
const ISSUE = { number: 21, authorAssociation: "OWNER", title: "Retry the upload at most three times", body: "The upload retries forever.", url: "https://github.com/example/demo/issues/21", updatedAt: ago(90), labels: { nodes: [] }, assignees: { nodes: [] }, blockedBy: { nodes: [] } };
const ONE_ISSUE = { data: { viewer: { login: "me" }, repository: { issues: { totalCount: 1, nodes: [ISSUE] } } } };
const fakeGh = (cmd, args) => {
	if (cmd === "git" && args[1] === repoGh && args.includes("remote.origin.url")) return { code: 0, out: "https://github.com/example/demo.git\n" };
	if (cmd !== "gh") return undefined;
	const answer = args[0] === "api" && args.includes("owner=example") ? FAKE_GH.issues : args[0] === "pr" && args[1] === "list" && args.includes("example/demo") ? FAKE_GH.prs : args[0] === "repo" && args[1] === "view" && args.includes("example/demo") ? FAKE_GH.repo : undefined;
	return answer ? { code: 0, out: JSON.stringify(answer) } : undefined;
};
const panel = await startPanel({ exec: async (cmd, args, o) => fakeGh(cmd, args) ?? realExec(cmd, args, o), home, port: 0, piDir: join(tmp, "pi-agent"), piRepo: join(tmp, "no-northernaut-pi"), browseRoot: tmp });
const base = panel.url;
const redact = (s) => String(s).split(panel.token).join("<token>");
/** A request as JSON with its keys in order: two requests are the same whatever order the page wrote their keys in. */
const sorted = (v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

const SIZES = { phone: [390, 844], pc: [1440, 900] };
/** The suffix of the 200% text pass in a screen's name: `check()` leaves the word-break check out there (#405). */
const LARGE_PASS = " at 200%";
const { SECTIONS } = await import("../src/panel/ui/settings-sections.js");
// Settings is a list of sections, each its own page (S6), with the tools under them: Logs, Improve, System and Docs (#318). #tools and #more, old addresses, open Settings.
const SCREENS = ["jobs", ...Object.keys(JOBS).map((k) => `job/${JOBS[k][0]}`), "board", "settings", ...SECTIONS.map((s) => `settings/${s.id}`), "tools", "more", "logs", "improve", "system"];
/** Words that only an error shows: the error view (Try again), a spawn failure, a server error, no token. */
const ERROR_WORDS = /\bTry again\b|spawn E[A-Z]+|\bE(INVAL|NOENT|ACCES)\b|Cannot reach the panel|HTTP 5\d\d|Token missing or wrong|token required|is not defined|Cannot read propert/;
/** The one failed request the page expects: the branch list of a review-ready job whose folder has no origin. The page says so in its own words. */
let refusedSave = false; // the Rules visit saves a refused allowed command on purpose: the 400 is its proof
const expected = (url) => (refusedSave && /\/api\/settings$/.test(url ?? "")) || /\/api\/jobs\/j\d{12}[a-z0-9]{4}\/branches$/.test(url ?? "");

const problems = [];
let chatWritten = false;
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
				const found = await page.evaluate(([words, large]) => {
					const el = document.documentElement;
					// No Pi in the scratch home, so Settings says why it lists no models, with the spawn error (fix round 1, I2): expected here.
					const text = document.body.innerText.replace(/pi --list-models gave no models \(exit -?\d+\): spawn pi ENOENT/g, "");
					const root = document.querySelector("dialog[open]") ?? document;
					const seen = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
					const what = (e) => `${e.tagName.toLowerCase()}${e.className ? `.${String(e.className).trim().split(/\s+/).join(".")}` : ""} "${(e.textContent ?? "").trim().slice(0, 30)}"`;
					// Cut text (M7): words wider than their control, or a sheet or card whose content runs past its edge. Screen-reader-only text (1 px) is not.
					const cut = [...root.querySelectorAll("button, a.btn, label, .chip, .sheet-body, .card, .next, .action-bar")].filter((e) => seen(e) && e.clientWidth > 1 && e.scrollWidth > e.clientWidth + 1).map(what);
					// A label squeezed narrower than one of its words (#405, the Pick for of #397): the word breaks over lines, letter by letter at
					// worst, and never overflows, so `cut` cannot see it. A hyphen is a place a word may break ("git-ignored"), so each part counts
					// as a word. Text in a 1 px box (screen-reader-only) is left out. Not in the 200% pass: there a long word may be wider than a
					// phone's column (32 px text), and WCAG 1.4.4 lets it break; `cut` still checks that pass.
					const wordBreaks = (e) => {
						const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
						for (let n = walk.nextNode(); n; n = walk.nextNode()) {
							if ((n.parentElement?.getBoundingClientRect().width ?? 0) <= 1) continue;
							for (const m of n.data.matchAll(/[^\s-]+-?/g)) {
								const r = document.createRange();
								r.setStart(n, m.index);
								r.setEnd(n, m.index + m[0].length);
								if (r.getClientRects().length > 1) return m[0];
							}
						}
						return undefined;
					};
					const broken = large ? [] : [...root.querySelectorAll("label")].filter(seen).flatMap((e) => { // an inline label has no clientWidth, and its words break too
						const word = wordBreaks(e);
						return word === undefined ? [] : [`${what(e)} (the word "${word.slice(0, 30)}")`];
					});
					return { cut, broken, sideways: el.scrollWidth > el.clientWidth ? `${el.scrollWidth} px wide in ${el.clientWidth} px` : "", error: new RegExp(words).exec(text)?.[0] ?? "", retry: !!document.querySelector("[data-retry]"), markup: !!window.__xss || !!document.querySelector('img[src="x"]') };
				}, [ERROR_WORDS.source, name.includes(LARGE_PASS)]);
				const label = `${name} (${size}, ${scheme})`;
				if (found.sideways) problems.push(`${label}: sideways scroll, ${found.sideways}`);
				for (const c of found.cut) problems.push(`${label}: text cut off in ${c}`);
				for (const b of found.broken) problems.push(`${label}: a word breaks over lines in ${b}`);
				if (found.error || found.retry) problems.push(`${label}: error on screen: ${found.error || "Try again button"}`);
				if (found.markup) problems.push(`${label}: job text became markup (an img element, or its onerror ran)`);
				for (const e of errors) problems.push(`${label}: ${e}`);
				errors = [];
				// A thread, a sheet or the drawer as the person sees it; a sticky header in a full-page shot sits in the wrong place.
				if (shots) await page.screenshot({ path: join(shots, `${name.replace(/[^\w-]+/g, "-")}-${size}-${scheme}.png`), fullPage: !/^job-|sheet|drawer|composer/.test(name) });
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
			/** Buttons, fields and folds under 44 px high in `scope`. The chips are 36 px to the eye with a 44 px target (::after), and are left out. */
			const targets = async (name, scope) => {
				const small = await page.evaluate((sel) => [...document.querySelectorAll(`${sel} :is(button, select, textarea, input:not([type=hidden]), summary):not(.chip-btn, .switch)`)].filter((el) => el.checkVisibility() && el.getBoundingClientRect().height < 43.5).map((el) => `${el.tagName.toLowerCase()} "${(el.textContent || el.getAttribute("aria-label") || el.id).trim().slice(0, 30)}" ${Math.round(el.getBoundingClientRect().height)} px`), scope);
				for (const s of small) problems.push(`${name} (${size}, ${scheme}): target under 44 px: ${s}`);
			};
			/** A thread: messages, a card for what waits with its pin in the header, and room left to read on a phone. */
			const threadProblems = async (job, suffix = "") => {
				await page.waitForSelector(".thread .msgs .msg", { timeout: 10_000 });
				const t = await page.evaluate(() => ({
					msgs: document.querySelectorAll(".thread .msg").length,
					card: !!document.querySelector("#decide-title"),
					pin: !!document.querySelector(".thread-head .pinned"),
					pinOutside: !!document.querySelector(".pinned:not(.thread-head .pinned)"),
					chrome: [".thread-head", ".note-bar"].reduce((sum, sel) => { const e = document.querySelector(sel); return sum + (e && getComputedStyle(e).position === "sticky" ? e.getBoundingClientRect().height : 0); }, 0), // what stays on screen; a header that scrolls with the page takes none
				}));
				const label = `job-${job}${suffix} (${size}, ${scheme})`;
				if (t.msgs < 2) problems.push(`${label}: the thread shows ${t.msgs} message`);
				if (["plan", "park", "push", "fail", "over", "other", "run"].includes(job) && !(t.card && t.pin)) problems.push(`${label}: no decision card with its pin`);
				if (t.pinOutside) problems.push(`${label}: the pin is outside the header, over the messages`);
				if (size === "phone" && t.chrome > height / 2) problems.push(`${label}: the header and note field take ${Math.round(t.chrome)} px of ${height}`);
				await targets(`job-${job}${suffix}`, ".thread");
			};
			// A move off Settings with a change not saved asks first (#238): `go` answers Discard, as the steps that test the sheet use their own clicks.
			const go = async (hash) => {
				await page.evaluate(async (h) => {
					const want = `#${h.replace(/^#/, "")}`;
					if (location.hash === want) return;
					const changed = new Promise((r) => addEventListener("hashchange", r, { once: true })); // after the panel's own listener: the sheet is open by now
					location.hash = want;
					await changed;
					document.querySelector("dialog[open] [data-leave=discard]")?.click();
				}, hash);
				await settle();
			};
			/**
			 * The one request that `act` sends to /api/actions (#381). It never reaches crew: the page gets a run that has ended, and the
			 * run's output sheet says "(fake run)". `follow`: the page opens that sheet; wait for it, so that no poll of the fake run goes to crew.
			 */
			const sentBy = async (act, follow = true) => {
				const sent = [];
				let answered = false;
				await page.route("**/api/actions", async (route) => {
					sent.push(route.request().postDataJSON());
					await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ run: { id: "rfakepick000001", action: sent.at(-1).action } }) });
					answered = true;
				});
				await page.route("**/api/runs/rfakepick000001", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ run: { endedAt: new Date().toISOString(), exitCode: 0 }, log: "(fake run)" }) }));
				try {
					await act();
					for (let i = 0; i < 100 && !answered; i++) await page.waitForTimeout(100);
					if (sent.length !== 1) throw new Error(`${sent.length} requests went to /api/actions, not 1`);
					if (follow) await page.waitForFunction(() => document.querySelector("#run-out")?.textContent.includes("(fake run)"), null, { timeout: 10_000 });
				} finally {
					await page.unroute("**/api/actions");
					await page.unroute("**/api/runs/rfakepick000001");
				}
				return sent[0];
			};
			/** A job sheet's Pick for starts on Default (Settings), which sends no mode (#381). Its label names the mode Settings has now, when
			 * one is set: "Default (Settings): The best" (`pickModeSelect`, src/panel/ui/pick-mode.js; #431). */
			const startsOnDefault = async (sel, where) => {
				const [first, value] = [await page.locator(`${sel} option`).first().textContent(), await page.locator(sel).inputValue()];
				if (!/^Default \(Settings\)(: .+)?$/.test(first ?? "") || value !== "") throw new Error(`${where}: Pick for starts on ${JSON.stringify(value)} and its first choice is ${JSON.stringify(first)}, not "Default (Settings)"`);
			};
			/** A Pick for label stays on one line, is not narrower than its text, and its select stays inside the sheet (#397: the select took the
			 * whole row and the label broke into one letter a line). `check()` sees a word that breaks in any label since #405; this keeps the select's edge. */
			const pickLabelProblems = async (where, id) => {
				const m = await page.evaluate((id) => {
					const label = document.querySelector(`dialog[open] label[for="${id}"]`);
					const select = document.getElementById(id);
					const dialog = label?.closest("dialog");
					if (!label || !select || !dialog) return undefined;
					const text = document.createRange();
					text.selectNodeContents(label);
					return { lines: text.getClientRects().length, text: text.getBoundingClientRect().width, label: label.getBoundingClientRect().width, selectRight: select.getBoundingClientRect().right, dialogRight: dialog.getBoundingClientRect().right };
				}, id);
				if (!m) throw new Error(`${where}: no label for #${id} in the open sheet`);
				const found = [];
				if (m.lines !== 1) found.push(`its label breaks into ${m.lines} lines`);
				if (m.label + 0.5 < m.text) found.push(`its label is ${m.label.toFixed(1)} px wide and its text ${m.text.toFixed(1)} px`);
				if (m.selectRight > m.dialogRight + 0.5) found.push(`its select ends at ${m.selectRight.toFixed(1)} px, past the sheet's edge at ${m.dialogRight.toFixed(1)} px`);
				if (found.length) throw new Error(`${where}: Pick for (#${id}) at ${page.viewportSize()?.width} px: ${found.join("; ")}`);
			};
			/** Every screen, with its checks. `suffix` names the pass in a problem (the 200% pass). */
			const sweep = async (suffix = "") => {
				for (const s of SCREENS) {
					const job = s.startsWith("job/") ? Object.keys(JOBS).find((k) => s.endsWith(JOBS[k][0])) : undefined;
					await visit(`${job ? `job-${job}` : s}${suffix}`, async () => {
						await go(s);
						if (job) await threadProblems(job, suffix);
					});
				}
			};
			await page.goto(`${base}/#jobs`);
			await settle();
			await sweep();
			// A section page shows its own title and no other section's; Models fails soft with no model list (#227: this scratch Pi has none).
			for (const { id } of SECTIONS) {
				await visit(`settings-${id}-only`, async () => {
					await go(`settings/${id}`);
					const shown = await page.evaluate(() => [...document.querySelectorAll("[id^=s-head-]")].filter((h) => h.offsetParent).map((h) => h.id));
					if (shown.join() !== `s-head-${id}`) throw new Error(`titles on screen: ${shown.join(", ") || "none"}`);
				});
			}
			// #318: a setting's help waits behind its info button (a hover on a PC, a tap on a phone) and Escape closes it; a risk line stays on the page.
			await visit("settings-info-button", async () => {
				await go("settings/approvals");
				const help = page.locator("#s-skip-plan-off");
				if (await help.isVisible()) throw new Error("the help shows before you ask");
				const btn = page.locator(".setting", { has: page.locator("#s-skip-plan") }).locator(".info-btn");
				await (size === "pc" ? btn.hover() : btn.click());
				await help.waitFor({ timeout: 5000 });
				if ((await btn.getAttribute("aria-expanded")) !== "true") throw new Error("the open button does not say aria-expanded=true");
				await page.keyboard.press("Escape");
				await help.waitFor({ state: "hidden", timeout: 5000 });
				if (!(await page.locator("#s-merge-on").isVisible()) || (await page.locator(".info-pop #s-merge-on").count())) throw new Error("the Merge my PRs risk line is not on the page");
				// The side list marks the open section on a wide screen, and Save changes is on screen without a scroll.
				if (size === "pc" && (await page.locator('.set-nav a[aria-current="page"]').getAttribute("data-sec")) !== "approvals") throw new Error("the side list does not mark Approvals and merge");
				const save = await page.locator("[data-save-settings]").boundingBox();
				if (!save || save.y < 0 || save.y + save.height > height) throw new Error("Save changes is not on screen");
			});
			// #319: the keyboard opens a tip with Enter and with Space, Escape closes it, and the focus stays on the button. An on switch's knob
			// is not white in dark, where white on the light blue is 2:1.
			await visit("info-button-keyboard", async () => {
				await go("settings/approvals");
				const btn = page.locator(".setting", { has: page.locator("#s-skip-plan") }).locator(".info-btn");
				const help = page.locator("#s-skip-plan-off");
				for (const key of ["Enter", "Space"]) {
					await btn.focus();
					await page.keyboard.press(key);
					await help.waitFor({ timeout: 5000 });
					await page.keyboard.press("Escape");
					await help.waitFor({ state: "hidden", timeout: 5000 });
					if (!(await btn.evaluate((b) => b === document.activeElement))) throw new Error(`after ${key} and Escape the focus is not on the info button`);
				}
				const knob = await page.evaluate(() => {
					const on = document.querySelector(".switch:checked");
					return on && getComputedStyle(on, "::before").backgroundColor;
				});
				if (!knob) throw new Error("no switch is on to check its knob");
				if (scheme === "dark" && knob === "rgb(255, 255, 255)") throw new Error("an on switch's knob is white in dark");
			});
			// #319: on a wide screen Settings never shows its list page beside the side list: not for a section it does not know, and not
			// after the window is made wide on the list.
			if (size === "pc") {
				await visit("settings-wide-no-list-page", async () => {
					const onFirst = async (how) => {
						await page.waitForFunction(() => document.querySelector("#view")?.dataset.sec === "approvals", null, { timeout: 10_000 }).catch(() => {
							throw new Error(`${how}: the first section did not open`);
						});
						if (await page.locator('[data-part="home"]').isVisible()) throw new Error(`${how}: the list page shows beside the side list`);
					};
					await go("settings/nope");
					await onFirst("an unknown section");
					await page.setViewportSize({ width: 390, height: 844 });
					await go("jobs");
					await go("settings");
					await page.locator('[data-part="home"]').waitFor({ timeout: 10_000 }); // a phone shows the list
					await page.setViewportSize({ width, height });
					await onFirst("a window made wide");
				});
			}
			await visit("settings-models-soft-fail", async () => {
				await go("settings/models");
				await page.getByText("Could not read models. Type a model name.").waitFor({ timeout: 5000 });
				await page.fill("#s-worker-model", "anthropic/claude-sonnet-5-5");
				if ((await page.inputValue("#s-worker-model")) !== "anthropic/claude-sonnet-5-5") throw new Error("the model field does not take a typed name");
			});
			// #278, #273: the Rules page lists the gate's rules locked, warns when the list mode is chosen, and refuses a bad allowed command with its reason.
			await visit("settings-rules", async () => {
				// #323: Who is asked lives on Approvals and merge; the gate's rows and the allowed commands stay on Rules.
				await go("settings/approvals");
				await page.locator("#s-approvals").waitFor({ timeout: 5000 });
				if (!(await page.locator("#s-approvals-warn").isHidden())) throw new Error("the list-mode warning shows with Ask me as usual");
				await page.selectOption("#s-approvals", "list");
				await page.locator("#s-approvals-warn").waitFor({ state: "visible", timeout: 5000 });
				await page.selectOption("#s-approvals", "ask");
				await go("settings/rules");
				await page.locator("#s-allowed").waitFor({ timeout: 5000 });
				await page.locator("details.more summary", { hasText: "Gate, locked" }).click();
				const locked = await page.locator('[data-rule^="dangerous:"]').first().innerText();
				if (!locked.includes("Locked")) throw new Error(`a gate row is not shown locked: ${locked}`);
				await page.fill("#s-allowed", "echo $HOME");
				refusedSave = true;
				await page.click("[data-save-settings]");
				await page.getByText("variable", { exact: false }).first().waitFor({ timeout: 10_000 });
				await page.evaluate(() => new Promise((r) => setTimeout(r, 100))); // one more round trip: the 400's console event can arrive after the error text is drawn
				refusedSave = false;
				await page.fill("#s-allowed", "");
				// ADR 0008 phase 3: the compound-commands switch is off by default, shows its risk line, and a save keeps it.
				if (await page.locator("#s-gate-list").isChecked()) throw new Error("gateList is on by default");
				const risk = await page.locator("#s-gate-list-risk").innerText();
				if (!risk.startsWith("Compound commands whose every part is read-only or on the gate's allow list run without asking. A part may also be one of your exact allowed commands")) throw new Error(`the gateList risk line reads: ${risk}`);
				for (const on of [true, false]) {
					await page.locator("#s-gate-list").setChecked(on);
					await page.click("[data-save-settings]");
					await page.locator(`#s-gate-list[data-initial="${on ? 1 : 0}"]`).waitFor({ timeout: 10_000 });
					if ((await page.locator("#s-gate-list").isChecked()) !== on) throw new Error(`after the save the gateList switch is ${on ? "off" : "on"}`);
				}
			});
			// #318: a tool opens inside Settings: the nav marks Settings, and on a wide screen the side list stays and marks the tool.
			await visit("tools-in-settings", async () => {
				await go("logs");
				const tabs = await page.locator(".tabs button:visible").evaluateAll((b) => b.map((e) => e.dataset.tab).join());
				if (tabs !== "jobs,board,settings") throw new Error(`the nav: ${tabs}`);
				const current = await page.locator('.tabs [aria-current="page"]').getAttribute("data-tab");
				if (current !== "settings") throw new Error(`marked: ${current}`);
				if (size === "pc" && (await page.locator('.set-nav a[aria-current="page"]').getAttribute("data-sec")) !== "logs") throw new Error("the side list does not mark Logs");
				if (size === "phone" && !(await page.locator(".tool-page .back-link").isVisible())) throw new Error("no way back to Settings on a phone");
			});
			// A phone thread hides the header and the tab bar: its back arrow must bring back the list with Threads, Board and Settings.
			if (size === "phone") {
				await visit("thread-back-to-nav", async () => {
					await go(`job/${JOBS.plan[0]}`);
					if (await page.locator(".tabs").isVisible()) throw new Error("the tab bar shows over a phone thread");
					await page.locator(".th-back").click();
					await page.locator('.tabs [data-tab="settings"]').waitFor({ state: "visible", timeout: 5000 });
					const tabs = await page.locator(".tabs button:visible").evaluateAll((b) => b.map((e) => e.dataset.tab).join());
					if (tabs !== "jobs,board,settings") throw new Error(`tab bar after Back: ${tabs}`);
				});
			}
			// Auto-pick opens from the Board's folder (#318: no second way in from Settings). The page reads the Board's folder when it loads.
			await visit("board-autopick-sheet", async () => {
				await page.evaluate((r) => localStorage.setItem("crew.boardRepo", r), repoGh);
				await page.reload();
				await settle();
				await go("board");
				await page.locator("[data-board-auto]").click();
				await page.waitForSelector("dialog[open] [data-board]", { timeout: 10_000 });
			});
			await page.keyboard.press("Escape");
			await visit("board-list-status", async () => {
				if (await page.locator(".board > .list-runs").count()) throw new Error("the list runs sit in a strip over the Board's columns");
				const status = page.locator(".board-head [data-list-status]");
				if (!(await status.innerText()).includes("List run paused") || !(await status.locator(".dot.warn").count())) throw new Error("the list run button does not show a paused run with a yellow light");
				await status.click();
				await page.waitForSelector('dialog[open] [data-list-do="resume"]', { timeout: 10_000 });
			});
			await page.keyboard.press("Escape");
			// #381: Start job, Run a list and Auto-pick each have a Pick for that starts on Default (Settings). Their request has the mode
			// you choose, The best too, and no mode for Default (Settings), so crew uses the mode in Settings.
			const noIssues = FAKE_GH.issues;
			FAKE_GH.issues = ONE_ISSUE;
			const openSheet = async (button, select) => {
				await page.locator(button).click({ timeout: 10_000 });
				await page.waitForSelector(`dialog[open] ${select}`, { timeout: 10_000 });
			};
			const noneOr = (mode) => (mode ? { pickMode: mode } : {});
			try {
				await visit("board-start-issue-sheet", async () => {
					await page.locator("[data-board-refresh]").click(); // past the Board's 30 s cache, which has no issue
					await openSheet('[data-start-issue="21"]', "#si-pick-mode");
					await startsOnDefault("#si-pick-mode", "Start job");
					await pickLabelProblems("board-start-issue-sheet", "si-pick-mode");
					// #397: a narrow phone, and the width where the select first fits beside the text.
					try {
						for (const narrow of [360, 544]) {
							await page.setViewportSize({ width: narrow, height: 800 });
							await pickLabelProblems("board-start-issue-sheet", "si-pick-mode");
						}
					} finally {
						await page.setViewportSize({ width, height });
					}
				});
				await visit("board-start-issue-sends-mode", async () => {
					await page.selectOption("dialog[open] #si-pick-mode", "cost");
					const chosen = await sentBy(() => page.locator('dialog[open] [data-do-issue="21"]').click());
					await page.keyboard.press("Escape");
					await openSheet('[data-start-issue="21"]', "#si-pick-mode");
					const plain = await sentBy(() => page.locator('dialog[open] [data-do-issue="21"]').click());
					await page.keyboard.press("Escape");
					const want = (mode) => ({ action: "board", profile: "crew", repo: repoGh, issueNumber: 21, ...noneOr(mode) });
					if (!same(chosen, want("cost")) || !same(plain, want(""))) throw new Error(`Start job sent ${JSON.stringify(chosen)} on Cost effective and ${JSON.stringify(plain)} on Default (Settings)`);
				});
				await visit("board-list-sheet", async () => {
					await openSheet("[data-list-new]", "#list-pick-mode");
					await startsOnDefault("#list-pick-mode", "Run a list");
					await pickLabelProblems("board-list-sheet", "list-pick-mode");
				});
				await visit("board-list-sends-mode", async () => {
					const start = async () => {
						await page.locator("dialog[open] #lp-21").click();
						await page.locator("dialog[open] [data-list-start]:not([disabled])").waitFor({ timeout: 5000 });
						return sentBy(() => page.locator("dialog[open] [data-list-start]").click(), false);
					};
					await page.selectOption("dialog[open] #list-pick-mode", "moderate");
					const chosen = await start();
					await openSheet("[data-list-new]", "#list-pick-mode");
					const plain = await start();
					const want = (mode) => ({ action: "list", profile: "crew", repo: repoGh, issues: [21], seen: { 21: ISSUE.updatedAt }, ...noneOr(mode) });
					if (!same(chosen, want("moderate")) || !same(plain, want(""))) throw new Error(`Start the list sent ${JSON.stringify(chosen)} on Moderate and ${JSON.stringify(plain)} on Default (Settings)`);
				});
				await visit("board-autopick-mode", async () => {
					await openSheet("[data-board-auto]", "#b-pick-mode");
					await startsOnDefault("#b-pick-mode", "Auto-pick");
					await pickLabelProblems("board-autopick-mode", "b-pick-mode");
				});
				await visit("board-autopick-sends-mode", async () => {
					await page.selectOption("dialog[open] #b-pick-mode", "best");
					const chosen = await sentBy(() => page.locator('dialog[open] [data-board="dry"]').click());
					await page.keyboard.press("Escape");
					await openSheet("[data-board-auto]", "#b-pick-mode");
					const plain = await sentBy(() => page.locator('dialog[open] [data-board="dry"]').click());
					await page.keyboard.press("Escape");
					const want = (mode) => ({ action: "board", repo: repoGh, max: 2, dryRun: true, ...noneOr(mode) });
					if (!same(chosen, want("best")) || !same(plain, want(""))) throw new Error(`Dry run sent ${JSON.stringify(chosen)} on The best and ${JSON.stringify(plain)} on Default (Settings)`);
				});
			} finally {
				FAKE_GH.issues = noIssues;
			}
			// The Board reads GitHub again, so its cache does not keep the issue for the steps after these.
			await visit("board-issue-gone", async () => {
				await page.locator("[data-board-refresh]").click();
				await page.locator('[data-start-issue="21"]').waitFor({ state: "detached", timeout: 10_000 });
			});
			await page.evaluate(() => localStorage.removeItem("crew.boardRepo"));
			await page.reload();
			await settle();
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
			// #381: Pick for is in the picker's fold on Settings, Models: it shows only with the picker on, starts on The best with no mode
			// saved, and Save changes writes the mode you choose.
			await visit("settings-pick-mode", async () => {
				writeFileSync(settingsFile, JSON.stringify({ modelChoices: { worker: ["anthropic/claude-sonnet-5-5", "anthropic/claude-opus-5-5"] } }));
				try {
					await go("jobs");
					await go("settings/models");
					const select = page.locator("#s-pick-mode");
					await select.waitFor({ state: "visible", timeout: 5000 }); // a saved list turns the picker on
					if ((await select.inputValue()) !== "best") throw new Error(`with no pickMode saved, Pick for shows ${await select.inputValue()}`);
					await page.locator("#s-picker").setChecked(false);
					await select.waitFor({ state: "hidden", timeout: 5000 });
					await page.locator("#s-picker").setChecked(true);
					await select.waitFor({ state: "visible", timeout: 5000 });
					await page.selectOption("#s-pick-mode", "cost");
					await page.click("[data-save-settings]");
					await page.locator('#s-pick-mode[data-initial="cost"]').waitFor({ timeout: 10_000 }); // drawn again from the saved file
					const saved = JSON.parse(readFileSync(settingsFile, "utf8"));
					if (saved.pickMode !== "cost" || "modelPicker" in saved) throw new Error(`settings.json after the save: ${JSON.stringify(saved)}`);
				} finally {
					rmSync(settingsFile, { force: true });
				}
			});
			// #272: House rules. Save for all folders, Import copies ~/.claude/CLAUDE.md into the box and saves nothing, a folder's own set and its
			// Remove, and the effective view shows the repo's AGENTS.md as text: an <img> in it must not become an element (check() fails on one).
			await visit("settings-house-rules", async () => {
				const userClaude = join(user, ".claude");
				mkdirSync(userClaude, { recursive: true });
				writeFileSync(join(userClaude, "CLAUDE.md"), "Imported: write tests first.");
				writeFileSync(join(repo, "AGENTS.md"), `Repo rules <img src="x" onerror="window.__xss=1"> and <b>bold</b>`);
				const saved = () => (existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, "utf8")) : {});
				try {
					await go("jobs");
					await go("settings/house-rules");
					await page.fill("#hr-text", "Say why in commits.");
					if (!/^19 of 8000 characters$/.test((await page.locator("#hr-count").textContent()).trim())) throw new Error(`the count says: ${await page.locator("#hr-count").textContent()}`);
					await page.click("[data-hr-save]");
					await page.getByText("Saved for all folders.").waitFor({ timeout: 10_000 });
					if (saved().houseRules !== "Say why in commits.") throw new Error(`settings.json after the save: ${JSON.stringify(saved())}`);
					await page.waitForFunction(() => document.querySelector("#hr-text")?.value === "Say why in commits.", null, { timeout: 10_000 });
					await page.click("[data-hr-import]");
					await page.waitForFunction(() => document.querySelector("#hr-text")?.value === "Imported: write tests first.", null, { timeout: 10_000 });
					if (saved().houseRules !== "Say why in commits.") throw new Error("Import saved something");
					await page.selectOption("#s-scope", repo);
					await page.waitForFunction(() => document.querySelector("[data-hr-save]")?.textContent.includes("this folder only"), null, { timeout: 10_000 });
					await page.fill("#hr-text", "Folder: no commits to main.");
					await page.click("[data-hr-save]");
					await page.getByText("Saved for this folder only.").waitFor({ timeout: 10_000 });
					if (saved().repos?.[repo]?.houseRules !== "Folder: no commits to main.") throw new Error(`the folder's set: ${JSON.stringify(saved().repos)}`);
					await page.locator("#hr-effective summary").click();
					const view = await page.locator("#hr-effective").innerText();
					if (!view.includes("Folder: no commits to main.") || !view.includes("Repo rules <img src=\"x\"") || !view.includes("<b>bold</b>")) throw new Error(`the effective view shows: ${view.slice(0, 300)}`);
					await page.click("[data-hr-remove]");
					await page.getByText("Override removed.").waitFor({ timeout: 10_000 });
					if (saved().repos?.[repo]?.houseRules !== undefined) throw new Error("Remove the override left the folder's set");
					await page.selectOption("#s-scope", ""); // Applies to is kept in the page's state: the next steps start from All folders
					await page.waitForFunction(() => document.querySelector("[data-hr-save]")?.textContent.includes("all folders"), null, { timeout: 10_000 });
				} finally {
					rmSync(settingsFile, { force: true });
					rmSync(join(repo, "AGENTS.md"), { force: true });
					rmSync(join(userClaude, "CLAUDE.md"), { force: true });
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
				if (!/Also saves: Spending/.test(await also.textContent())) throw new Error(`next to Save changes: ${await also.textContent()}`);
				await go("settings");
				await page.locator('[data-unsaved="spend"]:visible').waitFor({ state: "visible", timeout: 5000 });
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
			// #238: leaving Settings with a change not saved asks first; each way out is a step. Stay keeps the page and the value, Discard goes on and drops it.
			const dirty = async (also = "settings/answers") => {
				await go("jobs");
				await go("settings/answers");
				await page.fill("#s-summary", "30");
				if (also !== "settings/answers") await go(also);
			};
			const leaveStep = (name, stay, leave, arrive) =>
				visit(name, async () => {
					await dirty(stay);
					const asked = async () => {
						await leave();
						await page.waitForSelector("dialog[open] [data-leave]", { timeout: 5000 });
						const text = (await page.locator("dialog[open]").innerText()).replace(/\s+/g, " ");
						if (!text.includes("You have unsaved changes in: Answers before asking. Save, discard or stay?")) throw new Error(`the sheet says: ${text}`);
					};
					await asked();
					await page.locator("dialog[open] [data-close]").click();
					const hash = await page.evaluate(() => location.hash);
					if (hash !== `#${stay}`) throw new Error(`Stay left the address at ${hash}`);
					if ((await page.inputValue("#s-summary")) !== "30") throw new Error("Stay lost the value");
					await asked();
					await page.locator("dialog[open] [data-leave=discard]").click();
					await page.waitForFunction((h) => location.hash === h, `#${arrive}`, { timeout: 5000 });
					await settle();
					await go("settings/answers");
					const value = await page.inputValue("#s-summary");
					if (value !== "60") throw new Error(`Discard kept the value: "${value}"`);
				});
			await leaveStep("settings-leave-tab-bar", "settings/answers", () => page.locator('.tabs [data-tab="jobs"]').click(), "jobs");
			// A tool row on a phone's list, its link in the side list on a wide screen (#318).
			await leaveStep("settings-leave-system-row", "settings", () => page.locator('a[href="#system"]:visible').click(), "system");
			await leaveStep("settings-leave-logs-row", "settings", () => page.locator('a[href="#logs"]:visible').click(), "logs");
			await leaveStep("settings-leave-hash-change", "settings/answers", () => page.evaluate(() => (location.hash = "#logs")), "logs");
			// #264, ADR 0034: your Tier 2 files count too, in the box on Approvals and merge; Discard drops them.
			await visit("settings-leave-tier2-paths", async () => {
				await go("jobs");
				await go("settings/approvals");
				await page.fill("#s-tier2-paths", "docs/");
				await page.locator('.tabs [data-tab="jobs"]').click();
				await page.waitForSelector("dialog[open] [data-leave]", { timeout: 5000 });
				const text = (await page.locator("dialog[open]").innerText()).replace(/\s+/g, " ");
				if (!text.includes("You have unsaved changes in: Approvals and merge. Save, discard or stay?")) throw new Error(`the sheet says: ${text}`);
				await page.locator("dialog[open] [data-leave=discard]").click();
				await page.waitForFunction(() => location.hash === "#jobs", null, { timeout: 5000 });
			});
			// #264: leaving through the tab bar leaves one history entry for the new place: Back is Settings, and one more Back is what came before it
			// (the browser keeps at most 50 entries, so the count of entries proves nothing here).
			await visit("settings-leave-history-tab-bar", async () => {
				await dirty();
				await page.locator('.tabs [data-tab="jobs"]').click();
				await page.waitForSelector("dialog[open] [data-leave=discard]", { timeout: 5000 });
				await page.locator("dialog[open] [data-leave=discard]").click();
				await page.waitForFunction(() => location.hash === "#jobs", null, { timeout: 5000 });
				await page.evaluate(() => history.back());
				await page.waitForFunction(() => location.hash === "#settings/answers", null, { timeout: 5000 });
				await settle();
				await page.evaluate(() => history.back());
				await page.waitForTimeout(500);
				const hash = await page.evaluate(() => location.hash);
				if (hash === "#settings/answers") throw new Error("a second Back is still on Settings: the move left an extra history entry");
			});
			await visit("settings-leave-history-back", async () => {
				await dirty();
				await page.evaluate(() => history.back());
				await page.waitForSelector("dialog[open] [data-leave=discard]", { timeout: 5000 });
				await page.locator("dialog[open] [data-leave=discard]").click();
				await settle();
				const left = await page.evaluate(() => location.hash);
				if (left === "#settings/answers") throw new Error("Back did not leave Settings");
				await page.evaluate(() => history.forward());
				await page.waitForFunction(() => location.hash === "#settings/answers", null, { timeout: 5000 }).catch(() => {
					throw new Error("Forward does not return to Settings: the move left an extra history entry");
				});
			});
			// #264: a reload or a closed tab asks only while something is not saved (the page's own beforeunload handler, as the browser would call it).
			await visit("settings-beforeunload", async () => {
				await go("jobs");
				await go("settings/answers");
				const asks = () => page.evaluate(() => {
					const ev = new Event("beforeunload", { cancelable: true });
					dispatchEvent(ev);
					return ev.defaultPrevented;
				});
				if (await asks()) throw new Error("the page asks before unload with nothing changed");
				await page.fill("#s-summary", "30");
				if (!(await asks())) throw new Error("the page does not ask before unload with a change not saved");
			});
			await visit("settings-leave-save", async () => {
				try {
					await dirty();
					await page.locator('.tabs [data-tab="jobs"]').click();
					await page.waitForSelector("dialog[open] [data-leave=save]", { timeout: 5000 });
					await page.locator("dialog[open] [data-leave=save]").click();
					await page.waitForFunction(() => location.hash === "#jobs", null, { timeout: 10_000 });
					if (JSON.parse(readFileSync(settingsFile, "utf8")).summaryMinutes !== 30) throw new Error("Save on the sheet did not write summaryMinutes");
				} finally {
					rmSync(settingsFile, { force: true });
				}
			});
			// #286, ADR 0034: Save on the sheet with a refused path stays on Settings with the reason, and the typed path is still there.
			await visit("settings-leave-save-refused-path", async () => {
				try {
					await go("jobs");
					await go("settings/approvals");
					await page.fill("#s-tier2-paths", "/abs");
					await page.locator('.tabs [data-tab="jobs"]').click();
					await page.waitForSelector("dialog[open] [data-leave=save]", { timeout: 5000 });
					refusedSave = true; // the refused path's 400 is this visit's proof
					await page.locator("dialog[open] [data-leave=save]").click();
					await page.waitForFunction(() => /must not start with/.test(document.querySelector("#s-error")?.textContent ?? ""), null, { timeout: 10_000 });
					await page.evaluate(() => new Promise((r) => setTimeout(r, 100))); // the 400's console event can arrive after the error text is drawn
					refusedSave = false;
					const after = await page.evaluate(() => ({ hash: location.hash, value: document.querySelector("#s-tier2-paths")?.value }));
					if (after.hash !== "#settings/approvals" || after.value !== "/abs") throw new Error(`after the refused save: ${JSON.stringify(after)}`);
					await page.fill("#s-tier2-paths", "");
				} finally {
					rmSync(settingsFile, { force: true });
				}
			});
			// #238: the actions that only redraw keep what you typed on the other sections. `redrawn` proves the page was drawn again (the old field is gone).
			const redrawn = (name, act) =>
				visit(name, async () => {
					await dirty();
					await page.evaluate(() => (window.__old = document.querySelector("#s-summary")));
					await act();
					await settle();
					const kept = await page.evaluate(() => ({ same: window.__old === document.querySelector("#s-summary"), value: document.querySelector("#s-summary").value, marked: !document.querySelector('.set-list [data-unsaved="answers"]').hidden }));
					if (kept.same) throw new Error("the page was not drawn again, so this step proves nothing");
					if (kept.value !== "30" || !kept.marked) throw new Error(`the unsaved summary after the redraw: "${kept.value}", marked ${kept.marked}`);
				});
			try {
				await redrawn("settings-keep-on-remove-and-put-back", async () => {
					await go("settings/approvals");
					await page.locator("#rm-apply summary").click(); // the list of paths is folded (ADR 0034)
					await page.locator("[data-rm-exclude]").first().click();
					await page.locator("dialog[open] [data-rm-exclude-confirm]").click();
					await page.locator("li.removed").first().waitFor({ state: "attached", timeout: 10_000 });
					if (!(await page.evaluate(() => document.querySelector("#rm-apply")?.open))) throw new Error("the list of paths closed after Remove");
					await page.evaluate(() => (window.__old = document.querySelector("#s-summary"))); // Remove drew the page again; Put back draws it again
					await page.locator("[data-rm-putback]").first().click();
					await page.waitForFunction(() => !document.querySelector("li.removed"), null, { timeout: 10_000 });
					if (!(await page.evaluate(() => document.querySelector("#rm-apply")?.open))) throw new Error("the list of paths closed after Put back");
				});
				writeFileSync(join(home, "decisions.jsonl"), `${JSON.stringify({ repo, command: "npm test", decision: "granted", by: "person", job: JOBS.park[0], time: ago(30) })}\n`);
				await redrawn("settings-keep-on-remove-answer", async () => {
					await go("settings/earlier");
					await page.locator("[data-remove-precedent]").first().click();
					await page.getByText("Removed. Crew asks you again next time.").waitFor({ timeout: 10_000 });
				});
				// #264: your Tier 2 files you changed come back after a redraw (here a removed answer), as an unsaved change.
				writeFileSync(join(home, "decisions.jsonl"), `${JSON.stringify({ repo, command: "npm test", decision: "granted", by: "person", job: JOBS.park[0], time: ago(30) })}\n`);
				await visit("settings-keep-paths-on-redraw", async () => {
					await go("jobs");
					await go("settings/approvals");
					await page.fill("#s-tier2-paths", "lib/");
					await page.evaluate(() => (window.__old = document.querySelector("#s-tier2-paths")));
					await go("settings/earlier");
					await page.locator("[data-remove-precedent]").first().click();
					await page.getByText("Removed. Crew asks you again next time.").waitFor({ timeout: 10_000 });
					await page.waitForFunction(() => window.__old !== document.querySelector("#s-tier2-paths"), null, { timeout: 10_000 });
					await go("settings/approvals");
					const value = await page.inputValue("#s-tier2-paths");
					if (value !== "lib/") throw new Error(`the Tier 2 box after the redraw: "${value}"`);
					await go("settings");
					await page.locator('[data-unsaved="approvals"]:visible').waitFor({ state: "visible", timeout: 5000 });
				});
				// ADR 0034: Save changes saves your Tier 2 files and the exceptions with the rest, a folder as everything in it.
				await visit("settings-save-changes-saves-paths", async () => {
					await go("jobs");
					await go("settings/approvals");
					await page.fill("#s-tier2-paths", "lib/");
					if (await page.locator("#s-tier2-except").isVisible()) throw new Error("the exceptions box shows with Skip Tier 2 rules off");
					await page.locator("#s-skip-tier2").check(); // the exceptions box comes with the switch on
					await page.locator("#s-tier2-except").waitFor({ state: "visible", timeout: 5000 });
					await page.fill("#s-tier2-except", "db/"); // the exceptions to Skip Tier 2 rules, saved with the rest
					await go("settings/answers");
					await page.fill("#s-summary", "45"); // saved: the steps after this one change it to 30, so 30 must differ from what is saved
					await page.click("[data-save-settings]");
					await page.getByText("Changes saved.").waitFor({ timeout: 10_000 });
					const { tier2Paths, skipTier2, skipTier2Except } = JSON.parse(readFileSync(settingsFile, "utf8"));
					if (JSON.stringify([tier2Paths, skipTier2, skipTier2Except]) !== JSON.stringify([["lib/**"], true, ["db/**"]])) throw new Error(`saved: ${JSON.stringify([tier2Paths, skipTier2, skipTier2Except])}`);
				});
				// #264: what you type while Settings is read again (here after Applies to changes) is kept, not the value from before the read.
				await visit("settings-typing-during-refetch", async () => {
					await go("jobs");
					await go("settings/answers");
					await page.fill("#s-summary", "30");
					await page.evaluate(() => (window.__old = document.querySelector("#s-summary")));
					const slow = (url) => url.pathname === "/api/settings";
					await page.route(slow, async (route) => {
						await new Promise((r) => setTimeout(r, 1500));
						await route.continue();
					});
					try {
						await page.selectOption("#s-scope", repo);
						await page.fill("#s-summary", "45");
						await page.waitForFunction(() => window.__old !== document.querySelector("#s-summary"), null, { timeout: 10_000 });
					} finally {
						await page.unroute(slow);
					}
					const value = await page.inputValue("#s-summary");
					if (value !== "45") throw new Error(`typed 45 while the page was read, found "${value}"`);
					await page.selectOption("#s-scope", "");
					await settle();
				});
				// Another folder shows its own models and switches: those changes are not carried, and the toast says so; the rest is.
				await redrawn("settings-keep-on-applies-to", async () => {
					await go("settings/models");
					await page.fill("#s-worker-model", "anthropic/claude-sonnet-5-5");
					await page.evaluate(() => {
						const merge = document.querySelector("#s-merge"); // on the Approvals page, but one form
						merge.checked = !merge.checked;
						merge.dispatchEvent(new Event("change", { bubbles: true }));
					});
					await page.selectOption("#s-scope", repo);
					await page.getByText("were for the folder you left").waitFor({ timeout: 10_000 });
					const toast = await page.locator("#toast-text").textContent();
					if (!/not carried over: Merge my PRs, worker model\./.test(toast)) throw new Error(`the toast does not name the values: ${toast}`);
					// The toast comes before the redraw, so wait for the other folder's page rather than read the field at once.
					await page.waitForFunction(() => document.querySelector("#s-worker-model")?.value === "", null, { timeout: 10_000 }).catch(() => {
						throw new Error("a model typed for one folder went to the next");
					});
				});
			} finally {
				rmSync(join(home, "decisions.jsonl"), { force: true });
				rmSync(settingsFile, { force: true });
				if (await page.locator("#s-scope").count()) await page.selectOption("#s-scope", "");
			}
			await go("jobs");
			// The sheets: the composer's Options and the plan's Approve, the ones a person opens most; Run benchmark with its estimate; Clear finished.
			await visit("composer", async () => {
				await go("jobs");
				if (size === "pc") await page.locator("[data-new-job]").click(); // side by side, New job opens the composer in the right pane (#318)
				await page.locator("#nj-task").fill("Add a health check endpoint");
				await targets("composer", ".composer");
			});
			await visit("options-sheet", async () => {
				await page.locator("[data-job-options]").click();
				await page.waitForSelector("dialog#opt-sheet[open] #nj-cap", { timeout: 10_000 });
				await startsOnDefault("#nj-pick-mode", "#381: the composer's Options");
				await pickLabelProblems("options-sheet", "nj-pick-mode");
				// CI mode hides Pick for: the model picker never runs in a CI job.
				const more = page.locator("#opt-sheet details.opt-more > summary");
				await more.click();
				try {
					await page.locator("#nj-ci").check();
					await page.locator("#nj-pick-wrap").waitFor({ state: "hidden", timeout: 5000 });
				} finally {
					await page.locator("#nj-ci").uncheck(); // the composer steps after this one start a local job
				}
				await page.locator("#nj-pick-wrap").waitFor({ state: "visible", timeout: 5000 });
				await more.click();
				await targets("options sheet", "#opt-sheet");
			});
			await page.keyboard.press("Escape");
			// A risky option says so under the composer as soon as the sheet closes.
			await visit("composer-risk", async () => {
				await page.locator("[data-job-options]").click();
				await page.waitForSelector("dialog#opt-sheet[open] #nj-ask-plan", { timeout: 10_000 });
				await page.locator("#nj-ask-plan").uncheck();
				await page.locator("#opt-sheet [data-options-done]").last().click();
				await page.waitForSelector(".composer p.bad-text:not(#nj-error)", { timeout: 10_000 });
			});
			// #242, #318: on a wide screen a thread that comes to need you, or goes, while you type a new job does not take the right pane: the
			// composer is the same element after it, with no lost cursor or IME composition, and the list shows the thread.
			if (size === "pc") {
				await visit("composer-survives-thread-pane", async () => {
					const jobs = join(home, "jobs");
					const held = join(tmp, "held-jobs");
					mkdirSync(held, { recursive: true });
					const others = readdirSync(jobs).filter((f) => !f.startsWith(JOBS.done[0]));
					const away = () => others.forEach((f) => renameSync(join(jobs, f), join(held, f)));
					const back = () => others.forEach((f) => renameSync(join(held, f), join(jobs, f)));
					const redraw = async () => {
						await page.evaluate(() => window.dispatchEvent(new Event("crew:render")));
						await page.waitForTimeout(600);
					};
					try {
						away(); // nothing needs you: the pane says so
						await go("settings");
						await go("jobs");
						await page.locator(".split-detail .new-job #nj-task").waitFor({ timeout: 10_000 }); // nothing needs you: the pane is New job
						await page.fill("#nj-task", "Add a health check endpoint");
						await page.evaluate(() => {
							const t = document.querySelector("#nj-task");
							window.__composer = t;
							t.setSelectionRange(4, 9);
						});
						const same = () => page.evaluate(() => ({ same: window.__composer === document.querySelector("#nj-task"), focus: document.activeElement === window.__composer, from: window.__composer.selectionStart, to: window.__composer.selectionEnd }));
						back(); // a thread appears
						await redraw();
						await page.locator(".split-list .trow").first().waitFor({ timeout: 10_000 });
						if (await page.locator(".split-detail .thread").count()) throw new Error("a thread took the pane you type in");
						let now = await same();
						if (!now.same || !now.focus || now.from !== 4 || now.to !== 9) throw new Error(`when the thread pane appeared: ${JSON.stringify(now)}`);
						away(); // and goes
						await redraw();
						await page.locator(".split-detail .new-job").waitFor({ timeout: 10_000 });
						now = await same();
						if (!now.same || !now.focus || now.from !== 4 || now.to !== 9) throw new Error(`when the thread pane went: ${JSON.stringify(now)}`);
					} finally {
						for (const f of readdirSync(held)) renameSync(join(held, f), join(jobs, f));
					}
				});
			}
			// #319: New job gives the right pane back when you leave Threads: a thread that needs you opens there again.
			if (size === "pc") {
				await visit("new-job-gives-pane-back", async () => {
					await go("jobs");
					await page.locator("[data-new-job]").click();
					await page.locator(".split-detail .new-job").waitFor({ timeout: 10_000 });
					await go("board");
					await go("jobs");
					await page.locator(".split-detail .thread").waitFor({ timeout: 10_000 }).catch(() => {
						throw new Error("after Board and back, the right pane is still New job");
					});
				});
			}
			// #381: Start sends the Pick for chosen in Options, and no mode on Default (Settings).
			await visit("composer-sends-mode", async () => {
				await page.evaluate((r) => localStorage.setItem("crew.lastRepo", r), repo);
				const start = async (mode) => {
					await go("settings");
					await go("jobs"); // the composer is drawn again, with the folder
					if (size === "pc") await page.locator("[data-new-job]").click();
					await page.locator("#nj-task").fill("Add a health check endpoint");
					if (mode) {
						await page.locator("[data-job-options]").click();
						await page.waitForSelector("dialog#opt-sheet[open] #nj-pick-mode", { timeout: 10_000 });
						await page.selectOption("#nj-pick-mode", mode);
						await page.locator("#opt-sheet [data-options-done]").last().click();
					}
					const req = await sentBy(() => page.locator("[data-start-job]").click());
					await page.keyboard.press("Escape");
					return req;
				};
				try {
					const chosen = await start("moderate");
					const plain = await start("");
					if (chosen.action !== "run" || chosen.repo !== repo || chosen.pickMode !== "moderate" || "pickMode" in plain) throw new Error(`Start sent ${JSON.stringify(chosen)} on Moderate and ${JSON.stringify(plain)} on Default (Settings)`);
				} finally {
					await page.evaluate(() => ["crew.lastRepo", "crew.recentFolders"].forEach((k) => localStorage.removeItem(k))); // a started job remembers its folder
				}
			});
			// #319: a refresh (the job changed) keeps the focus on the info button you opened, and its text open.
			await visit("info-button-survives-refresh", async () => {
				await go(`job/${JOBS.plan[0]}`);
				await page.locator(".note-bar .info-btn").click(); // a tap pins the text open, and the button has the focus
				await page.locator("#note-help").waitFor({ timeout: 5000 });
				const file = join(home, "jobs", `${JOBS.plan[0]}.json`);
				const saved = readFileSync(file, "utf8");
				try {
					writeFileSync(file, JSON.stringify({ ...JSON.parse(saved), costTotal: 1.23 }));
					await page.evaluate(() => window.dispatchEvent(new Event("crew:render")));
					await page.locator(".th-meta", { hasText: "$1.23" }).waitFor({ timeout: 10_000 });
					if (!(await page.evaluate(() => document.activeElement?.matches(".note-bar .info-btn") ?? false))) throw new Error("the refresh took the focus from the info button");
					if (!(await page.locator("#note-help").isVisible())) throw new Error("the refresh closed the info text");
					// A tip open by hover is not opened again by a refresh after the pointer left it.
					if (size === "pc") {
						await page.keyboard.press("Escape");
						await page.evaluate(() => document.activeElement?.blur()); // a hover tip only: a tip the keyboard focus is in opens again, by design
						await page.mouse.move(5, 5); // off the button first: a hover from where the click left the pointer fires nothing
						await page.locator(".note-bar .info-btn").hover();
						await page.locator("#note-help").waitFor({ timeout: 5000 });
						await page.mouse.move(5, 5);
						writeFileSync(file, JSON.stringify({ ...JSON.parse(saved), costTotal: 2.34 }));
						await page.evaluate(() => window.dispatchEvent(new Event("crew:render")));
						await page.locator(".th-meta", { hasText: "$2.34" }).waitFor({ timeout: 10_000 });
						await page.waitForTimeout(400); // past the 250 ms close timer
						if (await page.locator("#note-help").isVisible()) throw new Error("a refresh opened a hover tip again after the pointer left");
					}
				} finally {
					writeFileSync(file, saved);
				}
			});
			await page.keyboard.press("Escape");
			/** The open drawer's facts must say `want`: whether the job ran in the sandbox (#186), as plain text. */
			const drawerSays = async (label, want) => {
				const facts = await page.locator(".drawer:not([hidden]) dl.facts").innerText();
				if (!facts.replace(/\s+/g, " ").includes(want)) problems.push(`${label} (${size}, ${scheme}): the details do not say "${want}"`);
			};
			await visit("details-drawer", async () => {
				await go(`job/${JOBS.done[0]}`);
				await page.locator(".th-details").click();
				await page.waitForSelector(".drawer:not([hidden]) #details-title", { timeout: 10_000 });
				await targets("details drawer", ".drawer");
				await drawerSays("details drawer", "Sandbox on: node:24-bookworm-slim, no network");
			});
			await page.keyboard.press("Escape");
			// The off reason is shown as text: the markup check flags an img element.
			await visit("details-drawer-sandbox-off", async () => {
				await go(`job/${JOBS.xss[0]}`);
				await page.locator(".th-details").click();
				await page.waitForSelector(".drawer:not([hidden]) #details-title", { timeout: 10_000 });
				await drawerSays("details drawer, sandbox off", 'Sandbox off: <img src=x onerror="window.__xss=8">');
			});
			await page.keyboard.press("Escape");
			// #265: a job's saved chat, and a folder's chat with Do this. The texts hold markup (check() flags an element); Do this fills the New job box and starts nothing.
			await visit("thread-chat-saved", async () => {
				await go(`job/${JOBS.chat[0]}`);
				await page.waitForSelector(".thread .chat-answer .doc", { timeout: 10_000 });
				const said = await page.locator(".chat-text").first().innerText();
				if (!said.includes('<img src=x onerror="window.__xss=9">')) throw new Error(`the question is not shown as text: ${said}`);
				if (!(await page.locator("#chat-text").isEnabled()) || !(await page.locator("[data-chat-send]").isEnabled())) throw new Error("the question box is not usable on a finished job");
				await targets("thread chat", ".thread");
			});
			await visit("chat-folder", async () => {
				await page.evaluate((r) => localStorage.setItem("crew.lastRepo", r), repo);
				if (!chatWritten) {
					chatWritten = true;
					appendChat(home, repo, { from: "person", text: `Which file has <img src=x onerror="window.__xss=11">?` });
					appendChat(home, repo, { from: "crew", text: "crew-check-answer: see `src/a.ts`.\n\n<img src=x onerror=\"window.__xss=12\">", cost: 0.02, model: "m" });
				}
				await go("chat");
				await page.waitForSelector(".chat-page .chat-answer", { timeout: 10_000 });
				await targets("folder chat", ".chat-page");
				const runs = () => (existsSync(join(home, "panel", "runs")) ? readdirSync(join(home, "panel", "runs")).length : 0);
				const before = runs();
				await page.locator(".chat-do").first().click();
				await page.waitForSelector("#nj-task", { timeout: 10_000 });
				const filled = await page.inputValue("#nj-task");
				if (!filled.includes("crew-check-answer")) throw new Error(`Do this did not fill the New job box: ${filled}`);
				await page.waitForTimeout(500);
				if (runs() !== before) throw new Error("Do this started a run");
				await page.fill("#nj-task", "");
				await page.evaluate(() => localStorage.removeItem("crew.lastRepo"));
			});
			// #268: a job's open PR is merged from its thread, through the Board's merge sheet and the panel's `merge` action. The reasons it cannot are text.
			const mergeBox = async (job) => {
				await go(`job/${JOBS[job][0]}`);
				await page.locator(".pr-merge").waitFor({ timeout: 10_000 });
				return { button: page.locator("[data-thread-merge]"), text: (await page.locator(".pr-merge").innerText()).replace(/\s+/g, " ") };
			};
			await visit("thread-merge-green", async () => {
				const { button, text } = await mergeBox("done");
				if (await button.isDisabled()) throw new Error(`Merge is disabled for an open green PR: ${text}`);
				if (await page.locator("#thread-merge-why").count()) throw new Error(`a reason beside an enabled Merge: ${text}`);
				const methods = await page.locator("#thread-merge-method option").allTextContents();
				if (methods.join() !== "squash,merge,rebase") throw new Error(`the method choices: ${methods.join()}`);
				await page.selectOption("#thread-merge-method", "rebase");
				const sent = [];
				await page.route("**/api/actions", (route) => {
					sent.push(route.request().postDataJSON());
					return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ run: { id: "rfakemerge00001", action: "merge" } }) });
				});
				await page.route("**/api/runs/rfakemerge00001", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ run: { endedAt: new Date().toISOString(), exitCode: 0 }, log: "Merged: PR #12" }) }));
				try {
					await button.click();
					await page.waitForSelector("dialog[open] [data-do-merge]", { timeout: 10_000 });
					if ((await page.locator("dialog[open] #merge-method").inputValue()) !== "rebase") throw new Error("the sheet lost the method chosen in the thread");
					await page.locator("dialog[open] [data-do-merge]").click();
					await page.waitForFunction(() => document.querySelector("#run-out")?.textContent.includes("Merged: PR #12"), null, { timeout: 10_000 });
					const want = { action: "merge", profile: "crew", repo: repoGh, pr: 12, sha: GREEN, method: "rebase" };
					if (JSON.stringify(sent) !== JSON.stringify([want])) throw new Error(`the action sent: ${JSON.stringify(sent)}`);
				} finally {
					await page.unroute("**/api/actions");
					await page.unroute("**/api/runs/rfakemerge00001");
				}
			});
			await page.keyboard.press("Escape");
			await visit("thread-merge-red", async () => {
				const { button, text } = await mergeBox("red");
				if (!(await button.isDisabled())) throw new Error("Merge is enabled with a failing check");
				if (!/Cannot merge now\. 1 check failing\./.test(text)) throw new Error(`the reason in words: ${text}`);
				if (!(await page.locator("#thread-merge-why").isVisible())) throw new Error("the reason is not visible");
			});
			await visit("thread-merge-merged", async () => {
				const { button, text } = await mergeBox("merged");
				if (!(await button.isDisabled())) throw new Error("Merge is enabled for a merged PR");
				if (!text.includes("PR not found in this folder's open PRs")) throw new Error(`the reason in words: ${text}`);
				if (!text.includes("Auto merge: merged PR #14 (squash) at the reviewed commit")) throw new Error(`what auto merge recorded: ${text}`);
			});
			// Ruling: a typed note goes only with a button answer. It must reach the Deny sheet's reason, and Allow once must start on Only this job.
			await visit("deny-sheet-with-note", async () => {
				await go(`job/${JOBS.park[0]}`);
				await page.locator("#thread-note").fill("Use the npm view command instead");
				await page.locator('.dcard [data-confirm="reject"]').click();
				await page.waitForSelector("dialog[open] #reason", { timeout: 10_000 });
				if ((await page.locator("#reason").inputValue()) !== "Use the npm view command instead") problems.push(`deny sheet (${size}, ${scheme}): the note is not the reason`);
			});
			await page.keyboard.press("Escape");
			await visit("allow-once-sheet", async () => {
				await page.locator('.dcard [data-scope="once"]').click();
				await page.waitForSelector("dialog[open] #gs-once", { timeout: 10_000 });
				if (!(await page.locator("#gs-once").isChecked())) problems.push(`allow once (${size}, ${scheme}): the sheet does not start on Only this job`);
			});
			await page.keyboard.press("Escape");
			await visit("approve-sheet", async () => {
				await go(`job/${JOBS.plan[0]}`);
				await page.locator('[data-confirm="approve"]').first().click();
				await page.waitForSelector("dialog[open] [data-do]", { timeout: 10_000 });
			});
			await page.keyboard.press("Escape");
			// #381: the plan job's picker step shows its mode line over the picks. The details say Pick for, and Change pick mode opens a
			// sheet on the job's mode, with no Default (Settings), that sends resume with the mode chosen.
			await visit("thread-picker-mode-line", async () => {
				await go(`job/${JOBS.plan[0]}`);
				const fold = page.locator("details.out", { has: page.locator(".pick-out") });
				await fold.locator("summary").click();
				try {
					const line = await fold.locator(".pick-out").evaluate((ul) => (ul.previousElementSibling?.matches(".pick-why") ? ul.previousElementSibling.textContent : null));
					if (line !== "mode: moderate (ADR 0037)") throw new Error(`the line over the picker's picks: ${JSON.stringify(line)}`);
				} finally {
					await fold.locator("summary").click(); // closed again, as the steps after this one know it
				}
			});
			await visit("details-drawer-pick-mode", async () => {
				await page.locator(".th-details").click();
				await page.waitForSelector(".drawer:not([hidden]) #details-title", { timeout: 10_000 });
				await drawerSays("details drawer, pick mode", "Pick for Moderate");
				const change = page.locator('.drawer:not([hidden]) [data-confirm="pick"]');
				if ((await change.textContent()) !== "Change pick mode") throw new Error(`the drawer's button says ${JSON.stringify(await change.textContent())}`);
				await change.click();
				await page.waitForSelector("dialog[open] #pick-mode", { timeout: 10_000 });
				const [options, value] = [await page.locator("dialog[open] #pick-mode option").allTextContents(), await page.inputValue("dialog[open] #pick-mode")];
				if (options.join() !== "Cost effective,Moderate,The best" || value !== "moderate") throw new Error(`the sheet's Pick for: ${options.join(", ")}, on ${value}`);
			});
			await visit("change-pick-mode-sends-resume", async () => {
				await page.selectOption("dialog[open] #pick-mode", "cost");
				const req = await sentBy(() => page.locator('dialog[open] [data-do="resume"]').click());
				if (!same(req, { action: "resume", jobId: JOBS.plan[0], pickMode: "cost" })) throw new Error(`Set mode sent ${JSON.stringify(req)}`);
			});
			await page.keyboard.press("Escape"); // the run's output
			await page.keyboard.press("Escape"); // the drawer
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
			// #242 (WCAG 1.4.4): every screen again with the text at 200%: nothing cut off, no sideways scroll, no error. rem sizes follow the root.
			if (scheme === "light") {
				// The browser's own default font size at 200% (32 px): rem sizes and rem media queries follow it, as for a person who set it.
				await page.goto(`${base}/#jobs`);
				const cdp = await ctx.newCDPSession(page);
				await cdp.send("Page.setFontSizes", { fontSizes: { standard: 32, fixed: 26 } });
				await page.reload();
				await settle();
				await sweep(LARGE_PASS);
			}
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
