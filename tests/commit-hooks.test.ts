import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { GitActions, gitIn } from "../src/actions.ts";
import { pinConfig } from "../src/git-guard.ts";

/** A repo with one uncommitted file and this pre-commit hook. The local hooksPath wins over any global one on this machine. */
async function repoWithHook(script: string) {
	const dir = mkdtempSync(join(tmpdir(), "crew-hooks-"));
	const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
	git("init", "-q", "-b", "main");
	mkdirSync(join(dir, "hooks"));
	git("config", "core.hooksPath", join(dir, "hooks"));
	writeFileSync(join(dir, "hooks", "pre-commit"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
	writeFileSync(join(dir, "a.txt"), "a");
	await pinConfig(gitIn, dir);
	return { dir, git };
}

test("commitAll: repo hooks do not run unless asked", async () => {
	const { dir, git } = await repoWithHook("exit 1");
	assert.equal(await new GitActions().commitAll(dir, "msg"), true);
	assert.equal(git("rev-list", "--count", "HEAD"), "1");
});

test("commitAll with runHooks: the hook runs, and its failure stops the commit", async () => {
	const { dir } = await repoWithHook('echo "lint failed" >&2; exit 1');
	await assert.rejects(new GitActions().commitAll(dir, "msg", true), /lint failed/);
});

test("commitAll with runHooks: a hook is repo code a step may have edited, so it never sees crew's tokens", async () => {
	const { dir } = await repoWithHook('echo "[$GH_TOKEN][$GITHUB_TOKEN][$MY_API_KEY]" > "$(git rev-parse --show-toplevel)/seen"; exit 0');
	const before = { ...process.env };
	Object.assign(process.env, { GH_TOKEN: "secret1", GITHUB_TOKEN: "secret2", MY_API_KEY: "secret3" });
	try {
		assert.equal(await new GitActions().commitAll(dir, "msg", true), true);
	} finally {
		for (const k of ["GH_TOKEN", "GITHUB_TOKEN", "MY_API_KEY"]) {
			if (before[k] === undefined) delete process.env[k];
			else process.env[k] = before[k];
		}
	}
	assert.equal(readFileSync(join(dir, "seen"), "utf8").trim(), "[][][]");
});
