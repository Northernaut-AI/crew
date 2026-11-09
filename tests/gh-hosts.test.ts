import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { GitActions } from "../src/actions.ts";
import { localPath, notOnGitHub, readGithubHosts } from "../src/gh-hosts.ts";

test("#223: the hosts gh is logged in to, by name only: no --show-token, a filter that prints only the keys; a failure is not known", async () => {
	const asked: string[][] = [];
	const hosts = await readGithubHosts(async (args) => (asked.push(args), "github.com\nGHE.example.com\n\nnot a host!\n"));
	assert.deepEqual(hosts, ["github.com", "ghe.example.com"]);
	assert.deepEqual(asked, [["auth", "status", "--json", "hosts", "--jq", ".hosts | keys | .[]"]]);
	assert.ok(!asked.flat().some((a) => /show-token|-t$/.test(a)), "never asks gh for a token");
	assert.equal(await readGithubHosts(async () => Promise.reject(new Error("gh: command not found"))), undefined);
});

test("review I1: a local path origin is never a GitHub host, with spaces or without; a URL crew cannot read lets gh decide", async () => {
	const repo = mkdtempSync(join(tmpdir(), "crew-hosts-"));
	mkdirSync(join(repo, "..", "sib ling.git"), { recursive: true });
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
	const root = mkdtempSync(join(tmpdir(), "crew-hosts-"));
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
