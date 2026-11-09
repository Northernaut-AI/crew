import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { GitActions } from "../src/actions.ts";
import { stepEnv } from "../src/engine.ts";
import { isLoginAccess } from "../src/engines/secrets.ts";
import { run } from "../src/run.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "crew-cred-"));

/**
 * This file sets up its own git config (re-review I1): when crew runs this suite as a host test run or in a step, its clearing
 * (`GIT_CONFIG_PARAMETERS` and the dropped login variables) would beat that config, so it comes out of this process's env, for this test only.
 */
function ownGitConfig(t: TestContext): void {
	for (const k of Object.keys(process.env).filter((k) => isLoginAccess(k) || k === "GIT_TERMINAL_PROMPT" || k === "GCM_INTERACTIVE")) {
		const was = process.env[k];
		delete process.env[k];
		t.after(() => (process.env[k] = was));
	}
}

/** `git http-backend` behind HTTP Basic auth: git asks its credential helper only for an http(s) remote that says 401. */
function gitOverHttp(root: string, user: string, pass: string): Promise<{ server: Server; url: string }> {
	const want = `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
	const server = createServer((req, res) => {
		if (req.headers.authorization !== want) return void res.writeHead(401, { "WWW-Authenticate": 'Basic realm="t"' }).end();
		const url = new URL(req.url ?? "/", "http://x");
		const encoding = req.headers["content-encoding"];
		const env = { ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: "1", REMOTE_USER: user, PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), REQUEST_METHOD: req.method ?? "GET", CONTENT_TYPE: req.headers["content-type"] ?? "", ...(encoding ? { HTTP_CONTENT_ENCODING: encoding } : {}) };
		const cgi = spawn("git", ["http-backend"], { env });
		req.pipe(cgi.stdin);
		const out: Buffer[] = [];
		cgi.stdout.on("data", (d: Buffer) => out.push(d));
		cgi.on("close", () => {
			const all = Buffer.concat(out);
			const end = all.indexOf("\r\n\r\n");
			const headers = Object.fromEntries(all.subarray(0, end).toString().split("\r\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]));
			const status = Number(/^\d+/.exec(headers.Status ?? "")?.[0] ?? 200);
			delete headers.Status;
			res.writeHead(status, headers).end(all.subarray(end + 4));
		});
	});
	return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/origin.git` })));
}

test("#211: a step's git gets no credential helper of yours; crew's own push, in crew's process, still logs in with it", { skip: process.platform === "win32" ? "the fake helper is a shell script" : false }, async (t) => {
	ownGitConfig(t);
	const root = tmp();
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(root, "origin.git")]);
	const dir = tmp();
	const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: dir, encoding: "utf8" }).trim();
	git("init", "-q", "-b", "main");
	writeFileSync(join(dir, "a.txt"), "a");
	git("add", ".");
	git("commit", "-qm", "first");
	const sha = git("rev-parse", "HEAD");
	// The person's stored login: a helper in their global config that leaves a mark each time git asks it.
	const marks = tmp();
	const helper = join(marks, "helper.sh");
	writeFileSync(helper, `#!/bin/sh\n[ "$1" = get ] || exit 0\ntouch "${join(marks, "asked")}"\necho username=crew\necho password=F-pass-1\n`, { mode: 0o755 });
	const global = join(marks, "gitconfig");
	writeFileSync(global, `[credential]\n\thelper = ${helper}\n`);
	const { server, url } = await gitOverHttp(root, "crew", "F-pass-1");
	t.after(() => server.close());

	const env = stepEnv({ role: "worker", sessionId: "s", model: "m/x", tools: ["bash"], prompt: "p", cwd: dir, resume: false }, { ...process.env, GIT_CONFIG_GLOBAL: global }, []);
	await assert.rejects(run("git", ["push", url, `${sha}:refs/heads/from-step`], dir, false, env), /Authentication failed|could not read Username|terminal prompts disabled/);
	assert.equal(existsSync(join(marks, "asked")), false, "the step's git never asked your helper");

	const was = process.env.GIT_CONFIG_GLOBAL;
	process.env.GIT_CONFIG_GLOBAL = global;
	t.after(() => (was === undefined ? delete process.env.GIT_CONFIG_GLOBAL : (process.env.GIT_CONFIG_GLOBAL = was)));
	await new GitActions().push(dir, "crew/j1", sha, url);
	assert.equal(existsSync(join(marks, "asked")), true, "crew's push asked your helper");
	assert.equal(execFileSync("git", ["rev-parse", "refs/heads/crew/j1"], { cwd: join(root, "origin.git"), encoding: "utf8" }).trim(), sha);
	assert.equal(await new GitActions().remoteSha(dir, "from-step", url), undefined, "the step pushed nothing");
});

test("review I3: a step's git never runs an askpass of yours: no core.askPass from your config, no GIT_ASKPASS or SSH_ASKPASS", { skip: process.platform === "win32" ? "the fake askpass is a shell script" : false }, async (t) => {
	ownGitConfig(t);
	const root = tmp();
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(root, "origin.git")]);
	const dir = tmp();
	execFileSync("git", ["init", "-q", "-b", "main", dir]);
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "first"], { cwd: dir });
	const marks = tmp();
	const askpass = join(marks, "askpass.sh");
	writeFileSync(askpass, `#!/bin/sh\ntouch "${join(marks, "asked-$$")}"\necho F-pass-1\n`, { mode: 0o755 });
	const global = join(marks, "gitconfig");
	writeFileSync(global, `[core]\n\taskPass = ${askpass}\n`);
	const { server, url } = await gitOverHttp(root, "crew", "F-pass-1");
	t.after(() => server.close());
	const env = stepEnv({ role: "worker", sessionId: "s", model: "m/x", tools: ["bash"], prompt: "p", cwd: dir, resume: false }, { ...process.env, GIT_CONFIG_GLOBAL: global, GIT_ASKPASS: askpass, SSH_ASKPASS: askpass }, []);
	assert.deepEqual([env.GIT_ASKPASS, env.SSH_ASKPASS], [undefined, undefined]);
	await assert.rejects(run("git", ["push", url, "HEAD:refs/heads/from-step"], dir, false, env));
	assert.deepEqual(readdirSync(marks).filter((f) => f.startsWith("asked")), [], "the askpass never ran");
	// Without crew's reset, the same git asks it: the test would catch a lost reset.
	await run("git", ["push", url, "HEAD:refs/heads/plain"], dir, false, { ...env, GIT_CONFIG_PARAMETERS: "'credential.helper='" }).catch(() => undefined);
	assert.ok(readdirSync(marks).some((f) => f.startsWith("asked")), "git does ask a core.askPass when nothing resets it");
});

test("review minors: a URL-scoped helper (as `gh auth setup-git` writes) and a generic http.extraHeader in your config never reach a step's git", { skip: process.platform === "win32" ? "the fake helper is a shell script" : false }, async (t) => {
	ownGitConfig(t);
	const root = tmp();
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(root, "origin.git")]);
	const dir = tmp();
	execFileSync("git", ["init", "-q", "-b", "main", dir]);
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "first"], { cwd: dir });
	const marks = tmp();
	const helper = join(marks, "helper.sh");
	writeFileSync(helper, `#!/bin/sh\n[ "$1" = get ] || exit 0\ntouch "${join(marks, "asked")}"\necho username=crew\necho password=F-pass-1\n`, { mode: 0o755 });
	const { server, url } = await gitOverHttp(root, "crew", "F-pass-1");
	t.after(() => server.close());
	const scoped = join(marks, "scoped");
	writeFileSync(scoped, `[credential "${new URL(url).origin}"]\n\thelper = ${helper}\n`);
	const header = join(marks, "header");
	writeFileSync(header, `[http]\n\textraHeader = Authorization: Basic ${Buffer.from("crew:F-pass-1").toString("base64")}\n`);
	const step = (global: string) => stepEnv({ role: "worker", sessionId: "s", model: "m/x", tools: ["bash"], prompt: "p", cwd: dir, resume: false }, { ...process.env, GIT_CONFIG_GLOBAL: global }, []);
	await assert.rejects(run("git", ["push", url, "HEAD:refs/heads/a"], dir, false, step(scoped)));
	assert.equal(existsSync(join(marks, "asked")), false, "the URL-scoped helper was reset too");
	await assert.rejects(run("git", ["push", url, "HEAD:refs/heads/b"], dir, false, step(header)), /Authentication failed|could not read Username|terminal prompts disabled/, "the header with the login was reset");
	await run("git", ["push", url, "HEAD:refs/heads/c"], dir, false, { ...step(header), GIT_CONFIG_PARAMETERS: "'credential.helper=' 'core.askPass='" }); // without the reset, that header logs in
});
