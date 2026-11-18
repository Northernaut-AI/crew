import { spawn } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { GitActions, gitIn } from "../actions.ts";
import { pinConfig } from "../git-guard.ts";
import { splitArgs, validateCheck } from "./checks.ts";
import { EDITABLE, MAX_SKILL_CHARS } from "./coach.ts";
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

/** Empty hooks folder: improve's own git commands never run repository hooks. */
let NO_HOOKS = "";

async function git(args: string[], cwd: string): Promise<string> {
	if (!existsSync(cwd)) throw new Error(`git ${args[0]}: no folder ${cwd}`); // a spawn in a missing folder fails, but its timeout timer kept the process alive
	const r = await run("git", ["-c", "core.fsmonitor=false", ...(NO_HOOKS ? ["-c", `core.hooksPath=${NO_HOOKS}`] : []), ...args], cwd);
	if (r.code !== 0) throw new Error(`git ${args.join(" ")} -> ${r.code}: ${r.err}`);
	return r.out;
}

export function applyEdit(root: string, edit: Edit): void {
	if (!EDITABLE.test(edit.file)) throw new Error(`not an editable skill file: ${edit.file}`);
	const file = join(root, edit.file);
	// No symlink anywhere on the path, and the real target must stay inside root/skills.
	for (let p = file; p.length > root.length; p = dirname(p)) {
		if (existsSync(p) && lstatSync(p).isSymbolicLink()) throw new Error(`refusing to edit through a symlink: ${relative(root, p)}`);
	}
	const real = realpathSync(file);
	if (!real.startsWith(realpathSync(join(root, "skills")) + sep)) throw new Error(`edit target escapes skills/: ${edit.file}`);
	const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
	const find = edit.find.replace(/\r\n/g, "\n");
	if (text.split(find).length - 1 !== 1) throw new Error(`find text not unique in ${edit.file}`);
	const next = text.replace(find, () => edit.replace.replace(/\r\n/g, "\n"));
	// The cap holds for winners applied together too (#187); a file already over it may still get shorter.
	if (next.length > MAX_SKILL_CHARS && next.length >= text.length) throw new Error(`${edit.file} would be ${next.length} characters, over the cap of ${MAX_SKILL_CHARS}`);
	writeFileSync(file, next);
}

/**
 * git can run repository-configured programs (external diff, textconv, fsmonitor, hooks).
 * Checks force all of them off, so a git check stays read-only.
 */
export function safeGitArgs(args: string[]): string[] {
	const [sub, ...rest] = args;
	const off = ["-c", "diff.external=", "-c", "core.fsmonitor=false", "-c", `core.hooksPath=${NO_HOOKS || "/dev/null"}`, "-c", "core.pager=cat"];
	const noHelpers = ["diff", "show", "log"].includes(sub) ? ["--no-ext-diff", "--no-textconv"] : [];
	return [...off, sub, ...noHelpers, ...rest];
}

/** On Windows, `sh`/`bash` checks run with Git for Windows' bash (not on PATH outside Git Bash). */
function resolveCommand(word: string): string {
	if (process.platform === "win32" && (word === "sh" || word === "bash")) {
		const gitBash = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
		if (existsSync(gitBash)) return gitBash;
	}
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
		NO_HOOKS = join(root, ".no-hooks");
		mkdirSync(NO_HOOKS, { recursive: true });
	}

	async fingerprint(path: string): Promise<string> {
		return `${await git(["rev-parse", "HEAD"], path)}\n${await git(["status", "--porcelain"], path)}`;
	}

	async worktree(repo: string, sha: string, branch: string, name: string): Promise<string> {
		const path = join(this.root, name);
		if (!existsSync(path)) {
			await git(["worktree", "add", "-b", branch, path, sha], repo);
			await pinConfig(gitIn, path); // crew commits the trial worker's changes there (#80)
		}
		return path;
	}

	/**
	 * crew bench (#178): removes trial `name`'s worktree (under the trials folder) and its branch `bench/<run>-<job>` from `repo`. The
	 * branch goes only while its tip is `tip`, the commit the run recorded: a commit nobody recorded keeps it. Each part runs even when the
	 * other fails.
	 */
	async removeWorktree(repo: string, name: string, branch: string, tip: string): Promise<void> {
		const path = resolve(this.root, name);
		if (!/^b\d{12}[a-z0-9]{4}-j\d{12}[a-z0-9]{4}$/.test(name) || branch !== `bench/${name}` || dirname(path) !== resolve(this.root)) throw new Error(`refusing to remove ${path} (${branch}): not a crew bench trial`);
		const errors: string[] = [];
		if (existsSync(path)) await git(["worktree", "remove", "--force", path], repo).catch((e: Error) => errors.push(e.message));
		await git(["worktree", "prune"], repo).catch((e: Error) => errors.push(e.message));
		const now = await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repo).catch(() => undefined);
		if (now !== undefined && now !== tip) errors.push(`kept ${branch}: its tip ${now.slice(0, 7)} is not the commit crew bench recorded (${tip.slice(0, 7)})`);
		else if (now !== undefined) await git(["branch", "-D", branch], repo).catch((e: Error) => errors.push(e.message)); // -D: unmerged, but every commit on it is the run's
		if (errors.length) throw new Error(errors.join("; "));
	}

	headOf(path: string): Promise<string> {
		return git(["rev-parse", "HEAD"], path);
	}

	branchOf(path: string): Promise<string> {
		return git(["branch", "--show-current"], path);
	}

	async skillsCopy(piRepo: string, name: string, edit?: Edit): Promise<string> {
		const copy = join(this.root, `${name}-pi`);
		if (!existsSync(copy)) cpSync(join(piRepo, "skills"), join(copy, "skills"), { recursive: true });
		if (edit) applyEdit(copy, edit);
		return join(copy, "skills");
	}

	changedFiles(path: string, from: string, to: string): Promise<string[]> {
		return new GitActions().changedFiles(path, from, to);
	}

	commitAll(path: string, message: string): Promise<boolean> {
		return new GitActions().commitAll(path, message);
	}

	async runCheck(cwd: string, check: Check): Promise<boolean> {
		if (validateCheck(check.command)) return false;
		const [cmd, ...args] = splitArgs(check.command);
		try {
			const r = await run(resolveCommand(cmd), cmd === "git" ? safeGitArgs(args) : args, cwd);
			return r.code === 0;
		} catch {
			return false;
		}
	}

	async commitEdits(piRepo: string, branch: string, edits: Edit[], message: string): Promise<void> {
		// A separate worktree from the local main: the user's checkout is never switched, edited or pulled.
		const path = join(this.root, branch.replace(/\//g, "-"));
		await git(["worktree", "add", "-b", branch, path, "main"], piRepo);
		for (const e of edits) applyEdit(path, e);
		await git(["add", ...edits.map((e) => e.file)], path);
		const msgFile = join(this.root, `${branch.replace(/\//g, "-")}.msg`);
		writeFileSync(msgFile, message);
		await git(["commit", "-F", msgFile], path);
	}
}
