/**
 * Crew's own `git status`, `add`, `commit` and `checkout` in a job tree run the filter drivers in the tree's git config
 * (`filter.<name>.clean`, `smudge`, `process`): commands that a step could write there, also in a repo inside the tree (#80).
 * So crew pins those drivers when a job starts, and runs none of these commands once they changed. Drivers in your global or
 * system config (Git LFS puts its own there) are not the tree's, and are not checked.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isGitDirName } from "./sandbox.ts";

export type Git = (cwd: string, args: string[]) => Promise<string>;

/** A repo inside a repo inside a repo is as deep as crew looks; deeper, it refuses. */
const MAX_DEPTH = 3;

const pinsFile = () => join(process.env.CREW_HOME ?? join(homedir(), ".crew"), "git-filters.json");
const readPins = (): Record<string, string[]> => {
	try {
		return JSON.parse(readFileSync(pinsFile(), "utf8"));
	} catch {
		return {};
	}
};
const pinKey = (dir: string) => {
	let p = resolve(dir);
	try {
		p = realpathSync.native(p);
	} catch {
		// a folder that is gone keeps its plain path
	}
	return process.platform === "win32" ? p.toLowerCase() : p;
};

/** The filter drivers in `dir`'s own config (local and worktree scope, include files too), as sorted `key\nvalue` entries. Reading runs no command. */
export async function ownFilters(git: Git, dir: string): Promise<string[]> {
	const out = await git(dir, ["config", "--show-scope", "--null", "--get-regexp", "^filter\\."]).catch(() => ""); // exit 1: no such key
	const f = out.split("\0");
	const entries: string[] = [];
	for (let i = 0; i + 1 < f.length; i += 2) if (f[i] === "local" || f[i] === "worktree") entries.push(f[i + 1]);
	return entries.sort();
}

/** The repos inside `dir` that git would enter: gitlinks in its index, and untracked folders with a `.git` (git lists those as `dir/`). */
async function nestedRepos(git: Git, dir: string): Promise<string[]> {
	const links = (await git(dir, ["ls-files", "-s", "-z"])).split("\0").filter((l) => l.startsWith("160000 ")).map((l) => l.slice(l.indexOf("\t") + 1));
	const untracked = (await git(dir, ["status", "--porcelain", "-z", "--untracked-files=all"])).split("\0").filter((l) => l.startsWith("?? ") && l.endsWith("/")).map((l) => l.slice(3, -1));
	const isRepo = (p: string) => {
		try {
			return readdirSync(join(dir, p)).some(isGitDirName);
		} catch {
			return false; // a submodule that was never checked out
		}
	};
	return [...new Set([...links, ...untracked])].filter(isRepo);
}

/** `repo` and every repo inside it, each with its filter drivers. Each repo's drivers are read before git runs a status in it. */
async function walk(git: Git, repo: string, visit: (dir: string, filters: string[]) => void, depth = 0): Promise<void> {
	visit(repo, await ownFilters(git, repo));
	const nested = await nestedRepos(git, repo);
	if (nested.length && depth >= MAX_DEPTH) throw new Error(`${join(repo, nested[0])}: git repositories nested more than ${MAX_DEPTH} deep; crew does not run git there`);
	for (const n of nested) await walk(git, join(repo, n), visit, depth + 1);
}

/** When a job starts, after its setup: the drivers of the checkout and of each repo in it are the ones crew trusts. Best effort. */
export async function pinFilters(git: Git, repo: string): Promise<void> {
	try {
		const pins = Object.fromEntries(Object.entries(readPins()).filter(([dir]) => existsSync(dir))); // worktrees and trials come and go
		await walk(git, repo, (dir, filters) => (pins[pinKey(dir)] = filters));
		const tmp = `${pinsFile()}.${process.pid}.${Date.now()}.tmp`;
		writeFileSync(tmp, `${JSON.stringify(pins, null, 2)}\n`, { mode: 0o600 });
		renameSync(tmp, pinsFile());
	} catch {
		// unpinned: the first check pins it
	}
}

/**
 * Before crew's own status, add, commit or checkout in `repo`. Throws when the drivers of `repo`, or of a repo inside it, are not
 * the pinned ones, and when a repo inside it has no pin (a step made it). A folder with no pin at all (a job started before this
 * check) is pinned now.
 */
export async function assertFilters(git: Git, repo: string): Promise<void> {
	const pins = readPins();
	if (!pins[pinKey(repo)]) return pinFilters(git, repo);
	await walk(git, repo, (dir, filters) => {
		const pinned = pins[pinKey(dir)];
		if (!pinned) throw new Error(`${dir} is a git repository that was not there when the job started; its config could run commands, so crew runs no git status, add or commit in this checkout. Remove it (or commit it yourself), then resume`);
		const changed = [...new Set([...pinned.filter((e) => !filters.includes(e)), ...filters.filter((e) => !pinned.includes(e))].map((e) => e.split("\n")[0]))];
		if (changed.length) throw new Error(`the filter drivers in the git config of ${dir} changed since the job started (${changed.join(", ")}); a filter driver is a command, so crew runs no git status, add or commit there. Restore the config, then resume`);
	});
}
