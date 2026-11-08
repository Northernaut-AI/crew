import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { riskMapAt, riskMapGlobs } from "./ci-checks.ts";
import { loadConfig } from "./config.ts";
import { assertConfig, type Git, pinConfig } from "./git-guard.ts";
import { assertGitVersion, diffChanges, fetchOrigin, hooksGlob, ignoredPaths, mergeHead, usesLfs } from "./git-base.ts";
import { branchTips, checkoutBranch, diffSummary, dropRefs, restoreCheckpoint, saveCheckpoint } from "./git-checkpoint.ts";
import { GhBoard } from "./board.ts";
import { reviewGh } from "./review-gh.ts";
import { noHooks, run, type RunError, scrubbedEnv, withBodyFile } from "./run.ts";
import { type Actions, type IssueRef, type Job, PrBaseMismatch } from "./types.ts";

/** The process runner lives in src/run.ts; these stay importable from here. */
export { noFsmonitorEnv, run, scrubbedEnv, withBodyFile } from "./run.ts";

/**
 * `--repo` for gh: origin, where crew pushes. Left alone, gh picks from the remotes or `gh-resolved` (in a fork clone: upstream).
 * Read when filing, not saved on the job: it has the same trust as `git push origin`.
 */
async function originRepo(repo: string): Promise<string> {
	const url = await run("git", ["remote", "get-url", "origin"], repo);
	const m = url.match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/);
	if (!m) throw new Error("origin is not a GitHub repository");
	return `${m[1]}/${m[2]}`;
}

/** A branch name safe to pass to git and gh: no option, glob, shell character or `..`. */
export const SAFE_BRANCH = /^(?!-)(?!.*\.\.)[\w./-]+$/;

/** Author and committer of the commits crew makes for CI agents (the same identity fix-runner sets). */
export const CREW_COMMITTER = { name: "Northernaut fix team", email: "fix-team@users.noreply.github.com" };
/** `-c` options and environment for a commit crew makes: crew's identity, no signing, no repo hooks unless asked. */
function crewCommit(runHooks = false): { cfg: string[]; env: NodeJS.ProcessEnv } {
	const { name, email } = CREW_COMMITTER;
	const cfg = [...(runHooks ? [] : ["-c", `core.hooksPath=${noHooks()}`]), "-c", `user.name=${name}`, "-c", `user.email=${email}`, "-c", "commit.gpgsign=false"];
	// Identity variables beat user.name/user.email, so they are set too. A hook is repo code a step could have edited, so it gets no tokens.
	return { cfg, env: { ...(runHooks ? scrubbedEnv() : process.env), GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email } };
}

/** A --git-dir that does not exist: git looks for no repository, so no repo config above the folder applies. */
const missingGitDir = () => join(tmpdir(), `crew-no-git-${randomUUID()}`);

/** Where job worktrees live: ~/.crew/worktrees (or $CREW_HOME/worktrees). */
export const worktreesRoot = () => join(process.env.CREW_HOME ?? join(homedir(), ".crew"), "worktrees");

/**
 * `root/rel` as a real path, refusing symlinks and anything that resolves outside `root`
 * (a link in the checkout must not copy a file from elsewhere, nor a link in the worktree redirect the write).
 * With `mayNotExist`, a missing file is fine but its folder is still checked.
 */
export function insideRoot(root: string, rel: string, mayNotExist = false): string {
	const realRoot = realpathSync(root);
	const target = join(root, rel);
	const exists = existsSync(target);
	if (exists && lstatSync(target).isSymbolicLink()) throw new Error(`worktreeCopy: ${rel} is a symlink`);
	if (!exists && !mayNotExist) throw new Error(`worktreeCopy: ${rel} not found`);
	const real = exists ? realpathSync(target) : join(realpathSync(dirname(target)), basename(target));
	const r = relative(realRoot, real);
	if (r === ".." || r.startsWith(`..${sep}`) || isAbsolute(r)) throw new Error(`worktreeCopy: ${rel} resolves outside ${root}`);
	return real;
}

/**
 * origin's default branch: what origin says now (`ls-remote --symref`, the same answer GitHub gives for a PR with no base),
 * else this checkout's `origin/HEAD`, else main. A repo whose default is not main works too (#41).
 */
async function defaultBranch(repo: string): Promise<string> {
	const live = await run("git", ["ls-remote", "--symref", "origin", "HEAD"], repo).catch(() => "");
	const known = /^ref: refs\/heads\/(\S+)\tHEAD/m.exec(live)?.[1] ?? (await run("git", ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], repo).catch(() => "")).replace(/^origin\//, "");
	return known && SAFE_BRANCH.test(known) ? known : "main";
}

/** git in a folder, for the filter-driver pins (src/git-guard.ts). */
export const gitIn: Git = (cwd, args) => run("git", args, cwd);

/** Real git and GitHub actions. */
export class GitActions implements Actions {
	checkpoint = saveCheckpoint; // the judge's checkpoint and the layers before a person (#208, #179), in src/git-checkpoint.ts
	restoreCheckpoint = restoreCheckpoint;
	checkout = checkoutBranch;
	diffSummary = diffSummary;
	branchTips = branchTips;
	dropRefs = dropRefs;
	async prepareBranch(repo: string, branch: string, base?: string): Promise<void> {
		if (base !== undefined && !SAFE_BRANCH.test(base)) throw new Error(`refusing to start from ${base}`);
		const dirty = await run("git", ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=dirty"], repo); // a showUntrackedFiles=no config must not hide a file
		if (dirty) throw new Error(`Working tree in ${repo} has uncommitted changes; commit or stash them first`);
		const from = base ?? (await defaultBranch(repo));
		await assertGitVersion(repo);
		const { sha: origin } = await fetchOrigin(repo, from);
		await run("git", ["switch", from], repo);
		const local = await run("git", ["rev-parse", "HEAD"], repo);
		// Behind: brought up to date. Ahead: kept. Diverged: only you know if its own commits belong there (#131).
		if (!(await this.isAncestor(repo, origin, local))) {
			if (!(await this.isAncestor(repo, local, origin))) throw new Error(`your local ${from} has diverged from origin/${from}: crew cannot tell if its own commits are meant to be there. Bring ${from} in line with origin/${from} (push, rebase or reset it), then start the job`);
			await run("git", ["-c", `core.hooksPath=${noHooks()}`, "merge", "--ff-only", "-q", origin], repo); // post-merge is repo code an earlier job's step could have written; filters keep their env (LFS needs it)
		}
		await pinConfig(gitIn, repo); // the git config a person has when the job starts is what crew trusts (#80); before the switch, so a failed pin leaves you on your branch
		await run("git", ["switch", "-c", branch], repo);
	}

	async prepareWorktree(repo: string, branch: string, fix?: { from: string; sha?: string }, checkMap?: (globs: string[] | undefined, afterSetup?: boolean) => void): Promise<string> {
		const from = fix?.from ?? (await defaultBranch(repo));
		if (!SAFE_BRANCH.test(branch) || !SAFE_BRANCH.test(from) || (fix?.sha !== undefined && !/^[0-9a-f]{40}$/.test(fix.sha))) throw new Error(`refusing worktree for branch ${branch} from ${from}`);
		const cfg = loadConfig(repo);
		const dir = join(worktreesRoot(), branch.replaceAll("/", "-"));
		if (!fix) await assertGitVersion(repo); // a fix job does not sync
		const { sha: now } = await fetchOrigin(repo, from);
		// The commit the person looked at: code pushed to the PR since then is not what gets planned and run (#90).
		if (fix?.sha && now !== fix.sha) throw new Error(`${from} moved after you looked: it is now at ${now.slice(0, 7)}. Look again, then start the fix.`);
		checkMap?.(await riskMapAt(repo, fix?.sha ?? `origin/${from}`)); // before the add: a refused map leaves no worktree and no branch
		try {
			// Inside the try: a half-finished add can leave a folder or the (job-unique) branch behind.
			await run("git", ["worktree", "add", "-b", branch, dir, fix?.sha ?? `origin/${from}`], repo);
			// A fix job runs on someone's PR branch: its install scripts and the copied .env files wait for a person (#90).
			if (fix) return (await pinConfig(gitIn, dir), checkMap?.(riskMapGlobs(dir)), dir); // inside the try: a failed pin or a refused map removes the worktree
			for (const f of cfg.worktreeCopy) {
				if (!existsSync(join(repo, f))) continue;
				// Git-ignored and untracked only: a copied tracked file could carry local edits into a commit and the PR.
				const ignored = await run("git", ["check-ignore", "-q", "--", f], repo).then(() => true, () => false);
				const tracked = await run("git", ["ls-files", "--error-unmatch", "--", f], dir).then(() => true, () => false);
				if (!ignored || tracked) throw new Error(`worktreeCopy: ${f} must be git-ignored and untracked`);
				const src = insideRoot(repo, f);
				mkdirSync(dirname(join(dir, f)), { recursive: true });
				copyFileSync(src, insideRoot(dir, f, true));
			}
			if (cfg.worktreeSetup.length) {
				// No shell; on Windows cmd.exe is needed for npm-style .cmd shims (bun.cmd). Arguments are SAFE_ARG-checked.
				const [cmd, ...args] = process.platform === "win32" ? ["cmd.exe", "/d", "/c", ...cfg.worktreeSetup] : cfg.worktreeSetup;
				await run(cmd, args, dir);
			}
			await pinConfig(gitIn, dir); // after the setup: it may set up a filter (git-crypt, LFS) on purpose
			checkMap?.(riskMapGlobs(dir), true); // the file the gate reads, after the setup: a refusal removes the worktree and its branch below
		} catch (err) {
			// Leave nothing half-made behind: the job is cancelled and a later pass starts fresh.
			await this.removeWorktree(repo, dir).catch(() => undefined);
			await run("git", ["branch", "-D", branch], repo).catch(() => undefined);
			throw err;
		}
		return dir;
	}

	async removeWorktree(repo: string, dir: string): Promise<void> {
		// Deletes recursively, so only ever a folder directly inside crew's worktrees folder.
		if (dirname(resolve(dir)) !== resolve(worktreesRoot())) throw new Error(`refusing to remove ${dir}: not a crew worktree`);
		if (existsSync(dir)) {
			// A git failure surfaces as is: nothing is deleted after an unexplained refusal.
			await run("git", ["worktree", "remove", "--force", dir], repo);
			// git succeeded but leaves untracked folders on Windows (bun's node_modules links); rmSync removes links, never their targets.
			rmSync(dir, { recursive: true, force: true });
		}
		// Also when the folder is already gone (crash after deleting it): drops stale worktree records.
		await run("git", ["worktree", "prune"], repo);
	}

	async head(repo: string): Promise<{ branch: string; sha: string }> {
		const [branch, sha] = await Promise.all([run("git", ["branch", "--show-current"], repo), run("git", ["rev-parse", "HEAD"], repo)]);
		return { branch, sha };
	}

	async isAncestor(repo: string, older: string, newer: string): Promise<boolean> {
		return run("git", ["merge-base", "--is-ancestor", older, newer], repo).then(() => true, () => false);
	}

	async uncommitted(repo: string): Promise<string[]> {
		await assertConfig(gitIn, repo);
		return (await run("git", ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=dirty"], repo)).split("\n").map((l) => l.trim()).filter(Boolean);
	}

	/**
	 * Every changed or untracked file: `["?", path]` for untracked, `["M", path]` for a tracked change. `-uall`: a
	 * `status.showUntrackedFiles=no` config must not hide a file (#76). Porcelain v2, whose lines never start with a space.
	 */
	async statusEntries(repo: string): Promise<string[]> {
		await assertConfig(gitIn, repo);
		const lines = (await run("git", ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=dirty"], repo)).split("\0").filter(Boolean);
		return lines.flatMap((l) => (l.startsWith("? ") ? [`? ${l.slice(2)}`] : l.startsWith("1 ") ? [`M ${l.split(" ").slice(8).join(" ")}`] : l.startsWith("u ") ? [`M ${l.split(" ").slice(10).join(" ")}`] : []));
	}

	/**
	 * Undoes only what appeared after `before` (from `statusEntries`): a file that was unchanged and now differs is restored,
	 * then a new untracked file is removed. Restoring first: a run that edited .gitignore must not make an ignored .env look new.
	 * Anything already changed or untracked before stays as it was (#76).
	 */
	async discardNew(repo: string, before: string[], since = 0): Promise<void> {
		const had = new Set(before.map((e) => e.slice(2)));
		const fresh = async (kind: string) => (await this.statusEntries(repo)).filter((e) => e.startsWith(kind) && !had.has(e.slice(2))).map((e) => e.slice(2));
		for (const path of await fresh("M ")) await run("git", ["-c", `core.hooksPath=${noHooks()}`, "checkout", "--", path], repo, false, scrubbedEnv()).catch(() => undefined); // post-checkout is repo code (#80)
		for (const path of await fresh("? ")) {
			try {
				const target = join(repo, path);
				const stat = lstatSync(target);
				// Older than the run: a file the run un-ignored (a .gitignore edit), such as your .env, not one it wrote.
				if (stat.mtimeMs < since - 1000) continue;
				// A link the run made is removed itself, never followed.
				rmSync(stat.isSymbolicLink() ? target : insideRoot(repo, path, true), { force: true });
			} catch {
				// Best effort: what stays is still seen by the uncommitted-changes checks.
			}
		}
	}

	/** `trackedOnly`: your own checkout, where an untracked file may be notes or a `.env` (#80): only tracked changes and what you staged. */
	async commitAll(repo: string, message: string, runHooks = false, trackedOnly = false): Promise<boolean> {
		if (!(await this.uncommitted(repo)).length) return false;
		const { cfg, env } = crewCommit(runHooks);
		await run("git", [...cfg, "add", trackedOnly ? "-u" : "-A"], repo, false, env);
		if (trackedOnly && (await run("git", ["diff", "--cached", "--quiet"], repo).then(() => true, () => false))) return false; // only untracked files: nothing to commit
		await run("git", [...cfg, "commit", "-q", "-m", message], repo, false, env);
		return true;
	}

	/** Run in a job tree: its config is checked first, since a step could have changed origin's URL or `core.sshCommand` (#80). */
	async fetchBase(repo: string, base?: string): Promise<{ base: string; sha: string }> {
		const from = base ?? (await defaultBranch(repo));
		if (!SAFE_BRANCH.test(from)) throw new Error(`refusing to fetch ${from}`);
		await assertConfig(gitIn, repo);
		return fetchOrigin(repo, from);
	}

	/** `git merge-tree` writes no file. A merge driver in the config is a command, so the config is checked first. */
	async mergeConflicts(repo: string, sha: string): Promise<string[]> {
		await assertGitVersion(repo); // also a fix job's merge (#94), whose worktree skipped the check
		await assertConfig(gitIn, repo);
		return run("git", ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", "HEAD", sha], repo).then(
			() => [],
			(e: RunError) => {
				if (e.exitCode !== 1) throw e; // 1 is a conflict; anything else is a failure
				return e.stdout.split("\0").slice(1).filter(Boolean); // the tree, then each conflicting file once
			},
		);
	}

	/** Never a rebase or a fast-forward: the pushed branch only grows. `git merge` writes files, so the config is checked first (#80). */
	async merge(repo: string, sha: string, message: string, noCommit = false): Promise<void> {
		if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`refusing to merge ${sha}`);
		await assertConfig(gitIn, repo);
		if (noCommit && (await mergeHead(repo)) === sha) return; // a resume: the merge already waits in the tree
		const { cfg, env } = crewCommit(); // the normal env: a Git LFS smudge may need its credentials; the filters are the pinned config
		await run("git", [...cfg, "merge", "--no-ff", "--no-edit", "-q", ...(noCommit ? ["--no-commit"] : []), "-m", message, sha], repo, false, env).catch(async (e: RunError) => {
			if (!noCommit || e.exitCode !== 1 || (await mergeHead(repo)) !== sha) throw e; // only this merge's conflicts are left for the worker
		});
	}

	/** Undoes crew's own merge of `sha` (a rejected job's resolve round); a merge of anything else is left alone. True if it aborted. */
	async abortMerge(repo: string, sha: string): Promise<boolean> {
		if ((await mergeHead(repo)) !== sha) return false;
		await assertConfig(gitIn, repo);
		await run("git", ["-c", `core.hooksPath=${noHooks()}`, "merge", "--abort"], repo);
		return true;
	}

	async firstMerge(repo: string, sha: string, head: string): Promise<string | undefined> {
		return (await run("git", ["rev-list", "--merges", "--ancestry-path", "--reverse", `${sha}..${head}`], repo)).split("\n").find(Boolean); // two shas crew read, never a name
	}

	/** The commit a merge in the tree waits to conclude, if any. */
	async mergeInProgress(repo: string): Promise<string | undefined> {
		return mergeHead(repo);
	}

	/** Paths with unmerged entries in the index (`git ls-files -u`): a merge with conflicts not yet resolved. Reads the index only. */
	async unmergedFiles(repo: string): Promise<string[]> {
		return [...new Set((await run("git", ["ls-files", "-u", "-z"], repo)).split("\0").filter(Boolean).map((l) => l.slice(l.indexOf("\t") + 1)))];
	}

	async mergeBase(repo: string, a: string, b: string): Promise<string> {
		return run("git", ["merge-base", a, b], repo);
	}

	async commitsTouching(repo: string, from: string, to: string, paths: string[]): Promise<string[]> {
		return (await run("git", ["log", "--no-decorate", "--no-color", "--format=%h %s", "-n", "10", `${from}..${to}`, "--", ...paths], repo)).split("\n").filter(Boolean);
	}

	async changedFiles(repo: string, from: string, to: string): Promise<string[]> {
		// No rename detection: a renamed file counts as its old and its new path.
		return (await run("git", ["diff", "--name-only", "--no-renames", "-z", from, to], repo)).split("\0").filter(Boolean);
	}

	diffChanges = diffChanges;
	ignoredPaths = ignoredPaths;
	hooksGlob = hooksGlob;

	async diff(repo: string, from: string, to: string, paths: string[]): Promise<string> {
		if (!paths.length) return "";
		// No external diff, textconv or color: the repo's own config and .gitattributes must not run anything or reshape the output.
		return run("git", ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "-U0", from, to, "--", ...paths], repo);
	}

	/**
	 * Where `origin` pushes, as the checkout's config says before any step ran: saved on the job, so a step cannot redirect the push.
	 * None for a repo that uses Git LFS: LFS uploads its objects from the checkout's pre-push hook, so it pushes from the checkout, as
	 * before. Decided here, at the start, because a worker could add `filter=lfs` to choose the old push.
	 */
	async pushUrl(repo: string): Promise<string | undefined> {
		if (await usesLfs(repo, "HEAD")) return undefined;
		const url = (await run("git", ["remote", "get-url", "--push", "origin"], repo).catch(() => "")).trim();
		return url && !url.startsWith("-") && !/\s/.test(url) ? url : undefined;
	}

	/** `url`: the job's saved push URL, read from no repository, so the checkout's config (sshCommand, insteadOf, credential.helper) runs nothing. */
	async remoteSha(repo: string, branch: string, url?: string): Promise<string | undefined> {
		if (!SAFE_BRANCH.test(branch)) throw new Error(`refusing to look up branch ${branch}`);
		// The full ref: a bare name also matches other/<name>.
		const ref = `refs/heads/${branch}`;
		const lines = url ? await run("git", [`--git-dir=${missingGitDir()}`, "ls-remote", "--heads", "--", url, ref], tmpdir()) : await run("git", ["ls-remote", "--heads", "origin", ref], repo);
		// git matches the end of a ref, so x/refs/heads/<branch> comes back too.
		return lines.split("\n").map((l) => l.split(/\s+/)).find(([, name]) => name === ref)?.[0];
	}

	/**
	 * The exact reviewed commit, not whatever the branch points at by the time of the push. Output is shown live.
	 * With `url` (the job's saved push URL), from a new bare repo that borrows the checkout's objects: the checkout's
	 * config and hooks, which a step can write, take no part (#80). Jobs saved before that push from the checkout.
	 */
	async push(repo: string, branch: string, sha: string, url?: string): Promise<void> {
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

	async findPr(repo: string, branch: string, base?: string): Promise<string | undefined> {
		// Only an open PR counts: a closed or merged one is not this job's PR.
		// A fork's PR with the same branch name is not this branch's PR.
		const found = await run("gh", ["pr", "list", "--head", branch, "--state", "open", "--json", "url,baseRefName,isCrossRepository", "--jq", 'map(select(.isCrossRepository | not)) | .[0] | select(.) | .url + " " + .baseRefName'], repo);
		if (!found) return undefined;
		const [url, into] = found.split(" ");
		// A PR someone opened by hand into another branch: reusing it would put the job's work there, not where you chose (#40).
		const want = base ?? (await run("gh", ["repo", "view", "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"], repo));
		if (into !== want) throw new PrBaseMismatch(`the open PR ${url} for ${branch} goes into ${into}, not ${want}: change its base on GitHub, or approve with --base ${into}`, url);
		return url;
	}

	async openPr(repo: string, n: number, branch: string): Promise<string | undefined> {
		const pr = JSON.parse(await run("gh", ["pr", "view", String(n), "--json", "state,url,headRefName,isCrossRepository"], repo)) as { state: string; url: string; headRefName: string; isCrossRepository: boolean };
		return pr.state === "OPEN" && !pr.isCrossRepository && pr.headRefName === branch ? pr.url : undefined;
	}

	/** Review threads (#132): src/review-gh.ts. */
	readonly replyToReview = reviewGh.replyToReview;
	readonly threadReplies = reviewGh.threadReplies;
	readonly resolveReviewThread = reviewGh.resolveReviewThread;
	readonly commentIssueOnce = reviewGh.commentIssueOnce;
	readonly branchHas = reviewGh.branchHas;

	async createPr(repo: string, branch: string, title: string, body: string, base?: string, draft = false): Promise<string> {
		if (base !== undefined && !SAFE_BRANCH.test(base)) throw new Error(`refusing to open a PR into ${base}`);
		// No base: gh opens it into the repo's default branch, which need not be main (#41). `=`: a title starting with "-" stays a value.
		return withBodyFile(body, (bodyFile) => run("gh", ["pr", "create", ...(base ? ["--base", base] : []), "--head", branch, `--title=${title}`, "--body-file", bodyFile, ...(draft ? ["--draft"] : [])], repo));
	}

	async releaseIssue(job: Job): Promise<void> {
		const number = job.issue ?? Number(/#(\d+)$/.exec(job.ci?.issue ?? "")?.[1]);
		if (!number) return;
		const other = job.ci?.issue ? ["-R", job.ci.issue.replace(/#\d+$/, "")] : job.issueRepo ? ["-R", job.issueRepo] : []; // the repo the issue is in (#114: the PR's)
		await run("gh", ["issue", "edit", String(number), ...other, "--remove-assignee", "@me"], job.baseRepo ?? job.repo);
	}

	async findIssue(repo: string, title: string): Promise<string | undefined> {
		const same = (t: string) => t.trim().toLowerCase();
		// ponytail: whole title only, so a reworded duplicate gets filed; a person closes it.
		// One quoted phrase: `repo:` or `is:` in model text stays text.
		const search = `"${title.replace(/["\\]/g, " ")}" in:title`;
		const found = JSON.parse(await run("gh", ["issue", "list", "--state", "all", "--limit", "30", `--search=${search}`, "--json", "title,url", "--repo", await originRepo(repo)], repo)) as { title: string; url: string }[];
		return found.find((i) => same(i.title) === same(title))?.url;
	}

	async createIssue(repo: string, title: string, body: string, label?: string, slug?: string): Promise<string> {
		const target = slug ?? (await originRepo(repo));
		return withBodyFile(body, (bodyFile) => run("gh", ["issue", "create", `--title=${title}`, ...(label ? ["--label", label] : []), "--body-file", bodyFile, "--repo", target], repo));
	}

	/** gh resolves the repo of `gh repo view` as it resolves the base of `gh pr create` (its default repo), so the issue and the PR land in one repo. */
	async prRepo(repo: string): Promise<string> {
		const url = (await run("gh", ["repo", "view", "--json", "url", "--jq", ".url"], repo)).trim();
		if (!/^https:\/\/[\w.-]+\/[\w.-]+\/[\w.-]+$/.test(url)) throw new Error(`gh repo view gave no repository URL (${url.slice(0, 80)})`);
		return url.slice("https://".length);
	}

	async searchIssues(repo: string, o: { kind: "issue" | "pr"; state: "open" | "all"; limit: number; search?: string; slug?: string }): Promise<IssueRef[]> {
		const found = JSON.parse(await run("gh", [o.kind, "list", "--state", o.state, "--limit", String(o.limit), ...(o.search ? [`--search=${o.search}`] : []), "--json", "number,title,url,state,body", "--repo", o.slug ?? (await originRepo(repo))], repo)) as Omit<IssueRef, "kind">[]; // `--search=`: task text never becomes an option
		return found.map((i) => ({ kind: o.kind, number: i.number, title: i.title, url: i.url, state: i.state, body: i.body ?? "" }));
	}

	async assignIssue(repo: string, n: number, slug?: string): Promise<boolean> {
		return new GhBoard().assign(repo, n, slug ?? (await originRepo(repo)));
	}
}
