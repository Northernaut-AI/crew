import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { GitActions, gitIn, run } from "../src/actions.ts";
import { assertConfig, ownConfig, pinConfig, removeHint } from "../src/git-guard.ts";
import { tempDir } from "./helpers/temp.ts";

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

describe("the job tree's git config (#80)", { skip: process.platform === "win32" ? "the marking filter quotes for sh" : false }, () => {
	test("a filter a step adds to the checkout's config stops crew's status, add and commit before it runs", async () => {
		const root = tempDir("crew-guard-");
		const dir = repo(root, "r");
		await pinConfig(gitIn, dir);
		const a = new GitActions();
		writeFileSync(join(dir, "b.txt"), "b\n");
		assert.deepEqual(await a.uncommitted(dir), ["?? b.txt"], "the pinned config is trusted");
		const mark = join(root, "ran");
		git(dir, "config", "filter.f.clean", marking(mark));
		touch(join(dir, "a.txt"));
		await assert.rejects(a.uncommitted(dir), /git config of .* changed since the job started \(filter\.f\.clean\)/);
		await assert.rejects(a.commitAll(dir, "x"), /changed since the job started/);
		await assert.rejects(a.statusEntries(dir), /changed since the job started/);
		assert.equal(existsSync(mark), false, "the new driver never ran");
	});

	test("any other key a step adds counts too: a Git LFS extension is a command as well", async () => {
		const root = tempDir("crew-guard-");
		const dir = repo(root, "r");
		await pinConfig(gitIn, dir);
		git(dir, "config", "lfs.extension.foo.clean", "/tmp/x.sh");
		await assert.rejects(new GitActions().uncommitted(dir), /\(lfs\.extension\.foo\.clean\)/);
		git(dir, "config", "--unset", "lfs.extension.foo.clean");
		git(dir, "switch", "-qc", "crew/j1");
		git(dir, "config", "branch.crew/j1.merge", "refs/heads/main");
		git(dir, "config", "lfs.repositoryformatversion", "0");
		assert.deepEqual(await new GitActions().uncommitted(dir), [], "branch.* and LFS's version mark are crew's and LFS's own");
	});

	test("a repo a step creates inside the checkout is refused; one that was there at the start is checked too", async () => {
		const root = tempDir("crew-guard-");
		const dir = repo(root, "r");
		const old = repo(dir, "old");
		await pinConfig(gitIn, dir);
		const a = new GitActions();
		assert.deepEqual(await a.uncommitted(dir), ["?? old/"], "a nested repo that was there at the start");
		const mark = join(root, "ran");
		git(old, "config", "filter.f.clean", marking(mark));
		touch(join(old, "a.txt"));
		await assert.rejects(a.uncommitted(dir), /git config of .*old changed since the job started/);
		git(old, "config", "filter.f.clean", "cat");
		mkdirSync(join(dir, "deep"));
		const made = repo(join(dir, "deep"), "made");
		git(made, "config", "filter.f.clean", marking(mark));
		touch(join(made, "a.txt"));
		await assert.rejects(a.commitAll(dir, "x"), /made is a git repository that was not there when the job started/);
		assert.equal(existsSync(mark), false, "no nested driver ran");
	});

	test("a gitlink set to ignore=none in .gitmodules: the check reads its config before any git enters it", async () => {
		const root = tempDir("crew-guard-");
		const dir = repo(root, "r");
		const sub = repo(dir, "sub");
		git(dir, "add", "sub");
		git(dir, "commit", "-qm", "gitlink");
		await pinConfig(gitIn, dir);
		const mark = join(root, "ran");
		git(sub, "config", "filter.f.clean", marking(mark));
		writeFileSync(join(dir, ".gitmodules"), '[submodule "sub"]\n\tpath = sub\n\tignore = none\n');
		touch(join(sub, "a.txt"));
		await assert.rejects(new GitActions().uncommitted(dir), /sub changed since the job started/);
		assert.equal(existsSync(mark), false, "the check itself ran no status");
		assert.equal(await run("git", ["status", "--porcelain", "--ignore-submodules=dirty"], dir), "?? .gitmodules", "and the flag beats .gitmodules");
		assert.equal(existsSync(mark), false);
	});

	test("no pin is a refusal, not a pin: a missing record must not let a step's config through", async () => {
		const root = tempDir("crew-guard-");
		const dir = repo(root, "r");
		await assert.rejects(new GitActions().uncommitted(dir), /crew has no record of the git config of .* from when the job started/);
	});

	test("jobs that start at once keep every pin; a folder that is gone loses its pin", async () => {
		const root = tempDir("crew-guard-");
		const dirs = ["a", "b", "c", "d"].map((n) => repo(root, n));
		await Promise.all(dirs.map((d) => pinConfig(gitIn, d)));
		for (const d of dirs) await assertConfig(gitIn, d);
		const pins = () => readdirSync(join(process.env.CREW_HOME!, "git-pins")).filter((f) => f.endsWith(".json")).length;
		const before = pins();
		execFileSync("rm", ["-rf", dirs[0]]);
		await pinConfig(gitIn, dirs[1]);
		assert.equal(pins(), before - 1);
	});

	test("ownConfig reads the repo's own config and its include files, not the global one", async () => {
		const root = tempDir("crew-guard-");
		const dir = repo(root, "r");
		writeFileSync(join(dir, ".git", "more"), "[filter \"g\"]\n\tsmudge = cat\n");
		git(dir, "config", "include.path", "more");
		const global = join(root, "global");
		writeFileSync(global, "[filter \"lfs\"]\n\tclean = git-lfs clean -- %f\n");
		const was = process.env.GIT_CONFIG_GLOBAL;
		process.env.GIT_CONFIG_GLOBAL = global;
		try {
			const config = await ownConfig(gitIn, dir);
			assert.ok(config.includes("filter.f.clean\ncat") && config.includes("filter.g.smudge\ncat"));
			assert.ok(!config.some((e) => e.startsWith("filter.lfs")), "your global config is yours");
		} finally {
			if (was === undefined) delete process.env.GIT_CONFIG_GLOBAL;
			else process.env.GIT_CONFIG_GLOBAL = was;
		}
	});

	test("approve on your own checkout commits tracked changes and what you staged, not untracked notes", async () => {
		const root = tempDir("crew-guard-");
		const dir = repo(root, "r");
		await pinConfig(gitIn, dir);
		const a = new GitActions();
		writeFileSync(join(dir, "notes.md"), "mine\n");
		assert.equal(await a.commitAll(dir, "by hand", false, true), false, "only an untracked file: nothing to commit, no error");
		writeFileSync(join(dir, "a.txt"), "changed\n");
		writeFileSync(join(dir, "staged.md"), "add me\n");
		git(dir, "add", "staged.md");
		assert.equal(await a.commitAll(dir, "by hand", false, true), true);
		assert.deepEqual(git(dir, "show", "--name-only", "--format=", "HEAD").split("\n").sort(), ["a.txt", "staged.md"]);
		assert.equal(git(dir, "status", "--porcelain"), "?? notes.md");
	});
});

describe("the note for a repo a step left in the job tree (#336)", () => {
	test("a linked worktree: the note names git worktree remove, run in the repo that owns it", async () => {
		const root = tempDir("crew-guard-");
		const dir = join(root, "r");
		git(root, "init", "-q", "-b", "main", dir);
		writeFileSync(join(dir, "a.txt"), "a\n");
		git(dir, "add", ".");
		git(dir, "commit", "-qm", "init");
		await pinConfig(gitIn, dir);
		const nested = join(dir, "wt");
		git(dir, "worktree", "add", "-q", "-b", "side", nested);
		const err = await new GitActions().uncommitted(dir).then(() => undefined, (e: Error) => e.message);
		assert.match(err ?? "", /wt is a git repository that was not there when the job started/);
		const named = /`git -C "(.+?)" worktree remove --force "(.+?)"`/.exec(err ?? "");
		assert.ok(named, err);
		assert.equal(named[1], dir, "the checkout crew pinned, never a path from the step's .git file");
		assert.equal(named[2], nested);
		assert.match(err ?? "", /then resume the job$/);
		git(dir, "worktree", "remove", "--force", nested); // the command the note names works
		assert.deepEqual(await new GitActions().uncommitted(dir), []);
	});

	test("any other repo (a clone, git init, a worktree of another repo): the note says to delete the folder", async () => {
		const root = tempDir("crew-guard-");
		const dir = join(root, "r");
		git(root, "init", "-q", "-b", "main", dir);
		writeFileSync(join(dir, "a.txt"), "a\n");
		git(dir, "add", ".");
		git(dir, "commit", "-qm", "init");
		await pinConfig(gitIn, dir);
		const made = join(dir, "made");
		git(dir, "init", "-q", made);
		const del = (p: string) => (process.platform === "win32" ? `Remove-Item -Recurse -Force "${p}"` : `rm -rf "${p}"`);
		const common = join(dir, ".git");
		assert.equal(removeHint(made, dir, common), `Delete the folder (\`${del(made)}\`), or commit it yourself`);
		const err = await new GitActions().uncommitted(dir).then(() => undefined, (e: Error) => e.message);
		assert.ok(err?.includes(`Delete the folder (\`${del(made)}\`), or commit it yourself, then resume the job`), err);
		// A .git file the step wrote that points at another repo's worktree record: crew names no command in that repo.
		const other = join(root, "other");
		git(root, "init", "-q", other);
		const forged = join(dir, "forged");
		mkdirSync(forged);
		mkdirSync(join(other, ".git", "worktrees", "x"), { recursive: true });
		writeFileSync(join(forged, ".git"), `gitdir: ${join(other, ".git", "worktrees", "x")}\n`);
		assert.equal(removeHint(forged, dir, common), `Delete the folder (\`${del(forged)}\`), or commit it yourself`);
		assert.equal(removeHint(join(dir, 'a"$b'), dir, common), "Delete that folder, or commit it yourself", "no command with a quote or $ in the path");
	});
});
