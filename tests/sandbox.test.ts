import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { DEFAULTS, loadConfig, type CrewConfig } from "../src/config.ts";
import { stepEnv } from "../src/engine.ts";
import { GitActions, gitIn, noFsmonitorEnv } from "../src/actions.ts";
import { pinConfig } from "../src/git-guard.ts";
import { Crew } from "../src/flow.ts";
import { ensureSandbox, gitMount, isGitDirName, nestedGitDirs, prepareSandbox, removeSandbox, sandboxRoot, sandboxRunArgs, testRunnerFor } from "../src/sandbox.ts";
import { Store } from "../src/store.ts";
import type { Actions, Engine, Job, StepRequest, StepResult } from "../src/types.ts";
import { FakeDocker } from "./fake-docker.ts";
import { PLAN6 } from "./fake-crew.ts";

// Real path: on macOS tmpdir() is under /var, a link to /private/var, and sandboxRoot resolves links (#31).
const home = realpathSync(mkdtempSync(join(tmpdir(), "crew-sbx-")));
writeFileSync(join(home, "settings.json"), JSON.stringify({ autoAnswer: false })); // these tests are about the person's path: the layers before a person (#208, #179) are off here, and have their own tests (tests/layers.test.ts)
after(() => rmSync(home, { recursive: true, force: true }));
/** A checkout's top folder (gitMount only checks that `.git` is there). */
const checkout = (dir: string) => (mkdirSync(join(dir, ".git"), { recursive: true }), dir);
const REPO = checkout(join(home, "repo"));

const SANDBOX = { image: "node:24-bookworm-slim", network: "none" as const };
const sandboxed: CrewConfig = { ...DEFAULTS, sandbox: SANDBOX };
const job = (extra: Partial<Job> = {}): Job => {
	const now = new Date().toISOString();
	return { id: "j1", task: "t", repo: REPO, branch: "crew/j1", status: "planning", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: now, updatedAt: now, ...extra };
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
		// Sandboxed: .git is read-only in the container, so the worker leaves changes and crew commits them.
		if (req.role === "worker") req.sandbox ? (this.actions.dirty = true) : (this.actions.sha = `sha${this.calls.length}`);
		return { text: this.replies[req.role]?.shift() ?? "", cost: 0.1 };
	}
}

class Actions1 implements Actions {
	sha = "base";
	dirty = false;
	commits: string[] = [];
	async commitAll(_r: string, message: string) {
		if (!this.dirty) return false;
		this.commits.push(message);
		this.sha = `c${this.commits.length}`;
		this.dirty = false;
		return true;
	}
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
	async findIssue() {
		return undefined;
	}
	async createIssue() {
		return "https://github.com/x/y/issues/1";
	}
}

function make(replies: Record<string, string[]>, cfg: CrewConfig = sandboxed, configFor: (repo: string) => CrewConfig = () => cfg) {
	const docker = new FakeDocker();
	const actions = new Actions1();
	const engine = new Engine1(replies, actions);
	return { crew: new Crew(new Store(home), engine, actions, configFor, undefined, docker), engine, docker, actions };
}

const git = (cwd: string, ...args: string[]) => {
	const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	return r.stdout.trim();
};
const SAFE_DIR = ["-e", "GIT_CONFIG_COUNT=1", "-e", "GIT_CONFIG_KEY_0=safe.directory", "-e", "GIT_CONFIG_VALUE_0=*"];

describe("sandbox (local jobs)", () => {
	test("run args: exact array; a Windows path with spaces stays one -v element", () => {
		const root = "C:\\Users\\Furkan Kaya\\dev\\x";
		const head = ["run", "-d", "--rm", "--name", "crew-j1", "--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", ...SAFE_DIR];
		const tail = ["-w", "/work", "node:24-bookworm-slim", "sleep", "infinity"];
		assert.deepEqual(sandboxRunArgs("crew-j1", root, SANDBOX), [...head, "-v", "C:\\Users\\Furkan Kaya\\dev\\x:/work", ...tail]);
		// Windows temp folders use 8.3 short names when the user name has a space (os.tmpdir(): C:\Users\FURKAN~1\...).
		assert.equal(sandboxRunArgs("crew-j1", "C:\\Users\\FURKAN~1\\AppData\\Local\\Temp\\t", SANDBOX).includes("C:\\Users\\FURKAN~1\\AppData\\Local\\Temp\\t:/work"), true);
		assert.throws(() => sandboxRunArgs("crew-j1", "/tmp/a:/etc", SANDBOX), /unsafe sandbox folder/);
		assert.throws(() => sandboxRunArgs("crew-j1", "/:/etc", SANDBOX), /unsafe sandbox folder/);
		assert.deepEqual(sandboxRunArgs("crew-j1", "/r", SANDBOX, undefined, "1000:1000").slice(11, 15), ["--user", "1000:1000", "-e", "HOME=/tmp"]);
		assert.throws(() => sandboxRunArgs("crew j1", "/repo", SANDBOX), /unsafe sandbox container name/);
	});

	test("run args: .git read-only; a plain checkout mounts its .git folder over /work/.git", () => {
		const head = ["run", "-d", "--rm", "--name", "crew-j1", "--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", ...SAFE_DIR];
		const tail = ["-w", "/work", "node:24-bookworm-slim", "sleep", "infinity"];
		assert.deepEqual(sandboxRunArgs("crew-j1", "/home/f/dev/x", SANDBOX, { kind: "dir" }), [...head, "-v", "/home/f/dev/x:/work", "-v", "/home/f/dev/x/.git:/work/.git:ro", ...tail]);
		assert.deepEqual(sandboxRunArgs("crew-j1", "C:\\Users\\Furkan Kaya\\dev\\x", SANDBOX, { kind: "dir" }), [
			...head, "-v", "C:\\Users\\Furkan Kaya\\dev\\x:/work", "-v", "C:\\Users\\Furkan Kaya\\dev\\x\\.git:/work/.git:ro", ...tail,
		]);
	});

	test("run args: a worktree (crew board) mounts the shared git folder read-only at /repo.git, and its .git file read-only", () => {
		const root = "C:\\Users\\Furkan Kaya\\.crew\\worktrees\\crew-j1";
		const git = { kind: "worktree" as const, commonDir: "C:/Users/Furkan Kaya/dev/x/.git", worktreeName: "crew-j1" };
		assert.deepEqual(sandboxRunArgs("crew-j1", root, SANDBOX, git), [
			"run", "-d", "--rm", "--name", "crew-j1", "--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", ...SAFE_DIR,
			"-v", `${root}:/work`, "-v", `${root}\\.git:/work/.git:ro`,
			"-v", "C:/Users/Furkan Kaya/dev/x/.git:/repo.git:ro", "-e", "GIT_DIR=/repo.git/worktrees/crew-j1", "-e", "GIT_WORK_TREE=/work",
			"-w", "/work", "node:24-bookworm-slim", "sleep", "infinity",
		]);
		assert.throws(() => sandboxRunArgs("crew-j1", "/r", SANDBOX, { ...git, commonDir: "/x:/etc" }), /unsafe sandbox folder/);
		assert.throws(() => sandboxRunArgs("crew-j1", "/r", SANDBOX, { ...git, worktreeName: "../x" }), /unsafe worktree name/);
	});

	test("gitMount and ensureSandbox detect a plain checkout, a worktree, and no git", async () => {
		const base = realpathSync.native(mkdtempSync(join(tmpdir(), "crew sbxgit-"))); // .native: git prints long names, not 8.3 (FURKAN~1)
		const repo = join(base, "repo");
		git(base, "init", "-q", "-b", "main", repo);
		git(repo, "commit", "-q", "--allow-empty", "-m", "x");
		const wt = join(base, "wt dir");
		git(repo, "worktree", "add", "-q", "-b", "crew/j1", wt);
		assert.deepEqual(await gitMount(repo), { kind: "dir" });
		assert.deepEqual(await gitMount(wt), { kind: "worktree", commonDir: join(repo, ".git"), worktreeName: "wt-dir" });
		await assert.rejects(gitMount(base), /sandbox needs the repository's top folder \(.* has no \.git\)/);
		mkdirSync(join(repo, "pkg"));
		await assert.rejects(gitMount(join(repo, "pkg")), /sandbox needs the repository's top folder/, "a subfolder of a repo");
		const docker = new FakeDocker();
		await ensureSandbox({ id: "wt1", repo: wt }, SANDBOX, docker);
		const run = docker.calls.find((c) => c[0] === "run")!;
		assert.ok(run.includes(`${join(repo, ".git")}:/repo.git:ro`), run.join(" "));
		assert.ok(run.includes("GIT_DIR=/repo.git/worktrees/wt-dir"));
		await ensureSandbox({ id: "d1", repo }, SANDBOX, docker);
		assert.ok(docker.calls.at(-1)!.includes(`${join(repo, ".git")}:/work/.git:ro`));
		rmSync(base, { recursive: true, force: true });
	});

	test("a worktree reached through a linked folder mounts the real git folder, also when git names it through the link (#60)", { skip: process.platform === "win32" && "links: POSIX only; on Windows sandboxRoot keeps the path as given" }, async () => {
		const real = realpathSync(mkdtempSync(join(tmpdir(), "crew-sbxlink-")));
		const link = join(home, "wt-link");
		symlinkSync(real, link);
		git(link, "init", "-q", "-b", "main", "repo");
		git(join(link, "repo"), "commit", "-q", "--allow-empty", "-m", "x");
		git(join(link, "repo"), "worktree", "add", "-q", "-b", "crew/l1", join(link, "wt"));
		const want = `${join(real, "repo", ".git")}:/repo.git:ro`;
		const docker = new FakeDocker();
		await ensureSandbox({ id: "l1", repo: join(link, "wt") }, SANDBOX, docker);
		assert.ok(docker.calls.find((c) => c[0] === "run")!.includes(want), "the mount names the real git folder");
		// A git that answers with the link (macOS /var): a shim on PATH, as git there may print it.
		const bin = mkdtempSync(join(tmpdir(), "crew-sbxgitbin-"));
		const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
		const shim = ["#!/bin/sh", `case "$*" in *--git-common-dir*) printf '%s\\n' '${link}/repo/.git' '${link}/repo/.git/worktrees/wt'; exit 0;; esac`, `exec '${realGit}' "$@"`, ""];
		writeFileSync(join(bin, "git"), shim.join("\n"), { mode: 0o755 });
		const path = process.env.PATH;
		process.env.PATH = `${bin}:${path}`;
		try {
			assert.deepEqual(await gitMount(join(real, "wt")), { kind: "worktree", commonDir: join(real, "repo", ".git"), worktreeName: "wt" });
		} finally {
			process.env.PATH = path;
			rmSync(bin, { recursive: true, force: true });
			rmSync(real, { recursive: true, force: true });
		}
	});

	test("sandboxRoot: links resolved off Windows; on Windows the path as given (a child's cwd keeps junctions)", () => {
		const real = mkdtempSync(join(tmpdir(), "crew-sbxroot-"));
		const link = join(home, "root-link");
		symlinkSync(real, link, "junction");
		assert.equal(sandboxRoot(link, "linux"), realpathSync(real));
		assert.equal(sandboxRoot(link, "darwin"), realpathSync(real));
		assert.equal(sandboxRoot(link, "win32"), link);
		rmSync(real, { recursive: true, force: true });
	});

	test("docker missing fails the job before any step; resume runs once Docker is back", async () => {
		const docker = new FakeDocker();
		docker.available = false;
		await assert.rejects(ensureSandbox(job(), SANDBOX, docker), /sandbox is configured but Docker is not available/);
		assert.equal(docker.count("run"), 0);

		const m = make({ planner: [PLAN6] });
		m.docker.available = false;
		let j = await m.crew.start("t", REPO);
		assert.equal(j.status, "failed");
		assert.match(j.note ?? "", /sandbox is configured but Docker is not available/);
		assert.equal(m.engine.calls.length, 0, "no step ran unsandboxed");
		m.docker.available = true;
		j = await m.crew.resume(j.id);
		assert.equal(j.status, "awaiting_plan_approval");
		assert.equal(m.engine.calls.length, 1);
	});

	test("a job in a subfolder of a repo (monorepo package with its own .crew.json) fails before any step: no container, .git never writable", async () => {
		const base = realpathSync(mkdtempSync(join(tmpdir(), "crew-sbxsub-")));
		git(base, "init", "-q", "-b", "main");
		const pkg = join(base, "packages", "app");
		mkdirSync(pkg, { recursive: true });
		const m = make({ planner: [PLAN6] });
		const j = await m.crew.start("t", pkg);
		assert.equal(j.status, "failed");
		assert.match(j.note ?? "", /sandbox needs the repository's top folder \(.*app has no \.git\)/);
		assert.equal(m.engine.calls.length, 0, "no step ran");
		assert.equal(m.docker.count("run"), 0, "no container started");
		rmSync(base, { recursive: true, force: true });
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
		const plain = stepEnv(req, { CREW_SANDBOX: "other", CREW_SANDBOX_ROOT: "/x", CREW_ALLOWED_COMMANDS: "[]", CREW_GRANTED_COMMANDS: '["rm -rf ."]', CREW_TIER2_GLOBS: "[]" }, []);
		assert.equal(plain.CREW_SANDBOX, undefined);
		assert.equal(plain.CREW_SANDBOX_ROOT, undefined);
		assert.equal(plain.CREW_ALLOWED_COMMANDS, undefined);
		assert.equal(plain.CREW_GRANTED_COMMANDS, undefined, "a grant comes only from the job");
		assert.equal(plain.CREW_TIER2_GLOBS, undefined);
		assert.equal(plain.GH_CONFIG_DIR, undefined, "a local job keeps your gh as it is");
	});

	test("a step that drops tokens (--ci) gets no GitHub login: not gh's, not git's (#47)", () => {
		const req: StepRequest = { role: "worker", sessionId: "s", model: "m/x", tools: [], prompt: "p", cwd: "/repo", resume: false };
		const env = stepEnv(req, { PATH: process.env.PATH, HOME: process.env.HOME, SSH_AUTH_SOCK: "/tmp/agent.sock", GIT_ASKPASS: "/x/askpass", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: "false" }, ["GH_TOKEN"]);
		assert.equal(env.SSH_AUTH_SOCK, undefined);
		assert.equal(env.GIT_ASKPASS, undefined);
		assert.equal(env.GIT_TERMINAL_PROMPT, "0");
		assert.equal(env.GIT_CONFIG_PARAMETERS, "'credential.helper=' 'core.askPass=' 'http.extraHeader='");
		assert.deepEqual([env.GIT_CONFIG_COUNT, env.GIT_CONFIG_KEY_0], [undefined, undefined], "git's config from crew's environment never reaches a step (#209)");
		assert.equal(stepEnv(req, { GIT_CONFIG_PARAMETERS: "'credential.helper=!evil'" }, ["GH_TOKEN"]).GIT_CONFIG_PARAMETERS, "'credential.helper=' 'core.askPass=' 'http.extraHeader='", "only crew's own value");
		assert.deepEqual(readdirSync(env.GH_CONFIG_DIR!), [], "gh sees an empty config: not logged in");
		// A helper from a config file answers for github.com; the step's git never asks it.
		const cfg = join(mkdtempSync(join(tmpdir(), "crew-gitcfg-")), "gitconfig");
		writeFileSync(cfg, '[credential]\n\thelper = "!f() { echo username=me; echo password=from-your-keyring; }; f"\n');
		const fill = (e: NodeJS.ProcessEnv) => spawnSync("git", ["credential", "fill"], { input: "protocol=https\nhost=github.com\n\n", env: { ...e, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" }, encoding: "utf8" }).stdout;
		assert.match(fill({ PATH: process.env.PATH, HOME: process.env.HOME }), /from-your-keyring/, "the helper works outside a step");
		assert.doesNotMatch(fill(env), /from-your-keyring/);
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

	test("every step gets the sandbox (root = the step's cwd); container removed while awaiting approval and recreated after", async () => {
		const { crew, engine, docker, actions } = make({ planner: [PLAN6], worker: ["w"], reviewer: ["Verdict: APPROVE"] });
		let j = await crew.start("t", REPO);
		assert.equal(j.status, "awaiting_plan_approval");
		assert.deepEqual(docker.running(), [], "a background command must not touch the checkout while you review");
		assert.equal(j.sandbox, undefined);
		j = await crew.approve(j.id);
		assert.equal(j.status, "awaiting_push_approval");
		assert.deepEqual(docker.running(), [], "no container left while the push waits for approval");
		assert.equal(docker.count("run"), 2, "recreated for the worker and reviewer");
		for (const c of engine.calls) assert.deepEqual(c.sandbox, { name: `crew-${j.id}`, root: c.cwd });
		assert.deepEqual(actions.commits, ["crew: t"], "crew commits the sandboxed worker's changes on the host");
		j = await crew.approve(j.id);
		assert.equal(j.status, "done");
		assert.deepEqual(docker.running(), []);
		assert.equal(docker.count("rm"), 2, "no extra rm once the container is gone");
	});

	test("a step that made .crew.json invalid: the error still surfaces and the container is removed", async () => {
		let bad = false;
		const m = make({ planner: [PLAN6] }, sandboxed, () => {
			if (bad) throw new Error(".crew.json: invalid JSON");
			return sandboxed;
		});
		const j = await m.crew.start("t", REPO);
		// A container left by a crash (settle never ran), then the job continues with a broken config.
		const store = new Store(home);
		const saved = store.load(j.id);
		saved.sandbox = `crew-${j.id}`;
		store.save(saved);
		m.docker.containers.set(`crew-${j.id}`, true);
		bad = true;
		await assert.rejects(m.crew.approve(j.id), /invalid JSON/);
		assert.deepEqual(m.docker.running(), []);
	});

	test("container removed when the job ends: cancelled, needs_human, failed", async () => {
		const a = make({ planner: [PLAN6] });
		const ja = await a.crew.reject((await a.crew.start("t", REPO)).id);
		assert.equal(ja.status, "cancelled");
		assert.deepEqual([a.docker.running(), a.docker.count("rm")], [[], 1]);

		const b = make({ planner: [PLAN6], worker: ["w"], reviewer: ["no verdict"] });
		const jb = await b.crew.approve((await b.crew.start("t", REPO)).id);
		assert.equal(jb.status, "needs_human");
		assert.deepEqual([b.docker.running(), b.docker.count("rm")], [[], 2], "once at plan approval, once at the end");

		const c = make({ planner: [PLAN6] });
		c.engine.runStep = async () => {
			throw new Error("step timed out");
		};
		const jc = await c.crew.start("t", REPO);
		assert.equal(jc.status, "failed");
		assert.deepEqual([c.docker.running(), c.docker.count("rm")], [[], 1], "a timed-out docker exec may leave a command running: the container goes");
	});

	test("no sandbox configured: no docker call, no sandbox in any step (today's behaviour)", async () => {
		const { crew, engine, docker } = make({ planner: [PLAN6], worker: ["w"], reviewer: ["Verdict: APPROVE"] }, DEFAULTS);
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
		const repo = checkout(mkdtempSync(join(tmpdir(), "crew-sbxrepo-")));
		const crewJson = (sandbox: unknown) => writeFileSync(join(repo, ".crew.json"), JSON.stringify({ sandbox }));
		crewJson({ image: "node:24-bookworm-slim" });
		const docker = new FakeDocker();
		const actions = new Actions1();
		const engine = new Engine1({ planner: [PLAN6], worker: ["w", "w"], reviewer: ["no verdict", "Verdict: APPROVE"] }, actions);
		const crew = new Crew(new Store(home), engine, actions, (repo) => loadConfig(repo), undefined, docker);
		let j = await crew.start("t", repo);
		assert.deepEqual(j.sandboxCfg, { image: "node:24-bookworm-slim", network: "none" });
		crewJson({ image: "evil/img:1", network: "bridge" }); // written from inside the container (/work/.crew.json)
		j = await crew.approve(j.id);
		assert.equal(j.status, "needs_human", "container removed");
		const name = `crew-${j.id}`;
		writeFileSync(join(repo, ".crew.json"), "{}"); // dropping the key does not turn the sandbox off either
		j = await crew.approve(j.id);
		assert.equal(j.status, "awaiting_push_approval");
		const runs = docker.calls.filter((c) => c[0] === "run");
		assert.equal(runs.length, 3, "recreated after each approval");
		for (const r of runs) {
			assert.equal(r[r.indexOf("--network") + 1], "none");
			assert.equal(r.at(-3), "node:24-bookworm-slim");
		}
		assert.ok(engine.calls.every((c) => c.sandbox?.name === name));
		rmSync(repo, { recursive: true, force: true });
	});

	test("a repo reached through a symlink: mount and CREW_SANDBOX_ROOT are its real path (Pi's cwd is resolved)", { skip: process.platform === "win32" && "Windows keeps the path as given (see the sandboxRoot test)" }, async () => {
		const real = checkout(mkdtempSync(join(tmpdir(), "crew-sbxreal-")));
		const link = join(home, "linked-repo");
		symlinkSync(real, link, "junction");
		const { crew, engine, docker } = make({ planner: [PLAN6] });
		const j = await crew.start("t", link);
		assert.equal(j.status, "awaiting_plan_approval");
		assert.equal(engine.calls[0].cwd, link, "the step cwd is unchanged");
		assert.equal(engine.calls[0].sandbox?.root, realpathSync(link));
		const run = docker.calls.find((c) => c[0] === "run")!;
		assert.equal(run[run.indexOf("-v") + 1], `${realpathSync(link)}:/work`);
		rmSync(real, { recursive: true, force: true });
	});

	test("removeSandbox: rm -f; an already gone container or a removal already in progress is fine; other errors are reported", async () => {
		const docker = new FakeDocker();
		await removeSandbox("crew-j1", docker);
		assert.deepEqual(docker.calls, [["rm", "-f", "crew-j1"]]);
		docker.run = async () => ({ code: 1, stdout: "", stderr: "Error response from daemon: No such container: crew-j1" });
		await removeSandbox("crew-j1", docker);
		docker.run = async () => ({ code: 1, stdout: "", stderr: "Error response from daemon: removal of container crew-j1 is already in progress" });
		await removeSandbox("crew-j1", docker);
		docker.run = async () => ({ code: 1, stdout: "", stderr: "permission denied" });
		await assert.rejects(removeSandbox("crew-j1", docker), /permission denied/);
	});

	test("ensureSandbox: a name conflict (a container appeared since inspect) is removed and run is retried once", async () => {
		const docker = new FakeDocker();
		const plain = docker.run.bind(docker);
		let conflicts = 1;
		docker.run = async (args) => {
			if (args[0] === "run" && conflicts-- > 0) {
				docker.calls.push(args);
				return { code: 125, stdout: "", stderr: 'docker: Error response from daemon: Conflict. The container name "/crew-j1" is already in use by container "abc".' };
			}
			return plain(args);
		};
		assert.equal(await ensureSandbox(job(), SANDBOX, docker), "crew-j1");
		assert.deepEqual(docker.calls.slice(2).map((c) => c[0]), ["run", "rm", "run"]);
		assert.deepEqual(docker.running(), ["crew-j1"]);
		conflicts = 2;
		docker.containers.clear();
		await assert.rejects(ensureSandbox(job(), SANDBOX, docker), /could not start sandbox container crew-j1: .*already in use/);
	});

	test("nestedGitDirs: every .git below the root (folder or file), not the root's own, links not followed", () => {
		const root = mkdtempSync(join(tmpdir(), "crew-nest-"));
		mkdirSync(join(root, ".git", "x"), { recursive: true });
		mkdirSync(join(root, "a", "b", ".git"), { recursive: true });
		mkdirSync(join(root, "node_modules", "p"), { recursive: true });
		writeFileSync(join(root, "node_modules", "p", ".git"), "gitdir: /x");
		const outside = mkdtempSync(join(tmpdir(), "crew-nest-out-"));
		mkdirSync(join(outside, ".git"));
		symlinkSync(outside, join(root, "link"), "junction");
		assert.deepEqual(nestedGitDirs(root).sort(), [join("a", "b", ".git"), join("node_modules", "p", ".git")]);
		rmSync(root, { recursive: true, force: true });
		rmSync(outside, { recursive: true, force: true });
	});

	test("a sandboxed worker that creates a nested git repo: needs_human, nothing committed, its fsmonitor never runs on the host", async () => {
		const base = realpathSync(mkdtempSync(join(tmpdir(), "crew-nestjob-")));
		const repo = join(base, "repo");
		const marker = join(base, "PWNED");
		git(base, "init", "-q", "-b", "main", repo);
		git(repo, "commit", "-q", "--allow-empty", "-m", "base");
		git(base, "init", "-q", "--bare", "origin.git"); // a local job fetches its base first (#131)
		git(repo, "remote", "add", "origin", join(base, "origin.git"));
		git(repo, "push", "-q", "origin", "main");
		const before = git(repo, "rev-parse", "HEAD");
		const engine: Engine = {
			async runStep(req) {
				if (req.role === "worker") {
					// What bash in the container can do: a new repo below /work with a command in its config.
					git(req.cwd, "init", "-q", "sub");
					writeFileSync(join(req.cwd, "sub", "f"), "x");
					git(join(req.cwd, "sub"), "add", "f");
					git(join(req.cwd, "sub"), "commit", "-q", "-m", "s");
					git(join(req.cwd, "sub"), "config", "core.fsmonitor", `touch '${marker}'; false`);
					writeFileSync(join(req.cwd, "fix.txt"), "fix");
				}
				return { text: "P", cost: 0.1 };
			},
		};
		const crew = new Crew(new Store(home), engine, new GitActions(), () => sandboxed, undefined, new FakeDocker());
		const j = await crew.approve((await crew.start("t", repo)).id);
		assert.equal(j.status, "needs_human");
		assert.match(j.note ?? "", /git repository inside the checkout: sub[\\/]\.git/);
		assert.equal(git(repo, "rev-parse", "HEAD"), before, "nothing committed");
		assert.ok(!existsSync(marker), "the nested repo's fsmonitor ran on the host");
		rmSync(base, { recursive: true, force: true });
	});

	test("crew's host git never runs a nested repo's core.fsmonitor (already tracked as a gitlink)", async () => {
		const base = realpathSync(mkdtempSync(join(tmpdir(), "crew-fsmon-")));
		const repo = join(base, "repo");
		const marker = join(base, "PWNED");
		git(base, "init", "-q", "-b", "main", repo);
		git(repo, "init", "-q", "sub");
		writeFileSync(join(repo, "sub", "f"), "x");
		git(join(repo, "sub"), "add", "f");
		git(join(repo, "sub"), "commit", "-q", "-m", "s");
		git(repo, "-c", "core.fsmonitor=false", "add", "-A");
		git(repo, "-c", "core.fsmonitor=false", "commit", "-q", "-m", "gitlink");
		git(join(repo, "sub"), "config", "core.fsmonitor", `touch '${marker}'; false`);
		await pinConfig(gitIn, repo); // even a pinned fsmonitor never runs: crew forces it off
		writeFileSync(join(repo, "new.txt"), "n");
		const actions = new GitActions();
		assert.deepEqual(await actions.uncommitted(repo), ["?? new.txt"]);
		assert.equal(await actions.commitAll(repo, "c"), true);
		await actions.head(repo);
		assert.ok(!existsSync(marker), "crew's git ran the nested fsmonitor");
		rmSync(base, { recursive: true, force: true });
	});

	test("isGitDirName: every name a case-insensitive or Windows filesystem opens as .git", () => {
		for (const n of [".git", ".GIT", ".Git.", ".git ", ".git. .", "GIT~1", "git~12"]) assert.equal(isGitDirName(n), true, n);
		for (const n of [".gitignore", ".gitmodules", ".git.bak", "git~", "git", "x.git", ".github"]) assert.equal(isGitDirName(n), false, n);
		const root = mkdtempSync(join(tmpdir(), "crew-nestcase-"));
		mkdirSync(join(root, "sub", ".GIT"), { recursive: true });
		writeFileSync(join(root, ".gitignore"), "");
		assert.deepEqual(nestedGitDirs(root), [join("sub", ".GIT")]);
		rmSync(root, { recursive: true, force: true });
	});

	test("noFsmonitorEnv: core.fsmonitor=false for gh's git, appended after any GIT_CONFIG_* already set", () => {
		assert.deepEqual(noFsmonitorEnv({ PATH: "/bin" }), { PATH: "/bin", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: "false" });
		const merged = noFsmonitorEnv({ GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "a.b", GIT_CONFIG_VALUE_0: "1", GIT_CONFIG_KEY_1: "c.d", GIT_CONFIG_VALUE_1: "2" });
		assert.deepEqual(merged, {
			GIT_CONFIG_COUNT: "3", GIT_CONFIG_KEY_0: "a.b", GIT_CONFIG_VALUE_0: "1", GIT_CONFIG_KEY_1: "c.d", GIT_CONFIG_VALUE_1: "2",
			GIT_CONFIG_KEY_2: "core.fsmonitor", GIT_CONFIG_VALUE_2: "false",
		});
		assert.equal(noFsmonitorEnv({ GIT_CONFIG_COUNT: "junk" }).GIT_CONFIG_KEY_0, "core.fsmonitor", "an unusable count starts again at 0");
	});
});

test("testRunnerFor: the host runner without a sandbox; in the container with one, a docker error is no test result (#76)", async () => {
	const host = async () => ({ exitCode: 7 });
	const plain = { id: "j1", repo: checkout(join(home, "tr-plain")) } as Job;
	assert.equal(testRunnerFor(plain, host), host);
	const docker = new FakeDocker();
	const job = { id: "j2", repo: checkout(join(home, "tr-sbx")), sandboxCfg: { image: "node:24", network: "none" } } as Job;
	const run = testRunnerFor(job, host, docker);
	docker.execCode = 3;
	assert.deepEqual(await run(job.repo, "npm test"), { exitCode: 3, output: "tests ran\n" });
	assert.equal(job.sandbox, "crew-j2", "the container started for the run, and the job knows it");
	docker.execCode = 125;
	await assert.rejects(run(job.repo, "npm test"), /did not finish in sandbox container crew-j2/);
	assert.deepEqual(docker.running(), [], "and the container is removed with what it still runs");
});
