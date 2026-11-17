import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeOnExit } from "./exit-cleanup.ts";

/**
 * Runs a command without a shell. With `echo`, output is also streamed to the console, but through
 * pipes, not the terminal, so nothing can wait for typing. A failure carries the exit code and stdout (`RunError`).
 * `timeoutMs`: stopped after that long, and a failure that says "timed out" (a hung fetch, review minor).
 */
export function run(cmd: string, args: string[], cwd: string, echo = false, env?: NodeJS.ProcessEnv, timeoutMs?: number): Promise<string> {
	// A repo's core.fsmonitor is a command; -c also reaches nested repos' git processes (GIT_CONFIG_PARAMETERS).
	// ignoreSubmodules=dirty: status does not look inside a nested repo (status calls also pass the flag, which beats .gitmodules).
	if (cmd === "git") args = ["-c", "core.fsmonitor=false", "-c", "diff.ignoreSubmodules=dirty", ...args];
	if (cmd === "gh") env = noFsmonitorEnv(env ?? process.env); // gh runs git itself
	return new Promise((resolve, reject) => {
		const child = spawn(cmd, args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], ...(env ? { env } : {}), ...(timeoutMs ? { timeout: timeoutMs } : {}) });
		let out = "";
		let err = "";
		child.stdout?.on("data", (d) => {
			out += d;
			if (echo) process.stdout.write(d);
		});
		child.stderr?.on("data", (d) => {
			err += d;
			if (echo) process.stderr.write(d);
		});
		child.on("error", reject);
		child.on("close", (code, signal) => {
			const why = code === null && signal && timeoutMs ? `timed out after ${timeoutMs / 1000} s` : code;
			return code === 0 ? resolve(out.trim()) : reject(Object.assign(new Error(`${cmd} ${args.join(" ")} -> ${why}: ${err.trim() || out.trim()}`), { exitCode: code, stdout: out }));
		});
	});
}

/** A command that `run` saw fail: some exit codes are answers (`git merge-tree` exits 1 on a conflict). */
export type RunError = Error & { exitCode: number | null; stdout: string };

/** Never passed to code from the target repo (tests, hooks), which an agent may have written. Defence in depth, not a boundary. */
export const SECRET_ENV = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|PRIVATE_KEY/i;

export function scrubbedEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	return Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET_ENV.test(k)));
}

/** `env` plus core.fsmonitor=false as one more GIT_CONFIG_* entry (kept after any already set), for tools that run git themselves. */
export function noFsmonitorEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const n = /^\d+$/.test(env.GIT_CONFIG_COUNT ?? "") ? Number(env.GIT_CONFIG_COUNT) : 0;
	return { ...env, GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: "core.fsmonitor", [`GIT_CONFIG_VALUE_${n}`]: "false" };
}

/** An empty folder as core.hooksPath, so no repo hook runs (unlike /dev/null, this works on Windows too). */
let noHooksDir: string | undefined;
export const noHooks = () => (noHooksDir ??= removeOnExit(mkdtempSync(join(tmpdir(), "crew-nohooks-"))));

/**
 * Runs `use` with `text` in a new private file, then deletes it (#39). PR bodies hold plans and reviews: they no longer pile up in
 * the shared temp folder with default permissions, and two PRs opened in the same millisecond no longer share one file.
 */
export async function withBodyFile<T>(text: string, use: (file: string) => Promise<T>): Promise<T> {
	const dir = mkdtempSync(join(tmpdir(), "crew-body-"));
	const file = join(dir, "body.md");
	try {
		writeFileSync(file, text, { mode: 0o600 });
		return await use(file);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
