import { spawn } from "node:child_process";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SAFE_BRANCH } from "../actions.ts";
import { ISSUE_REF } from "../ci.ts";
import { capHandedOver } from "../budget.ts";
import { redact } from "../ci-pr-body.ts";
import { asksArgs, MAX_RESULT_CHARS } from "../flow-asks.ts";
import { alive, getJob, piCommand, type Profile, type RunRecord } from "./data.ts";
import { boardIssueCommand, listBusyKey, listCommand, listRecord, listRunEnded } from "./list-command.ts";
import { prCommand } from "./pr-command.ts";
import { benchCommand } from "./bench-command.ts";
import { chatCommand } from "./chat-command.ts";
import { approvalsArgs, costCapArgs, modelArgs, pickModeArgs, pickSkipsArgs } from "./run-args.ts";
import type { PickMode } from "../types.ts";
import type { CostCap } from "../config.ts";

/** Same shape as `newJobId` in store.ts. */
export const JOB_ID = /^j\d{12}[a-z0-9]{4}$/;
const RUN_ID = /^r[a-z0-9]{12,24}$/;
const ROLES = ["planner", "reproducer", "worker", "reviewer", "coach", "triager", "picker"];
const ACTIONS = ["run", "approve", "reject", "delete", "resume", "log", "board", "improve", "issues", "merge", "pr-ready", "fix-pr", "list", "bench", "chat"];
/** These start no agent, so a job's profile does not matter to them. */
const NO_AGENT = ["reject", "delete", "log", "issues"];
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

const defaultCli = () => fileURLToPath(new URL("../cli.ts", import.meta.url));

/** What must not run twice at once: a job, the board, or a new run in one repo (two would switch its branch under each other); and one chat in the whole panel (#265, ADR 0031: each answer may spend, and nothing reserves it). */
const busyKey = (r: Pick<RunRecord, "action" | "jobId" | "repo" | "issueNumber" | "pr" | "listRun" | "listDo">) => r.action === "bench" ? "bench" : r.action === "list" ? listBusyKey(r) : r.action === "chat" ? "chat" : r.jobId ?? (r.pr ? `pr:${r.repo}#${r.pr}` : r.action === "board" ? (r.issueNumber ? `board:${r.repo}#${r.issueNumber}` : `board:${r.repo}`) : r.action === "run" && r.repo ? `repo:${r.repo}` : undefined);

const KEEP_RUNS = 200;
const KEEP_DAYS = 30;

/** Starts crew CLI runs as detached processes and keeps a record and a log file for each. */
export class PanelRunner {
	readonly dir: string;
	private readonly cli: string;
	private readonly home: string;
	private readonly allowPlain: boolean;
	private readonly piRepo?: string;

	constructor(home: string, opts: { cli?: string; allowPlain?: boolean; piRepo?: string } = {}) {
		this.dir = join(home, "panel", "runs");
		this.home = home;
		this.cli = opts.cli ?? defaultCli();
		this.allowPlain = opts.allowPlain ?? false;
		this.piRepo = opts.piRepo;
		mkdirSync(this.dir, { recursive: true });
	}

	private recordFile = (id: string) => join(this.dir, `${id}.json`);
	private logFile = (id: string) => join(this.dir, `${id}.log`);

	private save(rec: RunRecord) {
		const tmp = `${this.recordFile(rec.id)}.tmp`;
		writeFileSync(tmp, JSON.stringify(rec, null, 2));
		renameSync(tmp, this.recordFile(rec.id));
	}

	get(id: string): RunRecord | undefined {
		if (!RUN_ID.test(id) || !existsSync(this.recordFile(id))) return undefined;
		try {
			return JSON.parse(readFileSync(this.recordFile(id), "utf8")) as RunRecord;
		} catch {
			return undefined;
		}
	}

	/** Is something still running for this key (a job id, or "board")? Every record whose process died is closed here, a cancel's too (#138). */
	private busy(key: string): boolean {
		let found = false;
		for (const f of this.records()) {
			if (f.endedAt) continue;
			if (!alive(f.pid, f.startedAt)) this.closeDead(f);
			else if ((busyKey(f) === key || (f.action === "chat" && f.jobId === key)) && !listRunEnded(this.home, f)) found = true; // a job's chat keeps the job busy too
		}
		return found;
	}

	private records(): RunRecord[] {
		return readdirSafe(this.dir).filter((f) => f.endsWith(".json")).map((f) => this.get(f.slice(0, -5))).filter((r): r is RunRecord => !!r);
	}

	/** A job keeps the profile it started with, so a request can neither change it nor drop the gate later. An unknown job counts as gated. */
	private profileFor(req: ActionRequest): Profile {
		const pinned = typeof req.jobId === "string" && JOB_ID.test(req.jobId) ? (getJob(this.home, req.jobId)?.profile ?? "crew") : undefined;
		if (pinned && req.profile !== undefined && req.profile !== pinned) throw new Error(`this job's profile is ${pinned}, and an action cannot change it`);
		const profile = pinned ?? req.profile ?? "crew";
		if (profile === "crew-plain" && !this.allowPlain && !NO_AGENT.includes(req.action)) throw new Error("crew-plain is off: start the panel with --allow-plain, on this machine only");
		return profile as Profile;
	}

	start(raw: ActionRequest): RunRecord {
		try { this.prune(); } catch { /* best effort: an old run left on disk changes nothing */ }
		const req = { ...raw, profile: this.profileFor(raw) };
		const c = buildCommand(req);
		// A new cap crew only hands over (#113): --cap-only, so the CLI saves it and never runs the job, whatever happens to the lock meanwhile.
		const handOver = req.action === "resume" && (req.costCap !== undefined || req.pickMode !== undefined) && capHandedOver(c.jobId ? getJob(this.home, c.jobId) : undefined);
		if (req.action === "improve" && this.piRepo) c.args.push("--pi", this.piRepo);
		else if (handOver) c.args.push("--cap-only");
		const mayOverlap = req.action === "log" || (req.action === "board" && req.dryRun) || handOver; // read only, or a cap that is only handed over
		const started = req.action === "list" ? listRecord(req) : req.action === "run" ? { repo: resolve(req.repo as string), ...(req.issue !== undefined ? { issue: req.issue.trim() } : { task: (req.task as string).trim() }) } : req.issueNumber !== undefined ? { repo: resolve(req.repo as string), issueNumber: req.issueNumber } : req.pr !== undefined ? { repo: resolve(req.repo as string), pr: req.pr } : req.action === "board" || (req.action === "chat" && req.repo !== undefined) ? { repo: resolve(req.repo as string) } : {};
		const key = busyKey({ action: req.action, jobId: c.jobId, ...started });
		if (!mayOverlap && key === "chat" && this.busy("chat")) throw new Error("busy: a chat is already answering, try again when it ends");
		if (!mayOverlap && key && key !== "chat" && this.busy(key)) throw new Error(`busy: another action is running for ${key}`);
		if (!mayOverlap && req.action === "chat" && c.jobId && this.busy(c.jobId)) throw new Error(`busy: another action is running for ${c.jobId}`);
		if (!mayOverlap && c.jobId && getJob(this.home, c.jobId)?.liveRun) throw new Error(`busy: another action is running for ${c.jobId}`); // a `run` or `board` record has no job id, so busy() cannot see that it drives this job
		const id = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.padEnd(13, "0");
		const rec: RunRecord = { id, action: req.action, profile: c.profile, argv: c.args, jobId: c.jobId, ...started, startedAt: new Date().toISOString() };
		const fd = openSync(this.logFile(id), "a", 0o600);
		try {
			const child = spawn(process.execPath, [this.cli, ...c.args], {
				cwd: c.cwd ?? this.home,
				env: { ...process.env, ...c.env, CREW_HOME: this.home, CREW_PANEL_RUN: "1" }, // the panel waits for auto merges itself (#116)
				stdio: ["ignore", fd, fd],
				detached: true,
				shell: false,
				windowsHide: true,
			});
			rec.pid = child.pid;
			this.save(rec);
			child.on("exit", (code) => this.save({ ...rec, endedAt: new Date().toISOString(), exitCode: code }));
			child.on("error", (e) => {
				writeFileSync(this.logFile(id), `could not start: ${e.message}\n`, { flag: "a" });
				this.save({ ...rec, endedAt: new Date().toISOString(), exitCode: null });
			});
			child.unref();
		} finally {
			closeSync(fd);
		}
		return rec;
	}

	/** A run whose process died while the panel was down is closed here, as `busy` does, so Logs does not call it running (#50). */
	list(): RunRecord[] {
		return this.records()
			.map((f) => (f.endedAt || alive(f.pid, f.startedAt) ? f : this.closeDead(f)))
			.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
	}

	private closeDead(f: RunRecord): RunRecord {
		const closed = { ...f, endedAt: new Date().toISOString(), exitCode: f.exitCode ?? null };
		try {
			this.save(closed);
		} catch {
			// a runs folder that cannot be written: the list still says it ended
		}
		return closed;
	}

	/** The run's output with secrets hidden; only the last `maxBytes` are returned. */
	readLog(id: string, maxBytes = 200_000): string {
		if (!RUN_ID.test(id)) throw new Error("invalid run id");
		if (!existsSync(this.logFile(id))) return "";
		// Only the tail is read: a long run's log can be large (#45).
		const fd = openSync(this.logFile(id), "r");
		try {
			// 4 KB more than shown, redacted first: a secret cut by the window's start would lose the prefix redact looks for.
			const size = fstatSync(fd).size;
			const buf = Buffer.alloc(Math.min(size, maxBytes + 4096));
			const n = readSync(fd, buf, 0, buf.length, size - buf.length);
			return redact(buf.toString("utf8", 0, n)).slice(-maxBytes);
		} finally {
			closeSync(fd);
		}
	}

	/**
	 * Finished runs beyond the newest KEEP_RUNS, or older than KEEP_DAYS, go: nothing else removes them, and every busy
	 * check and run list reads them all (#45). A run still going is never removed.
	 */
	prune(now = Date.now()): void {
		const done = this.records().filter((f) => f.endedAt).sort((a, b) => String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? "")));
		for (const [i, f] of done.entries()) {
			// A date that does not parse is kept: NaN is never old.
			if (i < KEEP_RUNS && !(now - Date.parse(f.startedAt) >= KEEP_DAYS * 86_400_000)) continue;
			try {
				// The log first: if it cannot go, the record stays, and the next prune tries again.
				for (const file of [this.logFile(f.id), this.recordFile(f.id)]) rmSync(file, { force: true });
			} catch {
				// a locked file (Windows): the next run start tries again
			}
		}
	}
}

function readdirSafe(dir: string): string[] {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
}
