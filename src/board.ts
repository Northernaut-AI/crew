import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { noFsmonitorEnv } from "./actions.ts";
import type { Crew } from "./flow.ts";
import type { Store } from "./store.ts";
import type { Actions, Job } from "./types.ts";

/** An open GitHub issue as the board sees it. */
export interface BoardIssue {
	number: number;
	title: string;
	body: string;
	url: string;
	labels: string[];
	/** Milestone number; lower runs first (MVP was created first). Undefined sorts last. */
	milestone?: number;
	/** Issues this one is blocked by, with their state. */
	blockers: { number: number; open: boolean }[];
}

/** Runs alongside other jobs only if labelled parallel-safe and not Tier 2. */
export const parallelSafe = (i: { labels: string[] }) => i.labels.includes("parallel-safe") && !i.labels.includes("risk:tier2");

/** Jobs that still hold a slot: everything except finished (PR open) and cancelled ones. */
export const holdsSlot = (j: Job) => j.issue !== undefined && j.status !== "done" && j.status !== "cancelled";

const urgent = (i: BoardIssue) => (i.labels.includes("priority:high") ? 0 : 1);

/** Open issues no job has taken, with every blocker closed: priority:high first, then milestone, then number. */
export function readyIssues(issues: BoardIssue[], jobs: Job[]): BoardIssue[] {
	// A done job's PR is open until merged, so its issue stays taken; a cancelled job frees it.
	const taken = new Set(jobs.filter((j) => j.issue !== undefined && j.status !== "cancelled").map((j) => j.issue));
	return issues
		.filter((i) => !taken.has(i.number) && i.blockers.every((b) => !b.open))
		.sort((a, b) => urgent(a) - urgent(b) || (a.milestone ?? Infinity) - (b.milestone ?? Infinity) || a.number - b.number);
}

/**
 * Picks what to start now. A Tier 2 or not-parallel-safe issue runs alone: only when nothing else is active,
 * and nothing starts beside it. Parallel-safe issues share up to `max` slots. Order is kept: a waiting
 * serial issue at the front blocks later ones from jumping ahead of it.
 */
export function pickIssues(ready: BoardIssue[], active: { labels: string[] }[], max: number): BoardIssue[] {
	if (active.some((a) => !parallelSafe(a))) return [];
	const picks: BoardIssue[] = [];
	for (const issue of ready) {
		if (active.length + picks.length >= max) break;
		if (!parallelSafe(issue)) {
			if (active.length === 0 && picks.length === 0) picks.push(issue);
			break;
		}
		picks.push(issue);
	}
	return picks;
}

export function issueTask(issue: BoardIssue, sharedDb: boolean): string {
	return [
		`#${issue.number} ${issue.title}`,
		"",
		`GitHub issue ${issue.url}:`,
		issue.body.trim(),
		...(sharedDb
			? ["", "Another crew job runs at the same time against the same local database: do not run `bun run db:reset` or the full DB suite; run only the tests your change touches, and say so in your report."]
			: []),
	].join("\n");
}

function gh(args: string[], cwd: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn("gh", args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: noFsmonitorEnv(process.env) }); // gh runs git itself
		let out = "";
		let err = "";
		child.stdout.on("data", (d) => (out += d));
		child.stderr.on("data", (d) => (err += d));
		child.on("error", reject);
		child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`gh ${args.slice(0, 3).join(" ")} -> ${code}: ${err.trim()}`))));
	});
}

/** GitHub side of the board: open issues with their blockers, and the Project "Status" field. */
export class GhBoard {
	async issues(repo: string): Promise<BoardIssue[]> {
		// Every page: a missed issue, or a missed blocker that makes an issue look ready, would break the board.
		const all = async (path: string) => (JSON.parse(await gh(["api", "--paginate", "--slurp", path], repo)) as any[][]).flat();
		const raw = await all("repos/{owner}/{repo}/issues?state=open&per_page=100");
		return Promise.all(
			raw.filter((i) => !i.pull_request).map(async (i) => {
				const deps = await all(`repos/{owner}/{repo}/issues/${i.number}/dependencies/blocked_by?per_page=100`);
				return {
					number: i.number, title: i.title, body: i.body ?? "", url: i.html_url,
					labels: i.labels.map((l: any) => l.name), milestone: i.milestone?.number,
					blockers: deps.map((d) => ({ number: d.number, open: d.state === "open" })),
				};
			}),
		);
	}

	/** Moves the issue's card to the given Status option on the (first 10) projects it is on. Best effort. */
	async setStatus(repo: string, issueUrl: string, status: string): Promise<void> {
		const q = `query($url: URI!) { resource(url: $url) { ... on Issue { projectItems(first: 10) { nodes { id project { id field(name: "Status") { ... on ProjectV2SingleSelectField { id options { id name } } } } } } } } }`;
		const data = JSON.parse(await gh(["api", "graphql", "-f", `query=${q}`, "-F", `url=${issueUrl}`], repo));
		for (const item of data.data.resource?.projectItems.nodes ?? []) {
			const field = item.project.field;
			const option = field?.options.find((o: any) => o.name.toLowerCase() === status.toLowerCase());
			if (!option) continue;
			const m = `mutation($p: ID!, $i: ID!, $f: ID!, $o: String!) { updateProjectV2ItemFieldValue(input: { projectId: $p, itemId: $i, fieldId: $f, value: { singleSelectOptionId: $o } }) { clientMutationId } }`;
			await gh(["api", "graphql", "-f", `query=${m}`, "-f", `p=${item.project.id}`, "-f", `i=${item.id}`, "-f", `f=${field.id}`, "-f", `o=${option.id}`], repo);
		}
	}
}

export interface BoardResult {
	ready: number;
	/** Open issues neither ready nor active: blocked, or with a PR waiting to merge. */
	waiting: number;
	active: Job[];
	started: Job[];
	picks: BoardIssue[];
	warnings: string[];
}

/**
 * One board pass: tidy worktrees of pushed jobs, find ready issues, start up to `max` jobs in their own
 * worktrees (each stops at plan approval as usual). With `dryRun`, only reports what it would start.
 */
export async function runBoard(crew: Crew, store: Store, actions: Actions, github: GhBoard, repo: string, max: number, dryRun = false): Promise<BoardResult> {
	if (dryRun) return boardPass(crew, store, actions, github, repo, max, true);
	// One pass at a time: two passes could otherwise both claim an issue or start two serial jobs together.
	const lock = join(dirname(store.dir), "board.lock");
	try {
		closeSync(openSync(lock, "wx"));
	} catch {
		throw new Error(`another crew board pass is running (or crashed): if none is, delete ${lock}`);
	}
	try {
		return await boardPass(crew, store, actions, github, repo, max, false);
	} finally {
		rmSync(lock, { force: true });
	}
}

async function boardPass(crew: Crew, store: Store, actions: Actions, github: GhBoard, repo: string, max: number, dryRun: boolean): Promise<BoardResult> {
	const warnings: string[] = [];
	const jobs = store.list().filter((j) => (j.baseRepo ?? j.repo) === repo);
	if (!dryRun) {
		// Pushed (done) or discarded (cancelled) jobs no longer need their worktree; never the main checkout itself.
		for (const j of jobs.filter((j) => (j.status === "done" || j.status === "cancelled") && j.baseRepo && j.repo !== j.baseRepo && existsSync(j.repo))) {
			await actions.removeWorktree(repo, j.repo).catch((e) => warnings.push(`could not remove worktree ${j.repo}: ${e.message}`));
		}
	}
	const issues = await github.issues(repo);
	const byNumber = new Map(issues.map((i) => [i.number, i]));
	const active = jobs.filter(holdsSlot);
	const activeLabels = active.map((j) => byNumber.get(j.issue!) ?? { labels: [] as string[] });
	const ready = readyIssues(issues, jobs);
	const picks = pickIssues(ready, activeLabels, max);
	const result: BoardResult = { ready: ready.length, waiting: issues.length - ready.length - active.length, active, started: [], picks, warnings };
	if (dryRun || picks.length === 0) return result;
	const setStatus = (issue: BoardIssue, s: string) =>
		github.setStatus(repo, issue.url, s).catch((e) => warnings.push(`#${issue.number}: board status not set to ${s} (${e.message})`));
	result.started = await Promise.all(
		picks.map(async (issue) => {
			await setStatus(issue, "In Progress");
			// A parallel-safe job may get a neighbour later, so it is told about the shared database from the start.
			const job = await crew.start(issueTask(issue, parallelSafe(issue) && max > 1), repo, { issue: issue.number, worktree: true });
			if (job.status === "cancelled") await setStatus(issue, "Todo");
			return job;
		}),
	);
	return result;
}
