/**
 * What auto merge and the revert net read on GitHub (#116, #189, ADR 0024), through gh from a folder that is not the repo, with the
 * repo named, as src/list-pr.ts does. Every read throws on a gh failure: crew looks again later, and never merges on a guess.
 */
import { ghFor } from "./list-pr.ts";
import { FULL_SHA, type GhExec, type GitHubRepo, jsonValue, lines, linesLike, oneLine } from "./pr.ts";

/** One required check of a PR, as `gh pr checks --json` buckets it. */
export interface RequiredCheck {
	name: string;
	bucket: "pass" | "fail" | "pending" | "skipping" | "cancel";
}

/** A check run on a commit: the newest run of each name counts. */
export interface CheckRun {
	id: number;
	name: string;
	status: string;
	conclusion: string | null;
	/** For a GitHub Actions job: `.../actions/runs/<run>/job/<job>`, which a re-run needs. */
	details_url?: string | null;
}

/**
 * The PR's required checks (branch protection and rulesets, as GitHub marks them), or "none" when the base requires none. gh 2.102
 * prints the JSON array and exits 1 when a check failed, 8 while one is pending: the array counts whatever the exit code. With no array,
 * gh says "no required checks reported on the '<branch>' branch" (checks, none required: "none") or "no checks reported on ..."
 * (nothing started yet: an empty list, so crew waits). Any other output is an error.
 */
export async function requiredChecks(origin: GitHubRepo, n: number, exec: GhExec, cwd: string): Promise<RequiredCheck[] | "none"> {
	const r = await exec("gh", ["pr", "checks", String(n), "-R", origin.slug, "--required", "--json", "name,bucket"], { cwd, timeout: 60_000 });
	const checks = jsonValue<RequiredCheck[]>(r.out);
	if (Array.isArray(checks)) return checks;
	if (/no required checks reported/i.test(r.out)) return "none";
	if (/no checks reported/i.test(r.out)) return [];
	throw new Error(`gh pr checks failed: ${r.out.trim().split(/\r?\n/)[0]}`);
}

const THREADS = "query($owner: String!, $name: String!, $n: Int!, $endCursor: String) { repository(owner: $owner, name: $name) { pullRequest(number: $n) { reviewThreads(first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor } nodes { isResolved } } } } }";

/** Whether any reviewer's latest review asks for changes, whatever their access (auto merge, #116; a fix job reads writers only). */
export async function changeRequested(origin: GitHubRepo, n: number, exec: GhExec, cwd: string): Promise<boolean> {
	const out = await ghFor(origin, exec, cwd).api(`pulls/${n}/reviews`, ".[] | {state, user: .user.login} | tojson");
	const latest = new Map<string, string>(); // a later approval or dismissal replaces a change request; a comment does not
	for (const r of lines<{ state: string; user?: string | null }>(out)) if (r.user && ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state)) latest.set(r.user, r.state);
	return [...latest.values()].includes("CHANGES_REQUESTED");
}

/** How many review threads of the PR are not resolved. */
export async function unresolvedThreads(origin: GitHubRepo, n: number, exec: GhExec, cwd: string): Promise<number> {
	const out = await ghFor(origin, exec, cwd).gh(["api", "graphql", "--hostname", origin.host, "--paginate", "-f", `query=${THREADS}`, "-f", `owner=${origin.owner}`, "-f", `name=${origin.name}`, "-F", `n=${n}`, "--jq", ".data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not) | 1"]);
	return linesLike(out, /^1$/).length;
}

/** The commit GitHub made when it merged the PR, or undefined while it has none. */
export async function mergeCommit(origin: GitHubRepo, n: number, exec: GhExec, cwd: string): Promise<string | undefined> {
	const out = await ghFor(origin, exec, cwd).gh(["pr", "view", String(n), "-R", origin.slug, "--json", "state,mergeCommit", "--jq", 'select(.state == "MERGED") | .mergeCommit.oid // empty']);
	return linesLike(out, FULL_SHA)[0];
}

/** Whether `sha` is on `branch` (REST compare: the branch's tip is it, or comes after it). */
export async function onBranch(origin: GitHubRepo, branch: string, sha: string, exec: GhExec, cwd: string): Promise<boolean> {
	const status = oneLine(await ghFor(origin, exec, cwd).api(`compare/${encodeURIComponent(branch)}...${sha}`, ".status", false), /^(?:identical|behind|ahead|diverged)$/, "compare status");
	return status === "identical" || status === "behind";
}

/** A commit's parents. A squash merge has one: the base's tip before the merge. */
export async function parents(origin: GitHubRepo, sha: string, exec: GhExec, cwd: string): Promise<string[]> {
	return linesLike(await ghFor(origin, exec, cwd).api(`commits/${sha}`, ".parents[].sha", false), FULL_SHA);
}

/** The check runs on a commit, the newest of each name. */
export async function checkRuns(origin: GitHubRepo, sha: string, exec: GhExec, cwd: string): Promise<CheckRun[]> {
	const out = await ghFor(origin, exec, cwd).api(`commits/${sha}/check-runs?per_page=100`, ".check_runs[] | {id, name, status, conclusion, details_url} | tojson");
	const newest = new Map<string, CheckRun>();
	for (const run of lines<CheckRun>(out)) if ((newest.get(run.name)?.id ?? -1) < run.id) newest.set(run.name, run);
	return [...newest.values()];
}

/** One re-run of a red check (#189): a GitHub Actions job by its job id, any other check run by GitHub's rerequest. Throws when GitHub refuses. */
export async function rerun(origin: GitHubRepo, run: CheckRun, exec: GhExec, cwd: string): Promise<void> {
	const job = /\/actions\/runs\/\d+\/job\/(\d+)/.exec(run.details_url ?? "")?.[1];
	await ghFor(origin, exec, cwd).gh(["api", "-X", "POST", `repos/${origin.owner}/${origin.name}/${job ? `actions/jobs/${job}/rerun` : `check-runs/${run.id}/rerequest`}`, "--hostname", origin.host]);
}

/**
 * Whether the repo has no CI at all (fix round 2), read fresh with REST only: no active workflow, no check run and no status on the base
 * branch's last 5 commits, and no check suite on the PR's head. Unknown throws, so crew waits and never merges on it: a failed read or
 * page, output with no count, a workflow list that does not add up to GitHub's total, or no base commit (fix round 3).
 */
export async function noCiNow(origin: GitHubRepo, base: string, head: string, exec: GhExec, cwd: string): Promise<boolean> {
	const { api } = ghFor(origin, exec, cwd);
	const count = async (path: string) => Number(oneLine(await api(path, ".total_count", false), /^\d+$/, `count from ${path}`));
	// Every page, as "<total> <workflows on this page> <active on this page>".
	const pages = linesLike(await api("actions/workflows?per_page=100", '"\\(.total_count) \\(.workflows | length) \\([.workflows[] | select(.state == "active")] | length)"'), /^\d+ \d+ \d+$/).map((l) => l.split(" ").map(Number));
	if (!pages.length || pages.some(([total]) => total !== pages[0][0]) || pages.reduce((sum, [, on]) => sum + on, 0) !== pages[0][0]) throw new Error("GitHub gave no whole list of workflows");
	if (pages.some(([, , active]) => active > 0)) return false;
	if ((await count(`commits/${head}/check-suites?per_page=1`)) > 0) return false;
	const commits = linesLike(await api(`commits?sha=${encodeURIComponent(base)}&per_page=5`, ".[].sha", false), FULL_SHA);
	if (!commits.length) throw new Error(`GitHub gave no commits of ${base}`);
	for (const sha of commits) {
		if ((await count(`commits/${sha}/check-runs?per_page=1`)) > 0 || (await count(`commits/${sha}/status`)) > 0) return false;
	}
	return true;
}

/** A run that finished red. A cancelled run is not red: a newer push or a person cancels runs. */
export const red = (r: CheckRun): boolean => r.status === "completed" && ["failure", "timed_out", "startup_failure"].includes(r.conclusion ?? "");
export const green = (r: CheckRun): boolean => r.status === "completed" && r.conclusion === "success";
