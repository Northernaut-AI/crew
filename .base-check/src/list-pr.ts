/**
 * What a list run reads about its PR (#96), through gh from a folder that is not the repo, with the repo named, as pr.ts does.
 * Every read throws on a gh failure: the run notes it and asks again, never guesses.
 */
import { REVIEWER_PERMISSIONS } from "./fix-review.ts";
import type { FileChange } from "./list-stops.ts";
import { type CiState, ciState, type GhExec, type GitHubRepo, json, lines, oneLine, type RollupEntry } from "./pr.ts";

interface ListPrState {
	state: "OPEN" | "MERGED" | "CLOSED";
	head: string;
	base: string;
	isDraft: boolean;
	mergeable: string;
	mergeStateStatus: string;
	reviewDecision: string;
	ci: CiState;
	/** The names of the checks on the head that succeeded: SUCCESS, not SKIPPED or NEUTRAL, which `ci` counts as passed. */
	succeeded: string[];
	/** The PR's labels (auto merge: `crew:hold`, #116). */
	labels: string[];
	/** How many files the PR changes, as GitHub counts them; undefined when gh gave no count. */
	changedFiles?: number;
}

/** The gh of one repo: from `cwd`, first output line in the error. Also src/merge-gh.ts's (#116). */
export function ghFor(origin: GitHubRepo, exec: GhExec, cwd: string) {
	const host = ["--hostname", origin.host];
	const gh = async (args: string[]) => {
		const r = await exec("gh", args, { cwd, timeout: 60_000 });
		if (r.code !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${r.out.trim().split(/\r?\n/)[0]}`);
		return r.out;
	};
	const api = (path: string, jq: string, paginate = true) => gh(["api", `repos/${origin.owner}/${origin.name}/${path}`, ...host, ...(paginate ? ["--paginate"] : []), "--jq", jq]);
	return { gh, api };
}

/** The PR now: open, merged or closed, its head, GitHub's merge state and the checks on its head commit. */
export async function readListPr(origin: GitHubRepo, n: number, exec: GhExec, cwd: string): Promise<ListPrState> {
	const { gh } = ghFor(origin, exec, cwd);
	const out = await gh(["pr", "view", String(n), "-R", origin.slug, "--json", "state,headRefOid,baseRefName,isDraft,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,labels,changedFiles"]);
	const pr = json<{
		state: ListPrState["state"]; headRefOid: string; baseRefName: string; isDraft: boolean; mergeable: string; mergeStateStatus: string; reviewDecision?: string | null; statusCheckRollup?: RollupEntry[] | null; labels?: { name: string }[] | null; changedFiles?: number | null;
	}>(out, "pr view");
	const rollup = pr.statusCheckRollup ?? [];
	const succeeded = rollup.filter((e) => (e.__typename === "StatusContext" ? e.state : e.status === "COMPLETED" && e.conclusion) === "SUCCESS").map((e) => e.name || e.context || "check");
	return { state: pr.state, head: pr.headRefOid, base: pr.baseRefName, isDraft: pr.isDraft, mergeable: pr.mergeable, mergeStateStatus: pr.mergeStateStatus, reviewDecision: pr.reviewDecision ?? "", ci: ciState(rollup), succeeded, labels: (pr.labels ?? []).map((l) => l.name), ...(Number.isInteger(pr.changedFiles) ? { changedFiles: pr.changedFiles! } : {}) };
}

/** The repo's default branch: where a PR crew opened with no chosen base goes. */
export async function defaultBranch(origin: GitHubRepo, exec: GhExec, cwd: string): Promise<string> {
	const out = await ghFor(origin, exec, cwd).gh(["repo", "view", origin.slug, "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"]);
	return oneLine(out, /^(?!-)(?!.*\.\.)[\w./-]+$/, "default branch"); // a branch name (actions.ts SAFE_BRANCH), never a gh notice
}

/**
 * The reviews that ask for changes, from people with write access (`REVIEWER_PERMISSIONS`, as review fix jobs read them): each
 * person's latest review counts. `standing`: one still asks. `newest`: the newest such review with an id above `after` (the last
 * one crew started a fix for), or undefined.
 */
export async function changesRequested(origin: GitHubRepo, n: number, exec: GhExec, cwd: string, after = 0): Promise<{ standing: boolean; newest?: number }> {
	const { api } = ghFor(origin, exec, cwd);
	const reviews = lines<{ id: number; state: string; user?: string | null }>(await api(`pulls/${n}/reviews`, ".[] | {id, state, user: .user.login} | tojson"));
	const latest = new Map<string, { id: number; state: string }>(); // a later approval or dismissal replaces a change request; a comment does not
	for (const r of reviews) if (r.user && ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state)) latest.set(r.user, r);
	const asks: number[] = [];
	for (const [user, r] of latest) {
		if (r.state !== "CHANGES_REQUESTED") continue;
		// No permission for a bot or a deleted account (404): not a writer. Any other failure throws.
		const permission = (await api(`collaborators/${encodeURIComponent(user)}/permission`, ".permission", false).catch((e: Error) => (/HTTP 404/.test(e.message) ? "" : Promise.reject(e)))).trim();
		if (REVIEWER_PERMISSIONS.includes(permission)) asks.push(r.id);
	}
	const newest = Math.max(...asks.filter((id) => id > after));
	return { standing: asks.length > 0, ...(Number.isFinite(newest) ? { newest } : {}) };
}

/** How many commits of `base` the PR's head lacks: 0 is up to date with it. */
export async function behindBy(origin: GitHubRepo, base: string, head: string, exec: GhExec, cwd: string): Promise<number> {
	const { api } = ghFor(origin, exec, cwd);
	const n = Number(oneLine(await api(`compare/${encodeURIComponent(base)}...${head}`, ".behind_by", false), /^\d+$/, "behind_by"));
	if (!Number.isInteger(n)) throw new Error(`gh api compare gave no behind_by for ${base}...${head.slice(0, 7)}`);
	return n;
}

const STATUS: Record<string, FileChange["status"]> = { added: "added", removed: "deleted" };

/**
 * The PR's files as GitHub will merge them, for the stop table. A renamed file counts as its old and new path. GitHub lists at most
 * 3000: with `expected` (the PR's own count), a shorter list throws, so a check on it never passes on a part (fix round 3).
 */
export async function prFiles(origin: GitHubRepo, n: number, exec: GhExec, cwd: string, expected?: number): Promise<FileChange[]> {
	const { api } = ghFor(origin, exec, cwd);
	const files = lines<{ filename: string; status: string; deletions: number; previous_filename?: string | null }>(await api(`pulls/${n}/files?per_page=100`, ".[] | {filename, status, deletions, previous_filename} | tojson"));
	if (expected !== undefined && files.length < expected) throw new Error(`GitHub lists ${files.length} of PR #${n}'s ${expected} files: crew cannot see them all`);
	return files.flatMap((f) => [
		{ path: f.filename, status: STATUS[f.status] ?? "modified", removed: f.deletions },
		...(f.previous_filename ? [{ path: f.previous_filename, status: "deleted" as const, removed: 0 }] : []),
	]);
}
