/**
 * Pull request rules for the panel's Board and for `crew merge`.
 * Every gh call names the repo and runs from `cwd`, a folder that is not the repo: a repo's own config can run commands.
 */
export type GhExec = (cmd: string, args: string[], o?: { cwd?: string; timeout?: number }) => Promise<{ code: number; out: string }>;

/** https, ssh:// or user@host:path. No file path, no ext::, and no host that git could read as an option. */
export const SAFE_REMOTE = /^(?:https:\/\/\S+|ssh:\/\/[^\s-]\S*|\w[\w.-]*@\w[\w.-]*:[^\s-]\S*)$/;

export interface GitHubRepo {
	host: string;
	owner: string;
	name: string;
	/** What `gh -R` takes. */
	slug: string;
}

/** The repo and number of a PR from its URL (`https://<host>/<owner>/<name>/pull/<n>`): where crew opened it, also from a fork clone (#114). */
export function prOfUrl(url: string | undefined): { repo: GitHubRepo; n: number } | undefined {
	const m = /^https:\/\/([\w.-]+)\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/.exec(url ?? "");
	if (!m) return undefined;
	const [, host, owner, name, n] = m;
	return { repo: { host, owner, name, slug: host === "github.com" ? `${owner}/${name}` : `${host}/${owner}/${name}` }, n: Number(n) };
}

/** The repo in an origin URL. A token in the URL stays out of the result. */
export function parseRemote(url: string): GitHubRepo | undefined {
	if (!SAFE_REMOTE.test(url)) return undefined;
	const m = /^(?:(?:https|ssh):\/\/(?:[^@/\s]+@)?|\w[\w.-]*@)([\w.-]+)(?::\d+)?[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url);
	if (!m) return undefined;
	const [, host, owner, name] = m;
	return { host, owner, name, slug: host === "github.com" ? `${owner}/${name}` : `${host}/${owner}/${name}` };
}

/** The repo of a checkout. Reads only the URL from it, as `prBases` does. */
export async function originRepo(repo: string, exec: GhExec): Promise<GitHubRepo> {
	const origin = await exec("git", ["-C", repo, "config", "--get", "remote.origin.url"]);
	const parsed = origin.code === 0 ? parseRemote(origin.out.trim()) : undefined;
	if (!parsed) throw new Error("This folder has no GitHub origin (an https or ssh URL), so crew cannot read its issues and PRs.");
	return parsed;
}

export interface Check {
	name: string;
	state: "passed" | "failed" | "running";
	url?: string;
}

export interface CiState {
	state: "passing" | "failing" | "running" | "none";
	checks: Check[];
}

/** One entry of gh's statusCheckRollup: a check run or a commit status. */
export interface RollupEntry {
	__typename?: string;
	name?: string;
	context?: string;
	status?: string;
	conclusion?: string;
	state?: string;
	detailsUrl?: string;
	targetUrl?: string;
}

const PASSED = ["SUCCESS", "NEUTRAL", "SKIPPED"];

function checkState(e: RollupEntry): Check["state"] {
	if (e.__typename === "StatusContext") return e.state === "SUCCESS" ? "passed" : e.state === "PENDING" || e.state === "EXPECTED" ? "running" : "failed";
	if (e.status !== "COMPLETED") return "running";
	return PASSED.includes(e.conclusion ?? "") ? "passed" : "failed";
}

export function ciState(rollup: RollupEntry[]): CiState {
	const checks = rollup.map((e): Check => {
		const url = e.detailsUrl || e.targetUrl;
		return { name: e.name || e.context || "check", state: checkState(e), ...(url?.startsWith("https://") ? { url } : {}) };
	});
	const has = (s: Check["state"]) => checks.some((c) => c.state === s);
	return { state: has("failed") ? "failing" : has("running") ? "running" : checks.length ? "passing" : "none", checks };
}

/** What `gh pr view --json PR_FIELDS` gives. */
export interface PrView {
	number: number;
	title: string;
	author?: { login?: string };
	isDraft: boolean;
	mergeable: string;
	mergeStateStatus: string;
	reviewDecision?: string;
	headRefName: string;
	headRefOid: string;
	baseRefName: string;
	isCrossRepository: boolean;
	url: string;
	statusCheckRollup?: RollupEntry[] | null;
}

export const PR_FIELDS = "number,title,author,isDraft,mergeable,mergeStateStatus,reviewDecision,headRefName,headRefOid,baseRefName,isCrossRepository,url,statusCheckRollup";

export interface RepoInfo {
	squashMergeAllowed: boolean;
	mergeCommitAllowed: boolean;
	rebaseMergeAllowed: boolean;
	viewerPermission: string;
}

export const REPO_FIELDS = "squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed,viewerPermission";

export type MergeMethod = "squash" | "merge" | "rebase";

/** A full commit id (SHA-1 or SHA-256). GitHub compares the whole `headRefOid`, so a short id would always read as "PR moved" (#78). */
export const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function mergeMethods(info: RepoInfo): MergeMethod[] {
	return [info.squashMergeAllowed && "squash", info.mergeCommitAllowed && "merge", info.rebaseMergeAllowed && "rebase"].filter((m): m is MergeMethod => !!m);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Why this PR cannot merge now; empty when it can. Stricter than GitHub: every check must pass, not only required ones.
 * A PR with no checks can merge, and the confirm sheet says nothing checked it. A state crew does not know blocks.
 */
export function mergeBlockers(pr: PrView, info: RepoInfo): string[] {
	const out: string[] = [];
	if (!["ADMIN", "MAINTAIN", "WRITE"].includes(info.viewerPermission)) out.push("You have no permission to merge in this repo");
	if (!mergeMethods(info).length) out.push("The repo allows no merge method");
	if (pr.isDraft) out.push("Draft");
	else if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") out.push("Conflicts");
	else if (pr.mergeable === "UNKNOWN" || pr.mergeStateStatus === "UNKNOWN") out.push("GitHub is still checking it");
	else if (pr.mergeStateStatus === "BEHIND") out.push("Branch is behind its base");
	else if (pr.mergeStateStatus === "BLOCKED") out.push("Branch protection blocks it (a review or a required check)");
	else if (!["CLEAN", "HAS_HOOKS", "UNSTABLE"].includes(pr.mergeStateStatus)) out.push(`GitHub says ${pr.mergeStateStatus}`);
	const { checks } = ciState(pr.statusCheckRollup ?? []);
	const count = (s: Check["state"]) => checks.filter((c) => c.state === s).length;
	if (count("failed")) out.push(`${plural(count("failed"), "check")} failing`);
	if (count("running")) out.push(`${plural(count("running"), "check")} running`);
	return out;
}

/**
 * A PR that Fix conflicts can help (#94): GitHub says it conflicts with its base, or that its branch is behind. Not while GitHub
 * is still working it out (`UNKNOWN`, which it says for a while after a push): that is no conflict yet.
 */
export const conflicted = (pr: Pick<PrView, "mergeable" | "mergeStateStatus">): boolean =>
	pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY" || (pr.mergeStateStatus === "BEHIND" && pr.mergeable !== "UNKNOWN");

/** The label a person puts on a PR to stop crew from merging it. */
export const HOLD_LABEL = "crew:hold";

/** Never --admin, never --auto. --match-head-commit: the merge fails if the branch moved after the human looked. */
export const mergeArgs = (n: number, slug: string, method: MergeMethod, sha: string): string[] => ["pr", "merge", String(n), "-R", slug, `--${method}`, "--match-head-commit", sha, "--delete-branch"];

/**
 * gh's output, read past a notice: the exec joins stderr after stdout, and gh can print a notice there ("A new release of gh is
 * available", fix round 3). These read only the lines that have the shape asked for; a line of that shape that does not parse throws.
 */
export const lines = <T>(out: string): T[] => out.split(/\r?\n/).filter((l) => /^\s*[[{]/.test(l)).map((l) => JSON.parse(l) as T);
export const linesLike = (out: string, shape: RegExp): string[] => out.split(/\r?\n/).map((l) => l.trim()).filter((l) => shape.test(l));

/** The one JSON value in gh's output, compact or indented, with the lines around it left out; undefined when there is none. */
export function jsonValue<T>(out: string): T | undefined {
	const all = out.split(/\r?\n/);
	const start = all.findIndex((l) => /^\s*[[{]/.test(l));
	for (let end = all.length; start >= 0 && end > start; end--) {
		try {
			return JSON.parse(all.slice(start, end).join("\n")) as T;
		} catch {
			// not yet the whole value: try one line less
		}
	}
	return undefined;
}

/** `jsonValue`, or an error when gh's output holds no JSON. */
export function json<T>(out: string, what: string): T {
	const value = jsonValue<T>(out);
	if (value === undefined) throw new Error(`gh ${what} gave no JSON: ${out.trim().split(/\r?\n/)[0] ?? ""}`);
	return value;
}

/** The one line of `shape` in gh's output; throws when there is not exactly one, so a count or a state is never a guess. */
export function oneLine(out: string, shape: RegExp, what: string): string {
	const found = linesLike(out, shape);
	if (found.length !== 1) throw new Error(`gh gave no single ${what}: ${out.trim().split(/\r?\n/)[0] ?? ""}`);
	return found[0];
}

/** `gh` from the neutral folder. Throws its first output line. */
async function gh(args: string[], exec: GhExec, cwd: string): Promise<string> {
	const r = await exec("gh", args, { cwd, timeout: 60_000 });
	if (r.code !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${r.out.trim().split(/\r?\n/)[0]}`);
	return r.out;
}

/** Checks everything again, because the page may be stale, then merges exactly commit `sha`. `repo`: a checkout (its origin), or the PR's repo. */
export async function mergePr(repo: string | GitHubRepo, n: number, sha: string, method: MergeMethod | undefined, exec: GhExec, cwd: string): Promise<string> {
	const { slug } = typeof repo === "string" ? await originRepo(repo, exec) : repo;
	const [pr, info, labels] = await Promise.all([
		gh(["pr", "view", String(n), "-R", slug, "--json", PR_FIELDS], exec, cwd).then((o) => json<PrView>(o, "pr view")),
		gh(["repo", "view", slug, "--json", REPO_FIELDS], exec, cwd).then((o) => json<RepoInfo>(o, "repo view")),
		gh(["pr", "view", String(n), "-R", slug, "--json", "labels"], exec, cwd).then((o) => json<{ labels?: { name: string }[] }>(o, "pr view labels")), // read again here: the page's board data can be a minute old (#286)
	]);
	if (pr.headRefOid !== sha) throw new Error(`PR #${n} moved after you looked: it is now at ${pr.headRefOid.slice(0, 7)}. Look again, then accept.`);
	if (labels.labels?.some((l) => l.name === HOLD_LABEL)) throw new Error(`PR #${n} has the ${HOLD_LABEL} label: a person put it there to stop merging. Take the label off on GitHub, then merge.`);
	const blockers = mergeBlockers(pr, info);
	if (blockers.length) throw new Error(`PR #${n} cannot merge: ${blockers.join("; ")}.`);
	const methods = mergeMethods(info);
	const chosen = method ?? methods[0];
	if (!methods.includes(chosen)) throw new Error(`The repo does not allow ${chosen}. It allows: ${methods.join(", ")}.`);
	return gh(mergeArgs(n, slug, chosen, sha), exec, cwd);
}

/** A draft must leave draft before it can merge; crew's CI PRs start as drafts. */
export async function readyPr(repo: string, n: number, exec: GhExec, cwd: string): Promise<string> {
	const { slug } = await originRepo(repo, exec);
	return gh(["pr", "ready", String(n), "-R", slug], exec, cwd);
}
