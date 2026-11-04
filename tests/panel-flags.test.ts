import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { buildCommand } from "../src/panel/runner.ts";
import { actionLabel, actionsFor, confirmCopy, findingsHtml, filingFlags, newJobNotice, nextHint, pendingFindings } from "../src/panel/ui/render.js";

const repo = "/work/r";
const ID = "j202611021906ab12";
const run = (o: object) => buildCommand({ action: "run", profile: "crew", repo, ...o } as never);

describe("new job flags reach the CLI", () => {
	test("each flag becomes its exact argument", () => {
		assert.deepEqual(run({ task: "t", ci: true, confirmPr: true, runHooks: true, fileIssues: true, costCap: 9 }).args, ["run", "--ci", "t", "--repo", repo, "--confirm-pr", "--run-hooks", "--file-issues", "--cost-cap", "9"]);
		assert.deepEqual(run({ task: "t", noIssues: true, costCap: 3.5 }).args, ["run", "t", "--repo", repo, "--no-issues", "--cost-cap", "3.5"]);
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
			[{ task: "t", fileIssues: true }, /fileIssues needs ci/],
			[{ task: "t", ci: true, noIssues: true }, /noIssues is for local jobs/],
			[{ task: "t", costCap: 0 }, /costCap/],
			[{ task: "t", costCap: -1 }, /costCap/],
			[{ task: "t", costCap: "5" }, /costCap/],
			[{ task: "t", costCap: null }, /costCap/],
			[{ task: "t", costCap: 51 }, /costCap/],
		];
		for (const [o, why] of bad) assert.throws(() => run(o), why, JSON.stringify(o));
	});

	test("run-only flags are refused on other actions", () => {
		for (const k of ["confirmPr", "runHooks", "noIssues", "fileIssues", "issue"]) {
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
		assert.match(c.body, /Sphinx does not ask/);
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
		assert.deepEqual(filingFlags(false, true), {});
		assert.deepEqual(filingFlags(false, false), { noIssues: true });
		assert.deepEqual(filingFlags(true, false), {});
		assert.deepEqual(filingFlags(true, true), { fileIssues: true });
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
	const js = ["app.js", "core.js", "screens.js"].map((f) => readFileSync(new URL(`../src/panel/ui/${f}`, import.meta.url), "utf8")).join("\n");
	for (const id of ["nj-issue", "nj-confirm", "nj-hooks", "nj-issues", "nj-cap"]) assert.match(js, new RegExp(`<label for="${id}">`), id);
	assert.match(js, /id="nj-confirm"[^>]* checked/);
	assert.match(js, /id="nj-issues"[^>]* checked/);
	assert.match(js, /\$\("#nj-issues"\)\.checked = !/, "filing is off by default in CI mode");
	assert.doesNotMatch(js, /id="nj-hooks"[^>]* checked/);
	assert.match(js, /findingsHtml\(j\)/);
	assert.match(js, /actionLabel\(a, j\)/);
});
