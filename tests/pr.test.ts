import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ciState, mergeArgs, mergeBlockers, mergeMethods, mergePr, parseRemote, readyPr } from "../src/pr.ts";

const ok = { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/o/r/runs/1" };
const pr = (o = {}) => ({ number: 7, title: "t", author: { login: "a" }, isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "", headRefName: "crew/x", headRefOid: "abc1234000000000000000000000000000000000", baseRefName: "main", isCrossRepository: false, url: "https://github.com/o/r/pull/7", statusCheckRollup: [ok], ...o });
const info = (o = {}) => ({ squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: true, viewerPermission: "WRITE", ...o });

describe("parseRemote", () => {
	test("reads https, ssh and scp forms", () => {
		for (const u of ["https://github.com/o/r.git", "https://github.com/o/r", "git@github.com:o/r.git", "ssh://git@github.com/o/r.git"]) assert.equal(parseRemote(u)?.slug, "o/r", u);
	});
	test("a host other than github.com stays in the slug", () => {
		assert.equal(parseRemote("https://git.acme.io/o/r.git")?.slug, "git.acme.io/o/r");
	});
	test("a token in the URL never reaches the result", () => {
		assert.deepEqual(parseRemote("https://ghp_secret@github.com/o/r.git"), { host: "github.com", owner: "o", name: "r", slug: "o/r" });
	});
	test("refuses a file path, ext:: and a host that reads as an option", () => {
		for (const u of ["/tmp/repo", "file:///tmp/repo", "ext::sh -c id", "ssh://-oProxyCommand=x/o/r", ""]) assert.equal(parseRemote(u), undefined, u);
	});
});

describe("ciState", () => {
	test("no checks is none", () => assert.equal(ciState([]).state, "none"));
	test("success, neutral and skipped pass", () => {
		assert.equal(ciState([ok, { ...ok, conclusion: "NEUTRAL" }, { ...ok, conclusion: "SKIPPED" }]).state, "passing");
	});
	test("a failure wins over a running check", () => {
		assert.equal(ciState([ok, { ...ok, conclusion: "FAILURE" }, { ...ok, status: "IN_PROGRESS", conclusion: "" }]).state, "failing");
	});
	test("a running check with no failure is running", () => assert.equal(ciState([ok, { ...ok, status: "QUEUED", conclusion: "" }]).state, "running"));
	test("reads commit statuses too", () => {
		const s = { __typename: "StatusContext", context: "ci/x", state: "PENDING", targetUrl: "https://ci.io/1" };
		assert.equal(ciState([s]).state, "running");
		assert.equal(ciState([{ ...s, state: "SUCCESS" }]).state, "passing");
		assert.equal(ciState([{ ...s, state: "ERROR" }]).state, "failing");
		assert.equal(ciState([s]).checks[0].name, "ci/x");
	});
	test("a link that is not https is dropped, the name stays", () => {
		const c = ciState([{ ...ok, detailsUrl: "http://evil.io" }, { ...ok, name: "js", detailsUrl: "javascript:alert(1)" }]).checks;
		assert.deepEqual(c.map((x) => x.url), [undefined, undefined]);
		assert.equal(c[1].name, "js");
	});
});

describe("mergeBlockers", () => {
	test("a clean PR with green checks has none", () => assert.deepEqual(mergeBlockers(pr(), info()), []));
	test("a PR with no checks can merge: the sheet warns", () => assert.deepEqual(mergeBlockers(pr({ statusCheckRollup: [] }), info()), []));
	const cases: [string, object, object, RegExp][] = [
		["draft", { isDraft: true, mergeStateStatus: "DRAFT" }, {}, /draft/i],
		["conflicts", { mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }, {}, /conflict/i],
		["still computing", { mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" }, {}, /checking/i],
		["behind", { mergeStateStatus: "BEHIND" }, {}, /behind/i],
		["protection", { mergeStateStatus: "BLOCKED" }, {}, /protection/i],
		["unknown state", { mergeStateStatus: "SOMETHING_NEW" }, {}, /SOMETHING_NEW/],
		["failing, also when GitHub only calls it unstable", { mergeStateStatus: "UNSTABLE", statusCheckRollup: [{ ...ok, conclusion: "FAILURE" }, { ...ok, conclusion: "TIMED_OUT" }] }, {}, /2 checks failing/],
		["running", { statusCheckRollup: [{ ...ok, status: "IN_PROGRESS", conclusion: "" }] }, {}, /1 check running/],
		["read only", {}, { viewerPermission: "READ" }, /permission/i],
		["no method", {}, { squashMergeAllowed: false, mergeCommitAllowed: false, rebaseMergeAllowed: false }, /method/i],
	];
	for (const [name, p, i, re] of cases) test(`off: ${name}`, () => assert.match(mergeBlockers(pr(p), info(i)).join("; "), re));
	test("a draft says draft once, not also an unknown state", () => assert.deepEqual(mergeBlockers(pr({ isDraft: true, mergeStateStatus: "DRAFT" }), info()), ["Draft"]));
});

test("merge methods: squash, then merge, then rebase, only what the repo allows", () => {
	assert.deepEqual(mergeMethods(info()), ["squash", "merge", "rebase"]);
	assert.deepEqual(mergeMethods(info({ squashMergeAllowed: false })), ["merge", "rebase"]);
});

test("merge argv pins the commit and never overrides protection", () => {
	const a = mergeArgs(7, "o/r", "squash", "abc1234000000000000000000000000000000000");
	assert.deepEqual(a, ["pr", "merge", "7", "-R", "o/r", "--squash", "--match-head-commit", "abc1234000000000000000000000000000000000", "--delete-branch"]);
	assert.ok(!a.includes("--admin") && !a.includes("--auto"));
});

describe("mergePr", () => {
	const fake = (p = pr(), i = info(), labels: string[] = []) => {
		const calls: { cmd: string; args: string[]; cwd?: string }[] = [];
		const exec = async (cmd: string, args: string[], o?: { cwd?: string }) => {
			calls.push({ cmd, args, cwd: o?.cwd });
			if (cmd === "git") return { code: 0, out: "https://github.com/o/r.git\n" };
			if (args[0] === "pr" && args[1] === "view" && args.at(-1) === "labels") return { code: 0, out: JSON.stringify({ labels: labels.map((name) => ({ name })) }) };
			if (args[0] === "pr" && args[1] === "view") return { code: 0, out: JSON.stringify(p) };
			if (args[0] === "repo") return { code: 0, out: JSON.stringify(i) };
			return { code: 0, out: "merged" };
		};
		return { calls, exec };
	};
	const merged = (calls: { args: string[] }[]) => calls.some((c) => c.args[1] === "merge");

	test("merges from the neutral folder, with the first method", async () => {
		const { calls, exec } = fake();
		await mergePr("/repo", 7, "abc1234000000000000000000000000000000000", undefined, exec, "/neutral");
		assert.deepEqual(calls.find((c) => c.args[1] === "merge")?.args, mergeArgs(7, "o/r", "squash", "abc1234000000000000000000000000000000000"));
		for (const c of calls.filter((x) => x.cmd === "gh")) assert.equal(c.cwd, "/neutral");
	});
	test("refuses a PR that got the crew:hold label after the page was drawn, and merges one with other labels (#286)", async () => {
		const sha = "abc1234000000000000000000000000000000000";
		const held = fake(pr(), info(), ["bug", "crew:hold"]);
		await assert.rejects(mergePr("/repo", 7, sha, undefined, held.exec, "/neutral"), /PR #7 has the crew:hold label.*Take the label off/);
		assert.ok(!merged(held.calls), "no merge call");
		assert.ok(held.calls.some((c) => c.args.join(" ") === "pr view 7 -R o/r --json labels"), "one read of the labels");
		const other = fake(pr(), info(), ["bug", "crew:hold-not"]);
		await mergePr("/repo", 7, sha, undefined, other.exec, "/neutral");
		assert.ok(merged(other.calls));
		const down = async (cmd: string, args: string[]) => (args.at(-1) === "labels" ? { code: 1, out: "gh: network down" } : fake().exec(cmd, args));
		await assert.rejects(mergePr("/repo", 7, sha, undefined, down, "/neutral"), /network down/, "labels it cannot read: no merge");
	});
	test("refuses when the branch moved after you looked", async () => {
		const { calls, exec } = fake();
		await assert.rejects(mergePr("/repo", 7, "def5678".padEnd(40, "0"), undefined, exec, "/neutral"), /moved/);
		assert.ok(!merged(calls));
	});
	test("checks again: refuses what became blocked", async () => {
		const { calls, exec } = fake(pr({ statusCheckRollup: [{ ...ok, conclusion: "FAILURE" }] }));
		await assert.rejects(mergePr("/repo", 7, "abc1234000000000000000000000000000000000", undefined, exec, "/neutral"), /1 check failing/);
		assert.ok(!merged(calls));
	});
	test("refuses a method the repo does not allow", async () => {
		const { calls, exec } = fake(pr(), info({ rebaseMergeAllowed: false }));
		await assert.rejects(mergePr("/repo", 7, "abc1234000000000000000000000000000000000", "rebase", exec, "/neutral"), /rebase/);
		assert.ok(!merged(calls));
	});
	test("says so when gh fails", async () => {
		const { exec } = fake();
		const failing = async (c: string, a: string[], o?: { cwd?: string }) => (a[1] === "merge" ? { code: 1, out: "boom\nmore" } : exec(c, a, o));
		await assert.rejects(mergePr("/repo", 7, "abc1234000000000000000000000000000000000", undefined, failing, "/neutral"), /boom/);
	});
	test("a folder without a usable origin is refused", async () => {
		const exec = async () => ({ code: 0, out: "/tmp/repo" });
		await assert.rejects(mergePr("/repo", 7, "abc1234000000000000000000000000000000000", undefined, exec, "/neutral"), /origin/);
	});
});

test("mark ready runs from the neutral folder", async () => {
	const calls: { args: string[]; cwd?: string }[] = [];
	await readyPr("/repo", 7, async (cmd, args, o) => {
		calls.push({ args, cwd: o?.cwd });
		return { code: 0, out: cmd === "git" ? "https://github.com/o/r" : "" };
	}, "/neutral");
	assert.deepEqual(calls.at(-1), { args: ["pr", "ready", "7", "-R", "o/r"], cwd: "/neutral" });
});
