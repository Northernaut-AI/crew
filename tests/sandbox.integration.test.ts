import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ensureSandbox, hostUser, removeSandbox, sandboxRoot, sandboxRunArgs } from "../src/sandbox.ts";
import { skipOrFail } from "./e2e/pi-env.ts";
import { tempDir } from "./helpers/temp.ts";

const docker = (args: string[], timeout = 30_000) => spawnSync("docker", args, { encoding: "utf8", timeout, windowsHide: true });
/** Only for a failure message: who the container runs as and what it sees of its mounts (a failure on another setup, #60). */
const seenIn = (name: string) => {
	const flavour = docker(["info", "--format", "{{.OperatingSystem}} {{.ServerVersion}}"]);
	// Which Docker (Docker Desktop, OrbStack, Colima) runs the test; a failing `docker info` adds nothing (#282).
	const which = flavour.status === 0 ? `docker: ${flavour.stdout.trim()}\n` : "";
	return which + docker(["exec", name, "sh", "-c", "id; ls -lnd /work /work/.git /repo.git 2>&1"]).stdout;
};

/** Real Docker: a container started with crew's own arguments sees only its folder, at /work, with no network. */
test("sandbox container: writes reach the job folder, no network, nothing else of the host", { timeout: 15 * 60_000 }, async (t) => {
	// Exit code only, with a timeout: a missing or stopped daemon never hangs the suite.
	const info = docker(["info"]);
	if (info.status !== 0) return skipOrFail(t, `Docker is not available (docker info: ${info.error?.message ?? `exit ${info.status}`})`, "docker");
	const dir = tempDir("crew sbx-");
	const outside = tempDir("crew-outside-");
	const marker = `crew-secret-${process.pid}-${Date.now()}`;
	writeFileSync(join(outside, marker), "host only");
	const name = `crew-it${process.pid}`;
	t.after(async () => {
		await removeSandbox(name).catch(() => undefined);
	});
	// The folder crew mounts, as ensureSandbox does: on macOS tmpdir() is under /var, a link to /private/var (#60, as #31).
	const run = docker(sandboxRunArgs(name, sandboxRoot(dir), { image: "node:24-bookworm-slim", network: "none" }, undefined, hostUser()), 10 * 60_000);
	assert.equal(run.status, 0, run.stderr);
	const exec = (cmd: string[]) => docker(["exec", "-w", "/work", name, ...cmd], 60_000);

	const write = exec(["sh", "-c", "echo ok > /work/ok.txt"]);
	if (write.status !== 0) assert.fail(`write in /work exited ${write.status}: ${write.stderr}${seenIn(name)}`);
	assert.ok(existsSync(join(dir, "ok.txt")));
	assert.equal(readFileSync(join(dir, "ok.txt"), "utf8").trim(), "ok");

	const net = exec(["node", "-e", "fetch('https://example.com').then(()=>process.exit(0),()=>process.exit(3))"]);
	assert.equal(net.status, 3, `fetch must fail without a network (exit ${net.status}): ${net.stderr}`);

	const hostPath = join(outside, marker).replace(/\\/g, "/");
	const seen = exec(["sh", "-c", `test -e '${hostPath}' || find / -name '${marker}' 2>/dev/null | grep -q .`]);
	assert.equal(seen.status, 1, `a host file outside the job folder is visible in the container: ${seen.stdout}`);
});

const git = (cwd: string, ...args: string[]) => {
	const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
};

/** Real Docker: git works in the container, but its git folder is read-only, so no hook or config reaches host git. */
test("sandbox container: .git is read-only for a checkout and for a worktree (crew board); git still works", { timeout: 15 * 60_000 }, async (t) => {
	const info = docker(["info"]);
	if (info.status !== 0) return skipOrFail(t, `Docker is not available (docker info: ${info.error?.message ?? `exit ${info.status}`})`, "docker");
	const base = realpathSync(tempDir("crew sbxgit-")); // as above: the real path, so host git and the mounts name the same folders
	const repo = join(base, "repo");
	const wt = join(base, "wt dir");
	git(base, "init", "-q", "-b", "main", repo);
	writeFileSync(join(repo, "a.txt"), "a\n");
	git(repo, "add", "a.txt");
	git(repo, "commit", "-q", "-m", "a");
	git(repo, "worktree", "add", "-q", "-b", "crew/it", wt);
	const cfg = { image: "buildpack-deps:bookworm-scm", network: "none" as const }; // has git; node's slim images do not
	const ids = [`it${process.pid}d`, `it${process.pid}w`];
	t.after(async () => {
		for (const id of ids) await removeSandbox(`crew-${id}`).catch(() => undefined);
	});

	for (const [id, folder, gitPath] of [[ids[0], repo, "/work/.git"], [ids[1], wt, "/repo.git"]]) {
		const name = await ensureSandbox({ id, repo: folder }, cfg);
		const exec = (cmd: string) => docker(["exec", "-w", "/work", name, "sh", "-c", cmd], 60_000);
		const status = exec("git status --porcelain && git rev-parse --abbrev-ref HEAD");
		if (status.status !== 0) assert.fail(`${folder}: git status exited ${status.status}: ${status.stderr}${seenIn(name)}`);
		assert.match(status.stdout, folder === wt ? /crew\/it/ : /main/);
		const hook = exec(`echo x > ${gitPath}/hooks/pre-commit`);
		assert.notEqual(hook.status, 0, `${folder}: a hook could be written in the container`);
		assert.notEqual(exec(`git config core.fsmonitor 'touch /work/pwned'`).status, 0, `${folder}: git config could be written`);
		assert.notEqual(exec("echo 'gitdir: /tmp/x' > /work/.git").status, 0, `${folder}: the .git link could be rewritten`);
		assert.equal(exec("echo b > /work/b.txt").status, 0, `${folder}: the working tree must stay writable`);
		assert.ok(!existsSync(join(repo, ".git", "hooks", "pre-commit")));
	}
});
