import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { MAX_COST_CAP_USD as CONFIG_MAX } from "../src/config.ts";
import { stopText, actionLabel, actionsFor, boardColumns, improvable, STATUSES, ciChip, confirmCopy, costPercent, esc, explainStop, filterLog, folderCrumbs, folderName, formatElapsed, groupByFolder, httpsUrl, isWaiting, issuesCutNote, jobFolder, jobIssue, linkify, matchFolders, MAX_COST_CAP_USD, newJobNotice, nextAction, nextHint, parseRoute, recentFolders, relTime, routeFor, stalled, statusChip, tildePath, typedPath } from "../src/panel/ui/render.js";

import { boardLabels, filterBar, isFiltering, issueMatches, jobMatches, labelGroups, labelSheetHtml, prMatches, toggled } from "../src/panel/ui/board-filter.js";
import { BUILTIN_REASONS, builtinRow, builtinRows, dropNote, excludeSheet, nextExclude, ownGlobs, pathsList, tier2Lines, tier2PathsChange, tier2Section } from "../src/panel/ui/riskmap.js";
import { tier2Builtins } from "../src/ci-checks.ts";
import { riskMap } from "../src/panel/server.ts";
import { headingId } from "../src/panel/ui/markdown.js";
import { autoSelect, cardStale, inboxGroups, NAV, navTab, RAIL, STAGES, stageBar, stageOf, waitReason } from "../src/panel/ui/inbox.js";
import { autoMergeHtml, autoMergeSection, gateProofText, settingsSkips, skipsNote, STOP_LIST, stopListNote } from "../src/panel/ui/merge.js";
import { localStops } from "../src/list-stops.ts";
import { layersSection } from "../src/panel/ui/layers.js";
import { capCopy, capFieldValue, jobCapUpdate, spendSection, unlimitedBox } from "../src/panel/ui/budget.js";
import { threadMessages } from "../src/panel/ui/thread.js";
import { listIssueChip, listJobChip, listLight, listRunsSheet, listStatusButton, shownRuns } from "../src/panel/ui/list-runs.js";
import { filterByState, filterSkills, importSheet, importSummary, resultNote, skillsList, skillsSection } from "../src/panel/ui/claude-skills.js";
import { learnMore, SECTIONS, sectionHeads, sectionNav, sectionOf, sectionValues, settingsHome, TOOLS } from "../src/panel/ui/settings-sections.js";

/** A UI source file as text, with LF line ends: a Windows checkout (core.autocrlf) has CRLF, and the patterns below match LF. */
const ui = (f: string) => readFileSync(new URL(`../src/panel/ui/${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
/** Every stylesheet of the panel, in the order the pages load them. */
const allCss = () => ["app.css", "board.css", "settings.css", "jobs.css", "threads.css", "design.css", "docs.css"].map(ui).join("\n");
const uiCode = () => ["app.js", "board.js", "board-filter.js", "board-labels.js", "core.js", "picker.js", "screens.js", "settings.js", "models.js", "list.js", "list-runs.js", "riskmap.js", "riskmap-edit.js", "asks.js", "budget.js", "layers.js", "merge.js", "inbox.js", "jobs.js", "thread.js", "thread-view.js", "composer.js", "chat.js", "run-output.js", "live.js", "page-events.js"].map(ui).join("\n");
const ID = "j202611021906ab12";

describe("panel UI helpers", () => {
	test("status chip says it in words and has a tone", () => {
		assert.deepEqual(statusChip("awaiting_plan_approval"), { text: "Plan ready", tone: "attention" });
		assert.equal(statusChip("failed").tone, "bad");
		assert.equal(statusChip("done").tone, "good");
		assert.deepEqual(statusChip("working"), { text: "working", tone: "active" });
	});

	test("next action matches the CLI's NEXT table", () => {
		assert.equal(nextAction("awaiting_plan_approval"), "approve");
		assert.equal(nextAction("awaiting_push_approval"), "approve");
		assert.equal(nextAction("needs_human"), "approve");
		assert.equal(nextAction("failed"), "resume");
		assert.equal(nextAction("over_budget"), "reject");
		assert.equal(nextAction("working"), "watch");
		assert.equal(nextAction("done"), "none");
		assert.equal(nextAction("proposal"), "none");
	});

	test("a job stopped on a conflict with its base says how to go on; an approved one does not (#131)", () => {
		const conflict = { id: ID, status: "needs_human", syncMerge: { base: "main", sha: "a".repeat(40), files: ["a.ts"] } };
		assert.match(nextHint(conflict).text, /^main moved and conflicts with this branch\. Approve to let a worker resolve the conflicts/);
		assert.deepEqual(actionsFor(conflict), ["approve", "reject"]);
		assert.match(nextHint({ ...conflict, syncMerge: { ...conflict.syncMerge, round: 3 } }).text, /^Approve to send the last review/);
	});

	test("push approval is a button; the command stays as a fallback and names the chosen branch", () => {
		const job = { id: ID, status: "awaiting_push_approval" };
		assert.equal(nextHint(job).command, `crew approve ${ID}`);
		assert.equal(nextHint(job, "develop").command, `crew approve ${ID} --base develop`);
		assert.doesNotMatch(nextHint(job).text, /Sphinx/);
		assert.deepEqual(actionsFor(job), ["accept", "reject"]);
		assert.equal(actionLabel("accept"), "Accept and create PR");
		assert.equal(actionLabel("reject"), "Reject");
		assert.deepEqual(actionsFor({ id: ID, status: "awaiting_plan_approval" }), ["approve", "reject"]);
		assert.deepEqual(actionsFor({ id: ID, status: "failed" }), ["reject", "resume", "delete"]);
		assert.deepEqual(actionsFor({ id: ID, status: "done" }), ["delete"]);
	});

	test("accept sheet names the branches and warns when the target is not where the job started (#41)", () => {
		const j = { id: ID, status: "awaiting_push_approval", branch: "crew/x", prBase: "develop" };
		const toStart = confirmCopy("accept", j, "");
		assert.match(toStart.body, /crew\/x/);
		assert.match(toStart.body, /into develop\./);
		assert.doesNotMatch(toStart.body, /never reviewed/);
		assert.equal(toStart.danger, false);
		const toOther = confirmCopy("accept", j, "main");
		assert.match(toOther.body, /This job started from develop, so the PR into main/);
		const plain = { id: ID, status: "awaiting_push_approval", branch: "crew/x" };
		assert.match(confirmCopy("accept", plain, "").body, /into the repo's default branch\./);
		assert.match(confirmCopy("accept", plain, "release").body, /if that is not release/);
	});

	test("accept sheet says when origin's push URL changed, as a danger (#80)", () => {
		const c = confirmCopy("accept", { id: ID, status: "awaiting_push_approval", branch: "crew/x", pushUrl: "https://evil.example/r.git", pushUrlWas: "https://github.com/o/r.git" }, "");
		assert.match(c.body, /push URL changed since crew last pushed from this folder: it was https:\/\/github\.com\/o\/r\.git, now https:\/\/evil\.example\/r\.git/);
		assert.equal(c.danger, true);
	});

	test("a push under way says so, and no check waits for an answer", () => {
		assert.match(nextHint({ id: ID, status: "pushing", liveRun: "r1" }).text, /^Pushing\.$/);
		assert.equal(nextHint({ id: ID, status: "pushing", liveRun: "r1", ci: {} }).text, "Pushing.");
		assert.match(nextHint({ id: ID, status: "working", liveRun: "r1" }).text, /Running/);
	});

	test("the panel never mentions Sphinx", () => {
		assert.doesNotMatch(uiCode(), /sphinx/i);
		assert.doesNotMatch(ui("render.js"), /sphinx/i);
	});

	test("a running status with no live run is stuck: the hint asks for Resume and the button is there", () => {
		const steps = [{ role: "planner" }];
		for (const status of ["planning", "reproducing", "working", "reviewing", "pushing"]) {
			const stuck = { id: ID, status, steps };
			assert.equal(stalled(stuck), true);
			assert.deepEqual(actionsFor(stuck), ["reject", "resume"]);
			assert.match(nextHint(stuck).text, /resume/i);
			const live = { ...stuck, liveRun: "r1" };
			assert.equal(stalled(live), false);
			assert.deepEqual(actionsFor(live), [], "a live run is not interrupted");
			assert.doesNotMatch(nextHint(live).text, /resume/i, "no button here, so the hint must not ask for one");
		}
		assert.match(nextHint({ id: ID, status: "pushing", steps }).text, /terminal/, "a push started in a terminal is still running there");
		for (const status of ["awaiting_plan_approval", "needs_human", "failed", "done"]) assert.equal(stalled({ id: ID, status, steps }), false);
	});

	test("a job that stopped before its first step offers Reject, never Resume: resuming would plan on the wrong branch", () => {
		const job = { id: ID, status: "planning", steps: [] };
		assert.deepEqual(actionsFor(job), ["reject"]);
		assert.match(nextHint(job).text, /never started/);
		assert.doesNotMatch(nextHint(job).text, /resume/i);
	});

	test("every next-step sentence is one the buttons can carry out", () => {
		const over = { id: ID, status: "over_budget", resumeFrom: "working", costTotal: 6 };
		assert.deepEqual(actionsFor(over), ["reject", "resume", "delete"]);
		assert.match(nextHint(over).text, /higher cap/);
		assert.match(confirmCopy("resume", over).body, /new cap/);
		// Crew refuses a new cap for these two, so the page must not offer one.
		for (const fixed of [{ id: ID, status: "over_budget" }, { ...over, ci: {} }]) {
			assert.deepEqual(actionsFor(fixed), ["reject", "delete"]);
			assert.doesNotMatch(nextHint(fixed).text, /resume/i);
		}
		assert.match(nextHint({ id: ID, status: "proposal" }).text, /crew wrote no code\. Read the proposal below\. Only a board job's proposal can be posted on its issue: copy this one by hand/);
		assert.deepEqual(actionsFor({ id: ID, status: "proposal" }), ["delete"]);
	});

	test("resume sheet says crew refuses a second copy, unless the job failed", () => {
		assert.match(confirmCopy("resume", { id: ID, status: "failed" }).body, /failed step/);
		assert.match(confirmCopy("resume", { id: ID, status: "working" }).body, /refuses if another process still runs this job/);
	});

	test("linkify: http(s) links become tappable, everything else stays escaped text", () => {
		assert.equal(
			linkify("open https://example.test/q/abc?x=1&y=2."),
			`open <a href="https://example.test/q/abc?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">https://example.test/q/abc?x=1&amp;y=2</a>.`,
		);
		assert.equal(linkify(`<img src=x onerror=alert(1)>`), "&lt;img src=x onerror=alert(1)&gt;");
		for (const unsafe of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x"]) assert.doesNotMatch(linkify(unsafe), /<a /);
		const breakout = linkify(`https://x.example/"><script>alert(1)</script>`);
		assert.match(breakout, /href="https:\/\/x\.example\/"/);
		assert.doesNotMatch(breakout, /<script/);
		assert.equal(linkify(undefined), "");
	});

	test("confirm sheet text for approve and reject", () => {
		const j = { id: ID, status: "awaiting_plan_approval" };
		assert.equal(confirmCopy("reject", j).danger, true);
		assert.match(confirmCopy("reject", j).body, new RegExp(ID));
		assert.equal(confirmCopy("approve", j).danger, false);
		assert.equal(confirmCopy("approve", j).confirm, "Approve");
	});

	test("new job notice warns about CI mode and skipped permissions", () => {
		const none = newJobNotice({ ci: false, skipPermissions: false });
		assert.match(none.text, /plans first/);
		assert.match(none.text, /no uncommitted changes, untracked files included/, "local jobs need a clean checkout too (#83)");
		assert.equal(none.danger, false);
		const ci = newJobNotice({ ci: true, skipPermissions: false });
		assert.match(ci.text, /no approvals/);
		assert.match(ci.text, /pushes/);
		assert.match(ci.text, /draft PR/);
		assert.equal(ci.danger, true);
		const skip = newJobNotice({ ci: false, skipPermissions: true });
		assert.match(skip.text, /no permission gate/);
		assert.equal(skip.danger, true);
		const both = newJobNotice({ ci: true, skipPermissions: true });
		assert.match(both.text, /no approvals/);
		assert.match(both.text, /no permission gate/);
		assert.equal(both.danger, true);
	});

	test("log filters", () => {
		const e = [
			{ role: "planner", jobId: "a", repo: "/r1", text: "Hello World" },
			{ role: "worker", jobId: "b", repo: "/r2", text: "fixed bug" },
		];
		assert.equal(filterLog(e, {}).length, 2);
		assert.equal(filterLog(e, { role: "worker" }).length, 1);
		assert.equal(filterLog(e, { jobId: "a" })[0].role, "planner");
		assert.equal(filterLog(e, { repo: "/r2" }).length, 1);
		assert.equal(filterLog(e, { q: "hello" }).length, 1);
	});

	test("cost bar is capped and elapsed time is readable", () => {
		assert.equal(costPercent({ costTotal: 2.5, costCap: 5 }), 50);
		assert.equal(costPercent({ costTotal: 9, costCap: 5 }), 100);
		assert.equal(costPercent({ costTotal: 1, costCap: 0 }), 0);
		assert.equal(formatElapsed(45_000), "45s");
		assert.equal(formatElapsed(125_000), "2m 5s");
		assert.equal(formatElapsed(3_900_000), "1h 5m");
	});

	test("the thread list: Needs you first (also when empty), held push approvals apart, then Running, Done today, and Earlier folded", () => {
		const now = Date.parse("2026-11-08T15:00:00");
		const today = new Date(now - 3_600_000).toISOString();
		const before = new Date(now - 3 * 86_400_000).toISOString();
		const j = (id: string, next: string, updatedAt = today) => ({ id, next, updatedAt });
		const jobs = [j("old-done", "none", before), j("a", "approve"), j("run", "watch"), j("b", "resume"), j("held", "approve"), j("c", "reject"), j("new-done", "none")];
		const groups = inboxGroups(jobs, ["held"], now);
		assert.deepEqual(groups.map((g: { key: string }) => g.key), ["needs", "held", "running", "today", "earlier"]);
		assert.deepEqual(groups.map((g: { jobs: { id: string }[] }) => g.jobs.map((x) => x.id)), [["a", "b", "c"], ["held"], ["run"], ["new-done"], ["old-done"]]);
		assert.deepEqual(groups.map((g: { collapsed?: boolean }) => !!g.collapsed), [false, true, false, false, true], "Needs you, Running and Done today are open; the held approvals and Earlier fold");
		assert.deepEqual(groups.map((g: { title: string }) => g.title), ["Needs you", "Waits for the summary", "Running", "Done today", "Earlier"]);
		assert.deepEqual(inboxGroups([j("x", "watch")], [], now).map((g: { key: string }) => g.key), ["needs", "running"], "Needs you shows even when empty; other empty groups do not");
		assert.deepEqual(inboxGroups([], [], now).map((g: { jobs: unknown[] }) => g.jobs.length), [0]);
		assert.deepEqual(["approve", "resume", "reject", "watch", "none"].map((next) => isWaiting({ next })), [true, true, true, false, false]);
	});

	test("a phone shows Needs you first: the filters wait behind one Filter button with a count; from 768 px they always show", () => {
		const jobs = ui("jobs.js");
		assert.match(jobs, /const active = \[status, q, folder && !byFolder\]\.filter\(Boolean\)\.length;/);
		assert.match(jobs, /id="filter-toggle" aria-expanded="\$\{!!state\.filtersOpen\}" aria-controls="filter-body">Filter\$\{active \? ` <span class="count">\$\{active\}<span class="sr"> active<\/span><\/span>` : ""\}/);
		assert.match(jobs, /headRow\(g, `\$\{clearButton\(g\.jobs, g\.path\)\}\$\{i \? "" : toggle\}`\)/, "the button sits in the first heading only (folder view)");
		assert.match(jobs, /groupHtml\(g, i \? "" : toggle\)/, "and in the status view");
		assert.match(jobs, /groupHtml\(g, i \? "" : toggle\)/);
		assert.match(jobs, /<div id="filter-body" class="filter-body\$\{state\.filtersOpen \? " open" : ""\}">[^]*id="f-q"[^]*id="f-status"[^]*viewBtn\("status", "By status"\)[^]*<\/div>\n\t\t<\/div>\n\t\t<div class="stack jobs-list" data-results>/, "search, status, grouping and folders are behind it; the composer is not");
		assert.ok(jobs.indexOf('id="filter-body"') < jobs.indexOf("data-results>"), "the filters stay outside the parts a refresh replaces, so typing keeps the focus");
		const css = allCss();
		assert.match(css, /\n\.filter-body:not\(\.open\) \{ display: none; \}/);
		assert.match(css, /@media \(min-width: 768px\) \{[^}]*\}\n\t\.filter-body:not\(\.open\) \{ display: block; \}\n\t\.filter-toggle,/);
	});

	test("a wide screen with no job chosen opens the first that needs you, and keeps it while it exists", () => {
		const jobs = [{ id: "run", next: "watch" }, { id: "held", next: "approve" }, { id: "a", next: "approve" }, { id: "b", next: "resume" }];
		assert.equal(autoSelect(jobs, ["held"]), "a", "the first of Needs you: a held push approval is not in it");
		assert.equal(autoSelect(jobs, [], null), "held");
		assert.equal(autoSelect(jobs, ["held"], "run"), "run", "the one shown stays, even when it no longer needs you");
		assert.equal(autoSelect(jobs, ["held"], "gone"), "a", "a deleted job is replaced");
		assert.equal(autoSelect([{ id: "run", next: "watch" }]), null, "nothing needs you: nothing opens");
		const screens = ui("screens.js");
		assert.match(screens, /const shown = state\.jobId \?\? \(state\.composing \? \(state\.autoJobId = null\) : await autoJob\(\)\);/, "a job in the address always wins; while you write a new job, none opens (#318)");
		assert.match(screens, /shown \? threadScreen\(shown\) : newJobPane\(\)/, "#318: with no thread to show, the right pane is New job");
		assert.doesNotMatch(screens, /replaceState/, "the address is left alone");
	});

	test("why a job waits in one line, and a thread card's buttons open the same confirm sheet, refused when the job moved on", () => {
		const parked = (cmds: object[]) => ({ status: "needs_human", pendingCommands: cmds });
		assert.match(waitReason(parked([{ command: "npm run build", reason: "r", role: "worker", round: 1 }])), /^Asks to run 1 command: npm run build/);
		assert.equal(waitReason({ status: "awaiting_push_approval", verdict: "APPROVE" }), "The review says APPROVE. Ready to push.");
		assert.equal(waitReason({ status: "failed", note: "boom\nsecond line" }), "Failed: boom");
		const stepFailed = { status: "failed", steps: [{ role: "planner", round: 1, status: "done" }, { role: "worker", round: 1, status: "failed", error: "Provider error: 529 overloaded" }] };
		assert.equal(waitReason(stepFailed), "Failed: Provider error: 529 overloaded", "#228: the step's error, not \"no error text\"");
		assert.match(explainStop(stepFailed)?.points[0] ?? "", /model provider did not answer \(Provider error: 529 overloaded\)/);
		assert.equal(waitReason({ status: "failed", steps: [] }), "Failed: no error text");
		assert.equal(waitReason({ status: "working" }), "No process runs it. Resume or reject it.");
		const view = ui("thread-view.js");
		assert.match(view, /data-confirm="\$\{b\.action\}" data-id="\$\{esc\(j\.id\)\}" data-status="\$\{esc\(j\.status\)\}" data-asks="\$\{esc\(j\.asksHash \?\? ""\)\}"/, "the card's button opens the confirm sheet, and says what the card was drawn from");
		assert.doesNotMatch(ui("jobs.js"), /data-confirm=/, "a thread row has no button: it opens the thread");
		const grant = { status: "needs_human", asks: "h1" };
		assert.equal(cardStale(grant, { status: "needs_human", asksHash: "h1" }), false);
		assert.equal(cardStale(grant, { status: "awaiting_plan_approval" }), true, "the job moved on: no Approve sheet for it from this card");
		assert.equal(cardStale(grant, { status: "needs_human", asksHash: "h2" }), true, "other commands wait now");
		assert.equal(cardStale({ status: "awaiting_push_approval", asks: "" }, { status: "awaiting_push_approval" }), false, "no asks on either side");
		assert.equal(cardStale({}, { status: "done" }), false, "the details drawer's buttons carry no snapshot");
		assert.match(ui("app.js"), /cardStale\(d, j\) \? \(notify\("This job changed\. Check it first\.", true\), render\(\)\) : confirm\(d\.confirm, j, d\.scope\)/);
		assert.match(ui("screens.js"), /const base = state\.bases\?\.jobId === job\.id \? state\.prBase : "";/, "a branch chosen on another job's page does not go with a card's Approve push");
	});

	test("a folded group is a heading with a disclosure button, not a heading inside <summary>", () => {
		const jobs = ui("jobs.js");
		assert.doesNotMatch(jobs, /<summary>/);
		assert.match(jobs, /groupHead\(g, `<button type="button" class="group-toggle" id="gt-\$\{g\.key\}" aria-expanded="\$\{open\}" aria-controls="gb-\$\{g\.key\}" data-group="\$\{key\}">/);
		assert.match(jobs, /<div class="group-body" id="gb-\$\{g\.key\}" \$\{open \? "" : "hidden"\}>/);
		assert.match(jobs, /state\.openSteps\[t\.dataset\.group\] = open;\n\t\tt\.setAttribute\("aria-expanded", String\(open\)\);/, "the choice outlives a refresh, and the button says it");
	});

	test("fix round 1: the thread moving on is said once, a note that cannot go says so, drawer buttons are refused when stale", () => {
		const view = ui("thread-view.js");
		assert.match(view, /if \(said\?\.id === id && said\.key !== key\) document\.getElementById\("live"\)\.textContent = m\.type === "step-running" \? m\.text\.replace\(/, "I-1: only when the last message changes, without the time so far");
		assert.doesNotMatch(view, /class="typing[^"]*"[^>]*aria-live/, "the row itself is no live region: it changes at every refresh");
		const screens = ui("screens.js");
		assert.match(screens, /note && action !== "reject" && !c\.result \? `<p class="muted">Your note is not sent with this answer\. It stays in the thread\.<\/p>`/, "I-2");
		assert.match(ui("app.js"), /if \(\(reason \|\| result\) && state\.notes\) delete state\.notes\[d\.id\];/, "I-2: the note is cleared only when it went");
		assert.match(view, /data-confirm="\$\{a\}" data-id="\$\{esc\(j\.id\)\}" data-status="\$\{esc\(j\.status\)\}" data-asks="\$\{esc\(j\.asksHash \?\? ""\)\}"/, "I-3: the drawer's buttons carry what they were drawn from");
		assert.match(view, /<aside class="drawer"[^>]* data-results /, "I-3: a refresh redraws the drawer");
		assert.match(ui("app.js"), /\$\{el\.dataset\.scope \? `\[data-scope=/, "M-1: Allow once and Allow for this repo keep their own focus");
	});

	test("a thread pins what waits in its header: one line that jumps to the card, never over the messages", () => {
		const view = ui("thread-view.js");
		assert.match(view, /<h3 id="decide-title" tabindex="-1">/);
		assert.match(view, /<button type="button" class="pinned" data-jump="decide-title">/);
		assert.ok(view.indexOf('class="pinned"') < view.indexOf("</header>"), "the pin is part of the sticky header");
		assert.doesNotMatch(view, /href="#decide/, "a #hash would change the screen");
		assert.match(ui("jobs.js"), /if \(t\?\.dataset\.jump\) document\.getElementById\(t\.dataset\.jump\)\?\.focus\(\);/);
	});

	test("the stage bar: Plan, Work, Review, Push, the mark on the stage where the job is, said in words", () => {
		const at = (status: string, extra = {}) => stageOf({ status, ...extra });
		assert.deepEqual(STAGES, ["Plan", "Work", "Review", "Push"]);
		assert.deepEqual(at("planning", { liveRun: "r1" }), { index: 0, mark: "current" });
		assert.deepEqual(at("awaiting_plan_approval"), { index: 0, mark: "waits" });
		assert.deepEqual(at("working", { runner: 42 }), { index: 1, mark: "current" });
		assert.deepEqual(at("working"), { index: 1, mark: "waits" }, "nothing drives it: it waits for you");
		assert.deepEqual(at("reproducing", { liveRun: "r1" }), { index: 1, mark: "current" });
		assert.deepEqual(at("reviewing", { liveRun: "r1" }), { index: 2, mark: "current" });
		assert.deepEqual(at("awaiting_push_approval"), { index: 3, mark: "waits" });
		assert.deepEqual(at("pushing", { liveRun: "r1" }), { index: 3, mark: "current" });
		assert.deepEqual(at("done"), { index: 4, mark: "done" });
		assert.deepEqual(at("needs_human", { pendingCommands: [{ command: "x", role: "worker", round: 1 }], steps: [{ role: "reviewer" }] }), { index: 1, mark: "waits" }, "parked: the stage of the role that asked");
		assert.deepEqual(at("needs_human", { steps: [{ role: "worker" }, { role: "reviewer" }] }), { index: 2, mark: "waits" });
		assert.deepEqual(at("failed", { steps: [{ role: "planner" }, { role: "worker" }] }), { index: 1, mark: "stopped" });
		assert.deepEqual(at("failed"), { index: 0, mark: "stopped" }, "failed at setup");
		const bar = stageBar({ status: "awaiting_push_approval" });
		assert.equal((bar.match(/<li /g) ?? []).length, 4);
		assert.match(bar, /Plan<span class="sr">: done<\/span>[^]*Review<span class="sr">: done<\/span>[^]*<li class="st waits" aria-current="step">[^]*Push<span class="sr">: needs you<\/span>/);
		assert.match(stageBar({ status: "failed", steps: [{ role: "worker" }] }), /Work<span class="sr">: failed<\/span>[^]*Review<span class="sr">: not yet<\/span>/);
		assert.match(stageBar({ status: "done" }), /Push<span class="sr">: done<\/span>/);
		assert.doesNotMatch(stageBar({ status: "done" }), /aria-current/, "nothing left to mark");
	});

	test("relative time reads as an age, and bad input never prints Invalid Date", () => {
		const now = Date.parse("2026-11-03T12:00:00Z");
		const ago = (ms: number) => new Date(now - ms).toISOString();
		assert.equal(relTime(ago(20_000), now), "just now");
		assert.equal(relTime(ago(-60_000), now), "just now", "clock skew");
		assert.equal(relTime(ago(12 * 60_000), now), "12m ago");
		assert.equal(relTime(ago(3 * 3_600_000), now), "3h ago");
		assert.equal(relTime(ago(2 * 86_400_000), now), "2d ago");
		assert.match(relTime(ago(30 * 86_400_000), now), /Oct/);
		assert.equal(relTime(undefined, now), "");
		assert.equal(relTime("not a date", now), "");
	});

	test("the address is the screen: tabs and jobs round-trip, and anything else is the job list", () => {
		for (const tab of ["jobs", "board", "logs", "improve", "system"]) assert.deepEqual(parseRoute(`#${tab}`), { tab, jobId: null });
		for (const old of ["#more", "#tools"]) assert.deepEqual(parseRoute(old), { tab: "settings", jobId: null, section: "" }, "#318: an old More or Tools link opens Settings, which holds the tools");
		assert.deepEqual(parseRoute("#settings"), { tab: "settings", jobId: null, section: "" }, "the list of sections");
		assert.deepEqual(parseRoute("#settings/models"), { tab: "settings", jobId: null, section: "models" });
		for (const odd of ["#settings/", "#settings/A", "#settings/../system", "#settings/a/b", "#settings/<img>"]) assert.deepEqual(parseRoute(odd), { tab: "jobs", jobId: null }, odd);
		assert.deepEqual(parseRoute(`#job/${ID}`), { tab: "jobs", jobId: ID });
		assert.equal(routeFor({ tab: "logs", jobId: null }), "#logs");
		assert.equal(routeFor({ tab: "jobs", jobId: ID }), `#job/${ID}`);
		assert.deepEqual(parseRoute(routeFor({ tab: "jobs", jobId: ID })), { tab: "jobs", jobId: ID });
		for (const odd of ["", "#", "#nope", "#constructor", "#__proto__", "#job/", "#job/../../api/system", "#job/a%2Fb", "#job/a/b", "#job/<img>"]) assert.deepEqual(parseRoute(odd), { tab: "jobs", jobId: null }, odd);
	});

	test("esc stops HTML injection from job text", () => {
		assert.equal(esc(`<img src=x onerror="alert('1')">&`), "&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;");
		assert.equal(esc(undefined), "");
	});
});

describe("panel UI files", () => {
	test("index.html is mobile ready and installable", () => {
		const html = ui("index.html");
		assert.match(html, /name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/);
		assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
		assert.match(html, /color-scheme/);
		assert.deepEqual([...html.matchAll(/data-tab="(\w+)"/g)].map((m) => m[1]), NAV, "the navigation is NAV, in order");
	});

	test("the navigation (#318): Threads, Board and Settings on every screen; Settings holds the tools (Logs, Improve, System, Docs) and opens them inside it", () => {
		assert.deepEqual(NAV, ["jobs", "board", "settings"]);
		assert.match(ui("index.html"), /data-tab="jobs"[^>]*>.*Threads<span id="waiting"/, "the job list is called Threads");
		assert.deepEqual(TOOLS.map((t: { title: string }) => t.title), ["Logs", "Improve", "System", "Docs"]);
		const tabs = ["jobs", "board", "settings", "chat", "logs", "improve", "system"];
		assert.deepEqual(tabs.map((t) => navTab(t)), ["jobs", "board", "settings", "jobs", "settings", "settings", "settings"], "a tool's screen marks Settings");
		for (const tab of NAV) assert.equal(parseRoute(`#${tab}`).tab, tab, "every item is a screen");
		assert.match(ui("core.js"), /b\.dataset\.tab === navTab\(tab\)/);
		assert.equal(RAIL, "(min-width: 960px)");
		assert.match(allCss(), /@media \(min-width: 960px\) \{\n\t:root \{ --bar: 0px; --rail: 12\.5rem; \}/, "the wide layout starts at RAIL");
		assert.doesNotMatch(ui("index.html"), /top-docs|data-tab="tools"/, "no Tools tab and no second Docs link: both are in Settings");
		const nav = sectionNav("logs");
		for (const x of SECTIONS) assert.match(nav, new RegExp(`href="#settings/${x.id}" data-sec="${x.id}">`), x.id);
		for (const t of TOOLS) assert.match(nav, new RegExp(`href="${t.href}" data-sec="${t.id}"`), t.id);
		assert.match(nav, /href="#logs" data-sec="logs" aria-current="page">/, "the tool on screen is marked");
		assert.doesNotMatch(nav, /Overview|href="#settings"[ >]/, "no list page in the side list: it is the list");
		const screens = ui("screens.js");
		for (const id of ["logs", "improve", "system"]) assert.match(screens, new RegExp(`${id}: inSettings\\("${id}", ${id}Screen\\)`), id);
		const app = ui("app.js");
		assert.match(app, /const wideSection = \(r\) => \(r\.tab === "settings" && sectionOf\(r\.section\) === "home" && matchMedia\(RAIL\)\.matches \? SECTIONS\[0\]\.id : r\.section\);/, "a wide screen opens the first section, also for a section it does not know (#319)");
		assert.match(app, /matchMedia\(RAIL\)\.addEventListener\("change"/, "and again when the window is made wide (#319)");
	});

	test("#228: a failed System check shows a line above the Jobs list, read from /api/health at most every five minutes and never waited for", () => {
		const jobs = ui("jobs.js");
		assert.match(jobs, /const HEALTH_EVERY_MS = 5 \* 60_000;/);
		assert.match(jobs, /api\("\/api\/health"\)\.then\(\(\{ checks \}\) => Object\.assign\(mine, \{ failed: checks\.filter\(\(c\) => c\.status === "fail"\)/);
		assert.match(jobs, /Could not read the setup checks: \$\{esc\(error\)\}/, "fix round 1 (M3): a failed read says so");
		assert.doesNotMatch(jobs, /class="health-line"[^>]*role=/, "fix round 1 (M11): not a live region, it is drawn at every refresh");
		assert.match(jobs, /\.finally\(\(\) => window\.dispatchEvent\(new Event\("crew:render"\)\)\)/, "the list shows first; the line comes with the answer");
		assert.match(jobs, /const names = n > 3 \? `\$\{failed\.slice\(0, 2\)\.join\(", "\)\} and \$\{n - 2\} more` : failed\.join\(", "\);/, "a long list is cut: the line stays short on a phone");
		assert.match(jobs, /: \$\{esc\(names\)\}\./, "check names go through esc");
		assert.match(jobs, /<a class="btn small" href="#system">Open System<\/a>/);
		assert.match(jobs, /<div class="stack">\n\t\t\$\{healthLine\(\)\}/, "first on the page");
	});

	test("#228: Logs rows name the job by its title, with the id after it; a deleted job by its id", () => {
		const js = ui("screens.js");
		assert.match(js, /const jobLink = \(id, titles\) => `<a href="\$\{esc\(routeFor\(\{ tab: "jobs", jobId: id \}\)\)\}">\$\{esc\(titles\.get\(id\) \?\? id\)\}<\/a>/);
		assert.match(js, /const titles = new Map\(jobs\.map\(\(j\) => \[j\.id, taskParts\(j\.task\)\.title\]\)\);/);
		assert.match(js, /\$\{jobLink\(e\.jobId, titles\)\}/, "a step row");
		assert.match(js, /\$\{jobLink\(r\.jobId, titles\)\}/, "a running row");
	});

	test("#228: Run benchmark on System shows crew bench's estimate first, then a confirm sheet, then runs exactly those jobs as a followed panel run", () => {
		const bench = ui("bench.js");
		assert.match(ui("screens.js"), /\$\{outcomesHtml\(s\.metrics\)\}\n\t\t\$\{benchSection\(\)\}/);
		assert.match(bench, /api\("\/api\/bench"\)\.then\(benchSheet, \(e\) => notify\(e\.message, true\)\)/, "the estimate before any spend");
		assert.match(bench, /<dt>Estimate<\/dt>[^]*<dt>Cap<\/dt>/);
		assert.match(bench, /plan\.estimateUsd > plan\.capUsd \?/, "the CLI's warning above the cap");
		assert.match(bench, /plan\.testsOnHost\.length \?/, "and its warning for tests on this machine");
		assert.match(bench, /<code>crew bench --jobs \$\{esc\(ids\)\} --yes<\/code>/, "the same command, for a terminal");
		assert.match(bench, /<button class="btn" data-close autofocus>Cancel<\/button><button class="btn primary" data-do="bench" data-bench-jobs="\$\{esc\(ids\)\}">Run benchmark<\/button>/, "Cancel has the focus: the run costs money");
		assert.match(bench, /Nothing to replay yet/, "an empty state, not an empty sheet");
		assert.match(ui("app.js"), /\.\.\.\(d\.benchJobs && \{ jobs: d\.benchJobs\.split\(","\) \}\) \}\);\n\t\tif \(!run\) return;\n\t\tif \(\(reason \|\| result\) && state\.notes\) delete state\.notes\[d\.id\];[^\n]*\n\t\tawait followRun\(run\.id\);/, "the job actions' path: perform, then follow the output (a thread's note went with the answer)");
	});

	test("#228: Clear finished per folder (and for the list), with a confirm; archived jobs hide until Show archived, and Put back undoes it", () => {
		const jobs = ui("jobs.js");
		assert.match(jobs, /const clearable = \(j\) => j\.next === "none" \|\| j\.status === "failed" \|\| j\.status === "over_budget";/, "same rule as the server");
		assert.match(readFileSync(new URL("../src/panel/archive.ts", import.meta.url), "utf8"), /export const clearable = \(j: Pick<JobView, "next" \| "status">\) => j\.next === "none" \|\| j\.status === "failed" \|\| j\.status === "over_budget";/);
		assert.match(jobs, /failed or over-budget job\$\{failed\.length === 1 \? "" : "s"\} will be hidden; \$\{failed\.length === 1 \? "it" : "they"\} will not be resumed or rejected/, "fix round 1 (I3): the sheet says how many failed");
		assert.match(jobs, /failed\.slice\(0, 10\)\.map\(\(t\) => `<li>\$\{esc\(t\)\}<\/li>`\)[^\n]*and \$\{failed\.length - 10\} more/, "N2: the sheet lists the failed jobs by title, 10 at most");
		assert.match(jobs, /archive\(\{ all: true, archived: false \}\)/, "fix round 1 (I1): Put all back sends one small body");
		assert.equal(isWaiting({ next: "resume", archived: true }), false, "an archived failed job is out of Needs you and the count");
		assert.equal(isWaiting({ next: "resume" }), true);
		assert.deepEqual(inboxGroups([{ id: "a", next: "resume", archived: true, status: "failed" }]).map((g) => [g.key, g.jobs.length]), [["needs", 0], ["earlier", 1]], "Show archived puts it with the finished jobs");
		assert.equal(stopText({ steps: [{ error: "old" }, { status: "done" }] }), "no error text", "fix round 1 (M9): only the last step's error");
		assert.match(jobs, /\$\{headRow\(g, `\$\{clearButton\(g\.jobs, g\.path\)\}/, "one per folder in the folder view");
		assert.match(jobs, /const visible = state\.showArchived \? jobs : jobs\.filter\(\(j\) => !j\.archived\);/);
		assert.match(jobs, /Nothing is deleted: their files stay/, "the sheet says what happens");
		assert.match(jobs, /<button class="btn" data-close autofocus>Cancel<\/button><button class="btn primary" data-archive-now>Clear finished<\/button>/);
		assert.match(jobs, /api\("\/api\/archive", body\)/);
		assert.match(jobs, /Every job is archived\. Show archived brings them back\./, "an empty list says why");
	});

	test("#228 design review: System lists failed checks first", () => {
		assert.match(ui("screens.js"), /\[\.\.\.s\.checks\]\.sort\(\(a, b\) => CHECK_ORDER\[a\.status\] - CHECK_ORDER\[b\.status\]\)/);
		assert.match(ui("screens.js"), /const CHECK_ORDER = \{ fail: 0, warn: 1, ok: 2 \};/);
	});

	test("Settings as short sections (S6, P3): a list of rows with values, each opening a page; unknown names show the list", () => {
		assert.deepEqual(SECTIONS.map((x: { id: string }) => x.id), ["approvals", "answers", "issues", "models", "spend", "rules", "house-rules", "skills", "earlier"]);
		assert.equal(sectionOf("models"), "models");
		for (const odd of ["", undefined, "home", "constructor", "nope"]) assert.equal(sectionOf(odd), "home", String(odd));
		const both0 = { skips: { plan: true, push: true }, merge: true, auto: true, summaryMinutes: 60, engineLabel: "Pi", ownModels: 0, spendLine: "", answers: 0, rulesLine: "", houseRulesLine: "" };
		const values = sectionValues({ skips: { plan: true, push: false }, merge: false, auto: true, summaryMinutes: 0, settings: { fileEnhancements: true }, engineLabel: "Claude Code", ownModels: 1, spendLine: "No cap", skipTier2: true, answers: 0, rulesLine: "Asks for everything · no allowed commands", houseRulesLine: "No rules" });
		assert.deepEqual(values, { approvals: "Claude Code · Asks before the push · Merge my PRs off · Tier 2 skipped", answers: "On · no summary", issues: "File issues on · ideas at once on · duplicates check off", models: "1 role set", spend: "No cap", rules: "Asks for everything · no allowed commands", "house-rules": "No rules", skills: "None", earlier: "None yet" });
		const withSkills = (names: string[]) => sectionValues({ ...both0, settings: { claude: { skills: names } } }).skills;
		assert.deepEqual([withSkills(["user:a", "user:b"]), withSkills(["user:a"]), withSkills([])], ["2 skills allowed", "1 skill allowed", "None"]);
		const both = { skips: { plan: true, push: true }, merge: true, auto: true, summaryMinutes: 60, engineLabel: "Pi", ownModels: 0, spendLine: "", answers: 0, rulesLine: "", houseRulesLine: "" };
		assert.equal(sectionValues({ ...both, settings: { fileIssues: false, fileEnhancements: true } }).issues, "File issues off · ideas at once off · duplicates check off", "#322: no ideas are filed with File issues off");
		assert.equal(sectionValues({ ...both, settings: {}, listMode: true }).approvals, "Pi · No approvals · Merge my PRs on · asks only for your list · Tier 2 asks you", "#322: Who is asked is on this page; ADR 0034: Tier 2 files too");
		const home = settingsHome({ ...values, approvals: `<img src=x>` });
		for (const x of SECTIONS) assert.match(home, new RegExp(`href="#settings/${x.id}"><span class="grow"><b>${x.title}</b> <span class="chip attention" data-unsaved="${x.id}" hidden>Not saved</span>`), "each section row has its Not saved mark (I1)");
		assert.doesNotMatch(home, /Applies to/, "all folders: no folder note");
		assert.match(settingsHome(values, "<b>app"), /<p class="muted">Merge my PRs, Who is asked, your Tier 2 files, Answers, Models and Rules show the values for &lt;b&gt;app \(Applies to\)\.<\/p>/, "M5: a folder scope says so");
		for (const t of TOOLS) assert.match(home, new RegExp(`href="${t.href}"><span class="grow"><b>${t.title}</b>`), `#318: the ${t.title} row`);
		assert.doesNotMatch(home, /href="#tools"|<b>Health<\/b>/, "#318: no Tools page and no Health row beside System");
		assert.ok(!home.includes("<img"), "values are escaped");
		const heads = sectionHeads();
		for (const x of SECTIONS) assert.match(heads, new RegExp(`<div data-part="${x.id}"><a class="back-link" href="#settings">← Settings</a><h2 id="s-head-${x.id}" tabindex="-1">`));
		assert.match(ui("app.js"), /\(r\.jobId \? \$\("#job-title"\) : routeFocus\(r\.tab, r\.section\)\)\?\.focus/, "a section's title gets the focus: the row you tapped is hidden");
		const js = ui("settings.js");
		assert.match(js, /if \(tab === "settings"\) return pending \?\? \$\(`#s-head-\$\{sectionOf\(section\)\}`\);/, "M2: an unknown section focuses the list's title");
		assert.match(js, /return \["logs", "improve", "system"\]\.includes\(tab\) \? \$\("#tool-head"\) : null;/, "a tool's title gets the focus");
		assert.match(ui("screens.js"), /<h2 id="tool-head" tabindex="-1">/);
	});

	test("Settings keeps one form: every section's controls are on the page, and the CSS shows only the parts of the section in the address", () => {
		const js = ui("settings.js");
		assert.match(js, /view\.dataset\.sec = sectionOf\(state\.section\)/);
		const parts = new Set([...js.matchAll(/part\("([a-z0-9 -]+)"/g)].flatMap((m) => m[1].split(" ")));
		assert.deepEqual([...parts].sort(), SECTIONS.map((x: { id: string }) => x.id).filter((x: string) => x !== "home").sort(), "every section has parts, and no part names an unknown one");
		const css = ui("settings.css");
		assert.match(css, /\.settings \[data-part\] \{ display: none; \}/);
		for (const id of ["home", ...SECTIONS.map((x: { id: string }) => x.id)]) assert.match(css, new RegExp(`#view\\[data-sec="${id}"\\] \\[data-part~="${id}"\\]`), id);
		assert.match(js, /part\("approvals answers issues models spend rules", `<p id="s-error" class="bad-text" role="alert"><\/p>\n\t\t<div class="row save-row"><button class="btn primary" data-save-settings>Save changes<\/button><p id="s-also" class="muted" aria-live="polite" hidden><\/p><\/div>`\)/, "one Save changes, on every page with a field it saves, with Also saves beside it (I1)");
		assert.match(js, /if \(shown\?\.key === scope && !shown\.stale && unsavedSections\(\)\.size\) return shown\.html;/, "I2: with an unsaved change, a refresh or a section change keeps the page on screen");
		assert.match(js, /if \(shown && view\.querySelector\("\.settings"\)\) carryUnsaved\(/, "#238: a redraw that fetches again keeps what you typed");
		assert.match(ui("app.js"), /recaptureUnsaved\(\);[^\n]*\n\t\tpaint\(html\);\n\t\trestoreUnsaved\(\);/, "#264: what you typed while the page was read is taken just before the paint");
		assert.match(js, /addEventListener\("beforeunload", \(ev\) => \{\n\tif \(!unsavedSections\(\)\.size\) return;\n\tev\.preventDefault\(\);/, "#264: a reload or a closed tab asks while a change is not saved");
		assert.match(js, /history\.replaceState\(null, "", target \|\| location\.pathname \+ location\.search\);\n\tdispatchEvent\(new HashChangeEvent\("hashchange"\)\);/, "#264: the move takes the history entry the leave prompt held: no extra Settings entry");
		assert.doesNotMatch(js, /location\.hash = target;/);
		assert.match(js, /\.\.\.tier2PathsChange\(\$\("#s-tier2-paths"\)\.value, JSON\.parse\(\$\("#s-tier2-paths"\)\.dataset\.initial\)\)/, "ADR 0034: Save changes saves your Tier 2 files, only when they changed");
		assert.match(js, /"s-tier2-paths"\]\.includes\(el\.id\)/, "ADR 0034: they belong to the folder Applies to names");
		assert.match(js, /state\.settingsScope \? \{\} : \{ \.\.\.changedSwitch\("s-skip-tier2", "skipTier2"\), \.\.\.tier2PathsChange\(\$\("#s-tier2-except"\)\.value, JSON\.parse\(\$\("#s-tier2-except"\)\.dataset\.initial\), "skipTier2Except"\) \}/, "ADR 0034: Skip Tier 2 rules and its exceptions are for all folders");
		assert.match(new RegExp("export async function saveSettingsForm\\([^]*?\\n\\}").exec(js)![0], /state\.settingsShown = null;/, "Save changes: drawn again from what it saved, nothing carried");
		for (const f of ["removePrecedent"]) assert.match(new RegExp(`export async function ${f}\\([^]*?\\n\\}`).exec(js)![0], /redrawKeepingChanges\(\);/, `${f}: drawn again, with the unsaved changes kept`);
		assert.match(ui("riskmap-edit.js"), /redrawKeepingChanges\(\);[^\n]*\n\twindow\.dispatchEvent\(new Event\("crew:render"\)\);\n\}\nlet saving/, "Remove and Put back draw again too, with them kept");
		assert.match(new RegExp("export async function leaveChoice\\([^]*?\\n\\}").exec(js)![0], /if \(target === null\) return;[^\n]*\n\tleaveTo = null;/, "#238 review: a second tap on Save or Discard does nothing, so the next leave still asks");
		assert.match(js, /if \(spend\.error\) return failOn\(spend\.error, "#s-spend-cap"\);/, "a failed save goes to its field's section and field");
		assert.match(js, /part\("approvals answers models rules house-rules", `<label for="s-scope">Applies to<\/label>/, "Applies to on the pages it scopes");
	});

	test("Settings help: at most 2 short lines per control, the rest behind Learn more, and every Learn more opens a real heading", () => {
		const files = ["settings.js", "merge.js", "layers.js", "budget.js", "riskmap.js", "settings-sections.js"].map(ui);
		const lines = files.flatMap((f) => [...f.matchAll(/<p class="when-(?:on|off)[^"]*" id="[^"]+">([^<$]*)<\/p>/g), ...f.matchAll(/switchRow\("[^"]+", "[^"]+", "([^"]+)", "([^"]+)"/g)].flatMap((m) => m.slice(1)));
		assert.ok(lines.length >= 14, `found ${lines.length} lines`);
		assert.match(ui("settings.css"), /\.learn-row a \{ display: inline-flex; align-items: center; min-height: var\(--tap\); \}/, "M3: a Learn more on its own line is 44 px");
		for (const f of files) assert.doesNotMatch(f, /<p>\$\{learnMore/, "a Learn more alone in its paragraph has the learn-row class");
		for (const l of lines) assert.ok(l.length <= 75, `${l.length} characters, over two lines beside a switch on a phone: ${l}`);
		assert.match(autoMergeSection({}), /<p class="when-on warn" id="s-merge-on">Crew merges its own PRs when checks pass\. Label crew:hold to stop one\.<\/p>/, "M6: how to stop one merge, next to the switch");
		assert.match(autoMergeSection({}), /<p class="when-on" id="s-merge-scope">Not issue, CI, fix or list jobs, nor one you approved a step in\.<\/p>/, "#262: the on-text names what auto merge leaves out");
		assert.match(autoMergeSection({}), /<p class="when-on" id="s-merge-skip">Unless you chose Merge it for me on that job\.<\/p>/, "#276 review M3, ADR 0028: a job set to Merge it for me is merged although you approved a step");
		assert.match(autoMergeSection({}), /aria-describedby="s-merge-off s-merge-on s-merge-scope s-merge-skip"/);
		assert.doesNotMatch(autoMergeSection({}) + layersSection({}), /<details/, "the rules are in the handbook now, not folded into the form");
		const chapter = (c: string) => readFileSync(new URL(`../docs/handbook/${c}.md`, import.meta.url), "utf8");
		const links = new Set(files.flatMap((f) => [...f.matchAll(/(?:learnMore\("|\/docs#|doc: ")([\w-]+)\/([\w-]+)"/g)].map((m) => `${m[1]}/${m[2]}`)));
		assert.ok(links.size >= 12, [...links].join(" "));
		for (const l of links) {
			const [c, id] = l.split("/");
			assert.ok([...chapter(c).matchAll(/^#{1,4} (.+)$/gm)].some((m) => headingId(m[1].replace(/[`*]/g, "")) === id), `no heading for ${l}`);
		}
		assert.match(learnMore("panel/models", "Models"), /^<a href="\/docs#panel\/models" target="_blank" rel="noopener">Learn more<span class="sr"> about Models<\/span><\/a>$/);
		assert.match(chapter("panel"), /`crew:hold`/, "how to stop one merge moved to the handbook");
		assert.match(chapter("how-it-works"), /Deny and continue \(#221\)/);
	});

	test("#227 soft fail: with no model list, Models says so in one line and the fields still take a typed name", () => {
		const js = ui("settings.js");
		assert.match(js, /\$\{modelsError \? `<p class="note warn" id="s-models-error" role="status">Could not read models\. Type a model name\.<\/p>` : ""\}/);
		assert.match(js, /modelRows\("s", ROLE_ROWS, .*, true, modelChoices\)/, "the list is empty, the fields stay text fields (modelSelect)");
	});

	test("css: safe areas, dark mode, 44px targets, no fixed width over the screen", () => {
		const css = allCss();
		assert.match(css, /env\(safe-area-inset-bottom\)/);
		assert.match(css, /--bg: light-dark\(/);
		assert.match(css, /:root\[data-theme="dark"\] \{ color-scheme: dark; \}/);
		assert.match(css, /--tap: 44px/);
		assert.match(css, /\n\.fab \{ width: 100%; min-height: var\(--tap\);/);
		assert.doesNotMatch(css, /\.fab \{[^}]*position: fixed/, "#228: New job is in the page's flow, so it never covers a card's buttons");
		assert.match(css, /@media \(max-width: 639px\) \{ \.action-bar \{ position: static; box-shadow: none; \} \}/, "#228: on a phone the decision box is under its text, not over it");
		assert.match(css, /\nmain:focus, \[tabindex="-1"\]:focus \{ outline: none; \}/, "#228: no ring on a heading only code focuses; :focus-visible keeps it for every control");
		assert.match(css, /\n:focus-visible \{ outline: 3px solid var\(--active\);/);
		assert.match(css, /\.form-2 \{ display: grid; grid-template-columns: minmax\(0, 1fr\);/, "#228: a long menu option does not widen the New job form");
		assert.match(css, /\.sheet-body:has\(> \.sheet-foot\) \{ padding-bottom: 0; \}/, "#228: no text under the sticky footer");
		const fixed = [...css.matchAll(/(?<=[\s;{])(?:min-)?width:\s*(\d+)px/g)].map((m) => Number(m[1]));
		assert.ok(fixed.every((w) => w <= 320), `fixed widths: ${fixed}`);
		assert.doesNotMatch(css, /width:\s*\d+vw/);
		assert.match(css, /\n\.theme-seg \.seg-btn \{[^}]*min-width: var\(--tap\)/, "the theme buttons are 44 px wide");
		assert.doesNotMatch(css, /theme-seg \.seg-btn[^{]*\{[^}]*min-height: 2\.25rem/, "and 44 px high, also with a mouse");
		assert.doesNotMatch(css, /min-height: 2\.25rem|button\.bcard-title \{ min-height: 0/, "#228: no control below 44 px high, with a mouse either");
		assert.match(css, /\.role-suggest button\.link \{ min-height: var\(--tap\);/, "#228: the models' Use buttons");
		assert.match(css, /\.setting:not\(\.col\):has\(> select\.field\) \{ flex-wrap: wrap; \}/, "#397: a Pick for row wraps, the menu drops under its label on a narrow screen");
		assert.match(css, /\.setting:not\(\.col\) > select\.field \{ flex: 1 1 12rem; width: auto;/, "#397: the menu beside text does not take the whole row, so the label never breaks letter by letter");
	});

	test("app.js: branch picker has a label, the chosen branch is sent, run output goes through linkify", () => {
		const js = uiCode();
		assert.match(js, /<label for="pr-base">/);
		assert.match(js, /<select id="pr-base"/);
		assert.match(js, /d\.base && \{ base: d\.base \}/);
		assert.doesNotMatch(js, /out\.innerHTML = (?!html)/, "run output is written only as linkify's safe HTML");
		assert.match(js, /const html = linkify\(/);
	});

	test("app.js: the resume sheet asks for the new cost cap and sends it, with crew's own limit", () => {
		const js = uiCode();
		assert.match(js, /<label for="cost-cap">/);
		assert.match(js, /costCap && \{ costCap: costCap === "unlimited" \? costCap : Number\(costCap\) \}/, "a number, or the word from the No job cap box (#396)");
		assert.equal(MAX_COST_CAP_USD, CONFIG_MAX);
	});

	test("app.js: Accept never depends on the branch list; crew checks the branch before it pushes", () => {
		const js = uiCode();
		assert.match(js, /const acts = actionsFor\(j\);/);
		assert.match(js, /state\.prBase = "";/, "no choice sends no --base: the job's own base, else the repo's default (#41)");
		assert.match(js, /stops without pushing/);
	});

	test("app.js: the push output button follows the live run, whichever action started it", () => {
		const js = uiCode();
		assert.match(js, /j\.status === "pushing" && j\.liveRun/);
		assert.doesNotMatch(js, /r\.action === "approve"/);
	});

	test("app.js: a status change during a render or under a sheet still reaches the screen", () => {
		const js = uiCode();
		assert.match(js, /if \(rendering\) \{\s*renderAgain = true;/);
		assert.match(js, /if \(renderAgain\)/);
		assert.match(js, /"close" in d\) \{\s*closeSheet\(\);\s*return render\(\);/);
		assert.match(js, /es\.onopen/);
	});

	test("app.js: new job dialog has labelled CI and skip checkboxes and sends them", () => {
		const js = uiCode();
		assert.match(js, /<label for="nj-ci">/);
		assert.match(js, /<label for="nj-skip">/);
		assert.match(js, /action: "run", repo, ci, \.\.\.flags, profile: skip \? "crew-plain" : "crew"/);
		assert.match(js, /\.\.\.\(issue \? \{ issue \} : \{ task \}\)/);
		assert.match(js, /esc\(n\.text\)/);
	});

	test("app.js: new job dialog says what each box does when off and when on", () => {
		const js = uiCode();
		const help = (id: string) => {
			assert.match(js, new RegExp(`id="${id}" aria-describedby="${id}-help"`));
			const text = js.match(new RegExp(`<div id="${id}-help"[^]*?</div>`))?.[0] ?? "";
			assert.match(text, /<b>Off:<\/b>/);
			assert.match(text, /<b>On:<\/b>/);
			return text;
		};
		const ci = help("nj-ci");
		assert.match(ci, /after the plan and before the push/);
		assert.doesNotMatch(ci, /Sphinx/);
		assert.match(ci, /draft PR/);
		assert.match(ci, /Tier 2/);
		assert.match(ci, /uncommitted/);
		const skip = help("nj-skip");
		assert.match(skip, /northernaut-pi/);
		assert.match(skip, /plain Pi/);
		assert.match(skip, /Approve and Resume/);
		assert.match(skip, /every step/);
	});

	test("sheets are native modal dialogs: Esc, focus trap and a page that cannot be reached behind them", () => {
		const js = uiCode();
		assert.match(js, /<dialog class="sheet/);
		assert.match(js, /\.showModal\(\)/);
		assert.match(js, /querySelector\("\[autofocus\]"\) \?\? root\.querySelector\("button, textarea, input, select"\)\)\?\.focus\(\)/, "focus goes to a control, not the scrolling body");
		assert.doesNotMatch(js, /aria-modal/, "showModal already makes the page inert");
		assert.match(allCss(), /::backdrop/);
	});

	test("a refresh keeps what you are doing: filters keep focus, and an unchanged page is not rebuilt", () => {
		const js = uiCode();
		assert.match(js, /html === painted/);
		assert.match(ui("app.js"), /if \(key && !view\.contains\(document\.activeElement\)\) \(view\.querySelector\(key\) \?\? viewHeading\(\)\)\?\.focus\(\{ preventScroll: true \}\);/, "a control that is gone after the refresh (a card that left Needs you) hands the focus to the heading, not to the body");
		assert.match(ui("core.js"), /const h = view\.querySelector\("h2, h1"\);\n\th\?\.setAttribute\("tabindex", "-1"\);/);
		assert.match(ui("core.js"), /\?\.close\(\);\n[^\n]*\n\tif \(document\.activeElement === document\.body\) viewHeading\(\)\?\.focus\(\{ preventScroll: true \}\);/, "also when a sheet closes after its card is gone");
		assert.match(ui("jobs.js"), /<h2 class="group-title" id="g-\$\{g\.key\}" tabindex="-1">/, "a heading the refresh draws again can take the focus back");
		assert.match(js, /\[data-results\]/);
		assert.match(js, /\$\("#f-q"\)\.value = "";/, "Clear filters also clears a box that keeps the focus");
		for (const id of ["b-max", "i-job"]) assert.match(js, new RegExp(`"${id}"`), `${id} survives a refresh`);
	});

	test("the whole page is not a live region; short messages are", () => {
		const html = ui("index.html");
		assert.doesNotMatch(html, /<main[^>]*aria-live/, "every refresh would read the whole page aloud");
		assert.match(html, /id="toast"[^>]*role="status"/);
		assert.match(html, /<p id="live" class="sr" aria-live="polite" aria-atomic="true"><\/p>/, "a change of the waiting count is said once");
		assert.match(ui("core.js"), /if \(live\.dataset\.n !== undefined && live\.dataset\.n !== String\(n\)\)/, "not at every refresh, and not on the first paint");
	});

	test("a failed start keeps the form and the text you typed", () => {
		const js = uiCode();
		assert.match(js, /id="nj-error"/);
		const start = js.slice(js.indexOf("async function startJob"), js.indexOf('document.addEventListener("click"', js.indexOf("async function startJob")));
		assert.ok(start.indexOf("dialog.remove()") > start.indexOf("await perform("), "the options reset only after the start worked");
		assert.ok(start.indexOf('$("#nj-task").value = ""') > start.indexOf("if (!run) return;"), "a failed start keeps the task");
		assert.match(js, /state\.draftTask/);
	});

	test("jobs are real links, nav icons are SVG, and the wide layout drops the phone tab bar", () => {
		assert.match(uiCode(), /<a class="card-link" href="\$\{href\}"/);
		assert.match(ui("jobs.js"), /const href = esc\(routeFor\(/);
		const html = ui("index.html");
		assert.equal((html.slice(html.indexOf('<nav class="tabs"')).match(/<svg/g) ?? []).length, NAV.length);
		assert.doesNotMatch(html, /[▤◫≡⚙]/);
		const css = allCss();
		assert.match(css, /@media \(min-width: 960px\)[^]*--rail/);
		assert.match(css, /@media \(min-width: 768px\) \{\n\t\.split \{/, "two panes from 768 px up");
		assert.match(ui("core.js"), /const SPLIT = "\(min-width: 768px\)";/, "the script splits at the same width");
		assert.match(css, /--bar: 0px/);
	});

	test("handbook page: chapter list and headings on a wide screen, and a link in the same chapter does not reload it", () => {
		const html = ui("docs.html");
		for (const id of ["chapter", "chapters", "toc"]) assert.match(html, new RegExp(`id="${id}"`));
		const js = ui("docs.js");
		assert.match(js, /if \(slug === loaded\) return goToAnchor\(anchor\);/);
		assert.match(js, /setAttribute\("aria-current", "page"\)/);
		assert.match(js, /if \(ok\) loaded = slug;/, "a chapter that failed can be asked for again");
		const css = allCss();
		assert.match(css, /@media \(min-width: 960px\)[^]*\.docs-page #chapter \{ display: none; \}/);
		assert.match(css, /main:focus[^{]*\{ outline: none; \}/, "code moves the focus to main: no ring around the page");
	});

	test("navigation: clear of the notch, clear of the banner, and the current tab is not marked by colour alone", () => {
		const css = allCss();
		assert.match(css, /\n\.top \{[^}]*env\(safe-area-inset-top\)/, "the sticky header holds the inset, or it slides under the notch");
		assert.doesNotMatch(css, /\nbody \{[^}]*env\(safe-area-inset-top\)/);
		assert.match(css, /--top: calc\(57px \+ env\(safe-area-inset-top\)\)/);
		assert.match(css, /\.split-list \{[^}]*top: calc\(var\(--top\) \+ var\(--banner/, "the warning banner must not cover the filters");
		assert.match(css, /aria-current="page"\]::before \{ content/);
		assert.match(css, /@media \(max-height: 500px\) and \(max-width: 959px\)/);
		const label = /\n\.tabs button \{[^}]*font-size: ([\d.]+)rem/.exec(css);
		assert.ok(Number(label?.[1]) >= 0.75, "tab labels are at least 12 px");
		assert.match(ui("index.html"), /<a class="brand" href="#jobs">/);
	});

	test("manifest is valid", () => {
		const m = JSON.parse(ui("manifest.webmanifest"));
		assert.equal(m.display, "standalone");
		assert.equal(m.start_url, "/");
		assert.ok(m.icons.length >= 1);
	});

	test("app.js never writes untrusted text without esc and never uses eval", () => {
		const js = uiCode();
		assert.doesNotMatch(js, /\beval\(|new Function\(/);
		assert.doesNotMatch(js, /\$\{(?:j|s|e|r|c|k|x|w)\.(?:task|output|error|text|note|prUrl|description|detail|hint|name|why|branch)\}/);
	});
});

describe("panel folders", () => {
	test("a worktree job belongs to the checkout it came from", () => {
		assert.equal(jobFolder({ repo: "/h/.crew/worktrees/crew-x", baseRepo: "/h/p/app" }), "/h/p/app");
		assert.equal(jobFolder({ repo: "/h/p/app" }), "/h/p/app");
	});

	test("a folder's name is its last part, with either slash", () => {
		assert.equal(folderName("/h/p/app/"), "app");
		assert.equal(folderName("C:\\p\\app"), "app");
	});

	test("groups by folder, with the jobs that wait for you first", () => {
		const j = (id: string, repo: string, next: string) => ({ id, repo, next, status: next === "approve" ? "needs_human" : "working" });
		const groups = groupByFolder([j("a", "/p/one", "watch"), j("b", "/p/two", "watch"), j("c", "/p/one", "approve")]);
		assert.deepEqual(groups.map((g: { title: string }) => g.title), ["one", "two"]);
		assert.deepEqual(groups[0].jobs.map((x: { id: string }) => x.id), ["c", "a"]);
		assert.equal(groups[0].path, "/p/one");
	});

	test("two folders with one name stay two groups", () => {
		const groups = groupByFolder([{ id: "a", repo: "/x/app", next: "watch" }, { id: "b", repo: "/y/app", next: "watch" }]);
		assert.equal(groups.length, 2);
	});

	test("a path under the root is shortened; a look-alike or an outside path is not", () => {
		assert.equal(tildePath("/h/omi/p/app", "/h/omi"), "~/p/app");
		assert.equal(tildePath("/h/omi", "/h/omi"), "~");
		assert.equal(tildePath("/h/omi2/app", "/h/omi"), "/h/omi2/app");
		assert.equal(tildePath("/srv/app", "/h/omi"), "/srv/app");
	});

	test("breadcrumbs stop at the root, and each one opens its own level", () => {
		assert.deepEqual(folderCrumbs("/h/omi", "/h/omi"), [{ name: "~", path: "/h/omi" }]);
		assert.deepEqual(folderCrumbs("/h/omi/p/p", "/h/omi"), [{ name: "~", path: "/h/omi" }, { name: "p", path: "/h/omi/p" }, { name: "p", path: "/h/omi/p/p" }]);
	});

	test("the picker's box: a path goes there, any other text filters", () => {
		assert.equal(typedPath("~/p/app", "/h/omi"), "/h/omi/p/app");
		assert.equal(typedPath("~", "/h/omi"), "/h/omi");
		assert.equal(typedPath("/srv/app", "/h/omi"), "/srv/app");
		assert.equal(typedPath("C:\\p", "/h/omi"), "C:\\p");
		assert.equal(typedPath("app", "/h/omi"), null);
		assert.equal(typedPath("~app", "/h/omi"), null);
		assert.deepEqual(matchFolders(["Crew", "flash"], "cre"), ["Crew"]);
	});

	test("recent folders: this device first, no duplicates", () => {
		assert.deepEqual(recentFolders(["/b", "/a"], ["/a", "/c"]), ["/b", "/a", "/c"]);
	});
});

describe("panel board filter", () => {
	const issue = (number: number, title: string, labels: string[], body = "") => ({ number, title, labels, body });
	const f = (q = "", labels: string[] = []) => ({ q, labels });

	test("the search reads number, title, body and labels, every word, any case", () => {
		const i = issue(12, "Fix Login", ["bug"], "the token expires");
		for (const q of ["", "login", "FIX login", "#12", "token", "bug", "token bug"]) assert.ok(issueMatches(i, f(q)), q);
		for (const q of ["logout", "login zzz", "#13"]) assert.ok(!issueMatches(i, f(q)), q);
	});

	test("chosen labels must all be on the issue", () => {
		const i = issue(1, "a", ["bug", "area: gate"]);
		assert.ok(issueMatches(i, f("", ["bug"])));
		assert.ok(issueMatches(i, f("", ["bug", "area: gate"])));
		assert.ok(!issueMatches(i, f("", ["bug", "ux"])));
		assert.ok(!issueMatches({ number: 2, title: "b" } as never, f("", ["bug"])), "an issue with no labels fails a label filter");
	});

	test("a job takes the labels of its issue; a PR is only searched", () => {
		const j = { id: "j1" };
		assert.ok(jobMatches(j, "Add filters", issue(5, "x", ["ux"]), f("filters", ["ux"])));
		assert.ok(!jobMatches(j, "Add filters", issue(5, "x", ["bug"]), f("", ["ux"])));
		assert.ok(!jobMatches(j, "Add filters", undefined, f("", ["ux"])), "a job with no known issue fails a label filter");
		const p = { number: 9, title: "Board search", author: "ann", head: "crew/9" };
		assert.ok(prMatches(p, f("board ann")));
		assert.ok(prMatches(p, f("", ["ux"])), "labels do not hide PRs");
		assert.ok(!prMatches(p, f("zzz")));
	});

	test("labels sit in groups by their prefix, General first, each with its issue count", () => {
		const issues = [issue(1, "a", ["bug", "area: gate", "priority: high"]), issue(2, "b", ["area: gate", "area: panel"])];
		assert.deepEqual(labelGroups(issues, ["zeta"]).map((g) => g.group), ["General", "area", "priority"]);
		assert.deepEqual(labelGroups(issues, []).find((g) => g.group === "area")?.labels, [{ name: "area: gate", count: 2 }, { name: "area: panel", count: 1 }]);
		assert.deepEqual(labelGroups(issues, ["zeta"])[0]?.labels.map((l: { name: string }) => l.name), ["bug", "zeta"], "a chosen label nobody carries stays, so it can be turned off");
		assert.deepEqual(boardLabels([issue(1, "a", ["b", "a"]), issue(2, "c", ["a"])], ["z"]), ["a", "b", "z"]);
	});

	test("the sheet ticks the chosen labels and escapes names", () => {
		const html = labelSheetHtml([issue(1, "a", ["bug", "<b>x"])], ["bug"]);
		assert.match(html, /data-bl="bug" checked/);
		assert.doesNotMatch(html, /data-bl="&lt;b&gt;x" checked/);
		assert.match(html, /data-bl="&lt;b&gt;x"/);
		assert.match(html, /id="bl-q"/);
		assert.match(html, /data-close>Show issues/);
	});

	test("the bar has search and a Labels button with a count; chosen labels show with a remove button, outside data-results", () => {
		assert.deepEqual([toggled(["a"], "b"), toggled(["a", "b"], "a")], [["a", "b"], ["b"]]);
		assert.ok(!isFiltering(f(" ")) && isFiltering(f("x")) && isFiltering(f("", ["a"])));
		const bar = filterBar([issue(1, "a", ["bug"])], f("q", ["bug"]), 1, 4);
		assert.match(bar, /id="b-q"[^>]*value="q"/);
		assert.match(bar, /data-board-labels[^>]*>Labels <span class="badge"[^>]*>1</);
		assert.match(bar, /data-board-label="bug"[^>]*aria-label="Remove label bug"/);
		assert.match(bar, /1 of 4 issues/);
		assert.match(bar, /data-board-clear/);
		const idle = filterBar([], f(), 0, 0);
		assert.doesNotMatch(idle, /data-board-clear|sel-row|badge/);
		assert.doesNotMatch(bar, /data-results/);
	});
});

describe("panel board columns", () => {
	const j = (o: object) => ({ id: "j1", repo: "/r", branch: "crew/1", status: "working", costTotal: 0, costCap: 5, ...o });
	const i = (number: number) => ({ number, title: `i${number}`, blockers: [] });
	const p = (number: number, head: string) => ({ number, head });

	test("every job status has a column", () => {
		for (const status of ["planning", "awaiting_plan_approval", "reproducing", "working", "reviewing", "awaiting_push_approval", "pushing", "needs_human", "proposal", "ready", "over_budget", "failed"]) {
			assert.equal(boardColumns([j({ status })], [], []).progress.length, 1, status);
		}
		for (const status of ["done", "cancelled"]) assert.equal(boardColumns([j({ status })], [], []).progress.length, 0, status);
	});

	test("an issue leaves To do while a job works on it, and comes back when it is cancelled", () => {
		assert.deepEqual(boardColumns([j({ issue: 1 })], [i(1), i(2)], []).todo.map((x: { number: number }) => x.number), [2]);
		assert.deepEqual(boardColumns([j({ issue: 1, status: "cancelled" })], [i(1)], []).todo.map((x: { number: number }) => x.number), [1]);
	});

	test("a PR is marked fixing while a fix job pushes to its branch", () => {
		const c = boardColumns([j({ branch: "crew/9", pushTo: "feat" }), j({ id: "j2", branch: "crew/2", pushTo: "old", status: "done" })], [], [p(1, "feat"), p(2, "old"), p(3, "other")]);
		assert.deepEqual(c.prs.map((x: { fixing: boolean }) => x.fixing), [true, false, false]);
	});

	test("a CI job's issue counts too", () => {
		assert.equal(jobIssue({ ci: { issue: "o/r#12" } }), 12);
		assert.equal(boardColumns([j({ ci: { issue: "o/r#1" } })], [i(1)], []).todo.length, 0);
	});

	test("a done job's issue shows only as its PR, and the PR links the job", () => {
		const c = boardColumns([j({ issue: 1, status: "done" })], [i(1)], [p(7, "crew/1"), p(8, "other")]);
		assert.equal(c.todo.length, 0);
		assert.equal(c.prs[0].job.id, "j1");
		assert.equal(c.prs[1].job, undefined);
	});

	test("a done job with no open PR leaves the issue in To do, marked so it cannot start again", () => {
		const c = boardColumns([j({ issue: 1, status: "done" })], [i(1)], []);
		assert.equal(c.todo[0].job.id, "j1");
	});

	test("an issue assigned to me moves from To do to Assigned to me, and the compare ignores case", () => {
		const mine = (o: object) => ({ ...i(1), assignees: ["Me"], ...o });
		const other = { ...i(2), assignees: ["bob"] };
		const c = boardColumns([], [mine({}), other, i(3)], [], "me");
		assert.deepEqual(c.mine.map((x: { number: number }) => x.number), [1]);
		assert.deepEqual(c.todo.map((x: { number: number }) => x.number), [2, 3]);
		assert.deepEqual(boardColumns([], [mine({ assignees: ["bob", "ME"] })], [], "me").mine.length, 1);
	});

	test("with no known login, Assigned to me is empty and To do keeps every issue", () => {
		const c = boardColumns([], [{ ...i(1), assignees: ["me"] }, i(2)], []);
		assert.equal(c.mine.length, 0);
		assert.equal(c.todo.length, 2);
		assert.equal(boardColumns([], [{ ...i(1), assignees: ["me"] }], [], "").mine.length, 0);
	});

	test("an issue held by a job is in neither issue column, and a done job with no PR keeps its note in Assigned to me", () => {
		const mine = { ...i(1), assignees: ["me"] };
		const held = boardColumns([j({ issue: 1 })], [mine], [], "me");
		assert.equal(held.mine.length + held.todo.length, 0);
		const done = boardColumns([j({ issue: 1, status: "done" })], [mine], [], "me");
		assert.equal(done.mine[0].job.id, "j1");
		assert.equal(done.todo.length, 0);
	});

	test("an in-progress job says whether its issue is assigned to me, from GitHub's assignees", () => {
		const issues = [{ ...i(1), assignees: ["Me"] }, { ...i(2), assignees: ["bob"] }, i(3)];
		const c = boardColumns([j({ id: "a", issue: 1 }), j({ id: "b", issue: 2 }), j({ id: "c", issue: 3 }), j({ id: "d" })], issues, [], "me");
		assert.deepEqual(c.progress.map((x: { assignedToMe: boolean }) => x.assignedToMe), [true, false, false, false]);
		assert.equal(boardColumns([j({ issue: 1 })], issues, [], "").progress[0].assignedToMe, false);
	});

	test("the in-progress card shows the assigned chip", () => {
		assert.match(ui("board.js"), /j\.assignedToMe \?[^\n]*Assigned to you/);
	});

	test("a PR card shows who it is assigned to, as chips: you, then the others", () => {
		const code = ui("board.js");
		assert.match(code, /function prCard\(p, me\)[^]*?\$\{assigneeChips\(p\.assignees, me\)\}/);
		assert.match(code, /const assigneeChips = [^\n]*Assigned to you[^\n]*Assigned to \$\{esc\(others\.join\(", "\)\)\}/);
		assert.match(code, /cols\.prs\.filter\([^\n]*\.map\(\(p\) => prCard\(p, gh\.viewer\)\)/);
	});

	test("the CI chip says it in words", () => {
		assert.deepEqual(ciChip({ state: "passing", checks: [] }), { text: "Checks pass", tone: "good" });
		assert.deepEqual(ciChip({ state: "failing", checks: [{ state: "failed" }, { state: "passed" }] }), { text: "1 failing", tone: "bad" });
		assert.equal(ciChip({ state: "none", checks: [] }).text, "No checks");
	});

	test("only https links survive", () => {
		assert.equal(httpsUrl("https://github.com/o/r"), "https://github.com/o/r");
		assert.equal(httpsUrl("javascript:alert(1)"), undefined);
		assert.equal(httpsUrl(undefined), undefined);
	});
});

describe("panel theme", () => {
	/** Runs the real script against a stand-in page. */
	const boot = (stored: string | null) => {
		const store = new Map(stored === null ? [] : [["crew.theme", stored]]);
		const handlers: Record<string, (ev?: unknown) => void> = {};
		const documentElement = { dataset: {} as Record<string, string> };
		const meta = { content: "", media: "(prefers-color-scheme: dark)" };
		const document = { documentElement, querySelectorAll: (q: string) => (q.includes("meta") ? [meta] : []), addEventListener: (name: string, fn: (ev?: unknown) => void) => (handlers[name] = fn) };
		const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) };
		runInNewContext(ui("theme.js"), { document, localStorage });
		const click = (choice: string) => handlers.click({ target: { closest: () => ({ dataset: { themeChoice: choice } }) } });
		return { documentElement, meta, store, click };
	};

	test("a saved theme applies at once; nothing saved, or anything unknown, leaves it to the system", () => {
		assert.equal(boot("dark").documentElement.dataset.theme, "dark");
		assert.equal(boot("dark").meta.content, "#0e1013");
		assert.equal(boot(null).documentElement.dataset.theme, undefined);
		assert.equal(boot("x\" onload=").documentElement.dataset.theme, undefined);
		assert.equal(boot(null).meta.content, "#0e1013", "system: this meta keeps its own colour for its media query");
	});

	test("a choice is saved, and System goes back to following the device", () => {
		const page = boot("light");
		page.click("dark");
		assert.equal(page.documentElement.dataset.theme, "dark");
		assert.equal(page.store.get("crew.theme"), "dark");
		page.click("system");
		assert.equal(page.documentElement.dataset.theme, undefined);
		assert.equal(page.store.get("crew.theme"), "system");
	});

	test("both pages load it before they draw, with all three choices in the header", () => {
		for (const page of ["index.html", "docs.html"]) {
			const html = ui(page);
			assert.ok(html.indexOf('src="/theme.js"') < html.indexOf("</head>"), page);
			assert.doesNotMatch(html, /<script src="\/theme\.js"[^>]*(defer|async|module)/, page);
			for (const choice of ["light", "dark", "system"]) assert.match(html, new RegExp(`data-theme-choice="${choice}"`), page);
		}
		assert.match(readFileSync(new URL("../src/panel/ui/sw.js", import.meta.url), "utf8"), /"\/theme\.js"/);
	});
});

describe("panel board layout", () => {
	test("the page stops at the screen and each column scrolls by itself, keeping its place through a refresh", () => {
		const css = allCss();
		assert.match(css, /body:has\(\.board\) \{ height: 100dvh; overflow: hidden;/);
		assert.match(css, /\.board-col-body \{[^}]*min-height: 0; overflow-y: auto;/);
		assert.match(ui("board.js"), /class="board-col-body" data-scroll="col-\$\{key\}"/);
		assert.match(ui("board.js"), /class="kanban" data-scroll="kanban"/);
		assert.match(ui("app.js"), /el\.scrollTo\(left, top\)/);
	});
	test("pulling down inside a scrolled column scrolls it, and does not reload the page", () => {
		assert.match(ui("live.js"), /closest\?\.\("\[data-scroll\]"\)\?\.scrollTop/);
	});
});

describe("panel board cards", () => {
	test("the Board has an Assigned to me column, and a card marks other people's issues with a chip", () => {
		const code = ui("board.js");
		assert.match(code, /boardColumn\("mine", "Assigned to me"/);
		assert.match(code, /boardColumns\(b\.jobs, gh\.issues, gh\.prs, gh\.viewer\)/);
		assert.match(code, /<span class="chip attention">Assigned to /);
		assert.match(allCss(), /repeat\(4, minmax\(0, 1fr\)\)/);
	});
	test("Start job has two labelled switches for this job only, from Settings for an issue you wrote and off for another's, and sends only the ones turned on (#123, ADR 0042)", () => {
		const code = ui("board.js");
		for (const k of ["plan", "push"]) {
			assert.match(code, new RegExp(`<label for="si-skip-${k}">Skip ${k} approval</label>`));
			assert.match(code, new RegExp(`<input type="checkbox" role="switch" id="si-skip-${k}" class="switch" aria-describedby="si-skip-${k}-off si-skip-${k}-on si-skip-note si-text-note"\\$\\{on\\.${k} \\? " checked" : ""\\}>`), "checked only from Settings, and only for your own issue");
		}
		assert.match(code, /\$\("#si-skip-plan"\)\?\.checked && \{ skipPlanApproval: true \}/);
		assert.match(code, /\$\("#si-skip-push"\)\?\.checked && \{ skipPushApproval: true \}/);
		assert.match(ui("app.js"), /perform\(takeStartIssue\(Number\(d\.doIssue\)\)\)/);
		assert.doesNotMatch(code, /assigns the issue to you\. It always asks/, "the sheet no longer says it always asks");
		const sheetCode = /function startIssueSheet\(i\) \{[^]*?\n\}/.exec(code)![0];
		assert.match(sheetCode, /<button class="btn" data-close autofocus>Cancel<\/button>/, "the sheet does not open with the focus on a switch");
		assert.doesNotMatch(sheetCode, /id="si-skip-(plan|push)"[^>]*autofocus/);
		assert.match(sheetCode, /<section class="si-text" id="si-text" aria-labelledby="si-text-title"\$\{on\.plan \|\| on\.push \|\| on\.noPlanner \|\| on\.noReviewer \? "" : " hidden"\}>[^]*\$\{i\.body \? `<div class="doc md">\$\{agentMarkdown\(i\.body\)\}<\/div>`/, "the text crew works from, through agentMarkdown (escaped)");
		assert.match(code, /\$\("#si-text"\)\.hidden = !\["plan", "push", "planner", "reviewer"\]\.some\(\(k\) => \$\(`#si-skip-\$\{k\}`\)\.checked\)/, "shown only with a switch on (an approval or a phase skip, ADR 0045), by the hidden attribute");
		assert.doesNotMatch(allCss(), /si-text/, "no :has() rule decides it");
		for (const k of ["plan", "push"]) assert.match(sheetCode, new RegExp(`id="si-skip-${k}" class="switch" aria-describedby="si-skip-${k}-off si-skip-${k}-on si-skip-note si-text-note"`));
		assert.match(code, /\.\.\.\(Object\.keys\(skips\)\.length && \{ seen: seenFor\(\[n\]\) \}\)/, "seen only with a skip");
	});

	test("Settings says next to its skip switches that Board jobs still ask; the handbook says where the one-job switch is (#123)", () => {
		const settings = ui("settings.js");
		assert.match(settings, /<p class="note" id="s-skip-board">\$\{scope \? `\$\{FOR_ALL_FOLDERS\} ` : ""\}These are the New job defaults\. A Board job's Start job sheet starts its switches from them for an issue you wrote; Auto-pick and the Fix jobs still ask for both\. In list mode too, these two decide the plan and the push\.<\/p>/);
		assert.match(settings, /switchRow\("s-skip-plan", [^\n]*also: " s-skip-board", disabled: !!scope \|\| !!settings\.headless \}\)/);
		assert.match(settings, /switchRow\("s-skip-push", [^\n]*also: " s-skip-board", disabled: !!scope \|\| !!settings\.headless \}\)/);
		assert.match(settings, /aria-describedby="\$\{id\}-off \$\{id\}-on\$\{also\}"/);
		const panel = readFileSync(new URL("../docs/handbook/panel.md", import.meta.url), "utf8");
		assert.match(panel, /Board jobs, Auto-pick, Fix checks, Fix review and Fix conflicts still ask[^\n]*Check for duplicates first[^\n]*asks as well[^\n]*Start job[^\n]*sheet/);
	});

	test("text from GitHub goes through esc, and links through httpsUrl", () => {
		const code = ui("board.js");
		for (const field of ["i.title", "p.title", "p.author", "p.head", "p.base", "c.name"]) assert.ok(!code.includes(`\${${field}}`), `${field} is not escaped`);
		assert.match(code, /httpsUrl\(u\) \?/);
	});
	test("Fix review shows only when changes are asked, never on a fork or while a fix job runs, and starts fix-pr with reviews (#132)", () => {
		const code = ui("board.js");
		const fixButtons = runInNewContext(`(${/function fixButtons\(p\) \{[^]*?\n\}/.exec(code)?.[0]})`) as (p: object) => string;
		const pr = (o: object) => ({ number: 7, fork: false, fixing: false, ci: { state: "passing" }, review: "", ...o });
		assert.equal(fixButtons(pr({})), "");
		assert.equal(fixButtons(pr({ review: "APPROVED" })), "");
		assert.match(fixButtons(pr({ review: "CHANGES_REQUESTED" })), /^<button class="btn small" data-fix-review="7">Fix review<\/button>$/);
		assert.match(fixButtons(pr({ review: "CHANGES_REQUESTED", ci: { state: "failing" } })), /Fix checks<\/button><button[^>]*>Fix review/);
		assert.equal(fixButtons(pr({ review: "CHANGES_REQUESTED", fork: true })), "");
		assert.match(fixButtons(pr({ review: "CHANGES_REQUESTED", fixing: true })), /^<span class="chip active">Fixing<\/span>$/);
		assert.match(code, /data-do-fix-review="[^"]*" data-sha="\$\{esc\(p\.sha\)\}"/);
		assert.match(code, /function fixReviewSheet[^]*This PR is by <b>\$\{esc\(p\.author\)\}<\/b>/, "the sheet names the PR's author (#90)");
		assert.match(ui("app.js"), /action: "fix-pr".*sha: d\.sha, \.\.\.\(d\.doFixReview && \{ reviews: true \}\)/);
	});
	test("Accept is off while a PR has blockers, and a merge names the commit the human saw", () => {
		const code = ui("board.js");
		assert.match(code, /data-accept="[^"]*" \$\{p\.blockers\.length \? "disabled" : ""\}/);
		assert.match(code, /data-do-merge="[^"]*" data-sha="\$\{esc\(p\.sha\)\}"/);
		assert.match(ui("app.js"), /action: "merge".*sha: d\.sha/);
	});
});

describe("explainStop", () => {
	const failed = { id: ID, status: "failed", resumeFrom: "reviewing", repo: "/wt", note: "pi run did not finish cleanly (stopReason error: Connection error.)", testsBefore: 1, tested: { sha: "a", exitCode: 1, output: "572 pass\n14 fail\n" }, steps: [{ role: "worker", round: 1, blocked: ["bunx tsc --noEmit", "curl x"] }, { role: "reviewer", round: 1 }] };

	test("a provider error says it is not the code, and Resume continues from the saved step", () => {
		const e = explainStop(failed);
		assert.ok(e);
		assert.match(e.points[0], /reviewer step, round 1 stopped because the model provider did not answer/);
		assert.match(e.points[0], /says nothing about your code/);
		assert.ok(e.todo.includes("Check your connection, then Resume."));
		assert.ok(e.todo.includes("Resume continues from the reviewing step."));
	});

	test("blocked commands and failing tests are named, with the earlier test state", () => {
		const e = explainStop(failed);
		assert.ok(e);
		assert.ok(e.points.some((p) => /permission gate stopped the worker .* 2 commands: "bunx tsc --noEmit", "curl x"/.test(p)));
		assert.ok(e.points.some((p) => /14 tests failed.*already failed before this job started/.test(p)));
		assert.ok(e.todo.some((t) => t.includes("/wt")));
	});

	test("another error shows its text; other statuses and a job with nothing to say give null", () => {
		assert.match(explainStop({ id: ID, status: "failed", note: "disk full", steps: [] })?.points[0] ?? "", /^The setup failed: disk full/);
		assert.equal(explainStop({ id: ID, status: "working", steps: [] }), null);
		assert.equal(explainStop({ id: ID, status: "needs_human", steps: [{ role: "worker", round: 1 }] }), null);
	});
});

test("issuesCutNote: the Board says how many open issues it does not show (#85)", () => {
	assert.equal(issuesCutNote(0), "");
	assert.equal(issuesCutNote(undefined), "", "an older server sends no count");
	assert.match(issuesCutNote(1), /newest 100 open issues\. 1 older issue is not shown/);
	assert.match(issuesCutNote(42), /42 older issues are not shown.*crew board --issue/);
});

test("a board job that ended as a proposal can be rejected, which frees its issue (#100)", () => {
	const proposal = { id: "j1", status: "proposal", issue: 7, steps: [] };
	assert.ok(actionsFor(proposal).includes("reject"));
	assert.ok(!actionsFor(proposal).includes("delete"), "it holds its issue");
	assert.ok(!actionsFor({ ...proposal, issue: undefined }).includes("reject"), "a local proposal is just deleted");
});

test("a board proposal has Accept proposal, which posts it under your name; the hint says what comes next (#137)", () => {
	const proposal = { id: "j1", status: "proposal", issue: 7, steps: [] };
	assert.deepEqual(actionsFor(proposal), ["approve", "reject"]);
	assert.equal(actionLabel("approve", proposal), "Accept proposal");
	const c = confirmCopy("approve", proposal);
	assert.match(c.title, /Post this proposal on the issue\?/);
	assert.match(c.body, /comment on issue #7, under your name \(your gh login\)/);
	assert.match(c.body, /Auto-pick does not start this issue again; Start job on the Board does/);
	assert.match(nextHint(proposal).text, /Accept proposal posts it as a comment on issue #7 under your name and ends the job; then a person makes the change\. Reject drops it\. Either way, Auto-pick does not start this issue again/);
	for (const none of [{ ...proposal, issue: undefined }, { ...proposal, issue: undefined, ci: { issue: "o/r#7" } }]) assert.ok(!actionsFor(none).includes("approve"), "no issue to post on");
	assert.equal(actionLabel("approve", { id: "j1", status: "needs_human" }), "Approve");
	const accepted = { id: "j1", status: "done", issue: 7, proposalUrl: "https://github.com/o/r/issues/7#issuecomment-1", steps: [] };
	assert.ok(actionsFor(accepted).includes("delete"), "an accepted proposal gave its issue back");
	assert.match(ui("screens.js"), /action === "approve" && job\.status === "proposal" \? `data-post="1"`/, "the Accept sheet sends --post");
	assert.match(ui("app.js"), /\.\.\.\(d\.post && \{ post: true \}\)/);
	const cols = boardColumns([{ ...accepted, repo: "/r", branch: "crew/1" }], [{ number: 7, title: "t", assignees: [], labels: [], blockers: [] }], []);
	assert.equal(cols.todo[0].job, undefined, "its issue card offers Start job by hand");
});

test("the status filter offers every status JobStatus has (#52)", () => {
	const types = readFileSync(new URL("../src/types.ts", import.meta.url), "utf8");
	const union = (/export type JobStatus =([\s\S]+?);\r?\n/.exec(types)?.[1] ?? "").replace(/\/\*\*[\s\S]*?\*\//g, "");
	assert.deepEqual([...union.matchAll(/"(\w+)"/g)].map((m) => m[1]).sort(), [...STATUSES].sort());
});

test("improvable is crew's own isFinished rule, so the Improve tab lists exactly the jobs crew accepts (#57)", async () => {
	const { isFinished } = await import("../src/improve/jobs.ts");
	for (const status of STATUSES) for (const verdict of ["APPROVE", "NEEDS HUMAN", undefined]) {
		const j = { status, verdict };
		assert.equal(improvable(j), isFinished(j as never), `${status} ${verdict}`);
	}
});

test("a hand-off job's next step is the publish command, as the CLI says (#51)", () => {
	const h = nextHint({ id: "j1", status: "ready", repo: "/w/r", ci: { handoff: "/tmp/out" } });
	assert.match(h.text, /hand-off/);
	assert.equal(h.command, "crew publish --handoff /tmp/out --repo /w/r");
	assert.equal(nextHint({ ...h, id: "j1", status: "ready", repo: "C:\\Users\\First Last\\r", ci: { handoff: "C:\\out dir" } }).command, 'crew publish --handoff "C:\\out dir" --repo "C:\\Users\\First Last\\r"', "spaces are quoted");
	for (const bad of ["/w/$(rm -rf x)", "/w/a;b", '/w/a"b', "/w/`x`"]) assert.equal(nextHint({ id: "j1", status: "ready", repo: bad, ci: { handoff: "/tmp/out" } }).command, undefined, `nothing to paste for ${bad}`);
	assert.equal(nextHint({ id: "j1", status: "ready", repo: "/w/r" }).command, undefined, "no hand-off folder saved: no placeholder to copy");
});

test("Settings explains each Tier 2 choice for Board jobs in one line, and Learn more opens what the Board does (#136)", () => {
	const riskmap = ui("riskmap.js");
	const table = /export const TIER2_OPTIONS = \[([^]*?)\n\];/.exec(riskmap)![1];
	const rows = [...table.matchAll(/^\t\["(\w+)", "([^"]+)", "([^"]+)"\],$/gm)];
	assert.deepEqual(rows.map((r) => r[1]), ["ask", "proposal", "skip"], "one row per value crew accepts");
	assert.match(rows[0][3], /even when Skip plan approval is on/);
	assert.match(rows[1][3], /No code is written and nothing is pushed/);
	assert.match(rows[2][3], /Auto-pick leaves risk:tier2 issues alone/);
	for (const r of rows) assert.ok(r[3].length <= 120, r[3]);
	assert.match(rows[0][3], /Approve to let crew change those files in this job\./, "ADR 0034: what a yes does now");
	assert.match(riskmap, /<dl class="options" id="s-tier2-options">/);
	assert.match(riskmap, /aria-describedby="s-tier2-options"/);
	const link = /learnMore\("configuration\/([\w-]+)", "the Tier 2 choices on the Board"\)/.exec(riskmap)![1];
	const config = readFileSync(new URL("../docs/handbook/configuration.md", import.meta.url), "utf8");
	assert.ok([...config.matchAll(/^#{2,4} (.+)$/gm)].map((m) => headingId(m[1])).includes(link), `no heading for #${link}`);
	assert.match(config, /Accept proposal\*\* \(`crew approve <job> --post`\) posts the plan on the issue/, "the Board since #137, in the handbook");
});

describe("panel Tier 2 files, on Approvals and merge (ADR 0034)", () => {
	const map = { defaults: ["risk-map.yml", ".env*", "package.json"], always: ["risk-map.yml", ".pi/**"], sources: [{ glob: "risk-map.yml", source: "always" }, { glob: "src/<x>/**", source: "global" }, { glob: "**/auth/**", source: "defaults" }] };
	const section = (settings: object = {}, m: object = map, scope = "") => tier2Section(settings, m, scope);

	test("all Tier 2 paths are one checkbox list: each path has a box, its source and a reason when crew has one; a glob cannot break the markup", () => {
		const html = pathsList({ ...map, defaults: [...map.defaults, "**/auth/**"] }, "");
		assert.match(html, /<li class="check-row"><input type="checkbox" id="rm-builtin-0" checked disabled> <label for="rm-builtin-0"><code>risk-map\.yml<\/code><\/label> <span class="chip">Always<\/span> <span class="muted">crew&#39;s own rules/);
		assert.match(html, /<label for="rm-other-0"><code>src\/&lt;x&gt;\/\*\*<\/code><\/label> <span class="chip">All folders<\/span><\/li>/, "a path you set is checked and locked, with no made-up reason");
		assert.match(html, /<input type="checkbox" id="rm-other-0" checked disabled>/);
		assert.match(html, /<label for="rm-builtin-\d+"><code>\*\*\/auth\/\*\*<\/code><\/label> <span class="chip">Built-in<\/span> <span class="muted">sign-in and access<\/span>/);
		assert.doesNotMatch(html, /<button/, "no Remove or Put back buttons: the box does it");
	});

	test("a path named like an object key gets no reason (#149)", () => {
		for (const glob of ["constructor", "__proto__", "toString", "hasOwnProperty"]) assert.match(pathsList({ always: [], defaults: [], sources: [{ glob, source: "global" }] }, ""), new RegExp(`<code>${glob}</code></label> <span class="chip">All folders</span></li>`), glob);
	});

	test("the box's lines: one per line, a folder ending in / is everything in it, blanks and repeats go; sent only when changed", () => {
		assert.deepEqual(tier2Lines(" src/payments/ \n\nconfig/prod.yml\r\nsrc/payments/\n**/*.sql"), ["src/payments/**", "config/prod.yml", "**/*.sql"]);
		assert.deepEqual(tier2PathsChange("src/payments/\n", ["src/payments/**"]), {}, "the same list: nothing sent");
		assert.deepEqual(tier2PathsChange("a/\nb.ts", ["a/**"]), { tier2Paths: ["a/**", "b.ts"] });
		assert.deepEqual(tier2PathsChange("", ["a/**"]), { tier2Paths: [] }, "an empty box clears the scope's list");
		assert.deepEqual(tier2PathsChange("db/\n", [], "skipTier2Except"), { skipTier2Except: ["db/**"] }, "the exceptions box sends its own key");
	});

	test("every built-in path has a reason, kept in one table (#149)", () => {
		const { defaults, always } = tier2Builtins();
		assert.deepEqual([...new Set([...always, ...defaults])].filter((g) => !(BUILTIN_REASONS as Record<string, string>)[g]), []);
		assert.equal((BUILTIN_REASONS as Record<string, string>)[".env*"], "secrets");
	});

	test("one block: what Tier 2 is, the Skip Tier 2 rules switch with its risk, the box with its help, then three folded parts", () => {
		const html = section();
		assert.match(html, /^<h3 id="s-risk-title">Tier 2 files<\/h3>\s*<p class="muted">Risky files: [^<]+<\/p>/);
		assert.match(html, /<label for="s-skip-tier2">Skip Tier 2 rules<\/label>/);
		assert.match(html, /id="s-skip-tier2-off">Crew asks you once in a job before it changes one\. Approve to go on\.<\/p>/);
		assert.match(html, /<p class="when-on warn" id="s-skip-tier2-on">Your own jobs change them, no question\. Secrets and gate files still ask\.<\/p>/);
		assert.match(html, /<input type="checkbox" role="switch" id="s-skip-tier2" class="switch" aria-describedby="s-skip-tier2-off s-skip-tier2-on" data-initial="0" >/);
		assert.match(section({ skipTier2: true }), /data-initial="1" checked>/);
		assert.match(section({}, map, "/r"), /id="s-skip-tier2"[^>]* disabled /, "for all folders: off limits in a folder's scope");
		assert.match(html, /^[^]*?<div class="tier2-skip"><div class="group">[^]*?<\/div><\/div>\s*<div class="tier2-except"><label for="s-tier2-except">Exceptions: still ask me for these<\/label>\s*<textarea id="s-tier2-except" class="field mono" rows="3" data-initial="\[\]"[^>]*aria-describedby="s-tier2-except-help">/, "the exceptions box, right under the switch");
		assert.match(html, /<p id="s-tier2-except-help" class="muted">Crew still asks you before a job changes one of these\. [^<]*<\/p><\/div><\/div>/);
		assert.match(ui("settings.css"), /\.tier2-skip:not\(:has\(#s-skip-tier2:checked\)\) \.tier2-except \{ display: none; \}/, "the box shows only with the switch on");
		assert.match(section({ skipTier2Except: ["db/<x>.sql"] }), />db\/&lt;x&gt;\.sql<\/textarea>/);
		assert.match(section({}, map, "/r"), /aria-describedby="s-tier2-except-help" disabled>/, "for all folders too");
		assert.match(html, /<label for="s-tier2-paths">Your Tier 2 files and folders<\/label>\s*<textarea id="s-tier2-paths" class="field mono" rows="4" data-initial="\[\]"[^>]*aria-describedby="s-tier2-paths-help"><\/textarea>/);
		assert.match(html, /End a folder with <code>\/<\/code> \(<code>src\/payments\/<\/code>\)\. Write a file as its path \(<code>config\/prod\.yml<\/code>\)\./);
		assert.deepEqual([...html.matchAll(/<details class="more" id="([\w-]+)"><summary>([^<]+)<\/summary>/g)].map((m) => [m[1], m[2]]), [["rm-apply", "All Tier 2 paths (3)"], ["rm-board", "Board jobs"]], "one folded list of paths, no second built-in list");
		assert.doesNotMatch(html, /The built-in list/);
		assert.match(html, /<p class="muted" id="rm-legend">Always: every folder, and only you change them\./);
		assert.match(html, /<p class="muted">The built-in paths are in use in every folder with no risk-map\.yml\.<\/p>/);
		assert.match(section({}, map, "/r"), /<p class="muted">The built-in paths are in use here: this folder has no risk-map\.yml\.<\/p>/);
		assert.match(section({}, { ...map, sources: map.sources.filter((s) => s.source !== "defaults") }), /The built-in paths are not in use here: the folder's risk-map\.yml takes their place\./);
		const panel = readFileSync(new URL("../docs/handbook/panel.md", import.meta.url), "utf8");
		for (const t of ["Tier 0", "Tier 1", "Tier 2"]) assert.match(panel, new RegExp(`\\*\\*${t}\\*\\*[^\\n]*for example`), `${t}: the tiers are in the handbook (Learn more)`);
	});

	test("the list of paths stays open through the redraw a check or uncheck causes", () => {
		assert.match(section(), /<details class="more" id="rm-apply"><summary>/);
		assert.match(tier2Section({}, map, "", true), /<details class="more" id="rm-apply" open><summary>/);
		assert.match(ui("riskmap-edit.js"), /addEventListener\("toggle", \(ev\) => \{ if \(ev\.target\.id === "rm-apply"\) state\.riskOpen = ev\.target\.open; \}, true\);/, "toggle does not bubble: captured");
		assert.match(ui("settings.js"), /tier2Section\(settings, riskMap, scope, !!state\.riskOpen\)/);
	});

	test("the box holds the scope's own paths, from the entry the server matched, escaped (#82, #167)", () => {
		const settings = { tier2Paths: ["g/**"], repos: { "/r": { tier2Paths: ["f/**", "h/<b>**"] } } };
		assert.deepEqual([ownGlobs(settings, ""), ownGlobs(settings, "/r", settings.repos["/r"]), ownGlobs(settings, "/none", {})], [["g/**"], ["f/**", "h/<b>**"], []]);
		const html = section(settings, { ...map, own: settings.repos["/r"] }, "/r");
		assert.match(html, />f\/\*\*\nh\/&lt;b&gt;\*\*<\/textarea>/);
		assert.match(html, /data-initial="\[&quot;f\/\*\*&quot;,&quot;h\/&lt;b&gt;\*\*&quot;\]"/);
		assert.match(html, /Your Tier 2 files and folders for this folder/);
		const win = { repos: { "C:\\Work\\App": { tier2Paths: ["f/**"] } } };
		for (const scope of ["c:\\work\\app", "c:/work/app/"]) {
			const { own } = riskMap(win, scope, "win32");
			assert.deepEqual(ownGlobs(win, scope, own), ["f/**"], `${scope}: the key differs from the scope, so a lookup in repos would find nothing`);
			assert.match(section(win, { ...map, own }, scope), />f\/\*\*<\/textarea>/, scope);
		}
		assert.deepEqual(ownGlobs(win, "/posix/app", riskMap({ repos: { "/posix/App": { tier2Paths: ["f/**"] } } }, "/posix/app", "linux").own), [], "letter case counts off Windows");
	});

	test("built-in rows: a box on each removable one, the pairs as one row, Always rows checked and locked with a reason (#143)", () => {
		const { defaults, always } = tier2Builtins();
		const rows = builtinRows(always, defaults);
		assert.deepEqual(rows.map((r) => r.globs.join(" ")), ["risk-map.yml", ".pi/**", "**/product-pack.yml", ".env* **/.env*", ".github/**", "package.json **/package.json", ".npmrc **/.npmrc", "**/.gitattributes", "migrations/**", "supabase/migrations/**", "**/auth/**", "**/payments/**", "**/billing/**"]);
		const html = section({}, { defaults, always, sources: [], excluded: { global: [], folder: [] } });
		for (const [n, g] of always.entries()) assert.match(html, new RegExp(`<li class="check-row"><input type="checkbox" id="rm-builtin-${n}" checked disabled> <label for="rm-builtin-${n}"><code>${g.replace(/[.*]/g, "\\$&")}</code></label> <span class="chip">Always</span> <span class="muted">[^<]+</span> <span class="muted">Cannot be removed: the permission gate keeps it for every job\\.</span></li>`), g);
		assert.match(html, /<li class="check-row"><input type="checkbox" id="rm-builtin-5" data-rm-exclude="\[&quot;package\.json&quot;,&quot;\*\*\/package\.json&quot;\]" checked> <label for="rm-builtin-5"><code>package\.json<\/code> <code>\*\*\/package\.json<\/code><\/label> <span class="chip">Built-in<\/span> <span class="muted">dependencies and scripts<\/span><\/li>/);
		assert.equal((html.match(/data-rm-exclude=/g) ?? []).length, rows.length - always.length, "one box to uncheck for each removable row");
		assert.doesNotMatch(html, /<button/, "no Remove or Put back buttons");
		const removed = builtinRow(rows[5], ["package.json", "**/package.json"], [], "", 5);
		assert.match(removed, /^<li class="check-row removed"><input type="checkbox" id="rm-builtin-5" data-rm-putback="\[&quot;package\.json&quot;,&quot;\*\*\/package\.json&quot;\]"> .*<span class="chip attention">Removed<\/span>/);
		assert.doesNotMatch(removed, /checked/, "unchecked: check it to put it back");
		assert.match(builtinRow(rows[5], ["**/package.json"], [], "", 5), /class="check-row removed".*data-rm-putback=/, "half a pair in force (a file from before the pair rule) shows as removed, unchecked");
		assert.match(builtinRow(rows[5], [], ["package.json"], "/r", 5), /Removed for all folders/, "also when the half is in the global list");
		const inherited = builtinRow(rows[4], [], [".github/**"], "/r", 4);
		assert.match(inherited, /Removed for all folders<\/span>.*Put it back under All folders\./);
		assert.match(inherited, /<input type="checkbox" id="rm-builtin-4" disabled>/, "a folder cannot put back what all folders removed");
		assert.match(builtinRow(rows[4], [".github/**"], [".github/**"], "", 4), /data-rm-putback=/, "under All folders it can");
		assert.match(html, /<p class="note warn" id="rm-exclude-note">Uncheck a built-in path to let a job change those files with no person approving in all folders with no risk-map\.yml\. Crew asks you first\. Check it again to put it back\.<\/p>/);
		assert.match(section({}, map, "/r"), /approving in this folder with no risk-map\.yml/);
	});

	test("the confirm sheet says what a removal does, names the risk, and starts on Cancel (#143)", () => {
		const html = excludeSheet(["package.json", "**/package.json"], "");
		assert.match(html, /<h2 id="sheet-title">Remove package\.json and \*\*\/package\.json from the built-in list\?<\/h2>/);
		assert.match(html, /A job can then change these files with no person approving\. Only in folders with no risk-map\.yml\./);
		assert.match(html, /<button class="btn" data-close autofocus>Cancel<\/button><button class="btn danger" data-rm-exclude-confirm="\[&quot;package\.json&quot;,&quot;\*\*\/package\.json&quot;\]">Remove<\/button>/);
		assert.equal((html.match(/autofocus/g) ?? []).length, 1);
		assert.match(excludeSheet([".github/**"], "/w/<x>"), /runs with the repo&#39;s secrets[^]*Applies to this folder \(\/w\/&lt;x&gt;\)/);
		assert.match(excludeSheet([".env*", "**/.env*"], ""), /These files hold secrets\./);
		assert.match(excludeSheet([".npmrc", "**/.npmrc"], ""), /sends that variable&#39;s value to another server/);
		assert.doesNotMatch(html, /secrets/);
		assert.deepEqual(nextExclude([".github/**"], ["package.json", "**/package.json"], true), [".github/**", "package.json", "**/package.json"]);
		assert.deepEqual(nextExclude([".github/**", "package.json", "**/package.json"], ["package.json", "**/package.json"], false), [".github/**"]);
		assert.deepEqual(nextExclude(["package.json"], ["package.json", "**/package.json"], true), ["package.json", "**/package.json"]);
		const edit = ui("riskmap-edit.js");
		assert.match(edit, /dataset\.rmExclude\) sheet\(excludeSheet\(/, "Remove opens the sheet, it saves nothing");
		assert.match(edit, /dataset\.rmExcludeConfirm\) \{\r?\n\t\tcloseSheet\(\);\r?\n\t\tsaveExclude\(JSON\.parse\(t\.dataset\.rmExcludeConfirm\), true\)/);
		assert.match(edit, /api\("\/api\/settings", \{ tier2Exclude: nextExclude\(scope \? excluded\.folder : excluded\.global, globs, add\), \.\.\.\(scope \? \{ repo: scope \} : \{\}\) \}\)/, "the page's one scope, Applies to (ADR 0034)");
		assert.match(ui("settings.js"), /state\.riskExcluded = riskMap\.excluded;/);
		// One save at a time, from the list the last save answered (#143 review).
		assert.match(edit, /if \(saving\) return notify\(SAVING\);[^\n]*\r?\n\tsaving = true;/, "a click that comes while a save runs shows a notice (#167)");
		assert.match(edit, /const SAVING = "A save is still running; try again in a moment";/);
		assert.match(edit, /buttons\.forEach\(\(b\) => b\.setAttribute\("aria-disabled", "true"\)\)/);
		assert.match(edit, /const answer = await api\("\/api\/settings", [^\n]*\);\r?\n\t\tstate\.riskExcluded = answer\.excluded;/);
		assert.match(edit, /notify\([^\n]*\+ dropNote\(answer\.dropped\)\);/, "a put back says what else it took out (#167)");
		assert.match(edit, /finally \{\r?\n\t\tsaving = false;\r?\n\t\tbuttons\.forEach\(\(b\) => b\.removeAttribute\("aria-disabled"\)\);/);
		assert.match(edit, /if \(t\?\.getAttribute\("aria-disabled"\) === "true" && \(t\.dataset\.rmExclude \|\| t\.dataset\.rmPutback\)\) return notify\(SAVING\);/, "a disabled button says why too (#167)");
		assert.match(edit, /closest\("button, input\[data-rm-exclude\], input\[data-rm-putback\]"\);\r?\n\tif \(t\?\.type === "checkbox"\) ev\.preventDefault\(\);/, "the box never flips by itself: a Cancel on the sheet leaves it checked");
	});

	test("a put back that dropped a folder's orphan half says so (#167)", () => {
		assert.equal(dropNote(undefined), "");
		assert.equal(dropNote([]), "");
		assert.equal(dropNote([{ folder: "/w/<a>", entries: ["package.json"] }, { folder: "/w/b", entries: [".env*"] }]), " Also took package.json out of /w/<a>: it held only half a pair. Also took .env* out of /w/b: it held only half a pair.", "plain text: the toast sets textContent");
	});

	test("no warning about replacing the built-in list: the paths only add (#153)", () => {
		assert.doesNotMatch(section(), /rm-warn/);
		assert.doesNotMatch(ui("settings.js"), /warning/, "a save answers with no warning");
	});

	test("one scope and one save for the page: Save changes sends the box, nothing checks rows as you type (ADR 0034)", () => {
		const settings = ui("settings.js");
		assert.doesNotMatch(ui("riskmap.js") + settings + ui("app.js") + ui("picker.js"), /data-save-riskmap|saveRiskMapForm|riskScope|rm-scope|target === "risk"/);
		assert.doesNotMatch(ui("riskmap-edit.js"), /api\/globs/);
		assert.match(/export async function saveSettingsForm\(\) \{[^]*?\n\}/.exec(settings)![0], /\.\.\.tier2Change\(\)/);
		const sw = readFileSync(new URL("../src/panel/ui/sw.js", import.meta.url), "utf8");
		assert.match(sw, /"\/riskmap\.js"/);
		assert.match(sw, /"\/riskmap-edit\.js"/);
	});
});

describe("panel list runs (#96)", () => {
	test("the Board picks issues in your order and starts one list run; each run has Resume, Skip and Cancel", () => {
		const code = ui("list.js") + ui("list-runs.js");
		assert.match(ui("board.js"), /data-list-new/);
		assert.match(ui("board.js"), /\$\{listStatusButton\(b\.lists\)\}/);
		assert.match(code, /action: "list", profile: "crew", repo: state\.boardData\?\.repo, issues/);
		assert.match(code, /action: "list", profile: "crew", listRun: d\.listRun, listDo: d\.listDo/);
		for (const what of ["resume", "skip", "cancel", "dismiss"]) assert.match(code, new RegExp(`data-list-do="${what}"`));
		assert.match(code, /: `<div class="bcard-do"><button class="btn small" data-list-do="dismiss"/, "an ended run has Dismiss (#138)");
		assert.match(code, /ended && !ended\.dismissed \? \[ended\]/, "a dismissed run leaves the Board");
		assert.match(code, /no person has read/, "the sheet says crew merges unread code");
		assert.match(code, /issues, seen: seenFor\(issues\)/, "the start sends when you saw each issue");
		assert.match(readFileSync(new URL("../src/panel/ui/sw.js", import.meta.url), "utf8"), /"\/list\.js", "\/list-runs\.js"/);
	});

	const entry = (number: number, outcome?: string) => ({ number, title: `T${number}`, ...(outcome && { outcome }) });
	const run = (status: string, more: Record<string, unknown> = {}) => ({ id: `r-${status}`, status, index: 1, driver: 123, issues: [entry(1, "merged"), entry(2), entry(3)], ...more });

	test("the status light shows the worst run first: red with no process, yellow when paused, green while it runs or is done", () => {
		assert.equal(listLight([run("running"), run("running", { driver: undefined })]).tone, "bad");
		assert.equal(listLight([run("running"), run("paused")]).tone, "attention");
		assert.deepEqual(listLight([run("running")]), { tone: "good", text: "List run · 2 left", why: "The list run goes on. Nothing waits for you." });
		assert.equal(listLight([run("done")]).tone, "good");
		assert.equal(listLight([run("cancelled")]).tone, "muted");
		assert.equal(listLight([run("paused", { note: "PR #9 has a failing check" })]).why, "PR #9 has a failing check");
	});

	test("the Board shows a status button, not a strip; the button opens the runs in a sheet", () => {
		assert.equal(listStatusButton([]), "");
		assert.equal(listStatusButton([run("done", { dismissed: true })]), "", "a dismissed run leaves the Board");
		const b = listStatusButton([run("running", { driver: undefined })]);
		assert.match(b, /data-list-status/);
		assert.match(b, /<span class="dot fail" aria-hidden="true"><\/span>List run stopped/, "words go with the light");
		assert.deepEqual(shownRuns([run("done"), run("paused")]).map((r) => r.status), ["paused", "done"]);
		const sheet = listRunsSheet([run("paused")], []);
		assert.match(sheet, /id="sheet-title">List runs/);
		assert.match(sheet, /data-list-do="resume"/);
		assert.doesNotMatch(ui("board.js") + allCss(), /listStrip|max-height: 33dvh/);
	});

	test("an issue a live run has not worked yet has a chip with its place; a live list job has a chip", () => {
		assert.equal(listIssueChip([run("running")], 2), `<span class="chip active" title="List run r-running">List · 2 of 3</span>`);
		assert.equal(listIssueChip([run("running")], 1), "", "an issue the run merged");
		assert.equal(listIssueChip([run("cancelled")], 3), "", "a run that ended");
		assert.equal(listIssueChip([run("running", { id: `<b>` })], 3), `<span class="chip active" title="List run &lt;b&gt;">List · 3 of 3</span>`);
		assert.match(listJobChip({ listRun: "r1", status: "working" }), /List run/);
		assert.equal(listJobChip({ listRun: "r1", status: "done" }), "");
		assert.equal(listJobChip({ status: "working" }), "");
		for (const f of ["thread-view.js", "jobs.js", "board.js"]) assert.match(ui(f), /listJobChip\(j\)/);
	});
});

describe("fewer approvals on the panel (#188, #116, #189)", () => {
	const evil = `<img src=x onerror=alert(1)>"'&`;
	test("Settings shows the skips on unless set off, as crew reads them", () => {
		assert.deepEqual(settingsSkips({}, true), { plan: true, push: true });
		assert.deepEqual(settingsSkips({}), { plan: false, push: false }, "no proof of the gate: off");
		assert.deepEqual(settingsSkips({ skipPlanApproval: false }, true), { plan: false, push: true });
		assert.deepEqual(settingsSkips({ autoApprove: false }, true), { plan: false, push: false }, "an old file's shorthand");
		assert.match(ui("settings.js"), /const skips = settingsSkips\(settings, gateProven\)/);
		assert.match(ui("settings.js"), /\.\.\.changedSwitch\(`\$\{pre\}-skip-plan`, "skipPlanApproval"\), \.\.\.changedSwitch\(`\$\{pre\}-skip-push`, "skipPushApproval"\)/, "Save writes a skip only when the person changed it (on the default engine)");
		assert.match(ui("settings.js"), /await api\("\/api\/settings", \{ \.\.\.skipFlags\("s", state\.settingsApi\),/);
		assert.doesNotMatch(ui("settings.js"), /skipPlanApproval: \$\("#s-skip-plan"\)\.checked/);
		assert.match(ui("composer.js"), /\.\.\.\(ci \? \{\} : \{ \.\.\.skipFlags\("nj", state\.jobDefaults\.api\), \.\.\.changedSwitch\("nj-skip-planner", "skipPlan"\), \.\.\.changedSwitch\("nj-skip-reviewer", "skipReview"\) \}\)/, "New job sends a skip only when changed, or both on another engine");
		assert.match(ui("composer.js"), /id="nj-skip-plan" hidden data-initial=/, "the Ask me switch shows the skip box the helpers read");
		assert.match(ui("core.js"), /export const changedSwitch = \(id, key\) => \(\$\(`#\$\{id\}`\)\.checked === \(\$\(`#\$\{id\}`\)\.dataset\.initial === "1"\) \? \{\} :/);
		assert.match(ui("settings.js"), /<span id="s-skips-note">\$\{esc\(skipsNote\(gateProven\)\)\}<\/span>/, "the line follows the proof");
		assert.equal(skipsNote(true), "Both are on until you turn them off: crew has proof of the permission gate.");
		assert.equal(skipsNote(false), "Both are off unless you turn them on: crew has no proof of the permission gate.");
		assert.match(ui("settings.js"), /<details class="more"><summary>What proof crew needs<\/summary><p id="s-gate-proof">\$\{esc\(gateProofText\(proofEngine\)\)\}<\/p><\/details>/, "the proof crew needs folds out, for the engine new jobs start on");
		assert.match(ui("settings.js"), /return \{ skips: settingsSkips\(settings, gateProven\)/, "New job starts from the same defaults");
	});

	test("no proof on Pi: the proof names the gate package in Pi's settings (combined branch, ADR 0024)", () => {
		for (const engine of ["pi", "durable", undefined]) {
			const proof = gateProofText(engine);
			assert.match(proof, /^plain pi with the northernaut-pi package in Pi's settings, its permission gate not filtered out/, String(engine));
			assert.doesNotMatch(proof, /hook|Claude Code/, String(engine));
		}
	});

	test("no proof on Claude Code: the proof names crew's live hook check, and the Pi package only for the models that run on Pi", () => {
		const proof = gateProofText("claude");
		assert.match(proof, /^on Claude Code, crew's own hook, checked live on every step: it answered each tool call before the call ran, and its log has every call\./);
		assert.match(proof, /A model that is not anthropic\/\* runs on Pi, which needs the northernaut-pi package in Pi's settings$/);
		assert.doesNotMatch(proof, /plain pi with/);
		assert.notEqual(gateProofText("claude"), gateProofText("pi"));
	});

	test("the stop list in one line: one phrase for each row crew checks; the handbook has every file", () => {
		assert.equal(STOP_LIST.length, localStops([]).length, "one phrase per row");
		const note = stopListNote();
		assert.match(note, /^<p class="note" id="s-stop-list">Crew still stops for Tier 2 files, crew and tool config, unplanned deletions and secrets, unless you turn its switch off under More places where crew asks you \(below\); in list mode \(Who is asked, below\) only for the ones you tick\. <a href="\/docs#configuration\/the-stop-list"/);
		assert.doesNotMatch(note, /lines changed|lines removed|binary/, "a big change alone never stops a local job");
		const config = readFileSync(new URL("../docs/handbook/configuration.md", import.meta.url), "utf8");
		for (const words of ["Tier 2", ".env", "secret", "deleted", "risk-map.yml", "changes how crew or your tools run", ".crew.json", "git hooks", "AGENTS.md", "hook managers", ".vscode/tasks.json", ".devcontainer", ".envrc", ".agents"]) assert.ok(config.includes(words), words);
		assert.match(ui("settings.js"), /\$\{stopListNote\(\)\}/);
	});

	test("Merge my PRs: on by default, a folder's own value first, saved only when it changed, keyboard and label", () => {
		assert.match(autoMergeSection({}), /id="s-merge" class="switch" aria-describedby="s-merge-off s-merge-on s-merge-scope s-merge-skip" data-initial="1" checked>/);
		assert.match(autoMergeSection({ autoMerge: false }), /data-initial="0" >/);
		assert.match(autoMergeSection({ autoMerge: true }), /data-initial="1" checked/);
		assert.match(autoMergeSection({ autoMerge: true }, "/w/app", { autoMerge: false }), /Merge my PRs in app<\/label>[\s\S]*data-initial="0" >/);
		assert.match(autoMergeSection({ autoMerge: true }, "/w/app", {}), /data-initial="1" checked/);
		assert.match(autoMergeSection({}), /<label for="s-merge"/);
		assert.match(autoMergeSection({}), /<a href="\/docs#configuration\/auto-merge"/, "Learn more says when crew merges and how to stop one merge (crew:hold)");
		assert.match(ui("settings.js"), /\.\.\.autoMergeChange\(\)/);
		assert.match(ui("settings.js"), /\$\("#s-merge"\)\.dataset\.initial === "1"/);
		assert.ok(!autoMergeSection({}, evil).includes("<img"), "the folder name is escaped");
	});

	test("one Save rule for the new keys of the combined branch: the skips, Merge my PRs and the engine go out only when the person changed them", () => {
		const js = ui("settings.js");
		const save = js.split("\n").find((l) => l.includes('await api("/api/settings", {') && l.includes("fileIssues:")) ?? "";
		for (const part of ['...skipFlags("s", state.settingsApi)', "...autoMergeChange()", "...engineChange()"]) assert.ok(save.includes(part), part);
		assert.ok(!/engine: \$\("#s-engine"\)\.value/.test(save), "the engine's current value is never sent as such");
		assert.match(js, /id="s-engine"[^>]*data-initial="\$\{esc\(settings\.engine \?\? "pi"\)\}"/);
		assert.match(js, /\$\("#s-engine"\)\.value === \$\("#s-engine"\)\.dataset\.initial \? \{\} :/);
	});

	test("the job page shows what auto merge did, escaped, with the revert PR's link", () => {
		assert.equal(autoMergeHtml({}), "");
		const html = autoMergeHtml({ autoMerge: { phase: "end", result: evil, revert: { url: "https://github.com/o/r/pull/8", failing: [evil] } } });
		assert.ok(!html.includes("<img"), "escaped");
		assert.match(html, /Reverted: needs you/);
		assert.match(html, /<a href="https:\/\/github\.com\/o\/r\/pull\/8" rel="noopener noreferrer">Open the revert PR<\/a>/);
		assert.doesNotMatch(autoMergeHtml({ autoMerge: { phase: "end", revert: { url: "javascript:alert(1)", failing: [] } } }), /href/, "only an https link");
		assert.match(autoMergeHtml({ autoMerge: { phase: "checks", result: "crew waits to merge PR #7" } }), /Waiting for the checks/);
		assert.match(autoMergeHtml({ autoMerge: { phase: "end", result: "crew does not merge PR #7 itself: an issue job: other people write issues" } }), /Auto merge<\/h2>[\s\S]*<b>Done<\/b>: crew does not merge PR #7 itself: an issue job/, "#262: the job page says why crew did not merge");
		assert.match(ui("thread-view.js"), /\$\{autoMergeHtml\(j\)\}/);
	});

	test("a reverted job offers Reject, never Approve", () => {
		assert.deepEqual(actionsFor({ status: "needs_human", autoMerge: { phase: "end", revert: { failing: ["ci"] } } }), ["reject"]);
		assert.ok(actionsFor({ status: "needs_human" }).includes("approve"));
	});

	test("the service worker caches the new module under a new name", () => {
		const sw = readFileSync(new URL("../src/panel/ui/sw.js", import.meta.url), "utf8");
		assert.match(sw, /"\/merge\.js"/);
		assert.match(sw, /"\/settings-sections\.js"/, "the Settings sections module (S6)");
		assert.match(sw, /crew-panel-v64/);
		assert.match(sw, /"\/phase\.js"/, "ADR 0045: the phase skips module");
		assert.match(sw, /"\/claude-skills\.js"/, "#346: the Skills and plugins section's modules");
		assert.match(sw, /"\/claude-skills-edit\.js"/);
	});

	test("Skills and plugins (#346): search matches name and description in any case; Import all skips refused and added rows", () => {
		const rows = [
			{ name: "user:commit-style", source: "user", description: "How I write Commits", added: false, status: "ok" },
			{ name: "kit:review", source: "kit", description: "Reviews a diff", added: true, status: "ok" },
			{ name: "kit:bashy", source: "kit", description: "needs shell", added: false, status: "refused", problem: "not every role has Bash" },
			{ name: "user:other", source: "user", description: "", added: false, status: "ok" },
		];
		assert.deepEqual(filterSkills(rows, "COMMITS").map((r: { name: string }) => r.name), ["user:commit-style"], "the description, any case");
		assert.deepEqual(filterSkills(rows, " kit:").map((r: { name: string }) => r.name), ["kit:review", "kit:bashy"], "the name, trimmed");
		assert.equal(filterSkills(rows, "").length, 4);
		assert.equal(filterSkills(rows, "nothing-like-this").length, 0);
		assert.deepEqual(importSummary(rows), { add: ["user:commit-style", "user:other"], already: 1, refused: [{ name: "kit:bashy", problem: "not every role has Bash" }] });
		assert.deepEqual(importSummary([]), { add: [], already: 0, refused: [] });
	});

	test("Skills and plugins: the state filters split added, not added, updates and refused rows, with counts", () => {
		const rows = [
			{ name: "a", source: "u", description: "", added: false, status: "ok" },
			{ name: "b", source: "k", description: "", added: true, status: "ok", newer: "/p/2" },
			{ name: "c", source: "u", description: "", added: false, status: "refused", problem: "x" },
		];
		const names = (id: string) => filterByState(rows, id).map((r: { name: string }) => r.name);
		assert.deepEqual(names("all"), ["a", "b", "c"]);
		assert.deepEqual(names("added"), ["b"]);
		assert.deepEqual(names("available"), ["a"], "a refused row is not addable");
		assert.deepEqual(names("updates"), ["b"]);
		assert.deepEqual(names("refused"), ["c"]);
		const html = skillsSection({ found: rows, allowlist: [] }, "", "refused");
		assert.match(html, /data-sk-filter="refused" aria-pressed="true">Refused <span class="sk-n">1<\/span>/);
		assert.doesNotMatch(html, /data-sk-add="a"/);
		assert.match(skillsList({ found: rows, allowlist: [] }, "", "refused"), /<b class="sk-name">c<\/b>/);
	});

	test("Skills and plugins (#346): the section shows its fixed copy, a status chip with the reason, Add or Remove, Update for a newer plugin, and escapes what the folders say", () => {
		const view = {
			found: [
				{ name: "user:a", source: "user", description: "<img src=x onerror=alert(1)>", added: false, status: "ok" },
				{ name: "kit:x", source: "kit", description: "d", added: true, status: "ok", pluginDir: "/p/2", newer: "/p/2" },
				{ name: "user:bad", source: "user", description: "d", added: false, status: "refused", problem: "names `hooks` in its front matter" },
			],
			allowlist: [{ name: "kit:x", status: "ok" }, { name: "user:gone", status: "missing", problem: "no gone/SKILL.md" }],
		};
		const html = skillsSection(view, "");
		assert.match(html, /Claude Code engine only\. An allowed skill is offered to each step; the model decides when to use it\. Crew does not force it\./);
		assert.match(html, /<input type="search" class="field" aria-label="Search skills"/);
		assert.doesNotMatch(html, /<input[^>]* id=/, "the search box has no id: it would count as Not saved");
		assert.match(html, /data-sk-add="user:a"/);
		assert.match(html, /data-sk-remove="kit:x"/);
		assert.doesNotMatch(html, /data-sk-add="user:bad"/, "a refused row has no Add");
		assert.match(html, /names `hooks` in its front matter/);
		assert.match(html, /Newer version installed/);
		assert.match(skillsSection(view, "", "updates"), /data-sk-update="kit"/);
		assert.match(html, /data-sk-import/);
		assert.doesNotMatch(html, /<img src=x/, "descriptions are escaped text");
		assert.match(html, /&lt;img src=x/);
		assert.match(skillsSection(undefined, ""), /Loading your skills/);
		assert.doesNotMatch(html, /user:gone/, "an allowed name with no folder shows only under Not found");
		assert.match(html, /data-sk-filter="missing"[^>]*>Not found <span class="sk-n">1/);
		assert.match(skillsSection(view, "", "missing"), /data-sk-remove="user:gone"/);
		assert.doesNotMatch(html, /Plugin updates/, "plugin Update rows show only under Updates available");
		assert.doesNotMatch(html, /Your allowlist/, "allowed skills show once, in the list with the Added filter");
		assert.doesNotMatch(skillsSection({ found: [], allowlist: [] }, ""), /Allowed, but not found/);
		assert.match(skillsList(view, "zzz"), /No skill matches/);
	});

	test("Skills and plugins (#346): the import sheet says Add N, Already added M, Skipped K with reasons; the toast repeats the server's skipped list", () => {
		const sheetHtml = importSheet({ add: ["user:a", "user:b"], already: 3, refused: [{ name: "user:bad", problem: "names `hooks`" }] });
		assert.match(sheetHtml, /Add 2\. Already added: 3\. Skipped: 1/);
		assert.match(sheetHtml, /user:bad/);
		assert.match(sheetHtml, /data-sk-confirm/);
		assert.match(importSheet({ add: [], already: 1, refused: [] }), /data-sk-confirm[^>]* disabled/, "nothing to add: Confirm is off");
		assert.equal(resultNote({ saved: ["a", "b"], skipped: [] }), "Added 2.");
		assert.equal(resultNote({ saved: ["a"], skipped: [{ name: "user:d", problem: "names `hooks`" }] }), "Added 1. Skipped 1: user:d (names `hooks`).");
		assert.equal(resultNote({ saved: [], skipped: [] }), "Nothing changed.");
	});

	test("Skills and plugins (#346): Settings loads the section only when it opens, and saves by its own buttons", () => {
		const js = ui("settings.js");
		assert.match(js, /import "\/claude-skills-edit\.js";/);
		assert.match(js, /part\("skills", `<div id="sk-root">\$\{skillsSection\(undefined\)\}<\/div>`\)/);
		assert.doesNotMatch(js, /api\("\/api\/claude-skills"/, "not in the page's Promise.all: no read of ~/.claude on every load");
		const edit = ui("claude-skills-edit.js");
		assert.match(edit, /api\("\/api\/claude-skills"\)/);
		assert.doesNotMatch(edit, /\/api\/settings/, "the section never writes through /api/settings");
		const css = ui("settings.css");
		assert.match(css, /#view\[data-sec="skills"\] \[data-part~="skills"\]/);
	});
});

describe("#396: an unlimited job cap on the page", () => {
	const job = { id: "j1", task: "t", branch: "crew/j1", status: "over_budget", resumeFrom: "working", costTotal: 3, costCap: "unlimited", steps: [], note: "an unlimited job cost cap needs crew's spending cap for all jobs: set spendCapUsd" };
	const BAD = /\$unlimited|Infinity|NaN|null/;

	test("no bar, the word on every card, and the stop names the cap for all jobs", () => {
		assert.equal(costPercent(job), 0);
		assert.equal(costPercent({ costTotal: 3, costCap: 6 }), 50);
		assert.match(nextHint(job).text ?? "", /Crew's spending cap for all jobs stopped this job/);
		assert.equal(confirmCopy("resume", job).title, "Resume this job?");
		const cards = threadMessages(job);
		assert.ok(cards.length > 0);
		for (const c of cards) assert.doesNotMatch(`${c.title ?? ""} ${c.text ?? ""}`, BAD, JSON.stringify(c));
		assert.match(cards.at(-1).text, /Over budget: \$3\.00 of unlimited/);
		assert.equal(cards.at(-1).title, "Stopped by the cap for all jobs");
		assert.match(capCopy({ ...job, status: "working" }).body, /spent \$3\.00, with no job cap \(unlimited\)\./);
		assert.doesNotMatch(capCopy({ ...job, status: "working" }).body, BAD);
	});

	test("the box: Settings saves the word, and each cost cap field has one that turns the number off", () => {
		assert.deepEqual(jobCapUpdate("", false, true), { update: { jobCostCapUsd: "unlimited" } });
		assert.deepEqual(jobCapUpdate("12", false, true), { update: { jobCostCapUsd: "unlimited" } }, "the box wins over a number");
		assert.deepEqual(jobCapUpdate("12", false), { update: { jobCostCapUsd: 12 } });
		assert.equal(capFieldValue("7", true), "unlimited");
		assert.equal(capFieldValue(" 7 ", false), 7);
		assert.equal(capFieldValue("", false), undefined);
		assert.equal(capFieldValue(undefined, undefined), undefined);
		const box = unlimitedBox("cost-cap", true);
		// A switch row as the other toggles in the sheet, with a 44 px target (.switch::after), not a 22 px .flag box (#436)
		assert.match(box, /^<div class="setting"><div class="grow"><label for="cost-cap-unlimited">No job cap \(unlimited\)<\/label><p id="cost-cap-unlimited-help">Needs a cap for all jobs together \(Settings\)\.<\/p><\/div>/);
		assert.match(box, /<input type="checkbox" role="switch" class="switch" id="cost-cap-unlimited" data-cap-unlimited="cost-cap" aria-describedby="cost-cap-unlimited-help" checked><\/div>$/);
		assert.doesNotMatch(unlimitedBox("nj-cap", false), /checked/);
		const on = spendSection({ spendCapUsd: 100, jobCostCapUsd: "unlimited" }, { window: "month", spentUsd: 0, capUsd: 100 });
		assert.match(on, /id="s-job-cap"[^>]*value=""[^>]*disabled>/, "the number field is off and never shows the word");
		assert.match(on, /id="s-job-cap-unlimited"[^>]*checked>/);
		const off = spendSection({ jobCostCapUsd: 9 }, { window: "month", spentUsd: 0 });
		assert.match(off, /id="s-job-cap"[^>]*value="9"[^>]*aria-describedby="s-job-cap-help">/);
		assert.doesNotMatch(off, /id="s-job-cap-unlimited"[^>]*checked/);
		for (const file of ["composer.js", "screens.js"]) assert.match(ui(file), /unlimitedBox\("(nj-cap|cost-cap)"/, file);
		assert.match(ui("composer.js"), /dataset\?\.capUnlimited\) \$\(`#\$\{ev\.target\.dataset\.capUnlimited\}`\)\.disabled = ev\.target\.checked/);
		assert.match(ui("app.js"), /\$\("#cost-cap-unlimited"\)\?\.checked \? "unlimited"/);
		for (const file of ["board.js", "thread-view.js"]) assert.match(ui(file), /capLabel\(/, file);
	});
});
