import { randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { SAFE_BRANCH } from "../actions.ts";
import { boardLockFile } from "../board.ts";
import { defaultPiCommand } from "../engine.ts";
import { asksHash } from "../flow-asks.ts";
import { lockHolder } from "../job-lock.ts";
import { type CiState, ciState, conflicted, mergeBlockers, mergeMethods, type MergeMethod, originRepo, PR_FIELDS, type PrView, REPO_FIELDS, type RepoInfo, SAFE_REMOTE } from "../pr.ts";
import type { Job, JobStatus, Role, Step } from "../types.ts";
import type { Exec } from "./health.ts";
import { alive } from "./proc.ts";
import { nextAction, stalled } from "./ui/render.js";

/** Read-only view of ~/.crew. Nothing here writes to the jobs folder. */
export const crewHome = () => process.env.CREW_HOME ?? join(homedir(), ".crew");

export type Profile = "crew" | "crew-plain";

/** Pi's command name, as the engines find it (`defaultPiCommand`). */
export const piCommand = (_name: "pi", platform: NodeJS.Platform = process.platform): string => defaultPiCommand(platform);

export interface RunRecord {
	id: string;
	action: string;
	profile: Profile;
	argv?: string[];
	jobId?: string;
	/** A `run` has no job id yet: these tell which job it started. */
	repo?: string;
	task?: string;
	issue?: string;
	/** A `board` run for one issue. */
	issueNumber?: number;
	/** A `merge` or `pr-ready` run. */
	pr?: number;
	/** A `list` run (#96): the list run it drives, and what it was asked to do. */
	listRun?: string;
	listDo?: string;
	pid?: number;
	startedAt: string;
	endedAt?: string;
	exitCode?: number | null;
}

export interface JobView extends Job {
	next: string;
	profile?: Profile;
	/** Running statuses only: the live panel run that may be driving this job. Computed, never saved. */
	liveRun?: string;
	/** The pid of a live crew process that holds the job's lock (a terminal run, or a panel run). Computed, never saved. */
	runner?: number;
	/** needs_human (#101): the hash of the refused commands it waits on, or `none`. Approve and Reject send it back, so crew acts only on what the page showed. */
	asksHash?: string;
}

export interface JobFilter {
	status?: string;
	repo?: string;
	issue?: number;
	q?: string;
	profile?: Profile;
}

function readJsonDir<T>(dir: string): T[] {
	if (!existsSync(dir)) return [];
	const out: T[] = [];
	for (const f of readdirSync(dir)) {
		if (!f.endsWith(".json")) continue;
		try {
			out.push(JSON.parse(readFileSync(join(dir, f), "utf8")) as T);
		} catch {
			// half-written or broken file: skip it, never crash the panel
		}
	}
	return out;
}

export function listRuns(home = crewHome()): RunRecord[] {
	return readJsonDir<RunRecord>(join(home, "panel", "runs")).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

function allJobs(home: string): Job[] {
	return readJsonDir<Job>(join(home, "jobs")).filter((j) => typeof j.id === "string");
}

export { alive };

/** Did this `run` start this job? The same repo and text, and the job was made while the run was going. */
const startedBy = (r: RunRecord, j: Job) =>
	r.action === "run" && !r.jobId && !!r.repo && (j.baseRepo ?? j.repo) === r.repo && r.startedAt <= j.createdAt && (!r.endedAt || j.createdAt <= r.endedAt) && (r.issue ? j.ci?.issue === r.issue : j.task === r.task);

/**
 * May this live run be driving this job? Its own run, the run that started it, a board pass on its folder that began before it
 * (for its issue, or any issue for an Auto-pick pass), or the `fix-pr` run for its PR. Not just any run that began earlier: with
 * two live runs, that matched the wrong job (#36).
 */
const mayDrive = (r: RunRecord, j: Job) =>
	r.jobId === j.id || startedBy(r, j) ||
	(!r.jobId && r.startedAt <= j.createdAt && (j.baseRepo ?? j.repo) === r.repo &&
		((r.action === "board" && j.issue !== undefined && (r.issueNumber === undefined || r.issueNumber === j.issue)) || (r.action === "fix-pr" && r.pr !== undefined && r.pr === j.fixPr)));

/** The profile a job started with. `runs` is newest first, so the same text run twice goes to the right run. */
const profileOf = (runs: RunRecord[], j: Job): Profile | undefined => (j.plain ? "crew-plain" : (runs.find((r) => startedBy(r, j)) ?? runs.findLast((r) => r.jobId === j.id))?.profile);

export function listJobs(home = crewHome(), f: JobFilter = {}): JobView[] {
	const runs = listRuns(home);
	const live = runs.filter((r) => !r.endedAt && alive(r.pid, r.startedAt));
	const q = f.q?.toLowerCase();
	// One spelling per folder: a trailing slash or C:/x for C:\x is the same folder (#78).
	const repo = f.repo ? resolve(f.repo) : undefined;
	const inRepo = (p: string | undefined) => p !== undefined && resolve(p) === repo;
	return allJobs(home)
		.filter((j) => !f.status || j.status === (f.status as JobStatus))
		.filter((j) => !repo || inRepo(j.repo) || inRepo(j.baseRepo))
		.filter((j) => f.issue === undefined || j.issue === f.issue)
		.filter((j) => !q || `${j.task} ${j.id} ${j.branch}`.toLowerCase().includes(q))
		.filter((j) => !f.profile || profileOf(runs, j) === f.profile)
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
		.map((j) => {
			const view: JobView = { ...j, next: nextAction(j.status), profile: profileOf(runs, j), ...(j.status === "needs_human" ? { asksHash: asksHash(j) } : {}) };
			if (view.next === "watch") {
				view.liveRun = live.find((r) => mayDrive(r, j))?.id;
				view.runner = lockHolder(join(home, "jobs"), j.id); // a run from a terminal is not stuck (#75)
				if (stalled(view)) view.next = "resume";
			}
			return view;
		});
}

export function getJob(home: string, id: string): JobView | undefined {
	return listJobs(home).find((j) => j.id === id);
}

/** A --git-dir that does not exist stops git from looking for a repository. The null device does not work: on Windows git stops at `\\.\nul/config`. Git creates nothing here, and the name cannot be guessed. */
export const missingGitDir = () => join(crewHome(), `no-git-${randomUUID()}`);

/**
 * Branches on `repo`'s origin a job's PR can target: main first, the job's own branch left out. Throws if git fails.
 * Opening a job page calls this before any approval, and a repo's own config can run commands (`remote.origin.uploadpack`, `core.sshCommand`).
 * So only the URL is read from the repo, and git gets no repository to read a config from.
 */
export async function prBases(repo: string, own: string, exec: Exec): Promise<string[]> {
	const origin = await exec("git", ["-C", repo, "config", "--get", "remote.origin.url"]);
	const url = origin.out.trim();
	if (origin.code !== 0 || !SAFE_REMOTE.test(url)) throw new Error("origin is not an https or ssh URL, so the panel does not list its branches");
	// 30 s, not the 5 s default: a slow remote or credential helper would fail the list (#53). The page does not wait for it.
	const r = await exec("git", [`--git-dir=${missingGitDir()}`, "-c", "protocol.file.allow=never", "ls-remote", "--heads", "--", url], { timeout: 30_000 });
	if (r.code !== 0) throw new Error(`could not list the branches on origin: ${r.out.trim().split(/\r?\n/)[0]}`);
	const names = r.out.split(/\r?\n/).map((l) => /\trefs\/heads\/(.+)$/.exec(l)?.[1]).filter((n): n is string => !!n && n !== own && SAFE_BRANCH.test(n));
	return names.sort((a, b) => Number(b === "main") - Number(a === "main") || a.localeCompare(b));
}

export interface TimelineEntry {
	ts: string;
	jobId: string;
	repo: string;
	role: Role;
	round: number;
	status: Step["status"];
	model: string;
	cost: number;
	text: string;
}

export interface TimelineFilter {
	jobId?: string;
	role?: string;
	repo?: string;
	limit?: number;
}

/** Every step of every job as one log, oldest first. The last `limit` entries are kept. */
export function timeline(home = crewHome(), f: TimelineFilter = {}): TimelineEntry[] {
	const out: TimelineEntry[] = [];
	for (const j of allJobs(home)) {
		if (f.jobId && j.id !== f.jobId) continue;
		if (f.repo && j.repo !== f.repo && j.baseRepo !== f.repo) continue;
		for (const s of j.steps ?? []) {
			if (f.role && s.role !== f.role) continue;
			out.push({ ts: s.startedAt, jobId: j.id, repo: j.baseRepo ?? j.repo, role: s.role, round: s.round, status: s.status, model: s.model, cost: s.cost, text: s.output ?? s.error ?? "" });
		}
	}
	out.sort((a, b) => a.ts.localeCompare(b.ts));
	return f.limit ? out.slice(-f.limit) : out;
}

export function runningSteps(home = crewHome(), now = new Date()) {
	const out: { jobId: string; role: Role; round: number; startedAt: string; elapsedMs: number }[] = [];
	for (const j of allJobs(home)) {
		// A step stays `running` when its job fails, so a resume continues it; nothing runs it then (#37).
		if (nextAction(j.status) !== "watch") continue;
		for (const s of j.steps ?? []) {
			if (s.status === "running") out.push({ jobId: j.id, role: s.role, round: s.round, startedAt: s.startedAt, elapsedMs: now.getTime() - new Date(s.startedAt).getTime() });
		}
	}
	return out;
}

export const listImprove = (home = crewHome()) =>
	readJsonDir<{ id: string; status: string; [k: string]: unknown }>(join(home, "improve")).sort((a, b) => String(b.id).localeCompare(String(a.id)));

/**
 * The board pass lock of one repo, or, with no repo, the oldest lock of any repo (#61), and a `board.lock` left by an older
 * crew, which nothing removes any more. `file`: the lock to delete if no pass runs.
 */
export function boardState(home = crewHome(), repo?: string, now = Date.now()): { locked: boolean; ageMs: number; file?: string } {
	const files = repo ? [boardLockFile(home, repo)] : existsSync(home) ? readdirSync(home).filter((f) => /^board(-pass-.+)?\.lock$/.test(f)).map((f) => join(home, f)) : [];
	let oldest: { locked: boolean; ageMs: number; file?: string } = { locked: false, ageMs: 0 };
	for (const file of files) {
		if (!existsSync(file)) continue;
		const ageMs = now - statSync(file).mtimeMs;
		if (!oldest.locked || ageMs > oldest.ageMs) oldest = { locked: true, ageMs, file };
	}
	return oldest;
}

export function listWorktrees(home = crewHome()): { name: string; path: string; jobId?: string }[] {
	const root = join(home, "worktrees");
	if (!existsSync(root)) return [];
	const jobs = allJobs(home);
	return readdirSync(root, { withFileTypes: true })
		.filter((d) => d.isDirectory())
		.map((d) => {
			const path = join(root, d.name);
			return { name: basename(path), path, jobId: jobs.find((j) => j.repo === path)?.id };
		});
}

export type FolderKind = "github" | "git" | "none";

export interface FolderList {
	path: string;
	/** Where browsing stops: the picker draws its breadcrumbs from here. */
	root: string;
	kind: FolderKind;
	parent?: string;
	entries: { name: string; path: string; kind: FolderKind }[];
	more: boolean;
}

const MAX_FOLDERS = 500;

function headOf(file: string, bytes: number): string {
	const fd = openSync(file, "r");
	try {
		const buf = Buffer.alloc(bytes);
		return buf.toString("utf8", 0, readSync(fd, buf, 0, bytes, 0));
	} finally {
		closeSync(fd);
	}
}

/** lstat, so a link is never followed to what it points at. */
function statOrUndefined(p: string) {
	try {
		return lstatSync(p);
	} catch {
		return undefined;
	}
}

/** From the text of the config: this runs when a list opens, so nothing from the folder may run. A worktree's `.git` is a file, and is a repo with no config here. */
function folderKind(dir: string): FolderKind {
	const git = join(dir, ".git");
	if (!existsSync(git)) return "none";
	const config = join(git, "config");
	// Only a plain file, and at most its first 64 KB: a FIFO, or a link to /dev/zero, would hang the whole panel (#78).
	if (!statOrUndefined(config)?.isFile()) return "git";
	const origin = /\[remote "origin"\]([^[]*)/.exec(headOf(config, 64 * 1024))?.[1] ?? "";
	return /url\s*=\s*\S*github/i.test(origin) ? "github" : "git";
}

/** Folder names under `root`, for the panel's picker. No file names, and a symlink that leaves `root` does not exist here. */
export function listFolders(path: string | undefined, root: string): FolderList {
	if (path !== undefined && (!isAbsolute(path) || path.split(/[\\/]/).includes(".."))) throw new Error("path must be absolute, without ..");
	// Before realpath: on Windows, resolving \\host\share connects over SMB and can send your NTLM hash there (#78).
	if (path !== undefined && /^[\\/]{2}|^[\\/]\?\?[\\/]/.test(path)) throw new Error("path must be a local folder, not a network path");
	const top = realpathSync(root);
	const inside = (p: string) => p === top || p.startsWith(top + sep);
	let real: string;
	try {
		real = realpathSync(path ?? top);
	} catch {
		throw new Error("no such folder");
	}
	if (!inside(real)) throw new Error("that folder is outside the folders the panel may list");
	const entries: FolderList["entries"] = [];
	let more = false;
	for (const d of readdirSync(real, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
		if (d.name.startsWith(".") || !(d.isDirectory() || d.isSymbolicLink())) continue;
		const full = join(real, d.name);
		try {
			const target = realpathSync(full);
			if (!inside(target) || !statSync(target).isDirectory()) continue;
		} catch {
			continue; // a broken link, or a folder this user cannot read
		}
		if (entries.length === MAX_FOLDERS) {
			more = true;
			break;
		}
		entries.push({ name: d.name, path: full, kind: folderKind(full) });
	}
	return { path: real, root: top, kind: folderKind(real), ...(real === top ? {} : { parent: dirname(real) }), entries, more };
}

export interface BoardCardIssue {
	number: number;
	title: string;
	body: string;
	url: string;
	labels: string[];
	assignees: string[];
	/** Issues that block this one and are still open. */
	blockers: number[];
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
	number title body url updatedAt labels(first: 20) { nodes { name } } assignees(first: 10) { nodes { login } } blockedBy(first: 50) { nodes { number state } }
} } } }`;

interface IssueNode {
	number: number;
	title: string;
	body?: string;
	url: string;
	updatedAt: string;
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
		gh(["pr", "list", "-R", r.slug, "--state", "open", "--limit", "100", "--json", `${PR_FIELDS},latestReviews`]) as Promise<(PrView & { latestReviews?: { state: string }[] })[]>,
		gh(["repo", "view", r.slug, "--json", REPO_FIELDS]) as Promise<RepoInfo>,
	]);
	return {
		viewer: issues.data.viewer?.login ?? "",
		slug: r.slug,
		url: `https://${r.host}/${r.owner}/${r.name}`,
		issues: issues.data.repository.issues.nodes.map((i) => ({
			number: i.number, title: i.title, body: i.body ?? "", url: i.url, updatedAt: i.updatedAt, labels: i.labels.nodes.map((l) => l.name), assignees: i.assignees.nodes.map((a) => a.login),
			blockers: i.blockedBy.nodes.filter((b) => b.state === "OPEN").map((b) => b.number),
		})),
		prs: prs.map((p) => ({
			number: p.number, title: p.title, author: p.author?.login ?? "", url: p.url, draft: p.isDraft, fork: p.isCrossRepository, head: p.headRefName, base: p.baseRefName, sha: p.headRefOid,
			// reviewDecision is set only where branch protection requires reviews (#132): a change request counts without it
			review: p.reviewDecision || (p.latestReviews?.some((v) => v.state === "CHANGES_REQUESTED") ? "CHANGES_REQUESTED" : ""), ci: ciState(p.statusCheckRollup ?? []), blockers: mergeBlockers(p, info), conflicted: conflicted(p),
		})),
		methods: mergeMethods(info),
		issuesNotShown: Math.max(0, (issues.data.repository.issues.totalCount ?? 0) - issues.data.repository.issues.nodes.length),
	};
}
