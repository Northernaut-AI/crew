/**
 * The revert net (#189, ADR 0024): after crew merged its own PR, a check that passed on the base before the merge failed on the merge
 * commit. Crew makes the revert commit with git plumbing (`git merge-tree --merge-base`, then `git commit-tree` as crew) in a new bare
 * repo whose object store is the checkout's (`GIT_OBJECT_DIRECTORY`): the checkout's config (a merge driver is a command) and hooks take
 * no part, and no file of the checkout is written, only the new objects. The commit goes on top of origin's base, to a new branch, with a PR. Crew never
 * force-pushes, never pushes to the base, never reverts a commit it did not merge, and never merges the revert.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CREW_COMMITTER, SAFE_BRANCH } from "./actions.ts";
import { fetchOrigin } from "./git-base.ts";
import { run } from "./run.ts";
import type { Actions, Job } from "./types.ts";

export const revertBranch = (job: Pick<Job, "id">): string => `crew/revert-${job.id}`;

/** The revert's PR body: what crew merged, which checks went red, and that a person merges this. */
export function revertBody(job: Pick<Job, "id" | "task">, pr: number, sha: string, base: string, failing: string[]): string {
	return [
		`Reverts ${sha.slice(0, 7)}, the squash merge of #${pr} that crew made on its own (auto merge, crew job \`${job.id}\`).`,
		"",
		`These checks passed on \`${base}\` before that merge and failed on its merge commit: ${failing.map((c) => `\`${c.replace(/`/g, "")}\``).join(", ")}.`,
		"",
		"Crew does not merge this PR. A person reads it, then merges it or closes it. Until then crew merges nothing else in this repo on its own.",
	].join("\n");
}

/**
 * The revert of `sha` (crew's merge commit, one parent) on origin's `base`, pushed to `revertBranch(job)`, and its PR's URL. Throws with
 * the reason when git cannot make it cleanly (a later commit changed the same lines) or the push or the PR fails.
 */
export async function openRevert(actions: Pick<Actions, "push" | "createPr">, job: Job, pr: number, sha: string, base: string, failing: string[]): Promise<string> {
	const repo = job.baseRepo ?? job.repo;
	const branch = revertBranch(job);
	if (!/^[0-9a-f]{40}$/.test(sha) || !SAFE_BRANCH.test(base) || !SAFE_BRANCH.test(branch)) throw new Error(`refusing to revert ${sha} on ${base}`);
	const { sha: tip } = await fetchOrigin(repo, base); // no repo hooks; the merge commit comes with the base
	const objects = join(resolve(repo, await run("git", ["rev-parse", "--git-common-dir"], repo)), "objects");
	const relay = mkdtempSync(join(tmpdir(), "crew-revert-"));
	let commit: string;
	try {
		await run("git", ["init", "-q", "--bare", relay], tmpdir());
		const { name, email } = CREW_COMMITTER;
		const env = { ...process.env, GIT_OBJECT_DIRECTORY: objects, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
		const git = (args: string[]) => run("git", args, relay, false, env);
		const [, parent, extra] = (await git(["rev-list", "--parents", "-n", "1", sha])).split(/\s+/);
		if (!parent || extra) throw new Error(`${sha.slice(0, 7)} is not a squash merge with one parent`);
		if (!(await git(["merge-base", "--is-ancestor", sha, tip]).then(() => true, () => false))) throw new Error(`${sha.slice(0, 7)} is not on origin/${base}`);
		// Revert = merge the parent into the tip with the merged commit as the base. Exit 1: a conflict, so a person reverts by hand.
		const tree = (await git(["merge-tree", "--write-tree", "--no-messages", `--merge-base=${sha}`, tip, parent]).catch((e: Error & { exitCode?: number | null }) => {
			throw new Error(e.exitCode === 1 ? `git cannot revert ${sha.slice(0, 7)} cleanly on origin/${base}: a later commit changed the same lines` : e.message);
		})).split("\n")[0];
		commit = await git(["commit-tree", tree, "-p", tip, "-m", `Revert crew's merge of #${pr} (${sha.slice(0, 7)})\n\nChecks that failed after the merge: ${failing.join(", ")}.`]);
	} finally {
		rmSync(relay, { recursive: true, force: true });
	}
	await actions.push(repo, branch, commit, job.pushUrl); // the commit is in the checkout's objects now
	return actions.createPr(repo, branch, `Revert #${pr}: checks failed on ${base} after crew merged it`, revertBody(job, pr, sha, base, failing), base, false);
}
