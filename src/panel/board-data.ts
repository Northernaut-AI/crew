import { HOLD_LABEL } from "../auto-merge.ts";
import { type CiState, ciState, conflicted, mergeBlockers, mergeMethods, type MergeMethod, originRepo, PR_FIELDS, type PrView, REPO_FIELDS, type RepoInfo } from "../pr.ts";
import { anyMerged, heldBranch, mergedPrArgs } from "../branch-hold.ts";
import { LABEL_FIELDS, type LabelNode, labelAfterEdits, strangerNote } from "../board-start.ts";
import type { Exec } from "./health.ts";

/** What crew's panel reads of a repo's open issues and PRs, moved from src/panel/data.ts for its file limit. */
export interface BoardCardIssue {
	number: number;
	title: string;
	body: string;
	url: string;
	labels: string[];
	assignees: string[];
	/** Who wrote it: the Start job sheet starts its skip switches from Settings only for your own issue (ADR 0042). */
	author?: string;
	/** Issues that block this one and are still open. */
	blockers: number[];
	/** (#330) The branch whose PR must merge first (crew's marker in the body, src/branch-hold.ts), while no PR from it is merged. */
	heldFor?: string;
	/** (#446) Set when the author has no write access and no maintainer label is on it: crew does not start it. */
	waitsForMaintainer?: true;
	/** When GitHub last changed it: a list run started from this page refuses an issue changed since (#96). */
	updatedAt: string;
}

export interface BoardCardPr {
	number: number;
	title: string;
	author: string;
	url: string;
	draft: boolean;
	fork: boolean;
	head: string;
	base: string;
	sha: string;
	review: string;
	ci: CiState;
	/** Why it cannot merge now; empty when it can. `conflicted`: Fix conflicts can help (`conflicted` in src/pr.ts, #94). */
	blockers: string[]; conflicted: boolean;
	/** The PR carries the crew:hold label: auto merge leaves it, and the thread's Merge says so. */
	hold: boolean;
	/** GitHub logins the PR is assigned to; the card shows them as chips. */
	assignees: string[];
}

export interface BoardData {
	/** The gh login on this machine; empty when GitHub did not say. */
	viewer: string;
	slug: string;
	url: string;
	issues: BoardCardIssue[];
	prs: BoardCardPr[];
	methods: MergeMethod[];
	/** Open issues past the first 100, which the columns do not show (#85). */
	issuesNotShown: number;
}

/** One query, so the page does not make a call per issue. */
const ISSUES_QUERY = `query($owner: String!, $name: String!) { viewer { login } repository(owner: $owner, name: $name) { issues(states: OPEN, first: 100, orderBy: { field: CREATED_AT, direction: DESC }) { totalCount nodes {
	number title body url createdAt updatedAt author { login } authorAssociation ${LABEL_FIELDS} labels(first: 20) { nodes { name } } assignees(first: 10) { nodes { login } } blockedBy(first: 50) { nodes { number state } }
} } } }`;

interface IssueNode extends LabelNode {
	number: number;
	title: string;
	body?: string;
	url: string;
	/** Absent in an older answer: then any merged PR releases a hold (#330). */
	createdAt?: string;
	updatedAt: string;
	/** Null for a deleted account. */
	author?: { login: string } | null;
	/** GitHub's OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR, NONE...: absent counts as no write access (#446). */
	authorAssociation?: string;
	labels: { nodes: { name: string }[] };
	assignees: { nodes: { login: string }[] };
	blockedBy: { nodes: { number: number; state: string }[] };
}

/**
 * A repo's open issues and PRs, for a page view. So nothing runs inside the repo: only its origin URL is read, as in `prBases`,
 * and gh runs in `cwd`, a folder that is not the repo, with the repo named.
 */
export async function readBoard(repo: string, exec: Exec, cwd: string): Promise<BoardData> {
	const r = await originRepo(repo, exec);
	const gh = async (args: string[]) => {
		const out = await exec("gh", args, { cwd, timeout: 30_000 });
		if (out.code !== 0) throw new Error(`Could not read GitHub: ${out.out.trim().split(/\r?\n/)[0]}`);
		return JSON.parse(out.out);
	};
	const hostname = r.host === "github.com" ? [] : ["--hostname", r.host];
	const [issues, prs, info] = await Promise.all([
		gh(["api", "graphql", ...hostname, "-f", `query=${ISSUES_QUERY}`, "-f", `owner=${r.owner}`, "-f", `name=${r.name}`]) as Promise<{ data: { viewer?: { login: string }; repository: { issues: { totalCount?: number; nodes: IssueNode[] } } } }>,
		gh(["pr", "list", "-R", r.slug, "--state", "open", "--limit", "100", "--json", `${PR_FIELDS},latestReviews,labels,assignees`]) as Promise<(PrView & { latestReviews?: { state: string }[]; labels?: { name: string }[]; assignees?: { login: string }[] })[]>,
		gh(["repo", "view", r.slug, "--json", REPO_FIELDS]) as Promise<RepoInfo>,
	]);
	// #330: one gh call for each branch a held issue names, not for each issue; a branch with a merged PR holds nothing.
	const branches = [...new Set(issues.data.repository.issues.nodes.flatMap((i) => heldBranch(i.body ?? "") ?? []))];
	const merged = new Map(await Promise.all(branches.map(async (b) => {
		const out = await exec("gh", mergedPrArgs(b, r.slug), { cwd, timeout: 30_000 });
		return [b, out.code === 0 ? out.out : undefined] as const; // an error holds: the issue stays held, and Start job says why
	})));
	const heldFor = (i: IssueNode) => {
		const b = heldBranch(i.body ?? "");
		return b !== undefined && !anyMerged(merged.get(b), i.createdAt) ? { heldFor: b } : {};
	};
	return {
		viewer: issues.data.viewer?.login ?? "",
		slug: r.slug,
		url: `https://${r.host}/${r.owner}/${r.name}`,
		issues: issues.data.repository.issues.nodes.map((i) => ({
			number: i.number, title: i.title, body: i.body ?? "", url: i.url, updatedAt: i.updatedAt, ...(i.author?.login ? { author: i.author.login } : {}), labels: i.labels.nodes.map((l) => l.name), assignees: i.assignees.nodes.map((a) => a.login),
			blockers: i.blockedBy.nodes.filter((b) => b.state === "OPEN").map((b) => b.number), ...heldFor(i),
			...(strangerNote({ number: i.number, authorAssociation: i.authorAssociation, labels: i.labels.nodes.map((l) => l.name), labelAfterEdits: labelAfterEdits(i, i.author?.login) }) ? { waitsForMaintainer: true as const } : {}),
		})),
		prs: prs.map((p) => ({
			number: p.number, title: p.title, author: p.author?.login ?? "", url: p.url, draft: p.isDraft, fork: p.isCrossRepository, head: p.headRefName, base: p.baseRefName, sha: p.headRefOid,
			// reviewDecision is set only where branch protection requires reviews (#132): a change request counts without it
			review: p.reviewDecision || (p.latestReviews?.some((v) => v.state === "CHANGES_REQUESTED") ? "CHANGES_REQUESTED" : ""), ci: ciState(p.statusCheckRollup ?? []), blockers: mergeBlockers(p, info), conflicted: conflicted(p), hold: !!p.labels?.some((l) => l.name === HOLD_LABEL), assignees: p.assignees?.map((a) => a.login) ?? [],
		})),
		methods: mergeMethods(info),
		issuesNotShown: Math.max(0, (issues.data.repository.issues.totalCount ?? 0) - issues.data.repository.issues.nodes.length),
	};
}
