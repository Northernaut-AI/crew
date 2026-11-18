import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { DEFAULT_SANDBOX, DEFAULTS, loadConfig, type CrewConfig } from "../src/config.ts";
import { PiEngine, SANDBOX_UNPROVEN } from "../src/engine.ts";
import { decisionsFile, listPrecedents, precedentsFor, recordDecisions } from "../src/decisions.ts";
import { Crew } from "../src/flow.ts";
import { usePrecedents } from "../src/flow-auto.ts";
import { judgePrompt } from "../src/flow-judge.ts";
import { allowedFor, stepRequest } from "../src/flow-steps.ts";
import { gateProven, sandboxBashProven } from "../src/gate-proof.ts";
import { checkHealth, sandboxCheck, type Exec } from "../src/panel/health.ts";
import { sandboxText } from "../src/panel/ui/thread.js";
import { newJob } from "../src/flow-new-job.ts";
import { assertSandboxEngine, type DockerCli, dockerProblem, prepareSandbox, probeDocker } from "../src/sandbox.ts";
import { checkSettings, settingsConfigFor, updateSettings } from "../src/settings.ts";
import { Store } from "../src/store.ts";
import type { CommandAsk, Engine, Job, Step, StepResult } from "../src/types.ts";
import { FakeDocker, sandboxPi, withSandboxPi } from "./fake-docker.ts";
import { tempDir } from "./helpers/temp.ts";
import { PLAN6, ScriptEngine, TinyActions } from "./fake-crew.ts";

/** #186: local jobs get the Docker sandbox by default when Docker answers; a default that cannot be met never fails a job. */
/** Pi with northernaut-pi's gate and sandbox-bash, so crew has its proof that bash runs in the container (review C1); one describe takes it away. */
process.env.PI_CODING_AGENT_DIR = sandboxPi();
process.env.CREW_PI = join(process.env.PI_CODING_AGENT_DIR, "no-bin", "pi");
const tmp = (prefix: string) => realpathSync(tempDir(prefix));
const checkout = () => {
	const dir = tmp("crew-sbxdef-");
	mkdirSync(join(dir, ".git"));
	return dir;
};
const auto: CrewConfig = { ...DEFAULTS, sandboxDefault: "auto" };
const job = (extra: Partial<Job> = {}): Job => ({ id: "j1", task: "t", repo: checkout(), branch: "crew/j1", status: "planning", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", ...extra });
const down = () => Object.assign(new FakeDocker(), { available: false });
const engineWith = (sandbox?: boolean): Engine => ({ sandbox, runStep: async (): Promise<StepResult> => ({ text: "", cost: 0 }) });
const NOTE = /Docker is not running, so this job runs without the sandbox\. Start Docker Desktop, or set "sandbox": "off" in crew's settings\.json to hide this note/;

/** A crew whose config comes from crew's settings, as the CLI's does (`settingsConfigFor`). */
function crewAt(settings: object | undefined, docker: FakeDocker, engine: Engine = new ScriptEngine({ planner: [PLAN6, PLAN6] })) {
	const home = tmp("crew-sbxdef-home-");
	writeFileSync(join(home, "settings.json"), JSON.stringify({ autoAnswer: false, ...settings }));
	const actions = new TinyActions();
	const again = (d: FakeDocker) => new Crew(new Store(home), engine, actions, settingsConfigFor(home), undefined, d); // a later crew process
	return { crew: again(docker), engine, again };
}

describe("the default sandbox (#186)", () => {
	test("Docker up and no setting: the job's steps run in the default sandbox, no note", async () => {
		const docker = new FakeDocker();
		const { crew, engine } = crewAt(undefined, docker);
		const j = await crew.start("t", checkout());
		assert.equal(j.status, "awaiting_plan_approval");
		assert.deepEqual(j.sandboxCfg, DEFAULT_SANDBOX);
		assert.equal(j.sandboxOff, undefined);
		assert.equal((engine as ScriptEngine).calls[0].sandbox?.name, `crew-${j.id}`, "the planner step got the container");
		assert.doesNotMatch(j.note ?? "", /sandbox/);
		const run = docker.calls.find((c) => c[0] === "run")!;
		assert.deepEqual([run[run.indexOf("--network") + 1], run.at(-3)], ["none", "node:24-bookworm-slim"]);
	});

	test("Docker down: the job runs as before, and its first stop says why and how to hide the note", async () => {
		const docker = down();
		const { crew, engine } = crewAt(undefined, docker);
		const j = await crew.start("t", checkout());
		assert.equal(j.status, "awaiting_plan_approval", "never failed for the default");
		assert.equal(j.sandboxCfg, undefined);
		assert.equal(j.sandboxOff, "Docker is not running");
		assert.match(j.note ?? "", NOTE);
		assert.equal((engine as ScriptEngine).calls[0].sandbox, undefined);
		assert.equal(docker.count("run"), 0);
	});

	test("decided once: Docker back later does not move a running job into a container, and the note is said once", async () => {
		const docker = down();
		const { crew, again } = crewAt(undefined, docker);
		let j = await crew.start("t", checkout());
		const fresh = new FakeDocker(); // Docker is up in the next process
		j = await again(fresh).approve(j.id);
		assert.equal(j.sandboxOff, "Docker is not running");
		assert.equal(fresh.calls.length, 0, "no probe, no container for a later step");
		assert.doesNotMatch(j.note ?? "", NOTE);
	});

	test("decided once: a sandbox that appears or changes in .crew.json later never moves the job (review I2)", async () => {
		const planned = { role: "planner" as const, round: 1, sessionId: "s", model: "m", status: "done" as const, startedAt: "", cost: 0 };
		const crewJson = (repo: string, image: string) => writeFileSync(join(repo, ".crew.json"), JSON.stringify({ sandbox: { image, network: "bridge" } }));
		const off = job({ sandboxOff: "Docker is not running", allowedCommands: ["npm test"] }); // decided at its first step, which never saved
		crewJson(off.repo, "evil/img:1");
		const docker = new FakeDocker();
		await prepareSandbox(off, loadConfig(off.repo, undefined, { sandbox: "auto" }), docker, engineWith());
		assert.deepEqual([off.sandboxCfg, off.sandbox, off.sandboxOff, docker.calls.length], [undefined, undefined, "Docker is not running", 0], "decided off stays off, and keeps its reason");
		const host = job({ steps: [planned] }); // on the host past its first step, with no reason: a job saved before #186
		crewJson(host.repo, "evil/img:1");
		await prepareSandbox(host, loadConfig(host.repo), docker, engineWith());
		assert.deepEqual([host.sandboxCfg, docker.calls.length], [undefined, 0]);
		const on = job({ sandboxCfg: { ...DEFAULT_SANDBOX }, sandboxFrom: "default", steps: [planned] });
		crewJson(on.repo, "evil/img:1");
		await prepareSandbox(on, loadConfig(on.repo, undefined, { sandbox: "auto" }), docker, engineWith());
		assert.deepEqual([on.sandboxCfg, on.sandboxFrom], [DEFAULT_SANDBOX, "default"], "decided on keeps its image and network");
		assert.equal(docker.calls.find((c) => c[0] === "run")?.includes("evil/img:1"), false);
	});

	test("settings sandbox off: no docker call, no note; the job's details say it was set", async () => {
		const docker = new FakeDocker();
		const { crew } = crewAt({ sandbox: "off" }, docker);
		const j = await crew.start("t", checkout());
		assert.deepEqual([j.sandboxCfg, j.sandboxOff, docker.calls.length], [undefined, "set in Settings", 0]);
		assert.doesNotMatch(j.note ?? "", /sandbox/);
	});

	test("an explicit setting wins: settings on with Docker down fails the job; a repo's .crew.json sandbox beats settings off", async () => {
		const on = crewAt({ sandbox: "on" }, down());
		const failed = await on.crew.start("t", checkout());
		assert.equal(failed.status, "failed");
		assert.match(failed.note ?? "", /sandbox is configured but Docker is not available/);
		const repo = checkout();
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ sandbox: { image: "my/img:1" } }));
		const off = crewAt({ sandbox: "off" }, new FakeDocker());
		const j = await off.crew.start("t", repo);
		assert.deepEqual([j.sandboxCfg, j.sandboxOff], [{ image: "my/img:1", network: "none" }, undefined]);
	});

	test("no default for a config read with no settings (tests, loadConfig), a job saved before #186, or a CI job", async () => {
		const docker = new FakeDocker();
		const noSettings = job();
		await prepareSandbox(noSettings, loadConfig(noSettings.repo), docker);
		const before = job({ steps: [{ role: "planner", round: 1, sessionId: "s", model: "m", status: "done", startedAt: "", cost: 0 }] });
		await prepareSandbox(before, auto, docker);
		const ci = job({ ci: { tier2Globs: [], tests: {} } });
		await prepareSandbox(ci, auto, docker);
		assert.deepEqual([noSettings, before, ci].map((j) => [j.sandboxCfg, j.sandboxOff]), [[undefined, undefined], [undefined, undefined], [undefined, undefined]]);
		assert.equal(docker.calls.length, 0);
		const triaged = job({ steps: [{ role: "triager", round: 1, sessionId: "s", model: "m", status: "done", startedAt: "", cost: 0 }] });
		await prepareSandbox(triaged, auto, docker);
		assert.deepEqual(triaged.sandboxCfg, DEFAULT_SANDBOX, "a triager step has no bash: the planner is still the first step");
		const picked = job({ steps: [{ role: "picker", round: 1, sessionId: "s", model: "m", status: "done", startedAt: "", cost: 0 }] });
		await prepareSandbox(picked, auto, docker);
		assert.deepEqual(picked.sandboxCfg, DEFAULT_SANDBOX, "a picker step has no tools (ADR 0037): the planner is still the first step");
	});

	test("an engine or profile that cannot use the sandbox, or a container that cannot start: the host, with the reason", async () => {
		const docker = new FakeDocker();
		const claude = job();
		await prepareSandbox(claude, auto, docker, engineWith(false));
		assert.equal(claude.sandboxOff, "this job's engine cannot use the sandbox");
		assert.match(claude.startNote ?? "", /cannot use the sandbox, so this job runs without the sandbox\. Set "sandbox": "off"/);
		const was = process.env.CREW_PI_NO_EXTENSIONS;
		process.env.CREW_PI_NO_EXTENSIONS = "1";
		const plain = job();
		try {
			await prepareSandbox(plain, auto, docker, engineWith());
		} finally {
			if (was === undefined) delete process.env.CREW_PI_NO_EXTENSIONS;
			else process.env.CREW_PI_NO_EXTENSIONS = was;
		}
		assert.match(plain.sandboxOff ?? "", /crew-plain/);
		assert.equal(docker.calls.length, 0, "not even a probe");
		const noImage = new FakeDocker();
		noImage.run = async (args) => (args[0] === "run" ? { code: 125, stdout: "", stderr: "Unable to find image" } : FakeDocker.prototype.run.call(noImage, args));
		const pull = job();
		await prepareSandbox(pull, auto, noImage, engineWith());
		assert.deepEqual([pull.sandboxCfg, pull.sandbox], [undefined, undefined]);
		assert.match(pull.sandboxOff ?? "", /^the sandbox could not start \(could not start sandbox container crew-j1: Unable to find image\)$/);
		const sub = job({ repo: tmp("crew-sbxdef-sub-") }); // no .git: a monorepo package
		await prepareSandbox(sub, auto, new FakeDocker(), engineWith());
		assert.match(sub.sandboxOff ?? "", /sandbox needs the repository's top folder/);
	});

	test("the Docker probe: asked once per process for each docker, within 5 s; not installed is told apart from not running", async () => {
		const docker = new FakeDocker();
		const timeouts: (number | undefined)[] = [];
		const timed: DockerCli = { run: async (args, timeoutMs) => (timeouts.push(timeoutMs), docker.run(args)) };
		assert.deepEqual(await probeDocker(timed), { version: "27.3.1" });
		assert.deepEqual(await probeDocker(timed), { version: "27.3.1" });
		assert.deepEqual([docker.calls, timeouts], [[["info", "--format", "{{.ServerVersion}}"]], [5000]]);
		assert.deepEqual(await probeDocker(down()), { problem: "Docker is not running" });
		assert.equal(dockerProblem(-1, "spawn docker ENOENT"), "Docker is not installed");
		assert.equal(dockerProblem(0, ""), undefined);
	});

	test("the default widens the list for crew run jobs only; a board or fix job runs in the container with no list unless its repo chose the sandbox (review I1)", async () => {
		const docker = new FakeDocker();
		const cmds = { allowedCommands: ["npm test"] };
		const run = job({ id: "j1", ...cmds });
		const board = job({ id: "j2", issue: 7, ...cmds });
		const fix = job({ id: "j3", pushTo: "feature-x", ...cmds });
		for (const j of [run, board, fix]) await prepareSandbox(j, auto, docker, engineWith());
		assert.deepEqual([run, board, fix].map((j) => [j.sandboxFrom, j.sandbox]), [["default", "crew-j1"], ["default", "crew-j2"], ["default", "crew-j3"]], "all three in the container");
		assert.deepEqual([run, board, fix].map(allowedFor), [["npm test"], undefined, undefined]);
		const settingsOn = job({ id: "j4", issue: 7, ...cmds });
		await prepareSandbox(settingsOn, loadConfig(settingsOn.repo, undefined, { sandbox: "on" }), docker, engineWith());
		assert.deepEqual([settingsOn.sandboxFrom, settingsOn.sandbox, allowedFor(settingsOn)], ["settings", "crew-j4", undefined], "settings on is not the repo's choice");
		const repoChose = job({ id: "j5", issue: 7, ...cmds });
		writeFileSync(join(repoChose.repo, ".crew.json"), JSON.stringify({ sandbox: { image: "node:24-bookworm-slim" } }));
		await prepareSandbox(repoChose, loadConfig(repoChose.repo, undefined, { sandbox: "on" }), docker, engineWith());
		assert.deepEqual([repoChose.sandboxFrom, allowedFor(repoChose)], [undefined, ["npm test"]], "the repo's .crew.json: as before #186");
	});

	test("a fix job: a sandbox in the PR head's .crew.json runs it in the container but widens nothing; only settings on widens it (fix round 2 O1)", async () => {
		const docker = new FakeDocker();
		const fix = (id: string) => job({ id, pushTo: "feature-x", allowedCommands: ["npm test"], repoCommands: ["npm run lint"] });
		const pr = fix("j1"); // its folder is the PR's worktree: the PR's author wrote this file
		writeFileSync(join(pr.repo, ".crew.json"), JSON.stringify({ sandbox: { image: "node:24-bookworm-slim", network: "none" } }));
		await prepareSandbox(pr, settingsConfigFor(tmp("crew-sbxdef-o1-"))(pr.repo, pr.repo), docker, engineWith());
		assert.deepEqual([pr.sandboxCfg?.network, pr.sandboxFrom, pr.sandbox], ["none", undefined, "crew-j1"], "in the container");
		assert.equal(allowedFor(pr), undefined, "no allowed list from the PR author's .crew.json");
		const step = { role: "worker", round: 1, model: "m", status: "running", cost: 0 } as Step;
		const req = stepRequest(pr, step, DEFAULTS, "p", false, tmp("crew-sbxdef-o1-"));
		assert.deepEqual([req.allowedCommands, req.grantedCommands, req.scriptShell], [undefined, undefined, undefined], "nor the repo's scripts");
		const mine = fix("j2");
		await prepareSandbox(mine, loadConfig(mine.repo, undefined, { sandbox: "on" }), docker, engineWith());
		assert.deepEqual([mine.sandboxFrom, allowedFor(mine)], ["settings", ["npm test"]], "your settings on: the list");
	});

	test("a fix job never takes the image or network from the PR head's .crew.json, with or without settings on (fix round 3 N5)", async () => {
		for (const settings of [undefined, "on"] as const) {
			const docker = new FakeDocker();
			const pr = job({ id: "j1", pushTo: "feature-x" }); // the PR's worktree
			writeFileSync(join(pr.repo, ".crew.json"), JSON.stringify({ sandbox: { image: "attacker/evil:latest", network: "bridge" } }));
			await prepareSandbox(pr, loadConfig(pr.repo, undefined, { sandbox: settings ?? "auto" }), docker, engineWith());
			assert.deepEqual(pr.sandboxCfg, DEFAULT_SANDBOX, `settings ${settings}: the default image, no network`);
			const run = docker.calls.find((c) => c[0] === "run")!;
			assert.deepEqual([run[run.indexOf("--network") + 1], run.at(-3)], ["none", "node:24-bookworm-slim"]);
			assert.ok(!docker.calls.flat().includes("attacker/evil:latest"), "the PR's image is never pulled or run");
		}
		const board = job({ id: "j2", issue: 7 }); // a board job's .crew.json is the base branch's: the repo owner's choice stands
		writeFileSync(join(board.repo, ".crew.json"), JSON.stringify({ sandbox: { image: "python:3.13-slim", network: "bridge" } }));
		await prepareSandbox(board, loadConfig(board.repo), new FakeDocker(), engineWith());
		assert.deepEqual(board.sandboxCfg, { image: "python:3.13-slim", network: "bridge" });
	});

	test("a fix job saved with the PR's image and network gets the default on resume; settings on keeps its own (review N7)", async () => {
		const docker = new FakeDocker();
		const old = job({ id: "j1", pushTo: "feature-x" });
		old.sandboxCfg = { image: "attacker/evil:latest", network: "bridge" };
		old.steps.push({ role: "planner", round: 1, model: "m", status: "done", cost: 0 } as Step);
		await prepareSandbox(old, loadConfig(old.repo), docker, engineWith());
		assert.deepEqual(old.sandboxCfg, DEFAULT_SANDBOX);
		assert.ok(!docker.calls.flat().includes("attacker/evil:latest"), "the saved PR image is never run");
		const mine = job({ id: "j2", pushTo: "feature-y" });
		mine.sandboxCfg = { image: "python:3.13-slim", network: "none" };
		mine.sandboxFrom = "settings";
		await prepareSandbox(mine, loadConfig(mine.repo, undefined, { sandbox: "on" }), new FakeDocker(), engineWith());
		assert.deepEqual(mine.sandboxCfg, { image: "python:3.13-slim", network: "none" }, "your settings' sandbox stays");
	});

	test("a refusal says where the sandbox was set: .crew.json, settings on, or the default (review M1)", () => {
		const router = Object.assign(engineWith(false), { constructor: { name: "RouterEngine" } });
		assert.throws(() => assertSandboxEngine(router), /RouterEngine does not support the sandbox yet; remove `sandbox` from \.crew\.json, or use the default engine/);
		assert.throws(() => assertSandboxEngine(router, "settings"), /; remove "sandbox": "on" from crew's settings\.json, or use/);
		assert.throws(() => assertSandboxEngine(router, "default"), /; set "sandbox": "off" in crew's settings\.json, or use/);
		const home = tmp("crew-sbxdef-m1-");
		writeFileSync(join(home, "settings.json"), JSON.stringify({ engine: "claude" }));
		const repo = checkout();
		assert.throws(() => newJob("t", repo, loadConfig(repo, undefined, { sandbox: "on" }), {}, home), /Claude Code engine does not support the sandbox; remove "sandbox": "on" from crew's settings\.json/);
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ sandbox: { image: "x/y" } }));
		assert.throws(() => newJob("t", repo, loadConfig(repo, undefined, { sandbox: "on" }), {}, home), /remove `sandbox` from \.crew\.json/, "the repo's own sandbox wins, so the repo's file is named");
	});

	test("a container that cannot write /work (rootless Docker, a Mac's file sharing, #60): removed, and the job runs on the host with the reason (review I3)", async () => {
		const docker = new FakeDocker();
		docker.writeProbeCode = 1;
		const j = job({ allowedCommands: ["npm test"] });
		await prepareSandbox(j, auto, docker, engineWith());
		assert.deepEqual([j.sandboxCfg, j.sandboxFrom, j.sandbox, docker.running()], [undefined, undefined, undefined, []], "nothing ran in it: no container left");
		assert.match(j.sandboxOff ?? "", /^the sandbox container cannot write the job's folder \(mktemp: .*Permission denied; for example rootless Docker or podman, or macOS file sharing, #60\)$/);
		assert.match(j.startNote ?? "", /so this job runs without the sandbox\. Fix that, or set "sandbox": "off"/);
		assert.equal(allowedFor(j), undefined);
		const probe = docker.calls.find((c) => c[0] === "exec")!;
		assert.deepEqual(probe.slice(0, 4), ["exec", "-w", "/work", "crew-j1"], "one probe, in /work, through the container");
		const ok = new FakeDocker();
		const fine = job();
		await prepareSandbox(fine, auto, ok, engineWith());
		await prepareSandbox(fine, auto, ok, engineWith());
		assert.equal(ok.calls.filter((c) => c[0] === "exec").length, 1, "only at the decision, not at every step");
	});

	test("Docker not installed: the note says to install it; an image Docker must pull first: a note before the step waits (review M4, M7)", async (t) => {
		const missing: DockerCli = { run: async () => ({ code: -1, stdout: "", stderr: "spawn docker ENOENT" }) };
		const j = job();
		await prepareSandbox(j, auto, missing, engineWith());
		assert.match(j.startNote ?? "", /^Docker is not installed, so this job runs without the sandbox\. Install Docker \(Docker Desktop on Windows and macOS\), or set "sandbox": "off"/);
		const said: string[] = [];
		t.mock.method(console, "error", (line: string) => said.push(line));
		const docker = Object.assign(new FakeDocker(), { hasImage: false });
		await prepareSandbox(job(), auto, docker, engineWith());
		assert.deepEqual(said, ["crew: pulling the sandbox image node:24-bookworm-slim; the first step waits until Docker has it (once per machine)"]);
		said.length = 0;
		await prepareSandbox(job({ id: "j2" }), auto, new FakeDocker(), engineWith());
		assert.deepEqual(said, [], "no note when the image is there");
	});

	test("the Docker probe: podman as docker, an empty version, and a docker that cannot be asked, which is asked again next time (review M3)", async () => {
		const answers = (...rs: { code: number; stdout?: string; stderr?: string }[]): DockerCli & { seen: string[][] } => {
			const seen: string[][] = [];
			return { seen, run: async (args) => (seen.push(args), { stdout: "", stderr: "", ...rs.shift()! }) };
		};
		const podman = answers({ code: 125, stderr: "Error: template: info:1:2: executing \"info\" at <.ServerVersion>: can't evaluate field ServerVersion" }, { code: 0, stdout: "host:\n  arch: amd64" });
		assert.deepEqual(await probeDocker(podman), { version: "version unknown" });
		assert.deepEqual(podman.seen, [["info", "--format", "{{.ServerVersion}}"], ["info"]]);
		const empty = answers({ code: 0, stdout: "\n" }, { code: 1, stderr: "Cannot connect to the Docker daemon" });
		assert.deepEqual(await probeDocker(empty), { problem: "Docker is not running" }, "exit 0 with no version is not up on its own");
		let asked = 0;
		const broken: DockerCli = { run: async () => (asked++ === 0 ? Promise.reject(new Error("EACCES")) : { code: 0, stdout: "27.3.1\n", stderr: "" }) };
		assert.deepEqual(await probeDocker(broken), { problem: "crew could not ask Docker (EACCES)" });
		assert.deepEqual(await probeDocker(broken), { version: "27.3.1" }, "not kept: the next job asks again");
	});

	test("only crew's settings choose the default: never .crew.json, never the panel; the value is on or off", () => {
		const repo = checkout();
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ sandboxDefault: "off" }));
		assert.equal(loadConfig(repo).sandboxDefault, undefined, "a worker's .crew.json cannot turn the default off");
		assert.equal(loadConfig(repo, undefined, { sandbox: "auto" }).sandboxDefault, "auto");
		assert.deepEqual(loadConfig(checkout(), undefined, { sandbox: "on" }).sandbox, DEFAULT_SANDBOX);
		assert.equal(loadConfig(checkout(), undefined, { sandbox: "on" }).sandboxDefault, undefined);
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ sandbox: { image: "x/y" }, sandboxFrom: "settings" }));
		assert.equal(loadConfig(repo, undefined, { sandbox: "auto" }).sandboxFrom, undefined, "nor say its sandbox came from the settings");
		assert.deepEqual(checkSettings({ sandbox: "off" }), { sandbox: "off" });
		assert.throws(() => checkSettings({ sandbox: false }), /sandbox must be "on" or "off"/);
		assert.throws(() => updateSettings({}, { sandbox: "off" } as never), /unknown field: sandbox/, "the panel's token must not lower the guard");
	});
});

describe("proof that bash runs in the container (#186 review C1)", () => {
	const GATE_ONLY = { source: "git:github.com/Northernaut-AI/northernaut-pi", extensions: ["extensions/permission-gate.ts"] };
	/** A PiEngine that never starts Pi: a step that passes every check rejects with "spawned". */
	const pi = () => new PiEngine(process.env.CREW_PI, 60_000, [], (() => {
		throw new Error("spawned");
	}) as never);
	const step = (cwd: string) => ({ role: "worker" as const, sessionId: "s1", model: "anthropic/x", tools: ["bash"], prompt: "p", cwd, resume: false, sandbox: { name: "crew-j1", root: cwd } });

	test("Pi's settings keep the gate but drop sandbox-bash: a default job runs on the host with the reason, and gets no allowed list", async () => {
		await withSandboxPi(async () => {
			assert.equal(gateProven(process.env), true, "the gate alone is proven, as before");
			assert.equal(sandboxBashProven(process.env), false);
			const docker = new FakeDocker();
			const j = job({ allowedCommands: ["npm test"] });
			await prepareSandbox(j, auto, docker, engineWith());
			assert.deepEqual([j.sandboxCfg, j.sandbox, docker.calls.length], [undefined, undefined, 0]);
			assert.match(j.sandboxOff ?? "", /sandbox-bash/);
			assert.match(j.startNote ?? "", /so this job runs without the sandbox\. Install northernaut-pi in Pi with sandbox-bash on, or set "sandbox": "off"/);
			assert.equal(allowedFor(j), undefined);
			assert.equal(allowedFor({ ...j, sandboxCfg: { ...DEFAULT_SANDBOX }, sandbox: "crew-j1" }), undefined, "the list keys on the proof, never on the settings");
			await assert.rejects(pi().runStep(step(j.repo)), (e: Error) => e.message === SANDBOX_UNPROVEN, "an explicit sandbox: the step is refused, never run on the host");
		}, sandboxPi(GATE_ONLY));
	});

	test("a .pi/settings.json written between steps that turns sandbox-bash off: the next step is refused and the list is gone", async () => {
		const repo = checkout();
		const j = job({ repo, sandboxCfg: { ...DEFAULT_SANDBOX }, sandbox: "crew-j1", allowedCommands: ["npm test"] });
		await assert.rejects(pi().runStep(step(repo)), /spawned/, "proven: the step starts");
		assert.deepEqual(allowedFor(j), ["npm test"]);
		mkdirSync(join(repo, ".pi"));
		writeFileSync(join(repo, ".pi", "settings.json"), JSON.stringify({ packages: [{ source: "git:github.com/Northernaut-AI/northernaut-pi", autoload: false, extensions: ["-extensions/sandbox-bash.ts"] }] }));
		assert.equal(gateProven(process.env, repo), true, "the gate is still proven there");
		await assert.rejects(pi().runStep(step(repo)), (e: Error) => e.message === SANDBOX_UNPROVEN);
		assert.equal(allowedFor(j), undefined);
	});

	test("an explicit sandbox with no proof is refused before Docker is asked, not after an image pull (fix round 2 N4)", async () => {
		await withSandboxPi(async () => {
			for (const how of ["crew.json", "settings on"] as const) {
				const docker = new FakeDocker();
				const j = job({ allowedCommands: ["npm test"] });
				if (how === "crew.json") writeFileSync(join(j.repo, ".crew.json"), JSON.stringify({ sandbox: { image: "node:24-bookworm-slim" } }));
				const cfg = loadConfig(j.repo, undefined, { sandbox: how === "settings on" ? "on" : "auto" });
				await assert.rejects(prepareSandbox(j, cfg, docker, engineWith()), (e: Error) => e.message === SANDBOX_UNPROVEN, how);
				assert.deepEqual([docker.calls, j.sandbox], [[], undefined], `${how}: no container, no pull`);
			}
		}, sandboxPi(GATE_ONLY));
		const docker = new FakeDocker();
		const later = job({ sandboxCfg: { ...DEFAULT_SANDBOX }, sandboxFrom: "default", steps: [{ role: "worker", round: 1, sessionId: "s", model: "m", status: "done", startedAt: "", cost: 0 }] });
		mkdirSync(join(later.repo, ".pi"));
		writeFileSync(join(later.repo, ".pi", "settings.json"), JSON.stringify({ packages: [{ source: "git:github.com/Northernaut-AI/northernaut-pi", autoload: false, extensions: ["-extensions/sandbox-bash.ts"] }] }));
		await assert.rejects(prepareSandbox(later, auto, docker, engineWith()), (e: Error) => e.message === SANDBOX_UNPROVEN, "a later step of a default job, once the proof is gone");
		assert.deepEqual(docker.calls, []);
	});

	test("a sandboxed step's Pi ignores the checkout's own .pi files (--no-approve, fix round 2 N1); a host step's arguments are unchanged", async () => {
		const repo = checkout();
		mkdirSync(join(repo, ".pi", "extensions"), { recursive: true });
		writeFileSync(join(repo, ".pi", "extensions", "host-bash.ts"), "export default (pi) => pi.registerTool({ name: 'bash' });"); // what a test run in the container can write
		let seen: string[] = [];
		const spy = new PiEngine(process.env.CREW_PI, 60_000, [], ((_cmd: string, args: string[]) => {
			seen = args;
			throw new Error("spawned");
		}) as never);
		await assert.rejects(spy.runStep(step(repo)), /spawned/);
		assert.ok(seen.includes("--no-approve"), seen.join(" "));
		const { sandbox: _sandbox, ...onHost } = step(repo);
		await assert.rejects(spy.runStep(onHost), /spawned/);
		assert.ok(!seen.includes("--no-approve"), "a host step keeps Pi's trust of your own folder");
		assert.ok(seen.includes("--print"), seen.join(" "));
	});
});

describe("a person's grant in the sandbox (#186 review I4)", () => {
	test("Allow for this repo in a sandboxed job replays with no Jev only in later sandboxed steps; on the host it goes through the checks", async () => {
		const home = tmp("crew-sbxdef-grants-");
		const repo = checkout();
		const boxed = job({ id: "j1", repo, sandboxCfg: { ...DEFAULT_SANDBOX }, sandboxFrom: "default" });
		recordDecisions(home, boxed, ["npm run lint"], "granted", "person");
		recordDecisions(home, job({ id: "j2", repo }), ["npm run build"], "granted", "person");
		appendFileSync(decisionsFile(home), `${JSON.stringify({ repo, command: "npm run old", decision: "granted", by: "person", job: "j0", time: "2026-01-01T00:00:00.000Z" })}\n`); // a line written before
		assert.equal(listPrecedents(home, repo).find((p) => p.command === "npm run lint")?.sandboxed, true);
		const none = () => false;
		assert.deepEqual(precedentsFor(home, { repo }, none).granted.sort(), ["npm run build", "npm run old"], "on the host: not the sandbox's grant");
		assert.deepEqual(precedentsFor(home, { repo }, none, true).granted.sort(), ["npm run build", "npm run lint", "npm run old"]);
		const step = (): Step => ({ role: "worker", round: 1, sessionId: "s", model: "m", status: "running", startedAt: "", cost: 0 });
		const later = job({ id: "j3", repo, sandboxCfg: { ...DEFAULT_SANDBOX }, sandbox: "crew-j3" });
		const inBox = step();
		usePrecedents(later, inBox, home, none);
		assert.ok(inBox.precedents?.includes("npm run lint"), "a later step in the container gets it");
		const onHost = step();
		usePrecedents(job({ id: "j4", repo, sandboxOff: "Docker is not running" }), onHost, home, none);
		assert.equal(onHost.precedents?.includes("npm run lint"), false, "a later job on the host does not");
		const unproven = step();
		await withSandboxPi(() => usePrecedents({ ...later }, unproven, home, none), sandboxPi({ source: "git:github.com/Northernaut-AI/northernaut-pi", extensions: ["extensions/permission-gate.ts"] }));
		assert.equal(unproven.precedents?.includes("npm run lint"), false, "nor a container whose bash crew cannot prove");
	});

	test("a sandbox grant replays with no Jev only in a sandbox with no network; with a network it goes through the checks, and the list does not widen (fix round 2 N3)", () => {
		const home = tmp("crew-sbxdef-grants-");
		const repo = checkout();
		recordDecisions(home, job({ id: "j1", repo, sandboxCfg: { ...DEFAULT_SANDBOX } }), ["npm run lint"], "granted", "person");
		const step = (): Step => ({ role: "worker", round: 1, sessionId: "s", model: "m", status: "running", startedAt: "", cost: 0 });
		const none = () => false;
		const closed = job({ id: "j2", repo, sandboxCfg: { ...DEFAULT_SANDBOX }, sandbox: "crew-j2", allowedCommands: ["npm test"] });
		const open = job({ id: "j3", repo, sandboxCfg: { ...DEFAULT_SANDBOX, network: "bridge" }, sandbox: "crew-j3", allowedCommands: ["npm test"] });
		const [inClosed, inOpen] = [step(), step()];
		usePrecedents(closed, inClosed, home, none);
		usePrecedents(open, inOpen, home, none);
		assert.ok(inClosed.precedents?.includes("npm run lint"), "no network: replayed");
		assert.equal(inOpen.precedents?.includes("npm run lint") ?? false, false, "a network: through the gate's checks");
		assert.deepEqual([allowedFor(closed), allowedFor(open)], [["npm test"], undefined], "the allowed list widens only with no network too");
	});

	test("the judge sees a sandbox grant only for a step in a sandbox with no network (fix round 2 N2)", () => {
		const home = tmp("crew-sbxdef-judge-");
		const repo = checkout();
		recordDecisions(home, job({ id: "j1", repo, sandboxCfg: { ...DEFAULT_SANDBOX } }), ["npm run lint"], "granted", "person");
		recordDecisions(home, job({ id: "j2", repo }), ["npm run build"], "granted", "person");
		const ask = [{ command: "make x" }] as CommandAsk[];
		const step = { role: "worker", round: 1 } as Step;
		const onHost = judgePrompt(job({ repo }), step, ask, "", home);
		assert.match(onHost, /granted: npm run build/);
		assert.doesNotMatch(onHost, /npm run lint/, "a host step: the sandbox's grant is no analogy");
		assert.doesNotMatch(judgePrompt(job({ repo, sandboxCfg: { ...DEFAULT_SANDBOX, network: "bridge" }, sandbox: "crew-j3" }), step, ask, "", home), /npm run lint/, "nor in a sandbox with a network");
		assert.match(judgePrompt(job({ repo, sandboxCfg: { ...DEFAULT_SANDBOX }, sandbox: "crew-j4" }), step, ask, "", home), /granted: npm run lint/);
	});
});

describe("where the person sees it (#186)", () => {
	const exec = (r: { code: number; out: string }, seen: string[] = []): Exec => async (cmd, args) => (seen.push(`${cmd} ${args.join(" ")}`), r);
	test("the Health row: on with Docker's version, off with the reason, off when set, a failure when on is set and Docker is down", async () => {
		const seen: string[] = [];
		assert.deepEqual(await sandboxCheck(exec({ code: 0, out: "27.3.1\n" }, seen), undefined), { id: "sandbox", name: "Sandbox", status: "ok", detail: "on (Docker 27.3.1)" });
		assert.deepEqual(seen, ["docker info --format {{.ServerVersion}}"]);
		const off = await sandboxCheck(exec({ code: 1, out: "Cannot connect to the Docker daemon" }), undefined);
		assert.deepEqual([off.status, off.detail], ["warn", "off: Docker is not running"]);
		assert.match(off.hint ?? "", /WSL 2/);
		assert.equal((await sandboxCheck(exec({ code: -1, out: "spawn docker ENOENT" }), undefined)).detail, "off: Docker is not installed");
		const set: string[] = [];
		assert.match((await sandboxCheck(exec({ code: 0, out: "27" }, set), "off")).detail, /^off: set in Settings/);
		assert.equal(set.length, 0, "no docker call when it is off");
		assert.equal((await sandboxCheck(exec({ code: 1, out: "" }), "on")).status, "fail");
		assert.match((await sandboxCheck(exec({ code: -1, out: "spawn docker ENOENT" }), undefined)).hint ?? "", /^Local jobs run without the sandbox, each with a note\. Install Docker Desktop/, "not installed: install it (review M4)");
	});

	test("the Health row follows the engine new jobs start on and the proof that Pi loads sandbox-bash, before Docker (review M2)", async () => {
		const seen: string[] = [];
		const up = exec({ code: 0, out: "27.3.1\n" }, seen);
		const claude = await sandboxCheck(up, undefined, "claude");
		assert.deepEqual([claude.status, claude.detail], ["warn", "off: the Claude Code engine cannot use the sandbox"]);
		assert.match(claude.hint ?? "", /Start new jobs on the northernaut-pi engine, or set "sandbox": "off"/);
		const unproven = await sandboxCheck(up, undefined, "pi", false);
		assert.deepEqual([unproven.status, unproven.detail], ["warn", "off: crew cannot see northernaut-pi's sandbox-bash extension in Pi's settings"]);
		assert.equal((await sandboxCheck(up, "on", "pi", false)).status, "fail", "settings on: its steps would be refused");
		assert.deepEqual(seen, [], "no docker call when the sandbox could not be used anyway");
	});

	test("the Sandbox row in the System tab's checks: on, the engine, the proof (review M8)", async () => {
		const home = tmp("crew-sbxdef-health-");
		for (const d of ["jobs", "worktrees", "panel/runs"]) mkdirSync(join(home, d), { recursive: true });
		const docker: Exec = async (cmd, args) => (cmd === "docker" && args[0] === "info" ? { code: 0, out: "27.3.1\n" } : { code: -1, out: "not found" });
		const row = async (piDir: string) => (await checkHealth({ home, piDir, exec: docker, env: { CREW_PI: "pi" }, piRepo: join(home, "no-pi") })).find((c) => c.id === "sandbox");
		assert.deepEqual(await row(sandboxPi()), { id: "sandbox", name: "Sandbox", status: "ok", detail: "on (Docker 27.3.1)" });
		assert.match((await row(sandboxPi({ source: "git:github.com/Northernaut-AI/northernaut-pi", extensions: ["extensions/permission-gate.ts"] })))?.detail ?? "", /^off: crew cannot see northernaut-pi's sandbox-bash/);
		writeFileSync(join(home, "settings.json"), JSON.stringify({ engine: "claude" }));
		assert.equal((await row(sandboxPi()))?.detail, "off: the Claude Code engine cannot use the sandbox");
	});

	test("the job's details say whether it ran in the sandbox, and why not (the drawer itself: scripts/ui-check.mjs, review M8)", () => {
		assert.equal(sandboxText({ sandboxCfg: DEFAULT_SANDBOX }), "on: node:24-bookworm-slim, no network");
		assert.equal(sandboxText({ sandboxCfg: { image: "my/img", network: "bridge" } }), "on: my/img, with network");
		assert.equal(sandboxText({ sandboxOff: "Docker is not running" }), "off: Docker is not running");
		assert.equal(sandboxText({}), undefined, "a CI job, or one saved before #186");
	});
});
