import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TEST_FILE, TEST_SETUP } from "../ci-checks.ts";
import type { SandboxConfig } from "../config.ts";
import { alive } from "../panel/proc.ts";
import { removeSandbox, testRunnerFor, type DockerCli } from "../sandbox.ts";
import type { Job, TestRunner } from "../types.ts";
import { TRIAL_STEP_TIMEOUT_MS } from "./trial.ts";
import type { ImproveRun } from "./types.ts";

/**
 * crew improve's test check (#187, ADR 0026): the repo's test command, in a sandbox container of its own, never on the host. Moved out of
 * src/improve/index.ts for the file limit.
 */

/** The files of `changed` that make a pass of the test command prove nothing (#81): test setup, `product-pack.yml`, a deleted test file. */
export function testSetupChanged(changed: string[], cwd: string): string[] {
	return changed.filter((f) => TEST_SETUP.test(f) || /(^|\/)product-pack\.yml$/.test(f) || (TEST_FILE.test(f) && !existsSync(join(cwd, f))));
}

/**
 * Runs `command` in container `crew-<name>-tests` with the trial step's time limit, and removes the container after. A run that does not
 * finish, or a container that does not start, throws: the sample is then not scored.
 */
export async function testsPass(trial: Job, name: string, sandbox: SandboxConfig, command: string, docker: DockerCli): Promise<boolean> {
	const box: Job = { ...trial, id: `${name}-tests`, sandboxCfg: sandbox };
	const noHost: TestRunner = () => Promise.reject(new Error("crew improve never runs a test command on the host"));
	try {
		return (await testRunnerFor(box, noHost, docker, TRIAL_STEP_TIMEOUT_MS)(trial.repo, command)).exitCode === 0;
	} finally {
		if (box.sandbox) await removeSandbox(box.sandbox, docker);
	}
}

/**
 * A killed run (Ctrl-C, a crash) never removed its containers: its trial and test containers (`crew-<run>-...`) stay, and its file says
 * running. Before a sandboxed run, each run whose recorded process is gone loses its containers and is marked failed, as `crew bench` does
 * with its trials. A run file without a `pid` (older crew) is left alone: crew cannot tell whether it still runs. Errors go in `note`.
 */
export async function sweepDeadRuns(dir: string, self: string, docker: DockerCli): Promise<string | undefined> {
	const notes: string[] = [];
	for (const f of existsSync(dir) ? readdirSync(dir).filter((x) => /^i[a-z0-9]+\.json$/.test(x)) : []) {
		const id = f.slice(0, -5);
		let dead: ImproveRun;
		try {
			dead = JSON.parse(readFileSync(join(dir, f), "utf8")) as ImproveRun;
		} catch {
			continue; // half written or broken: no live run owns it
		}
		if (id === self || dead.status !== "running" || !dead.pid || alive(dead.pid, dead.createdAt)) continue;
		const ps = await docker.run(["ps", "-a", "--filter", `name=^crew-${id}-`, "--format", "{{.Names}}"]);
		if (ps.code !== 0) {
			notes.push(`${id}: could not list its containers: ${ps.stderr.trim().split("\n").pop()}`);
			continue;
		}
		const names = ps.stdout.split("\n").map((n) => n.trim()).filter((n) => n.startsWith(`crew-${id}-`));
		const errors: string[] = [];
		for (const n of names) await removeSandbox(n, docker).catch((e: Error) => errors.push(e.message));
		if (errors.length) notes.push(...errors);
		else writeFileSync(join(dir, f), JSON.stringify({ ...dead, status: "failed", note: "its process ended before the run did; the next run removed its containers" }, null, 2));
	}
	return notes.length ? notes.join("; ") : undefined;
}
