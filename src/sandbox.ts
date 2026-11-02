import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename } from "node:path";
import { SAFE_ARG, SAFE_PATH, type CrewConfig, type SandboxConfig } from "./config.ts";
import type { Job } from "./types.ts";

/**
 * Per-job Docker sandbox for local steps (`.crew.json` `sandbox`, off when absent).
 * Pi stays on the host; the northernaut-pi sandbox-bash extension runs Pi's `bash` tool in this
 * container (`docker exec`) when the step env has CREW_SANDBOX (container) and CREW_SANDBOX_ROOT
 * (host folder mounted at /work). One container per job (or per improve trial worktree), started
 * before a step, removed when the job ends. `--ci` jobs ignore it: fix-runner already isolates them.
 */
export interface DockerCli {
	run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
}

/** The real `docker`: an args array, no shell, hidden window on Windows. */
export const dockerCli: DockerCli = {
	run: (args) =>
		new Promise((resolve) => {
			// `info` answers at once or the daemon is down; `run` may pull the image first.
			const child = spawn("docker", args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: args[0] === "info" ? 30_000 : 10 * 60_000 });
			let stdout = "";
			let stderr = "";
			child.stdout.on("data", (d) => (stdout = (stdout + d).slice(-4000)));
			child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-4000)));
			child.on("error", (e) => resolve({ code: -1, stdout, stderr: e.message }));
			child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
		}),
};

const lastLine = (s: string) => s.trim().split(/\r?\n/).at(-1) ?? "";

/**
 * `docker run` arguments for a job container: no network (unless `bridge`), no capabilities, the folder at /work.
 * `user` (POSIX hosts): run as the host user, so files the commands write belong to you and a folder only you
 * may write stays writable without root's capabilities.
 */
export function sandboxRunArgs(name: string, root: string, cfg: { image: string; network: string }, user?: string): string[] {
	if (!SAFE_ARG.test(name) || name.startsWith("-")) throw new Error(`unsafe sandbox container name: ${name}`);
	// A ':' past a drive letter would split the -v spec and mount something else.
	if (!SAFE_PATH.test(root) || !/^([A-Za-z]:)?[^:]*$/.test(root) || root.startsWith("-")) throw new Error(`unsafe sandbox folder: ${root}`);
	return [
		"run", "-d", "--rm", "--name", name, "--network", cfg.network, "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
		...(user ? ["--user", user, "-e", "HOME=/tmp"] : []),
		"-v", `${root}:/work`, "-w", "/work", cfg.image, "sleep", "infinity",
	];
}

/** `uid:gid` on POSIX hosts (with no capabilities, root in the container cannot write a folder it does not own). */
export function hostUser(): string | undefined {
	return process.platform !== "win32" && process.getuid && process.getgid ? `${process.getuid()}:${process.getgid()}` : undefined;
}

export async function assertDocker(docker: DockerCli = dockerCli): Promise<void> {
	const info = await docker.run(["info"]);
	if (info.code !== 0) throw new Error(`sandbox is configured but Docker is not available: ${lastLine(info.stderr) || `docker info exited ${info.code}`}`);
}

/**
 * The host folder mounted at /work and passed as CREW_SANDBOX_ROOT: the real path, because Pi's cwd is the
 * kernel-resolved folder and sandbox-bash maps cwd under the root without resolving links.
 */
export function sandboxRoot(repo: string): string {
	try {
		return realpathSync(repo);
	} catch {
		return repo; // missing folder: the step fails on its own
	}
}

/** Starts `crew-<id>` with `repo` at /work, reuses it if it is running, replaces it if it is stopped. Returns its name. */
export async function ensureSandbox(job: Pick<Job, "id" | "repo">, cfg: SandboxConfig, docker: DockerCli = dockerCli): Promise<string> {
	const name = `crew-${job.id}`;
	const args = sandboxRunArgs(name, sandboxRoot(job.repo), cfg, hostUser());
	await assertDocker(docker);
	const state = await docker.run(["inspect", "-f", "{{.State.Running}}", name]);
	if (state.code === 0 && state.stdout.trim() === "true") return name;
	if (state.code === 0) await removeSandbox(name, docker);
	const started = await docker.run(args);
	if (started.code !== 0) throw new Error(`could not start sandbox container ${name}: ${lastLine(started.stderr) || `docker run exited ${started.code}`}`);
	return name;
}

/** Removes the container and anything still running in it (a timed-out `docker exec` leaves its command running). */
export async function removeSandbox(name: string, docker: DockerCli = dockerCli): Promise<void> {
	const r = await docker.run(["rm", "-f", name]);
	if (r.code !== 0 && !/no such container/i.test(r.stderr)) throw new Error(`could not remove sandbox container ${name}: ${lastLine(r.stderr)}`);
}

/**
 * Before each local step: the job's container is running, or the step does not start. Sets `job.sandbox`.
 * The sandbox settings are copied to the job at its first step and never read from `.crew.json` again:
 * the worker can edit that file, and must not turn the sandbox off or give a later container a network or image.
 */
export async function prepareSandbox(job: Job, cfg: CrewConfig, docker: DockerCli = dockerCli): Promise<void> {
	if (job.ci) return;
	if (!job.sandboxCfg) {
		if (!cfg.sandbox) return;
		job.sandboxCfg = { image: cfg.sandbox.image, network: cfg.sandbox.network };
	}
	job.sandbox = await ensureSandbox(job, job.sandboxCfg, docker);
}

/** An improve trial's container: one per trial worktree, named after its folder. */
export async function trialSandbox(cwd: string, cfg: SandboxConfig, docker: DockerCli = dockerCli): Promise<{ name: string; root: string }> {
	return { name: await ensureSandbox({ id: basename(cwd), repo: cwd }, cfg, docker), root: sandboxRoot(cwd) };
}
