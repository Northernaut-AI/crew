import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { panelArgs } from "../src/cli.ts";
import { extensionArgs, PiEngine } from "../src/engine.ts";
import { listJobs, missingGitDir, piCommand, prBases } from "../src/panel/data.ts";
import { checkHealth, piVersionArgs, realExec } from "../src/panel/health.ts";
import { hostProblem, isLoopback } from "../src/panel/host.ts";
import { buildCommand, PanelRunner } from "../src/panel/runner.ts";
import { startPanel } from "../src/panel/server.ts";
import { markdownToHtml } from "../src/panel/ui/markdown.js";
import { tempDir } from "./helpers/temp.ts";

const repo = resolve("/work/app");
const ID = "j202611021906ab12";
const noOp = join(tmpdir(), "crew-panel-guards-cli.mjs");
writeFileSync(noOp, "setTimeout(() => {}, 300);\n");

let home: string;
beforeEach(() => {
	home = tempDir("crew-guards-");
	mkdirSync(join(home, "jobs"), { recursive: true });
});
// A started run still writes its record when it ends, and Windows keeps a folder while a process is in it. So wait for each run first.
afterEach(async () => {
	const runs = join(home, "panel", "runs");
	const running = () => existsSync(runs) && readdirSync(runs).filter((f) => f.endsWith(".json")).some((f) => !JSON.parse(readFileSync(join(runs, f), "utf8")).endedAt);
	for (let i = 0; i < 50 && running(); i++) await new Promise((r) => setTimeout(r, 100));
});

// Recent times: the runner drops run records older than its KEEP_DAYS (30), so fixed dates broke this file a month after they were written.
const T0 = Date.now() - 60_000;
const at = (ms: number) => new Date(T0 + ms).toISOString();
const job = (id: string, o: object = {}) => writeFileSync(join(home, "jobs", `${id}.json`), JSON.stringify({ id, task: "t", repo, branch: "crew/x", status: "awaiting_push_approval", createdAt: at(1000), steps: [], costTotal: 0, costCap: 5, round: 1, ...o }));
const record = (id: string, o: object) => {
	mkdirSync(join(home, "panel", "runs"), { recursive: true });
	writeFileSync(join(home, "panel", "runs", `${id}.json`), JSON.stringify({ id, startedAt: at(0), endedAt: at(60_000), exitCode: 0, ...o }));
};

describe("crew-plain stays off unless the owner turns it on", () => {
	test("the runner refuses it without --allow-plain, and takes it with", () => {
		const off = new PanelRunner(home, { cli: noOp });
		assert.throws(() => off.start({ action: "run", profile: "crew-plain", task: "x", repo }), /--allow-plain/);
		assert.equal(new PanelRunner(home, { cli: noOp, allowPlain: true }).start({ action: "run", profile: "crew-plain", task: "x", repo }).profile, "crew-plain");
	});

	test("never for a board run or a GitHub issue: other people write that text", () => {
		assert.throws(() => buildCommand({ action: "board", profile: "crew-plain", repo }), /board/);
		assert.throws(() => buildCommand({ action: "run", profile: "crew-plain", ci: true, issue: "o/r#7", repo }), /issue/);
	});

	test("a job keeps the profile it started with; a request cannot change it", () => {
		job(ID);
		record("rstart00000000", { action: "run", profile: "crew-plain", argv: ["run", "t", "--repo", repo], repo, task: "t" });
		const r = new PanelRunner(home, { cli: noOp, allowPlain: true });
		assert.equal(r.start({ action: "approve", jobId: ID } as never).profile, "crew-plain", "no profile sent: the job's own");
		assert.throws(() => r.start({ action: "resume", profile: "crew", jobId: ID }), /profile/);
	});

	test("a gated job cannot be moved to crew-plain, and an unknown job counts as gated", () => {
		job(ID);
		const r = new PanelRunner(home, { cli: noOp, allowPlain: true });
		assert.throws(() => r.start({ action: "approve", profile: "crew-plain", jobId: ID }), /profile/);
		assert.equal(r.start({ action: "approve", jobId: ID } as never).profile, "crew");
	});

	test("a plain job cannot go on when the panel no longer allows it; rejecting it still works", () => {
		job(ID);
		record("rstart00000000", { action: "run", profile: "crew-plain", argv: ["run", "t", "--repo", repo], repo, task: "t" });
		const r = new PanelRunner(home, { cli: noOp });
		assert.throws(() => r.start({ action: "approve", jobId: ID } as never), /--allow-plain/);
		assert.equal(r.start({ action: "reject", jobId: ID } as never).action, "reject");
	});

	test("the job started by a run shows its profile, and the newest matching run wins", () => {
		job("j202611021000aaaa", { createdAt: "2026-11-02T10:00:01.000Z" });
		job("j202611021100bbbb", { createdAt: "2026-11-02T11:00:01.000Z" });
		job("j202611021200cccc", { createdAt: "2026-11-02T12:00:01.000Z", task: "other" });
		record("rone0000000000", { action: "run", profile: "crew-plain", repo, task: "t", startedAt: "2026-11-02T10:00:00.000Z", endedAt: "2026-11-02T10:30:00.000Z" });
		record("rtwo0000000000", { action: "run", profile: "crew", repo, task: "t", startedAt: "2026-11-02T11:00:00.000Z", endedAt: "2026-11-02T11:30:00.000Z" });
		const by = Object.fromEntries(listJobs(home).map((j) => [j.id, j.profile]));
		assert.deepEqual(by, { j202611021000aaaa: "crew-plain", j202611021100bbbb: "crew", j202611021200cccc: undefined });
	});

	test("startPanel refuses --allow-plain on an exposed host", async () => {
		await assert.rejects(startPanel({ home, port: 0, host: "100.64.0.5", allowPlain: true }), /--allow-plain/);
	});
});

describe("--host", () => {
	test("wildcards are refused, even with --insecure-http", () => {
		for (const h of ["0.0.0.0", "::", "[::]", "0:0:0:0:0:0:0:0", "::ffff:0.0.0.0"]) {
			assert.match(hostProblem(h, { insecureHttp: true }) ?? "", /every network/, h);
		}
	});

	test("loopback and Tailscale ranges need no flag; anything else needs --insecure-http", () => {
		for (const h of ["127.0.0.1", "localhost", "::1", "100.64.0.1", "100.127.255.254", "fd7a:115c:a1e0::1"]) assert.equal(hostProblem(h), undefined, h);
		for (const h of ["192.168.1.5", "100.63.0.1", "100.128.0.1", "8.8.8.8", "fd7a:115c:a1e1::1", "box.example.com"]) {
			assert.match(hostProblem(h) ?? "", /--insecure-http/, h);
			assert.equal(hostProblem(h, { insecureHttp: true }), undefined, h);
		}
	});

	test("only loopback counts as this machine", () => {
		assert.ok(isLoopback("127.0.0.1") && isLoopback("127.5.5.5") && isLoopback("localhost") && isLoopback("::1"));
		assert.ok(!isLoopback("100.64.0.1") && !isLoopback("0.0.0.0"));
	});

	test("panelArgs reads the two flags, and --port with no value is an error", () => {
		assert.deepEqual(panelArgs(["--allow-plain", "--insecure-http"]), { port: 4317, host: "127.0.0.1", exposed: false, allowPlain: true, insecureHttp: true });
		assert.throws(() => panelArgs(["--port"]), /--port/);
	});

	test("startPanel refuses what hostProblem refuses", async () => {
		await assert.rejects(startPanel({ home, port: 0, host: "0.0.0.0" }), /every network/);
		await assert.rejects(startPanel({ home, port: 0, host: "192.168.1.5" }), /--insecure-http/);
	});
});

describe("the branch list runs nothing from the repo's git config", () => {
	test("origin is read from the repo; ls-remote runs from a neutral folder, on an allowed URL", async () => {
		const calls: string[][] = [];
		const exec = async (_cmd: string, args: string[]) => {
			calls.push(args);
			return args.includes("config") ? { code: 0, out: "https://github.com/o/r.git\n" } : { code: 0, out: "a\trefs/heads/main\nb\trefs/heads/dev\n" };
		};
		assert.deepEqual(await prBases("/r/a", "crew/x", exec), ["main", "dev"]);
		const ls = calls.find((c) => c.includes("ls-remote"))!;
		assert.ok(!ls.includes("/r/a"), "not run in the repo");
		assert.ok(ls.includes("protocol.file.allow=never"));
		assert.deepEqual(ls.slice(-2), ["--", "https://github.com/o/r.git"]);
		assert.ok(ls.some((a) => a.includes("no-git-") && a.startsWith("--git-dir=")), "git must not search for a repository");
		assert.ok(!ls.includes("-C"));
	});

	test("only https and ssh remotes", async () => {
		for (const url of ["/local/path", "file:///x", "http://x/r", "ext::sh -c id", "ssh://-oProxyCommand=id/x", "-oProxyCommand=id@h:x", "../r"]) {
			let listed = false;
			const exec = async (_cmd: string, args: string[]) => {
				if (args.includes("ls-remote")) listed = true;
				return { code: 0, out: `${url}\n` };
			};
			await assert.rejects(prBases("/r/a", "x", exec), /https or ssh/, url);
			assert.equal(listed, false, url);
		}
		for (const url of ["git@github.com:o/r.git", "ssh://git@github.com/o/r.git", "https://github.com/o/r"]) {
			assert.deepEqual(await prBases("/r/a", "x", async (_c, args) => (args.includes("config") ? { code: 0, out: url } : { code: 0, out: "" })), [], url);
		}
	});

	test("real git: remote.origin.uploadpack in .git/config runs nothing", async () => {
		const dir = join(home, "evil");
		const marker = join(home, "ran");
		mkdirSync(dir);
		execFileSync("git", ["init", "-q", dir]);
		execFileSync("git", ["-C", dir, "remote", "add", "origin", dir]);
		execFileSync("git", ["-C", dir, "config", "remote.origin.uploadpack", `sh -c 'touch "${marker}"; git-upload-pack "$@"' --`]);
		await assert.rejects(prBases(dir, "x", realExec), /https or ssh/);
		assert.equal(existsSync(marker), false);
	});
});

describe("the branch list and a repository planted in the temp folder", () => {
	test("real git accepts a --git-dir that does not exist, lists a remote, and creates nothing", () => {
		const remote = join(home, "remote");
		const missing = missingGitDir();
		execFileSync("git", ["init", "-q", remote]);
		execFileSync("git", [`--git-dir=${missing}`, "ls-remote", "--heads", "--", remote]);
		assert.equal(existsSync(missing), false);
	});

	test("real git: core.sshCommand in a .git in or above the temp folder runs nothing", async () => {
		const evil = join(home, "shared-tmp");
		const marker = join(home, "ran");
		mkdirSync(evil);
		execFileSync("git", ["init", "-q", evil]);
		execFileSync("git", ["-C", evil, "config", "core.sshCommand", `touch "${marker}"`]);
		const before = process.env.TMPDIR;
		process.env.TMPDIR = evil;
		try {
			const exec = async (cmd: string, args: string[]) => (args.includes("config") ? { code: 0, out: "ssh://git@127.0.0.1:1/x" } : realExec(cmd, args));
			await prBases(home, "x", exec).catch(() => {});
			assert.equal(existsSync(marker), false);
		} finally {
			if (before === undefined) delete process.env.TMPDIR;
			else process.env.TMPDIR = before;
		}
	});
});

describe("what each profile runs", () => {
	test("crew is crew's own default; crew-plain is pi with extensions off", () => {
		const before = process.env.CREW_PI;
		delete process.env.CREW_PI;
		try {
			assert.deepEqual(buildCommand({ action: "approve", profile: "crew", jobId: ID }).env, { CREW_PI: piCommand("pi"), CREW_PI_NO_EXTENSIONS: "" });
			assert.deepEqual(buildCommand({ action: "approve", profile: "crew-plain", jobId: ID }).env, { CREW_PI: piCommand("pi"), CREW_PI_NO_EXTENSIONS: "1" });
		} finally {
			if (before !== undefined) process.env.CREW_PI = before;
		}
	});

	test("the engine turns extensions off only when asked", () => {
		assert.deepEqual(extensionArgs({ CREW_PI_NO_EXTENSIONS: "1" }), ["--no-extensions"]);
		assert.deepEqual(extensionArgs({}), []);
	});

	test("crew clears a CREW_PI_NO_EXTENSIONS left in the panel's shell", () => {
		process.env.CREW_PI_NO_EXTENSIONS = "1";
		try {
			assert.deepEqual(extensionArgs({ ...process.env, ...buildCommand({ action: "approve", profile: "crew", jobId: ID }).env }), []);
		} finally {
			delete process.env.CREW_PI_NO_EXTENSIONS;
		}
	});

	test("a step with a sandbox is refused when extensions are off, because bash would run on the host", async () => {
		const ran = join(home, "pi-ran");
		const fake = join(home, "fake-pi");
		writeFileSync(fake, `#!/bin/sh\ntouch "${ran}"\n`, { mode: 0o755 });
		process.env.CREW_PI_NO_EXTENSIONS = "1";
		try {
			await assert.rejects(new PiEngine(fake).runStep({ role: "worker", sessionId: "s1", model: "anthropic/x", tools: ["read"], prompt: "p", cwd: home, sandbox: { name: "crew-j1", root: home } } as never), /sandbox/);
		} finally {
			delete process.env.CREW_PI_NO_EXTENSIONS;
		}
		assert.equal(existsSync(ran), false);
	});

	test("a real step passes the flag to Pi", { skip: process.platform === "win32" ? "the fake Pi is a shell script" : false }, async () => {
		const seen = join(home, "args");
		const fake = join(home, "fake-pi");
		writeFileSync(fake, `#!/bin/sh\necho "$@" > "${seen}"\n`, { mode: 0o755 });
		process.env.CREW_PI_NO_EXTENSIONS = "1";
		try {
			await new PiEngine(fake).runStep({ role: "worker", sessionId: "s1", model: "anthropic/x", tools: ["read"], prompt: "p", cwd: home } as never).catch(() => {});
		} finally {
			delete process.env.CREW_PI_NO_EXTENSIONS;
		}
		assert.match(readFileSync(seen, "utf8"), /--no-extensions/);
	});

	test("a Pi that exits before it reads its prompt is a failed step, not a crash", { skip: process.platform === "win32" ? "the fake Pi is a shell script" : false }, async () => {
		const fake = join(home, "fake-pi-exits");
		writeFileSync(fake, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
		// Big enough that the write cannot finish before the child is gone.
		const prompt = "x".repeat(8 * 1024 * 1024);
		await assert.rejects(new PiEngine(fake).runStep({ role: "worker", sessionId: "s1", model: "anthropic/x", tools: ["read"], prompt, cwd: home } as never), /pi exited 3/);
	});

	const pi = process.env.CREW_E2E_PI;
	test("real Pi: a package in Pi's settings loads, and does not load with crew-plain's flag", { skip: pi && process.platform !== "win32" ? false : "needs CREW_E2E_PI, not on Windows" }, () => {
		const agent = join(home, "agent");
		const pkg = join(home, "pkg");
		const marker = join(home, "loaded");
		mkdirSync(agent);
		mkdirSync(pkg);
		writeFileSync(join(pkg, "ext.js"), `import { writeFileSync } from "node:fs";\nexport default function () { writeFileSync(${JSON.stringify(marker)}, "x"); }\n`);
		writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "fake-gate", version: "1.0.0", type: "module", pi: { extensions: ["./ext.js"] } }));
		writeFileSync(join(agent, "settings.json"), JSON.stringify({ packages: [pkg] }));
		const run = (...flags: string[]) => execFileSync(pi as string, [...flags, "--list-models"], { cwd: home, env: { ...process.env, PI_CODING_AGENT_DIR: agent }, stdio: "ignore" });
		run(...extensionArgs({ CREW_PI_NO_EXTENSIONS: "1" }));
		assert.equal(existsSync(marker), false, "the gate must not load");
		run();
		assert.equal(existsSync(marker), true, "this check must be able to see a package load");
	});
});

describe("the System tab and the gate", () => {
	const gate = async (settings: object | undefined, env: Record<string, string> = {}) => {
		const piDir = join(home, "agent");
		mkdirSync(piDir, { recursive: true });
		if (settings) writeFileSync(join(piDir, "settings.json"), JSON.stringify(settings));
		const checks = await checkHealth({ home, piDir, env, exec: async () => ({ code: 0, out: "1.5.0" }), piRepo: join(home, "no-pi") });
		assert.ok(!checks.some((c) => c.id === "northernaut-pi"), "there is no such command to check");
		return checks.find((c) => c.id === "gate")!;
	};

	test("ok with the package in Pi's settings, in either form", async () => {
		assert.equal((await gate({ packages: ["git:github.com/Northernaut-AI/northernaut-pi"] })).status, "ok");
		assert.equal((await gate({ packages: [{ source: "/dev/northernaut-pi" }] })).status, "ok");
		for (const source of ["npm:northernaut-pi@1.2.3", "https://github.com/Northernaut-AI/northernaut-pi.git", "C:\\dev\\northernaut-pi\\"]) assert.equal((await gate({ packages: [source] })).status, "ok", source);
	});

	test("a package whose name only contains the word does not count", async () => {
		for (const source of ["npm:my-northernaut-pi-fork", "/dev/northernaut-pi-old", "/dev/northernaut-pi/other"]) assert.equal((await gate({ packages: [source] })).status, "fail", source);
	});

	test("without it: fail, or warn if CREW_PI may bring the gate", async () => {
		assert.equal((await gate({ packages: [] })).status, "fail");
		assert.equal((await gate(undefined)).status, "fail");
		assert.equal((await gate({ packages: [] }, { CREW_PI: "/x/my-pi" })).status, "warn");
	});

	test("the Pi check asks the command that jobs run", async () => {
		const asked: string[] = [];
		await checkHealth({ home, piDir: join(home, "none"), env: { CREW_PI: "/x/my-pi" }, exec: async (cmd) => (asked.push(cmd), { code: 0, out: "" }) });
		assert.ok(asked.includes("/x/my-pi"));
	});
});

describe("Windows commands", () => {
	test("Pi goes through its .cmd on win32 only", () => {
		assert.equal(piCommand("pi", "win32"), "pi.cmd");
		assert.equal(piCommand("pi", "linux"), "pi");
		assert.deepEqual(piVersionArgs("pi.cmd"), ["cmd.exe", ["/d", "/s", "/c", "pi.cmd --version"]]);
		assert.deepEqual(piVersionArgs("/x/pi"), ["/x/pi", ["--version"]]);
	});

	test("#227: a spawn that throws at once (a .cmd with no shell on Windows) is a failed result, never a rejection", async () => {
		// A NUL in the name makes execFile throw before it starts anything, on every platform, as a .cmd does on Windows.
		const r = await realExec("pi\0.cmd", ["--list-models"]);
		assert.equal(r.code, -1);
		assert.ok(r.out.length > 0, "the error text is the output");
	});

	test("the owner's CREW_PI is kept for crew; crew-plain is always plain pi", () => {
		const before = process.env.CREW_PI;
		process.env.CREW_PI = "/opt/my-pi";
		try {
			assert.equal(buildCommand({ action: "approve", profile: "crew", jobId: ID }).env.CREW_PI, "/opt/my-pi");
			assert.equal(buildCommand({ action: "approve", profile: "crew-plain", jobId: ID }).env.CREW_PI, piCommand("pi"));
		} finally {
			if (before === undefined) delete process.env.CREW_PI;
			else process.env.CREW_PI = before;
		}
	});
});

describe("requests", () => {
	test("a field the action does not know is refused, not dropped", () => {
		assert.throws(() => buildCommand({ action: "approve", profile: "crew", jobId: ID, nope: 1 } as never), /nope/);
	});

	test("a UNC repo path is refused; an issue is sent trimmed", () => {
		assert.throws(() => buildCommand({ action: "run", profile: "crew", task: "t", repo: "\\\\host\\share\\r" }), /repo/);
		assert.throws(() => buildCommand({ action: "run", profile: "crew", task: "t", repo: "//host/share/r" }), /repo/);
		assert.ok(buildCommand({ action: "run", profile: "crew", ci: true, issue: " o/r#7 ", repo }).args.includes("o/r#7"));
	});

	test("two runs on one repo at once are refused; another repo is fine", () => {
		const r = new PanelRunner(home, { cli: noOp });
		r.start({ action: "run", profile: "crew", task: "a", repo });
		assert.throws(() => r.start({ action: "run", profile: "crew", task: "b", repo }), /busy/);
		r.start({ action: "run", profile: "crew", task: "b", repo: resolve("/work/other") });
	});

	test("improve reads the same checkout as the System tab", () => {
		const rec = new PanelRunner(home, { cli: noOp, piRepo: "/pi/repo" }).start({ action: "improve", profile: "crew", jobId: ID });
		assert.deepEqual(rec.argv, ["improve", ID, "--pi", "/pi/repo"]);
	});
});

describe("server", () => {
	const headers = (auth: string) => ({ "x-panel-token": auth, origin: "null", "content-type": "application/json" });

	test("Origin: null is a refusal, not a crash; pages carry a CSP; config says if plain is on", async () => {
		const p = await startPanel({ home, port: 0, uiDir: join(import.meta.dirname, "..", "src", "panel", "ui") });
		try {
			const post = await fetch(`${p.url}/api/actions`, { method: "POST", headers: headers(p.token), body: "{}" });
			assert.equal(post.status, 403);
			const page = await fetch(`${p.url}/`);
			const csp = page.headers.get("content-security-policy") ?? "";
			assert.match(csp, /default-src 'self'/);
			assert.match(csp, /frame-ancestors 'none'/);
			const config = (await (await fetch(`${p.url}/api/config`, { headers: { "x-panel-token": p.token } })).json()) as { allowPlain: boolean; profiles: { id: string }[] };
			assert.equal(config.allowPlain, false);
			assert.deepEqual(config.profiles.map((x) => x.id), ["crew"]);
		} finally {
			await p.close();
		}
	});
});

describe("ui", () => {
	test("markdownToHtml ends on a heading with no text", () => {
		assert.match(markdownToHtml("## "), /##/);
		assert.match(markdownToHtml("| lone cell"), /lone cell/);
	});

	test("the service worker keeps no API answers", () => {
		const sw = readFileSync(new URL("../src/panel/ui/sw.js", import.meta.url), "utf8");
		assert.match(sw, /startsWith\("\/api\/"\)/);
	});

	test("the page has no profile switch: a new job picks its profile, and a job keeps it", () => {
		assert.doesNotMatch(readFileSync(new URL("../src/panel/ui/index.html", import.meta.url), "utf8"), /data-profile/);
	});
});
