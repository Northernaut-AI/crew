import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Actions } from "./types.ts";

/**
 * Runs a command. With `echo`, output is also streamed to the console, but through pipes,
 * not the terminal: Sphinx then prints a browser link instead of a terminal prompt
 * (Git Bash cannot pass typing through to Ubuntu).
 */
function run(cmd: string, args: string[], cwd: string, echo = false): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(cmd, args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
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
		child.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`${cmd} ${args.join(" ")} -> ${code}: ${err.trim() || out.trim()}`))));
	});
}

/** Real git and GitHub actions. Pushing goes through `git spush`, so the Sphinx check runs. */
export class GitActions implements Actions {
	async prepareBranch(repo: string, branch: string): Promise<void> {
		const dirty = await run("git", ["status", "--porcelain"], repo);
		if (dirty) throw new Error(`Working tree in ${repo} has uncommitted changes; commit or stash them first`);
		await run("git", ["switch", "main"], repo);
		await run("git", ["pull", "--ff-only"], repo).catch(() => undefined);
		await run("git", ["switch", "-c", branch], repo);
	}

	async hasCommits(repo: string, branch: string): Promise<boolean> {
		const n = await run("git", ["rev-list", "--count", `main..${branch}`], repo);
		return Number(n) > 0;
	}

	async pushAndOpenPr(repo: string, branch: string, title: string, body: string): Promise<string> {
		// Shown live: Sphinx prints the questionnaire link here. Open it in a browser to answer.
		await run("git", ["spush", "-u", "origin", branch], repo, true);
		const bodyFile = join(tmpdir(), `crew-pr-${Date.now()}.md`);
		writeFileSync(bodyFile, body);
		return run("gh", ["pr", "create", "--base", "main", "--head", branch, "--title", title, "--body-file", bodyFile], repo);
	}
}
