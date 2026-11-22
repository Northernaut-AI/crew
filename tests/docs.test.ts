import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { AGENT_MD_MAX, agentMarkdown, headingId, markdownToHtml, taskParts } from "../src/panel/ui/markdown.js";
import { CHAPTERS } from "../src/panel/ui/render.js";

/** The handbook against the code, so a new command, flag, variable, route or export cannot go undocumented. */
const root = fileURLToPath(new URL("../", import.meta.url));
const read = (f: string) => readFileSync(join(root, f), "utf8");
const chapter = (slug: string) => read(`docs/handbook/${slug}.md`);
const slugs = (CHAPTERS as { slug: string }[]).map((c) => c.slug);
const withoutFences = (md: string) => md.replace(/^```[\s\S]*?^```/gm, "");
const sources = (readdirSync(join(root, "src"), { recursive: true }) as string[]).filter((f) => /\.(ts|js)$/.test(f)).map((f) => `src/${f.replaceAll("\\", "/")}`);
/** A name counts only as a whole word: `CREW_PI` inside `CREW_PI_REPO`, or `--base` inside `--base-x`, is not it (#36). */
const missing = (names: string[], text: string) => [...new Set(names)].filter((n) => !new RegExp(`(?<![\\w$-])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$-])`).test(text));

describe("handbook", () => {
	test("the chapter list equals the folder", () => {
		const files = readdirSync(join(root, "docs/handbook")).map((f) => f.replace(/\.md$/, ""));
		assert.deepEqual([...slugs].sort(), files.sort());
	});

	test("every link goes to a chapter and a heading that exist", () => {
		const anchors = new Map(slugs.map((s) => [s, new Set([...withoutFences(chapter(s)).matchAll(/^#{1,4} (.+)$/gm)].map((m) => headingId(m[1].replace(/[`*]/g, ""))))]));
		const bad: string[] = [];
		for (const s of slugs) {
			for (const [, file, anchor] of withoutFences(chapter(s)).matchAll(/\]\((?!https?:)([^)#\s]*)(?:#([^)\s]+))?\)/g)) {
				const target = file ? file.replace(/\.md$/, "") : s;
				if (!anchors.has(target) || (anchor && !anchors.get(target)!.has(anchor))) bad.push(`${s}: ${file}#${anchor}`);
			}
		}
		assert.deepEqual(bad, []);
	});

	test("the code reference names every export", () => {
		const names = sources.flatMap((f) => [...read(f).matchAll(/^export\s+(?:abstract\s+)?(?:async\s+)?(?:function|class|const|let|type|interface)\s+([\w$]+)/gm)].map((m) => m[1]));
		assert.ok(names.length > 100, "the export scan found too little");
		assert.deepEqual(missing(names, chapter("code-reference")), []);
	});

	test("the CLI chapter has every command and flag in the help", () => {
		const help = /const HELP = `([\s\S]*?)`;/.exec(read("src/cli.ts"))![1];
		const words = [...help.matchAll(/crew [a-z][a-z-]*|--[a-z][a-z-]*/g)].map((m) => m[0]);
		assert.ok(words.length > 20, "the help scan found too little");
		assert.deepEqual(missing(words, chapter("cli")), []);
	});

	test("the configuration chapter has every variable crew reads", () => {
		const names = sources.flatMap((f) => [...read(f).matchAll(/(?:process\.env|\benv)(?:\.([A-Z][A-Za-z0-9_]+)|\[["'`]([A-Z][A-Za-z0-9_]+)["'`]\])/g)].map((m) => m[1] ?? m[2]));
		assert.deepEqual(missing(names, chapter("configuration")), []);
	});

	test("the configuration chapter has every .crew.json key", () => {
		const keys = /export interface CrewConfig \{([\s\S]*?)\n\}/.exec(read("src/config.ts"))![1];
		assert.deepEqual(missing([...keys.matchAll(/^\t(\w+):/gm)].map((m) => m[1]), chapter("configuration")), []);
	});

	test("the API chapter has every route and panel action", () => {
		const server = read("src/panel/server.ts");
		const routes = [...server.matchAll(/"(\/api\/[a-z]+)"/g)].map((m) => m[1]);
		assert.ok(routes.length >= 9, "the route scan found too little");
		const actions = JSON.parse(/const ACTIONS = (\[.*?\]);/.exec(read("src/panel/command.ts"))![1]) as string[];
		assert.deepEqual(missing([...routes, ...actions.map((a) => `\`${a}\``)], chapter("panel-api")), []);
		// Routes with an id are regexes such as /^\/api\/jobs\/([^/]+)\/branches$/; the chapter writes them /api/jobs/<job>/branches (#36).
		const withId = [...server.matchAll(/\/\^((?:\\\/(?:[a-z]+|\(\[\^\/\]\+\)))+)\$\//g)].map((m) => m[1].replaceAll("\\/", "/").replaceAll("([^/]+)", "<id>"));
		assert.ok(withId.length >= 3, "the id route scan found too little");
		const api = chapter("panel-api");
		assert.deepEqual(withId.filter((r) => !new RegExp(`\`GET ${r.replaceAll("<id>", "<[a-z]+>")}\``).test(api)), []);
	});

	test("how-it-works has every job status", () => {
		const block = /export type JobStatus =([\s\S]*?)\r?\n\r?\n/.exec(read("src/types.ts"))![1];
		const statuses = [...block.matchAll(/\| "(\w+)"/g)].map((m) => `\`${m[1]}\``);
		assert.ok(statuses.length >= 14);
		assert.deepEqual(missing(statuses, chapter("how-it-works")), []);
	});

	test("the budget chapter states the limits in the code", () => {
		const budget = chapter("budget");
		assert.match(read("src/config.ts"), /costCapUsd: 5,/);
		assert.match(budget, /Default cap \| \$5/);
		assert.match(read("src/config.ts"), /MAX_COST_CAP_USD = 50/);
		assert.match(budget, /\$50 \(`MAX_COST_CAP_USD`\)/);
		assert.match(read("src/improve/trial.ts"), /IMPROVE_CAP_USD = 5;/);
		assert.match(budget, /`IMPROVE_CAP_USD` \| \$5/);
		assert.match(read("src/improve/trial.ts"), /STEP_RESERVE_USD = 0\.25;/);
		assert.match(budget, /`STEP_RESERVE_USD` \| \$0\.25/);
		assert.match(read("src/improve/trial.ts"), /FAILED_STEP_ESTIMATE_USD = 0\.1;/);
		assert.match(budget, /`FAILED_STEP_ESTIMATE_USD` \| \$0\.10/);
	});

	test("the chapters state the other limits in the code (#36)", () => {
		const runner = read("src/panel/runner.ts");
		assert.match(runner, /KEEP_RUNS = 200;/);
		assert.match(runner, /KEEP_DAYS = 30;/);
		for (const c of ["panel", "configuration"]) assert.match(chapter(c), /beyond the newest 200, or older than 30 days/, c);
		assert.match(read("src/cli-options.ts"), /portText === undefined \? 4317 :/);
		assert.match(chapter("cli"), /\| `--port <n>` \| 4317 \|/);
		assert.match(read("src/config.ts"), /TEST_TIMEOUT_MS = 30 \* 60_000;/);
		assert.match(chapter("how-it-works"), /\| One CI test command \| 30 minutes \|/);
		assert.match(read("src/flow-steps.ts"), /export const MAX_TEST_FIXES = 2;/);
		assert.match(chapter("troubleshooting"), /still fails after 2 fix rounds/);
		assert.match(read("src/config.ts"), /maxReviewRounds: 3,/);
		assert.match(chapter("configuration"), /\| `maxReviewRounds` \| 3 \|/);
	});

	test("no chapter holds a home path, a token or an email", () => {
		for (const s of slugs) {
			const text = chapter(s);
			assert.doesNotMatch(text, /\/Users\/|\/home\/|C:\\Users|gh[pousr]_[A-Za-z0-9]{20}|\b[0-9a-f]{48}\b/, s);
			assert.doesNotMatch(text.replaceAll("fix-team@users.noreply.github.com", ""), /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/, s);
		}
	});
});

describe("handbook renderer", () => {
	test("escapes everything, in text, code and tables", () => {
		const html = markdownToHtml("# T\n\nHi <script>x</script> & `<b>`\n\n```\n<img onerror=x>\n```\n\n| A |\n| --- |\n| <i> |\n");
		assert.doesNotMatch(html, /<script|<img|<b>|<i>/);
		assert.match(html, /&lt;script&gt;/);
	});

	test("makes a link only for the web and for chapters", () => {
		const go = (md: string) => markdownToHtml(md, "cli");
		assert.match(go("[a](budget.md)"), /<a href="#budget">a<\/a>/);
		assert.match(go("[a](budget.md#in-ci)"), /<a href="#budget\/in-ci">a<\/a>/);
		assert.match(go("[a](#crew-run)"), /<a href="#cli\/crew-run">a<\/a>/);
		assert.match(go("[a](https://x.dev/y)"), /<a href="https:\/\/x\.dev\/y" target="_blank" rel="noopener noreferrer">a<\/a>/);
		for (const bad of ["[a](javascript:alert(1))", "[a](data:text/html,x)", "[a](../../src/cli.ts)"]) assert.doesNotMatch(go(bad), /<a /, bad);
	});

	test("formats inside links and bold", () => {
		assert.match(markdownToHtml("[`crew run`](cli.md)"), /<a href="#cli"><code>crew run<\/code><\/a>/);
		assert.match(markdownToHtml("**a `b`**"), /<strong>a <code>b<\/code><\/strong>/);
	});

	test("a heading's anchor is the one GitHub makes", () => {
		assert.equal(headingId("crew run --ci"), "crew-run---ci");
		assert.equal(headingId(".crew.json"), "crewjson");
		assert.match(markdownToHtml("## `crew` run"), /<h2 id="crew-run">/);
	});

	test("reads tables, with an escaped pipe in a cell", () => {
		const html = markdownToHtml("| A | B |\n| --- | --- |\n| 1 | `x \\| y` |\n");
		assert.match(html, /<th>A<\/th><th>B<\/th>/);
		assert.match(html, /<td>1<\/td><td><code>x \| y<\/code><\/td>/);
		assert.doesNotMatch(html, /---/);
	});

	test("reads lists, quotes and paragraphs, and keeps the number after a code block", () => {
		assert.match(markdownToHtml("- a\n- b\n"), /<ul><li>a<\/li><li>b<\/li><\/ul>/);
		assert.match(markdownToHtml("2. a\n3. b\n"), /<ol start="2"><li>a<\/li><li>b<\/li><\/ol>/);
		assert.match(markdownToHtml("> a\n> b\n"), /<blockquote><p>a b<\/p><\/blockquote>/);
		assert.match(markdownToHtml("a\nb\n\nc\n"), /<p>a b<\/p>\n<p>c<\/p>/);
	});

	test("an unclosed code fence and a stray pipe end the page without hanging", () => {
		assert.match(markdownToHtml("```\nx"), /<pre><code>x<\/code><\/pre>/);
		assert.match(markdownToHtml("|"), /<table>/);
	});

	test("every chapter renders with no Markdown left in the text", () => {
		for (const s of slugs) {
			const html = markdownToHtml(chapter(s), s).replace(/<pre>[\s\S]*?<\/pre>|<code>[\s\S]*?<\/code>/g, "");
			assert.doesNotMatch(html, /\*\*|^#{1,4} |\]\(/m, s);
		}
	});
});

describe("text from agents and issues", () => {
	test("is escaped, in every place Markdown can put text", () => {
		const html = agentMarkdown("# <img src=x onerror=a>\n\n<script>x</script> **<b>** *<i>* `<u>`\n\n- <s>\n  - <q>\n\n| <a> |\n| --- |\n| <e> |\n\n> <f>\n\n```\n<g>\n```\n\n[<h>](https://x.dev)");
		assert.doesNotMatch(html.replaceAll(/<\/?(h4|p|strong|em|code|ul|li|div|table|thead|tbody|tr|th|td|blockquote|pre)( [^>]*)?>|<a href="https:\/\/x\.dev" target="_blank" rel="noopener noreferrer">|<\/a>|<div class="table">/g, ""), /<[a-z/]/i);
	});
	test("a link works only if it is https: it cannot run code, nor point into the panel", () => {
		assert.match(agentMarkdown("[a](https://x.dev/p)"), /<a href="https:\/\/x\.dev\/p" target="_blank" rel="noopener noreferrer">a<\/a>/);
		for (const href of ["javascript:alert(1)", "http://x.dev", "settings.md", "#jobs", "data:text/html,x", "//x.dev"]) assert.doesNotMatch(agentMarkdown(`[a](${href})`), /<a /, href);
		assert.match(agentMarkdown('[a](https://x.dev/"onclick="b)'), /&quot;onclick=&quot;/);
	});
	test("a heading has no id, so it cannot take the place of a part of the page, and sits below the page's own levels", () => {
		assert.equal(agentMarkdown("# sheet-root"), "<h4>sheet-root</h4>");
		assert.equal(agentMarkdown("###### x"), "<h6>x</h6>");
		assert.match(markdownToHtml("# sheet-root"), /<h1 id="sheet-root">/, "a chapter keeps its anchors");
	});
	test("line breaks stay here, and a chapter still joins its lines", () => {
		assert.equal(agentMarkdown("VERDICT: APPROVE\nAll good"), "<p>VERDICT: APPROVE\nAll good</p>");
		assert.equal(markdownToHtml("a\nb"), "<p>a b</p>");
	});
	test("italics, rules and a nested list, with the numbers of the outer list kept", () => {
		assert.equal(agentMarkdown("*a* **b** 2 * 3 * 4"), "<p><em>a</em> <strong>b</strong> 2 * 3 * 4</p>");
		assert.equal(agentMarkdown("a\n---\nb"), "<p>a</p>\n<hr>\n<p>b</p>");
		assert.equal(agentMarkdown("1. a\n   - b\n2. c"), '<ol start="1"><li>a<ul><li>b</li></ul></li><li>c</li></ol>');
	});
	test("an unclosed bracket in a long text does not slow the page", () => {
		const started = Date.now();
		agentMarkdown("[a ".repeat(50_000));
		assert.ok(Date.now() - started < 1000);
	});
	test("a long run of unclosed links renders fast: the href is bounded and the text is cut at 50 000 characters, with a note (#82)", () => {
		const started = Date.now();
		const html = agentMarkdown("[a](b".repeat(40_000));
		assert.ok(Date.now() - started < 1000, `${Date.now() - started} ms`);
		assert.match(html, /<p class="muted">Formatting stops after the first 50,000 of 200,000 characters; the rest is shown as plain text\.<\/p>\n<pre class="plain-rest">(\[a\]\(b){30000}<\/pre>$/, "nothing is dropped");
		assert.equal((html.match(/\[a\]\(b/g) ?? []).length, 40_000, "every character is on the page");
		const tail = agentMarkdown(`${"x".repeat(AGENT_MD_MAX)}<img src=x onerror=a>**b**`);
		assert.match(tail, /<pre class="plain-rest">&lt;img src=x onerror=a&gt;\*\*b\*\*<\/pre>$/, "the rest is escaped, not formatted");
		const slow = Date.now();
		agentMarkdown("[a](b".repeat(400_000));
		assert.ok(Date.now() - slow < 1500, `2 000 000 characters: ${Date.now() - slow} ms, the rest takes one pass`);
		assert.equal(AGENT_MD_MAX, 50_000);
		assert.doesNotMatch(agentMarkdown("x".repeat(AGENT_MD_MAX)), /Truncated/);
		const href = (n: number) => `https://x.dev/${"p".repeat(n - 14)}`;
		assert.match(agentMarkdown(`[a](${href(2000)})`), /<a href=/, "a 2000-character href is a link");
		assert.doesNotMatch(agentMarkdown(`[a](${href(2001)})`), /<a href=/, "a longer one is text");
	});
	test("nothing to show is empty, not a crash", () => {
		assert.equal(agentMarkdown(undefined), "");
	});
});

describe("a job's task", () => {
	test("the first line names it, with no Markdown marks; the rest is its body", () => {
		assert.deepEqual(taskParts("#1 Forms wipe `input`\n\n## Why\ntext\n"), { title: "#1 Forms wipe input", body: "## Why\ntext" });
		assert.deepEqual(taskParts("# **Title**"), { title: "Title", body: "" });
		assert.deepEqual(taskParts("one line"), { title: "one line", body: "" });
		assert.deepEqual(taskParts(undefined), { title: "", body: "" });
	});
	test("no page prints the raw task", () => {
		for (const f of ["board.js", "screens.js"]) assert.doesNotMatch(readFileSync(new URL(`../src/panel/ui/${f}`, import.meta.url), "utf8"), /esc\(j\.task/, f);
	});
});
