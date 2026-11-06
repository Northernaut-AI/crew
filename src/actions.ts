import { spawn } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { loadConfig } from "./config.ts";
import { assertConfig, type Git, pinConfig } from "./git-guard.ts";
import { PrBaseMismatch } from "./types.ts";
import type { Actions, Job } from "./types.ts";

/**
 * Runs a command without a shell. With `echo`, output is also streamed to the console, but through
 * pipes, not the terminal, so nothing can wait for typing.
 */
export function run(cmd: string, args: string[], cwd: string, echo = false, env?: NodeJS.ProcessEnv): Promise<string> {
	// A repo's core.fsmonitor is a command; -c also reaches nested repos' git processes (GIT_CONFIG_PARAMETERS).
	// ignoreSubmodules=dirty: status does not look inside a nested repo (status calls also pass the flag, which beats .gitmodules).
	if (cmd === "git") args = ["-c", "core.fsmonitor=false", "-c", "diff.ignoreSubmodules=dirty", ...args];
	if (cmd === "gh") env = noFsmonitorEnv(env ?? process.env); // gh runs git itself
	return new Promise((resolve, reject) => {
		const child = spawn(cmd, args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], ...(env ? { env } : {}) });
		let out = "";
		let err = "";
		child.stdout?.on("data", (d) => {
			out += d;
			if (echo) process.stdout.write(d);
		});
		child.stderr?.on("data", (d) => {
			err += d;
			if (echo) process.stderr.write(d);
		});
		child.on("error", reject);
		child.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`${cmd} ${args.join(" ")} -> ${code}: ${err.trim() || out.trim()}`))));
	});
}

/** Never passed to code from the target repo (tests, hooks), which an agent may have written. Defence in depth, not a boundary. */
const SECRET_ENV = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|PRIVATE_KEY/i;

export function scrubbedEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	return Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET_ENV.test(k)));
}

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

/** `env` plus core.fsmonitor=false as one more GIT_CONFIG_* entry (kept after any already set), for tools that run git themselves. */
export function noFsmonitorEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const n = /^\d+$/.test(env.GIT_CONFIG_COUNT ?? "") ? Number(env.GIT_CONFIG_COUNT) : 0;
	return { ...env, GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: "core.fsmonitor", [`GIT_CONFIG_VALUE_${n}`]: "false" };
}

/** Author and committer of the commits crew makes for CI agents (the same identity fix-runner sets). */
export const CREW_COMMITTER = { name: "Northernaut fix team", email: "fix-team@users.noreply.github.com" };
/** An empty folder as core.hooksPath, so no repo hook runs (unlike /dev/null, this works on Windows too). */
let noHooksDir: string | undefined;
const noHooks = () => (noHooksDir ??= mkdtempSync(join(tmpdir(), "crew-nohooks-")));

/** The commit's tree routes a path through Git LFS (`filter=lfs` in a .gitattributes). Reads the tree, runs no filter. */
async function usesLfs(repo: string, sha: string): Promise<boolean> {
	return run("git", ["grep", "-q", "-e", "filter=lfs", sha, "--", ".gitattributes", ":(glob)**/.gitattributes"], repo).then(
		() => true,
		() => false,
	);
}

/**
 * Runs `use` with `text` in a new private file, then deletes it (#39). PR bodies hold plans and reviews: they no longer pile up in
 * the shared temp folder with default permissions, and two PRs opened in the same millisecond no longer share one file.
 */
export async function withBodyFile<T>(text: string, use: (file: string) => Promise<T>): Promise<T> {
	const dir = mkdtempSync(join(tmpdir(), "crew-body-"));
	const file = join(dir, "body.md");
	try {
		writeFileSync(file, text, { mode: 0o600 });
		return await use(file);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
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
	async prepareBranch(repo: string, branch: string, base?: string): Promise<void> {
		if (base !== undefined && !SAFE_BRANCH.test(base)) throw new Error(`refusing to start from ${base}`);
		const dirty = await run("git", ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=dirty"], repo); // a showUntrackedFiles=no config must not hide a file
		if (dirty) throw new Error(`Working tree in ${repo} has uncommitted changes; commit or stash them first`);
		await run("git", ["switch", base ?? (await defaultBranch(repo))], repo);
		await run("git", ["pull", "--ff-only"], repo).catch(() => undefined);
		await pinConfig(gitIn, repo); // the git config a person has when the job starts is what crew trusts (#80); before the switch, so a failed pin leaves you on your branch
		await run("git", ["switch", "-c", branch], repo);
	}

	async prepareWorktree(repo: string, branch: string, fix?: { from: string; sha?: string }): Promise<string> {
		const from = fix?.from ?? (await defaultBranch(repo));
		if (!SAFE_BRANCH.test(branch) || !SAFE_BRANCH.test(from) || (fix?.sha !== undefined && !/^[0-9a-f]{40}$/.test(fix.sha))) throw new Error(`refusing worktree for branch ${branch} from ${from}`);
		const cfg = loadConfig(repo);
		const dir = join(worktreesRoot(), branch.replaceAll("/", "-"));
		// A full refspec: a single-branch clone has no origin/<from> otherwise (#90).
		await run("git", ["fetch", "origin", `+refs/heads/${from}:refs/remotes/origin/${from}`], repo);
		if (fix?.sha) {
			// The commit the person looked at: code pushed to the PR since then is not what gets planned and run (#90).
			const now = await run("git", ["rev-parse", `refs/remotes/origin/${from}^{commit}`], repo);
			if (now !== fix.sha) throw new Error(`${from} moved after you looked: it is now at ${now.slice(0, 7)}. Look again, then start the fix.`);
		}
		try {
			// Inside the try: a half-finished add can leave a folder or the (job-unique) branch behind.
			await run("git", ["worktree", "add", "-b", branch, dir, fix?.sha ?? `origin/${from}`], repo);
			// A fix job runs on someone's PR branch: its install scripts and the copied .env files wait for a person (#90).
			if (fix) return (await pinConfig(gitIn, dir), dir); // inside the try: a failed pin removes the worktree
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
		return run("git", ["merge-base", "--is-ancestor", older, newer], repo).then(
			() => true,
			() => false,
		);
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
		const { name, email } = CREW_COMMITTER;
		const cfg = [...(runHooks ? [] : ["-c", `core.hooksPath=${noHooks()}`]), "-c", `user.name=${name}`, "-c", `user.email=${email}`, "-c", "commit.gpgsign=false"];
		// Identity variables beat user.name/user.email, so they are set too. A hook is repo code a step could have edited, so it gets no tokens.
		const env = { ...(runHooks ? scrubbedEnv() : process.env), GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
		await run("git", [...cfg, "add", trackedOnly ? "-u" : "-A"], repo, false, env);
		if (trackedOnly && (await run("git", ["diff", "--cached", "--quiet"], repo).then(() => true, () => false))) return false; // only untracked files: nothing to commit
		await run("git", [...cfg, "commit", "-q", "-m", message], repo, false, env);
		return true;
	}

	async changedFiles(repo: string, from: string, to: string): Promise<string[]> {
		// No rename detection: a renamed file counts as its old and its new path.
		return (await run("git", ["diff", "--name-only", "--no-renames", "-z", from, to], repo)).split("\0").filter(Boolean);
	}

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

	async createPr(repo: string, branch: string, title: string, body: string, base?: string, draft = false): Promise<string> {
		if (base !== undefined && !SAFE_BRANCH.test(base)) throw new Error(`refusing to open a PR into ${base}`);
		// No base: gh opens it into the repo's default branch, which need not be main (#41). `=`: a title starting with "-" stays a value.
		return withBodyFile(body, (bodyFile) => run("gh", ["pr", "create", ...(base ? ["--base", base] : []), "--head", branch, `--title=${title}`, "--body-file", bodyFile, ...(draft ? ["--draft"] : [])], repo));
	}

	async releaseIssue(job: Job): Promise<void> {
		const number = job.issue ?? Number(/#(\d+)$/.exec(job.ci?.issue ?? "")?.[1]);
		if (!number) return;
		const other = job.ci?.issue ? ["-R", job.ci.issue.replace(/#\d+$/, "")] : [];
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

	async createIssue(repo: string, title: string, body: string, label: string): Promise<string> {
		const slug = await originRepo(repo);
		return withBodyFile(body, (bodyFile) => run("gh", ["issue", "create", `--title=${title}`, "--label", label, "--body-file", bodyFile, "--repo", slug], repo));
	}
}
