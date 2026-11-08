import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { run } from "./run.ts";

/**
 * The checkpoint before a judge's grant (#208, ADR 0023): the worktree as a commit on its own ref, so crew can put the tree back when the
 * granted step broke the tests. Plain git, never a branch, the person's stash or the index. Moved here from src/actions.ts for its file limit.
 */

const IDENTITY = { GIT_AUTHOR_NAME: "Northernaut fix team", GIT_AUTHOR_EMAIL: "fix-team@users.noreply.github.com", GIT_COMMITTER_NAME: "Northernaut fix team", GIT_COMMITTER_EMAIL: "fix-team@users.noreply.github.com" };
export const CHECKPOINT_REF = /^refs\/crew\/checkpoints\/[\w-]+\/\d+$/;

/**
 * Saves the tree of `repo` (tracked changes and untracked files, not ignored ones) as a commit with HEAD as its parent on `ref`
 * (`refs/crew/checkpoints/<job>/<n>`), through a copy of the index: the branch, the index and the stash stay as they are. Its sha.
 */
export async function saveCheckpoint(repo: string, ref: string, message: string): Promise<string> {
	if (!CHECKPOINT_REF.test(ref)) throw new Error(`not a checkpoint ref: ${ref}`);
	const dir = mkdtempSync(join(tmpdir(), "crew-checkpoint-"));
	try {
		const index = join(dir, "index");
		const real = resolve(repo, await run("git", ["rev-parse", "--git-path", "index"], repo));
		if (existsSync(real)) copyFileSync(real, index);
		const env = { ...process.env, ...IDENTITY, GIT_INDEX_FILE: index };
		await run("git", ["add", "-A"], repo, false, env);
		const tree = await run("git", ["write-tree"], repo, false, env);
		const head = await run("git", ["rev-parse", "HEAD"], repo);
		const sha = await run("git", ["-c", "commit.gpgsign=false", "commit-tree", tree, "-p", head, "-m", message], repo, false, env);
		await run("git", ["update-ref", ref, sha], repo);
		return sha;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/**
 * Puts `repo` back to checkpoint `sha`: the branch to its parent `head`, every file to what the checkpoint holds (untracked ones come
 * back untracked). `clean`: also remove untracked files the checkpoint does not hold (a job worktree, which is crew's; never your own
 * checkout, where such a file may be your notes).
 */
export async function restoreCheckpoint(repo: string, sha: string, head: string, clean: boolean): Promise<void> {
	await run("git", ["reset", "-q", "--hard", head], repo);
	if ((await run("git", ["ls-tree", "--name-only", sha], repo)).length) await run("git", ["checkout", sha, "--", "."], repo);
	if (clean) await run("git", ["clean", "-q", "-fd"], repo); // after the checkout: its files are in the index, and its .gitignore keeps ignored files
	for (const gone of (await run("git", ["diff", "--name-only", "--no-renames", "--diff-filter=D", head, sha, "--"], repo)).split("\n").filter(Boolean)) rmSync(join(repo, gone), { force: true }); // deleted at the checkpoint
	await run("git", ["reset", "-q"], repo);
}

/** Back on `branch` (a worker left it, #179): a plain checkout, which git refuses when it would overwrite changes. */
export const checkoutBranch = async (repo: string, branch: string): Promise<void> => void (await run("git", ["checkout", "-q", branch, "--"], repo));

/** For the judge: `git diff --stat` from `from` to the tree, then the diff itself, at most `max` characters. */
export async function diffSummary(repo: string, from: string, max: number): Promise<string> {
	const [stat, diff] = await Promise.all([run("git", ["diff", "--stat", from, "--"], repo), run("git", ["diff", from, "--"], repo)]);
	return `${stat}\n\n${diff.length > max ? `${diff.slice(0, max)}\n... (cut)` : diff}`;
}
