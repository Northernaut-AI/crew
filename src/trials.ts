import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { EDITABLE, type Edit, type TrialEnv } from "./improve.ts";

function git(args: string[], cwd: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn("git", args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
		let out = "";
		let err = "";
		child.stdout.on("data", (d) => (out += d));
		child.stderr.on("data", (d) => (err += d));
		child.on("error", reject);
		child.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`git ${args.join(" ")} -> ${code}: ${err.trim()}`))));
	});
}

function applyEdit(root: string, edit: Edit): void {
	if (!EDITABLE.test(edit.file)) throw new Error(`not an editable skill file: ${edit.file}`);
	const file = join(root, edit.file);
	const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
	const find = edit.find.replace(/\r\n/g, "\n");
	if (text.split(find).length - 1 !== 1) throw new Error(`find text not unique in ${edit.file}`);
	writeFileSync(file, text.replace(find, edit.replace.replace(/\r\n/g, "\n")));
}

/**
 * Trials live in ~/.crew/trials/<name>: a git worktree of the job's repo and a copy of the skills.
 * They are left in place for inspection; remove them with `git worktree prune` after deleting the folder.
 */
export class GitTrialEnv implements TrialEnv {
	private readonly root: string;

	constructor(root = join(process.env.CREW_HOME ?? join(homedir(), ".crew"), "trials")) {
		this.root = root;
		mkdirSync(root, { recursive: true });
	}

	async worktree(repo: string, baseSha: string, branch: string, name: string): Promise<string> {
		const path = join(this.root, name);
		if (!existsSync(path)) await git(["worktree", "add", "-b", branch, path, baseSha], repo);
		return path;
	}

	async headOf(path: string): Promise<string> {
		return git(["rev-parse", "HEAD"], path);
	}

	async skillsCopy(piRepo: string, name: string, edit?: Edit): Promise<string> {
		const copy = join(this.root, `${name}-pi`);
		if (!existsSync(copy)) cpSync(join(piRepo, "skills"), join(copy, "skills"), { recursive: true });
		if (edit) applyEdit(copy, edit);
		return join(copy, "skills");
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
