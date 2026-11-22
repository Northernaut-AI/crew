import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { GitActions, gitIn, run, SAFE_BRANCH, scrubbedEnv, withBodyFile } from "./actions.ts";
import { pinConfig } from "./git-guard.ts";
import { type BoardIssue, GhBoard, issueTask } from "./board.ts";
import { refuseNewJob } from "./budget.ts";
import { redact } from "./ci-pr-body.ts";
import { checkCostCapValue, type CostCap, parseModelArgs, type RoleModels, TEST_TIMEOUT_MS, UNLIMITED } from "./config.ts";
import { killOrphans, killTree, withoutGitLogin } from "./engine.ts";
import type { Crew } from "./flow.ts";
import type { Handoff, Job, TestRunner } from "./types.ts";

// Moved out to keep this file short; re-exported so every import from "./ci.ts" keeps working.
export * from "./ci-checks.ts";
export * from "./ci-pack.ts";
export * from "./ci-pr-body.ts";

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
	/** `--cost-cap <usd or unlimited>`: the operator's budget for this job; the repo may only lower it. */
	costCap?: CostCap;
	/** `--confirm-pr`: wait for a human before pushing. */
	confirmPr?: boolean;
	/** `--run-hooks`: crew's commits run the repo's hooks. */
	runHooks?: boolean;
	/** `--file-issues`: pushing files what the steps reported. */
	fileIssues?: boolean;
	/** `--model`: this job's models. */
	models?: RoleModels;
}

export const ISSUE_REF = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;
const SHA = /^[0-9a-f]{40}$/;

export function optionValue(args: string[], opt: string): string | undefined {
	const i = args.indexOf(opt);
	if (i < 0) return undefined;
	const v = args[i + 1];
	if (!v || v.startsWith("--")) throw new Error(`${opt} needs a value`);
	return v;
}

/** `--cost-cap <usd or unlimited>` (#396): the exact word, or a number in range; undefined when not given. */
export function parseCostCap(text: string | undefined): CostCap | undefined {
	if (text === undefined) return undefined;
	return checkCostCapValue(text === UNLIMITED ? UNLIMITED : Number(text), "--cost-cap", text);
}

/** `crew run --ci (--issue <owner/repo#N> | --task-file <file> | "<task>") [--handoff <dir>] [--cost-cap <usd or unlimited>] [--confirm-pr] [--run-hooks] [--file-issues] [--model <role>=<model>] [--repo <path>] [--result <file>]` */
export function parseCiArgs(args: string[], cwd = process.cwd()): CiArgs {
	const valueOf = (opt: string) => optionValue(args, opt);
	if (args.includes("--no-issues")) throw new Error("--no-issues is for local jobs; a CI job files issues only with --file-issues");
	for (const [f, why] of [["--engine", "a CI job runs on pi"], ["--pick-mode", "the model picker never runs in a CI job"], ["--pick-skips", "the model picker never runs in a CI job"], ["--no-pick-skips", "the model picker never runs in a CI job"]]) if (args.includes(f)) throw new Error(`${f} is for local jobs; ${why}`);
	for (const f of ["--auto-approve", "--no-auto-approve", "--skip-plan-approval", "--no-skip-plan-approval", "--skip-push-approval", "--no-skip-push-approval", "--skip-merge-approval", "--no-skip-merge-approval"]) if (args.includes(f)) throw new Error(`${f} is for local jobs; a CI job asks for a person only with --confirm-pr`);
	const models = parseModelArgs(args);
	const issue = valueOf("--issue");
	const taskFile = valueOf("--task-file");
	const result = valueOf("--result");
	const handoff = valueOf("--handoff");
	const costCap = parseCostCap(valueOf("--cost-cap"));
	const task = positionalCi(args).join(" ").trim();
	if (issue && !ISSUE_REF.test(issue)) throw new Error(`--issue must look like owner/repo#123, got ${issue}`);
	if ([issue, taskFile, task].filter(Boolean).length !== 1) {
		throw new Error('usage: crew run --ci (--issue <owner/repo#N> | --task-file <file> | "<task>") [--handoff <dir>] [--cost-cap <usd or unlimited>] [--confirm-pr] [--run-hooks] [--file-issues] [--model <role>=<model>] [--repo <path>] [--result <file>]');
	}
	return {
		repo: resolve(valueOf("--repo") ?? cwd), ...(issue ? { issue } : {}), ...(taskFile ? { taskFile: resolve(taskFile) } : {}), ...(task ? { task } : {}),
		...(result ? { result: resolve(result) } : {}), ...(handoff ? { handoff: resolve(handoff) } : {}), ...(costCap !== undefined ? { costCap } : {}),
		...(args.includes("--confirm-pr") ? { confirmPr: true } : {}), ...(args.includes("--run-hooks") ? { runHooks: true } : {}), ...(args.includes("--file-issues") ? { fileIssues: true } : {}), ...(models ? { models } : {}),
	};
}

/** The task words. Any other `--` word is refused (#393): the value of an option crew does not know would join the task. */
function positionalCi(args: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i++) {
		if (["--repo", "--issue", "--task-file", "--result", "--handoff", "--cost-cap", "--model"].includes(args[i])) i++;
		else if (!args[i].startsWith("--")) out.push(args[i]);
		else if (!["--ci", "--confirm-pr", "--run-hooks", "--file-issues"].includes(args[i])) throw new Error(`unknown option ${args[i]} for crew run --ci (see crew help)`);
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
	/** The job's cap, a number or "unlimited" (#396). A push is not stopped by it, so `pr_opened` or `ready` can have `costUsd` above it. Absent if no job started. */
	costCap?: CostCap;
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
		costCap: job.costCap,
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

/** Dropped from Pi's environment in CI: crew alone pushes and opens the PR. */
export const CI_DROP_ENV = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];

export { scrubbedEnv };

const TEST_OUTPUT_CHARS = 4000;

/**
 * Runs the repo's test command as its own CI would: through the platform shell (sh; cmd.exe on Windows).
 * Output goes to crew's stderr (the job log), never into the result. A timeout is an error, not a failing test.
 */
export const shellTestRunner: TestRunner = (repo, command) =>
	new Promise((resolve, reject) => {
		const started = Date.now() - 1000;
		const child = spawn(command, {
			cwd: repo, shell: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
			// CI=1: runners that watch for changes outside CI (react-scripts, jest/vitest --watch) exit after one run.
			detached: process.platform !== "win32", env: { ...withoutGitLogin(scrubbedEnv()), CI: "1" }, // worker code on the host: no git login of yours (review I5)
		});
		// Shown as it runs. The end is kept: a local job hands it to the worker.
		let output = "";
		const keep = (d: Buffer) => {
			process.stderr.write(d);
			output = (output + d).slice(-TEST_OUTPUT_CHARS);
		};
		child.stdout.on("data", keep);
		child.stderr.on("data", keep);
		const timer = setTimeout(() => {
			killTree(child.pid);
			reject(new Error(`test command timed out after ${TEST_TIMEOUT_MS / 60_000} min: ${command}`));
		}, TEST_TIMEOUT_MS);
		child.on("error", (e) => {
			clearTimeout(timer);
			reject(e);
		});
		const finish = (code: number | null) => {
			clearTimeout(timer);
			resolve({ exitCode: code ?? 1, output });
		};
		let closed = false;
		child.on("close", (code) => {
			closed = true;
			finish(code);
		});
		// A server the tests left running holds the pipes open, so "close" may never come. It holds its port too: stop the whole process tree.
		// Only when "close" never came: after it, the pid may already belong to another process (Windows reuses them).
		child.on("exit", (code) => setTimeout(() => {
			if (!closed) killOrphans(child.pid, started);
			finish(code);
		}, 2000));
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

/** Git and GitHub in CI: branch from the checked-out commit, plain `git push`, draft PRs to the checkout's branch. */
export class CiGitActions extends GitActions {
	base = "";

	async prepareBranch(repo: string, branch: string): Promise<void> {
		if (await run("git", ["status", "--porcelain", "--ignore-submodules=dirty"], repo)) throw new Error(`Working tree in ${repo} has uncommitted changes`);
		await pinConfig(gitIn, repo); // #80
		this.base = await ciBase(repo);
		await run("git", ["switch", "-c", branch], repo);
	}

	/** `--handoff`: the branch as `<dir>/fix.bundle` (base..branch, applies on baseSha) plus `<dir>/handoff.json`. Needs no token or network. */
	async handoff(repo: string, dir: string, h: Omit<Handoff, "base">): Promise<void> {
		// An empty base means a resumed job from before crew saved it (job.prBase): refused here rather than a PR to nowhere.
		const full = checkHandoff({ ...h, base: this.base });
		mkdirSync(dir, { recursive: true });
		const bundle = join(dir, "fix.bundle");
		await run("git", ["bundle", "create", bundle, `refs/heads/${full.branch}`, `^${full.baseSha}`], repo);
		const heads = await bundleHeads(repo, bundle);
		if (heads.size !== 1 || heads.get(`refs/heads/${full.branch}`) !== full.headSha) throw new Error(`bundle does not hold ${full.branch} at ${full.headSha.slice(0, 7)}`);
		writeFileSync(join(dir, "handoff.json"), JSON.stringify(full, null, 2));
	}

	async createPr(repo: string, branch: string, title: string, body: string, base = this.base): Promise<string> {
		if (!SAFE_BRANCH.test(base)) throw new Error(`refusing to open a PR into "${base}"`);
		// `=`: a title starting with "-" stays a value.
		return withBodyFile(body, (bodyFile) => run("gh", ["pr", "create", "--draft", "--base", base, "--head", branch, `--title=${title}`, "--body-file", bodyFile], repo));
	}
}

/**
 * `crew run --ci ...`: runs the job to the end, writes `--result` JSON, prints one line, returns the exit code.
 * Any error becomes a "failed" result, so the caller always gets a result file.
 */
/** Takes the issue for the logged-in user. A warning if it cannot: the job does not depend on it. */
async function assignIssue(repo: string, ref: string): Promise<boolean> {
	const m = /^(.+)#(\d+)$/.exec(ref)!;
	return new GhBoard().assign(repo, Number(m[2]), m[1]).catch((e) => {
		console.error(`crew ci: ${ref} not assigned to you (${e.message})`);
		return false;
	});
}

/** `assign` is skipped when a test gives its own `getIssue`: real gh calls must not run on a made-up issue. */
export async function ciMain(args: string[], makeCrew: () => Crew | Promise<Crew>, getIssue = fetchIssue, assign = getIssue === fetchIssue ? assignIssue : async () => false): Promise<number> {
	const resultFile = resultPath(args);
	let result: CiResult;
	let job: Job | undefined;
	try {
		const ci = parseCiArgs(args);
		const fromFile = ci.taskFile ? readTaskFile(ci.taskFile) : undefined;
		const issue = ci.issue ?? fromFile?.issue;
		const task = fromFile?.task ?? (ci.issue ? await getIssue(ci.issue) : ci.task!);
		const crew = await makeCrew();
		refuseNewJob(crew.store); // crew's spending cap (#112): before the issue is assigned
		// Not in a hand-off: that job has no token, by design.
		const assignedByCrew = ci.issue && !ci.handoff ? await assign(ci.repo, ci.issue) : false;
		job = await crew.start(task, ci.repo, {
			...(assignedByCrew ? { assignedByCrew: true } : {}),
			...(ci.models ? { models: ci.models } : {}),
			ci: { ...(issue ? { issue } : {}), ...(ci.handoff ? { handoff: ci.handoff } : {}), ...(ci.costCap !== undefined ? { costCap: ci.costCap } : {}), ...(ci.confirmPr ? { confirmPr: true } : {}), ...(ci.runHooks ? { runHooks: true } : {}), ...(ci.fileIssues ? { fileIssues: true } : {}) },
		});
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
	// Before the push: an open PR into another base would already hold the commits after it (#40).
	const open = await actions.findPr(repo, h.branch, h.base);
	await actions.push(repo, h.branch, h.headSha);
	actions.base = h.base;
	const prUrl = open ?? (await actions.createPr(repo, h.branch, h.title, h.body));
	return { branch: h.branch, prUrl };
}

/** Cost, tests and steps from the agent job's result file (if any), so the final result tells the whole story. */
function agentResult(file: string | undefined): Pick<CiResult, "costUsd" | "costCap" | "tests" | "steps"> {
	const empty = failedResult("");
	try {
		const r = JSON.parse(readFileSync(file!, "utf8"));
		return { costUsd: typeof r.costUsd === "number" ? r.costUsd : 0, ...(typeof r.costCap === "number" || r.costCap === UNLIMITED ? { costCap: r.costCap } : {}), tests: r.tests ?? empty.tests, steps: Array.isArray(r.steps) ? r.steps : [] };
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
