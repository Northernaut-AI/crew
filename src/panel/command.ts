// What the panel lets a request become: the checks of every field, and the argv of each action. Moved from runner.ts for its size limit.
import { isAbsolute, join, resolve } from "node:path";
import { SAFE_BRANCH } from "../actions.ts";
import { ISSUE_REF } from "../ci.ts";
import { asksArgs, MAX_RESULT_CHARS } from "../flow-asks.ts";
import { piCommand, type Profile } from "./data.ts";
import { boardIssueCommand, listCommand } from "./list-command.ts";
import { prCommand } from "./pr-command.ts";
import { benchCommand } from "./bench-command.ts";
import { chatCommand } from "./chat-command.ts";
import { approvalsArgs, costCapArgs, modelArgs, pickModeArgs, pickSkipsArgs } from "./run-args.ts";
import type { PickMode } from "../types.ts";
import type { CostCap } from "../config.ts";

/** Same shape as `newJobId` in store.ts. */
export const JOB_ID = /^j\d{12}[a-z0-9]{4}$/;
const ROLES = ["planner", "reproducer", "worker", "reviewer", "coach", "triager", "picker"];
const ACTIONS = ["run", "approve", "reject", "delete", "resume", "log", "board", "improve", "issues", "merge", "pr-ready", "fix-pr", "list", "bench", "chat"];
/** These start no agent, so a job's profile does not matter to them. */
export const NO_AGENT = ["reject", "delete", "log", "issues"];
const FIELDS = ["action", "profile", "jobId", "task", "repo", "reason", "base", "role", "max", "dryRun", "ci", "confirmPr", "runHooks", "noIssues", "fileIssues", "autoApprove", "skipPlanApproval", "skipPushApproval", "skipPlan", "skipReview", "skipMergeApproval", "approvals", "models", "issue", "costCap", "issueNumber", "pr", "sha", "method", "reviews", "conflicts", "issues", "listRun", "listDo", "seen", "asks", "result", "post", "once", "engine", "jobs", "message", "pickMode", "pickSkips"];

export interface ActionRequest {
	action: string;
	profile: Profile | string;
	jobId?: string;
	task?: string;
	repo?: string;
	reason?: string;
	/** approve: the branch the PR targets. */
	base?: string;
	role?: string;
	max?: number | string;
	dryRun?: boolean;
	/** run: start `crew run --ci` (no approvals unless confirmPr, pushes and opens a draft PR). */
	ci?: boolean;
	/** run with ci: wait for a human before pushing. */
	confirmPr?: boolean;
	/** run with ci: repo hooks run on crew's commits. */
	runHooks?: boolean;
	/** run, not with ci: pushing files no issues. */
	noIssues?: boolean;
	/** run: pushing files what the steps reported. */
	fileIssues?: boolean;
	/** run, not with ci: true or false beats the global setting; absent follows it. */
	autoApprove?: boolean;
	/** run, not with ci: same, for the plan approval alone. Beats autoApprove. */
	skipPlanApproval?: boolean;
	/** run, not with ci: same, for the push approval alone. Beats autoApprove. */
	skipPushApproval?: boolean;
	skipPlan?: boolean; skipReview?: boolean; // run, not with ci, and board with issueNumber: no planner step, no reviewer step (ADR 0045); refused with crew-plain, like an approval skip
	skipMergeApproval?: boolean; // run, not with ci or crew-plain: crew merges this job's PR through auto merge's checks (#267, ADR 0028)
	approvals?: string; // run, not with ci or crew-plain: ask or list for this job, over the settings (#273, ADR 0029)
	/** run: this job's models, by role. */
	models?: Record<string, string>;
	/** run, not with ci: this job's agent engine (#195): pi or claude. */
	engine?: string;
	/** run with ci: the GitHub issue (owner/repo#N) to work on, in place of a task. */
	issue?: string;
	/** board: start a job for this one issue; skipPlanApproval and skipPushApproval then apply to that job alone (#123). */
	issueNumber?: number;
	/** merge, pr-ready, fix-pr: the pull request. */
	pr?: number;
	/** merge: the commit the human saw. */
	sha?: string;
	/** merge: squash, merge or rebase. */
	method?: string;
	/** fix-pr: fix the PR's open review comments (#132), or (`conflicts`) merge its base in and resolve the conflicts (#94), not its failing checks. */
	reviews?: boolean; conflicts?: boolean;
	/** bench (#228): the jobs to replay, as the Run benchmark sheet showed them. */
	jobs?: string[];
	/** chat (#265): the question, for a thread's chat (`jobId`) or a folder's (`repo`). */
	message?: string;
	/** run: this job's budget. resume: the job's new cost cap (#113), also while it runs or waits. A number, or "unlimited" (#396). */
	costCap?: CostCap;
	/** #381: run, board, a new list run: each job's pick mode (absent: Settings). resume: the job's new mode, also while it runs or waits. */ pickMode?: PickMode; /** ADR 0046: run, board, a new list run: the model picker decides each job's plan and review skips. */ pickSkips?: boolean;
	/** list (#96): a new run of these issues in this order, or what to do with run `listRun` (`listDo`, default resume). */
	issues?: number[]; listRun?: string; listDo?: "resume" | "skip" | "cancel" | "dismiss"; /** list, and board with issueNumber and a skip (#123). */ seen?: Record<string, string>; /** approve or reject (#101): the hash of the refused commands the page showed, or none; approve: what the person did or found. */ asks?: string; result?: string; /** approve of a board proposal (#137): post the comment the sheet showed. */ post?: boolean; /** approve of a parked job: grant for this job only, no precedent (#180). */ once?: boolean;
}

export interface Command {
	args: string[];
	env: Record<string, string>;
	profile: Profile;
	jobId?: string;
	cwd?: string;
}

function text(v: unknown, name: string, max: number): string {
	if (typeof v !== "string" || !v.trim()) throw new Error(`${name} is required`);
	if (v.length > max) throw new Error(`${name} is too long`);
	if (v.includes("\0")) throw new Error(`${name} has an invalid character`);
	// A value starting with "-" could be read as an option by the CLI.
	if (v.trimStart().startsWith("-")) throw new Error(`${name} may not start with "-"`);
	return v.trim();
}

function jobId(v: unknown): string {
	if (typeof v !== "string" || !JOB_ID.test(v)) throw new Error("invalid job id");
	return v;
}

function baseBranch(v: unknown): string {
	const b = text(v, "base", 200);
	if (!SAFE_BRANCH.test(b)) throw new Error("base is not a valid branch name");
	return b;
}

export function repoPath(v: unknown): string {
	const p = text(v, "repo", 500);
	// A UNC path would make the machine reach out to another host.
	if (!isAbsolute(p) || /^[\\/]{2}/.test(p) || p.split(/[\\/]/).includes("..")) throw new Error("repo must be an absolute local path without ..");
	return p;
}

function flag(v: unknown, name: string): boolean {
	if (v !== undefined && typeof v !== "boolean") throw new Error(`${name} must be true or false`);
	return v === true;
}

/** Turns a request into the exact argv for the CLI. Throws on anything outside the allowlist. */
export function buildCommand(r: ActionRequest): Command {
	const unknown = Object.keys(r).filter((k) => !FIELDS.includes(k));
	if (unknown.length) throw new Error(`unknown field: ${unknown.join(", ")}`);
	if (r.profile !== "crew" && r.profile !== "crew-plain") throw new Error("profile must be crew or crew-plain");
	if (!ACTIONS.includes(r.action)) throw new Error(`action not allowed: ${r.action}`);
	const profile: Profile = r.profile;
	// crew = what the CLI runs by default, and the gate comes with the northernaut-pi package. crew-plain = pi with no package at all.
	if (profile === "crew-plain" && (r.action === "board" || r.action === "list")) throw new Error("the board reads issues that other people write, so it needs the permission gate");
	for (const k of ["issues", "listRun", "listDo", "seen"] as const) if (r[k] !== undefined && r.action !== "list" && !(k === "seen" && r.action === "board" && r.issueNumber !== undefined)) throw new Error(`${k} is only allowed for list${k === "seen" ? ", and for board with issueNumber" : ""}`);
	if (r.jobs !== undefined && r.action !== "bench") throw new Error("jobs is only allowed for bench");
	if (r.message !== undefined && r.action !== "chat") throw new Error("message is only allowed for chat");
	if (profile === "crew-plain" && r.action === "bench") throw new Error("a bench replays jobs with today's agents, so it needs the permission gate");
	if (profile === "crew-plain" && r.issue !== undefined) throw new Error("a GitHub issue is text that other people write, so it needs the permission gate");
	const env: Record<string, string> = profile === "crew-plain" ? { CREW_PI: piCommand("pi"), CREW_PI_NO_EXTENSIONS: "1" } : { CREW_PI: process.env.CREW_PI ?? piCommand("pi"), CREW_PI_NO_EXTENSIONS: "" };
	for (const k of ["ci", "confirmPr", "runHooks", "noIssues", "fileIssues", "autoApprove", "skipMergeApproval", "approvals", "models", "issue", "engine"] as const) if (r[k] !== undefined && r.action !== "run") throw new Error(`${k} is only allowed for run`);
	for (const k of ["skipPlanApproval", "skipPushApproval", "skipPlan", "skipReview"] as const) if (r[k] !== undefined && r.action !== "run" && !(r.action === "board" && r.issueNumber !== undefined)) throw new Error(`${k} is only allowed for run, and for board with issueNumber (one issue you picked, #123)`);
	if (r.costCap !== undefined && r.action !== "resume" && r.action !== "run") throw new Error("costCap is only allowed for run and resume");
	if (r.pickMode !== undefined && !["run", "resume", "board", "list"].includes(r.action)) throw new Error("pickMode is only allowed for run, resume, board and list");
	if (r.pickSkips !== undefined && !["run", "board", "list"].includes(r.action)) throw new Error("pickSkips is only allowed for run, board and list");
	const onPr = r.action === "merge" || r.action === "pr-ready" || r.action === "fix-pr";
	if (onPr && r.action !== "fix-pr" && profile === "crew-plain") throw new Error("a merge starts no agent, so crew-plain does not apply to it");
	if (profile === "crew-plain" && r.action === "fix-pr") throw new Error("a failing check's log, a review and a PR's conflicting files are text that other people or code write, so fix-pr needs the permission gate");
	if (r.pr !== undefined && !onPr) throw new Error("pr is only allowed for merge, pr-ready and fix-pr");
	if (r.sha !== undefined && r.action !== "merge" && r.action !== "fix-pr") throw new Error("sha is only allowed for merge and fix-pr");
	if (r.method !== undefined && r.action !== "merge") throw new Error("method is only allowed for merge");
	for (const k of ["reviews", "conflicts"] as const) if (r[k] !== undefined && r.action !== "fix-pr") throw new Error(`${k} is only allowed for fix-pr`);
	if (r.base !== undefined && r.action !== "approve" && r.action !== "run") throw new Error("base is only allowed for approve and run");
	if (r.asks !== undefined && r.action !== "approve" && r.action !== "reject") throw new Error("asks is only allowed for approve and reject");
	for (const k of ["result", "post", "once"] as const) if (r[k] !== undefined && r.action !== "approve") throw new Error(`${k} is only allowed for approve`);
	if (r.issueNumber !== undefined) {
		if (r.action !== "board") throw new Error("issueNumber is only allowed for board");
		if (typeof r.issueNumber !== "number" || !Number.isInteger(r.issueNumber) || r.issueNumber < 1) throw new Error("issueNumber must be a whole number above 0");
		if (r.dryRun) throw new Error("issueNumber starts one job, so a dry run does not apply");
	}
	const cmd = (args: string[], id?: string, cwd?: string): Command => ({ args, env, profile, jobId: id, cwd });
	switch (r.action) {
		case "run": {
			const [ci, confirmPr, runHooks, noIssues, fileIssues] = [flag(r.ci, "ci"), flag(r.confirmPr, "confirmPr"), flag(r.runHooks, "runHooks"), flag(r.noIssues, "noIssues"), flag(r.fileIssues, "fileIssues")];
			if (confirmPr && !ci) throw new Error("confirmPr needs ci");
			if (runHooks && !ci) throw new Error("runHooks needs ci");
			if (noIssues && fileIssues) throw new Error("choose one of noIssues and fileIssues");
			if (noIssues && ci) throw new Error("noIssues is for local jobs; a CI job files only with fileIssues");
			const SKIP_FLAGS = { autoApprove: "auto-approve", skipPlanApproval: "skip-plan-approval", skipPushApproval: "skip-push-approval", skipMergeApproval: "skip-merge-approval", skipPlan: "skip-plan", skipReview: "skip-review" } as const;
			const skipArgs: string[] = [];
			for (const [k, cliName] of Object.entries(SKIP_FLAGS) as [keyof typeof SKIP_FLAGS, string][]) {
				if (r[k] === undefined) continue;
				const on = flag(r[k], k);
				if (ci) throw new Error(`${k} is for local jobs; a CI job asks for a person only with confirmPr`);
				if (on && profile === "crew-plain") throw new Error("skipping an approval or a step needs the permission gate: a job with neither has nothing to stop it");
				skipArgs.push(`--${on ? "" : "no-"}${cliName}`);
			}
			if (r.issue !== undefined && (!ci || r.task !== undefined)) throw new Error("issue needs ci and no task");
			const issue = r.issue === undefined ? undefined : text(r.issue, "issue", 200);
			if (issue !== undefined && !ISSUE_REF.test(issue)) throw new Error("issue must look like owner/repo#123");
			const repo = repoPath(r.repo);
			const source = issue !== undefined ? ["--issue", issue] : [text(r.task, "task", 4000)];
			if (r.base !== undefined && ci) throw new Error("base is for local jobs; a CI job starts from its checkout");
			if (r.engine !== undefined && (ci || (r.engine !== "pi" && r.engine !== "claude") || (r.engine === "claude" && profile === "crew-plain"))) throw new Error(ci ? "engine is for local jobs; a CI job runs on pi" : r.engine === "claude" ? "the Claude Code engine always runs crew's permission gate, so it does not run with crew-plain" : "engine must be pi or claude");
			const startBase = r.base === undefined ? [] : ["--base", baseBranch(r.base)]; // the branch the job starts from (#41)
			return cmd(["run", ...(ci ? ["--ci"] : []), ...source, "--repo", repo, ...startBase, ...(confirmPr ? ["--confirm-pr"] : []), ...(runHooks ? ["--run-hooks"] : []), ...(noIssues ? ["--no-issues"] : []), ...(fileIssues ? ["--file-issues"] : []), ...skipArgs, ...approvalsArgs(r.approvals, ci, profile), ...(r.engine ? ["--engine", r.engine] : []), ...modelArgs(r.models), ...costCapArgs(r.costCap), ...pickModeArgs(r.pickMode, ci), ...pickSkipsArgs(r.pickSkips, ci, profile)], undefined, undefined);
		}
		case "merge":
		case "pr-ready":
		case "fix-pr":
			return cmd(prCommand(r, repoPath(r.repo)));
		case "list": return cmd(listCommand(r, repoPath));
		case "bench": return cmd(benchCommand(r, jobId));
		case "chat": return cmd(chatCommand(r, jobId, repoPath), r.jobId === undefined ? undefined : jobId(r.jobId));
		case "issues": {
			const id = jobId(r.jobId);
			return cmd(["issues", id, "--file"], id);
		}
		case "approve":
			return cmd(["approve", jobId(r.jobId), ...(r.base === undefined ? [] : ["--base", baseBranch(r.base)]), ...asksArgs(r.asks), ...(r.result === undefined ? [] : ["--result", text(r.result, "result", MAX_RESULT_CHARS)]), ...(flag(r.post, "post") ? ["--post"] : []), ...(flag(r.once, "once") ? ["--once"] : [])], jobId(r.jobId));
		case "resume": {
			const id = jobId(r.jobId);
			return cmd(["resume", id, ...costCapArgs(r.costCap), ...pickModeArgs(r.pickMode)], id);
		}
		case "reject": // flags first, then `--`: the reason is a reason, whatever it says
			return cmd(["reject", jobId(r.jobId), ...asksArgs(r.asks), ...(r.reason ? ["--", text(r.reason, "reason", 500)] : [])], jobId(r.jobId));
		case "delete": {
			const id = jobId(r.jobId);
			return cmd(["delete", id], id);
		}
		case "log": {
			const id = jobId(r.jobId);
			if (r.role === undefined || r.role === "") return cmd(["log", id], id);
			if (!ROLES.includes(r.role)) throw new Error("invalid role");
			return cmd(["log", id, r.role], id);
		}
		case "improve": {
			const id = jobId(r.jobId);
			return cmd(["improve", id], id);
		}
		default: {
			const repo = repoPath(r.repo);
			if (r.issueNumber !== undefined) return cmd(boardIssueCommand(r, repo));
			const max = r.max === undefined ? 2 : r.max;
			if (typeof max !== "number" || !Number.isInteger(max) || max < 1 || max > 4) throw new Error("max must be 1-4");
			return cmd(["board", "--repo", repo, "--max", String(max), ...(r.dryRun ? ["--dry-run"] : []), ...pickModeArgs(r.pickMode), ...pickSkipsArgs(r.pickSkips, false, profile)]);
		}
	}
}
