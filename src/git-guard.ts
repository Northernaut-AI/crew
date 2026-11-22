/**
 * Crew's own `git status`, `add`, `commit` and `checkout` in a job tree read the tree's git config, and some of its keys are
 * commands: filter drivers (`filter.<name>.clean`), Git LFS extensions (`lfs.extension.<name>.clean`), and more. A step could
 * write them there, also in a repo inside the tree (#80). So crew pins the repo's own config (local and worktree scope, include
 * files too) and each nested repo's when a job starts, and runs none of these commands once any of it changed. Your global and
 * system config are yours, not the tree's, and are not checked.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isGitDirName } from "./sandbox.ts";

export type Git = (cwd: string, args: string[]) => Promise<string>;

/** A repo inside a repo inside a repo is as deep as crew looks; deeper, it refuses. */
const MAX_DEPTH = 3;
/** Keys crew's own git writes (`switch -c`, `worktree add -b`), and Git LFS's own marks (its version, a URL's access mode and lock check): none runs a command. */
const OWN_KEYS = /^(branch\.|lfs\.repositoryformatversion$|lfs\..*\.(access|locksverify)$)/;

const pinsDir = () => join(process.env.CREW_HOME ?? join(homedir(), ".crew"), "git-pins");
const pinKey = (dir: string) => {
	let p = resolve(dir);
	try {
		p = realpathSync.native(p);
	} catch {
		// a folder that is gone keeps its plain path
	}
	return process.platform === "win32" ? p.toLowerCase() : p;
};
/** One file per folder: two jobs that start at once (a board pass) cannot drop each other's pin. */
const pinFile = (dir: string) => join(pinsDir(), `${createHash("sha256").update(pinKey(dir)).digest("hex").slice(0, 32)}.json`);
const readPin = (dir: string): string[] | undefined => {
	try {
		return (JSON.parse(readFileSync(pinFile(dir), "utf8")) as { config: string[] }).config;
	} catch {
		return undefined;
	}
};

/** `dir`'s own config (local and worktree scope, include files too), as sorted `key\nvalue` entries. Reading runs no command. */
export async function ownConfig(git: Git, dir: string): Promise<string[]> {
	const f = (await git(dir, ["config", "--show-scope", "--null", "--list"])).split("\0");
	const entries: string[] = [];
	for (let i = 0; i + 1 < f.length; i += 2) if ((f[i] === "local" || f[i] === "worktree") && !OWN_KEYS.test(f[i + 1].split("\n")[0])) entries.push(f[i + 1]);
	return entries.sort();
}

/**
 * The repos inside `dir` that git can enter: gitlinks in its index, and untracked, not ignored folders with a `.git` (listed as
 * `dir/`). Read from the index and the folder list: neither runs a filter, and neither enters a nested repo.
 */
async function nestedRepos(git: Git, dir: string): Promise<string[]> {
	const links = (await git(dir, ["ls-files", "-s", "-z"])).split("\0").filter((l) => l.startsWith("160000 ")).map((l) => l.slice(l.indexOf("\t") + 1));
	const others = (await git(dir, ["ls-files", "-o", "-z", "--exclude-standard"])).split("\0").filter((l) => l.endsWith("/")).map((l) => l.slice(0, -1));
	const isRepo = (p: string) => {
		try {
			return readdirSync(join(dir, p)).some(isGitDirName);
		} catch {
			return false; // a submodule that was never checked out
		}
	};
	return [...new Set([...links, ...others])].filter(isRepo);
}

/** `repo` and every repo inside it, each with its config. No git command in the walk runs a filter or enters a repo. */
async function walk(git: Git, repo: string, visit: (dir: string, config: string[]) => void, depth = 0): Promise<void> {
	visit(repo, await ownConfig(git, repo));
	const nested = await nestedRepos(git, repo);
	if (nested.length && depth >= MAX_DEPTH) throw new Error(`${join(repo, nested[0])}: git repositories nested more than ${MAX_DEPTH} deep; crew does not run git there`);
	for (const n of nested) await walk(git, join(repo, n), visit, depth + 1);
}

/** When a job starts, after its setup: the config of the checkout and of each repo in it is what crew trusts. Throws if it cannot pin. */
export async function pinConfig(git: Git, repo: string): Promise<void> {
	const pins: [string, string[]][] = [];
	await walk(git, repo, (dir, config) => pins.push([dir, config]));
	mkdirSync(pinsDir(), { recursive: true });
	for (const [dir, config] of pins) {
		const file = pinFile(dir);
		const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
		writeFileSync(tmp, `${JSON.stringify({ dir: pinKey(dir), config }, null, 2)}\n`, { mode: 0o600 });
		renameSync(tmp, file);
	}
	// Worktrees and improve trials come and go: drop the pins of folders that are gone. Best effort.
	for (const f of readdirSync(pinsDir())) {
		try {
			if (f.endsWith(".json") && !existsSync((JSON.parse(readFileSync(join(pinsDir(), f), "utf8")) as { dir: string }).dir)) rmSync(join(pinsDir(), f), { force: true });
		} catch {
			// a pin being written by another job
		}
	}
}

/**
 * How a person removes the nested repo `dir` in the job tree `repo` (#336). The `.git` file is the step's text, so its path is trusted
 * only when it is a worktree record of `repo`'s own common dir (`common`): then `git worktree remove` run in `repo`, the checkout crew
 * pinned, drops the record too. Any other repo (a clone, `git init`, a worktree of another repo): delete the folder. A path with a
 * quote, `$` or a backtick gets no command to copy. Reading the `.git` file runs no command.
 */
export function removeHint(dir: string, repo: string, common: string): string {
	if (/["$`]/.test(dir) || /["$`]/.test(repo)) return "Delete that folder, or commit it yourself";
	let gitdir: string | undefined;
	try {
		gitdir = /^gitdir: *(.+?)\s*$/m.exec(readFileSync(join(dir, ".git"), "utf8"))?.[1];
	} catch {
		// a .git folder (or none crew can read): not a linked worktree
	}
	const record = gitdir ? resolve(dir, gitdir) : undefined;
	if (record && basename(dirname(record)) === "worktrees" && pinKey(dirname(dirname(record))) === pinKey(common)) {
		return `It is a linked worktree of this repo: remove it with \`git -C "${repo}" worktree remove --force "${dir}"\` (--force also drops its uncommitted changes), or commit it yourself`;
	}
	const del = process.platform === "win32" ? `Remove-Item -Recurse -Force "${dir}"` : `rm -rf "${dir}"`;
	return `Delete the folder (\`${del}\`), or commit it yourself`;
}

/**
 * Before crew's own status, add, commit or checkout in `repo`. Throws when `repo` has no pin (crew pins every job's checkout when
 * it starts), when its config or a nested repo's is not the pinned one, and when a repo inside it has no pin (a step made it).
 */
export async function assertConfig(git: Git, repo: string): Promise<void> {
	let unpinned: string | undefined;
	await walk(git, repo, (dir, config) => {
		const pinned = readPin(dir);
		if (!pinned && dir === repo) throw new Error(`crew has no record of the git config of ${dir} from when the job started (a job from an older crew, or the record is gone); its config could run commands, so crew runs no git status, add or commit there. Check .git/config, then start a new job`);
		if (!pinned) {
			unpinned = dir;
			throw new Error(`${dir} is a git repository that was not there when the job started`);
		}
		const changed = [...new Set([...pinned.filter((e) => !config.includes(e)), ...config.filter((e) => !pinned.includes(e))].map((e) => e.split("\n")[0]))];
		if (changed.length) throw new Error(`the git config of ${dir} changed since the job started (${changed.slice(0, 5).join(", ")}); some keys run commands, so crew runs no git status, add or commit there. Restore the config, then resume. A worktree job shares the main checkout's config: a change there, by you or by another job, counts too`);
	}).catch(async (e: unknown) => {
		if (unpinned === undefined) throw e;
		// `rev-parse` in the pinned checkout reads no filter and enters no nested repo.
		const common = resolve(repo, await git(repo, ["rev-parse", "--git-common-dir"]).catch(() => ".git")); // a failed read: no worktree command, the delete hint
		throw new Error(`${unpinned} is a git repository that was not there when the job started; its config could run commands, so crew runs no git status, add or commit in this checkout. ${removeHint(unpinned, repo, common)}, then resume the job`);
	});
}
