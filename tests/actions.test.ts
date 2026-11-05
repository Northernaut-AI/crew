import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, test } from "node:test";
import { GitActions } from "../src/actions.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "crew-actions-"));

/** A checkout whose origin has `main` and `other/only`. */
function repo() {
	const bare = tmp();
	const dir = tmp();
	const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
	execFileSync("git", ["init", "-q", "--bare", bare]);
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@example.com");
	git("config", "user.name", "t");
	writeFileSync(join(dir, "a.txt"), "a");
	git("add", ".");
	git("commit", "-qm", "first");
	git("remote", "add", "origin", bare);
	git("push", "-q", "origin", "main", "HEAD:refs/heads/other/only");
	return { dir, sha: git("rev-parse", "HEAD") };
}

describe("git actions", () => {
	test("remoteSha: only the exact branch counts", async () => {
		const { dir, sha } = repo();
		const a = new GitActions();
		assert.equal(await a.remoteSha(dir, "main"), sha);
		assert.equal(await a.remoteSha(dir, "other/only"), sha);
		assert.equal(await a.remoteSha(dir, "only"), undefined, "a bare name must not match other/only");
		assert.equal(await a.remoteSha(dir, "missing"), undefined);
	});

	test("remoteSha: a ref that only ends with the branch's ref does not count", async () => {
		const { dir, sha } = repo();
		execFileSync("git", ["push", "-q", "origin", "HEAD:refs/heads/x/refs/heads/feat"], { cwd: dir });
		assert.equal(await new GitActions().remoteSha(dir, "feat"), undefined);
		execFileSync("git", ["push", "-q", "origin", "HEAD:refs/heads/feat"], { cwd: dir });
		assert.equal(await new GitActions().remoteSha(dir, "feat"), sha);
	});

	test("remoteSha: a glob or an option is refused, not passed to git", async () => {
		const { dir } = repo();
		const a = new GitActions();
		await assert.rejects(a.remoteSha(dir, "*"), /refusing/);
		await assert.rejects(a.remoteSha(dir, "--upload-pack=x"), /refusing/);
		await assert.rejects(a.remoteSha(dir, "a..b"), /refusing/);
	});

	test("createPr: targets the given branch, main by default", { skip: process.platform === "win32" }, async () => {
		const { dir } = repo();
		const bin = tmp();
		const calls = join(bin, "calls.log");
		writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$@" >> "${calls}"\necho https://github.com/x/y/pull/1\n`, { mode: 0o755 });
		const path = process.env.PATH;
		process.env.PATH = `${bin}${delimiter}${path}`;
		try {
			const a = new GitActions();
			assert.equal(await a.createPr(dir, "crew/j1", "title", "body"), "https://github.com/x/y/pull/1");
			await a.createPr(dir, "crew/j1", "title", "body", "release/1.2");
			const [first, second] = readFileSync(calls, "utf8").trim().split("\n");
			assert.match(first, /--base main --head crew\/j1/);
			assert.match(second, /--base release\/1\.2 --head crew\/j1/);
			await assert.rejects(a.createPr(dir, "crew/j1", "title", "body", "--web"), /refusing/);
			assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, 2, "a refused base never reaches gh");
		} finally {
			process.env.PATH = path;
		}
	});

	test("push: sends exactly the given commit with plain git push", async () => {
		const { dir, sha } = repo();
		await new GitActions().push(dir, "crew/j1", sha);
		assert.equal(await new GitActions().remoteSha(dir, "crew/j1"), sha);
		await assert.rejects(new GitActions().push(dir, "crew/j1", "HEAD"), /refusing/);
	});
});
