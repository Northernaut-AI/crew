import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, test } from "node:test";
import { GitActions, gitIn } from "../src/actions.ts";
import { pinConfig } from "../src/git-guard.ts";
import { runTestsTidy, testOnce } from "../src/flow-steps.ts";
import { reviewBase, reviewerPrompt } from "../src/prompts.ts";
import type { Job } from "../src/types.ts";
import { tempDir } from "./helpers/temp.ts";

const savedHome = process.env.CREW_HOME;
const restoreHome = () => (savedHome === undefined ? delete process.env.CREW_HOME : (process.env.CREW_HOME = savedHome));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

/** origin with `main` and a PR branch `feature/x`, and a clone of it. */
function repos() {
	const root = tempDir("crew-fixjob-");
	const origin = join(root, "origin");
	git(root, "init", "-q", "-b", "main", origin);
	writeFileSync(join(origin, "a.txt"), "a\n");
	writeFileSync(join(origin, ".crew.json"), JSON.stringify({ worktreeSetup: ["git", "tag", "setup-ran"], worktreeCopy: [".env"] }));
	writeFileSync(join(origin, ".gitignore"), ".env\nnode_modules/\n");
	git(origin, "add", ".");
	git(origin, "commit", "-qm", "init");
	git(origin, "checkout", "-qb", "feature/x");
	writeFileSync(join(origin, "b.txt"), "b\n");
	git(origin, "add", ".");
	git(origin, "commit", "-qm", "pr");
	const head = git(origin, "rev-parse", "HEAD");
	git(origin, "checkout", "-q", "main");
	const clone = join(root, "clone");
	git(root, "clone", "-q", "--single-branch", "-b", "main", origin, clone);
	writeFileSync(join(clone, ".env"), "SECRET=1\n");
	return { root, origin, clone, head };
}

describe("PR fix jobs (#90)", () => {
	test("start from the PR's branch in a single-branch clone, at the commit looked at, with no setup and no copied .env", async () => {
		const { root, clone, head } = repos();
		process.env.CREW_HOME = join(root, "home");
		try {
			const dir = await new GitActions().prepareWorktree(clone, "crew/j1", { from: "feature/x", sha: head });
			assert.equal(git(dir, "rev-parse", "HEAD"), head);
			assert.equal(existsSync(join(dir, ".env")), false, "your .env waits until a person has looked");
			assert.equal(git(clone, "tag", "--list", "setup-ran"), "", "the setup command did not run");
		} finally {
			restoreHome();
		}
	});

	test("refuse a PR branch that moved after the person looked", async () => {
		const { root, origin, clone, head } = repos();
		git(origin, "checkout", "-q", "feature/x");
		writeFileSync(join(origin, "c.txt"), "c\n");
		git(origin, "add", ".");
		git(origin, "commit", "-qm", "later push");
		process.env.CREW_HOME = join(root, "home");
		try {
			await assert.rejects(new GitActions().prepareWorktree(clone, "crew/j2", { from: "feature/x", sha: head }), /feature\/x moved after you looked/);
		} finally {
			restoreHome();
		}
	});

	test("the reviewer reviews from where the worker started, not main", () => {
		const job = { id: "j1", task: "t", repo: "/wt", branch: "crew/j1", round: 1, steps: [{ role: "worker", round: 1, status: "done", headBefore: "s".repeat(40) }] } as unknown as Job;
		assert.equal(reviewBase(job), "s".repeat(40));
		assert.match(reviewerPrompt(job), new RegExp(`git diff ${"s".repeat(40)}\\.\\.\\.crew/j1`));
		assert.equal(reviewBase({ ...job, steps: [] }), "main");
	});
});

describe("a host test run (#76, #81)", () => {
	const local = (repo: string, over: Partial<Job> = {}) => ({ id: "j1", task: "t", repo, branch: "crew/j1", round: 1, status: "reviewing", testCommand: "npm test", runTests: true, steps: [], ...over }) as unknown as Job;

	test("what the run writes is undone; ignored files and what was there before stay", async () => {
		const { clone } = repos();
		await pinConfig(gitIn, clone);
		writeFileSync(join(clone, "a.txt"), "the worker's edit\n");
		writeFileSync(join(clone, "notes.txt"), "mine");
		const job = local(clone);
		await testOnce(job, "sha1", async (repo) => {
			writeFileSync(join(repo, "coverage.xml"), "x");
			writeFileSync(join(repo, "b-snapshot.txt"), "new");
			writeFileSync(join(repo, ".gitignore"), "changed by the run\n");
			return { exitCode: 0, output: "" };
		}, () => {}, new GitActions());
		assert.equal(existsSync(join(clone, "coverage.xml")), false);
		assert.equal(existsSync(join(clone, "b-snapshot.txt")), false);
		assert.equal(readFileSync(join(clone, ".gitignore"), "utf8").replaceAll("\r\n", "\n"), ".env\nnode_modules/\n", "a tracked file the run changed is restored (core.autocrlf may add CRs)");
		assert.equal(readFileSync(join(clone, "a.txt"), "utf8"), "the worker's edit\n");
		assert.equal(readFileSync(join(clone, "notes.txt"), "utf8"), "mine");
		assert.equal(existsSync(join(clone, ".env")), true, "git-ignored: left alone");
		assert.equal(job.tested?.exitCode, 0);
	});

	test("a file older than the run that the run un-ignored, such as your .env, stays", async () => {
		const { clone } = repos();
		await pinConfig(gitIn, clone);
		writeFileSync(join(clone, ".gitignore"), ".env\nnode_modules/\n# your own edit\n");
		const old = new Date(Date.now() - 60_000);
		utimesSync(join(clone, ".env"), old, old);
		await runTestsTidy(new GitActions(), clone, "npm test", async (repo) => {
			writeFileSync(join(repo, ".gitignore"), "node_modules/\n"); // .env is no longer ignored
			writeFileSync(join(repo, "out.log"), "x");
			return { exitCode: 0, output: "" };
		});
		assert.equal(readFileSync(join(clone, ".env"), "utf8"), "SECRET=1\n");
		assert.equal(existsSync(join(clone, "out.log")), false);
	});

	test("a tidy step that fails does not replace the test result", async () => {
		const failing = { statusEntries: async () => [], discardNew: async () => Promise.reject(new Error("git broke")) };
		assert.equal((await runTestsTidy(failing, "/r", "npm test", async () => ({ exitCode: 3, output: "" }))).exitCode, 3);
	});

	test("a status.showUntrackedFiles=no config does not hide a file from the before list", async () => {
		const { clone } = repos();
		git(clone, "config", "status.showUntrackedFiles", "no");
		await pinConfig(gitIn, clone);
		mkdirSync(join(clone, "notes"));
		writeFileSync(join(clone, "notes", "mine.txt"), "keep me");
		await runTestsTidy(new GitActions(), clone, "npm test", async (repo) => {
			writeFileSync(join(repo, "out.log"), "x");
			return { exitCode: 1, output: "" };
		});
		assert.equal(readFileSync(join(clone, "notes", "mine.txt"), "utf8"), "keep me");
		assert.equal(existsSync(join(clone, "out.log")), false);
	});

	test("a pass after the diff changed the test setup or deleted a test is no proof, and the reviewer is told", async () => {
		const { clone } = repos();
		const base = git(clone, "rev-parse", "HEAD");
		writeFileSync(join(clone, "package.json"), JSON.stringify({ scripts: { test: "true" } }));
		writeFileSync(join(clone, "vitest.config.ts"), "export default {}");
		git(clone, "add", ".");
		git(clone, "commit", "-qm", "setup");
		const job = local(clone, { steps: [{ role: "worker", round: 1, status: "done", headBefore: base }] as Job["steps"] });
		const sha = git(clone, "rev-parse", "HEAD");
		await testOnce(job, sha, async () => ({ exitCode: 0, output: "" }), () => {}, new GitActions());
		assert.deepEqual(job.tested?.setupChanged?.sort(), ["package.json", "vitest.config.ts"]);
		const prompt = reviewerPrompt(job);
		assert.match(prompt, /it passed\. But this diff changes the test setup or deletes tests \(package\.json, vitest\.config\.ts\)/);
		assert.doesNotMatch(prompt, /You need not run it again/);
		const plain = local(clone, { tested: { sha, exitCode: 0 } });
		assert.match(reviewerPrompt(plain), /You need not run it again/);
	});

	test("the setup check reads the diff from workBase: the merged base over the first worker's start (#332)", async () => {
		const bases: string[] = [];
		const actions = { changedFiles: async (_repo: string, base: string) => (bases.push(base), []) };
		const worker = [{ role: "worker", round: 1, status: "done", headBefore: "w0" }] as Job["steps"];
		await testOnce(local("/r", { steps: worker }), "s1", async () => ({ exitCode: 0, output: "" }), () => {}, actions);
		await testOnce(local("/r", { steps: worker, syncedSha: "merged" }), "s1", async () => ({ exitCode: 0, output: "" }), () => {}, actions);
		assert.deepEqual(bases, ["w0", "merged"]);
	});
});

// A shell-script gh: not on Windows.
test("openPr: the URL only for that PR, open, from this repo and from that branch (#90)", { skip: process.platform === "win32" }, async () => {
	const bin = tempDir("crew-gh-");
	const pr = (o: object) => JSON.stringify({ state: "OPEN", url: "https://github.com/o/r/pull/9", headRefName: "feature/x", isCrossRepository: false, ...o });
	writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$3" in
  9) echo '${pr({})}' ;;
  10) echo '${pr({ state: "MERGED" })}' ;;
  11) echo '${pr({ isCrossRepository: true })}' ;;
  12) echo '${pr({ headRefName: "other" })}' ;;
esac
`, { mode: 0o755 });
	const path = process.env.PATH;
	process.env.PATH = `${bin}${delimiter}${path}`;
	try {
		const a = new GitActions();
		assert.equal(await a.openPr(bin, 9, "feature/x"), "https://github.com/o/r/pull/9");
		for (const n of [10, 11, 12]) assert.equal(await a.openPr(bin, n, "feature/x"), undefined, String(n));
	} finally {
		process.env.PATH = path;
	}
});

test("an old fix job (no saved PR number) pushes into its PR whatever that PR's base is (#40, #90)", async () => {
	const { openFixPr } = await import("../src/flow-stops.ts");
	const { PrBaseMismatch } = await import("../src/types.ts");
	const actions = { findPr: async () => Promise.reject(new PrBaseMismatch("goes into release/x, not main", "https://github.com/o/r/pull/9")) };
	assert.equal(await openFixPr(actions as never, { repo: "/w", pushTo: "feature/x" } as Job), "https://github.com/o/r/pull/9");
});
