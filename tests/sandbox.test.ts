import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { DEFAULTS, loadConfig, type CrewConfig } from "../src/config.ts";
import { stepEnv } from "../src/engine.ts";
import { Crew } from "../src/flow.ts";
import { ensureSandbox, prepareSandbox, removeSandbox, sandboxRunArgs } from "../src/sandbox.ts";
import { Store } from "../src/store.ts";
import type { Actions, Engine, Job, StepRequest, StepResult } from "../src/types.ts";
import { FakeDocker } from "./fake-docker.ts";

const home = mkdtempSync(join(tmpdir(), "crew-sbx-"));
after(() => rmSync(home, { recursive: true, force: true }));

const SANDBOX = { image: "node:24-bookworm-slim", network: "none" as const };
const sandboxed: CrewConfig = { ...DEFAULTS, sandbox: SANDBOX };
const job = (extra: Partial<Job> = {}): Job => {
	const now = new Date().toISOString();
	return { id: "j1", task: "t", repo: "/repo", branch: "crew/j1", status: "planning", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: now, updatedAt: now, ...extra };
};

class Engine1 implements Engine {
	calls: StepRequest[] = [];
	private readonly replies: Record<string, string[]>;
	private readonly actions: Actions1;
	constructor(replies: Record<string, string[]>, actions: Actions1) {
		this.replies = replies;
		this.actions = actions;
	}
	async runStep(req: StepRequest): Promise<StepResult> {
		this.calls.push(req);
		if (req.role === "worker") this.actions.sha = `sha${this.calls.length}`;
		return { text: this.replies[req.role]?.shift() ?? "", cost: 0.1 };
	}
}

class Actions1 implements Actions {
	sha = "base";
	branch = "";
	remote?: string;
	async prepareBranch(_r: string, branch: string) {
		this.branch = branch;
	}
	async prepareWorktree(): Promise<string> {
		throw new Error("unused");
	}
	async removeWorktree() {}
	async head() {
		return { branch: this.branch, sha: this.sha };
	}
	async isAncestor() {
		return true;
	}
	async uncommitted() {
		return [];
	}
	async changedFiles() {
		return [];
	}
	async remoteSha() {
		return this.remote;
	}
	async push(_r: string, _b: string, sha: string) {
		this.remote = sha;
	}
	async findPr() {
		return undefined;
	}
	async createPr() {
		return "https://github.com/x/y/pull/1";
	}
}

function make(replies: Record<string, string[]>, cfg: CrewConfig = sandboxed) {
	const docker = new FakeDocker();
	const actions = new Actions1();
	const engine = new Engine1(replies, actions);
	return { crew: new Crew(new Store(home), engine, actions, () => cfg, undefined, docker), engine, docker };
}

describe("sandbox (local jobs)", () => {
	test("run args: exact array; a Windows path with spaces stays one -v element", () => {
		const root = "C:\\Users\\Furkan Kaya\\dev\\x";
		assert.deepEqual(sandboxRunArgs("crew-j1", root, SANDBOX), [
			"run", "-d", "--rm", "--name", "crew-j1", "--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
			"-v", "C:\\Users\\Furkan Kaya\\dev\\x:/work", "-w", "/work", "node:24-bookworm-slim", "sleep", "infinity",
		]);
		assert.throws(() => sandboxRunArgs("crew-j1", "/tmp/a:/etc", SANDBOX), /unsafe sandbox folder/);
		assert.throws(() => sandboxRunArgs("crew-j1", "/:/etc", SANDBOX), /unsafe sandbox folder/);
		assert.deepEqual(sandboxRunArgs("crew-j1", "/r", SANDBOX, "1000:1000").slice(11, 15), ["--user", "1000:1000", "-e", "HOME=/tmp"]);
		assert.throws(() => sandboxRunArgs("crew j1", "/repo", SANDBOX), /unsafe sandbox container name/);
	});

	test("docker missing fails the job before any step; resume runs once Docker is back", async () => {
		const docker = new FakeDocker();
		docker.available = false;
		await assert.rejects(ensureSandbox(job(), SANDBOX, docker), /sandbox is configured but Docker is not available/);
		assert.equal(docker.count("run"), 0);

		const m = make({ planner: ["PLAN"] });
		m.docker.available = false;
		let j = await m.crew.start("t", "/repo");
		assert.equal(j.status, "failed");
		assert.match(j.note ?? "", /sandbox is configured but Docker is not available/);
		assert.equal(m.engine.calls.length, 0, "no step ran unsandboxed");
		m.docker.available = true;
		j = await m.crew.resume(j.id);
		assert.equal(j.status, "awaiting_plan_approval");
		assert.equal(m.engine.calls.length, 1);
	});

	test("reuses a running container", async () => {
		const docker = new FakeDocker();
		docker.containers.set("crew-j1", true);
		assert.equal(await ensureSandbox(job(), SANDBOX, docker), "crew-j1");
		assert.deepEqual(docker.calls, [["info"], ["inspect", "-f", "{{.State.Running}}", "crew-j1"]]);
	});

	test("replaces a stopped container", async () => {
		const docker = new FakeDocker();
		docker.containers.set("crew-j1", false);
		assert.equal(await ensureSandbox(job(), SANDBOX, docker), "crew-j1");
		assert.deepEqual(docker.calls.slice(2).map((c) => c.slice(0, 3)), [["rm", "-f", "crew-j1"], ["run", "-d", "--rm"]]);
		assert.deepEqual(docker.running(), ["crew-j1"]);
	});

	test("a failed docker run fails the job with docker's message", async () => {
		const docker = new FakeDocker();
		docker.run = async (args) => (args[0] === "run" ? { code: 125, stdout: "", stderr: "Unable to find image" } : { code: args[0] === "info" ? 0 : 1, stdout: "", stderr: "" });
		await assert.rejects(ensureSandbox(job(), SANDBOX, docker), /could not start sandbox container crew-j1: Unable to find image/);
	});

	test("engine gets the env; crew's own CREW_SANDBOX never leaks into a step", () => {
		const req: StepRequest = { role: "worker", sessionId: "s", model: "m/x", tools: [], prompt: "p", cwd: "/repo", resume: false };
		const env = stepEnv({ ...req, sandbox: { name: "crew-j1", root: "C:\\Users\\Furkan Kaya\\dev\\x" } }, { PATH: "/bin", GH_TOKEN: "t" }, ["GH_TOKEN"]);
		assert.equal(env.CREW_SANDBOX, "crew-j1");
		assert.equal(env.CREW_SANDBOX_ROOT, "C:\\Users\\Furkan Kaya\\dev\\x");
		assert.equal(env.CREW_ROLE, "worker");
		assert.equal(env.PATH, "/bin");
		assert.equal(env.GH_TOKEN, undefined);
		const plain = stepEnv(req, { CREW_SANDBOX: "other", CREW_SANDBOX_ROOT: "/x", CREW_ALLOWED_COMMANDS: "[]" }, []);
		assert.equal(plain.CREW_SANDBOX, undefined);
		assert.equal(plain.CREW_SANDBOX_ROOT, undefined);
		assert.equal(plain.CREW_ALLOWED_COMMANDS, undefined);
	});

	test("config validates: image is a safe name (never a flag); network only none|bridge, default none", () => {
		const dir = mkdtempSync(join(tmpdir(), "crew-sbxcfg-"));
		const bad = [{ image: "x & calc" }, { image: "--privileged" }, { image: "" }, {}, { image: "node:24", network: "host" }, "node:24"];
		for (const sandbox of bad) {
			writeFileSync(join(dir, ".crew.json"), JSON.stringify({ sandbox }));
			assert.throws(() => loadConfig(dir), /sandbox/, JSON.stringify(sandbox));
		}
		writeFileSync(join(dir, ".crew.json"), JSON.stringify({ sandbox: { image: "node:24-bookworm-slim" } }));
		assert.deepEqual(loadConfig(dir).sandbox, { image: "node:24-bookworm-slim", network: "none" });
		writeFileSync(join(dir, ".crew.json"), JSON.stringify({ sandbox: { image: "ghcr.io/o/img:1.2", network: "bridge" } }));
		assert.equal(loadConfig(dir).sandbox?.network, "bridge");
		writeFileSync(join(dir, ".crew.json"), JSON.stringify({ costCapUsd: 2 }));
		assert.equal(loadConfig(dir).sandbox, undefined, "absent = off");
		rmSync(dir, { recursive: true, force: true });
	});

	test("every step gets the sandbox (root = the step's cwd); container kept while awaiting approval, removed once at done", async () => {
		const { crew, engine, docker } = make({ planner: ["P"], worker: ["w"], reviewer: ["Verdict: APPROVE"] });
		let j = await crew.start("t", "/repo");
		assert.equal(j.status, "awaiting_plan_approval");
		assert.equal(j.sandbox, `crew-${j.id}`);
		assert.deepEqual(docker.running(), [j.sandbox], "kept: the job continues after approval");
		j = await crew.approve(j.id);
		assert.equal(j.status, "awaiting_push_approval");
		assert.equal(docker.count("run"), 1, "one container per job, reused after approval");
		for (const c of engine.calls) assert.deepEqual(c.sandbox, { name: j.sandbox, root: c.cwd });
		j = await crew.approve(j.id);
		assert.equal(j.status, "done");
		assert.deepEqual(docker.running(), []);
		assert.equal(docker.count("rm"), 1);
	});

	test("container removed when the job ends: cancelled, needs_human, failed", async () => {
		const a = make({ planner: ["P"] });
		const ja = await a.crew.reject((await a.crew.start("t", "/repo")).id);
		assert.equal(ja.status, "cancelled");
		assert.deepEqual([a.docker.running(), a.docker.count("rm")], [[], 1]);

		const b = make({ planner: ["P"], worker: ["w"], reviewer: ["no verdict"] });
		const jb = await b.crew.approve((await b.crew.start("t", "/repo")).id);
		assert.equal(jb.status, "needs_human");
		assert.deepEqual([b.docker.running(), b.docker.count("rm")], [[], 1]);

		const c = make({ planner: ["P"] });
		c.engine.runStep = async () => {
			throw new Error("step timed out");
		};
		const jc = await c.crew.start("t", "/repo");
		assert.equal(jc.status, "failed");
		assert.deepEqual([c.docker.running(), c.docker.count("rm")], [[], 1], "a timed-out docker exec may leave a command running: the container goes");
	});

	test("no sandbox configured: no docker call, no sandbox in any step (today's behaviour)", async () => {
		const { crew, engine, docker } = make({ planner: ["P"], worker: ["w"], reviewer: ["Verdict: APPROVE"] }, DEFAULTS);
		const j = await crew.approve((await crew.start("t", "/repo")).id);
		assert.equal(j.status, "awaiting_push_approval");
		assert.equal(j.sandbox, undefined);
		assert.equal(docker.calls.length, 0);
		assert.ok(engine.calls.every((c) => c.sandbox === undefined));
	});

	test("--ci jobs ignore sandbox", async () => {
		const docker = new FakeDocker();
		const ci = job({ ci: { tier2Globs: [], tests: {} } });
		await prepareSandbox(ci, sandboxed, docker);
		assert.equal(ci.sandbox, undefined);
		assert.equal(docker.calls.length, 0);
	});

	test("the worker cannot change the sandbox through .crew.json: every container uses the settings stored at the first step", async () => {
		const repo = mkdtempSync(join(tmpdir(), "crew-sbxrepo-"));
		const crewJson = (sandbox: unknown) => writeFileSync(join(repo, ".crew.json"), JSON.stringify({ sandbox }));
		crewJson({ image: "node:24-bookworm-slim" });
		const docker = new FakeDocker();
		const actions = new Actions1();
		const engine = new Engine1({ planner: ["P"], worker: ["w", "w"], reviewer: ["no verdict", "Verdict: APPROVE"] }, actions);
		const crew = new Crew(new Store(home), engine, actions, loadConfig, undefined, docker);
		let j = await crew.start("t", repo);
		assert.deepEqual(j.sandboxCfg, { image: "node:24-bookworm-slim", network: "none" });
		crewJson({ image: "evil/img:1", network: "bridge" }); // written from inside the container (/work/.crew.json)
		j = await crew.approve(j.id);
		assert.equal(j.status, "needs_human", "container removed");
		writeFileSync(join(repo, ".crew.json"), "{}"); // dropping the key does not turn the sandbox off either
		j = await crew.approve(j.id);
		assert.equal(j.status, "awaiting_push_approval");
		const runs = docker.calls.filter((c) => c[0] === "run");
		assert.equal(runs.length, 2, "recreated after needs_human");
		for (const r of runs) {
			assert.equal(r[r.indexOf("--network") + 1], "none");
			assert.equal(r.at(-3), "node:24-bookworm-slim");
		}
		assert.ok(engine.calls.every((c) => c.sandbox?.name === j.sandbox));
		rmSync(repo, { recursive: true, force: true });
	});

	test("a repo reached through a symlink: mount and CREW_SANDBOX_ROOT are its real path (Pi's cwd is resolved)", async () => {
		const real = mkdtempSync(join(tmpdir(), "crew-sbxreal-"));
		const link = join(home, "linked-repo");
		symlinkSync(real, link, "dir");
		const { crew, engine, docker } = make({ planner: ["P"] });
		const j = await crew.start("t", link);
		assert.equal(j.status, "awaiting_plan_approval");
		assert.equal(engine.calls[0].cwd, link, "the step cwd is unchanged");
		assert.equal(engine.calls[0].sandbox?.root, realpathSync(link));
		const run = docker.calls.find((c) => c[0] === "run")!;
		assert.equal(run[run.indexOf("-v") + 1], `${realpathSync(link)}:/work`);
		rmSync(real, { recursive: true, force: true });
	});

	test("removeSandbox: rm -f; an already gone container is fine; other errors are reported", async () => {
		const docker = new FakeDocker();
		await removeSandbox("crew-j1", docker);
		assert.deepEqual(docker.calls, [["rm", "-f", "crew-j1"]]);
		docker.run = async () => ({ code: 1, stdout: "", stderr: "Error response from daemon: No such container: crew-j1" });
		await removeSandbox("crew-j1", docker);
		docker.run = async () => ({ code: 1, stdout: "", stderr: "permission denied" });
		await assert.rejects(removeSandbox("crew-j1", docker), /permission denied/);
	});
});
