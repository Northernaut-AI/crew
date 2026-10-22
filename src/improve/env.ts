import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { splitArgs, validateCheck } from "./checks.ts";
import { EDITABLE } from "./coach.ts";
import type { Check, Edit, TrialEnv } from "./types.ts";

function run(cmd: string, args: string[], cwd: string, timeoutMs = 120_000): Promise<{ code: number; out: string; err: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(cmd, args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs });
		let out = "";
		let err = "";
		child.stdout.on("data", (d) => (out += d));
		child.stderr.on("data", (d) => (err += d));
		child.on("error", reject);
		child.on("close", (code) => resolve({ code: code ?? 1, out: out.trim(), err: err.trim() }));
	});
}

async function git(args: string[], cwd: string): Promise<string> {
	const r = await run("git", args, cwd);
	if (r.code !== 0) throw new Error(`git ${args.join(" ")} -> ${r.code}: ${r.err}`);
	return r.out;
}

function applyEdit(root: string, edit: Edit): void {
	if (!EDITABLE.test(edit.file)) throw new Error(`not an editable skill file: ${edit.file}`);
	const file = join(root, edit.file);
	const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
	const find = edit.find.replace(/\r\n/g, "\n");
	if (text.split(find).length - 1 !== 1) throw new Error(`find text not unique in ${edit.file}`);
	writeFileSync(file, text.replace(find, edit.replace.replace(/\r\n/g, "\n")));
}

/** On Windows, `sh`/`bash` checks run with Git for Windows' bash (not on PATH outside Git Bash). */
function resolveCommand(word: string): string {
	if (process.platform === "win32" && (word === "sh" || word === "bash")) {
		const gitBash = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
		if (existsSync(gitBash)) return gitBash;
	}
	if (process.platform === "win32" && ["npm", "pnpm"].includes(word)) return `${word}.cmd`;
	return word;
}

/**
 * Trials live in ~/.crew/trials/<name>: git worktrees of the job's repo and copies of the skills.
 * They are left in place for inspection.
 */
export class GitTrialEnv implements TrialEnv {
	private readonly root: string;

	constructor(root = join(process.env.CREW_HOME ?? join(homedir(), ".crew"), "trials")) {
		this.root = root;
		mkdirSync(root, { recursive: true });
	}

	async worktree(repo: string, sha: string, branch: string, name: string): Promise<string> {
		const path = join(this.root, name);
		if (!existsSync(path)) await git(["worktree", "add", "-b", branch, path, sha], repo);
		return path;
	}

	headOf(path: string): Promise<string> {
		return git(["rev-parse", "HEAD"], path);
	}

	async skillsCopy(piRepo: string, name: string, edit?: Edit): Promise<string> {
		const copy = join(this.root, `${name}-pi`);
		if (!existsSync(copy)) cpSync(join(piRepo, "skills"), join(copy, "skills"), { recursive: true });
		if (edit) applyEdit(copy, edit);
		return join(copy, "skills");
	}

	async runCheck(cwd: string, check: Check): Promise<boolean> {
		if (validateCheck(check.command)) return false;
		const [cmd, ...args] = splitArgs(check.command);
		try {
			const r = await run(resolveCommand(cmd), args, cwd);
			return r.code === 0;
		} catch {
			return false;
		}
	}

	async commitEdits(piRepo: string, branch: string, edits: Edit[], message: string): Promise<void> {
		if (await git(["status", "--porcelain"], piRepo)) throw new Error(`${piRepo} has uncommitted changes; commit or stash them first`);
		await git(["switch", "main"], piRepo);
		await git(["pull", "--ff-only"], piRepo).catch(() => undefined);
		await git(["switch", "-c", branch], piRepo);
		for (const e of edits) applyEdit(piRepo, e);
		await git(["add", ...edits.map((e) => e.file)], piRepo);
		const msgFile = join(this.root, `${branch.replace(/\//g, "-")}.msg`);
		writeFileSync(msgFile, message);
		await git(["commit", "-F", msgFile], piRepo);
	}
}
