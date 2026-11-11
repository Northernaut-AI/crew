import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, test } from "node:test";
import { GitActions } from "../src/actions.ts";
import { normalise, pickJobs, retro } from "../src/retro.ts";
import { issueText, issueTitle, retroMain } from "../src/retro-cli.ts";
import { Store } from "../src/store.ts";
import type { Finding, Job, Role, Step } from "../src/types.ts";
import { tempDir } from "./helpers/temp.ts";

const REPO = "/work/app";
let n = 0;
const step = (role: Role, extra: Partial<Step> = {}): Step => ({ role, round: 1, sessionId: "s", model: "m1", status: "done", startedAt: "2026-11-01T00:00:00Z", cost: 0.1, ...extra });
const job = (extra: Partial<Job> = {}): Job => {
	n++;
	return { id: `j2026110100${String(n).padStart(2, "0")}ab${String(n % 10)}c`, task: "t", repo: REPO, branch: "b", status: "done", round: 1, steps: [step("worker")], costTotal: 1, costCap: 5, createdAt: `2026-11-${String(n).padStart(2, "0")}T10:00:00Z`, updatedAt: "2026-11-30T00:00:00Z", ...extra } as Job;
};
const failed = (error: string, repo = REPO) => job({ repo, status: "failed", steps: [step("worker", { status: "failed", error })] });
const store = (jobs: Job[]) => {
	const s = new Store(tempDir("crew-retro-"));
	for (const j of jobs) s.save(j);
	return s;
};
const noGh = { findIssue: async () => undefined, createIssue: async () => "https://github.com/o/r/issues/1", searchIssues: async () => [] };

describe("normalise", () => {
	test("ids, repo paths, other paths, hashes and numbers go; relative paths stay", () => {
		const j = { repo: REPO };
		assert.equal(normalise(`job j202611011234ab9c failed at ${REPO}/src/a.ts line 42 (commit 3f9a1c2d7)`, j), "job <job> failed at <repo>/src/a.ts line <n> (commit <hash>)");
		assert.equal(normalise("cannot read /home/alice/x/y.txt and C:\\Users\\alice\\z.txt", j), "cannot read <path> and <path>");
		assert.equal(normalise("see https://example.com/a/b and and/or tests/p1.ts", j), "see https://example.com/a/b and and/or tests/p1.ts");
		assert.equal(normalise("effaced word", j), "effaced word");
	});
	test("a secret never survives", () => {
		assert.doesNotMatch(normalise("token=abcdef123456 ghp_abcdefghijklmnopqrstuvwx"), /abcdef|ghp_/);
	});
});

describe("grouping and signals", () => {
	test("the same failure in two jobs, with other ids and numbers, is one problem; one job is none", () => {
		const found = retro([failed(`exit 3 in ${REPO}/x at 1111111`), failed(`exit 9 in ${REPO}/x at 2222222`), failed("a different one-off error")]);
		assert.equal(found.length, 1);
		assert.equal(found[0].text, "exit <n> in <repo>/x at <hash>");
		assert.equal(found[0].count, 2);
		assert.equal(found[0].kind, "bug");
	});

	test("a stop note counts without crew's own filing note; an empty text counts for nothing", () => {
		const stopped = (tail: string) => job({ status: "needs_human", note: `Plan touches Tier 2. Issues not filed: ${tail}` });
		const found = retro([stopped("first error: alpha"), stopped("first error: beta"), failed("   "), failed("  ")]);
		assert.deepEqual(found.map((f) => f.text), ["Plan touches Tier <n>."]);
	});

	test("rounds, refusals, cap, findings and fallback each repeat across jobs", () => {
		const f = (title: string): Finding => ({ kind: "bug", title, where: "a.ts:1", impact: "i", fix: "f" });
		const hard = () => job({ steps: [step("worker"), step("worker", { round: 2 }), step("worker", { round: 3 })] });
		const asked = () => job({ steps: [step("worker", { asks: [{ command: "pnpm build 12", reason: "r" }], tier2Blocked: ["src/flow.ts"] })] });
		const capped = () => job({ status: "over_budget" });
		const reported = (t: string) => job({ findings: [f(t)] });
		const fell = (r: string) => job({ steps: [step("worker", { fallbackFrom: { model: "big", reason: r } })] });
		const found = retro([hard(), hard(), asked(), asked(), capped(), capped(), reported("Totals Round Down"), reported("totals round down"), fell("rate limit 429"), fell("rate limit 500")]);
		const by = (s: string) => found.filter((x) => x.signal === s);
		assert.equal(by("rounds")[0].text, "worker needed 3 or more rounds");
		assert.deepEqual(by("refusal").map((x) => x.text).sort(), ["gate asked about: pnpm build <n>", "tier 2 path refused: src/flow.ts"]);
		assert.equal(by("cap")[0].text, "job hit the cost cap");
		assert.equal(by("finding")[0].text, "totals round down");
		assert.equal(by("fallback")[0].text, "fallback big -> m1: rate limit <n>");
	});

	test("ranking: count times severity, worst first", () => {
		const found = retro([failed("boom"), failed("boom"), job({ status: "over_budget" }), job({ status: "over_budget" }), job({ status: "over_budget" }), job({ steps: [step("worker", { fallbackFrom: { model: "a", reason: "r" } })] }), job({ steps: [step("worker", { fallbackFrom: { model: "a", reason: "r" } })] })]);
		assert.deepEqual(found.map((f) => [f.signal, f.score]), [["cap", 9], ["failure", 6], ["fallback", 2]]);
	});
});

describe("choosing jobs and output", () => {
	const old = job({ createdAt: "2026-01-01T00:00:00Z" });
	const a = job({ repo: "/other" });
	const b = job({ baseRepo: REPO, repo: "/wt" });
	const c = job();

	test("--since, --jobs and --repo", () => {
		assert.deepEqual(pickJobs([old, a, b, c], { since: new Date("2026-06-01") }).map((j) => j.id), [a.id, b.id, c.id]);
		assert.deepEqual(pickJobs([old, a, b, c], { jobs: 2 }).map((j) => j.id), [b.id, c.id]);
		assert.deepEqual(pickJobs([old, a, b, c], { repo: REPO }).map((j) => j.id), [old.id, b.id, c.id]);
	});

	test("the command reads --jobs and --since, and --json gives parseable output", async () => {
		const s = store([failed("same"), failed("same"), failed("same")]);
		const all = JSON.parse(await retroMain(["--json"], s, noGh, "/")) as { jobs: number; findings: { count: number }[] };
		assert.deepEqual([all.jobs, all.findings[0].count], [3, 3]);
		const two = JSON.parse(await retroMain(["--json", "--jobs", "2"], s, noGh, "/")) as { jobs: number; findings: { count: number }[] };
		assert.deepEqual([two.jobs, two.findings[0].count], [2, 2]);
		const none = JSON.parse(await retroMain(["--json", "--since", "2030-01-01"], s, noGh, "/")) as { jobs: number; findings: unknown[] };
		assert.deepEqual([none.jobs, none.findings.length], [0, 0]);
		assert.match(await retroMain([], s, noGh, "/"), /1\. \[bug\] failure: same\n.*3 jobs x severity 3 = score 9/);
	});

	test("bad arguments are refused", async () => {
		const s = store([]);
		for (const args of [["--since", "soon"], ["--jobs", "0"], ["--jobs"], ["--nope"]]) await assert.rejects(retroMain(args, s, noGh, "/"), Error, args.join(" "));
		await assert.rejects(retroMain(["--json", "--file", "1"], store([failed("x"), failed("x")]), noGh, "/"), /--json and --file/);
	});
});

describe("filing", () => {
	const jobs = (repo = REPO) => [failed("boom", repo), failed("boom", repo), failed("bang", repo), failed("bang", repo), failed("bang", repo)];

	test("--file refuses without a pick, with a bad pick, and never files all", async () => {
		const calls: string[] = [];
		const actions = { ...noGh, createIssue: async (_r: string, t: string) => (calls.push(t), "u") };
		const s = store(jobs());
		for (const args of [["--file"], ["--file", "--yes"], ["--file", "all"], ["--file", "0"], ["--file", "3"], ["--file", "1,x"]]) await assert.rejects(retroMain(args, s, actions, "/"), /--file/, args.join(" "));
		assert.deepEqual(calls, []);
	});

	test("a dry run shows the issue text and files nothing; --yes files only the picked one, labelled", async () => {
		const calls: [string, string, string][] = [];
		const actions = { ...noGh, createIssue: async (r: string, t: string, _b: string, l?: string) => (calls.push([r, t, l ?? ""]), "https://github.com/o/r/issues/7") };
		const s = store(jobs());
		const dry = await retroMain(["--file", "2"], s, actions, "/cwd");
		assert.match(dry, /Title: Repeated failure in 2 jobs: boom/);
		assert.match(dry, /Dry run/);
		assert.deepEqual(calls, []);
		const out = await retroMain(["--file", "2", "--yes", "--repo", REPO], s, actions, "/cwd");
		assert.deepEqual(calls, [[REPO, "Repeated failure in 2 jobs: boom", "bug"]]);
		assert.match(out, /filed: https:\/\/github.com\/o\/r\/issues\/7/);
	});

	test("a duplicate by title or by signal id is not filed again", async () => {
		const s = store(jobs());
		const created: string[] = [];
		const base = { createIssue: async (_r: string, t: string) => (created.push(t), "new"), searchIssues: async () => [], findIssue: async () => undefined };
		assert.match(await retroMain(["--file", "1", "--yes"], s, { ...base, findIssue: async () => "https://x/issues/3" }, "/"), /already filed: https:\/\/x\/issues\/3/);
		const id = retro(jobs())[0].id;
		const byId = { ...base, searchIssues: async () => [{ kind: "issue" as const, number: 4, title: "other words", url: "https://x/issues/4", state: "closed", body: `text retro-${id}` }] };
		assert.match(await retroMain(["--file", "1", "--yes"], s, byId, "/"), /already filed: https:\/\/x\/issues\/4/);
		assert.deepEqual(created, []);
	});

	test("with a fake gh: an existing issue with the title stops the filing, a new one is created", { skip: process.platform === "win32" ? "the fake gh is a shell script" : false }, async () => {
		const dir = tempDir("retro-gh-");
		const s = store(jobs(dir));
		const calls = join(dir, "calls");
		const title = issueTitle(retro(jobs(dir))[1]);
		writeFileSync(join(dir, "gh"), `#!/bin/sh\necho "$@" >> "${calls}"\ncase "$1 $2" in\n"issue list") echo '[{"title":"${title}","url":"https://github.com/o/r/issues/9"}]' ;;\n*) echo https://github.com/o/r/issues/10 ;;\nesac\n`, { mode: 0o755 });
		execFileSync("git", ["init", "-q"], { cwd: dir });
		execFileSync("git", ["remote", "add", "origin", "https://github.com/o/r.git"], { cwd: dir });
		const path = process.env.PATH;
		process.env.PATH = `${dir}${delimiter}${path}`;
		try {
			const out = await retroMain(["--file", "2", "--yes", "--repo", dir], s, new GitActions(), "/");
			assert.match(out, /already filed: https:\/\/github.com\/o\/r\/issues\/9/);
			assert.doesNotMatch(readFileSync(calls, "utf8"), /issue create/);
			const fresh = await retroMain(["--file", "1", "--yes", "--repo", dir], s, new GitActions(), "/");
			assert.match(fresh, /filed: https:\/\/github.com\/o\/r\/issues\/10/);
			assert.match(readFileSync(calls, "utf8"), /issue create .*--label bug/);
		} finally {
			process.env.PATH = path;
		}
	});

	test("a failing gh call is reported on its line, redacted, and the rest still go", async () => {
		const s = store(jobs());
		let k = 0;
		const actions = { ...noGh, createIssue: async () => (++k === 1 ? Promise.reject(new Error("gh exit 1: token=supersecretvalue")) : "https://x/issues/2") };
		const out = await retroMain(["--file", "1,2", "--yes"], s, actions, "/");
		assert.match(out, /not filed \(gh exit 1: token=\*\*\*\)/);
		assert.match(out, /filed: https:\/\/x\/issues\/2/);
	});
});

describe("privacy", () => {
	const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123";
	const leaky = () => job({
		status: "failed",
		steps: [step("worker", { status: "failed", error: `push failed: API_KEY=hunter2hunter2 ${secret} at /home/alice/private/notes.txt by bob@example.com`, output: "STEP-OUTPUT-FILE-CONTENTS diff --git a/x" })],
		task: "TASK-PROMPT-TEXT",
		note: "see /Users/alice/secret",
	});

	test("an issue holds no secret, no path outside the repo, no email and no step output", async () => {
		const found = retro([leaky(), leaky()]);
		assert.ok(found.length > 0);
		for (const f of found) {
			const text = `${issueTitle(f)}\n${issueText(f)}`;
			assert.doesNotMatch(text, /ghp_|hunter2|alice|bob@|\/home|\/Users|STEP-OUTPUT|TASK-PROMPT|diff --git/);
			assert.doesNotMatch(text, /(?<![\w.:/)])\/[\w.-]+\/[\w.-]+/, "an absolute path");
		}
		const s = store([leaky(), leaky()]);
		assert.doesNotMatch(await retroMain(["--file", "1"], s, noGh, "/"), /ghp_|hunter2|alice|STEP-OUTPUT|TASK-PROMPT/);
	});

	test("the text sent to gh passes through redact: a secret-shaped finding title is cleaned", () => {
		const f = { ...retro([failed("x"), failed("x")])[0], text: `leak ${secret}`, next: `and token=zzzzzzzz` };
		assert.doesNotMatch(issueText(f), /ghp_|zzzzzzzz/);
		assert.doesNotMatch(issueTitle(f), /ghp_/);
	});
});
