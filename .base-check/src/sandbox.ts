import { spawn } from "node:child_process";
import { readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, posix, resolve, win32 } from "node:path";
import { run } from "./actions.ts";
import { DEFAULT_SANDBOX, SAFE_ARG, SAFE_PATH, type CrewConfig, type SandboxConfig, sandboxSetBy, TEST_TIMEOUT_MS } from "./config.ts";
import { extensionArgs, SANDBOX_UNPROVEN } from "./engine.ts";
import { sandboxBashProven } from "./gate-proof.ts";
import { fromOthersIssue } from "./store.ts";
import type { Engine, Job, TestRunner } from "./types.ts";

/**
 * Per-job Docker sandbox for local steps (`.crew.json` `sandbox`; with none, DEFAULT_SANDBOX when Docker answers, #186).
 * Pi stays on the host; the northernaut-pi sandbox-bash extension runs Pi's `bash` tool in this
 * container (`docker exec`) when the step env has CREW_SANDBOX (container) and CREW_SANDBOX_ROOT
 * (host folder mounted at /work). One container per job (or per improve trial worktree), started
 * before a step, removed whenever the job stops (also while it waits for a human). `--ci` jobs ignore it:
 * fix-runner already isolates them. `.git` is read-only in the container, so a command cannot plant a hook or
 * config that a later host `git` command runs; crew commits the agents' changes on the host instead.
 */
export interface DockerCli {
	/** `timeoutMs`: how long it may run (default: 30 s for `info`, 10 min otherwise); then `code` is -1. */
	run(args: string[], timeoutMs?: number): Promise<{ code: number; stdout: string; stderr: string }>;
}

/** The real `docker`: an args array, no shell, hidden window on Windows. */
export const dockerCli: DockerCli = {
	run: (args, timeoutMs) =>
		new Promise((resolve) => {
			// `info` answers at once or the daemon is down; `run` may pull the image first.
			const child = spawn("docker", args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs ?? (args[0] === "info" ? 30_000 : 10 * 60_000) });
			let stdout = "";
			let stderr = "";
			child.stdout.on("data", (d) => (stdout = (stdout + d).slice(-4000)));
			child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-4000)));
			child.on("error", (e) => resolve({ code: -1, stdout, stderr: e.message }));
			child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
		}),
};

const lastLine = (s: string) => s.trim().split(/\r?\n/).at(-1) ?? "";

/** How the job's git folder is mounted: a checkout's `.git` folder, or a worktree's shared git folder (crew board, improve). */
export type GitMount = { kind: "dir" } | { kind: "worktree"; commonDir: string; worktreeName: string };

/** Docker's -v splits on ':' (past a drive letter), so a path with one would mount something else. */
function assertMountPath(p: string): void {
	if (!SAFE_PATH.test(p) || !/^([A-Za-z]:)?[^:]*$/.test(p) || p.startsWith("-")) throw new Error(`unsafe sandbox folder: ${p}`);
}

/**
 * `docker run` arguments for a job container: no network (unless `bridge`), no capabilities, the folder at /work.
 * `git`: `.git` read-only (and for a worktree, the shared git folder read-only at /repo.git). safe.directory is
 * always `*`, because the container user is not the folder's owner on every host.
 * `user` (POSIX hosts): run as the host user, so files the commands write belong to you and a folder only you
 * may write stays writable without root's capabilities.
 */
export function sandboxRunArgs(name: string, root: string, cfg: { image: string; network: string }, git?: GitMount, user?: string): string[] {
	if (!SAFE_ARG.test(name) || name.startsWith("-")) throw new Error(`unsafe sandbox container name: ${name}`);
	assertMountPath(root);
	const dotGit = (/^[A-Za-z]:[\\/]/.test(root) ? win32 : posix).join(root, ".git");
	const gitArgs: string[] = [];
	if (git) gitArgs.push("-v", `${dotGit}:/work/.git:ro`); // a worktree's .git file too: rewritten, it could point host git at a planted folder
	if (git?.kind === "worktree") {
		assertMountPath(git.commonDir);
		if (!/^[A-Za-z0-9._-]+$/.test(git.worktreeName) || /^\.+$/.test(git.worktreeName)) throw new Error(`unsafe worktree name: ${git.worktreeName}`);
		gitArgs.push("-v", `${git.commonDir}:/repo.git:ro`, "-e", `GIT_DIR=/repo.git/worktrees/${git.worktreeName}`, "-e", "GIT_WORK_TREE=/work");
	}
	return [
		"run", "-d", "--rm", "--name", name, "--network", cfg.network, "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
		...(user ? ["--user", user, "-e", "HOME=/tmp"] : []),
		"-e", "GIT_CONFIG_COUNT=1", "-e", "GIT_CONFIG_KEY_0=safe.directory", "-e", "GIT_CONFIG_VALUE_0=*",
		"-v", `${root}:/work`, ...gitArgs, "-w", "/work", cfg.image, "sleep", "infinity",
	];
}

/**
 * `root`'s git: a `.git` folder or a worktree (`.git` file). Anything else is refused: without `.git` at /work the
 * container could `git init /work` and plant a config (a filter driver) that host git runs at crew's `git add -A`.
 * So the job folder must be the repository's top folder, never a subfolder of a repo.
 */
export async function gitMount(root: string): Promise<GitMount> {
	let st;
	try {
		st = statSync(join(root, ".git"));
	} catch {
		throw new Error(`sandbox needs the repository's top folder (${root} has no .git)`);
	}
	if (st.isDirectory()) return { kind: "dir" };
	const [commonDir, gitDir] = (await run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir", "--git-dir"], root)).split(/\r?\n/);
	// resolve(): git prints C:/... on Windows, join gives C:\...
	if (!commonDir || !gitDir || resolve(dirname(gitDir)) !== resolve(commonDir, "worktrees")) throw new Error(`${root}: .git is a file but not a git worktree (${gitDir})`);
	// Resolved as the root is: a git folder named through a link (macOS /var) would mount another path than the one the .git file names (#60).
	return { kind: "worktree", commonDir: resolve(sandboxRoot(commonDir)), worktreeName: basename(gitDir) };
}

/** A name git opens as `.git`: case-insensitive filesystems (Windows, macOS), Windows' trailing dots and spaces, 8.3 short names (northernaut-pi gate rule). */
export const isGitDirName = (name: string): boolean => /^(\.git[. ]*|git~\d+)$/i.test(name);

/**
 * Every `.git` (folder or file, any spelling git opens as one) below `root`, not the root's own; links are not followed. The read-only mount covers
 * only the top-level `.git`: a repo bash creates below /work can hold a `core.fsmonitor` that host git runs once
 * crew's `git add -A` tracks it as a gitlink.
 */
export function nestedGitDirs(root: string, rel = ""): string[] {
	const found: string[] = [];
	let entries;
	try {
		entries = readdirSync(join(root, rel), { withFileTypes: true });
	} catch (e) {
		if (!rel && (e as NodeJS.ErrnoException).code === "ENOENT") return []; // no checkout: nothing to commit either
		throw e; // any other read error stops the job: never commit what was not checked
	}
	for (const e of entries) {
		const path = join(rel, e.name);
		if (isGitDirName(e.name)) {
			if (rel) found.push(path);
		} else if (e.isDirectory()) found.push(...nestedGitDirs(root, path));
	}
	return found;
}

/** `uid:gid` on POSIX hosts (with no capabilities, root in the container cannot write a folder it does not own). */
export function hostUser(): string | undefined {
	return process.platform !== "win32" && process.getuid && process.getgid ? `${process.getuid()}:${process.getgid()}` : undefined;
}

/** Before any container starts (`docker run` may pull an image for minutes): an engine that cannot use the sandbox fails here. `from`: who chose it (`sandboxSetBy`). */
export function assertSandboxEngine(engine: Engine, from?: Job["sandboxFrom"]): void {
	if (engine.sandbox === false) throw new Error(`${engine.constructor.name} does not support the sandbox yet; ${sandboxSetBy(from)}, or use the default engine`);
}

/** Why Docker cannot run a sandbox, from `docker info`'s exit code and error output, or undefined when it can. The Health row says the same. */
export const dockerProblem = (code: number, err: string): string | undefined => (code === 0 ? undefined : /ENOENT/.test(err) ? "Docker is not installed" : "Docker is not running");

export type DockerProbe = { version: string } | { problem: string };
const probes = new WeakMap<DockerCli, Promise<DockerProbe>>();
/**
 * Docker's server version, or why it cannot run a sandbox (#186): `docker info` within 5 s, asked once per process for each DockerCli. A
 * `docker` that could not be asked at all (its run rejected) is not kept, so the next job asks again (review M3).
 */
export function probeDocker(docker: DockerCli = dockerCli): Promise<DockerProbe> {
	let probe = probes.get(docker);
	if (!probe) {
		probe = askDocker(docker).catch((e: unknown) => {
			probes.delete(docker);
			return { problem: `crew could not ask Docker (${e instanceof Error ? e.message : e})` };
		});
		probes.set(docker, probe);
	}
	return probe;
}

/** The version from `{{.ServerVersion}}`; with none (podman as `docker` has no such field, review M3), a plain `docker info` decides. */
async function askDocker(docker: DockerCli): Promise<DockerProbe> {
	const r = await docker.run(["info", "--format", "{{.ServerVersion}}"], 5000);
	const version = r.code === 0 ? r.stdout.trim() : "";
	if (version) return { version };
	if (dockerProblem(r.code, r.stderr) === "Docker is not installed") return { problem: "Docker is not installed" };
	const plain = await docker.run(["info"], 5000);
	const problem = dockerProblem(plain.code, plain.stderr);
	return problem ? { problem } : { version: "version unknown" };
}

export async function assertDocker(docker: DockerCli = dockerCli): Promise<void> {
	const info = await docker.run(["info"]);
	if (info.code !== 0) throw new Error(`sandbox is configured but Docker is not available: ${lastLine(info.stderr) || `docker info exited ${info.code}`}`);
}

/**
 * The host folder mounted at /work and passed as CREW_SANDBOX_ROOT: Pi's cwd, which sandbox-bash maps under the root
 * without resolving links. Off Windows that cwd is the kernel-resolved path, so links are resolved here too; on
 * Windows a child's cwd stays as given (junctions are not resolved), so the path is used as given.
 */
export function sandboxRoot(repo: string, platform: NodeJS.Platform = process.platform): string {
	if (platform === "win32") return repo;
	try {
		return realpathSync(repo);
	} catch {
		return repo; // missing folder: the step fails on its own
	}
}

/** Starts `crew-<id>` with `repo` at /work, reuses it if it is running, replaces it if it is stopped. Returns its name. */
export async function ensureSandbox(job: Pick<Job, "id" | "repo">, cfg: SandboxConfig, docker: DockerCli = dockerCli): Promise<string> {
	const name = `crew-${job.id}`;
	const root = sandboxRoot(job.repo);
	const args = sandboxRunArgs(name, root, cfg, await gitMount(root), hostUser());
	await assertDocker(docker);
	const state = await docker.run(["inspect", "-f", "{{.State.Running}}", name]);
	if (state.code === 0 && state.stdout.trim() === "true") return name;
	if (state.code === 0) await removeSandbox(name, docker);
	let started = await docker.run(args);
	if (started.code !== 0 && /already in use/i.test(started.stderr)) {
		// A container of that name appeared since inspect (or was still being removed): replace it, once.
		await removeSandbox(name, docker);
		started = await docker.run(args);
	}
	if (started.code !== 0) throw new Error(`could not start sandbox container ${name}: ${lastLine(started.stderr) || `docker run exited ${started.code}`}`);
	return name;
}

/** Removes the container and anything still running in it (a timed-out `docker exec` leaves its command running). */
export async function removeSandbox(name: string, docker: DockerCli = dockerCli): Promise<void> {
	const r = await docker.run(["rm", "-f", name]);
	if (r.code !== 0 && !/no such container|removal of container .* is already in progress/i.test(r.stderr)) throw new Error(`could not remove sandbox container ${name}: ${lastLine(r.stderr)}`);
}

/**
 * Removes the job's container whenever the job stops, also while it waits for a human: a command a step left
 * running in the background must not change the checkout under review. The next step starts a new one.
 * A removal error goes in the note (the container name stays, so the next stop tries again); it never hides the result.
 */
export async function releaseSandbox(job: Job, docker: DockerCli = dockerCli): Promise<void> {
	if (!job.sandbox) return;
	try {
		await removeSandbox(job.sandbox, docker);
		delete job.sandbox;
	} catch (e) {
		job.note = `${job.note ? `${job.note}; ` : ""}${e instanceof Error ? e.message : e}`;
	}
}

/**
 * Before each local step: the job's container is running, or the step does not start. Sets `job.sandbox`.
 * The sandbox settings are copied to the job at its first step and never read from `.crew.json` again:
 * the worker can edit that file, and must not turn the sandbox off, give a later container a network or image, or move a job that runs
 * on the host into a container of its own image (and the allowed list).
 */
export async function prepareSandbox(job: Job, cfg: CrewConfig, docker: DockerCli = dockerCli, engine?: Engine): Promise<void> {
	if (job.ci) return;
	if (!job.sandboxCfg) {
		// Decided once (review I2): a job decided off, or past its first step on the host, stays there, whatever `.crew.json` says now.
		if (job.sandboxOff || ranWork(job)) return;
		if (!cfg.sandbox) return defaultSandbox(job, cfg, docker, engine);
		job.sandboxCfg = { image: cfg.sandbox.image, network: cfg.sandbox.network };
		if (cfg.sandboxFrom) job.sandboxFrom = cfg.sandboxFrom;
	}
	job.sandboxCfg = sandboxCfgOf(job); // fix round 3 N5 and review N7: a fix job's .crew.json may switch the container on, never pick its image or network
	if (engine) assertSandboxEngine(engine, job.sandboxFrom);
	// Fix round 2 N4: PiEngine refuses an unproven sandboxed step anyway; say so before a container starts (an image pull can take minutes).
	if (!sandboxBashProven(process.env, job.repo)) throw new Error(SANDBOX_UNPROVEN);
	job.sandbox = await ensureSandbox(job, job.sandboxCfg!, docker);
}

/**
 * The sandbox a job's steps run in (fix round 3 N5): its recorded `sandboxCfg`, except that a fix job (`pushTo`) never takes image or
 * network from the PR head's `.crew.json`: it gets the person's settings sandbox (`sandboxFrom` "settings", recorded at the decision)
 * or DEFAULT_SANDBOX. Also for a job saved before that rule, and for crew improve's trials (#251).
 */
export const sandboxCfgOf = (job: Pick<Job, "pushTo" | "sandboxFrom" | "sandboxCfg">): SandboxConfig | undefined =>
	job.sandboxCfg && job.pushTo && job.sandboxFrom !== "settings" ? { ...DEFAULT_SANDBOX } : job.sandboxCfg;

/** Why a job that ran in the sandbox cannot run in one now, or undefined: its engine, the proof that Pi's bash runs in it (in `repo`), or Docker. `crew bench` and `crew improve` (#186 review I5, #251). */
export async function whyNoSandbox(engine: Engine, repo: string, docker: DockerCli): Promise<string | undefined> {
	if (engine.sandbox === false) return "its engine cannot use the sandbox";
	if (!sandboxBashProven(process.env, repo)) return "crew cannot see northernaut-pi's sandbox-bash extension in Pi's settings";
	const probe = await probeDocker(docker);
	return "problem" in probe ? probe.problem : undefined;
}

/** A step other than the triager's or the picker's (neither has bash, ADR 0037) ran: the job's sandbox was decided, and its setup finished. */
export const ranWork = (job: Pick<Job, "steps">) => job.steps.some((s) => s.role !== "triager" && s.role !== "picker");

/**
 * The default sandbox (#186), decided once, at a local job's first step (a triager step does not count: it has no bash): DEFAULT_SANDBOX
 * when Docker answers and the job's engine and profile can use it. Else the job runs on the host, as before #186, with the reason in
 * `sandboxOff` and in its first stop's note: a default that cannot be met never fails a job. Settings `off`: no note. A job saved before
 * #186 (it has steps), or a config read with no settings (`sandboxDefault` absent), never gets one.
 */
async function defaultSandbox(job: Job, cfg: CrewConfig, docker: DockerCli, engine?: Engine): Promise<void> {
	if (!cfg.sandboxDefault) return;
	if (cfg.sandboxDefault === "off") {
		job.sandboxOff = "set in Settings";
		return;
	}
	if (engine?.sandbox === false || extensionArgs().length) return runsOnHost(job, engine?.sandbox === false ? "this job's engine cannot use the sandbox" : "the crew-plain profile turns off the sandbox-bash extension", "Set");
	// #186 review C1: a default the steps could not keep (PiEngine refuses an unproven sandboxed step) is the host, with the reason.
	if (!sandboxBashProven(process.env, job.repo)) return runsOnHost(job, "crew cannot see northernaut-pi's sandbox-bash extension in Pi's settings", "Install northernaut-pi in Pi with sandbox-bash on, or set");
	const probe = await probeDocker(docker);
	if ("problem" in probe) return runsOnHost(job, probe.problem, probe.problem === "Docker is not installed" ? "Install Docker (Docker Desktop on Windows and macOS), or set" : "Start Docker Desktop, or set");
	job.sandboxCfg = { ...DEFAULT_SANDBOX };
	job.sandboxFrom = "default";
	const why = await startDefault(job, job.sandboxCfg, docker);
	if (!why) return;
	const name = job.sandbox;
	for (const k of ["sandbox", "sandboxCfg", "sandboxFrom"] as const) delete job[k]; // nothing ran in it yet: the host, as with Docker down
	runsOnHost(job, why, "Fix that, or set");
	if (name) await removeSandbox(name, docker).catch((e: unknown) => (job.startNote += `; ${e instanceof Error ? e.message : e}: remove it with docker rm -f ${name}`));
}

/**
 * Starts the default container and checks, once, that it can write the job's folder (review I3): rootless Docker or podman, or a Mac's
 * file sharing (#60), can start it with /work read-only to the container user, and every command would then fail. Returns why it cannot
 * be used, or undefined. Before the start, a note when Docker must first pull the image (review M7): the step waits on it.
 */
async function startDefault(job: Job, cfg: SandboxConfig, docker: DockerCli): Promise<string | undefined> {
	try {
		if ((await docker.run(["image", "inspect", "--format", "{{.Id}}", cfg.image], 30_000)).code !== 0) console.error(`crew: pulling the sandbox image ${cfg.image}; the first step waits until Docker has it (once per machine)`);
		job.sandbox = await ensureSandbox(job, cfg, docker);
	} catch (e) {
		return `the sandbox could not start (${e instanceof Error ? e.message : e})`;
	}
	const probe = await docker.run(["exec", "-w", "/work", job.sandbox, "sh", "-c", 'f=$(mktemp -p /work .crew-probe.XXXXXX) && rm -f "$f"'], 30_000);
	return probe.code === 0 ? undefined : `the sandbox container cannot write the job's folder (${lastLine(probe.stderr) || `exit ${probe.code}`}; for example rootless Docker or podman, or macOS file sharing, #60)`;
}

function runsOnHost(job: Job, why: string, fix: string): void {
	job.sandboxOff = why;
	job.startNote = [job.startNote, `${why}, so this job runs without the sandbox. ${fix} "sandbox": "off" in crew's settings.json to hide this note`].filter(Boolean).join("; ");
}

/**
 * Whether the job's next step really runs in a container (#186 review C1): one started for it (`job.sandbox`, which a stop removes), and
 * the proof that Pi's `bash` runs there. Never `sandboxCfg` alone: what widens the gate's list keys on this.
 */
export const inSandbox = (job: Job, env: NodeJS.ProcessEnv = process.env): boolean => !!job.sandbox && !!job.sandboxCfg && sandboxBashProven(env, job.repo);

/** `inSandbox` with no network: where a grant given in the sandbox replays with no Jev (fix round 2 N3; with a network a copied .env can leave). */
export const inSandboxNoNetwork = (job: Job): boolean => inSandbox(job) && job.sandboxCfg?.network === "none";

/**
 * Whether the sandbox widens the gate's list for this step (#69): `inSandboxNoNetwork`. A sandbox crew chose (the default, or
 * settings `on`) widens it for `crew run` jobs only; a board job acts on other people's text, so it gets the list only when its repo
 * chose the sandbox in `.crew.json`, as before #186 (review I1). A fix job reads `.crew.json` from the PR's head, which the PR's author
 * wrote, so only your settings `on` widens it (fix round 2 O1). Either still runs in the container.
 */
export const sandboxWidens = (job: Job): boolean => inSandboxNoNetwork(job) && (job.pushTo ? job.sandboxFrom === "settings" : !job.sandboxFrom || !fromOthersIssue(job));

/** An improve trial's container: one per trial worktree, named after its folder. */
export async function trialSandbox(cwd: string, cfg: SandboxConfig, docker: DockerCli = dockerCli): Promise<{ name: string; root: string }> {
	return { name: await ensureSandbox({ id: basename(cwd), repo: cwd }, cfg, docker), root: sandboxRoot(cwd) };
}

/**
 * Where crew runs a job's test command itself: in the job's container for a sandbox job, never on the host, because the worker can
 * edit what the command runs (#76). The container starts again if a stop removed it. `CI=1`, as on the host. `timeoutMs`: crew improve's
 * test check takes the trial step's limit (#187).
 */
export const testRunnerFor = (job: Job, host: TestRunner, docker: DockerCli = dockerCli, timeoutMs = TEST_TIMEOUT_MS): TestRunner =>
	!sandboxCfgOf(job) ? host : async (_repo, command) => {
		const name = (job.sandbox = await ensureSandbox(job, sandboxCfgOf(job)!, docker));
		// One stream, in order (exec 2>&1); the same time limit as on the host.
		const r = await docker.run(["exec", "-e", "CI=1", "-w", "/work", name, "sh", "-c", `exec 2>&1\n${command}`], timeoutMs);
		if (r.code < 0 || r.code === 125) {
			await removeSandbox(name, docker).catch(() => undefined); // a timed-out exec leaves its command running in the container
			throw new Error(`test command did not finish in sandbox container ${name}: ${lastLine(r.stderr) || command}`);
		}
		process.stderr.write(r.stdout);
		return { exitCode: r.code, output: r.stdout.slice(-4000) };
	};
