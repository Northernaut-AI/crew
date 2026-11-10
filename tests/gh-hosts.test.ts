import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { GitActions } from "../src/actions.ts";
import { githubHosts, HOSTS_TTL_MS, localPath, notOnGitHub, readGithubHosts, sshHost } from "../src/gh-hosts.ts";
import { tempDir } from "./helpers/temp.ts";

test("#223: the hosts gh is logged in to, by name only: no --show-token, a filter that prints only the keys; a failure is not known", async () => {
	const asked: string[][] = [];
	const hosts = await readGithubHosts(async (args) => (asked.push(args), "github.com\nGHE.example.com\n\nnot a host!\n"));
	assert.deepEqual(hosts, ["github.com", "ghe.example.com"]);
	assert.deepEqual(asked, [["auth", "status", "--json", "hosts", "--jq", ".hosts | keys | .[]"]]);
	assert.ok(!asked.flat().some((a) => /show-token|-t$/.test(a)), "never asks gh for a token");
	assert.equal(await readGithubHosts(async () => Promise.reject(new Error("gh: command not found"))), undefined);
});

test("review I1: a local path origin is never a GitHub host, with spaces or without; a URL crew cannot read lets gh decide", async () => {
	const repo = tempDir("crew-hosts-");
	mkdirSync(join(repo, "..", "sib ling.git"), { recursive: true });
	after(() => rmSync(join(repo, "..", "sib ling.git"), { recursive: true, force: true })); // beside the temp folder, so tempDir does not reach it
	const sibling = "../sib ling.git";
	for (const url of ["C:/Users/Furkan KAYA/dev/x.git", "C:\\Users\\Furkan KAYA\\dev\\x.git", "/tmp/a b/x.git", "\\\\server\\share\\x.git", "//server/share/x.git", "file:///tmp/a b/x.git", sibling]) {
		assert.equal(localPath(url, repo), true, url);
		assert.equal(await notOnGitHub({ originUrls: async () => [url] }, { repo }), true, url);
	}
	for (const url of ["https://github.com/o/r.git", "git@github.com:o/r.git", "ext::sh -c x", "../missing.git", "host:path/r.git"]) assert.equal(localPath(url, repo), false, url);
	assert.equal(await notOnGitHub({ originUrls: async () => ["ext::sh -c x"] }, { repo }), false, "not known: gh decides");
	assert.equal(await notOnGitHub({ originUrls: async () => ["https://github.com/o/r.git", "/srv/mirror.git"] }, { repo }), true, "a fetch URL that is not GitHub, which gh reads, counts too");
});

test("review I1: a real checkout whose origin folder has a space: origin's URL is read whole, so the job pushes with no PR", async () => {
	const root = tempDir("crew-hosts-");
	const origin = join(root, "a b", "x.git");
	mkdirSync(origin, { recursive: true });
	execFileSync("git", ["init", "-q", "--bare", origin]);
	const repo = join(root, "repo");
	execFileSync("git", ["init", "-q", repo]);
	execFileSync("git", ["remote", "add", "origin", origin], { cwd: repo });
	const a = new GitActions();
	assert.deepEqual(await a.originUrls(repo), [origin]);
	assert.equal(await a.pushUrl(repo), undefined, "crew saves no URL with a space; it pushes from the checkout, as before");
	assert.equal(await notOnGitHub(a, { repo }), true);
});

test("review I2: an ssh alias resolves through `ssh -G` (hostname only, no connection); insteadOf is applied first, as git applies it", async () => {
	const seen: string[] = [];
	const ssh = async (h: string) => (seen.push(h), `user git\nhostname ${h === "github-work" ? "github.com" : h}\nport 22\n`);
	assert.equal(await sshHost("github-work", ssh), "github.com");
	assert.equal(await sshHost("gitlab.com", ssh), "gitlab.com");
	assert.equal(await sshHost("-oProxyCommand=x", ssh), undefined, "never an option to ssh");
	assert.equal(await sshHost("h", async () => Promise.reject(new Error("ssh: not found"))), undefined);
	assert.deepEqual(seen, ["github-work", "gitlab.com"]);
	const root = tempDir("crew-hosts-");
	execFileSync("git", ["init", "-q", root]);
	execFileSync("git", ["remote", "add", "origin", "https://work.example/o/r.git"], { cwd: root });
	execFileSync("git", ["config", "url.git@github-work:.insteadOf", "https://work.example/"], { cwd: root });
	const a = { originUrls: new GitActions().originUrls, githubHosts: async () => ["github.com"] };
	assert.ok((await a.originUrls(root)).includes("git@github-work:o/r.git"), "the URL as git uses it");
	assert.equal(await notOnGitHub({ ...a, sshHost: (h) => sshHost(h, ssh) }, { repo: root }), false, "an alias of github.com: a PR, as on main");
	assert.equal(await notOnGitHub({ ...a, sshHost: async () => "gitlab.com" }, { repo: root }), true, "an alias of gitlab.com: push, no PR");
	assert.equal(await notOnGitHub({ ...a, sshHost: async () => undefined }, { repo: root }), false, "ssh cannot say: gh decides");
});

test("review I2: the real `ssh -G` reads the hostname, when ssh is installed", { skip: (() => { try { execFileSync("ssh", ["-V"], { stdio: "ignore" }); return false; } catch { return "no ssh"; } })() }, async () => {
	assert.equal(await sshHost("gitlab.com"), "gitlab.com");
});

test("review minor: the host list is reused for a minute, then asked again; a list gh could not give is never kept", async () => {
	let asks = 0;
	const answers: (string[] | undefined)[] = [undefined, ["github.com"], ["github.com", "ghe.example.com"]];
	const read = async () => (asks++, answers.shift());
	assert.equal(await githubHosts(read, 1_000), undefined);
	assert.deepEqual(await githubHosts(read, 1_001), ["github.com"], "a failure was not cached");
	assert.deepEqual(await githubHosts(read, 1_001 + HOSTS_TTL_MS - 1), ["github.com"], "within the minute: no new gh call");
	assert.deepEqual(await githubHosts(read, 1_001 + HOSTS_TTL_MS), ["github.com", "ghe.example.com"], "a host logged in to since counts");
	assert.equal(asks, 3);
});

test("review minor: a relative folder origin is saved as a full path, so crew's push from its temp relay reaches it", async () => {
	const root = tempDir("crew-hosts-");
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(root, "origin.git")]);
	const repo = join(root, "repo");
	execFileSync("git", ["init", "-q", "-b", "main", repo]);
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "first"], { cwd: repo });
	execFileSync("git", ["remote", "add", "origin", "../origin.git"], { cwd: repo });
	const a = new GitActions();
	const url = await a.pushUrl(repo);
	assert.equal(url, join(root, "origin.git"));
	const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
	await a.push(repo, "crew/j1", sha, url);
	assert.equal(await a.remoteSha(repo, "crew/j1", url), sha);
});
