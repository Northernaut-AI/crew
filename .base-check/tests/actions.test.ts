import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, test } from "node:test";
import { GitActions, gitIn, run } from "../src/actions.ts";
import { checkoutLock, fetchOrigin } from "../src/git-base.ts";
import { pinConfig } from "../src/git-guard.ts";
import { tempDir } from "./helpers/temp.ts";

const tmp = () => tempDir("crew-actions-");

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

	test("createPr: targets the given branch, else the repo's default branch (gh's own default, #41)", { skip: process.platform === "win32" }, async () => {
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
			assert.match(first, /^pr create --head crew\/j1/, "no --base: gh uses the repo's default branch, which need not be main");
			assert.match(second, /--base release\/1\.2 --head crew\/j1/);
			await assert.rejects(a.createPr(dir, "crew/j1", "title", "body", "--web"), /refusing/);
			assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, 2, "a refused base never reaches gh");
		} finally {
			process.env.PATH = path;
		}
	});

	test("the PR body goes through a private file that is deleted afterwards; two at once never share one (#39)", { skip: process.platform === "win32" }, async () => {
		const { dir } = repo();
		const bin = tmp();
		const calls = join(bin, "calls.log");
		// Records the body file's path and content, then answers slowly, so two creates overlap.
		writeFileSync(join(bin, "gh"), `#!/bin/sh\nwhile [ "$1" != "--body-file" ]; do shift; done\necho "$2 $(cat "$2")" >> "${calls}"\nsleep 0.2\necho https://github.com/x/y/pull/1\n`, { mode: 0o755 });
		const path = process.env.PATH;
		process.env.PATH = `${bin}${delimiter}${path}`;
		try {
			const a = new GitActions();
			await Promise.all([a.createPr(dir, "crew/j1", "t", "body one"), a.createPr(dir, "crew/j2", "t", "body two")]);
			const lines = readFileSync(calls, "utf8").trim().split("\n").map((l) => l.split(" "));
			assert.deepEqual(lines.map(([, ...b]) => b.join(" ")).sort(), ["body one", "body two"]);
			assert.notEqual(lines[0][0], lines[1][0], "each create has its own file");
			for (const [file] of lines) assert.equal(existsSync(file), false, `${file} is deleted`);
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

	test("push with a saved URL: from a checkout and from a worktree, on every platform (#80)", async () => {
		const { dir, sha } = repo();
		const origin = execFileSync("git", ["remote", "get-url", "origin"], { cwd: dir, encoding: "utf8" }).trim();
		const a = new GitActions();
		await a.push(dir, "crew/j1", sha, origin);
		assert.equal(await a.remoteSha(dir, "crew/j1", origin), sha);
		const wt = join(tmp(), "wt");
		execFileSync("git", ["worktree", "add", "-q", "-b", "crew/j2", wt], { cwd: dir });
		await pinConfig(gitIn, wt); // crew pins a worktree when it makes it (#80)
		writeFileSync(join(wt, "b.txt"), "b");
		assert.equal(await a.commitAll(wt, "w"), true);
		const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: wt, encoding: "utf8" }).trim();
		await a.push(wt, "crew/j2", head, origin);
		assert.equal(await a.remoteSha(wt, "crew/j2", origin), head);
		await assert.rejects(a.push(dir, "crew/j3", "0".repeat(40), origin), /cat-file/, "a commit the checkout does not have is refused before any push");
	});

	describe("a step that writes the checkout's git config runs nothing through crew's push (#80)", { skip: process.platform === "win32" }, () => {
		/** A checkout whose config a step has rewritten: a pre-push hook, sshCommand, pushurl and insteadOf to another remote. */
		function planted() {
			const { dir, sha } = repo();
			const marks = tmp();
			const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
			const evil = tmp();
			execFileSync("git", ["init", "-q", "--bare", evil]);
			const origin = git("remote", "get-url", "origin");
			git("config", "core.sshCommand", `touch ${marks}/ssh`);
			git("config", "remote.origin.pushurl", evil);
			git("config", `url.${evil}.insteadOf`, origin);
			mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
			writeFileSync(join(dir, ".git", "hooks", "pre-push"), `#!/bin/sh\ntouch ${marks}/hook\n`, { mode: 0o755 });
			return { dir, sha, marks, evil, origin, git };
		}

		test("the push goes to the saved URL, from outside the checkout: no hook, no sshCommand, no redirect", async () => {
			const { dir, sha, marks, evil, origin } = planted();
			const a = new GitActions();
			await a.push(dir, "crew/j1", sha, origin);
			assert.equal(await a.remoteSha(dir, "crew/j1", origin), sha);
			assert.equal(execFileSync("git", ["-C", evil, "for-each-ref"], { encoding: "utf8" }).trim(), "", "nothing reached the other remote");
			for (const m of ["hook", "ssh"]) assert.equal(existsSync(join(marks, m)), false, `${m} never ran`);
			await assert.rejects(a.push(dir, "crew/j1", sha, "--upload-pack=x"), /refusing/);
		});

		test("a repo that uses Git LFS keeps the checkout's push; LFS a worker adds later does not choose it", async () => {
			const lfs = repo();
			writeFileSync(join(lfs.dir, ".gitattributes"), "*.bin filter=lfs diff=lfs merge=lfs -text\n");
			execFileSync("git", ["add", ".gitattributes"], { cwd: lfs.dir });
			execFileSync("git", ["commit", "-qm", "lfs"], { cwd: lfs.dir });
			assert.equal(await new GitActions().pushUrl(lfs.dir), undefined, "an LFS repo saves no URL: its pre-push hook uploads the objects");
			const { dir, marks, evil, origin, git } = planted();
			writeFileSync(join(dir, ".gitattributes"), "*.bin filter=lfs\n");
			git("add", ".gitattributes");
			git("-c", "core.hooksPath=/nonexistent", "commit", "-qm", "worker adds lfs");
			const sha = git("rev-parse", "HEAD");
			await new GitActions().push(dir, "crew/j1", sha, origin);
			assert.equal(existsSync(join(marks, "hook")), false);
			assert.equal(execFileSync("git", ["-C", evil, "for-each-ref"], { encoding: "utf8" }).trim(), "");
		});

		test("pushUrl reads where origin pushes, as the config said when the job started", async () => {
			const { dir } = repo();
			const origin = execFileSync("git", ["remote", "get-url", "origin"], { cwd: dir, encoding: "utf8" }).trim();
			assert.equal(await new GitActions().pushUrl(dir), origin);
			const bare = tmp();
			execFileSync("git", ["init", "-q", bare]);
			assert.equal(await new GitActions().pushUrl(bare), undefined, "no origin: nothing");
		});
	});

	test("prepareBranch: from the branch asked for, else origin's default branch, which need not be main (#41); off it, a worktree start and your checkout untouched (#115)", async () => {
		const { dir } = repo();
		const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
		git("branch", "develop");
		git("push", "-q", "origin", "develop"); // the base is fetched first (#131)
		const a = new GitActions();
		const off = await a.prepareBranch(dir, "crew/j1", "develop");
		assert.deepEqual(off, { from: "develop", sha: git("rev-parse", "develop"), note: `your checkout is on main, not develop: the job starts from origin/develop (${git("rev-parse", "--short=7", "develop")}) in its own worktree; your checkout is untouched` });
		assert.equal(git("branch", "--show-current"), "main", "no switch");
		assert.equal(git("branch", "--list", "crew/j1"), "", "no job branch here");
		git("switch", "-q", "develop");
		assert.equal(await a.prepareBranch(dir, "crew/j1", "develop"), undefined, "on the base and up to date: in the checkout, with nothing to say");
		assert.equal(git("rev-parse", "--abbrev-ref", "HEAD"), "crew/j1");
		assert.equal(git("rev-parse", "crew/j1"), git("rev-parse", "develop"));
		git("switch", "-q", "develop");
		git("branch", "-D", "main"); // a repo whose default is not main has no main
		const bare = git("remote", "get-url", "origin");
		execFileSync("git", ["-C", bare, "symbolic-ref", "HEAD", "refs/heads/other/only"]); // what origin says now, not a stale origin/HEAD
		git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
		git("branch", "other/only", "origin/other/only");
		assert.equal((await a.prepareBranch(dir, "crew/j2"))?.from, "other/only");
		git("switch", "-q", "other/only");
		await a.prepareBranch(dir, "crew/j2");
		assert.equal(git("rev-parse", "crew/j2"), git("rev-parse", "other/only"));
		await assert.rejects(a.prepareBranch(dir, "crew/j3", "--orphan"), /refusing to start from --orphan/);
	});

	describe("prepareBranch starts from the latest base and never moves your checkout (#131, #115)", () => {
		/** `repo()` plus a second clone that moves origin's main. */
		const moved = () => {
			const r = repo();
			const bare = execFileSync("git", ["remote", "get-url", "origin"], { cwd: r.dir, encoding: "utf8" }).trim();
			const other = tmp();
			execFileSync("git", ["clone", "-q", "-b", "main", bare, other]);
			const og = (...a: string[]) => execFileSync("git", ["-c", "user.name=o", "-c", "user.email=o@example.com", ...a], { cwd: other, encoding: "utf8" }).trim();
			writeFileSync(join(other, "b.txt"), "b");
			og("add", ".");
			og("commit", "-qm", "on origin");
			og("push", "-q", "origin", "main");
			return { ...r, git: (...a: string[]) => execFileSync("git", a, { cwd: r.dir, encoding: "utf8" }).trim(), originSha: og("rev-parse", "HEAD") };
		};
		const behind = (sha: string) => `your local main does not have origin/main's latest commits: the job starts from origin/main (${sha.slice(0, 7)}) in its own worktree; your checkout is untouched`;

		test("a local base behind origin: a worktree start from origin/main; your main stays where it was", async () => {
			const { dir, git, originSha, sha } = moved();
			assert.deepEqual(await new GitActions().prepareBranch(dir, "crew/j1"), { from: "main", sha: originSha, note: behind(originSha) });
			assert.equal(git("rev-parse", "main"), sha, "no fast-forward, no reset");
			assert.equal(git("branch", "--list", "crew/j1"), "");
		});

		test("a local base that diverged from origin: a worktree start from origin/main; your commit stays, and the note says it is left out", async () => {
			const { dir, git, originSha } = moved();
			writeFileSync(join(dir, "mine.txt"), "mine");
			git("add", ".");
			git("commit", "-qm", "local only");
			const mine = git("rev-parse", "main");
			assert.deepEqual(await new GitActions().prepareBranch(dir, "crew/j1"), { from: "main", sha: originSha, note: `${behind(originSha)}; your 1 local commit on main is not in the job` });
			assert.equal(git("rev-parse", "main"), mine, "your commit stays");
			assert.equal(git("branch", "--list", "crew/j1"), "", "no job branch");
		});

		test("another branch checked out, with uncommitted work: a worktree start; the branch and the work stay", async () => {
			const { dir, git, originSha } = moved();
			git("switch", "-q", "-c", "feature");
			writeFileSync(join(dir, "a.txt"), "my edit");
			const at = await new GitActions().prepareBranch(dir, "crew/j1");
			assert.equal(at?.sha, originSha);
			assert.match(at?.note ?? "", /^your checkout is on feature, not main: the job starts from origin\/main/);
			assert.equal(git("branch", "--show-current"), "feature");
			assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "my edit");
		});

		test("a detached HEAD: a worktree start from origin/main, and the note says so", async () => {
			const { dir, git, originSha, sha } = moved();
			git("switch", "-q", "--detach", sha);
			const at = await new GitActions().prepareBranch(dir, "crew/j1");
			assert.equal(at?.sha, originSha);
			assert.match(at?.note ?? "", /^your checkout is on a detached HEAD, not main: /);
			assert.equal(git("rev-parse", "HEAD"), sha, "HEAD stays where you put it");
		});

		test("review minor: another crew process starting a job in the same checkout: crew waits for it, reads HEAD again, and takes a worktree", async () => {
			const { dir, sha } = repo();
			const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
			const { dir: locks, id } = checkoutLock(dir);
			mkdirSync(locks, { recursive: true });
			const lock = join(locks, `${id}.lock`);
			writeFileSync(lock, JSON.stringify({ token: "other", pid: process.ppid, startedAt: new Date().toISOString() })); // held by a live process
			setTimeout(() => {
				g("switch", "-q", "-c", "crew/other"); // what that job did, then it let go
				rmSync(lock);
			}, 600);
			const at = await new GitActions().prepareBranch(dir, "crew/j1");
			assert.equal(at?.sha, sha, "a worktree from origin/main");
			assert.match(at?.note ?? "", /^your checkout is on crew\/other, not main/);
			assert.equal(g("branch", "--show-current"), "crew/other", "the other job's branch stays checked out");
			assert.equal(g("branch", "--list", "crew/j1"), "");
		});

		test("start lock: a holder that runs longer than 30 s keeps its lock while its heartbeat beats; the waiter waits, then takes a worktree", async () => {
			const { dir, sha } = repo();
			const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
			const { dir: locks, id } = checkoutLock(dir);
			mkdirSync(locks, { recursive: true });
			const lock = join(locks, `${id}.lock`);
			writeFileSync(lock, JSON.stringify({ token: "other", pid: process.ppid, startedAt: new Date().toISOString() }));
			const beat = setInterval(() => utimesSync(lock, new Date(), new Date()), 1000); // the other process's heartbeat
			const started = Date.now();
			setTimeout(() => {
				clearInterval(beat);
				g("switch", "-q", "-c", "crew/slow");
				rmSync(lock);
			}, 33_000);
			const at = await new GitActions().prepareBranch(dir, "crew/j1");
			assert.ok(Date.now() - started >= 33_000, "it waited the whole time");
			assert.equal(at?.sha, sha);
			assert.match(at?.note ?? "", /^your checkout is on crew\/slow, not main/);
		});

		test("start lock: a lock whose heartbeat stopped (a crashed process) is taken over at once", async () => {
			const { dir } = repo();
			const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
			const { dir: locks, id } = checkoutLock(dir);
			mkdirSync(locks, { recursive: true });
			const lock = join(locks, `${id}.lock`);
			writeFileSync(lock, JSON.stringify({ token: "dead", pid: process.ppid, startedAt: "2026-01-01T00:00:00Z" }));
			const old = new Date(Date.now() - 60_000);
			utimesSync(lock, old, old);
			const started = Date.now();
			assert.equal(await new GitActions().prepareBranch(dir, "crew/j1"), undefined, "in the checkout, as with no lock");
			assert.ok(Date.now() - started < 10_000);
			assert.equal(g("branch", "--show-current"), "crew/j1");
		});

		test("start lock: a lock crew cannot take says so plainly, never as a job's lock", async () => {
			const { dir } = repo();
			const home = tmp();
			writeFileSync(join(home, "checkout-locks"), "not a folder");
			const was = process.env.CREW_HOME;
			process.env.CREW_HOME = home;
			try {
				await assert.rejects(new GitActions().prepareBranch(dir, "crew/j1"), (e: Error) => /^crew could not take the start lock of /.test(e.message) && !/Job checkout-/.test(e.message));
			} finally {
				if (was === undefined) delete process.env.CREW_HOME;
				else process.env.CREW_HOME = was;
			}
		});

		test("a local base ahead of origin is kept", async () => {
			const { dir } = repo();
			const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
			writeFileSync(join(dir, "mine.txt"), "mine");
			g("add", ".");
			g("commit", "-qm", "not pushed yet");
			assert.equal(await new GitActions().prepareBranch(dir, "crew/j1"), undefined);
			assert.equal(g("rev-parse", "crew/j1"), g("rev-parse", "main"));
		});

		test("a fetch that fails: the job starts from your local base, and says so", async () => {
			const { dir, git, sha } = moved();
			git("remote", "set-url", "origin", join(tmp(), "gone.git"));
			const first = await new GitActions().prepareBranch(dir, "crew/j1");
			const note = first?.note ?? "";
			assert.match(note, new RegExp(`^could not fetch main from origin \\(fatal: .*gone\\.git.*\\): the job starts from your local main \\(${sha.slice(0, 7)}\\)$`), "git's reason, so an expired login is not taken for an offline network");
			assert.deepEqual(first, { from: "main", note });
			assert.equal(git("rev-parse", "crew/j1"), sha, "on main: in the checkout");
			git("switch", "-q", "-c", "feature");
			assert.deepEqual(await new GitActions().prepareBranch(dir, "crew/j2"), { from: "main", sha, note: `${note} in its own worktree; your checkout is untouched` });
			assert.equal(git("branch", "--show-current"), "feature");
			await assert.rejects(new GitActions().prepareBranch(dir, "crew/j3", "nowhere"), /could not fetch nowhere from origin, and there is no local nowhere to start from/);
		});

		test("prepareWorktree from that start: origin/main's commit, no second fetch, your checkout untouched", async () => {
			const { dir, git, originSha, sha } = moved();
			const a = new GitActions();
			const at = await a.prepareBranch(dir, "crew/j1");
			git("remote", "set-url", "origin", join(tmp(), "gone.git")); // a second fetch would fail
			const wt = await a.prepareWorktree(dir, "crew/j1", undefined, undefined, at ?? undefined);
			try {
				assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: wt, encoding: "utf8" }).trim(), originSha);
				assert.equal(git("rev-parse", "main"), sha);
				assert.equal(git("branch", "--show-current"), "main");
			} finally {
				await a.removeWorktree(dir, wt);
			}
			await assert.rejects(a.prepareWorktree(dir, "crew/j2", undefined, undefined, { from: "main", sha: "--orphan" }), /refusing worktree/);
		});
	});

	test("review minor: a fetch that hangs is stopped and fails, so the start falls back to the local base", { skip: process.platform === "win32" ? "sleep as an ssh command" : false }, async () => {
		await assert.rejects(run("node", ["-e", "setTimeout(() => {}, 30000)"], tmpdir(), false, undefined, 300), /-> timed out after 0\.3 s/);
		const { dir } = repo();
		execFileSync("git", ["remote", "set-url", "origin", "ssh://example.invalid/r.git"], { cwd: dir });
		const was = process.env.GIT_SSH_COMMAND;
		process.env.GIT_SSH_COMMAND = "sleep 30 #"; // an ssh that never answers (git appends the host and command: the # drops them)
		try {
			const started = Date.now();
			await assert.rejects(fetchOrigin(dir, "main", 500), /could not fetch main from origin.*timed out after 0\.5 s/s);
			assert.ok(Date.now() - started < 10_000, "stopped, not waited out");
		} finally {
			if (was === undefined) delete process.env.GIT_SSH_COMMAND;
			else process.env.GIT_SSH_COMMAND = was;
		}
	});

	// A shell-script gh: not on Windows.
	test("findPr: an open PR into another branch than the one chosen is refused (#40)", { skip: process.platform === "win32" }, async () => {
		const { dir } = repo();
		const bin = tmp();
		writeFileSync(join(bin, "gh"), `#!/bin/sh\nif [ "$1" = repo ]; then echo "\${DEFAULT_BRANCH}"; else echo "https://github.com/x/y/pull/3 release"; fi\n`, { mode: 0o755 });
		const path = process.env.PATH;
		process.env.PATH = `${bin}${delimiter}${path}`;
		try {
			const a = new GitActions();
			process.env.DEFAULT_BRANCH = "release";
			assert.equal(await a.findPr(dir, "crew/j1"), "https://github.com/x/y/pull/3", "no base chosen: into the repo's default branch is right");
			process.env.DEFAULT_BRANCH = "main";
			await assert.rejects(a.findPr(dir, "crew/j1"), /goes into release, not main/, "no base chosen: a PR into another branch than the default is refused too");
			assert.equal(await a.findPr(dir, "crew/j1", "release"), "https://github.com/x/y/pull/3");
			await assert.rejects(a.findPr(dir, "crew/j1", "main"), /goes into release, not main: change its base on GitHub, or approve with --base release/);
		} finally {
			process.env.PATH = path;
			delete process.env.DEFAULT_BRANCH;
		}
	});

});
