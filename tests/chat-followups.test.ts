import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { openReservations, remainingUsd, reservedUsd, spendingLeftUsd, spentSince, withChatSpend } from "../src/budget.ts";
import { askChat } from "../src/chat.ts";
import { appendChat, appendSpent, chatFile, chatsDir, MAX_BYTES, withChatLock } from "../src/chat-store.ts";
import { DEFAULTS } from "../src/config.ts";
import { startPanel } from "../src/panel/server.ts";
import { Store } from "../src/store.ts";
import type { Engine, Job, StepRequest } from "../src/types.ts";
import { tempDir } from "./helpers/temp.ts";

const ID = "j202611100000ab1c";
const NOW = "2026-11-10T12:00:00.000Z";
const BUSY = /a chat is already answering, try again in a minute \(a crashed chat's lock goes stale after about 30 s\)/;

function gitRepo(prefix: string): string {
	const dir = tempDir(prefix);
	execFileSync("git", ["init", "-q"], { cwd: dir });
	return dir;
}

function setup(settings: object = {}) {
	const home = tempDir("crew-chat-lock-");
	const repo = gitRepo("crew-chat-lock-repo-");
	writeFileSync(join(home, "settings.json"), JSON.stringify(settings));
	const store = new Store(home);
	store.save({ id: ID, task: "t", repo, branch: "b", status: "done", round: 1, steps: [], events: [], costTotal: 0, costCap: 5, createdAt: NOW, updatedAt: NOW } as Job);
	const calls: StepRequest[] = [];
	/** An engine whose answer waits for `go()`, so a test can look at the world while a chat runs. */
	let go = () => {};
	let started = () => {};
	const running = new Promise<void>((r) => (started = r));
	const slow: Engine = { async runStep(req) { calls.push(req); started(); await new Promise<void>((r) => (go = r)); return { text: "answer", cost: 0.01 }; } };
	const quick = (cost = 0.01, fail = false): Engine => ({ async runStep(req) { calls.push(req); if (fail) throw new Error("engine down"); return { text: "answer", cost }; } });
	return { home, repo, store, calls, slow, quick, running, go: () => go() };
}
const deps = (s: ReturnType<typeof setup>, engine: Engine) => ({ engine, store: s.store, cfg: DEFAULTS });

describe("one lock for every chat (#303.1)", () => {
	test("a second chat of this process is refused while one answers, and nothing of it runs or is saved; the lock is gone afterwards", async () => {
		const s = setup();
		const first = askChat(deps(s, s.slow), { folder: s.repo }, "one");
		await s.running;
		assert.equal(existsSync(join(chatsDir(s.home), "chat.lock")), true);
		await assert.rejects(askChat(deps(s, s.quick()), { jobId: ID }, "two"), BUSY);
		await assert.rejects(askChat(deps(s, s.quick()), { folder: s.repo }, "three"), BUSY);
		assert.equal(s.calls.length, 1, "only the first chat ran a step");
		assert.deepEqual(s.store.load(ID).events, [], "the refused chat saved no message");
		s.go();
		await first;
		assert.equal(existsSync(join(chatsDir(s.home), "chat.lock")), false);
		await askChat(deps(s, s.quick()), { jobId: ID }, "four");
		assert.equal(s.calls.length, 2);
	});

	test("a chat of a second crew home in the same process takes its own file lock (#305.1)", async () => {
		const a = tempDir("crew-chat-home-a-");
		const b = tempDir("crew-chat-home-b-");
		const seen: boolean[] = [];
		await withChatLock(a, async () => {
			await withChatLock(b, async () => {
				seen.push(existsSync(join(chatsDir(a), "chat.lock")), existsSync(join(chatsDir(b), "chat.lock")));
			});
			assert.equal(existsSync(join(chatsDir(b), "chat.lock")), false, "released with its chat");
		});
		assert.deepEqual(seen, [true, true], "each home's chat holds its own lock file");
		assert.equal(existsSync(join(chatsDir(a), "chat.lock")), false);
		await assert.rejects(withChatLock(a, () => withChatLock(a, async () => undefined)), BUSY, "the same home is still one chat");
	});

	test("a lock another crew process holds and keeps fresh refuses the chat; a stale one (a crash) is taken over", async () => {
		const s = setup();
		mkdirSync(chatsDir(s.home), { recursive: true });
		const lock = join(chatsDir(s.home), "chat.lock");
		writeFileSync(lock, JSON.stringify({ pid: process.ppid, token: "other", startedAt: NOW }));
		await assert.rejects(askChat(deps(s, s.quick()), { jobId: ID }, "q"), BUSY);
		assert.equal(s.calls.length, 0);
		assert.deepEqual(s.store.load(ID).events, []);
		const old = new Date(Date.now() - 120_000);
		utimesSync(lock, old, old);
		await askChat(deps(s, s.quick()), { jobId: ID }, "q");
		assert.equal(s.calls.length, 1);
		assert.equal(existsSync(lock), false);
	});

	test("a chat that fails, or is refused, lets go of the lock", async () => {
		const s = setup();
		await assert.rejects(askChat(deps(s, s.quick()), { folder: "/" }, "q"), /not a folder crew knows/);
		await assert.rejects(askChat(deps(s, s.quick()), { jobId: "j000000000000zzzz" }, "q"), /No job/);
		assert.match(await askChat(deps(s, s.quick(0, true)), { jobId: ID }, "q"), /crew could not answer: engine down/);
		await askChat(deps(s, s.quick()), { jobId: ID }, "q");
		assert.equal(existsSync(join(chatsDir(s.home), "chat.lock")), false);
	});
});

describe("one write path for a message and a spent line (#303.2)", () => {
	test("a spent line that fills the file cuts it like a message does, and no cost is lost", () => {
		const home = tempDir("crew-chat-write-");
		const folder = "/work/app";
		let cost = 0;
		for (let i = 0; (statSync(chatFile(home, folder), { throwIfNoEntry: false })?.size ?? 0) < MAX_BYTES - 400; i++) {
			appendChat(home, folder, { from: "crew", text: "x".repeat(60), cost: 0.01 });
			cost += 0.01;
		}
		for (let i = 0; i < 12; i++) { // 12 spent lines push the file past MAX_BYTES: the cut is made by a spent write
			appendSpent(home, folder, 0.02);
			cost += 0.02;
		}
		assert.ok(statSync(chatFile(home, folder)).size <= MAX_BYTES, `size ${statSync(chatFile(home, folder)).size}`);
		assert.ok(readFileSync(chatFile(home, folder), "utf8").includes('"kind":"spent"'));
		assert.ok(Math.abs(spentSince(withChatSpend(home, [])) - cost) < 1e-9, `${spentSince(withChatSpend(home, []))} vs ${cost}`);
	});

	test("a cost of 0 writes nothing", () => {
		const home = tempDir("crew-chat-write0-");
		appendSpent(home, "/work/app", 0);
		assert.equal(existsSync(chatFile(home, "/work/app")), false);
	});
});

describe("a chat reserves chatBudget against the cap while it runs (#303.3)", () => {
	test("other steps see it while the chat runs, and it is gone after the answer, a failed step and an unsaved answer", async () => {
		const s = setup({ spendCapUsd: 1, spendWindow: "total", chatBudget: 0.25 });
		const other = { id: "j202611100000cd2e", costCap: 5, costTotal: 0 } as Job;
		assert.equal(remainingUsd(other, s.store), 1);
		const run = askChat(deps(s, s.slow), { folder: s.repo }, "q");
		await s.running;
		assert.deepEqual(openReservations(s.home).map((r) => [r.job, r.usd, r.pid]), [["chat", 0.25, process.pid]]);
		assert.equal(reservedUsd(s.home, other.id), 0.25);
		assert.equal(remainingUsd(other, s.store), 0.75, "a job step starts with the chat's budget held back");
		assert.equal(spendingLeftUsd(s.store), 0.75);
		s.go();
		await run;
		assert.deepEqual(openReservations(s.home), []);
		assert.match(await askChat(deps(s, s.quick(0, true)), { folder: s.repo }, "q"), /could not answer/);
		assert.deepEqual(openReservations(s.home), [], "released after a failed step");
		const engine: Engine = { async runStep() { writeFileSync(join(s.store.dir, `${ID}.lock`), JSON.stringify({ pid: process.ppid, token: "other" })); return { text: "a", cost: 0.1 }; } };
		assert.match(await askChat(deps(s, engine), { jobId: ID }, "q"), /not saved in the thread/);
		assert.deepEqual(openReservations(s.home), [], "released after an answer that stayed out of the thread");
	});

	test("a chat that does not fit in what other steps left is refused and reserves nothing; with no cap nothing is reserved", async () => {
		const s = setup({ spendCapUsd: 1, spendWindow: "total", chatBudget: 0.25 });
		writeFileSync(join(s.home, "spend-reservations.json"), JSON.stringify([{ job: "j202611100000cd2e", step: "s", usd: 0.9, at: new Date().toISOString(), pid: process.pid }]));
		await assert.rejects(askChat(deps(s, s.quick()), { jobId: ID }, "q"), /no chat: .*\$0\.10 is left/);
		assert.deepEqual(openReservations(s.home).map((r) => r.job), ["j202611100000cd2e"]);
		assert.equal(s.calls.length, 0);
		const free = setup({ chatBudget: 0.25 });
		const run = askChat(deps(free, free.slow), { folder: free.repo }, "q");
		await free.running;
		assert.equal(existsSync(join(free.home, "spend-reservations.json")), false);
		free.go();
		await run;
	});
});

describe("the panel refuses a folder before it starts the run (#303.4)", () => {
	const started: { close: () => Promise<void> }[] = [];
	after(async () => {
		for (const p of started) await p.close();
	});

	async function boot(settings: object) {
		const home = tempDir("chat-folder-panel-");
		for (const d of ["jobs", "improve", "panel/runs"]) mkdirSync(join(home, d), { recursive: true });
		writeFileSync(join(home, "settings.json"), JSON.stringify(settings));
		const cli = join(home, "fake.js");
		writeFileSync(cli, "console.log('ok');");
		const p = await startPanel({ home, port: 0, piDir: join(home, "pi"), cli, piRepo: join(home, "nopi"), exec: async () => ({ code: 1, out: "" }), browseRoot: home });
		started.push(p);
		const base = `http://127.0.0.1:${(p.server.address() as AddressInfo).port}`;
		const post = (repo: string) => fetch(`${base}/api/actions`, { method: "POST", headers: { "content-type": "application/json", "x-panel-token": p.token }, body: JSON.stringify({ action: "chat", profile: "crew", repo, message: "q" }) });
		const list = async () => (await (await fetch(`${base}/api/runs`, { headers: { "x-panel-token": p.token } })).json()) as { endedAt?: string }[];
		const runs = async () => (await list()).length;
		/** The fake cli exits at once: wait until the run has ended, so no child outlives the test. */
		const ended = async () => {
			for (let i = 0; i < 100 && (await list()).some((r) => !r.endedAt); i++) await new Promise((r) => setTimeout(r, 50));
		};
		return { post, runs, ended };
	}

	test("a folder crew does not know, and a known folder that is not a repo's top folder: 400 with the reason, and no run", async () => {
		const stranger = gitRepo("chat-folder-stranger-");
		const top = gitRepo("chat-folder-top-");
		const sub = join(top, "src");
		mkdirSync(sub);
		const { post, runs, ended } = await boot({ repos: { [sub]: {}, [top]: {} } });
		const unknown = await post(stranger);
		assert.equal(unknown.status, 400);
		assert.match(((await unknown.json()) as { error: string }).error, /is not a folder crew knows/);
		const notTop = await post(sub);
		assert.equal(notTop.status, 400);
		assert.match(((await notTop.json()) as { error: string }).error, /not the top folder of a git repo/);
		assert.equal(await runs(), 0, "no run was started");
		assert.equal((await post(top)).status, 202);
		assert.equal(await runs(), 1);
		await ended();
	});
});
