import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { GitActions, run } from "./actions.ts";
import { type BoardIssue, issueTask } from "./board.ts";
import { MAX_COST_CAP_USD, repoConfig } from "./config.ts";
import { killTree } from "./engine.ts";
import type { Crew } from "./flow.ts";
import type { Handoff, Job, Scenario, TestRunner } from "./types.ts";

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
	/** JSON `{repo, number, title, body}` written by an earlier step (`gh issue view`), so this job needs no token. */
	taskFile?: string;
	task?: string;
	result?: string;
	/** Write the fix here (bundle + handoff.json) instead of pushing and opening the PR. */
	handoff?: string;
	/** `--cost-cap <usd>`: the operator's budget for this job; the repo may only lower it. */
	costCap?: number;
}

const ISSUE_REF = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;
const SHA = /^[0-9a-f]{40}$/;

function optionValue(args: string[], opt: string): string | undefined {
	const i = args.indexOf(opt);
	if (i < 0) return undefined;
	const v = args[i + 1];
	if (!v || v.startsWith("--")) throw new Error(`${opt} needs a value`);
	return v;
}

/** `crew run --ci (--issue <owner/repo#N> | --task-file <file> | "<task>") [--handoff <dir>] [--cost-cap <usd>] [--repo <path>] [--result <file>]` */
export function parseCiArgs(args: string[], cwd = process.cwd()): CiArgs {
	const valueOf = (opt: string) => optionValue(args, opt);
	const issue = valueOf("--issue");
	const taskFile = valueOf("--task-file");
	const result = valueOf("--result");
	const handoff = valueOf("--handoff");
	const capArg = valueOf("--cost-cap");
	const costCap = capArg === undefined ? undefined : Number(capArg);
	const task = positionalCi(args).join(" ").trim();
	if (issue && !ISSUE_REF.test(issue)) throw new Error(`--issue must look like owner/repo#123, got ${issue}`);
	if (costCap !== undefined && !(costCap > 0 && costCap <= MAX_COST_CAP_USD)) throw new Error(`--cost-cap must be a number above 0 and at most ${MAX_COST_CAP_USD}, got ${capArg}`);
	if ([issue, taskFile, task].filter(Boolean).length !== 1) {
		throw new Error('usage: crew run --ci (--issue <owner/repo#N> | --task-file <file> | "<task>") [--handoff <dir>] [--cost-cap <usd>] [--repo <path>] [--result <file>]');
	}
	return {
		repo: resolve(valueOf("--repo") ?? cwd), ...(issue ? { issue } : {}), ...(taskFile ? { taskFile: resolve(taskFile) } : {}), ...(task ? { task } : {}),
		...(result ? { result: resolve(result) } : {}), ...(handoff ? { handoff: resolve(handoff) } : {}), ...(costCap !== undefined ? { costCap } : {}),
	};
}

function positionalCi(args: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i++) {
		if (["--repo", "--issue", "--task-file", "--result", "--handoff", "--cost-cap"].includes(args[i])) i++;
		else if (!args[i].startsWith("--")) out.push(args[i]);
	}
	return out;
}

export type CiStatus = "pr_opened" | "ready" | "needs_human" | "proposal" | "over_budget" | "failed";

export function ciStatus(job: Job): CiStatus {
	if (job.status === "done" && job.prUrl) return "pr_opened";
	if (job.status === "ready") return "ready";
	if (job.status === "proposal") return "proposal";
	if (job.status === "over_budget") return "over_budget";
	if (job.status === "needs_human" || job.status === "awaiting_plan_approval" || job.status === "awaiting_push_approval") return "needs_human";
	return "failed";
}

/** 0 = draft PR opened (or, with --handoff, ready to publish), 2 = a human must act (needs_human or proposal), 3 = over budget, 1 = failed. */
export function ciExitCode(status: CiStatus): number {
	return { pr_opened: 0, ready: 0, needs_human: 2, proposal: 2, over_budget: 3, failed: 1 }[status];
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
		...(job.pushedSha || job.status === "ready" ? { branch: job.branch } : {}),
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

/**
 * One line per step for the CI run log: role, round, status, cost, tool calls and the commands the permission
 * gate blocked (already one line and at most 120 chars each; redacted). No model text, file contents, diffs or issue text.
 */
export function ciStepSummary(job: Job): string[] {
	return job.steps.map((s) => {
		const blocked = s.blocked?.length ? `  blocked: ${s.blocked.map((c) => redact(c)).join(" | ")}` : "";
		return `crew ci step: ${s.role} round ${s.round} ${s.status} $${s.cost.toFixed(3)} tools ${s.toolCalls ?? "?"}${blocked}`;
	});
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

/**
 * Model text going into a PR body. The models read an outside user's report, so their text must not close
 * other issues, ping people, hide content in HTML comments or end our collapsed sections early. Capped at `max` characters.
 */
export function safeMarkdown(text: string, max: number): string {
	const out = redact(text)
		.replace(/<!--[\s\S]*?(-->|$)/g, "")
		.replace(/<\/?details\b[^>]*>/gi, "")
		.replace(/\b((?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+)([\w./-]*#\d+)/gi, "$1`$2`")
		.replace(/(^|[^\w`/])@([A-Za-z0-9][\w-]*)/g, "$1`@$2`")
		.trim();
	return out.length > max ? `${out.slice(0, max)}\n\n_(cut: longer than ${max} characters)_` : out;
}

/** The reviewer's closing "PR summary:" section, split from the review. */
export function splitPrSummary(review: string): { review: string; summary?: string } {
	const lines = review.split(/\r?\n/);
	const at = lines.findIndex((l) => /^\W*PR summary\W*$/i.test(l.trim()));
	if (at < 0) return { review };
	const summary = lines.slice(at + 1).join("\n").trim();
	return { review: lines.slice(0, at).join("\n").trim(), ...(summary ? { summary } : {}) };
}

/** An added line that would stop a test from running or failing (`.skip`, `.only`, `.todo`, `xit`, `fit`...). */
const WEAKENS_TESTS = /\.(only|skip|skipIf|todo|failing|fails)\b|\b(xit|xtest|xdescribe|fit|fdescribe)\s*\(/;

/**
 * What the fix did to the reproduction test files, from a `git diff -U0` (reproducer's commit to the fix).
 * Adding tests there is fine (a plan may ask for more cases in the same file); a removed or changed line,
 * an added skip/only/todo, or a binary change could weaken the reproduction test, so each is reported.
 */
export function reproTestEdits(diff: string): string[] {
	const out = new Set<string>();
	for (const { file, kind, text } of diffLines(diff)) {
		if (kind === "binary") out.add(`${file} (binary change)`);
		else if (kind === "-") out.add(`${file} (changed or removed lines)`);
		else if (WEAKENS_TESTS.test(text)) out.add(`${file} (adds a skip, only or todo)`);
	}
	return [...out];
}

/** The added and removed lines of a `git diff -U0`, with their file; header lines are never mistaken for content. */
function diffLines(diff: string): { file: string; kind: "+" | "-" | "binary"; text: string }[] {
	const out: { file: string; kind: "+" | "-" | "binary"; text: string }[] = [];
	let file = "";
	let header = false;
	for (const line of diff.split(/\r?\n/)) {
		if (line.startsWith("diff --git ")) {
			file = line.match(/^diff --git a\/(.*) b\//)?.[1] ?? line.slice(11);
			header = true;
		} else if (line.startsWith("@@")) header = false;
		else if (header) {
			if (line.startsWith("Binary files")) out.push({ file, kind: "binary", text: "" });
		} else if (line.startsWith("-") || line.startsWith("+")) out.push({ file, kind: line[0] as "+" | "-", text: line.slice(1) });
	}
	return out;
}

/** Test files, by the usual layouts; crew checks only these for scenario tests and skips. */
export const TEST_FILE = /(^|\/)(tests?|__tests__|specs?|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$|(^|\/)test_[^/]*\.py$/;

/**
 * The plan's scenarios: rows of `| S<n> | Scenario | Steps in the app | Data | Expected |`, wherever they are.
 * `S<n>`, not a plain number, so plannedTier2 (numbered plan steps) never reads them, and they never hide a step. At most 12.
 */
export function planScenarios(plan: string): Scenario[] {
	const out = new Map<number, Scenario>();
	for (const line of plan.split(/\r?\n/)) {
		if (!line.trim().startsWith("|")) continue;
		const cells = line.trim().split("|").slice(1, -1).map((c) => c.trim());
		const n = Number(cells[0]?.match(/^\**S(\d{1,2})\**$/i)?.[1]);
		if (!n || cells.length < 5 || out.has(n)) continue;
		out.set(n, { n, name: cells[1], steps: cells[2], data: cells[3], expected: cells[4] });
	}
	return [...out.values()].slice(0, 12);
}

/**
 * Scenario checks on the added lines of the test files (`git diff -U0`, base to the reviewed commit):
 * every scenario needs a test named `scenario-<n>`, and no added line may skip, focus or todo a test.
 */
export function scenarioProblems(diff: string, scenarios: Scenario[]): string[] {
	const added = diffLines(diff).filter((l) => l.kind === "+");
	const text = added.map((l) => l.text).join("\n");
	// `scenario-2` in a test title, or `test_scenario_2` / `TestScenario2`-style names; never matches scenario-12 for 1.
	const missing = scenarios.filter((s) => !new RegExp(`scenario[-_]?${s.n}(?!\\d)`, "i").test(text)).map((s) => `S${s.n}`);
	const skips = [...new Set(added.filter((l) => WEAKENS_TESTS.test(l.text)).map((l) => l.file))];
	return [...(missing.length ? [`no scenario-<n> test for ${missing.join(", ")}`] : []), ...(skips.length ? [`a test is skipped, focused or todo in ${skips.join(", ")}`] : [])];
}

/** The planner skill ends with `Waiting for "go".`; in CI nobody approves the plan, so that line is dropped. */
export function ciPlan(plan: string): string {
	return plan.replace(/^\s*Waiting for "?go"?\.?\s*$/gim, "").trim();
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

/**
 * budgets.per_ticket_usd from product-pack.yml (never above crew's maximum), else the config's cap.
 * With `operatorCap` (--cost-cap): the lowest of it, the pack budget and `.crew.json` costCapUsd, each if set.
 */
export function ciCostCap(repo: string, fallback: number, operatorCap?: number): number {
	const v = Number(yamlValue(readPack(repo), "budgets", "per_ticket_usd"));
	const pack = Number.isFinite(v) && v > 0 ? Math.min(v, MAX_COST_CAP_USD) : undefined;
	if (operatorCap === undefined) return pack ?? fallback;
	const own = repoConfig(repo)?.costCapUsd;
	return Math.min(operatorCap, pack ?? Infinity, typeof own === "number" && own > 0 ? own : Infinity);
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
	return ciIssueTask(`${m[1]}/${m[2]}`, raw);
}

/** `--task-file`: `gh issue view --json number,title,body` output plus `repo`, fetched by an earlier step, so this job needs no token. */
export function readTaskFile(file: string): { issue: string; task: string } {
	const raw = JSON.parse(readFileSync(file, "utf8"));
	const issue = `${raw?.repo}#${raw?.number}`;
	if (!ISSUE_REF.test(issue) || typeof raw.title !== "string") throw new Error('--task-file must be JSON {"repo": "owner/repo", "number": N, "title": "...", "body": "..."}');
	return { issue, task: ciIssueTask(raw.repo, raw) };
}

function ciIssueTask(repo: string, raw: { number: number; title: string; body?: unknown; url?: string }): string {
	const issue: BoardIssue = {
		number: raw.number, title: raw.title, body: typeof raw.body === "string" ? raw.body : "",
		url: raw.url ?? `https://github.com/${repo}/issues/${raw.number}`, labels: [], blockers: [],
	};
	return issueTask(issue, false);
}

/**
 * A hand-off as `crew publish` may use it. In the publish job it comes from the agent job, which ran untrusted
 * code, so everything is checked; the branch must be `crew/<job>`, never the base or any other branch.
 */
export function checkHandoff(h: Partial<Handoff> | undefined): Handoff {
	if (!h || !SHA.test(h.baseSha ?? "") || !SHA.test(h.headSha ?? "") || h.baseSha === h.headSha) throw new Error("refusing hand-off: baseSha and headSha must be two different 40-hex commits");
	if (!/^crew\/[\w-]+$/.test(h.branch ?? "")) throw new Error(`refusing hand-off: branch must be crew/<job>, got ${h.branch}`);
	if (!/^[\w./-]+$/.test(h.base ?? "") || h.base!.startsWith("-") || h.base!.includes("..")) throw new Error(`refusing hand-off: bad base branch ${h.base}`);
	if (h.closes !== undefined && !ISSUE_REF.test(h.closes)) throw new Error(`refusing hand-off: closes must look like owner/repo#123, got ${h.closes}`);
	if (typeof h.jobId !== "string" || typeof h.title !== "string" || !h.title.trim() || typeof h.body !== "string") throw new Error("refusing hand-off: jobId, title and body must be strings");
	return { jobId: h.jobId, branch: h.branch!, base: h.base!, baseSha: h.baseSha!, headSha: h.headSha!, title: h.title, body: h.body, ...(h.closes ? { closes: h.closes } : {}) };
}

/** `ref -> sha` of the heads in a bundle file. */
async function bundleHeads(repo: string, bundle: string): Promise<Map<string, string>> {
	const lines = (await run("git", ["bundle", "list-heads", bundle], repo)).split("\n").filter(Boolean);
	return new Map(lines.map((l) => l.trim().split(/\s+/).reverse() as [string, string]));
}

/** The PR base in CI: the checked-out branch, else (detached checkout) the remote's default branch. */
async function ciBase(repo: string): Promise<string> {
	return (await run("git", ["branch", "--show-current"], repo)) || (await run("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], repo)).replace(/^origin\//, "");
}

/** Git and GitHub in CI: branch from the checked-out commit, plain `git push` (never spush), draft PRs to the checkout's branch. */
export class CiGitActions extends GitActions {
	base = "";

	async prepareBranch(repo: string, branch: string): Promise<void> {
		if (await run("git", ["status", "--porcelain"], repo)) throw new Error(`Working tree in ${repo} has uncommitted changes`);
		this.base = await ciBase(repo);
		await run("git", ["switch", "-c", branch], repo);
	}

	/** `--handoff`: the branch as `<dir>/fix.bundle` (base..branch, applies on baseSha) plus `<dir>/handoff.json`. Needs no token or network. */
	async handoff(repo: string, dir: string, h: Omit<Handoff, "base">): Promise<void> {
		// An empty base means a resumed job (base is not saved): refused here rather than a PR to nowhere.
		const full = checkHandoff({ ...h, base: this.base });
		mkdirSync(dir, { recursive: true });
		const bundle = join(dir, "fix.bundle");
		await run("git", ["bundle", "create", bundle, `refs/heads/${full.branch}`, `^${full.baseSha}`], repo);
		const heads = await bundleHeads(repo, bundle);
		if (heads.size !== 1 || heads.get(`refs/heads/${full.branch}`) !== full.headSha) throw new Error(`bundle does not hold ${full.branch} at ${full.headSha.slice(0, 7)}`);
		writeFileSync(join(dir, "handoff.json"), JSON.stringify(full, null, 2));
	}

	async push(repo: string, branch: string, sha: string): Promise<void> {
		if (!/^[0-9a-f]{40}$/.test(sha) || !/^[\w./-]+$/.test(branch)) throw new Error(`refusing to push ${sha} to ${branch}`);
		// The credentials configured in the checkout; the exact reviewed and tested commit.
		await run("git", ["push", "origin", `${sha}:refs/heads/${branch}`], repo);
	}

	async createPr(repo: string, branch: string, title: string, body: string): Promise<string> {
		const bodyFile = join(tmpdir(), `crew-pr-${Date.now()}.md`);
		writeFileSync(bodyFile, body);
		return run("gh", ["pr", "create", "--draft", "--base", this.base, "--head", branch, `--title=${title}`, "--body-file", bodyFile], repo); // `=`: a title starting with "-" stays a value
	}
}

/**
 * `crew run --ci ...`: runs the job to the end, writes `--result` JSON, prints one line, returns the exit code.
 * Any error becomes a "failed" result, so the caller always gets a result file.
 */
export async function ciMain(args: string[], makeCrew: () => Crew, getIssue = fetchIssue): Promise<number> {
	const resultFile = resultPath(args);
	let result: CiResult;
	let job: Job | undefined;
	try {
		const ci = parseCiArgs(args);
		const fromFile = ci.taskFile ? readTaskFile(ci.taskFile) : undefined;
		const issue = ci.issue ?? fromFile?.issue;
		const task = fromFile?.task ?? (ci.issue ? await getIssue(ci.issue) : ci.task!);
		job = await makeCrew().start(task, ci.repo, { ci: { ...(issue ? { issue } : {}), ...(ci.handoff ? { handoff: ci.handoff } : {}), ...(ci.costCap !== undefined ? { costCap: ci.costCap } : {}) } });
		result = ciResult(job);
	} catch (e) {
		result = failedResult(e instanceof Error ? e.message : String(e));
	}
	if (resultFile) writeFileSync(resultFile, JSON.stringify(result, null, 2));
	// The run log is kept after the artifacts are deleted: say what each step did, never what the model wrote.
	if (job) for (const line of ciStepSummary(job)) console.error(line);
	console.log(`crew ci: ${result.status}${result.prUrl ? ` ${result.prUrl}` : ""}${result.reason ? ` (${result.reason})` : ""}  $${result.costUsd.toFixed(2)}`);
	return ciExitCode(result.status);
}

/** `--result <file>`, read before anything else can fail, so even a usage error writes a result. */
function resultPath(args: string[]): string | undefined {
	const i = args.indexOf("--result");
	return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? resolve(args[i + 1]) : undefined;
}

/** `crew publish --handoff <dir> --repo <path> [--result <file>]` */
export function parsePublishArgs(args: string[], cwd = process.cwd()): { handoff: string; repo: string } {
	const handoff = optionValue(args, "--handoff");
	const repo = optionValue(args, "--repo");
	if (!handoff || !repo) throw new Error("usage: crew publish --handoff <dir> --repo <path> [--result <file>]");
	return { handoff: resolve(cwd, handoff), repo: resolve(cwd, repo) };
}

/**
 * The publish job: checks the agent job's hand-off against this checkout (base branch and commit, bundle,
 * head), then pushes exactly headSha to the crew branch and opens the draft PR. Runs no repo or agent code.
 */
export async function publishHandoff(repo: string, dir: string, actions = new CiGitActions()): Promise<{ branch: string; prUrl: string }> {
	const h = checkHandoff(JSON.parse(readFileSync(join(dir, "handoff.json"), "utf8")));
	const bundle = join(dir, "fix.bundle");
	const [base, head] = [await ciBase(repo), await actions.head(repo)];
	if (base !== h.base || head.sha !== h.baseSha) throw new Error(`refusing: the fix is based on ${h.base} at ${h.baseSha.slice(0, 7)}, this checkout is ${base} at ${head.sha.slice(0, 7)}`);
	await run("git", ["bundle", "verify", bundle], repo);
	const heads = await bundleHeads(repo, bundle);
	if (heads.size !== 1 || heads.get(`refs/heads/${h.branch}`) !== h.headSha) throw new Error(`refusing: the bundle does not hold just ${h.branch} at ${h.headSha.slice(0, 7)}`);
	await run("git", ["fetch", "--no-tags", bundle, `refs/heads/${h.branch}`], repo);
	if ((await run("git", ["rev-parse", "FETCH_HEAD"], repo)) !== h.headSha) throw new Error(`refusing: fetched ${h.branch} is not ${h.headSha.slice(0, 7)}`);
	if (!(await actions.isAncestor(repo, h.baseSha, h.headSha))) throw new Error(`refusing: ${h.headSha.slice(0, 7)} is not based on ${h.baseSha.slice(0, 7)}`);
	await actions.push(repo, h.branch, h.headSha);
	actions.base = h.base;
	const prUrl = (await actions.findPr(repo, h.branch)) ?? (await actions.createPr(repo, h.branch, h.title, h.body));
	return { branch: h.branch, prUrl };
}

/** Cost, tests and steps from the agent job's result file (if any), so the final result tells the whole story. */
function agentResult(file: string | undefined): Pick<CiResult, "costUsd" | "tests" | "steps"> {
	const empty = failedResult("");
	try {
		const r = JSON.parse(readFileSync(file!, "utf8"));
		return { costUsd: typeof r.costUsd === "number" ? r.costUsd : 0, tests: r.tests ?? empty.tests, steps: Array.isArray(r.steps) ? r.steps : [] };
	} catch {
		return { costUsd: 0, tests: empty.tests, steps: [] };
	}
}

/** `crew publish ...`: 0 with status pr_opened, else 1 with a failed result (tokens redacted). Updates `--result` in place. */
export async function publishMain(args: string[], actions = new CiGitActions()): Promise<number> {
	const resultFile = resultPath(args);
	const kept = agentResult(resultFile);
	let result: CiResult;
	try {
		const p = parsePublishArgs(args);
		const { branch, prUrl } = await publishHandoff(p.repo, p.handoff, actions);
		result = { status: "pr_opened", prUrl, branch, ...kept };
	} catch (e) {
		result = { status: "failed", reason: redact(e instanceof Error ? e.message : String(e)), ...kept };
	}
	if (resultFile) writeFileSync(resultFile, JSON.stringify(result, null, 2));
	console.log(`crew publish: ${result.status}${result.prUrl ? ` ${result.prUrl}` : ""}${result.reason ? ` (${result.reason})` : ""}`);
	return result.status === "pr_opened" ? 0 : 1;
}
