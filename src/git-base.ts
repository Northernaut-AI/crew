import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { redact } from "./ci-pr-body.ts";
import { lockHolder, withJobLock } from "./job-lock.ts";
import type { FileChange } from "./list-stops.ts";
import { noHooks, run } from "./run.ts";

/** The base branch for #131: fetching it, the git version the base sync needs, and a merge in progress. Used by src/actions.ts. */

/**
 * Fetches `branch` into origin/<branch> and returns its commit. A full refspec: a single-branch clone has no origin/<branch>
 * otherwise (#90). A failed fetch throws: a job never goes on from an old base without saying so (#131). A hung one (a dead network, an ssh
 * prompt) is stopped after `timeoutMs` and fails the same way, so a start falls back to the local base (review minor).
 */
export async function fetchOrigin(repo: string, branch: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<{ base: string; sha: string }> {
	// No repo hooks: a step can write .git/hooks (reference-transaction runs on a fetch). The env keeps credentials for the fetch.
	const fetch = () => run("git", ["-c", `core.hooksPath=${noHooks()}`, "fetch", "-q", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], repo, false, undefined, timeoutMs);
	// Board jobs share origin/<branch>: two fetches at once can meet on its ref lock, so a lock error gets one more try.
	await fetch().catch((e: Error) => (/cannot lock ref|unable to update local ref|\.lock'?: File exists/i.test(e.message) ? fetch() : Promise.reject(e))).catch((e) => {
		throw new Error(`could not fetch ${branch} from origin, so crew cannot work on the latest ${branch}: ${e instanceof Error ? e.message : e}`);
	});
	return { base: branch, sha: await run("git", ["rev-parse", `refs/remotes/origin/${branch}^{commit}`], repo) };
}

/** A branch name safe to pass to git and gh: no option, glob, shell character or `..`. */
export const SAFE_BRANCH = /^(?!-)(?!.*\.\.)[\w./-]+$/;

/** How long crew's own fetch and `ls-remote` may take before they count as failed. */
export const FETCH_TIMEOUT_MS = 300_000;
export const LS_REMOTE_TIMEOUT_MS = 60_000;

/** Where a local job starts when your checkout cannot start it (#115): a worktree from commit `sha` of `from`; `note`, said at the job's first stop. */
export interface StartAt {
	from: string;
	sha?: string;
	note?: string;
}

/**
 * Where a local job asked for in your checkout starts (#115), read without changing the checkout (no switch, no merge, no reset). No
 * `sha`: in the checkout, since HEAD is on `from` and has every commit of origin/<from>. Else from origin/<from>'s commit, in a worktree.
 * A failed fetch: from your local <from>, and the note says so, with git's reason (in the checkout when HEAD is on it). A diverged base: the
 * note counts your local commits the job leaves out.
 */
export async function startAt(repo: string, from: string): Promise<StartAt> {
	const head = await run("git", ["branch", "--show-current"], repo);
	const origin = await fetchOrigin(repo, from).then((r) => r.sha, (e: Error) => e);
	if (origin instanceof Error) {
		const local = await run("git", ["rev-parse", "--verify", "-q", `refs/heads/${from}^{commit}`], repo).catch(() => Promise.reject(new Error(`could not fetch ${from} from origin, and there is no local ${from} to start from`)));
		const m = /-> (\d+|timed out after \d+ s): ?(.*)/.exec(origin.message);
		const why = redact(m?.[2] || m?.[1] || "no reason given").slice(0, 200); // git's first line: offline, or a login that expired
		const note = `could not fetch ${from} from origin (${why}): the job starts from your local ${from} (${local.slice(0, 7)})`;
		return head === from ? { from, note } : { from, sha: local, note: `${note} in its own worktree; your checkout is untouched` };
	}
	const fresh = head === from && (await run("git", ["merge-base", "--is-ancestor", origin, "HEAD"], repo).then(() => true, () => false)); // equal, or ahead: your commits stay (#131)
	if (fresh) return { from };
	const why = head === from ? `your local ${from} does not have origin/${from}'s latest commits` : `your checkout is on ${head ? head : "a detached HEAD"}, not ${from}`;
	const mine = Number(await run("git", ["rev-list", "--count", `${origin}..refs/heads/${from}`], repo).catch(() => "0")); // a diverged base: your own commits
	const left = mine > 0 ? `; your ${mine} local commit${mine === 1 ? "" : "s"} on ${from} ${mine === 1 ? "is" : "are"} not in the job` : "";
	return { from, sha: origin, note: `${why}: the job starts from origin/${from} (${origin.slice(0, 7)}) in its own worktree; your checkout is untouched${left}` };
}

/** The lock of one checkout, for `withCheckoutLock`: in crew's home, named by the checkout's real path. */
export const checkoutLock = (repo: string): { dir: string; id: string } => ({
	dir: join(process.env.CREW_HOME ?? join(homedir(), ".crew"), "checkout-locks"),
	id: `checkout-${createHash("sha256").update(realpathSync(repo)).digest("hex").slice(0, 16)}`,
});

/**
 * Runs `work` while no other crew process starts a job in the same checkout (review minor: two `crew run`s at once both saw HEAD on the
 * base, and the second switched the checkout under the first). The holder's lock has a heartbeat (src/job-lock.ts refreshes it every
 * 5 s): crew waits as long as it beats, however long the other start takes, and takes the lock over once the beat stops (30 s: a crashed
 * process). An error of `work` itself is never retried. Within one process the lock is shared, so `work` reads HEAD again itself.
 */
export async function withCheckoutLock<T>(repo: string, work: () => Promise<T>, pollMs = 250): Promise<T> {
	const { dir, id } = checkoutLock(repo);
	const cannot = (e: unknown) => new Error(`crew could not take the start lock of ${repo} (${join(dir, `${id}.lock`)}): ${e instanceof Error ? e.message : e}`);
	try {
		mkdirSync(dir, { recursive: true });
	} catch (e) {
		throw cannot(e);
	}
	for (let tries = 0; ; ) {
		let ran = false;
		try {
			return await withJobLock(dir, id, () => ((ran = true), work()));
		} catch (e) {
			if (ran) throw e;
			if (lockHolder(dir, id) === undefined && ++tries >= 3) throw cannot(e); // no live holder, and still no lock: not a wait
			await new Promise((done) => setTimeout(done, pollMs));
		}
	}
}

/** `git merge-tree --write-tree`, which the base sync needs (#131), came with git 2.38. */
export const gitTooOld = (version: string, minor = 38): boolean => {
	const m = /(\d+)\.(\d+)/.exec(version);
	return !m || Number(m[1]) < 2 || (Number(m[1]) === 2 && Number(m[2]) < minor);
};
let gitChecked = false;
/** At the start of a local job, not at its first sync point. */
export async function assertGitVersion(repo: string): Promise<void> {
	if (gitChecked) return;
	const version = await run("git", ["--version"], repo);
	if (gitTooOld(version)) throw new Error(`${version}: crew needs git 2.38 or later (git merge-tree --write-tree, and git show --remerge-diff for a conflict fix's review), to bring the base branch into a job`);
	gitChecked = true;
}

/** The commit's tree routes a path through Git LFS (`filter=lfs` in a .gitattributes). Reads the tree, runs no filter. */
export async function usesLfs(repo: string, sha: string): Promise<boolean> {
	return run("git", ["grep", "-q", "-e", "filter=lfs", sha, "--", ".gitattributes", ":(glob)**/.gitattributes"], repo).then(
		() => true,
		() => false,
	);
}

/** The commit a merge in `repo` waits to conclude, if any. */
export async function mergeHead(repo: string): Promise<string | undefined> {
	const file = resolve(repo, await run("git", ["rev-parse", "--git-path", "MERGE_HEAD"], repo));
	return existsSync(file) ? readFileSync(file, "utf8").trim() : undefined;
}

const STATUS: Record<string, FileChange["status"]> = { A: "added", D: "deleted" };

const real = (path: string) => {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path); // a hooks folder that does not exist yet
	}
};

/**
 * The folder the checkout's `core.hooksPath` names inside the repo, as a glob (`.husky/_/**`), or none (unset, or outside the repo). An
 * absolute path (also `~/`, which git expands) counts when it is inside the repo's top folder (fix round 3).
 */
export async function hooksGlob(repo: string): Promise<string[]> {
	const set = (await run("git", ["config", "--get", "core.hooksPath"], repo).catch((e: Error & { exitCode?: number | null }) => (e.exitCode === 1 ? "" : Promise.reject(e)))).trim(); // 1: unset
	const dir = set.startsWith("~/") ? join(homedir(), set.slice(2)) : set;
	const inside = isAbsolute(dir) ? relative(real((await run("git", ["rev-parse", "--show-toplevel"], repo)).trim()), real(dir)) : dir;
	const rel = inside.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
	return rel && !rel.startsWith("/") && !/^[A-Za-z]:/.test(rel) && !rel.startsWith("~") && !rel.split("/").includes("..") ? [`${rel}/**`] : [];
}

/** Which of `paths` the checkout's ignore rules ignore (#188): a git-ignored file a step force-added. `--no-index`: tracked files too. */
export async function ignoredPaths(repo: string, paths: string[]): Promise<string[]> {
	if (!paths.length) return [];
	return run("git", ["check-ignore", "--no-index", "--", ...paths], repo).then(
		(out) => {
			const found = out.split(/\r?\n/).filter(Boolean);
			if (found.some((p) => !paths.includes(p))) throw new Error("git check-ignore quoted a path crew cannot match"); // fail closed: the push stops
			return found;
		},
		(e: Error & { exitCode?: number | null }) => (e.exitCode === 1 ? [] : Promise.reject(e)), // 1: none is ignored
	);
}

/**
 * Each file changed from `from` to `to` (#96): its status, the lines it lost (0 for a binary file) and whether it is a gitlink.
 * Tree to tree, with no renames, textconv or external diff, so nothing from the repo's config runs or reshapes the output.
 */
export async function diffChanges(repo: string, from: string, to: string): Promise<FileChange[]> {
	const diff = (mode: string) => run("git", ["diff", mode, "-z", "--no-renames", "--no-ext-diff", "--no-textconv", from, to], repo).then((o) => o.split("\0"));
	const [raw, num] = await Promise.all([diff("--raw"), diff("--numstat")]);
	const removed = new Map<string, number | "binary">();
	for (const entry of num) {
		const [, del, path] = /^(?:\d+|-)\t(\d+|-)\t(.*)$/s.exec(entry) ?? [];
		if (path !== undefined) removed.set(path, del === "-" ? "binary" : Number(del));
	}
	const out: FileChange[] = [];
	for (let i = 0; i + 1 < raw.length; i += 2) {
		const [, oldMode, newMode, status] = /^:(\d+) (\d+) \S+ \S+ (\w)/.exec(raw[i]) ?? [];
		if (!status) continue;
		const path = raw[i + 1];
		const lost = removed.get(path) ?? 0;
		out.push({ path, status: STATUS[status] ?? "modified", removed: lost === "binary" ? 0 : lost, ...(lost === "binary" ? { binary: true } : {}), ...(newMode === "160000" || oldMode === "160000" ? { gitlink: true } : {}) });
	}
	return out;
}
