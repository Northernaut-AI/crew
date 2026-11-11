import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { describe, test } from "node:test";
import { GitActions } from "../src/actions.ts";
import { commandName, normalise, retro } from "../src/retro.ts";
import { MAX_JOB_FILE, readJobs } from "../src/retro-read.ts";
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
const target = async () => "o/r";
const noGh = { findIssue: async () => undefined, createIssue: async () => "https://github.com/o/r/issues/1", searchIssues: async () => [] };

describe("normalise", () => {
	test("ids, repo paths, other paths, hashes and numbers go; relative paths stay", () => {
		const j = { repo: REPO };
		assert.equal(normalise(`job j202611011234ab9c failed at ${REPO}/src/a.ts line 42 (commit 3f9a1c2d7)`, j), "job <job> failed at <repo>/src/a.ts line <n> (commit <hash>)");
		assert.equal(normalise("cannot read /home/alice/x/y.txt and C:\\Users\\alice\\z.txt", j), "cannot read <path> and <path>");
		assert.equal(normalise("see https://example.com/a/b and https://github.com/o/r and and/or tests/p1.ts src/retro.ts", j), "see https://<host>/a/b and https://github.com/o/r and and/or tests/p1.ts src/retro.ts");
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
		assert.deepEqual(by("refusal").map((x) => x.text).sort(), ["gate asked about: pnpm", "tier 2 path refused: src/flow.ts"]);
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
		const dir = store([old, a, b, c]).dir;
		const ids = (o: Parameters<typeof readJobs>[1]) => readJobs(dir, o).jobs.map((j) => j.id);
		assert.deepEqual(ids({ since: new Date("2026-06-01") }), [a.id, b.id, c.id]);
		assert.deepEqual(ids({ jobs: 2 }), [b.id, c.id]);
		assert.deepEqual(ids({ repo: REPO }), [old.id, b.id, c.id]);
	});

	test("the command reads --jobs and --since, and --json gives parseable output", async () => {
		const s = store([failed("same"), failed("same"), failed("same")]);
		const all = JSON.parse(await retroMain(["--json"], s, noGh)) as { jobs: number; findings: { count: number }[] };
		assert.deepEqual([all.jobs, all.findings[0].count], [3, 3]);
		const two = JSON.parse(await retroMain(["--json", "--jobs", "2"], s, noGh)) as { jobs: number; findings: { count: number }[] };
		assert.deepEqual([two.jobs, two.findings[0].count], [2, 2]);
		const none = JSON.parse(await retroMain(["--json", "--since", "2030-01-01"], s, noGh)) as { jobs: number; findings: unknown[] };
		assert.deepEqual([none.jobs, none.findings.length], [0, 0]);
		assert.match(await retroMain([], s, noGh), /1\. \[bug\] failure: same\n.*3 jobs x severity 3 = score 9/);
	});

	test("bad arguments are refused", async () => {
		const s = store([]);
		for (const args of [["--since", "soon"], ["--jobs", "0"], ["--jobs"], ["--nope"]]) await assert.rejects(retroMain(args, s, noGh), Error, args.join(" "));
		await assert.rejects(retroMain(["--json", "--file", "1"], store([failed("x"), failed("x")]), noGh), /--json and --file/);
	});
});

describe("filing", () => {
	const jobs = (repo = REPO) => [failed("boom", repo), failed("boom", repo), failed("bang", repo), failed("bang", repo), failed("bang", repo)];

	test("--file refuses without a pick, with a bad pick, and never files all", async () => {
		const calls: string[] = [];
		const actions = { ...noGh, createIssue: async (_r: string, t: string) => (calls.push(t), "u") };
		const s = store(jobs());
		for (const args of [["--file"], ["--file", "--yes"], ["--file", "all"], ["--file", "0"], ["--file", "3"], ["--file", "1,x"]]) await assert.rejects(retroMain([...args, "--repo", REPO], s, actions, target), /--file/, args.join(" "));
		assert.deepEqual(calls, []);
	});

	test("a dry run shows the issue text and files nothing; --yes files only the picked one, labelled", async () => {
		const calls: [string, string, string][] = [];
		const actions = { ...noGh, createIssue: async (r: string, t: string, _b: string, l?: string) => (calls.push([r, t, l ?? ""]), "https://github.com/o/r/issues/7") };
		const s = store(jobs());
		const dry = await retroMain(["--file", "2", "--repo", REPO], s, actions, target);
		assert.match(dry, /^Target: o\/r\n\n----\n\nTitle: Repeated failure in 2 jobs: boom/);
		assert.match(dry, /Dry run/);
		assert.deepEqual(calls, []);
		const out = await retroMain(["--file", "2", "--yes", "--repo", REPO], s, actions, target);
		assert.deepEqual(calls, [[resolve(REPO), "Repeated failure in 2 jobs: boom", "bug"]]);
		assert.match(out, /filed: https:\/\/github.com\/o\/r\/issues\/7/);
	});

	test("a duplicate by title or by signal id is not filed again", async () => {
		const s = store(jobs());
		const created: string[] = [];
		const base = { createIssue: async (_r: string, t: string) => (created.push(t), "new"), searchIssues: async () => [], findIssue: async () => undefined };
		assert.match(await retroMain(["--file", "1", "--yes", "--repo", REPO], s, { ...base, findIssue: async () => "https://x/issues/3" }, target), /already filed: https:\/\/x\/issues\/3/);
		const id = retro(jobs())[0].id;
		const byId = { ...base, searchIssues: async () => [{ kind: "issue" as const, number: 4, title: "other words", url: "https://x/issues/4", state: "closed", body: `text retro-${id}` }] };
		assert.match(await retroMain(["--file", "1", "--yes", "--repo", REPO], s, byId, target), /already filed: https:\/\/x\/issues\/4/);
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
			const out = await retroMain(["--file", "2", "--yes", "--repo", dir], s, new GitActions());
			assert.match(out, /already filed: https:\/\/github.com\/o\/r\/issues\/9/);
			assert.doesNotMatch(readFileSync(calls, "utf8"), /issue create/);
			const fresh = await retroMain(["--file", "1", "--yes", "--repo", dir], s, new GitActions());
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
		const out = await retroMain(["--file", "1,2", "--yes", "--repo", REPO], s, actions, target);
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
		assert.doesNotMatch(await retroMain(["--file", "1", "--repo", REPO], s, noGh, target), /ghp_|hunter2|alice|STEP-OUTPUT|TASK-PROMPT/);
	});

	test("the text sent to gh passes through redact: a secret-shaped finding title is cleaned", () => {
		const f = { ...retro([failed("x"), failed("x")])[0], text: `leak ${secret}`, next: `and token=zzzzzzzz` };
		assert.doesNotMatch(issueText(f), /ghp_|zzzzzzzz/);
		assert.doesNotMatch(issueTitle(f), /ghp_/);
	});
});

describe("unreadable job files", () => {
	const good = () => [failed("same"), failed("same")];
	const bad: Record<string, () => void | string> = {
		"truncated JSON": () => '{"id": "x", "steps": [',
		empty: () => "",
		null: () => "null",
		array: () => "[]",
		"no steps": () => JSON.stringify({ id: "a", createdAt: "2026-11-01T00:00:00Z" }),
		"steps not an array": () => JSON.stringify({ id: "a", createdAt: "2026-11-01T00:00:00Z", steps: "x" }),
		"a null step": () => JSON.stringify({ id: "a", createdAt: "2026-11-01T00:00:00Z", steps: [null] }),
		"no createdAt": () => JSON.stringify({ id: "a", steps: [] }),
		"over the size cap": () => JSON.stringify({ id: "a", createdAt: "2026-11-01T00:00:00Z", steps: [], error: "x".repeat(MAX_JOB_FILE) }),
	};

	for (const [name, content] of Object.entries(bad)) {
		test(`${name}: skipped and counted, the rest is read`, async () => {
			const s = store(good());
			writeFileSync(join(s.dir, "bad.json"), content() as string);
			assert.deepEqual([readJobs(s.dir, {}).jobs.length, readJobs(s.dir, {}).skipped], [2, 1]);
			assert.match(await retroMain([], s, noGh), /2 job\(s\) read \(skipped 1 unreadable job files\), 1 repeating/);
			assert.equal((JSON.parse(await retroMain(["--json"], s, noGh)) as { skipped: number }).skipped, 1);
		});
	}

	test("a folder named x.json is skipped", async () => {
		const s = store(good());
		mkdirSync(join(s.dir, "x.json"));
		assert.equal(readJobs(s.dir, {}).skipped, 1);
		assert.match(await retroMain([], s, noGh), /skipped 1 unreadable/);
	});

	test("no skipped files: no skipped text; fields that are not strings count as absent", async () => {
		assert.doesNotMatch(await retroMain([], store(good()), noGh), /skipped/);
		const odd = () => job({
			status: "failed",
			note: 5 as unknown as string,
			findings: [{ title: { x: 1 }, kind: "weird" }] as unknown as Finding[],
			events: "x" as unknown as Job["events"],
			steps: [step("worker", { status: "failed", error: 7 as unknown as string, asks: [{ command: 3 }, null] as unknown as Step["asks"], blocked: "x" as unknown as string[], fallbackFrom: { model: 1, reason: [] } as unknown as Step["fallbackFrom"] })],
		});
		assert.doesNotThrow(() => retro([odd(), odd()]));
	});

	test("--jobs stops early: only the newest files are read", () => {
		const s = store([failed("a"), failed("a"), failed("a")]);
		const unread = join(s.dir, "j000000000000zzzz.json");
		writeFileSync(unread, "not json");
		const at = (iso: string) => utimesSync(unread, new Date(iso), new Date(iso));
		at("2099-01-01");
		assert.deepEqual([readJobs(s.dir, { jobs: 2 }).jobs.length, readJobs(s.dir, { jobs: 2 }).skipped], [2, 1]);
		at("2020-01-01");
		assert.deepEqual([readJobs(s.dir, { jobs: 2 }).jobs.length, readJobs(s.dir, { jobs: 2 }).skipped], [2, 0]);
	});
});

describe("--file target", () => {
	test("--file without --repo refuses; with it only that repo's jobs are counted; the dry run names the target", async () => {
		const a = [failed("same", "/work/a"), failed("same", "/work/a")];
		const b = [failed("same", "/work/b")];
		const s = store([...a, ...b]);
		await assert.rejects(retroMain(["--file", "1"], s, noGh), /--file needs --repo/);
		await assert.rejects(retroMain(["--file", "1", "--yes"], s, noGh), /--file needs --repo/);
		// Three jobs in all repos repeat; the repo's own two still do, and a repo with one job has nothing to file.
		assert.match(await retroMain(["--file", "1", "--repo", "/work/a"], s, noGh, target), /^Target: o\/r\n/);
		await assert.rejects(retroMain(["--file", "1", "--repo", "/work/b"], s, noGh, target), /the list has 0 problem/);
		const shown = JSON.parse(await retroMain(["--json", "--repo", "/work/a"], s, noGh)) as { findings: { jobs: string[] }[] };
		assert.deepEqual(shown.findings[0].jobs.sort(), a.map((j) => j.id).sort());
	});
});

describe("gate and approval text", () => {
	test("only the command name is kept", () => {
		assert.equal(commandName("DB_PASS=hunter2hunter2 sudo -E curl -u admin:s3cretpw https://db.internal.corp/x"), "curl");
		assert.equal(commandName("/usr/bin/npm publish --token=abc"), "npm");
		assert.equal(commandName('"$(cat ~/.ssh/id_rsa)" x'), "other");
		assert.equal(commandName(42), "");
		const gate = retro([job({ steps: [step("worker", { blocked: ["make deploy-prod-eu"], asks: [{ command: "curl https://x.dev/a", reason: "r" }] })] }), job({ steps: [step("worker", { blocked: ["make deploy-prod-us"], asks: [{ command: "curl https://y.dev/b", reason: "r" }] })] })]);
		assert.deepEqual(gate.map((f) => f.text).sort(), ["gate asked about: curl", "gate refused: make"]);
	});
});

describe("secrets in every text that leaves", () => {
	const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r";
	const probes = [
		"PW=hunter2probe",
		"--password hunter3probe",
		"curl -u admin:s3cretprobe https://x",
		"Authorization: Basic dXNlcjpwcm9iZXB3",
		"npm_a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8",
		"glpat-a1b2c3d4e5f6g7h8i9j0",
		"AKIAIOSFODNN7EXAMPLE1",
		jwt,
		"../../outside/secrets/prod.env",
		"\\\\fileserver\\share\\creds.txt",
		"db.internal.corp",
	];
	const evidence = ["hunter2probe", "hunter3probe", "s3cretprobe", "dXNlcjpwcm9iZXB3", "npm_a1b2", "glpat-a1b2", "AKIAIOSF", "eyJhbGci", "outside", "fileserver", "creds.txt", "internal.corp", "prod.env"];
	const text = probes.join(" ");
	const leaky = () => job({
		status: "needs_human",
		note: `stopped: ${text}`,
		findings: [{ kind: "bug", title: `title ${text}`, where: "a.ts:1", impact: "i", fix: "f" }],
		steps: [step("worker", {
			status: "failed",
			error: text,
			asks: [{ command: `${text} tail`, reason: "r" }],
			ungrantable: [{ command: text, reason: "r" }],
			blocked: [text],
			tier2Blocked: [text],
			crewStateBlocked: [text],
			fallbackFrom: { model: "big", reason: text },
		})],
	});

	test("no probe string reaches an issue title or body", () => {
		const found = retro([leaky(), leaky()]);
		assert.ok(found.length >= 6, `findings: ${found.length}`);
		for (const f of found) {
			const out = `${issueTitle(f)}\n${issueText(f)}`;
			for (const e of evidence) assert.ok(!out.includes(e), `${e} in: ${out}`);
		}
	});

	test("each rule on its own", () => {
		for (const [input, gone] of [[probes[0], "hunter2probe"], [probes[1], "hunter3probe"], [probes[2], "s3cretprobe"], [probes[3], "dXNlcjpw"], [probes[4], "npm_a1b2"], [probes[5], "glpat-a1b2"], [probes[6], "AKIAIOSF"], [jwt, "eyJhbGci"], [probes[8], "outside"], [probes[9], "fileserver"], [probes[10], "internal"]]) {
			assert.ok(!normalise(input).includes(gone), `${gone} survived: ${normalise(input)}`);
		}
	});
});
