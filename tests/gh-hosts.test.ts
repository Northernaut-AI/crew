import assert from "node:assert/strict";
import { test } from "node:test";
import { readGithubHosts } from "../src/gh-hosts.ts";

test("#223: the hosts gh is logged in to, by name only: no --show-token, a filter that prints only the keys; a failure is not known", async () => {
	const asked: string[][] = [];
	const hosts = await readGithubHosts(async (args) => (asked.push(args), "github.com\nGHE.example.com\n\nnot a host!\n"));
	assert.deepEqual(hosts, ["github.com", "ghe.example.com"]);
	assert.deepEqual(asked, [["auth", "status", "--json", "hosts", "--jq", ".hosts | keys | .[]"]]);
	assert.ok(!asked.flat().some((a) => /show-token|-t$/.test(a)), "never asks gh for a token");
	assert.equal(await readGithubHosts(async () => Promise.reject(new Error("gh: command not found"))), undefined);
});
