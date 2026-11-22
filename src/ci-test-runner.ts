import { spawn } from "node:child_process";
import { scrubbedEnv } from "./actions.ts";
import { TEST_TIMEOUT_MS } from "./config.ts";
import { killOrphans, killTree, withoutGitLogin } from "./engine.ts";
import type { TestRunner } from "./types.ts";

// Moved from src/ci.ts (#394): the repo's test command, as its own CI would run it.

const TEST_OUTPUT_CHARS = 4000;

/**
 * Runs the repo's test command as its own CI would: through the platform shell (sh; cmd.exe on Windows).
 * Output goes to crew's stderr (the job log), never into the result. A timeout is an error, not a failing test.
 */
export const shellTestRunner: TestRunner = (repo, command) =>
	new Promise((resolve, reject) => {
		const started = Date.now() - 1000;
		const child = spawn(command, {
			cwd: repo, shell: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
			// CI=1: runners that watch for changes outside CI (react-scripts, jest/vitest --watch) exit after one run.
			detached: process.platform !== "win32", env: { ...withoutGitLogin(scrubbedEnv()), CI: "1" }, // worker code on the host: no git login of yours (review I5)
		});
		// Shown as it runs. The end is kept: a local job hands it to the worker.
		let output = "";
		const keep = (d: Buffer) => {
			process.stderr.write(d);
			output = (output + d).slice(-TEST_OUTPUT_CHARS);
		};
		child.stdout.on("data", keep);
		child.stderr.on("data", keep);
		const timer = setTimeout(() => {
			killTree(child.pid);
			reject(new Error(`test command timed out after ${TEST_TIMEOUT_MS / 60_000} min: ${command}`));
		}, TEST_TIMEOUT_MS);
		child.on("error", (e) => {
			clearTimeout(timer);
			reject(e);
		});
		const finish = (code: number | null) => {
			clearTimeout(timer);
			resolve({ exitCode: code ?? 1, output });
		};
		let closed = false;
		child.on("close", (code) => {
			closed = true;
			finish(code);
		});
		// A server the tests left running holds the pipes open, so "close" may never come. It holds its port too: stop the whole process tree.
		// Only when "close" never came: after it, the pid may already belong to another process (Windows reuses them).
		child.on("exit", (code) => setTimeout(() => {
			if (!closed) killOrphans(child.pid, started);
			finish(code);
		}, 2000));
	});
