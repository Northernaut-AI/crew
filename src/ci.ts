import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { GitActions, run } from "./actions.ts";
import { type BoardIssue, issueTask } from "./board.ts";
import { MAX_COST_CAP_USD } from "./config.ts";
import { killTree } from "./engine.ts";
import type { Crew } from "./flow.ts";
import type { Job, TestRunner } from "./types.ts";

/**
 * Headless CI mode (`crew run --ci`): no approvals, a reproduction test crew itself runs before and
 * after the fix, Tier 2 changes become a written proposal, and every fix ends as a DRAFT PR.
 * Everything read from the target repo (test command, budget, Tier 2 globs) is read once at the start,
 * before any agent step, so a step cannot change the rules it is judged by.
 */

export interface CiArgs {
	repo: string;
	/** owner/repo#N */
	issue?: string;
	task?: string;
	result?: string;
}

const ISSUE_REF = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;

/** `crew run --ci (--issue <owner/repo#N> | "<task>") [--repo <path>] [--result <file>]` */
export function parseCiArgs(args: string[], cwd = process.cwd()): CiArgs {
	const valueOf = (opt: string) => {
		const i = args.indexOf(opt);
		if (i < 0) return undefined;
		const v = args[i + 1];
		if (!v || v.startsWith("--")) throw new Error(`${opt} needs a value`);
		return v;
	};
	const issue = valueOf("--issue");
	const result = valueOf("--result");
	const task = positionalCi(args).join(" ").trim();
	if (issue && !ISSUE_REF.test(issue)) throw new Error(`--issue must look like owner/repo#123, got ${issue}`);
	if (!issue === !task) throw new Error('usage: crew run --ci (--issue <owner/repo#N> | "<task>") [--repo <path>] [--result <file>]');
	return { repo: resolve(valueOf("--repo") ?? cwd), ...(issue ? { issue } : { task }), ...(result ? { result: resolve(result) } : {}) };
}

function positionalCi(args: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i++) {
		if (["--repo", "--issue", "--result"].includes(args[i])) i++;
		else if (!args[i].startsWith("--")) out.push(args[i]);
	}
	return out;
}

export type CiStatus = "pr_opened" | "needs_human" | "proposal" | "over_budget" | "failed";

export function ciStatus(job: Job): CiStatus {
	if (job.status === "done" && job.prUrl) return "pr_opened";
	if (job.status === "proposal") return "proposal";
	if (job.status === "over_budget") return "over_budget";
	if (job.status === "needs_human" || job.status === "awaiting_plan_approval" || job.status === "awaiting_push_approval") return "needs_human";
	return "failed";
}

/** 0 = draft PR opened, 2 = a human must act (needs_human or proposal), 3 = over budget, 1 = failed. */
export function ciExitCode(status: CiStatus): number {
	return { pr_opened: 0, needs_human: 2, proposal: 2, over_budget: 3, failed: 1 }[status];
}

export interface CiResult {
	status: CiStatus;
	prUrl?: string;
	branch?: string;
	proposal?: string;
	reason?: string;
	costUsd: number;
	tests: { before: { command: string | null; exitCode: number | null }; after: { command: string | null; exitCode: number | null } };
	steps: { role: string; round: number; status: string; costUsd: number }[];
}

export function ciResult(job: Job): CiResult {
	const status = ciStatus(job);
	const command = job.ci?.testCommand ?? null;
	return {
		status,
		...(job.prUrl ? { prUrl: job.prUrl } : {}),
		...(job.pushedSha ? { branch: job.branch } : {}),
		...(job.ci?.proposal ? { proposal: job.ci.proposal } : {}),
		...(job.note ? { reason: redact(job.note) } : {}),
		costUsd: Math.round(job.costTotal * 10_000) / 10_000,
		tests: {
			before: { command, exitCode: job.ci?.tests.before?.exitCode ?? null },
			after: { command, exitCode: job.ci?.tests.after?.exitCode ?? null },
		},
		steps: job.steps.map((s) => ({ role: s.role, round: s.round, status: s.status, costUsd: s.cost })),
	};
}

/** Result for a run that failed before any job existed (bad issue ref, gh error...). */
export function failedResult(reason: string): CiResult {
	return { status: "failed", reason: redact(reason), costUsd: 0, tests: { before: { command: null, exitCode: null }, after: { command: null, exitCode: null } }, steps: [] };
}

/** Hides tokens that git or gh may echo in an error (URLs with credentials, GitHub and API tokens). */
export function redact(text: string): string {
	return text
		.replace(/\/\/[^/\s@]+@/g, "//***@")
		.replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})/g, "***");
}

/** All `key: value` pairs of one section of a flat two-level YAML file (product-pack.yml); the first of a repeated key wins. Template placeholders (`<npm test>`) count as unset. */
export function yamlSection(text: string, section: string): Map<string, string | undefined> {
	const out = new Map<string, string | undefined>();
	let inSection = false;
	for (const line of text.split(/\r?\n/)) {
		if (/^\S/.test(line)) {
			inSection = line.split(":")[0].trim() === section;
			continue;
		}
		const m = inSection ? line.match(/^\s+([\w-]+)\s*:\s*(.*)$/) : null;
		if (!m || out.has(m[1])) continue;
		const raw = m[2].trim();
		const quoted = raw.match(/^(["'])(.*?)\1/);
		const value = quoted ? quoted[2] : raw.replace(/\s+#.*$/, "").trim();
		out.set(m[1], !value || /^<.*>$/.test(value) ? undefined : value);
	}
	return out;
}

/** `section: { key: value }` from a flat two-level YAML file (product-pack.yml). Template placeholders (`<npm test>`) count as unset. */
export function yamlValue(text: string, section: string, key: string): string | undefined {
	return yamlSection(text, section).get(key);
}

function readPack(repo: string): string {
	const file = join(repo, "product-pack.yml");
	return existsSync(file) ? readFileSync(file, "utf8") : "";
}

/**
 * The target repo's test command: product-pack.yml `commands.test`, else package.json's "test" script
 * through the repo's package manager (by lockfile), else undefined (the job then needs a human).
 */
export function resolveTestCommand(repo: string): string | undefined {
	const fromPack = yamlValue(readPack(repo), "commands", "test");
	if (fromPack) return fromPack;
	const pkgFile = join(repo, "package.json");
	if (!existsSync(pkgFile)) return undefined;
	let script: unknown;
	try {
		script = JSON.parse(readFileSync(pkgFile, "utf8"))?.scripts?.test;
	} catch {
		return undefined;
	}
	// npm init's placeholder always fails: it would "reproduce" every bug.
	if (typeof script !== "string" || !script.trim() || /no test specified/.test(script)) return undefined;
	const has = (f: string) => existsSync(join(repo, f));
	// `bun test` is bun's own runner, not the script.
	if (has("bun.lock") || has("bun.lockb")) return "bun run test";
	if (has("pnpm-lock.yaml")) return "pnpm test";
	if (has("yarn.lock")) return "yarn test";
	return "npm test";
}

/**
 * Commands the permission gate may allow without Jev in CI (Pi gets them as CREW_ALLOWED_COMMANDS):
 * product-pack.yml `commands.*` that are real commands, not templates (`<npm ci>`, `npm run repro -- {ticket}`),
 * plus the test command crew itself runs.
 */
export function ciAllowedCommands(repo: string, testCommand: string | undefined): string[] {
	const pack = [...yamlSection(readPack(repo), "commands").values()].filter((c): c is string => !!c && !/<[^>]*>|\{\w+\}/.test(c));
	return [...new Set([...pack, ...(testCommand ? [testCommand] : [])])];
}

/** budgets.per_ticket_usd from product-pack.yml (never above crew's maximum), else the config's cap. */
export function ciCostCap(repo: string, fallback: number): number {
	const v = Number(yamlValue(readPack(repo), "budgets", "per_ticket_usd"));
	return Number.isFinite(v) && v > 0 ? Math.min(v, MAX_COST_CAP_USD) : fallback;
}

/** Used when a repo has no risk-map.yml; same defaults and always-Tier-2 files as the northernaut-pi permission gate. */
const DEFAULT_TIER2 = ["risk-map.yml", ".env*", "**/.env*", ".pi/**", ".github/**", "package.json", "**/package.json", "migrations/**", "supabase/migrations/**", "**/auth/**", "**/payments/**", "**/billing/**"];
const ALWAYS_TIER2 = ["risk-map.yml", ".pi/**"];

/** Tier 2 globs from risk-map.yml (items under `tier2:`). Ported from northernaut-pi extensions/lib/gate-rules.ts. */
export function tier2Globs(repo: string): string[] {
	const file = join(repo, "risk-map.yml");
	if (!existsSync(file)) return DEFAULT_TIER2;
	const globs = [...ALWAYS_TIER2];
	let inTier2 = false;
	for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
		if (/^\S/.test(line)) inTier2 = /^tier2\s*:/.test(line);
		const item = inTier2 ? line.match(/^\s*-\s*["']?([^"'#]+?)["']?\s*(#.*)?$/) : null;
		if (item) globs.push(item[1].trim());
	}
	return globs;
}

export function globToRegex(glob: string): RegExp {
	let re = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === "*" && glob[i + 1] === "*") {
			re += ".*";
			i++;
			if (glob[i + 1] === "/") i++;
		} else if (c === "*") re += "[^/]*";
		else if (c === "?") re += "[^/]";
		else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`^${re}$`, "i");
}

/** Repo-relative paths that match a Tier 2 glob. */
export function tier2Hits(paths: string[], globs: string[]): string[] {
	const res = globs.map(globToRegex);
	return paths.filter((p) => {
		const rel = p.replace(/\\/g, "/").replace(/^\.\//, "");
		return res.some((r) => r.test(rel));
	});
}

/**
 * Tier 2 in the planner's plan (planner skill template): a step marked TIER 2, a table row with tier 2,
 * or a Tier 2 path in a row's Files column. The plan can only make a job more cautious, never less.
 */
export function plannedTier2(plan: string, globs: string[]): string[] {
	const hits = new Set<string>();
	if (/TIER 2\s*-\s*needs human/i.test(plan)) hits.add("a step marked TIER 2");
	for (const line of plan.split(/\r?\n/)) {
		if (!line.trim().startsWith("|")) continue;
		const cells = line.split("|").slice(1, -1).map((c) => c.trim());
		if (cells.length < 5 || !/^\d+$/.test(cells[0])) continue;
		if (/^2\b/.test(cells[4])) hits.add(`step ${cells[0]} (tier 2)`);
		for (const f of tier2Hits(cells[2].split(/[\s,`*]+/).filter((w) => /[./]/.test(w)), globs)) hits.add(f);
	}
	return [...hits];
}

/** Never passed to commands crew runs from the target repo (its tests run agent-written code). Defence in depth, not a boundary. */
const SECRET_ENV = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|PRIVATE_KEY/i;
/** Dropped from Pi's environment in CI: crew alone pushes and opens the PR. */
export const CI_DROP_ENV = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];

export function scrubbedEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	return Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET_ENV.test(k)));
}

const TEST_TIMEOUT_MS = 30 * 60_000;

/**
 * Runs the repo's test command as its own CI would: through the platform shell (sh; cmd.exe on Windows).
 * Output goes to crew's stderr (the job log), never into the result. A timeout is an error, not a failing test.
 */
export const shellTestRunner: TestRunner = (repo, command) =>
	new Promise((resolve, reject) => {
		const child = spawn(command, {
			cwd: repo, shell: true, windowsHide: true, stdio: ["ignore", 2, 2],
			detached: process.platform !== "win32", env: scrubbedEnv(),
		});
		const timer = setTimeout(() => {
			killTree(child.pid);
			reject(new Error(`test command timed out after ${TEST_TIMEOUT_MS / 60_000} min: ${command}`));
		}, TEST_TIMEOUT_MS);
		child.on("error", (e) => {
			clearTimeout(timer);
			reject(e);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ exitCode: code ?? 1 });
		});
	});

/** The issue as a crew task. Uses GH_TOKEN from the environment (gh reads it itself). */
export async function fetchIssue(ref: string, gh = (args: string[]) => run("gh", args, process.cwd())): Promise<string> {
	const m = ref.match(ISSUE_REF);
	if (!m) throw new Error(`not an issue reference: ${ref}`);
	const raw = JSON.parse(await gh(["issue", "view", m[3], "--repo", `${m[1]}/${m[2]}`, "--json", "number,title,body,url"]));
	const issue: BoardIssue = { number: raw.number, title: raw.title, body: raw.body ?? "", url: raw.url, labels: [], blockers: [] };
	return issueTask(issue, false);
}

/** Git and GitHub in CI: branch from the checked-out commit, plain `git push` (never spush), draft PRs to the checkout's branch. */
export class CiGitActions extends GitActions {
	base = "";

	async prepareBranch(repo: string, branch: string): Promise<void> {
		if (await run("git", ["status", "--porcelain"], repo)) throw new Error(`Working tree in ${repo} has uncommitted changes`);
		this.base = (await run("git", ["branch", "--show-current"], repo)) || (await run("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], repo)).replace(/^origin\//, "");
		await run("git", ["switch", "-c", branch], repo);
	}

	async push(repo: string, branch: string, sha: string): Promise<void> {
		if (!/^[0-9a-f]{40}$/.test(sha) || !/^[\w./-]+$/.test(branch)) throw new Error(`refusing to push ${sha} to ${branch}`);
		// The credentials configured in the checkout; the exact reviewed and tested commit.
		await run("git", ["push", "origin", `${sha}:refs/heads/${branch}`], repo);
	}

	async createPr(repo: string, branch: string, title: string, body: string): Promise<string> {
		const bodyFile = join(tmpdir(), `crew-pr-${Date.now()}.md`);
		writeFileSync(bodyFile, body);
		return run("gh", ["pr", "create", "--draft", "--base", this.base, "--head", branch, "--title", title, "--body-file", bodyFile], repo);
	}
}

/**
 * `crew run --ci ...`: runs the job to the end, writes `--result` JSON, prints one line, returns the exit code.
 * Any error becomes a "failed" result, so the caller always gets a result file.
 */
export async function ciMain(args: string[], makeCrew: () => Crew, getIssue = fetchIssue): Promise<number> {
	const ri = args.indexOf("--result");
	const resultFile = ri >= 0 && args[ri + 1] && !args[ri + 1].startsWith("--") ? resolve(args[ri + 1]) : undefined;
	let result: CiResult;
	try {
		const ci = parseCiArgs(args);
		const task = ci.issue ? await getIssue(ci.issue) : ci.task!;
		result = ciResult(await makeCrew().start(task, ci.repo, { ci: ci.issue ? { issue: ci.issue } : {} }));
	} catch (e) {
		result = failedResult(e instanceof Error ? e.message : String(e));
	}
	if (resultFile) writeFileSync(resultFile, JSON.stringify(result, null, 2));
	console.log(`crew ci: ${result.status}${result.prUrl ? ` ${result.prUrl}` : ""}${result.reason ? ` (${result.reason})` : ""}  $${result.costUsd.toFixed(2)}`);
	return ciExitCode(result.status);
}
