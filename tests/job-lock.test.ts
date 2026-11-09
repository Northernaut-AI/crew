import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { deleteJob } from "../src/cli.ts";
import { Crew } from "../src/flow.ts";
import { lockHolder, requestStop, withJobLock } from "../src/job-lock.ts";
import { actionsFor, stalled } from "../src/panel/ui/render.js";
import { Store } from "../src/store.ts";
import type { Actions, Engine, Job } from "../src/types.ts";

const children: ChildProcess[] = [];
after(() => children.forEach((c) => c.kill("SIGKILL")));

const job = (id: string, status: Job["status"]): Job => ({ id, task: "t", repo: "/r", branch: "crew/x", status, round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
/** A lock another process holds; `ageMs`: how long since it last touched it. */
const lockAs = (dir: string, id: string, ageMs = 0) => {
	const file = join(dir, `${id}.lock`);
	writeFileSync(file, JSON.stringify({ token: "other", pid: 4242 }));
	const t = new Date(Date.now() - ageMs);
	utimesSync(file, t, t);
};
const until = async (ok: () => boolean, ms = 20_000) => {
	const end = Date.now() + ms;
	while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
	assert.ok(ok(), "timed out");
};

/**
 * Another crew process, as a board pass would be: it starts `n` jobs at once. Each planner step waits until it is
 * aborted; the process writes `aborted-<job>` then, and `ended-<job>` when crew.start returns.
 */
function otherCrew(home: string, n: number): void {
	const src = (f: string) => JSON.stringify(new URL(`../src/${f}`, import.meta.url).href);
	const file = join(mkdtempSync(join(tmpdir(), "crew-other-")), "other.mjs");
	writeFileSync(file, `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const { Crew } = await import(${src("flow.ts")});
const { Store } = await import(${src("store.ts")});
const { DEFAULTS } = await import(${src("config.ts")});
const home = ${JSON.stringify(home)};
const branches = {};
const actions = { prepareBranch: async (r, b) => { branches[r] = b; }, head: async (r) => ({ branch: branches[r], sha: "base" }), uncommitted: async () => [] };
const engine = { runStep: (req) => new Promise((_res, rej) => req.signal.addEventListener("abort", () => {
	writeFileSync(join(home, "aborted-" + req.sessionId.split("-")[0]), "");
	rej(req.signal.reason);
})) };
const crew = new Crew(new Store(home), engine, actions, () => DEFAULTS);
for (let i = 0; i < ${n}; i++) crew.start("task " + i, "/repo" + i).then((j) => writeFileSync(join(home, "ended-" + j.id), j.status));
setInterval(() => {}, 1000);
`);
	const c = spawn(process.execPath, [file], { stdio: ["ignore", "ignore", "inherit"] });
	children.push(c);
}

describe("one process per job (#44, #55, #75)", () => {
	test("a lock another process keeps fresh is refused; a stale one is taken over and freed; nested calls share it", async () => {
		const dir = mkdtempSync(join(tmpdir(), "crew-lock-"));
		lockAs(dir, "j1");
		assert.equal(lockHolder(dir, "j1"), 4242);
		await assert.rejects(withJobLock(dir, "j1", async () => "ran"), /being run by another crew process \(pid 4242\)/);
		lockAs(dir, "j1", 60_000); // a crash, Ctrl-C or reboot: nobody touched it for a minute
		assert.equal(lockHolder(dir, "j1"), undefined);
		assert.equal(await withJobLock(dir, "j1", () => withJobLock(dir, "j1", async () => "nested")), "nested");
		assert.equal(existsSync(join(dir, "j1.lock")), false);
	});

	test("review: a stale lock is taken over one process at a time (a takeover marker), so two takers never both hold it", async () => {
		const dir = mkdtempSync(join(tmpdir(), "crew-lock-"));
		lockAs(dir, "j1", 60_000);
		const marker = join(dir, "j1.lock.takeover");
		writeFileSync(marker, "other"); // another process is taking it over right now
		await assert.rejects(withJobLock(dir, "j1", async () => "ran"), /could not take its lock/);
		assert.equal(JSON.parse(readFileSync(join(dir, "j1.lock"), "utf8")).token, "other", "the lock it is taking over stays");
		const old = new Date(Date.now() - 5_000);
		utimesSync(marker, old, old); // that process died mid-takeover
		assert.equal(await withJobLock(dir, "j1", async () => "ran"), "ran");
		assert.equal(existsSync(marker), false, "no marker left");

		// Eight processes take over one stale lock at once: one holder at a time, every one runs.
		lockAs(dir, "j2", 60_000);
		const src = JSON.stringify(new URL("../src/lock-wait.ts", import.meta.url).href);
		const script = join(dir, "taker.mjs");
		writeFileSync(script, `import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withWaitedLock } from ${src};
const dir = ${JSON.stringify(dir)};
while (!existsSync(join(dir, "go"))) await new Promise((r) => setTimeout(r, 1));
await withWaitedLock(dir, "j2", "j2", async () => {
	writeFileSync(join(dir, "owner"), String(process.pid));
	await new Promise((r) => setTimeout(r, 30));
	appendFileSync(join(dir, "ran"), readFileSync(join(dir, "owner"), "utf8") === String(process.pid) ? "ok\\n" : "overlap\\n");
}, { pollMs: 5 });
`);
		const takers = Array.from({ length: 8 }, () => spawn(process.execPath, [script], { stdio: ["ignore", "ignore", "inherit"] }));
		children.push(...takers);
		const ended = Promise.all(takers.map((c) => new Promise((r) => (c.exitCode === null ? c.on("exit", r) : r(c.exitCode)))));
		await new Promise((r) => setTimeout(r, 300));
		writeFileSync(join(dir, "go"), "");
		await ended;
		assert.deepEqual(readFileSync(join(dir, "ran"), "utf8").split("\n").filter(Boolean), Array(8).fill("ok"));
	});

	test("a lock is released only if it is still ours", async () => {
		const dir = mkdtempSync(join(tmpdir(), "crew-lock-"));
		await withJobLock(dir, "j1", async () => lockAs(dir, "j1")); // another process took it over meanwhile
		assert.equal(JSON.parse(readFileSync(join(dir, "j1.lock"), "utf8")).token, "other");
	});

	test("reject asks the process that runs the job to stop it: only that job's step stops, and it ends cancelled", async () => {
		const home = mkdtempSync(join(tmpdir(), "crew-lock-"));
		const store = new Store(home);
		otherCrew(home, 2); // a board pass: two jobs in one process
		await until(() => store.list().length === 2 && store.list().every((j) => j.steps.length === 1 && lockHolder(store.dir, j.id) !== undefined));
		const [a, b] = store.list();
		const rejected = await new Crew(store, {} as Engine, {} as Actions).reject(a.id);
		assert.equal(rejected.status, "cancelled");
		await until(() => existsSync(join(home, `ended-${a.id}`)));
		assert.equal(store.load(a.id).status, "cancelled", "the other process's last save did not undo the reject");
		assert.equal(existsSync(join(home, `aborted-${a.id}`)), true);
		assert.equal(existsSync(join(home, `aborted-${b.id}`)), false, "the other job of that process goes on");
		assert.ok(lockHolder(store.dir, b.id), "and still holds its lock");
		assert.deepEqual(readdirSync(store.dir).filter((f) => f.endsWith(".cancel")), [], "no request is left to stop a later run");
	});

	test("a process that does not let go in time: reject says so, and leaves the request for it", async () => {
		const dir = mkdtempSync(join(tmpdir(), "crew-lock-"));
		lockAs(dir, "j1");
		assert.equal(await requestStop(dir, "j1", 300), false);
		assert.equal(existsSync(join(dir, "j1.cancel")), true);
	});

	test("the panel calls a job another process runs running, not stuck, and offers Reject, not Resume", () => {
		const running = { ...job("j1", "working"), runner: 4242 };
		assert.equal(stalled(running), false);
		assert.ok(actionsFor(running).includes("reject"));
		assert.ok(!actionsFor(running).includes("resume"));
		assert.equal(stalled(job("j2", "working")), true, "no panel run and no fresh lock: stuck");
	});

	test("crew delete holds the job's lock while it deletes, and an id that is a path writes no lock outside (#79)", async () => {
		const store = new Store(mkdtempSync(join(tmpdir(), "crew-lock-")));
		const id = "j202601010000dele";
		store.save({ ...job(id, "failed"), baseRepo: "/b", repo: "/b/wt" });
		let heldDuring = false;
		await deleteJob(store, { removeWorktree: async () => void (heldDuring = existsSync(join(store.dir, `${id}.lock`))) }, id);
		assert.equal(heldDuring, true, "a resume or approve starting now is refused");
		assert.equal(existsSync(join(store.dir, `${id}.lock`)), false, "released after");
		await assert.rejects(deleteJob(store, { removeWorktree: async () => {} }, "../x"), /No job/);
		assert.equal(existsSync(join(store.dir, "..", "x.lock")), false);
	});

	test("crew delete refuses a job another process runs", async () => {
		const store = new Store(mkdtempSync(join(tmpdir(), "crew-lock-")));
		store.save(job("j202601010000dele", "failed"));
		lockAs(store.dir, "j202601010000dele");
		await assert.rejects(deleteJob(store, { removeWorktree: async () => {} }, "j202601010000dele"), /being run by another crew process/);
		assert.equal(store.load("j202601010000dele").status, "failed");
	});
});
