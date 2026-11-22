import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { DEFAULTS, withJobModels } from "../src/config.ts";
import { buildCommand } from "../src/panel/runner.ts";
import { collectModels, inheritedModels, joinModel, modelRows, ROLE_INFO, scopeValues, splitModel } from "../src/panel/ui/models.js";
import { actionLabel, actionsFor, confirmCopy, findingsHtml, filingFlags, newJobNotice, nextHint, pendingFindings, skipsOf } from "../src/panel/ui/render.js";

const repo = "/work/r";
const ID = "j202611021906ab12";
const run = (o: object) => buildCommand({ action: "run", profile: "crew", repo, ...o } as never);

describe("new job flags reach the CLI", () => {
	test("each flag becomes its exact argument", () => {
		assert.deepEqual(run({ task: "t", ci: true, confirmPr: true, runHooks: true, fileIssues: true, costCap: 9 }).args, ["run", "--ci", "t", "--repo", repo, "--confirm-pr", "--run-hooks", "--file-issues", "--cost-cap", "9"]);
		assert.deepEqual(run({ task: "t", noIssues: true, costCap: 3.5 }).args, ["run", "t", "--repo", repo, "--no-issues", "--cost-cap", "3.5"]);
	});

	test("a job can pick its models, its agent engine (#195), and say yes or no to auto-approve and to filing", () => {
		assert.deepEqual(run({ task: "t", autoApprove: true, models: { worker: "a/b:high", planner: "c/d" } }).args, ["run", "t", "--repo", repo, "--auto-approve", "--model", "worker=a/b:high", "--model", "planner=c/d"]);
		assert.deepEqual(run({ task: "t", engine: "claude" }).args, ["run", "t", "--repo", repo, "--engine", "claude"]);
		assert.deepEqual(run({ task: "t", engine: "pi" }).args, ["run", "t", "--repo", repo, "--engine", "pi"]);
		assert.deepEqual(run({ task: "t", autoApprove: false }).args, ["run", "t", "--repo", repo, "--no-auto-approve"]);
		assert.deepEqual(run({ task: "t", skipPlanApproval: true, skipPushApproval: false }).args, ["run", "t", "--repo", repo, "--skip-plan-approval", "--no-skip-push-approval"]);
		assert.deepEqual(run({ task: "t", skipPushApproval: true }).args, ["run", "t", "--repo", repo, "--skip-push-approval"]);
		assert.deepEqual(run({ task: "t", skipMergeApproval: true }).args, ["run", "t", "--repo", repo, "--skip-merge-approval"], "#267");
		assert.deepEqual(run({ task: "t", skipPlan: true, skipReview: false }).args, ["run", "t", "--repo", repo, "--skip-plan", "--no-skip-review"], "ADR 0045");
		assert.deepEqual(run({ task: "t", skipReview: true }).args, ["run", "t", "--repo", repo, "--skip-review"]);
		assert.throws(() => run({ task: "t", ci: true, skipPlan: true }), /skipPlan is for local jobs/, "a CI job has no plan or review to skip");
		assert.throws(() => run({ task: "t", skipReview: "yes" }), /skipReview must be true or false/);
		for (const k of ["skipPlan", "skipReview"]) assert.throws(() => run({ task: "t", [k]: true, profile: "crew-plain" }), /skipping an approval or a step needs the permission gate/, "no gate: no reviewer and no Tier 2 check would be left");
		assert.deepEqual(run({ task: "t", skipReview: false, profile: "crew-plain" }).args, ["run", "t", "--repo", repo, "--no-skip-review"], "an opt-out needs no gate");
		assert.deepEqual(run({ task: "t", fileIssues: true }).args, ["run", "t", "--repo", repo, "--file-issues"]);
		assert.deepEqual(run({ task: "t", ci: true, models: { reproducer: "a/b" } }).args, ["run", "--ci", "t", "--repo", repo, "--model", "reproducer=a/b"]);
	});

	test("no gate and no approvals (or Claude Code engine) together are refused", () => {
		assert.throws(() => buildCommand({ action: "run", profile: "crew-plain", repo, task: "t", autoApprove: true } as never), /permission gate/);
		assert.throws(() => buildCommand({ action: "run", profile: "crew-plain", repo, task: "t", skipPushApproval: true } as never), /permission gate/);
		assert.throws(() => buildCommand({ action: "run", profile: "crew-plain", repo, task: "t", skipMergeApproval: true } as never), /permission gate/, "#267");
		assert.throws(() => buildCommand({ action: "run", profile: "crew-plain", repo, task: "t", engine: "claude" } as never), /permission gate/);
		assert.deepEqual(buildCommand({ action: "run", profile: "crew-plain", repo, task: "t", engine: "pi" } as never).args, ["run", "t", "--repo", repo, "--engine", "pi"]);
		assert.deepEqual(buildCommand({ action: "run", profile: "crew-plain", repo, task: "t", autoApprove: false } as never).args, ["run", "t", "--repo", repo, "--no-auto-approve"]);
	});

	test("a flag set to false adds nothing", () => {
		assert.deepEqual(run({ task: "t", ci: true, confirmPr: false, runHooks: false, noIssues: false, fileIssues: false }).args, ["run", "--ci", "t", "--repo", repo]);
	});

	test("a GitHub issue replaces the task, in CI mode", () => {
		assert.deepEqual(run({ ci: true, issue: "o/r#7" }).args, ["run", "--ci", "--issue", "o/r#7", "--repo", repo]);
	});

	test("refused: what the CLI would refuse or could misread", () => {
		const bad: [object, RegExp][] = [
			[{ task: "t", confirmPr: true }, /confirmPr/],
			[{ task: "t", runHooks: true }, /runHooks/],
			[{ task: "t", issue: "o/r#7" }, /issue/],
			[{ ci: true, task: "t", issue: "o/r#7" }, /issue/],
			[{ ci: true, issue: "o/r" }, /issue/],
			[{ ci: true, issue: "--repo#1" }, /issue/],
			[{ ci: true, issue: "o/r#1;id" }, /issue/],
			[{ ci: true, issue: 7 }, /issue/],
			[{ task: "t", ci: true, confirmPr: "yes" }, /confirmPr/],
			[{ task: "t", ci: true, runHooks: 1 }, /runHooks/],
			[{ task: "t", noIssues: "true" }, /noIssues/],
			[{ task: "t", ci: true, fileIssues: "true" }, /fileIssues/],
			[{ task: "t", noIssues: true, fileIssues: true }, /noIssues and fileIssues/],
			[{ task: "t", autoApprove: "yes" }, /autoApprove/],
			[{ task: "t", ci: true, autoApprove: true }, /autoApprove is for local jobs/],
			[{ task: "t", ci: true, autoApprove: false }, /autoApprove is for local jobs/],
			[{ task: "t", skipPlanApproval: "yes" }, /skipPlanApproval/],
			[{ task: "t", ci: true, skipPushApproval: true }, /skipPushApproval is for local jobs/],
			[{ task: "t", ci: true, skipMergeApproval: true }, /skipMergeApproval is for local jobs/],
			[{ task: "t", skipMergeApproval: "yes" }, /skipMergeApproval must be true or false/],
			[{ task: "t", models: "a/b" }, /models/],
			[{ task: "t", models: [] }, /models/],
			[{ task: "t", models: { boss: "a/b" } }, /boss/],
			[{ task: "t", models: { coach: "a/b" } }, /coach/],
			[{ task: "t", models: { worker: "a b" } }, /worker/],
			[{ task: "t", models: { worker: "--api-key" } }, /worker/],
			[{ task: "t", models: { worker: 3 } }, /worker/],
			[{ task: "t", ci: true, noIssues: true }, /noIssues is for local jobs/],
			[{ task: "t", costCap: 0 }, /costCap/],
			[{ task: "t", costCap: -1 }, /costCap/],
			[{ task: "t", costCap: "5" }, /costCap/],
			[{ task: "t", costCap: null }, /costCap/],
			[{ task: "t", costCap: 51 }, /costCap/],
			[{ task: "t", engine: "durable" }, /engine must be pi or claude/],
			[{ task: "t", ci: true, engine: "claude" }, /engine is for local jobs/],
		];
		for (const [o, why] of bad) assert.throws(() => run(o), why, JSON.stringify(o));
	});

	test("run-only flags are refused on other actions", () => {
		for (const k of ["confirmPr", "runHooks", "noIssues", "fileIssues", "issue", "autoApprove", "skipPlanApproval", "skipPushApproval", "skipMergeApproval", "models", "engine"]) {
			assert.throws(() => buildCommand({ action: "approve", profile: "crew", jobId: ID, [k]: true } as never), new RegExp(k));
		}
	});

	test("issues action files with a checked job id, and asks for nothing else", () => {
		assert.deepEqual(buildCommand({ action: "issues", profile: "crew", jobId: ID }).args, ["issues", ID, "--file"]);
		assert.throws(() => buildCommand({ action: "issues", profile: "crew", jobId: "--help" }), /job id/);
	});
});

describe("issues on the job page", () => {
	const f = (o: object = {}) => ({ kind: "bug", title: "Totals round down", where: "src/a.ts:1", impact: "Wrong total", fix: "Round later", ...o });

	test("the button shows while something is not filed and the job has stopped", () => {
		assert.ok(actionsFor({ status: "done", findings: [f()] }).includes("issues"));
		assert.ok(actionsFor({ status: "cancelled", findings: [f()] }).includes("issues"));
		assert.ok(!actionsFor({ status: "done", findings: [f({ issueUrl: "https://x/issues/1" })] }).includes("issues"));
		assert.ok(!actionsFor({ status: "done" }).includes("issues"));
		assert.ok(!actionsFor({ status: "working", liveRun: true, steps: [{}], findings: [f()] }).includes("issues"), "crew refuses while it runs");
	});

	test("label and confirm count what is left", () => {
		const job = { id: ID, status: "done", findings: [f(), f({ title: "Two two" }), f({ issueUrl: "https://x/issues/1" })] };
		assert.equal(pendingFindings(job).length, 2);
		assert.equal(actionLabel("issues", job), "File issues (2)");
		const c = confirmCopy("issues", job);
		assert.match(c.title, /File 2 issues/);
		assert.match(c.body, /same title/);
		assert.equal(c.danger, false);
		assert.match(confirmCopy("issues", { ...job, findings: [f()] }).title, /File 1 issue on/);
	});

	test("model text is escaped; only an https url becomes a link", () => {
		const html = findingsHtml({
			findings: [
				f({ title: "<img src=x onerror=alert(1)>", impact: "<script>x</script>", issueUrl: "https://github.com/o/r/issues/1" }),
				f({ title: "Bad link here", issueUrl: "javascript:alert(1)" }),
				f({ title: "Failed one", error: "no <label>" }),
			],
			findingProblems: ["<b>bad</b> block"],
		});
		assert.ok(!html.includes("<img"));
		assert.ok(!html.includes("<script"));
		assert.ok(!html.includes('href="javascript'));
		assert.match(html, /href="https:\/\/github.com\/o\/r\/issues\/1"/);
		assert.match(html, /Not filed: no &lt;label&gt;/);
		assert.match(html, /&lt;b&gt;bad&lt;\/b&gt; block/);
		assert.equal(findingsHtml({}), "");
	});
});

describe("CI job waiting for a person", () => {
	const job = { id: ID, branch: "crew/x", status: "awaiting_push_approval", ci: { tests: {} }, prBase: "develop" };

	test("the words say plain push and draft, never Sphinx", () => {
		const c = confirmCopy("accept", job, "develop");
		assert.match(c.body, /plain git push/);
		assert.match(c.body, /draft PR into develop/);
		assert.doesNotMatch(c.body, /Sphinx/);
		assert.doesNotMatch(c.body, /started from/);
		const hint = nextHint(job, "develop");
		assert.doesNotMatch(hint.text, /Sphinx asks/);
		assert.equal(hint.command, `crew approve ${ID} --base develop`);
	});

	test("another base warns about commits crew never reviewed", () => {
		assert.match(confirmCopy("accept", job, "main").body, /started from develop/);
	});
});

describe("new job notice", () => {
	test("CI with the question on says it waits, and does not claim no approvals", () => {
		const n = newJobNotice({ ci: true, skipPermissions: false, confirmPr: true });
		assert.match(n.text, /asks you before/);
		assert.doesNotMatch(n.text, /no approvals/);
	});

	test("CI with the question off says no approvals, in red", () => {
		const n = newJobNotice({ ci: true, skipPermissions: false, confirmPr: false });
		assert.match(n.text, /no approvals/);
		assert.equal(n.danger, true);
	});

	test("repo hooks warn: outside the gate, keyring login still works", () => {
		const n = newJobNotice({ ci: true, skipPermissions: false, confirmPr: true, runHooks: true });
		assert.match(n.text, /outside the permission gate/);
		assert.match(n.text, /keyring/);
		assert.equal(n.danger, true);
	});

	test("the filing box sends the flag of the job's mode", () => {
		assert.deepEqual(filingFlags(false, true), { fileIssues: true }, "says so: the global flag may be off");
		assert.deepEqual(filingFlags(false, false), { noIssues: true });
		assert.deepEqual(filingFlags(true, false), {});
		assert.deepEqual(filingFlags(true, true), { fileIssues: true });
	});

	test("the merge skip is a red notice and its own box, off unless the person turns it on (#267)", () => {
		const merge = newJobNotice({ ci: false, skipMergeApproval: true });
		assert.equal(merge.danger, true);
		assert.match(merge.text, /Merge approval skipped: .*no person/);
		assert.match(merge.text, /Tier 2 change.*cost over the cap.*crew:hold/);
		assert.match(merge.text, /does not go with Check for duplicates: crew refuses the run/, "#279");
		assert.doesNotMatch(newJobNotice({ ci: false }).text, /Merge approval skipped/);
		assert.doesNotMatch(newJobNotice({ ci: true, skipMergeApproval: true }).text, /Merge approval skipped/, "CI mode has no such box");
		const js = readFileSync(new URL("../src/panel/ui/composer.js", import.meta.url), "utf8");
		assert.match(js, /<input type="checkbox" role="switch" class="switch" id="nj-skip-merge"[^>]*><\/div>/, "an unchecked switch: no default, no Settings value");
		assert.doesNotMatch(js, /id="nj-skip-merge"[^>]*checked/);
		assert.match(js, /\.\.\.\(!ci && \$\("#nj-skip-merge"\)\?\.checked \? \{ skipMergeApproval: true \} : \{\}\)/, "sent only when the box is on, never in CI mode");
		assert.doesNotMatch(readFileSync(new URL("../src/panel/ui/settings.js", import.meta.url), "utf8"), /skipMergeApproval/, "Settings never writes it");
	});

	test("auto-approve is said plainly, as a danger, with what still stops it", () => {
		const push = newJobNotice({ ci: false, skipPushApproval: true });
		assert.equal(push.danger, true);
		assert.match(push.text, /no person/i);
		assert.match(push.text, /NEEDS HUMAN/);
		assert.doesNotMatch(push.text, /waits for your approval/);
		const plan = newJobNotice({ ci: false, skipPlanApproval: true });
		assert.match(plan.text, /Plan approval skipped/);
		assert.doesNotMatch(plan.text, /Push approval skipped/);
		assert.deepEqual(skipsOf({ autoApprove: true }), { plan: true, push: true }, "an old settings file shows both on");
		assert.deepEqual(skipsOf({ autoApprove: true, skipPushApproval: false }), { plan: true, push: false });
	});

	test("a model and its reasoning level are one value to crew, two controls to you", () => {
		assert.deepEqual(splitModel("anthropic/claude-opus-5-5:high"), { id: "anthropic/claude-opus-5-5", level: "high" });
		assert.deepEqual(splitModel("anthropic/claude-opus-5-5"), { id: "anthropic/claude-opus-5-5", level: "" });
		assert.deepEqual(splitModel("x/y:free"), { id: "x/y:free", level: "" }, "not a level: stays part of the name");
		assert.deepEqual(splitModel(undefined), { id: "", level: "" });
		assert.equal(joinModel("a/b", "high"), "a/b:high");
		assert.equal(joinModel("a/b", ""), "a/b");
		assert.equal(joinModel("", ""), "");
		assert.equal(joinModel(" a/b ", "low"), "a/b:low");
	});

	test("model rows: blank means inherit; a level with no model is an error, not a guess", () => {
		assert.deepEqual(collectModels({ worker: { id: "a/b", level: "max" }, planner: { id: "", level: "" }, reviewer: { id: "c/d", level: "" } }), { models: { worker: "a/b:max", reviewer: "c/d" } });
		assert.match(collectModels({ worker: { id: "", level: "high" } }).error ?? "", /worker/);
	});

	test("a row shows the inherited model, and escapes what it shows", () => {
		const html = modelRows("s", ["worker"], { worker: "a/b:high" }, { worker: "x/<y>" });
		assert.match(html, /id="s-worker-model"/);
		assert.match(html, /value="a\/b"/);
		assert.match(html, /<option value="high" selected>/);
		assert.match(html, /placeholder="Default: x\/&lt;y&gt;"/);
		assert.match(modelRows("s", ["worker"], {}, { worker: "x/<y>" }, {}, false, ["a/b"]), /<option value="">Default: x\/&lt;y&gt;<\/option>/, "with a menu, the empty choice names it");
		assert.match(html, /<label for="s-worker-model"/);
		assert.match(html, /<label for="s-worker-level"/);
	});

	test("a row says what its role does in one short line, tied to its field for a screen reader", () => {
		const html = modelRows("s", ["worker", "planner"], {}, {}, { worker: { does: "Writes <code>" } });
		assert.match(html, /id="s-worker-does"[^>]*>Writes &lt;code&gt;</);
		assert.match(html, /id="s-worker-model"[^>]*aria-describedby="s-worker-does"/);
		assert.doesNotMatch(html, /s-planner-does/, "no text, no empty line and no dangling reference");
		for (const [role, info] of Object.entries(ROLE_INFO as Record<string, { does: string }>)) assert.ok(info.does.length <= 50, `${role}: keep it to one short line`);
	});

	test("a suggestion can be used with one button, and says so when it is already in use", () => {
		const info = { worker: { does: "x", suggest: [["Suggested", "c/d:low"], ["No balance", "e/f:high"]] } };
		const html = modelRows("s", ["worker"], { worker: "e/f:high" }, {}, info);
		assert.match(html, /Suggested: c\/<wbr>d, low/, "a narrow column breaks after the provider (M4)");
		assert.match(html, /<button type="button"[^>]*data-use-model="c\/d:low"[^>]*data-use-field="s-worker"[^>]*aria-label="Use c\/d, low for worker"/);
		assert.match(html, /No balance: e\/<wbr>f, high\. In use\./);
		assert.doesNotMatch(html, /data-use-model="e\/f:high"/, "already in use: no button");
		const js = readFileSync(new URL("../src/panel/ui/app.js", import.meta.url), "utf8");
		assert.match(js, /d\.useModel/, "the button fills the row");
	});

	test("the suggested models are valid, cover every role Settings offers, and Settings does not enforce different vendors (#170)", () => {
		const info: Record<string, { suggest: string[][] }> = ROLE_INFO;
		const models = Object.fromEntries(Object.entries(info).map(([role, i]) => [role, i.suggest[0][1]]));
		assert.deepEqual(models, { planner: "anthropic/claude-opus-5-5:high", worker: "anthropic/claude-sonnet-5-5:medium", reviewer: "radius/gpt-6.1-sol:high", reproducer: "anthropic/claude-sonnet-5-5:medium", coach: "anthropic/claude-opus-5-5:high", triager: "anthropic/claude-sonnet-5-5:low", picker: "anthropic/claude-opus-5-5:medium" });
		assert.doesNotThrow(() => withJobModels(DEFAULTS, models));
		assert.equal(info.reviewer.suggest[1][1], "zai/glm-5.3:high", "the choice for an account with no Radius balance");
		assert.equal(info.picker.suggest[0][1], DEFAULTS.models.picker, "the suggestion is the picker's default");
		const js = readFileSync(new URL("../src/panel/ui/settings.js", import.meta.url), "utf8");
		assert.deepEqual(JSON.parse(/const ROLES = (\[.*?\]);/.exec(js)![1]).sort(), Object.keys(info).sort());
		assert.match(js, /modelRows\("s", ROLE_ROWS, values, inherited, ROLE_INFO, true, modelChoices\)/, "Settings has the fallback fields (#117)");
		assert.match(js, /modelChoicesSection\(settings, scope, switchRow, modelChoices, modelRows\("s", \["picker"\], values, inherited, ROLE_INFO, true, modelChoices\), modelsEntry\)/, "the picker's own row is in its section, and a folder's lists come from its entry (#362)");
		assert.match(js, /readModelRows\("s", ROLES\)/, "Save changes reads the picker's row too");
		assert.doesNotMatch(js, /different vendor/i);
	});

	test("the Settings flags are named switches, and show only the words for their state", () => {
		const js = readFileSync(new URL("../src/panel/ui/settings.js", import.meta.url), "utf8");
		for (const id of ["s-skip-plan", "s-skip-push", "s-issues", "s-ideas", "s-triage", "s-scripts"]) assert.match(js, new RegExp(`switchRow\\("${id}", "[^"]+"`), id);
		assert.match(js, /<label for="\$\{id\}">\$\{label\}<\/label>[^]*<input type="checkbox" role="switch" id="\$\{id\}" class="switch"/, "each one a labelled switch");
		const css = readFileSync(new URL("../src/panel/ui/app.css", import.meta.url), "utf8");
		assert.match(css, /\.setting:has\(\.switch:checked\) \.when-off/);
		assert.match(css, /\.setting:not\(:has\(\.switch:checked\)\) \.when-on/);
	});

	test("what each scope inherits", () => {
		const defaults = { worker: "d/w", planner: "d/p" };
		const settings = { models: { worker: "g/w" }, repos: { "/r": { models: { planner: "f/p" } } } };
		assert.deepEqual(scopeValues(settings, ""), { worker: "g/w" });
		assert.deepEqual(scopeValues(settings, "/r", settings.repos["/r"]), { planner: "f/p" }, "the folder's entry as the server matched it (#82)");
		assert.deepEqual(scopeValues(settings, "/R", {}), {}, "the page never looks the folder up itself");
		assert.deepEqual(scopeValues(settings, "/none", {}), {});
		assert.deepEqual(inheritedModels(defaults, settings, ""), defaults);
		assert.deepEqual(inheritedModels(defaults, settings, "/r"), { worker: "g/w", planner: "d/p" });
	});

	test("filing from a CI job is said plainly", () => {
		assert.match(newJobNotice({ ci: true, fileIssues: true }).text, /files what its steps found/);
		assert.doesNotMatch(newJobNotice({ ci: true }).text, /files/);
	});

	test("filing off is said plainly, and is not a danger on its own", () => {
		const n = newJobNotice({ ci: false, skipPermissions: false, noIssues: true });
		assert.match(n.text, /files no issues/);
		assert.equal(n.danger, false);
	});
});

test("the New job form has every control, with a label; the question is on by default", () => {
	const js = ["app.js", "core.js", "screens.js", "settings.js", "composer.js", "thread-view.js"].map((f) => readFileSync(new URL(`../src/panel/ui/${f}`, import.meta.url), "utf8")).join("\n");
	for (const id of ["nj-issue", "nj-confirm", "nj-hooks", "nj-issues", "nj-cap", "nj-engine", "s-engine"]) assert.match(js, new RegExp(`<label for="${id}">`), id);
	assert.match(js, /id="nj-confirm"[^>]* checked/);
	// #195: the engine starts at Default, which sends no engine, so CREW_ENGINE still beats settings.json for a panel-started job.
	assert.match(js, /<select id="nj-engine"[^>]*><option value="" selected>Default \(Settings: /);
	assert.match(js, /<p id="nj-engine-help" class="muted">Default sends no engine: the crew process decides as for crew run, so its CREW_ENGINE beats Settings\./, "the option stays short enough for a phone (#228); the help says CREW_ENGINE");
	assert.doesNotMatch(js, /id="nj-engine"[\s\S]{0,400}\$\{\(defaults\.engine \?\? "pi"\) === v \? "selected"/, "no engine is preselected");
	assert.match(js, /\.\.\.\(!ci && \$\("#nj-engine"\)\?\.value \? \{ engine: \$\("#nj-engine"\)\.value \} : \{\}\)/, "an empty value sends no engine");
	assert.match(js, /id="nj-issues"[^>]*\$\{defaults\.fileIssues \? "checked" : ""\}/, "filing starts from the settings");
	assert.match(js, /<div id="nj-auto-wrap">/, "one block holds the two approvals, hidden in CI mode");
	assert.match(js, /<label for="nj-ask-\$\{k\}">\$\{title\}<\/label>/, "each switch has its label");
	for (const [id, step] of [["nj-skip-plan", "plan"], ["nj-skip-push", "push"]]) {
		assert.match(js, new RegExp(`ask\\("${step}", "Ask me before`), `${id}: its Ask me switch`);
		assert.match(js, new RegExp(`id="${id}"[^>]*\\$\\{defaults\\.skips\\.${step} \\? "checked" : ""\\}`), `${step} approval starts from the settings`);
	}
	assert.match(js, /\$\("#nj-issues"\)\.checked = !/, "filing is off by default in CI mode");
	assert.doesNotMatch(js, /id="nj-hooks"[^>]* checked/);
	assert.match(js, /findingsHtml\(j\)/);
	assert.match(js, /actionLabel\(a, j\)/);
});
