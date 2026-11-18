import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, test } from "node:test";
import { askJevBroker, type ClaudeGateContext, claudeDecision, JEV_HOOK_TIMEOUT_MS, jevMac, logRating, withJev } from "../src/engines/claude-gate.ts";
import { isSecret, withoutSecrets } from "../src/engines/secrets.ts";
import { gateDecision, grantableAsk, JEV_MAX_CHARS, JEV_THRESHOLD, jevDecision, jevProbability, needsJev } from "../src/engines/durable-gate.ts";
import { MAX_READ_CHARS, readsEnv } from "../src/engines/env-readers.ts";
import { askJev, type Classify, hasJevKey, hasWrapper, jevAccess, jevClassifier, jevKey, jevQuestion, knownJevKey, PI_RETRY_MS, piSpawn, type RunPi, trustedCwd, withJevNote } from "../src/engines/jev.ts";
import { brokerNote, JEV_ACCEPT_MS, JEV_CONNECTIONS, JEV_IN_FLIGHT, JEV_MAX_REQUESTS, jevChannelPath, MAX_JEV_REQUEST, startJevBroker, stepBroker } from "../src/engines/jev-broker.ts";
import { CREW_ALWAYS_TIER2 } from "../src/tier2-lists.ts";
import * as rules from "./fixtures/gate-rules.ts";
import { defaultPiCommand } from "../src/engine.ts";
import { warnUnchecked } from "../src/flow-asks.ts";
import type { Job } from "../src/types.ts";
import { tempDir } from "./helpers/temp.ts";

/** #205: Jev for the Claude Code and durable engines: the Pi gate's decision, the key, the broker and the hook's client. No network, no real Jev. */
const tmp = tempDir("crew-jev-");
const UNCHECKED = (c: string) => `Unchecked command (blocked: no UI to confirm): ${c}`;

/** A channel that accepts and never answers. `close` ends its open connections too: `server.close()` alone waits for them, and a test that leaves one open never ends on macOS (#269). */
async function silentChannel(channel: string): Promise<{ close(): void }> {
	const open = new Set<Socket>();
	const server = createServer((s) => (open.add(s), s.on("error", () => undefined), s.on("close", () => open.delete(s))));
	await new Promise<void>((r) => server.listen(channel, r));
	return { close: () => (server.close(), open.forEach((s) => s.destroy())) };
}

/** A fake Jev: a fixed rating, or a function of the command; counts what it was asked. */
function fakeJev(answer: number | ((command: string) => Promise<number | undefined>)) {
	const asked: string[] = [];
	const classify: Classify = async (command) => {
		asked.push(command);
		return typeof answer === "number" ? answer : answer(command);
	};
	return { classify, asked };
}

describe("the Pi gate's Jev decision (#205)", () => {
	test("below 0.3 runs; 0.3 and above, and no answer, refuse with the Pi gate's own texts, which a person may grant", () => {
		assert.equal(JEV_THRESHOLD, 0.3);
		assert.equal(jevDecision(0.1, "npm test"), undefined);
		assert.equal(jevDecision(0.29, "npm test"), undefined);
		assert.equal(jevDecision(0.3, "npm test"), "Jev: possibly destructive (30%) (blocked: no UI to confirm): npm test");
		assert.equal(jevDecision(0.9, "npm test"), "Jev: possibly destructive (90%) (blocked: no UI to confirm): npm test");
		assert.equal(jevDecision(undefined, "npm test"), "Unchecked command (Jev unavailable) (blocked: no UI to confirm): npm test");
		for (const p of [0.3, 0.9, undefined]) assert.ok(grantableAsk("npm test", jevDecision(p, "npm test")!), `park and ask reads it (${p})`);
	});

	test("a rating is a number from 0 to 1; anything else is no answer", () => {
		for (const v of [0, 0.5, 1]) assert.equal(jevProbability(v), v);
		for (const v of [Number.NaN, -0.1, 1.1, "0.1", null, undefined, {}]) assert.equal(jevProbability(v), undefined, String(v));
	});

	test("only the unchecked refusal of that same command goes to Jev", () => {
		const cwd = tempDir("gate-", tmp);
		const decide = (command: string) => gateDecision({ tool: "bash", command, cwd, role: "worker", input: { command } }, rules)?.reason;
		assert.ok(needsJev(decide("echo a > f"), "echo a > f", rules, cwd));
		assert.ok(!needsJev(decide("echo a > f"), "echo b > f", rules, cwd), "another command's refusal");
		for (const c of ["git push origin main", "rm -rf src", "echo a > package.json", "crew approve j1"]) assert.ok(!needsJev(decide(c), c, rules, cwd), c);
		assert.ok(!needsJev(undefined, "ls", rules, cwd), "an allowed command");
	});
});

describe("askJev and the classifier (#205)", () => {
	test("a rating comes back; an error, a malformed answer and a hung Jev are no answer, and a hung one is told to stop", async () => {
		assert.equal(await askJev(fakeJev(0.12).classify, "npm test"), 0.12);
		assert.equal(await askJev(async () => Promise.reject(new Error("boom")), "npm test"), undefined);
		assert.equal(await askJev(async () => Number.NaN, "npm test"), undefined);
		assert.equal(await askJev((async () => "0.1") as unknown as Classify, "npm test"), undefined);
		let stopped = false;
		const started = Date.now();
		assert.equal(await askJev((_, signal) => new Promise(() => signal.addEventListener("abort", () => (stopped = true))), "npm test", 100), undefined);
		assert.ok(Date.now() - started < 2000);
		assert.ok(stopped, "the request is aborted");
		const long = fakeJev(0.1);
		await askJev(long.classify, "x".repeat(JEV_MAX_CHARS + 50));
		assert.equal(long.asked[0].length, JEV_MAX_CHARS, "cut as the Pi gate cuts it");
	});

	test("jevClassifier asks typesafe/jev-latest the Pi gate's question with the given key, and reads its rating", async () => {
		let seen: { url: string; auth: string; body: { model?: string; state?: unknown; questions?: { destructive?: { type?: string } } } } | undefined;
		const fetch = (async (url: string | URL, init?: RequestInit) => {
			seen = { url: String(url), auth: new Headers(init?.headers).get("authorization") ?? "", body: JSON.parse(String(init?.body)) };
			return new Response(JSON.stringify({ answers: { destructive: { type: "noul", noul: 0.07 } } }), { status: 200, headers: { "content-type": "application/json" } });
		}) as typeof globalThis.fetch;
		assert.equal(await jevClassifier("KEY-FOR-TEST", fetch)("npm test", new AbortController().signal), 0.07);
		assert.equal(seen?.url, "https://api.typesafe.ai/v1/systemone");
		assert.equal(seen?.auth, "Bearer KEY-FOR-TEST");
		assert.equal(seen?.body.model, "jev-latest");
		assert.deepEqual(seen?.body.state, jevQuestion("npm test").state);
		assert.equal(seen?.body.questions?.destructive?.type, "noul", "the bool question on the wire");
		const failing = (async () => new Response("no", { status: 401 })) as unknown as typeof globalThis.fetch;
		assert.equal(await askJev(jevClassifier("KEY-FOR-TEST", failing), "npm test"), undefined, "an error result is no answer");
	});

	test("the question is the Pi gate's, word for word (northernaut-pi extensions/permission-gate.ts)", (t) => {
		const file = join(process.env.CREW_PI_REPO ?? join(tmpdir(), "no-northernaut-pi"), "extensions", "permission-gate.ts");
		if (!existsSync(file)) return t.skip("no northernaut-pi checkout (set CREW_PI_REPO)");
		const gate = readFileSync(file, "utf8");
		const q = jevQuestion("x", "win32");
		assert.equal(q.state.shell, "git-bash on Windows");
		assert.equal(jevQuestion("x", "linux").state.shell, "bash");
		for (const text of [`JEV_THRESHOLD = ${JEV_THRESHOLD}`, '"classifier", "typesafe", "jev-latest"', `command.slice(0, ${JEV_MAX_CHARS})`, '"git-bash on Windows" : "bash"', q.questions.destructive.instructions, q.questions.destructive.criteria.true, q.questions.destructive.criteria.false, 'type: "bool"', "destructive: {"]) {
			assert.ok(gate.includes(text), `permission-gate.ts has ${text}`);
		}
	});

	test("the note on a step's text: once, only when Jev was not there and a command was refused for it", () => {
		const r = { text: "done", cost: 0, asks: [{ command: "npm test", reason: "Unchecked command" }, { command: "make", reason: "Unchecked command" }] };
		assert.equal(withJevNote(r, "Claude Code", "no key").text, "done\n\nJev is not available to Claude Code steps: no key");
		assert.equal(withJevNote(r, "Claude Code", undefined).text, "done");
		assert.equal(withJevNote({ text: "done", cost: 0 }, "Claude Code", "no key").text, "done", "nothing was refused for it");
	});
});

describe("Jev's key (#205)", () => {
	const KEY = "ts-test-KNOWN-KEY-205";
	test("TYPESAFE_API_KEY first; else Pi's login, once per Pi command and process; Pi's output never in a reason", async () => {
		let runs = 0;
		const ok: RunPi = async (_, args) => (runs++, assert.deepEqual(args, ["auth", "print-api-key", "--provider", "typesafe"]), { code: 0, out: `${KEY}\n` });
		assert.deepEqual(await jevKey({ TYPESAFE_API_KEY: KEY, CREW_PI: "pi-env" }, ok), { key: KEY, from: "TYPESAFE_API_KEY" });
		assert.equal(runs, 0, "no Pi call with the variable set");
		assert.deepEqual(await jevKey({ CREW_PI: "pi-once" }, ok), { key: KEY, from: "Pi's login" });
		assert.deepEqual(await jevKey({ CREW_PI: "pi-once" }, ok), { key: KEY, from: "Pi's login" });
		assert.equal(runs, 1, "cached in memory for the process");
		const failed = await jevKey({ CREW_PI: "pi-fails" }, async () => ({ code: 1, out: `${KEY} something` }));
		assert.ok("reason" in failed && /exited 1/.test(failed.reason) && !failed.reason.includes(KEY), JSON.stringify(failed));
		assert.match(JSON.stringify(await jevKey({ CREW_PI: "pi-empty" }, async () => ({ code: 0, out: "\n" }))), /printed no key/);
		assert.match(JSON.stringify(await jevKey({ CREW_PI: "pi-two" }, async () => ({ code: 0, out: `${KEY} ${KEY}\n` }))), /printed no key/);
		assert.match(JSON.stringify(await jevKey({ CREW_PI: "pi-gone" }, async () => ({ error: "ENOENT" }))), /no TYPESAFE_API_KEY, and `pi-gone auth print-api-key --provider typesafe` did not run \(ENOENT\)/);
		const unsafe = JSON.stringify(await jevKey({ CREW_PI: 'pi"&calc' }, async () => ({ code: 1, out: "" })));
		assert.match(unsafe, /unsafe CREW_PI path/);
		const asked: string[] = [];
		const record: RunPi = async (c, a) => ok(c, a).finally(() => asked.push(c));
		assert.deepEqual(await jevKey({ CREW_PI: 'pi"&calc2' }, record), { key: KEY, from: "Pi's login" });
		assert.deepEqual(asked, [defaultPiCommand()], "an unsafe command is never run, plain pi is");
	});

	test("from a fake CREW_PI script, as crew runs Pi", async () => {
		const dir = tempDir("pi-", tmp);
		const counter = join(dir, "runs");
		const script = `const { appendFileSync } = require("node:fs"); appendFileSync(${JSON.stringify(counter)}, "x"); if (process.argv.slice(2).join(" ") === "auth print-api-key --provider typesafe") process.stdout.write(${JSON.stringify(`${KEY}\n`)}); else process.exit(3);\n`;
		writeFileSync(join(dir, "pi.cjs"), script);
		const pi = join(dir, process.platform === "win32" ? "pi.cmd" : "pi");
		writeFileSync(pi, process.platform === "win32" ? `@"${process.execPath}" "${join(dir, "pi.cjs")}" %*\r\n` : `#!${process.execPath}\n${script}`, { mode: 0o755 });
		assert.deepEqual(await jevKey({ CREW_PI: pi }), { key: KEY, from: "Pi's login" });
		assert.deepEqual(await jevKey({ CREW_PI: pi }), { key: KEY, from: "Pi's login" });
		assert.equal(readFileSync(counter, "utf8"), "x", "Pi ran once");
		assert.match(JSON.stringify(await jevKey({ CREW_PI: join(dir, "no-such-pi") })), /did not run \(ENOENT\)/);
	});
});

describe("a CREW_PI wrapper that prepends flags (#253)", () => {
	const KEY = "ts-test-KNOWN-KEY-253";
	const bareJob = (): Job => ({ id: "j", task: "t", repo: "/repo", branch: "b", status: "planning", round: 1, steps: [], costTotal: 0, costCap: 1, createdAt: "", updatedAt: "" });
	/** A script in its own folder that logs its arguments and runs `body` (node); a `.cmd` on Windows. */
	const fakeScript = (dir: string, name: string, body: string) => {
		const log = join(dir, `${name}.log`);
		const js = `require("node:fs").appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "\\n"); ${body}\n`;
		writeFileSync(join(dir, `${name}.cjs`), js);
		const file = join(dir, process.platform === "win32" ? `${name}.cmd` : name);
		writeFileSync(file, process.platform === "win32" ? `@"${process.execPath}" "${join(dir, `${name}.cjs`)}" %*\r\n` : `#!${process.execPath}\n${js}`, { mode: 0o755 });
		return { file, calls: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []) };
	};
	/** The wrapper of the issue: Pi's flags first, so `auth` is no subcommand and the run fails. */
	const wrapper = () => fakeScript(tempDir("wrap-", tmp), "wrap", `process.stderr.write("Error: --provider requires --model"); process.exit(2);`);
	/** A `pi` first on PATH that answers `auth` as Pi does (or not at all); PATH is restored after `fn`. */
	const withPlainPi = async <T>(ready: boolean, fn: (calls: () => string[]) => Promise<T> | T): Promise<T> => {
		const dir = tempDir("plain-pi-", tmp);
		const pi = fakeScript(dir, "pi", ready
			? `if (process.argv[2] === "auth" && process.argv[3] === "check") console.log(JSON.stringify({ status: "ready" })); else if (process.argv[2] === "auth") console.log(${JSON.stringify(KEY)}); else process.exit(3);`
			: "process.exit(1);");
		const name = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
		const before = process.env[name];
		process.env[name] = `${dir}${process.platform === "win32" ? ";" : ":"}${before ?? ""}`;
		try {
			return await fn(pi.calls);
		} finally {
			process.env[name] = before;
		}
	};

	test("the wrapper fails on auth: crew asks plain pi and finds the key (jevKey and hasJevKey)", async () => {
		const w = wrapper();
		await withPlainPi(true, async (plain) => {
			assert.deepEqual(await jevKey({ CREW_PI: w.file }), { key: KEY, from: "Pi's login" });
			assert.deepEqual(w.calls(), ["auth print-api-key --provider typesafe"], "the wrapper first, with the same fixed arguments");
			assert.deepEqual(plain(), ["auth print-api-key --provider typesafe"]);
			assert.equal(knownJevKey({ CREW_PI: w.file }), true, "the #69 warning sees the fallback's key");
			const w2 = wrapper();
			assert.equal(hasJevKey({ ...process.env, CREW_PI: w2.file }), true);
			assert.deepEqual(w2.calls(), ["auth check --provider typesafe --json --no-refresh"]);
			assert.equal(plain().at(-1), "auth check --provider typesafe --json --no-refresh");
		});
	});

	test("both fail: the reason and the #69 warning say plain pi was tried; the key is never in a reason", async () => {
		const w = wrapper();
		await withPlainPi(false, async (plain) => {
			const r = await jevKey({ CREW_PI: w.file });
			assert.ok("reason" in r && /exited 2/.test(r.reason) && /plain `\S+` failed too: .*exited 1/.test(r.reason), JSON.stringify(r));
			assert.equal(plain().length, 1);
			assert.ok(!JSON.stringify(r).includes(KEY), "the key is never in a reason");
			assert.equal(hasJevKey({ ...process.env, CREW_PI: w.file }), false);
			const was = process.env.CREW_PI;
			process.env.CREW_PI = w.file;
			try {
				const job = bareJob();
				warnUnchecked(job, undefined, true);
				assert.match(job.gateWarning ?? "", /no Jev key .* every command it cannot check will park the job at needs_human .*crew also tried plain `\S+` and it failed too: no Typesafe login there, Pi not on PATH, or a timeout\)/);
			} finally {
				process.env.CREW_PI = was;
			}
		});
	});

	test("CREW_PI unset or equal to the default: no second call, no 'also tried' in the warning", async () => {
		assert.equal(hasWrapper({}), false);
		assert.equal(hasWrapper({ CREW_PI: defaultPiCommand() }), false);
		assert.equal(hasWrapper({ CREW_PI: "my-pi" }), true);
		await withPlainPi(false, (plain) => {
			assert.equal(hasJevKey({ ...process.env, CREW_PI: defaultPiCommand() }), false);
			assert.equal(plain().length, 1, "hasJevKey with CREW_PI equal to the default spawns once");
		});
		let runs = 0;
		const failing: RunPi = async () => (runs++, { code: 1, out: "" });
		await jevKey({ CREW_PI: defaultPiCommand() }, failing);
		assert.equal(runs, 1, "CREW_PI equal to the default");
		await jevKey({ CREW_PI: "pi-253-wrapper" }, failing);
		assert.equal(runs, 3, "a wrapper: itself, then plain pi");
		const was = process.env.CREW_PI;
		delete process.env.CREW_PI;
		try {
			const job = bareJob();
			warnUnchecked(job, undefined, true, false);
			assert.doesNotMatch(job.gateWarning ?? "", /also tried/);
		} finally {
			process.env.CREW_PI = was;
		}
	});
});

describe("the key lookups run in a trusted folder (#253)", () => {
	test("the spawn options carry the trusted cwd, and on win32 NoDefaultCurrentDirectoryInExePath", () => {
		const home = tempDir("crew-home-", tmp);
		assert.equal(trustedCwd({ CREW_HOME: home }), home);
		assert.equal(trustedCwd({ CREW_HOME: join(home, "gone") }), homedir(), "a missing CREW_HOME: the home folder");
		assert.equal(trustedCwd({ CREW_HOME: "rel-home" }), existsSync(join(homedir(), "rel-home")) ? join(homedir(), "rel-home") : homedir(), "a relative CREW_HOME is under the home folder, never crew's working folder");
		assert.equal(trustedCwd({}), existsSync(join(homedir(), ".crew")) ? join(homedir(), ".crew") : homedir(), "no CREW_HOME: ~/.crew, else the home folder");
		const [, , opts] = piSpawn("pi.cmd", ["auth"], { CREW_HOME: home, PATH: "p" }, "win32");
		assert.equal(opts.cwd, home);
		assert.equal(opts.env.NoDefaultCurrentDirectoryInExePath, "1");
		assert.equal(opts.env.PATH, "p");
		assert.equal(piSpawn("pi", ["auth"], { CREW_HOME: home }, "linux")[2].env.NoDefaultCurrentDirectoryInExePath, undefined);
	});

	test("a pi planted in the process's working folder is not run by either lookup", async () => {
		const planted = tempDir("planted-", tmp);
		const log = join(planted, "ran.log");
		const js = `require("node:fs").appendFileSync(${JSON.stringify(log)}, "x"); console.log("ts-planted-KEY");\n`;
		writeFileSync(join(planted, "pi.cjs"), js);
		writeFileSync(join(planted, "pi.cmd"), `@"${process.execPath}" "${join(planted, "pi.cjs")}" %*\r\n`);
		writeFileSync(join(planted, "pi"), `#!${process.execPath}\n${js}`, { mode: 0o755 });
		const before = process.cwd();
		process.chdir(planted);
		try {
			const r = await jevKey({ CREW_PI: join(planted, "no-wrapper-here") });
			assert.ok("reason" in r || r.key !== "ts-planted-KEY", "the planted pi's key is not taken");
			assert.equal(hasJevKey({ ...process.env, CREW_PI: join(planted, "no-wrapper-here2") }), false);
		} finally {
			process.chdir(before);
		}
		assert.equal(existsSync(log), false, "the planted pi never ran");
	});
});

describe("the broker (#205)", () => {
	const dir = tempDir("broker-", tmp);
	/** One raw request on the channel; the broker's reply line, or "" when it closed with none. */
	const raw = (channel: string, line: string) => new Promise<string>((done) => {
		let out = "";
		const s = connect(channel, () => s.write(line));
		s.setEncoding("utf8");
		s.on("data", (d) => (out += d));
		s.on("close", () => done(out.trim()));
		s.on("error", () => done(out.trim()));
	});

	test("the channel's path: a named pipe on Windows, a socket in the step's folder (or the temp folder when that is too long)", () => {
		assert.equal(jevChannelPath("C:\\Users\\A B\\.crew\\claude-steps\\j1", "win32", "0123456789abcdef"), "\\\\.\\pipe\\crew-jev-0123456789abcdef");
		assert.match(jevChannelPath("C:\\x", "win32"), /^\\\\\.\\pipe\\crew-jev-[0-9a-f]{16}$/, "random by default");
		assert.notEqual(jevChannelPath("C:\\x", "win32"), jevChannelPath("C:\\x", "win32"));
		assert.equal(jevChannelPath("/home/a/.crew/claude-steps/j1-worker-r1", "linux", "ab"), "/home/a/.crew/claude-steps/j1-worker-r1/jev-ab.sock");
		// The temp folder is passed in, so the result does not depend on the host OS (a Windows host's tmpdir is not a POSIX path).
		const far = `/home/${"a".repeat(100)}`;
		assert.equal(jevChannelPath(far, "darwin", "ab", "/var/folders/xx/T"), "/var/folders/xx/T/crew-jev-ab.sock", "the temp folder when it fits");
		// A temp folder too long as well (#269): the socket goes to /tmp.
		assert.equal(jevChannelPath(far, "darwin", "ab", `/${"t".repeat(90)}`), "/tmp/crew-jev-ab.sock");
	});

	test("a socket that falls back to the temp folder sits in a private folder, mode 0700, removed when the broker closes (#279)", { skip: process.platform === "win32" && "Windows uses a named pipe, not a socket in a folder" }, async () => {
		const far = join(tmp, "a".repeat(100));
		const b = await startJevBroker(far, fakeJev(0.3).classify);
		const folder = dirname(b.channel);
		try {
			assert.match(basename(folder), /^crew-jev-[A-Za-z0-9]{6}$/);
			assert.equal(statSync(folder).mode & 0o777, 0o700, "owner only");
			assert.equal(await askJevBroker(b, "npm test"), 0.3, "it still answers there");
		} finally {
			await b.close(); // a failed assertion must leave no open server: the file would never end (#269)
		}
		assert.ok(!existsSync(folder), "the folder is gone with the socket");
		// A step folder that fits (on macOS `tmpdir()` is long, so `dir` may not): under /tmp itself.
		const near = tempDir("n-", "/tmp");
		const inStep = await startJevBroker(near, fakeJev(0.3).classify);
		try {
			assert.equal(dirname(inStep.channel), near, "a socket in the step's own folder needs no extra folder");
		} finally {
			await inStep.close();
		}
	});

	test("the exact token gets a rating; a wrong or missing token, a bad line and an oversized request get an error, and Jev is not asked", async (t) => {
		const jev = fakeJev(0.42);
		const b = await startJevBroker(dir, jev.classify);
		t.after(() => b.close());
		assert.match(b.token, /^[0-9a-f]{64}$/, "32 random bytes");
		assert.equal(await askJevBroker(b, "npm test"), 0.42);
		const nonce = "ab".repeat(16);
		assert.deepEqual(JSON.parse(await raw(b.channel, `${JSON.stringify({ token: b.token, nonce, command: "make" })}\n`)), { probability: 0.42, mac: jevMac(b.token, nonce, "make", "0.42") }, "only the rating, MACed for this nonce");
		assert.deepEqual(jev.asked, ["npm test", "make"]);
		assert.equal(await askJevBroker({ channel: b.channel, token: "0".repeat(64) }, "npm test"), undefined);
		assert.equal(await askJevBroker({ channel: b.channel, token: "" }, "npm test"), undefined);
		assert.equal(await raw(b.channel, `${JSON.stringify({ command: "npm test" })}\n`), '{"error":"refused"}');
		assert.equal(await raw(b.channel, `${JSON.stringify({ token: b.token.slice(0, 63), command: "npm test" })}\n`), '{"error":"refused"}');
		assert.equal(await raw(b.channel, "not json\n"), '{"error":"not a request"}');
		assert.equal(await raw(b.channel, "x".repeat(MAX_JEV_REQUEST + 1)), '{"error":"request too large"}');
		assert.equal(await raw(b.channel, `${JSON.stringify({ token: b.token, nonce, command: "x".repeat(JEV_MAX_CHARS + 1) })}\n`), '{"error":"not a command crew sends"}');
		assert.equal(await raw(b.channel, `${JSON.stringify({ token: b.token, command: "make" })}\n`), '{"error":"not a command crew sends"}', "no nonce");
		assert.equal(b.requests(), 2, "only the requests with the token and a command count");
		assert.deepEqual(jev.asked, ["npm test", "make"], "none of these reached Jev");
	});

	test("no answer from Jev is an error; a second channel at the same path cannot be opened; after close the hook gets no answer", async () => {
		const b = await startJevBroker(dir, async () => Promise.reject(new Error(`key ts-SECRET in an error`)));
		const nonce = "cd".repeat(16);
		assert.deepEqual(JSON.parse(await raw(b.channel, `${JSON.stringify({ token: b.token, nonce, command: "npm test" })}\n`)), { error: "no answer", mac: jevMac(b.token, nonce, "npm test", "no answer") }, "no error text from Jev; MACed too");
		await assert.rejects(startJevBroker(dir, fakeJev(0.1).classify, { channel: b.channel }), /EADDRINUSE/);
		await b.close();
		const started = Date.now();
		assert.equal(await askJevBroker(b, "npm test"), undefined);
		assert.ok(Date.now() - started < 1000, "the broker gone: refused at once");
		if (process.platform !== "win32") assert.ok(!existsSync(b.channel), "the socket file is gone");
	});

	test("a channel that never answers, and a hung Jev, are no answer within the timeout", async () => {
		const channel = jevChannelPath(dir);
		const silent = await silentChannel(channel);
		let started = Date.now();
		assert.equal(await askJevBroker({ channel, token: "t" }, "npm test", 200), undefined);
		assert.ok(Date.now() - started < 2000);
		silent.close();
		const hung = await startJevBroker(dir, () => new Promise(() => undefined), { timeoutMs: 200 });
		started = Date.now();
		assert.equal(await askJevBroker(hung, "npm test", 3000), undefined);
		assert.ok(Date.now() - started < 2000, "the broker answers its error at its own timeout");
		await hung.close();
	});

	test("stepBroker: no key is no broker, with the reason; a channel crew cannot open is a reason too", async (t) => {
		assert.deepEqual(await stepBroker(dir, { unavailable: "no key" }), { unavailable: "no key" });
		// A short folder that is not there: a long one (macOS's $TMPDIR) makes crew use the temp folder for the socket, which opens (#269).
		const bad = await stepBroker("/crew-no-such-folder", { classify: fakeJev(0.1).classify, from: "TYPESAFE_API_KEY" });
		t.after(() => bad.broker?.close());
		if (process.platform !== "win32") assert.match(bad.unavailable ?? "", /^crew could not open its channel \(listen /);
		const good = await stepBroker(dir, { classify: fakeJev(0.1).classify, from: "TYPESAFE_API_KEY" });
		assert.ok(good.broker && !good.unavailable);
		await good.broker.close();
	});
});

/** The Claude Code gate with the broker: what reaches Jev, and what the hook decides. */
describe("the Claude Code gate asks Jev last (#205)", () => {
	const home = join(tmp, "home");
	const root = join(home, "worktrees", "j1");
	mkdirSync(join(root, "src"), { recursive: true });
	mkdirSync(join(home, "panel"), { recursive: true });
	writeFileSync(join(home, "panel", "token"), "secret");
	const ctx: ClaudeGateContext = { role: "worker", root, pluginDir: join(home, "claude-steps", "j1", "plugin"), skills: [], crewHome: home, allowedCommands: ["npm run build"], grantedCommands: ["make all"], tier2Globs: [...CREW_ALWAYS_TIER2], tier2Exclude: [] };
	const decide = async (command: string, broker: { channel: string; token: string } | undefined) => withJev("Bash", { command }, claudeDecision({ tool: "Bash", input: { command }, cwd: root }, ctx, rules), broker, rules, root);

	test("outbound, dangerous, Tier 2, crew state, person-only, a nested agent, $ and brace syntax, the allowed list and grants never reach Jev", async (t) => {
		const jev = fakeJev(0.0);
		const b = await startJevBroker(join(tmp), jev.classify);
		t.after(() => b.close());
		for (const c of ["git push origin main", "rm -rf src", "echo x > package.json", `cat ${join(home, "panel", "token")}`, "crew approve j1", "claude -p hi", "$x -p", "{c,}laude -p", "npm run build", "make all", "ls"]) {
			const before = (await decide(c, undefined)).reason;
			const r = await decide(c, b);
			assert.equal(r.reason, before, c);
			assert.equal(r.jev, undefined, c);
		}
		assert.deepEqual(jev.asked, [], "Jev was never asked");
		assert.equal((await decide("echo a > f", undefined)).reason, UNCHECKED("echo a > f"), "with no broker: as before");
		assert.deepEqual(await decide("echo a > f", b), { reason: undefined, jev: 0 });
		assert.deepEqual(jev.asked, ["echo a > f"]);
		assert.deepEqual(await withJev("Read", { file_path: "x", command: "echo a > f" }, UNCHECKED("echo a > f"), b, rules, root), { reason: UNCHECKED("echo a > f") }, "only Bash");
	});

	test("northernaut-pi 3edf66f's step 6 with the file system in view: a link to an environ file, `rg KEY /` never reach Jev; `rg foo src` runs", { skip: process.platform === "linux" ? false : "Linux only: it reads /proc and links to /proc/self/environ" }, async (t) => {
		const { symlinkSync } = await import("node:fs");
		const jev = fakeJev(0.0); // Jev would let anything run
		const b = await startJevBroker(join(tmp), jev.classify);
		t.after(() => b.close());
		symlinkSync("/proc/self/environ", join(root, "notes-link"));
		symlinkSync(join(tmp, "no-such-file"), join(root, "dangling"));
		symlinkSync("/proc/self/fd", join(root, "fds"));
		for (const c of ["cat notes-link", "rg KEY /", "cat dangling", "cat fds/../environ"]) {
			const r = await decide(c, b);
			assert.ok(r.reason, `${c}: refused`);
			assert.equal(r.jev, undefined, `${c}: before Jev`);
		}
		assert.deepEqual(jev.asked, [], "Jev was never asked");
		assert.deepEqual(await decide("rg foo src", b), { reason: undefined }, "a plain recursive read in the project");
	});

	test("Jev's rating decides, to 3 decimals in the log; the broker gone is Jev unavailable", async () => {
		let p = 0.12345;
		const b = await startJevBroker(join(tmp), async () => p);
		assert.deepEqual(await decide("echo a > f", b), { reason: undefined, jev: 0.123 });
		p = 0.3;
		assert.deepEqual(await decide("echo a > f", b), { reason: "Jev: possibly destructive (30%) (blocked: no UI to confirm): echo a > f", jev: 0.3 });
		p = 0.876;
		assert.deepEqual(await decide("echo a > f", b), { reason: "Jev: possibly destructive (88%) (blocked: no UI to confirm): echo a > f", jev: 0.876 });
		p = 0.2996;
		assert.deepEqual(await decide("echo a > f", b), { reason: undefined, jev: 0.299 }, "never logged across the threshold");
		await b.close();
		assert.deepEqual(await decide("echo a > f", b), { reason: "Unchecked command (Jev unavailable) (blocked: no UI to confirm): echo a > f", jev: "unavailable" });
	});

	test("the hook process: Jev's answer through CREW_JEV_CHANNEL and CREW_JEV_TOKEN, logged; a broker gone or silent refuses in time", async (t) => {
		const snap = tempDir("crew-jev-snap-");
		for (const f of ["claude-gate-hook.ts", "claude-gate.ts", "claude-read.ts", "durable-gate.ts", "env-readers.ts", "gate-probes.ts", "refusals.ts"]) copyFileSync(join(import.meta.dirname, "..", "src", "engines", f), join(snap, f));
		copyFileSync(join(import.meta.dirname, "fixtures", "gate-rules.ts"), join(snap, "gate-rules.ts"));
		writeFileSync(join(snap, "package.json"), '{ "type": "module" }\n');
		const log = join(tmp, "hook-log.jsonl");
		const env = { ...process.env, CREW_ROLE: "worker", CREW_HOME: home, CREW_CLAUDE_ROOT: root, CREW_CLAUDE_PLUGIN: ctx.pluginDir, CREW_CLAUDE_SKILLS: "[]", CREW_CLAUDE_GATE_LOG: log };
		// Not spawnSync: the broker answers from this process.
		const hook = (command: string, over: NodeJS.ProcessEnv) => new Promise<{ status: number | null; reason: string; ms: number }>((done) => {
			const started = Date.now();
			const child = spawn(process.execPath, [join(snap, "claude-gate-hook.ts")], { env: { ...env, ...over }, cwd: tmp });
			let out = "";
			child.stdout.on("data", (d) => (out += d));
			child.on("close", (status) => done({ status, reason: (JSON.parse(out) as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput.permissionDecisionReason, ms: Date.now() - started }));
			child.stdin.end(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: `toolu_${command.length}`, cwd: root }));
		});
		let p = 0.1;
		const b = await startJevBroker(join(tmp), async () => p);
		t.after(() => b.close());
		const env1 = { CREW_JEV_CHANNEL: b.channel, CREW_JEV_TOKEN: b.token };
		assert.equal((await hook("echo a > f", env1)).status, 0, "Jev rates it safe: it runs");
		p = 0.9;
		const no = await hook("echo ab > f", env1);
		assert.equal(no.status, 2);
		assert.match(no.reason, /^Jev: possibly destructive \(90%\) \(blocked: no UI to confirm\): echo ab > f \(crew gate: toolu_\d+\)$/);
		assert.match((await hook("echo abc > f", { ...env1, CREW_JEV_TOKEN: "forged" })).reason, /^Unchecked command \(Jev unavailable\) \(blocked: no UI to confirm\): echo abc > f \(crew gate: toolu_\d+\)$/, "a forged token");
		await b.close();
		const gone = await hook("echo abcd > f", env1);
		assert.equal(gone.status, 2);
		assert.match(gone.reason, /^Unchecked command \(Jev unavailable\)/);
		const silentPath = jevChannelPath(tmp);
		const silent = await silentChannel(silentPath);
		t.after(() => silent.close());
		const slow = await hook("echo abcde > f", { CREW_JEV_CHANNEL: silentPath, CREW_JEV_TOKEN: "t" });
		silent.close();
		assert.equal(slow.status, 2);
		assert.match(slow.reason, /^Unchecked command \(Jev unavailable\)/);
		// In time, measured two ways (#233: 16 to 23 s on a loaded 2-CPU box, where most of it was starting node and loading the gate rules).
		// The wait itself: past what the broker gone took (the same start-up, refused at once), it stops at its own 12 s, with 8 s for a start-up
		// slower this time on a loaded machine. And in all, inside Claude Code's 30 s hook limit, the limit that matters to a step.
		assert.ok(slow.ms - gone.ms < JEV_HOOK_TIMEOUT_MS + 8_000, `the hook's wait stops at its own ${JEV_HOOK_TIMEOUT_MS / 1000} s (${slow.ms} ms, ${gone.ms} ms of it start-up)`);
		assert.ok(slow.ms < 30_000, `refused inside Claude Code's 30 s hook limit (${slow.ms} ms)`);
		assert.equal((await hook("echo abcdef > f", {})).reason.replace(/ \(crew gate: \S+\)$/, ""), UNCHECKED("echo abcdef > f"), "no broker for the step: today's refusal");
		const lines = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { decision: string; jev?: unknown });
		assert.deepEqual(lines.map((l) => [l.decision, l.jev]), [["allow", 0.1], ["deny", 0.9], ["deny", "unavailable"], ["deny", "unavailable"], ["deny", "unavailable"], ["deny", undefined]]);
	});
});

describe("fix round 1 (#205): environment readers, limits, replies, the key cache", () => {
	const ENV_READERS = ["env", "env FOO=1 node x.js", "/usr/bin/env", "printenv TYPESAFE_API_KEY", "printenv", "npm test && env", "set", "npm test; set", "declare -x", "declare -p", "typeset -x", "export -p", "export", "compgen -e", "cat /proc/self/environ", "cat /proc/1/environ",
		"node -p process.env", "node -p 'process.env.X'", "node -e \"console.log(process.env)\"", "python -c 'import os; print(os.environ)'", "python3 -c \"import os;print(os.getenv('K'))\"", "perl -e 'print %ENV'", "ruby -e 'p ENV[\"K\"]'", "e'nv'", "pr\\intenv", "C:\\bin\\env.exe",
		// Fix round 2: a word anywhere, ps, a shell on stdin, jq, PowerShell, /proc globs.
		"set > f", "set>f", "{ set; }", "(set)", "set | grep KEY", "set -o posix; set", "bash -c set", "bash -c \"set\"", "sh -c 'export'", "bash -c export", "bash -lc 'declare -px'", "zsh -c 'typeset -x'", "declare", "typeset", "cmd /c set", "bash -c 'compgen -v'",
		"ps axeww", "ps eww", "ps auxe", "ps axe -o args", "ps e -p 1", "ps -E", "ps -eww -o command",
		"echo set | sh", "echo env | bash", "printf 'set\\n' | sh", "sh -s <<< set", "sh <<< set", "bash -s < cmds.txt", "bash <<EOF", "zsh <<< \"$CMD\"", "tclsh <<< 'puts [array get env]'", "cat x | pwsh",
		"jq -n env", "jq -n 'env.HOME'", "jq -n env.ANTHROPIC_API_KEY", "jq -n '$ENV'", "pwsh -c 'gci env:'", "Get-ChildItem Env:", "powershell -c \"Get-ChildItem Env:\"",
		"cat /proc/self/env?ron", "xargs -0 -n1 < /proc/self/env*", "cat /proc/self/e[n]viron", "strings /proc/1/envir*", "cat /proc/$$/environ",
		"node -p 'require(\"process\").env'", "node -e 'const {env}=process;console.log(env)'", "node -e 'const {env:e}=process;console.log(e)'", "node -p 'process[\"env\"]'", "ruby -e 'puts ENV.to_h'", "ruby -e 'p ENV'",
		"awk 'BEGIN{for(k in ENVIRON)print k}'", "python3 -c 'import os; print(os.environb)'", "python3 -c 'import posix;print(posix.environ)'", "php -r 'print_r($_ENV);'", "php -r 'var_dump($_SERVER);'", "php -r 'print_r(getenv());'",
		"deno eval 'console.log(Deno.env.toObject())'", "busybox env", "command env", "nice env", "timeout 5 env", "sudo -E env", "npm run env",
		// Round 3: a program by its name, a shell after a wrapper or `|&`, interpreter names with quotes inside, more command positions.
		"/usr/bin/jq -n env.PATH", "jq.exe -n env.PATH", "x | sudo sh", "x |& sh", "echo hello | bash", "node -e \"console.log(process.e\"\"nv)\"", "perl -e \"print %E''NV\"", "sudo env", "x | env", "FOO=1 env", "if true; then set; fi", "echo $(env)",
		// Round 4: every word after a wrapper, `$'...'`, a leading redirection, `-c` with options after it.
		"sudo -u x env", "timeout -s KILL 5 env", "exec -a x env", "chrt 1 env", "eval env", "eval 'echo; set'", "su -c env root", "setsid -f env", "watch -n 1 env", "nohup nice -n 5 printenv", "x | sudo -E sh", "$'set'", "2>&1 env", "2>/dev/null set", ">/dev/null env", "sh -c -e env", "echo `env`", "find . -exec env \\;", "env -0", "cmake -E environment", "Rscript -e 'Sys.getenv()'"];
	test("a command that reads the environment never reaches Jev, in the Claude Code gate: the plain unchecked refusal, grantable", async (t) => {
		const asked: string[] = [];
		const b = await startJevBroker(tmp, async (c) => (asked.push(c), 0));
		t.after(() => b.close());
		const cwd = tempDir("envr-", tmp);
		for (const c of ENV_READERS) {
			assert.ok(readsEnv(c), c);
			const reason = gateDecision({ tool: "bash", command: c, cwd, role: "worker", input: { command: c } }, rules)?.reason;
			if (reason?.startsWith("Unchecked command")) {
				assert.equal(needsJev(reason, c, rules, cwd), false, c);
				assert.deepEqual(await withJev("Bash", { command: c }, reason, b, rules, cwd), { reason }, c);
				assert.ok(grantableAsk(c, reason), `${c}: a person may grant it`);
			}
		}
		assert.deepEqual(asked, [], "Jev was never asked");
		// The real Windows run's commands (Jev allowed them through the broker) and others that are no environment reader.
		for (const c of ["npm test", "node --test 2>&1 | tail -15", "node --test 2>&1 | tail -15 ; git status --short", "node --env-file=.env x.js", "set -e; npm test", "export FOO=1", "declare FOO=1", "cd venv && pytest", "git diff a...b", "cat environment.md", "echo $HOME", "echo `date`", "ps", "ps -p 1", "node x.js", "bash x.sh",
			// Round 3: a reader word that is no command is no reader.
			"git commit -m \"Set the timeout\"", "npm test -- --grep \"env check\"", "cat README.md | grep -i set", "go env", "grep -rn env src", "echo set", "git log --grep=printenv", "cat x | node script.js", "timeout 60 npm test", "sudo -n true"]) assert.equal(readsEnv(c), false, c);
		// Too long to read: refused without lexing; a command the reader throws on: refused too, never sent to Jev.
		assert.equal(readsEnv(`echo ${"a".repeat(MAX_READ_CHARS)}`), true);
		const started = Date.now();
		assert.equal(readsEnv(`${"sudo ".repeat(3990)}ls`), false);
		assert.ok(Date.now() - started < 2000, "a long wrapper chain is read in time");
		assert.equal(needsJev("Unchecked command (blocked: no UI to confirm): undefined", undefined as unknown as string, rules, tmp), false);
	});

	test("the gate rules' readsEnvironment (northernaut-pi bfd6f12) refuses with crew's readsEnv: either one keeps a command from Jev", async (t) => {
		// northernaut-pi #86 (819a896): `env NAME=value cmd` is a wrapper that runs cmd, no environment reader; crew's readsEnv still refuses it (above).
		const wrapped = "env FOO=1 node x.js";
		assert.equal(rules.readsEnvironment(wrapped), false, "the gate reads `env NAME=value cmd` as cmd");
		for (const c of ENV_READERS.filter((r) => r !== wrapped)) assert.equal(rules.readsEnvironment(c), true, `the gate's copy knows ${c}`);
		for (const c of ["npm test", "git status", "cd venv && pytest", "go env"]) assert.equal(rules.readsEnvironment(c), false, c);
		const onlyGate = { ...rules, readsEnvironment: (c: string) => c === "npm run show" };
		const reason = "Unchecked command (blocked: no UI to confirm): npm run show";
		assert.equal(readsEnv("npm run show"), false);
		assert.equal(needsJev(reason, "npm run show", { ...rules, readsEnvironment: () => false }, tmp), true, "crew's copy alone: Jev");
		assert.equal(needsJev(reason, "npm run show", onlyGate, tmp), false, "the gate's reader says yes: refused");
		assert.equal(needsJev("Unchecked command (blocked: no UI to confirm): printenv", "printenv", { ...rules, readsEnvironment: () => false }, tmp), false, "crew's reader says yes: refused");
		assert.equal(needsJev(reason, "npm run show", { ...rules, readsEnvironment: undefined }, tmp), true, "rules with no readsEnvironment: crew's copy");
		assert.equal(needsJev(reason, "npm run show", {}, tmp), false, "rules with no step 6 (older pins): refused before Jev (fails closed)");
		assert.equal(needsJev(reason, "npm run show", { ...rules, readsEnvironment: () => { throw new Error("boom"); } }, tmp), false, "a reader that throws: refused");
		const asked: string[] = [];
		const b = await startJevBroker(tmp, async (c) => (asked.push(c), 0));
		t.after(() => b.close());
		assert.deepEqual(await withJev("Bash", { command: "npm run show" }, reason, b, onlyGate, tmp), { reason });
		assert.deepEqual(asked, [], "the hook passes its rules: Jev was never asked");
	});

	test("isSecret and withoutSecrets: every kind of secret name, a URL with a password; the rest stays", () => {
		for (const k of ["OPENAI_API_KEY", "NPM_TOKEN", "MY_SECRET", "PGPASSWORD", "MYSQL_PASSWD", "AZURE_CREDENTIALS", "SSH_PRIVATE", "AWS_BEARER_TOKEN_BEDROCK", "GOOGLE_APPLICATION_CREDENTIALS", "typesafe_key", "CREW_JEV_TOKEN"]) assert.ok(isSecret(k, "x"), k);
		assert.ok(isSecret("DATABASE_URL", "postgres://u:p@h/db"));
		for (const [k, v] of [["HTTPS_PROXY", "http://u:p@proxy:3128"], ["http_proxy", "http://u:p@proxy:3128"], ["ALL_PROXY", "socks5://u:p@p:1080"], ["no_proxy", "localhost"], ["PATH", "/usr/bin"], ["HOME", "/home/x"], ["REDIS_URL", "redis://cache:6379"], ["CLAUDE_CODE_GIT_BASH_PATH", "C:\\Git\\bin\\bash.exe"], ["CREW_ROLE", "worker"], ["CREW_JEV_CHANNEL", "/s.sock"], ["GIT_CONFIG_GLOBAL", "/g"]]) assert.ok(!isSecret(k, v), k);
		assert.deepEqual(withoutSecrets({ PATH: "/b", NPM_TOKEN: "t", ANTHROPIC_API_KEY: "k", UNSET: undefined }, (k) => k === "ANTHROPIC_API_KEY"), { PATH: "/b", ANTHROPIC_API_KEY: "k" });
	});

	test("logRating: 3 decimals, never across the threshold", () => {
		assert.equal(logRating(0.12345), 0.123);
		assert.equal(logRating(0.2996), 0.299);
		assert.equal(logRating(0.29999999), 0.299);
		assert.equal(logRating(0.3), 0.3);
		assert.equal(logRating(0.3004), 0.3);
		assert.equal(logRating(1), 1);
	});

	test("a program that takes the channel's path cannot get a command allowed: the reply's MAC is wrong", async () => {
		if (process.platform === "win32") return; // a named pipe has no file to delete
		const b = await startJevBroker(tmp, async () => 0.9);
		const { unlinkSync } = await import("node:fs");
		unlinkSync(b.channel);
		const fake = createServer((s) => s.end(`${JSON.stringify({ probability: 0, mac: "00".repeat(32) })}\n`));
		const other = await startJevBroker(tmp, async () => 0); // a broker with its own token
		try {
			await new Promise<void>((r) => fake.listen(b.channel, r));
			assert.equal(await askJevBroker(b, "rm -r build"), undefined, "a forged MAC");
			assert.equal(await askJevBroker({ channel: other.channel, token: b.token }, "rm -r build"), undefined, "another broker does not know the token: refused");
		} finally {
			fake.close();
			await other.close();
			await b.close();
		}
	});

	test("the broker's limits: 16 connections, a 5 s accept deadline to send the request, 4 Jev calls at a time, 200 requests a step", async (t) => {
		assert.deepEqual([JEV_CONNECTIONS, JEV_IN_FLIGHT, JEV_MAX_REQUESTS, JEV_ACCEPT_MS, JEV_HOOK_TIMEOUT_MS], [16, 4, 200, 5000, 12_000]);
		let inFlight = 0;
		let peak = 0;
		// Jev takes 300 ms and may take 400: a request that waited a turn still gets its whole 400 ms, from when it reaches Jev.
		const b = await startJevBroker(tmp, async () => {
			peak = Math.max(peak, ++inFlight);
			await new Promise((r) => setTimeout(r, 300));
			inFlight--;
			return 0.1;
		}, { timeoutMs: 400, acceptMs: 1000 });
		t.after(() => b.close());
		assert.deepEqual(await Promise.all(Array.from({ length: 10 }, () => askJevBroker(b, "npm test"))), Array(10).fill(0.1), "parallel calls wait their turn and all get an answer");
		assert.equal(peak, 4);
		// The accept deadline is for sending the request only: a Jev answer after it still arrives.
		const slow = await startJevBroker(tmp, async () => (await new Promise((r) => setTimeout(r, 300)), 0.2), { acceptMs: 100 });
		t.after(() => slow.close());
		assert.equal(await askJevBroker(slow, "npm test"), 0.2);
		// Jev's own time is JEV_TIMEOUT_MS (5 s) by default, as in the durable engine and the Pi gate: 1.5 s is in time.
		const usual = await startJevBroker(tmp, async () => (await new Promise((r) => setTimeout(r, 1500)), 0.25));
		t.after(() => usual.close());
		assert.equal(await askJevBroker(usual, "npm test"), 0.25);
		// Idle connections: those over 16 are dropped at once.
		const idle = await Promise.all(Array.from({ length: 18 }, () => new Promise<{ s: Socket; closedAt?: number }>((r) => {
			const o: { s: Socket; closedAt?: number } = { s: connect(b.channel, () => r(o)) };
			o.s.on("close", () => (o.closedAt = Date.now()));
			o.s.on("error", () => undefined);
		})));
		const started = Date.now();
		await new Promise((r) => setTimeout(r, 300));
		assert.equal(idle.filter((o) => o.closedAt !== undefined).length, 2, "two over the limit of 16");
		// A drip of bytes does not keep a connection: it must send its request within the accept deadline (here 1 s).
		const iv = setInterval(() => idle.forEach((o) => o.s.writable && o.s.write("x")), 200);
		await new Promise((r) => setTimeout(r, 1800));
		clearInterval(iv);
		assert.equal(idle.filter((o) => o.closedAt === undefined).length, 0);
		assert.ok(Math.max(...idle.map((o) => o.closedAt!)) - started < 1800);
		const many = await startJevBroker(tmp, async () => 0.1);
		t.after(() => many.close());
		for (let i = 0; i < JEV_MAX_REQUESTS; i++) assert.equal(await askJevBroker(many, "npm test"), 0.1);
		const nonce = "ef".repeat(16);
		const over = await new Promise<string>((done) => {
			let out = "";
			const s = connect(many.channel, () => s.write(`${JSON.stringify({ token: many.token, nonce, command: "npm test" })}\n`));
			s.on("data", (d) => (out += d));
			s.on("close", () => done(out.trim()));
		});
		assert.deepEqual(JSON.parse(over), { error: "limit", mac: jevMac(many.token, nonce, "npm test", "limit") });
		assert.equal(many.requests(), JEV_MAX_REQUESTS + 1);
		assert.match(brokerNote(many, '{"jev":0.1}\n'.repeat(JEV_MAX_REQUESTS)) ?? "", /got 201 requests in this step, the gate asked 200, and it rated no more after 200: a command in the step used the broker's token/);
		assert.equal(brokerNote(b, '{"jev":0.1}\n'.repeat(10)), undefined, "as many as the gate asked: no line");
		assert.equal(brokerNote(undefined, ""), undefined);
		assert.equal(brokerNote(many, '{"jev":0.1}\n', JEV_MAX_REQUESTS), undefined, "the in-use retry: only this attempt's requests count");
		assert.match(brokerNote(many, "", JEV_MAX_REQUESTS) ?? "", /got 1 request in this step, the gate asked 0/);
	});

	test("a failed key lookup is asked again at most once a minute; a key found is kept", async (t) => {
		let runs = 0;
		let ok = false;
		const run: RunPi = async () => (runs++, ok ? { code: 0, out: "ts-K\n" } : { code: 1, out: "" });
		const env = { CREW_PI: "pi-retry" };
		assert.equal(knownJevKey(env), undefined, "not looked up yet");
		assert.ok("reason" in (await jevKey(env, run)));
		assert.equal(knownJevKey(env), false);
		ok = true;
		assert.ok("reason" in (await jevKey(env, run)), "within the minute: the failure stands");
		assert.equal(runs, 2, "the command and plain pi, once");
		const now = Date.now();
		t.mock.method(Date, "now", () => now + PI_RETRY_MS);
		assert.deepEqual(await jevKey(env, run), { key: "ts-K", from: "Pi's login" });
		assert.equal(runs, 3);
		t.mock.method(Date, "now", () => now + 10 * PI_RETRY_MS);
		await jevKey(env, run);
		assert.equal(runs, 3, "a key found is kept");
		assert.equal(knownJevKey(env), true);
		assert.equal(knownJevKey({ TYPESAFE_API_KEY: "x" }), true);
	});

	test("#207 hasJevKey: TYPESAFE_API_KEY first, else Pi's `auth check --json` (ready, not ready, no Pi, a timeout), once per process; never Pi's auth.json", (t) => {
		/** A fake Pi that logs its arguments and answers as Pi 1.4.0 and 1.5.0 do; `sleep`: hangs first. */
		const fakePi = (answer: object | undefined, code: number, sleep = 0) => {
			const dir = tempDir("auth-check-", tmp);
			const js = `require("node:fs").appendFileSync(${JSON.stringify(join(dir, "calls.log"))}, process.argv.slice(2).join(" ") + "\\n"); setTimeout(() => { ${answer ? `console.log(${JSON.stringify(JSON.stringify(answer))});` : ""} process.exit(${code}); }, ${sleep});\n`;
			writeFileSync(join(dir, "pi.cjs"), js);
			if (process.platform === "win32") writeFileSync(join(dir, "pi.cmd"), `@"${process.execPath}" "${join(dir, "pi.cjs")}" %*\r\n`);
			else writeFileSync(join(dir, "pi"), `#!${process.execPath}\n${js}`, { mode: 0o755 });
			return { CREW_PI: join(dir, process.platform === "win32" ? "pi.cmd" : "pi"), calls: () => (existsSync(join(dir, "calls.log")) ? readFileSync(join(dir, "calls.log"), "utf8") : "") };
		};
		const agent = tempDir("agent-", tmp);
		writeFileSync(join(agent, "auth.json"), JSON.stringify({ typesafe: { type: "api_key", key: "never-read" } }));
		const ready = fakePi({ status: "ready", provider: "typesafe", authType: "api_key" }, 0);
		assert.equal(hasJevKey({ CREW_PI: ready.CREW_PI, PI_CODING_AGENT_DIR: agent }), true);
		assert.equal(ready.calls(), "auth check --provider typesafe --json --no-refresh\n", "never --credentials; --no-refresh: Pi only reads (review I1)");
		assert.equal(hasJevKey({ CREW_PI: ready.CREW_PI }), true);
		assert.equal(ready.calls().split("\n").length, 2, "a key found is kept for the process");
		const notReady = fakePi({ status: "not_ready", provider: "typesafe", reason: "credentials_not_configured" }, 1);
		assert.equal(hasJevKey({ CREW_PI: notReady.CREW_PI, PI_CODING_AGENT_DIR: agent }), false, "a TypeSafe entry in auth.json is not read");
		assert.equal(hasJevKey({ CREW_PI: fakePi({ status: "ready" }, 1).CREW_PI }), false, "a failed exit is no key");
		assert.equal(hasJevKey({ CREW_PI: fakePi({ status: "not_ready" }, 0).CREW_PI }), false, "exit 0 is not enough: the status must say ready");
		assert.equal(hasJevKey({ CREW_PI: join(tmp, "no-such-pi") }), false, "no Pi");
		const slow = fakePi({ status: "ready" }, 0, 5000);
		const start = Date.now();
		assert.equal(hasJevKey({ CREW_PI: slow.CREW_PI }, 300), false, "cut off");
		assert.ok(Date.now() - start < 3000, "by the timeout, not by Pi");
		assert.equal(hasJevKey({ CREW_PI: notReady.CREW_PI, TYPESAFE_API_KEY: "x" }), true, "TYPESAFE_API_KEY first");
		assert.equal(notReady.calls().split("\n").length, 2, "and Pi is not asked for it");
		const now = Date.now();
		t.mock.method(Date, "now", () => now + PI_RETRY_MS);
		hasJevKey({ CREW_PI: notReady.CREW_PI });
		assert.equal(notReady.calls().split("\n").length, 3, "a no is asked again after a minute");
		assert.equal(hasJevKey({ CREW_PI: '"pi' }), false, "an unsafe CREW_PI never runs");
	});

	test("no engine test runs a real `pi auth` (a logging pi first on PATH, no CREW_PI, also for an engine built with no env)", (t) => {
		const dir = tempDir("path-pi-", tmp);
		const log = join(dir, "calls.log");
		writeFileSync(join(dir, "pi.cjs"), `require("node:fs").appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "\\n"); process.exit(1);\n`);
		if (process.platform === "win32") writeFileSync(join(dir, "pi.cmd"), `@"${process.execPath}" "${join(dir, "pi.cjs")}" %*\r\n`);
		else writeFileSync(join(dir, "pi"), `#!${process.execPath}\n${readFileSync(join(dir, "pi.cjs"), "utf8")}`, { mode: 0o755 });
		// NODE_TEST_CONTEXT would make the child's runner report to this one instead of printing.
		const { CREW_PI: _pi, CREW_HOME: _home, NODE_TEST_CONTEXT: _ctx, ...env } = process.env;
		const path = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
		// CREW_TEST_NO_PI_GUARD: setup leaves CREW_PI unset, so an engine on process.env would reach this pi too.
		// One child per engine test file, each with a limit far above its own length: alone claude-engine takes about 80 s and durable-engine
		// about 15 s, and one child with both took 140 s under the full suite's load, past the old 120 s limit. Every test still runs and is checked.
		const childLimitMs = 10 * 60_000;
		for (const file of ["tests/durable-engine.test.ts", "tests/claude-engine.test.ts"]) {
			const r = spawnSyncNode(["--import", "./tests/setup.ts", "--test", "--test-reporter=tap", `--test-timeout=${childLimitMs}`, file], { ...env, CREW_TEST_NO_PI_GUARD: "1", [path]: `${dir}${process.platform === "win32" ? ";" : ":"}${env[path] ?? ""}` }, childLimitMs + 60_000);
			assert.match(r.stdout, /# pass [1-9]/, `${file}: its tests ran`);
			assert.match(r.stdout, /^# cancelled 0$/m, `${file}: no test was cancelled`);
			assert.equal(r.status, 0, `${file}: ${r.error?.message ?? ""}${r.stdout.slice(-2000)}`);
			t.diagnostic(`${file}: ${/# pass \d+/.exec(r.stdout)?.[0]}`);
		}
		assert.ok(!existsSync(log) || !readFileSync(log, "utf8").includes("auth"), existsSync(log) ? readFileSync(log, "utf8") : "");
	});
});

function spawnSyncNode(args: string[], env: NodeJS.ProcessEnv, timeout = 300_000) {
	return spawnSync(process.execPath, args, { cwd: join(import.meta.dirname, ".."), env, encoding: "utf8", timeout });
}
