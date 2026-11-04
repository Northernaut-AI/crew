import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SAFE_BRANCH } from "../actions.ts";
import { ISSUE_REF } from "../ci.ts";
import { MAX_COST_CAP_USD } from "../config.ts";
import { alive, getJob, type Profile, type RunRecord } from "./data.ts";

/** Same shape as `newJobId` in store.ts. */
export const JOB_ID = /^j\d{12}[a-z0-9]{4}$/;
const RUN_ID = /^r[a-z0-9]{12,24}$/;
const ROLES = ["planner", "reproducer", "worker", "reviewer", "coach"];
const ACTIONS = ["run", "approve", "reject", "resume", "log", "board", "improve", "issues"];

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
	/** run with ci: pushing files what the steps reported. */
	fileIssues?: boolean;
	/** run with ci: the GitHub issue (owner/repo#N) to work on, in place of a task. */
	issue?: string;
	/** run: this job's budget. resume: a higher cost cap for an over-budget job. */
	costCap?: number;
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

function repoPath(v: unknown): string {
	const p = text(v, "repo", 500);
	if (!isAbsolute(p) || p.split(/[\\/]/).includes("..")) throw new Error("repo must be an absolute path without ..");
	return p;
}

function flag(v: unknown, name: string): boolean {
	if (v !== undefined && typeof v !== "boolean") throw new Error(`${name} must be true or false`);
	return v === true;
}

function costCapArgs(v: unknown): string[] {
	if (v === undefined) return [];
	if (typeof v !== "number" || !(v > 0 && v <= MAX_COST_CAP_USD)) throw new Error(`costCap must be a number above 0 and at most ${MAX_COST_CAP_USD}`);
	return ["--cost-cap", String(v)];
}

/** Turns a request into the exact argv for the CLI. Throws on anything outside the allowlist. */
export function buildCommand(r: ActionRequest): Command {
	if (r.profile !== "crew" && r.profile !== "crew-plain") throw new Error("profile must be crew or crew-plain");
	if (!ACTIONS.includes(r.action)) throw new Error(`action not allowed: ${r.action}`);
	const profile: Profile = r.profile;
	// crew = northernaut-pi (with the permission gate); crew-plain = plain pi (no gate).
	const env = { CREW_PI: profile === "crew-plain" ? "pi" : "northernaut-pi" };
	for (const k of ["ci", "confirmPr", "runHooks", "noIssues", "fileIssues", "issue"] as const) if (r[k] !== undefined && r.action !== "run") throw new Error(`${k} is only allowed for run`);
	if (r.costCap !== undefined && r.action !== "resume" && r.action !== "run") throw new Error("costCap is only allowed for run and resume");
	const cmd = (args: string[], id?: string, cwd?: string): Command => ({ args, env, profile, jobId: id, cwd });
	switch (r.action) {
		case "run": {
			const [ci, confirmPr, runHooks, noIssues, fileIssues] = [flag(r.ci, "ci"), flag(r.confirmPr, "confirmPr"), flag(r.runHooks, "runHooks"), flag(r.noIssues, "noIssues"), flag(r.fileIssues, "fileIssues")];
			if (confirmPr && !ci) throw new Error("confirmPr needs ci");
			if (runHooks && !ci) throw new Error("runHooks needs ci");
			if (fileIssues && !ci) throw new Error("fileIssues needs ci");
			if (noIssues && ci) throw new Error("noIssues is for local jobs; a CI job files only with fileIssues");
			if (r.issue !== undefined && (!ci || r.task !== undefined)) throw new Error("issue needs ci and no task");
			if (r.issue !== undefined && !ISSUE_REF.test(text(r.issue, "issue", 200))) throw new Error("issue must look like owner/repo#123");
			const repo = repoPath(r.repo);
			const source = r.issue !== undefined ? ["--issue", r.issue] : [text(r.task, "task", 4000)];
			return cmd(["run", ...(ci ? ["--ci"] : []), ...source, "--repo", repo, ...(confirmPr ? ["--confirm-pr"] : []), ...(runHooks ? ["--run-hooks"] : []), ...(noIssues ? ["--no-issues"] : []), ...(fileIssues ? ["--file-issues"] : []), ...costCapArgs(r.costCap)], undefined, undefined);
		}
		case "issues": {
			const id = jobId(r.jobId);
			return cmd(["issues", id, "--file"], id);
		}
		case "approve": {
			const id = jobId(r.jobId);
			return cmd(r.base === undefined ? ["approve", id] : ["approve", id, "--base", baseBranch(r.base)], id);
		}
		case "resume": {
			const id = jobId(r.jobId);
			return cmd(["resume", id, ...costCapArgs(r.costCap)], id);
		}
		case "reject": {
			const id = jobId(r.jobId);
			return cmd(r.reason ? ["reject", id, text(r.reason, "reason", 500)] : ["reject", id], id);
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
			const max = r.max === undefined ? 2 : r.max;
			if (typeof max !== "number" || !Number.isInteger(max) || max < 1 || max > 4) throw new Error("max must be 1-4");
			return cmd(["board", "--repo", repo, "--max", String(max), ...(r.dryRun ? ["--dry-run"] : [])]);
		}
	}
}

/** Removes things that look like secrets from text shown on screen. */
export function redact(s: string): string {
	return s
		.replace(/\b([A-Za-z][A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD))=\S+/g, "$1=[redacted]")
		.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[redacted]")
		.replace(/\b(?:sk|pk|ghp|gho|ghs|github_pat|xox[bp])[-_][A-Za-z0-9_-]{16,}/g, "[redacted]");
}

const defaultCli = () => fileURLToPath(new URL("../cli.ts", import.meta.url));

/** Starts crew CLI runs as detached processes and keeps a record and a log file for each. */
export class PanelRunner {
	readonly dir: string;
	private readonly cli: string;
	private readonly home: string;

	constructor(home: string, opts: { cli?: string } = {}) {
		this.dir = join(home, "panel", "runs");
		this.home = home;
		this.cli = opts.cli ?? defaultCli();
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

	/** Is something still running for this key (a job id, or "board")? A record whose process died is closed here. */
	private busy(key: string): boolean {
		let found = false;
		for (const f of this.records()) {
			if (f.endedAt || (f.jobId ?? (f.action === "board" ? "board" : undefined)) !== key) continue;
			if (alive(f.pid)) found = true;
			else this.save({ ...f, endedAt: new Date().toISOString(), exitCode: f.exitCode ?? null });
		}
		return found;
	}

	private records(): RunRecord[] {
		return readdirSafe(this.dir).filter((f) => f.endsWith(".json")).map((f) => this.get(f.slice(0, -5))).filter((r): r is RunRecord => !!r);
	}

	start(req: ActionRequest): RunRecord {
		const c = buildCommand(req);
		const readOnly = req.action === "log" || (req.action === "board" && req.dryRun);
		const key = c.jobId ?? (req.action === "board" ? "board" : undefined);
		if (!readOnly && key && this.busy(key)) throw new Error(`busy: another action is running for ${key}`);
		// A `run` or `board` record has no job id, so busy() cannot see that it is driving this job.
		if (!readOnly && c.jobId && getJob(this.home, c.jobId)?.liveRun) throw new Error(`busy: another action is running for ${c.jobId}`);
		const id = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.padEnd(13, "0");
		const rec: RunRecord = { id, action: req.action, profile: c.profile, argv: c.args, jobId: c.jobId, startedAt: new Date().toISOString() };
		const fd = openSync(this.logFile(id), "a", 0o600);
		try {
			const child = spawn(process.execPath, [this.cli, ...c.args], {
				cwd: c.cwd ?? this.home,
				env: { ...process.env, ...c.env, CREW_HOME: this.home },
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

	list(): RunRecord[] {
		return this.records().sort((a, b) => b.startedAt.localeCompare(a.startedAt));
	}

	/** The run's output with secrets hidden; only the last `maxBytes` are returned. */
	readLog(id: string, maxBytes = 200_000): string {
		if (!RUN_ID.test(id)) throw new Error("invalid run id");
		if (!existsSync(this.logFile(id))) return "";
		const s = readFileSync(this.logFile(id), "utf8");
		return redact(s.length > maxBytes ? s.slice(-maxBytes) : s);
	}
}

function readdirSafe(dir: string): string[] {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
}
