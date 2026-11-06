import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { GitActions, gitIn, run } from "../src/actions.ts";
import { ownFilters, pinFilters } from "../src/git-guard.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

/** A repo whose .txt files go through filter `f`, committed, with the filter defined harmlessly (`cat`). */
function repo(root: string, name: string) {
	const dir = join(root, name);
	git(root, "init", "-q", "-b", "main", dir);
	writeFileSync(join(dir, ".gitattributes"), "*.txt filter=f\n");
	writeFileSync(join(dir, "a.txt"), "a\n");
	git(dir, "config", "filter.f.clean", "cat");
	git(dir, "add", ".");
	git(dir, "commit", "-qm", "init");
	return dir;
}

/** A filter command that leaves a mark when it runs. */
const marking = (mark: string) => `node -e "require('fs').writeFileSync(process.argv[1], '')" "${mark.replaceAll("\\", "/")}" && cat`;
const touch = (file: string) => writeFileSync(file, "a\n"); // same size and content, new mtime: git must run the clean filter to compare

describe("filter drivers in the job tree (#80)", { skip: process.platform === "win32" ? "the marking filter quotes for sh" : false }, () => {
	test("a filter a step adds to the checkout's config stops crew's status, add and commit before it runs", async () => {
		const root = mkdtempSync(join(tmpdir(), "crew-guard-"));
		const dir = repo(root, "r");
		await pinFilters(gitIn, dir);
		const a = new GitActions();
		writeFileSync(join(dir, "b.txt"), "b\n");
		assert.deepEqual(await a.uncommitted(dir), ["?? b.txt"], "the pinned driver is trusted");
		const mark = join(root, "ran");
		git(dir, "config", "filter.f.clean", marking(mark));
		touch(join(dir, "a.txt"));
		await assert.rejects(a.uncommitted(dir), /filter drivers in the git config of .* changed since the job started \(filter\.f\.clean\)/);
		await assert.rejects(a.commitAll(dir, "x"), /changed since the job started/);
		await assert.rejects(a.statusEntries(dir), /changed since the job started/);
		assert.equal(existsSync(mark), false, "the new driver never ran");
	});

	test("a repo a step creates inside the checkout is refused; one that was there at the start is checked too", async () => {
		const root = mkdtempSync(join(tmpdir(), "crew-guard-"));
		const dir = repo(root, "r");
		const old = repo(dir, "old");
		await pinFilters(gitIn, dir);
		const a = new GitActions();
		assert.deepEqual(await a.uncommitted(dir), ["?? old/"], "a nested repo that was there at the start");
		const mark = join(root, "ran");
		git(old, "config", "filter.f.clean", marking(mark));
		touch(join(old, "a.txt"));
		await assert.rejects(a.uncommitted(dir), /git config of .*old changed since the job started/);
		git(old, "config", "filter.f.clean", "cat");
		const made = repo(dir, "made");
		git(made, "config", "filter.f.clean", marking(mark));
		touch(join(made, "a.txt"));
		await assert.rejects(a.commitAll(dir, "x"), /made is a git repository that was not there when the job started/);
		assert.equal(existsSync(mark), false, "no nested driver ran");
	});

	test("crew's git status does not run git inside a gitlink, and a folder with no pin is pinned at its first check", async () => {
		const root = mkdtempSync(join(tmpdir(), "crew-guard-"));
		const dir = repo(root, "r");
		const sub = repo(dir, "sub");
		git(dir, "add", "sub");
		git(dir, "commit", "-qm", "gitlink");
		const mark = join(root, "ran");
		git(sub, "config", "filter.f.clean", marking(mark));
		touch(join(sub, "a.txt"));
		assert.equal(await run("git", ["status", "--porcelain"], dir), "", "its dirty files are not looked at");
		assert.equal(existsSync(mark), false, "so its filter driver did not run");
		const a = new GitActions();
		assert.deepEqual(await a.uncommitted(dir), [], "no pin yet: pinned now, as for a job from before this check");
		git(sub, "config", "filter.f.smudge", "cat");
		await assert.rejects(a.uncommitted(dir), /sub changed since the job started \(filter\.f\.smudge\)/);
	});

	test("ownFilters reads the repo's own config and its include files, not the global one", async () => {
		const root = mkdtempSync(join(tmpdir(), "crew-guard-"));
		const dir = repo(root, "r");
		writeFileSync(join(dir, ".git", "more"), "[filter \"g\"]\n\tsmudge = cat\n");
		git(dir, "config", "include.path", "more");
		const global = join(root, "global");
		writeFileSync(global, "[filter \"lfs\"]\n\tclean = git-lfs clean -- %f\n");
		const was = process.env.GIT_CONFIG_GLOBAL;
		process.env.GIT_CONFIG_GLOBAL = global;
		try {
			assert.deepEqual(await ownFilters(gitIn, dir), ["filter.f.clean\ncat", "filter.g.smudge\ncat"]);
		} finally {
			if (was === undefined) delete process.env.GIT_CONFIG_GLOBAL;
			else process.env.GIT_CONFIG_GLOBAL = was;
		}
	});

	test("approve on your own checkout commits tracked changes and what you staged, not untracked notes", async () => {
		const root = mkdtempSync(join(tmpdir(), "crew-guard-"));
		const dir = repo(root, "r");
		writeFileSync(join(dir, "a.txt"), "changed\n");
		writeFileSync(join(dir, "notes.md"), "mine\n");
		writeFileSync(join(dir, "staged.md"), "add me\n");
		git(dir, "add", "staged.md");
		assert.equal(await new GitActions().commitAll(dir, "by hand", false, true), true);
		assert.deepEqual(git(dir, "show", "--name-only", "--format=", "HEAD").split("\n").sort(), ["a.txt", "staged.md"]);
		assert.equal(git(dir, "status", "--porcelain"), "?? notes.md");
	});
});
