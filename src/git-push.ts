import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { localPath, originUrls } from "./gh-hosts.ts";
import { LS_REMOTE_TIMEOUT_MS, SAFE_BRANCH, usesLfs } from "./git-base.ts";
import { noHooks, run } from "./run.ts";

/** Where crew pushes and the push itself (#80), moved from src/actions.ts for its file limit. */

/** A --git-dir that does not exist: git looks for no repository, so no repo config above the folder applies. */
const missingGitDir = () => join(tmpdir(), `crew-no-git-${randomUUID()}`);

/**
 * Where `origin` pushes, as the checkout's config says before any step ran: saved on the job, so a step cannot redirect the push.
 * None for a repo that uses Git LFS: LFS uploads its objects from the checkout's pre-push hook, so it pushes from the checkout, as
 * before. Decided here, at the start, because a worker could add `filter=lfs` to choose the old push.
 */
export async function pushUrl(repo: string): Promise<string | undefined> {
	const raw = (await usesLfs(repo, "HEAD")) ? undefined : (await originUrls(repo))[0];
	// A relative folder (`../origin.git`) is relative to the checkout: crew pushes from a temp relay, where it would point elsewhere (review minor).
	const url = raw && localPath(raw, repo) && !isAbsolute(raw) && !/^(file:|[A-Za-z]:|\\\\)/i.test(raw) ? resolve(repo, raw) : raw;
	return url && !url.startsWith("-") && !/\s/.test(url) ? url : undefined;
}

/** `url`: the job's saved push URL, read from no repository, so the checkout's config (sshCommand, insteadOf, credential.helper) runs nothing. */
export async function remoteSha(repo: string, branch: string, url?: string): Promise<string | undefined> {
	if (!SAFE_BRANCH.test(branch)) throw new Error(`refusing to look up branch ${branch}`);
	// The full ref: a bare name also matches other/<name>.
	const ref = `refs/heads/${branch}`;
	const lines = url ? await run("git", [`--git-dir=${missingGitDir()}`, "ls-remote", "--heads", "--", url, ref], tmpdir(), false, undefined, LS_REMOTE_TIMEOUT_MS) : await run("git", ["ls-remote", "--heads", "origin", ref], repo, false, undefined, LS_REMOTE_TIMEOUT_MS);
	// git matches the end of a ref, so x/refs/heads/<branch> comes back too.
	return lines.split("\n").map((l) => l.split(/\s+/)).find(([, name]) => name === ref)?.[0];
}

/**
 * The exact reviewed commit, not whatever the branch points at by the time of the push. Output is shown live.
 * With `url` (the job's saved push URL), from a new bare repo that borrows the checkout's objects: the checkout's
 * config and hooks, which a step can write, take no part (#80). Jobs saved before that push from the checkout.
 */
export async function push(repo: string, branch: string, sha: string, url?: string): Promise<void> {
	if (!/^[0-9a-f]{40}$/.test(sha) || !SAFE_BRANCH.test(branch)) throw new Error(`refusing to push ${sha} to ${branch}`);
	if (!url) return void (await run("git", ["push", "origin", `${sha}:refs/heads/${branch}`], repo, true));
	if (url.startsWith("-")) throw new Error(`refusing to push to ${url}`);
	const objects = join(resolve(repo, await run("git", ["rev-parse", "--git-common-dir"], repo)), "objects");
	const relay = mkdtempSync(join(tmpdir(), "crew-push-"));
	try {
		await run("git", ["init", "-q", "--bare", relay], tmpdir());
		writeFileSync(join(relay, "objects", "info", "alternates"), `${objects}\n`);
		await run("git", ["cat-file", "-e", `${sha}^{commit}`], relay);
		await run("git", ["-c", `core.hooksPath=${noHooks()}`, "push", "--", url, `${sha}:refs/heads/${branch}`], relay, true);
	} finally {
		rmSync(relay, { recursive: true, force: true });
	}
}
