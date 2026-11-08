/**
 * The stop table of a list run (#96, ADR 0012): what makes crew stop for a person in a run that approves its own plans,
 * pushes and merges. One table in one place, for @oecer's decisions on #96: each row's `stops` says stop (true) or continue
 * (false). A row still "to be decided" stops, which is the safe side. Crew checks the table on the paths the plan names, on
 * the diff before each push (`listPushStop`, from `unattendedPushStop`) and on the PR's files and local diff before each merge (src/list-run.ts).
 * For a list job the #77 checks (`pushNeedsPerson`) keep their gate, URL, verdict and cost checks, and leave the files to this table.
 */
import { jobTier2Sources, planFiles, type Tier2Origin, type Tier2Source, tier2Hits } from "./ci-checks.ts";
import type { Actions, Job } from "./types.ts";

/** One file of a change: what happened to it, the lines it lost, and whether it is a gitlink (a repo inside the repo). */
export interface FileChange {
	path: string;
	status: "added" | "deleted" | "modified";
	removed: number;
	gitlink?: boolean;
	/** A binary file: git counts no lines for it, so its removed lines say nothing. */
	binary?: boolean;
}

/** More lines removed than this, in all files together, stops the run. To be decided by @oecer (#96). */
export const MAX_REMOVED_LINES = 300;

const ENV = /(^|\/)\.env[^/]*$/;
const ENV_EXAMPLE = /(^|\/)\.env\.example$/;
const anywhere = (names: string[]) => names.flatMap((name) => [name, `**/${name}`]);
/** CI config, package.json and lockfiles: the ci-deps row, which @oecer decides. */
const CI_DEPS_GLOBS = [
	".github/**", ".gitlab-ci.yml", ".gitlab/**", ".circleci/**", "azure-pipelines.yml", "bitbucket-pipelines.yml", ".buildkite/**", ".travis.yml", ".drone.yml", "Jenkinsfile",
	...anywhere(["package.json", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"]),
];
/** Crew's and the gate's own rules, Claude Code's config (#193), git hooks, and package manager config that runs code or points elsewhere: the rules row, which always stops. */
const RULES_GLOBS = ["risk-map.yml", ".crew.json", ".pi/**", ".claude/**", "**/.claude/**", ".gitmodules", ".githooks/**", ".husky/**", ".yarn/**", "pnpm-workspace.yaml", ...anywhere([".npmrc", ".yarnrc", ".yarnrc.yml", "bunfig.toml", ".pnpmfile.cjs", "product-pack.yml", ".mcp.json", "CLAUDE.md", "CLAUDE.local.md"])];

/** The #77 list: always a person's call before an unattended push outside a list run, whatever risk-map.yml says. The union of the two rows below. */
export const PUSH_GUARD_GLOBS = [...CI_DEPS_GLOBS, ...RULES_GLOBS];

const GIT_FILES = /(^|\/)\.gitmodules$/;

/** A Tier 2 glob with its source (`tier2Sources`), or a bare glob whose source crew does not know. */
export type Tier2Glob = string | Tier2Source;

export interface ListStopRow {
	id: string;
	/** What the row looks for, in the note a person reads. */
	rule: string;
	/** The rule for these matches, when it depends on them (the tier2 row names where its globs come from, #148). */
	ruleFor?(files: FileChange[], tier2: Tier2Glob[]): string;
	/** True: stop. False: continue. A row "to be decided" stops. */
	stops: boolean;
	/** The paths (or a short reason) that match. `tier2` is the main checkout's Tier 2 globs. */
	hits(files: FileChange[], tier2: Tier2Glob[]): string[];
}

const paths = (files: FileChange[]) => files.map((f) => f.path);
const globOf = (g: Tier2Glob) => (typeof g === "string" ? g : g.glob);
/** Where a Tier 2 glob comes from, in the note a person reads. */
const FROM: Record<Tier2Origin, string> = { always: "crew's always-Tier-2 list", "risk-map.yml": "risk-map.yml", folder: "settings", global: "settings", defaults: "crew's built-in list" };

/** The tier2 row's rule: the sources of the globs that match, or both places when a matching glob has no known source. */
function tier2Rule(files: FileChange[], tier2: Tier2Glob[]): string {
	const matching = tier2.filter((g) => tier2Hits(paths(files), [globOf(g)]).length);
	if (!matching.length || matching.some((g) => typeof g === "string")) return "a Tier 2 path (risk-map.yml or settings)";
	return `a Tier 2 path from ${[...new Set(matching.map((g) => FROM[(g as Tier2Source).source]))].join(" and ")}`;
}

export const LIST_STOPS: ListStopRow[] = [
	{ id: "env", rule: "a .env file changed or added, but not .env.example", stops: true, hits: (f) => paths(f).filter((p) => ENV.test(p) && !ENV_EXAMPLE.test(p)) },
	{
		id: "deleted", rule: `a file deleted, a binary file changed, or more than ${MAX_REMOVED_LINES} lines removed`, stops: true, // threshold to be decided
		hits: (f) => {
			const removed = f.reduce((n, c) => n + c.removed, 0);
			const binary = f.filter((c) => c.binary && c.status !== "added").map((c) => `${c.path} (binary)`); // its lines are not counted
			return [...paths(f.filter((c) => c.status === "deleted")), ...binary, ...(removed > MAX_REMOVED_LINES ? [`${removed} lines removed`] : [])];
		},
	},
	{ id: "tier2", rule: "a Tier 2 path (risk-map.yml or settings)", ruleFor: tier2Rule, stops: true, hits: (f, tier2) => tier2Hits(paths(f), tier2.map(globOf)) }, // to be decided, per path
	// package.json: any change, crew does not read which section moved. To be decided.
	{ id: "ci-deps", rule: "CI config, package.json or a lockfile", stops: true, hits: (f) => tier2Hits(paths(f), CI_DEPS_GLOBS) },
	// Not for a decision: a change here can turn off a check or run code. Always stops.
	{ id: "rules", rule: "crew's or the gate's rules, Claude Code config, git hooks or package manager config", stops: true, hits: (f) => tier2Hits(paths(f), RULES_GLOBS) },
	{ id: "git", rule: "a nested git repository or .gitmodules", stops: true, hits: (f) => paths(f.filter((c) => c.gitlink || GIT_FILES.test(c.path))) },
];

/**
 * The job stops that pause a run: every status where a job waits for a person or ended without a PR. They come from the job
 * itself: a review other than APPROVE, tests that still fail, a cost over the cap, a git config change or a new nested repo
 * (src/git-guard.ts throws: `failed`), and the #77 push checks. The run never approves for the job: a person does.
 */
export const LIST_PAUSE_STATUSES: Job["status"][] = ["awaiting_plan_approval", "awaiting_push_approval", "needs_human", "failed", "over_budget", "proposal", "ready", "cancelled"];

const few = (xs: string[]) => `${xs.slice(0, 5).join(", ")}${xs.length > 5 ? `, and ${xs.length - 5} more` : ""}`;

/** Why the table stops this change, or undefined: one part per row that stops and matches, with its files. */
export function listStopNote(files: FileChange[], tier2: Tier2Glob[]): string | undefined {
	const parts = LIST_STOPS.filter((r) => r.stops).flatMap((r) => {
		const hits = [...new Set(r.hits(files, tier2))]; // GitHub's list and the local diff name the same files
		return hits.length ? [`${r.ruleFor?.(files, tier2) ?? r.rule} (${few(hits)})`] : [];
	});
	return parts.length ? `list run stop: ${parts.join("; ")}: a person decides` : undefined;
}

/**
 * The paths a plan names in its table (the Files column, as `plannedTier2` reads it). A path is deleted only when the planner wrote
 * `(deleted)` after it (#139): words in the Step cell ("delete", "remove", "keep deleteX unchanged") are prose, not what the step does.
 * The push and merge checks read the real diff.
 */
export function planChanges(plan: string): FileChange[] {
	const out: FileChange[] = [];
	for (const line of plan.split(/\r?\n/)) {
		if (!line.trim().startsWith("|")) continue;
		const cells = line.split("|").slice(1, -1).map((c) => c.trim());
		if (cells.length < 5 || !/^\d+$/.test(cells[0])) continue;
		for (const { path, deleted } of planFiles(cells[2])) out.push({ path, status: deleted ? "deleted" : "modified", removed: 0 });
	}
	return out;
}

/** The table on a list job's plan: the paths it names. */
export const listPlanStop = (job: Job, plan: string, home: string): string | undefined => (job.listRun ? listStopNote(planChanges(plan), jobTier2Sources(job, home)) : undefined);

/** The table on a list job's diff before an unattended push, from where the worker started (`base`). A diff crew cannot read stops it. */
export async function listPushStop(actions: Actions, job: Job, base: string | undefined, head: string, home: string): Promise<string | undefined> {
	if (!job.listRun) return undefined;
	let files: FileChange[];
	try {
		if (!base || !actions.diffChanges) throw new Error("these actions cannot list a diff");
		files = await actions.diffChanges(job.repo, base, head);
	} catch (e) {
		return `list run stop: crew could not list the change (${e instanceof Error ? e.message : e}): a person decides`;
	}
	return listStopNote(files, jobTier2Sources(job, home));
}

/** The job checks before crew merges the PR of a list job: the verdict, the cost, and that the PR's head is the commit crew reviewed and pushed. */
export function listMergeJobStop(job: Job, head: string): string | undefined {
	if (job.verdict !== "APPROVE") return `the review verdict is ${job.verdict ?? "missing"}, not APPROVE`;
	if (job.costTotal > job.costCap) return `cost $${job.costTotal.toFixed(2)} > cap $${job.costCap}`;
	if (job.pushedSha !== head) return `the PR's head ${head.slice(0, 7)} is not the commit crew reviewed and pushed (${job.pushedSha?.slice(0, 7) ?? "none"}): someone pushed to it`;
	return undefined;
}

/**
 * Command words that the judge never grants (#208): deletions; what changes dependencies or a lockfile (also `yarn` alone, `npm ci`,
 * `cargo build`, `go mod tidy`); what fetches and runs code from the network (`npx`, `pnpm dlx`, `npm exec`, `bunx`, `uvx`, `pipx run`);
 * git writes to state outside the job's tree (branches, refs, tags, the stash, config, worktrees, gc, the reflog, remotes, a push) and
 * `git -c`; and migrations. `W`: the start of a command word.
 */
const W = String.raw`(^|[\s;&|(])`;
const GIT = String.raw`git\s+(?:(?:-C|--git-dir|--work-tree)[\s=]\S+\s+|--no-pager\s+)*`;
const DELETES = new RegExp(String.raw`${W}(rm|rmdir|unlink|shred|truncate|${GIT}(rm|clean|reset\s+--hard|checkout\s+--|restore))(\s|$)|\s-delete(\s|$)`);
const INSTALLS = new RegExp(String.raw`${W}((npm|pnpm|bun)\s+(i|install|add|update|upgrade|up|remove|uninstall|rm|ci|dedupe|audit\s+fix)|yarn(\s+(install|add|remove|upgrade|up|dedupe))?(?=\s*($|[;&|)]))|yarn\s+(install|add|remove|upgrade|up|dedupe)|cargo\s+(add|remove|build|update|generate-lockfile|install)|go\s+(get|install|mod\s+(tidy|download))|bundle(\s+(install|update|add|lock))?(?=\s*($|[;&|)]))|bundle\s+(install|update|add|lock)|(pip3?|pipx)\s+(install|uninstall)|poetry\s+(lock|install|add|remove|update)|uv\s+(lock|sync|add|remove|pip)|(gem|composer)\s+(install|update|require))(\s|$)`);
const NET_RUNS = new RegExp(String.raw`${W}(npx|bunx|uvx|pnpx|pnpm\s+dlx|npm\s+exec|yarn\s+dlx|pipx\s+run)(\s|$)`);
const GIT_WRITES = new RegExp(String.raw`${W}(git\s+-c[\s=]|${GIT}(update-ref|symbolic-ref|tag|stash|config|worktree|gc|prune|push|remote|reflog\s+expire)(\s|$)|${GIT}branch\b[^;&|]*\s(-[fDmMcC]|--force|--delete|--move|--copy)(\s|$))`);
const MIGRATES = /migrat|db:(migrate|reset|seed|drop|push|rollback)|\b(alembic|flyway|liquibase|seed)\b|prisma\s+(migrate|db\s+push)/i;

/**
 * Why a command is on the stop list for the judge (#208, ADR 0023), or undefined: a deletion, a dependency or lockfile change, a migration,
 * or a path word on this table's stop rows (a .env file, a Tier 2 path, CI config, a lockfile, crew's or the gate's rules, .gitmodules).
 * The gate's own refusals (outbound, dangerous, Tier 2, paths outside the project, crew's state) come first: the judge sees none of those.
 */
export function commandStop(command: string, tier2: Tier2Glob[]): string | undefined {
	if (DELETES.test(command)) return "it can delete files";
	if (INSTALLS.test(command)) return "it can change dependencies or a lockfile";
	if (NET_RUNS.test(command)) return "it fetches and runs code from the network";
	if (GIT_WRITES.test(command)) return "it changes git state outside the job's tree (a branch, a ref, a tag, the stash, config, a worktree, a remote)";
	if (MIGRATES.test(command)) return "it can run a migration";
	const words = command.split(/[\s;&|()<>'"`=,]+/).filter((w) => /[./]/.test(w) && !w.startsWith("-") && !w.includes("://")).map((w) => w.replace(/^\.\//, ""));
	const note = listStopNote(words.map((path) => ({ path, status: "modified" as const, removed: 0 })), tier2);
	return note ? `it names a file on the stop list (${note.replace(/^list run stop: /, "").replace(/: a person decides$/, "")})` : undefined;
}
