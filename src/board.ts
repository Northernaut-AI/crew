import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { noFsmonitorEnv } from "./run.ts";
import { refuseNewJob } from "./budget.ts";
import type { Crew } from "./flow.ts";
import { withJobLock } from "./job-lock.ts";
import { leftToPeople, takeBack } from "./proposals-left.ts";
import { givesBack, type Store } from "./store.ts";
import { anySkip, type BoardJobOptions, claimStartOptions, handPicked, issueRepoOf, LABEL_FIELDS, type LabelNode, labelAfterEdits, byStranger, MAINTAINER_LABEL, strangerNote } from "./board-start.ts";
import { anyMerged, heldBranch, mergedPrArgs } from "./branch-hold.ts";
import type { Actions, Job } from "./types.ts";

export { type BoardJobOptions, issueRepoOf };

/** An open GitHub issue as the board sees it. */
export interface BoardIssue {
	number: number;
	title: string;
	body: string;
	url: string;
	labels: string[];
	/** Milestone number; lower runs first (MVP was created first). Undefined sorts last. */
	milestone?: number;
	/** When GitHub last changed the issue: a list run refuses one changed after the person looked (#96). */
	updatedAt?: string;
	/** Issues this one is blocked by, with their state. */
	blockers: { number: number; open: boolean }[];
	/** (#330) The branch whose PR must merge first, from crew's marker in the body (src/branch-hold.ts), while no PR from it is merged. */
	heldFor?: string;
	/** The login of the person who opened it (ADR 0034). Absent: not read. */
	author?: string;
	/** GitHub's `author_association` of that person: only one with write access starts a job, or a maintainer's label (#446). Absent: not read. */
	authorAssociation?: string;
	/** (#449) For a stranger's issue with the maintainer's label: whether the label is newer than every edit (`labelAfterEdits`). Absent: not read. */
	labelAfterEdits?: boolean;
	/** Logins assigned on GitHub (#275). Absent: not read. */
	assignees?: string[];
}

/** When the person last looked at each issue: GitHub's `updatedAt` as the panel showed it (#96, #123). */
export type Seen = Record<number, string>;

/** Why `issue` is newer than what the person saw, or undefined. Shared by list runs and a skipped Start job. */
export function changedSince(issue: BoardIssue, seen: string | undefined): string | undefined {
	if (seen === undefined || !issue.updatedAt || Date.parse(issue.updatedAt) <= Date.parse(seen)) return undefined;
	return `#${issue.number} changed on GitHub after you looked at it (updated ${issue.updatedAt}, you saw ${seen}): read it again`;
}

/** Only a Tier 2 issue runs alone. Every other issue may share slots: the person who picks a `--max` above 1 asked for jobs side by side. */
export const runsAlone = (i: { labels: string[] }) => i.labels.includes("risk:tier2");

/** Jobs that still hold a slot: everything except finished (PR open) and cancelled ones. */
/** A proposal is finished work for a person, so it holds its issue (no second job) but no slot. */
export const holdsSlot = (j: Job) => j.issue !== undefined && j.status !== "done" && j.status !== "cancelled" && j.status !== "proposal";

const urgent = (i: BoardIssue) => (i.labels.includes("priority:high") ? 0 : 1);

/** A job ended as a proposal: `proposed`, or one saved before it that is a proposal still. A board job has no `ci`, so a stored `ci.proposal` never tells. */
const endedAsProposal = (j: Job) => !!j.proposed || j.status === "proposal";

/**
 * Issues whose newest job ended as a proposal (#137), whether a person accepted it, rejected it or has not decided: a board pass
 * leaves them, since a new job would plan the same Tier 2 change again. A person starts one by hand (`crew board --issue`).
 */
function proposalIssues(jobs: Job[]): Set<number> {
	const newest = new Map<number, Job>();
	for (const j of [...jobs].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) if (j.issue !== undefined) newest.set(j.issue, j);
	return new Set([...newest].filter(([, j]) => endedAsProposal(j)).map(([n]) => n));
}

/**
 * Open issues no job has taken, with every blocker closed: priority:high first, then milestone, then number. `left`: the issues
 * `<CREW_HOME>/proposals.json` leaves to people, which outlives a deleted job (src/proposals-left.ts).
 */
export function readyIssues(issues: BoardIssue[], jobs: Job[], left: Set<number> = new Set()): BoardIssue[] {
	// A done job's PR is open until merged, so its issue stays taken; a cancelled job, or an accepted proposal, gives it back.
	const taken = new Set([...jobs.filter((j) => j.issue !== undefined && !givesBack(j)).map((j) => j.issue), ...proposalIssues(jobs), ...left]);
	return issues
		.filter((i) => !taken.has(i.number) && i.blockers.every((b) => !b.open) && !i.heldFor && !strangerNote(i))
		.sort((a, b) => urgent(a) - urgent(b) || (a.milestone ?? Infinity) - (b.milestone ?? Infinity) || a.number - b.number);
}

/**
 * Picks what to start now. A Tier 2 issue runs alone: only when nothing else is active,
 * and nothing starts beside it. Every other issue shares up to `max` slots. Order is kept: a waiting
 * Tier 2 issue at the front blocks later ones from jumping ahead of it.
 */
export function pickIssues(ready: BoardIssue[], active: { labels: string[] }[], max: number): BoardIssue[] {
	if (active.some(runsAlone)) return [];
	const picks: BoardIssue[] = [];
	for (const issue of ready) {
		if (active.length + picks.length >= max) break;
		if (runsAlone(issue)) {
			if (active.length === 0 && picks.length === 0) picks.push(issue);
			break;
		}
		picks.push(issue);
	}
	return picks;
}

/**
 * `copiedText`: the text the person read is the whole task, with no link to the live issue, its later edits and comments. For a
 * list run's job (#96) and for one issue started with a skip (#123): no person reads the plan of either before the work.
 */
export function issueTask(issue: BoardIssue, sharedDb: boolean, copiedText = false): string {
	return [
		`#${issue.number} ${issue.title}`,
		"",
		...(copiedText ? ["The issue's text, as the person who chose this issue read it. This text is the whole task: do not read the issue, its comments or other pages on GitHub for more."] : [`GitHub issue ${issue.url}:`]),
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

/** Every page: a missed issue, or a missed blocker that makes an issue look ready, would break the board. */
const allPages = async (path: string, repo: string) => (JSON.parse(await gh(["api", "--paginate", "--slurp", path], repo)) as any[][]).flat();

/**
 * `merged`: gh's merged PRs for each branch a held issue names, one call per branch for one read of the board (#330). A gh error holds
 * that issue (undefined), as the panel's board does, and the rest of the board still reads.
 */
async function withBlockers(i: any, repo: string, merged = new Map<string, Promise<string | undefined>>()): Promise<BoardIssue> {
	const deps = await allPages(`repos/{owner}/{repo}/issues/${i.number}/dependencies/blocked_by?per_page=100`, repo);
	const branch = heldBranch(i.body ?? "");
	if (branch !== undefined && !merged.has(branch)) merged.set(branch, gh(mergedPrArgs(branch), repo).catch(() => undefined));
	const heldFor = branch !== undefined && !anyMerged(await merged.get(branch), i.created_at) ? branch : undefined;
	const labels: string[] = i.labels.map((l: any) => l.name);
	// #449: only a stranger's labelled issue needs the label time; an error counts as not fresh, so the issue waits. Its title and body come
	// from the same read as the label time, so the text the job gets is the text the check passed.
	const read = byStranger({ authorAssociation: i.author_association }) && labels.includes(MAINTAINER_LABEL) ? await labelRead(i.number, i.user?.login, repo).catch((): { fresh: boolean; title?: string; body?: string } => ({ fresh: false })) : undefined;
	const fresh = read?.fresh;
	return {
		number: i.number, title: read?.title ?? i.title, body: read?.body ?? i.body ?? "", url: i.html_url,
		labels, milestone: i.milestone?.number, updatedAt: i.updated_at, assignees: (i.assignees ?? []).map((a: any) => a.login),
		...(typeof i.user?.login === "string" ? { author: i.user.login } : {}),
		...(typeof i.author_association === "string" ? { authorAssociation: i.author_association } : {}),
		...(fresh === undefined ? {} : { labelAfterEdits: fresh }),
		blockers: deps.map((d) => ({ number: d.number, open: d.state === "open" })),
		...(heldFor ? { heldFor } : {}),
	};
}

/** (#449) Whether the issue's maintainer label is newer than its last edit, read with one GraphQL query. */
async function labelRead(number: number, author: string | undefined, repo: string): Promise<{ fresh: boolean; title?: string; body?: string }> {
	const query = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { issue(number: $number) { title body ${LABEL_FIELDS} } } }`;
	const out = JSON.parse(await gh(["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-F", `number=${number}`, "-f", `query=${query}`], repo)) as { data?: { repository?: { issue?: LabelNode & { title?: string; body?: string } } } };
	const issue = out.data?.repository?.issue;
	const fresh = labelAfterEdits(issue, author) && typeof issue?.title === "string" && typeof issue.body === "string";
	return fresh ? { fresh, title: issue!.title, body: issue!.body } : { fresh: false };
}

/** (#330) Why a held issue may not start yet, or undefined. */
export const heldNote = (issue: Pick<BoardIssue, "number" | "heldFor">): string | undefined => (issue.heldFor ? `#${issue.number} waits for a PR from branch ${issue.heldFor} to merge (crew's hold in its text)` : undefined);

/** GitHub side of the board: open issues with their blockers, and the Project "Status" field. */
export class GhBoard {
	async issues(repo: string): Promise<BoardIssue[]> {
		const raw = await allPages("repos/{owner}/{repo}/issues?state=open&per_page=100", repo);
		const merged = new Map<string, Promise<string | undefined>>();
		return Promise.all(raw.filter((i) => !i.pull_request).map((i) => withBlockers(i, repo, merged)));
	}

	/**
	 * One issue, when it is open, not a PR and still in this repo: starting one issue reads only that one (#78).
	 * GitHub redirects a moved issue to its new repo, and gh follows, so the answer must name this repo and this number.
	 */
	async issue(repo: string, number: number): Promise<BoardIssue | undefined> {
		const notFound = (e: Error) => {
			if (/-> 1: .*(Not Found|HTTP 404|HTTP 410)/i.test(e.message)) return "null";
			throw e;
		};
		const [raw, here] = await Promise.all([gh(["api", `repos/{owner}/{repo}/issues/${number}`], repo).catch(notFound), gh(["api", "repos/{owner}/{repo}", "--jq", ".url"], repo)]);
		const i = JSON.parse(raw);
		if (!i || i.number !== number || i.repository_url !== here.trim()) return undefined;
		return i.state === "open" && !i.pull_request ? withBlockers(i, repo) : undefined;
	}

	/** The logged-in gh user. */
	async login(repo: string): Promise<string> {
		return (await gh(["api", "user", "--jq", ".login"], repo)).trim();
	}

	/** Assigns the logged-in user. False when they were assigned already, so a cancel leaves it alone. `slug`: when the issue is not in `repo`'s own GitHub repo. */
	async assign(repo: string, number: number, slug?: string): Promise<boolean> {
		const other = slug ? ["-R", slug] : [];
		const [login, issue] = await Promise.all([this.login(repo), gh(["issue", "view", String(number), ...other, "--json", "assignees"], repo)]);
		if ((JSON.parse(issue) as { assignees: { login: string }[] }).assignees.some((a) => a.login === login)) return false;
		await gh(["issue", "edit", String(number), ...other, "--add-assignee", "@me"], repo);
		return true;
	}

	async unassign(repo: string, number: number): Promise<void> {
		await gh(["issue", "edit", String(number), "--remove-assignee", "@me"], repo);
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

const CLAIM_WAIT_MS = 30_000;
const CLAIM_STALE_MS = 120_000;

/** A short lock on starting a job for an issue or a PR fix. It never covers planning, so one job that is planning does not hold up the next. */
export async function withClaim<T>(home: string, work: () => Promise<T>): Promise<T> {
	const lock = join(home, "board-claim.lock");
	const until = Date.now() + CLAIM_WAIT_MS;
	for (;;) {
		try {
			closeSync(openSync(lock, "wx"));
			break;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
			// A process that crashed holding it: the work under this lock takes seconds.
			if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > CLAIM_STALE_MS) rmSync(lock, { force: true });
			else if (Date.now() > until) throw new Error(`another start is holding ${lock}: if none is, delete it`);
			else await new Promise((r) => setTimeout(r, 200));
		}
	}
	try {
		return await work();
	} finally {
		rmSync(lock, { force: true });
	}
}

/** The issue a job holds: a board job has its number, a CI job its `owner/repo#N`. */
const issueOf = (j: Job) => j.issue ?? Number(/#(\d+)$/.exec(j.ci?.issue ?? "")?.[1]);

/** The job that holds issue `n` of this repo, if any: a cancelled one, or an accepted proposal, has given it back (`givesBack`). */
export const issueJob = (store: Store, repo: string, n: number) => store.list().find((j) => (j.baseRepo ?? j.repo) === repo && issueOf(j) === n && !givesBack(j));

/**
 * Assigns and starts a job for the issue, unless the repo already has one for it. Undefined when it has.
 * The promise comes back in an object, so the claim ends when the job is saved (start does that before its first await), not when planning ends.
 */
async function claimIssue(crew: Crew, store: Store, github: GhBoard, repo: string, issue: BoardIssue, sharedDb: boolean, warnings: string[], jobOptions: BoardJobOptions, listRun?: string): Promise<{ job: Promise<Job> } | undefined> {
	return withClaim(dirname(store.dir), async () => {
		if (issueJob(store, repo, issue.number)) return undefined;
		const kept = takeBack(dirname(store.dir), repo, issue.number); // a start clears a proposal's record; a board pass never starts a recorded issue (#137)
		if (kept) warnings.push(kept);
		const assignedByCrew = await github.assign(repo, issue.number).catch((e) => {
			if (listRun) throw new Error(`#${issue.number} could not be assigned to you: ${e.message}`); // a list run never works an issue it did not claim (#275)
			warnings.push(`#${issue.number}: not assigned to you (${e.message})`);
			return false;
		});
		// A list run's own job skips both approvals: the run's opt-in, never the settings (#96, ADR 0012). Else only the person's switches for this one issue (#123).
		const skips = listRun ? { listRun, skipPlanApproval: true, skipPushApproval: true } : handPicked(jobOptions);
		// You wrote the issue: the job is yours, as a New job is (ADR 0034). A failed login read counts as someone else's.
		const issueByOwner = !!issue.author && issue.author === (await github.login(repo).catch(() => ""));
		// With a skip, no person reads the plan: the task is the text the person read, with no link to the live issue (#96, #123).
		// #449: through the maintainer's label, the task is the text crew read, never the live issue and its comments.
		return { job: crew.start(issueTask(issue, sharedDb, !!listRun || anySkip(jobOptions) || byStranger(issue)), repo, claimStartOptions(issue, jobOptions, assignedByCrew, issueByOwner, skips)) };
	});
}

/**
 * A job cancelled while it started leaves its issue as it was. As `releaseIssue`, once: the saved flag decides (a reject in
 * another process may have given it back already) and is cleared after, so a later reject cannot remove a person who
 * assigned themselves since (#78).
 */
export async function giveBack(github: GhBoard, store: Store, repo: string, issue: BoardIssue, job: Job, setStatus: (i: BoardIssue, s: string) => Promise<unknown>, warnings: string[]): Promise<void> {
	if (job.status !== "cancelled") return;
	await setStatus(issue, "Todo");
	await withJobLock(store.dir, job.id, async () => {
		const saved = store.load(job.id);
		if (!saved.assignedByCrew) return;
		await github.unassign(repo, issue.number);
		delete saved.assignedByCrew;
		store.save(saved);
	}).catch((e) => warnings.push(`#${issue.number}: still assigned to you (${e.message})`));
}

/** `crew board --issue <n>`: one issue the human chose, so it ignores slots and order. Still refuses a closed issue, an open blocker and a second job. */
export async function startIssue(crew: Crew, store: Store, github: GhBoard, repo: string, number: number, jobOptions: BoardJobOptions = {}): Promise<{ job: Job; warnings: string[] }> {
	const { job, warnings } = await claimChecked(crew, store, github, repo, number, jobOptions);
	return { job: await job, warnings };
}

/**
 * A list run's next issue (#96): as `startIssue`, with the run's skips, under this repo's board pass lock only while it claims, so
 * a run that lasts hours never holds the lock. Comes back once the job is saved; `job` ends when the job stops.
 */
export async function startListIssue(crew: Crew, store: Store, github: GhBoard, repo: string, number: number, jobOptions: BoardJobOptions, listRun: string, text: { title: string; body: string }): Promise<{ job: Promise<Job>; warnings: string[] }> {
	return withBoardLock(dirname(store.dir), repo, () => claimChecked(crew, store, github, repo, number, jobOptions, listRun, text));
}

/** `text`: a list run's task is the issue's text when the person picked it, never what it says now (#96). */
async function claimChecked(crew: Crew, store: Store, github: GhBoard, repo: string, number: number, jobOptions: BoardJobOptions, listRun?: string, text?: { title: string; body: string }): Promise<{ job: Promise<Job>; warnings: string[] }> {
	refuseNewJob(store); // crew's spending cap (#112): before the issue is assigned or moved
	const now = await github.issue(repo, number);
	if (!now) throw new Error(`#${number} is not open in this repo`);
	const stranger = strangerNote(now); // #446: before it is assigned or moved, also in a list run
	if (stranger) throw new Error(stranger);
	const changed = !listRun && anySkip(jobOptions) ? changedSince(now, jobOptions.seen) : undefined; // a skipped job works from the text the person read (#123)
	if (changed) throw new Error(changed);
	const issue = text ? { ...now, ...text } : now;
	const blockers = issue.blockers.filter((b) => b.open).map((b) => `#${b.number}`);
	if (blockers.length) throw new Error(`#${number} is blocked by ${blockers.join(", ")}`);
	const held = heldNote(issue);
	if (held) throw new Error(held);
	const warnings: string[] = [];
	const setStatus = (i: BoardIssue, s: string) => github.setStatus(repo, i.url, s).catch((e) => warnings.push(`#${i.number}: board status not set to ${s} (${e.message})`));
	const neighbours = store.list().some((j) => (j.baseRepo ?? j.repo) === repo && holdsSlot(j));
	const claimed = await claimIssue(crew, store, github, repo, issue, !runsAlone(issue) || neighbours, warnings, jobOptions, listRun);
	if (!claimed) throw new Error(`#${number} already has a job`);
	await setStatus(issue, "In Progress");
	return { job: claimed.job.then(async (job) => (await giveBack(github, store, repo, issue, job, setStatus, warnings), job)), warnings };
}

export interface BoardResult {
	ready: number;
	/** Open issues neither ready nor active: blocked, with a PR waiting to merge, or from someone without write access and no maintainer label (#446). */
	waiting: number;
	/** Ready `risk:tier2` issues left to people (`tier2: skip`). */
	skipped: number;
	active: Job[];
	started: Job[];
	picks: BoardIssue[];
	warnings: string[];
}

/**
 * One board pass: tidy worktrees of pushed jobs, find ready issues, start up to `max` jobs in their own
 * worktrees (each stops at plan approval as usual). With `dryRun`, only reports what it would start.
 */
/**
 * One board pass per repo at a time (#61): two passes in one repo could start two serial jobs together. Passes in other repos
 * share no issues, and `withClaim` keeps one issue to one job. The name hashes the folder, so any path fits.
 */
export function boardLockFile(home: string, repo: string): string {
	const full = resolve(repo);
	const key = process.platform === "win32" ? full.toLowerCase() : full;
	const name = basename(full).replace(/[^\w.-]/g, "_").slice(0, 40);
	return join(home, `board-pass-${name}-${createHash("sha256").update(key).digest("hex").slice(0, 12)}.lock`);
}

export async function runBoard(crew: Crew, store: Store, actions: Actions, github: GhBoard, repo: string, max: number, dryRun = false, jobOptions: BoardJobOptions = {}): Promise<BoardResult> {
	if (anySkip(jobOptions)) throw new Error("Auto-pick always asks for the plan and the push: a skip is only for one issue you start (crew board --issue <n>)");
	if (dryRun) return boardPass(crew, store, actions, github, repo, max, true, jobOptions);
	return withBoardLock(dirname(store.dir), repo, () => boardPass(crew, store, actions, github, repo, max, false, jobOptions));
}

/** Runs `work` holding this repo's board pass lock; refuses at once when another holds it. */
async function withBoardLock<T>(home: string, repo: string, work: () => Promise<T>): Promise<T> {
	const lock = boardLockFile(home, repo);
	try {
		closeSync(openSync(lock, "wx"));
	} catch {
		throw new Error(`another crew board pass is running in this repo (or crashed): if none is, delete ${lock}`);
	}
	try {
		return await work();
	} finally {
		rmSync(lock, { force: true });
	}
}

async function boardPass(crew: Crew, store: Store, actions: Actions, github: GhBoard, repo: string, max: number, dryRun: boolean, jobOptions: BoardJobOptions): Promise<BoardResult> {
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
	const left = new Set([...proposalIssues(jobs), ...leftToPeople(dirname(store.dir), repo)]);
	const all = readyIssues(issues, jobs, left);
	const strangers = issues.filter((i) => strangerNote(i)).map((i) => `#${i.number}`);
	if (strangers.length) warnings.push(`${strangers.length} open issue(s) (${strangers.slice(0, 5).join(", ")}${strangers.length > 5 ? ", ..." : ""}) from people without write access to the repo wait for a maintainer's ${MAINTAINER_LABEL} label (#446)`);
	const ready = all.filter((i) => jobOptions.tier2 !== "skip" || !runsAlone(i));
	const picks = pickIssues(ready, activeLabels, max);
	const proposals = [...left].filter((n) => byNumber.has(n) && !active.some((j) => j.issue === n)).length; // left to people (#137): neither ready nor waiting
	const result: BoardResult = { ready: ready.length, waiting: issues.length - all.length - active.length - proposals, skipped: all.length - ready.length, active, started: [], picks, warnings };
	if (dryRun || picks.length === 0) return result;
	refuseNewJob(store); // crew's spending cap (#112): before any issue is assigned or moved
	const setStatus = (issue: BoardIssue, s: string) =>
		github.setStatus(repo, issue.url, s).catch((e) => warnings.push(`#${issue.number}: board status not set to ${s} (${e.message})`));
	const started = await Promise.all(
		picks.map(async (issue) => {
			// A job that shares slots may get a neighbour later, so it is told about the shared database from the start.
			const claimed = await claimIssue(crew, store, github, repo, issue, !runsAlone(issue) && max > 1, warnings, jobOptions);
			if (!claimed) {
				warnings.push(`#${issue.number} got a job from another start`);
				return undefined;
			}
			await setStatus(issue, "In Progress");
			const job = await claimed.job;
			await giveBack(github, store, repo, issue, job, setStatus, warnings);
			return job;
		}),
	);
	result.started = started.filter((j): j is Job => !!j);
	return result;
}
