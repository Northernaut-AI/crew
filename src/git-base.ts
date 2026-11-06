import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { noHooks, run } from "./run.ts";

/** The base branch for #131: fetching it, the git version the base sync needs, and a merge in progress. Used by src/actions.ts. */

/**
 * Fetches `branch` into origin/<branch> and returns its commit. A full refspec: a single-branch clone has no origin/<branch>
 * otherwise (#90). A failed fetch throws: a job never goes on from an old base without saying so (#131).
 */
export async function fetchOrigin(repo: string, branch: string): Promise<{ base: string; sha: string }> {
	// No repo hooks: a step can write .git/hooks (reference-transaction runs on a fetch). The env keeps credentials for the fetch.
	const fetch = () => run("git", ["-c", `core.hooksPath=${noHooks()}`, "fetch", "-q", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], repo);
	// Board jobs share origin/<branch>: two fetches at once can meet on its ref lock, so a lock error gets one more try.
	await fetch().catch((e: Error) => (/cannot lock ref|unable to update local ref|\.lock'?: File exists/i.test(e.message) ? fetch() : Promise.reject(e))).catch((e) => {
		throw new Error(`could not fetch ${branch} from origin, so crew cannot work on the latest ${branch}: ${e instanceof Error ? e.message : e}`);
	});
	return { base: branch, sha: await run("git", ["rev-parse", `refs/remotes/origin/${branch}^{commit}`], repo) };
}

/** `git merge-tree --write-tree`, which the base sync needs (#131), came with git 2.38. */
export const gitTooOld = (version: string): boolean => {
	const m = /(\d+)\.(\d+)/.exec(version);
	return !m || Number(m[1]) < 2 || (Number(m[1]) === 2 && Number(m[2]) < 38);
};
let gitChecked = false;
/** At the start of a local job, not at its first sync point. */
export async function assertGitVersion(repo: string): Promise<void> {
	if (gitChecked) return;
	const version = await run("git", ["--version"], repo);
	if (gitTooOld(version)) throw new Error(`${version}: crew needs git 2.38 or later (git merge-tree --write-tree), to bring the base branch into a job`);
	gitChecked = true;
}

/** The commit a merge in `repo` waits to conclude, if any. */
export async function mergeHead(repo: string): Promise<string | undefined> {
	const file = resolve(repo, await run("git", ["rev-parse", "--git-path", "MERGE_HEAD"], repo));
	return existsSync(file) ? readFileSync(file, "utf8").trim() : undefined;
}
