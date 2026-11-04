import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { SAFE_BRANCH } from "../actions.ts";
import type { Job, JobStatus, Role, Step } from "../types.ts";
import type { Exec } from "./health.ts";
// @ts-expect-error plain browser module shared with the UI
import { nextAction, stalled } from "./ui/render.js";

/** Read-only view of ~/.crew. Nothing here writes to the jobs folder. */
export const crewHome = () => process.env.CREW_HOME ?? join(homedir(), ".crew");

export type Profile = "crew" | "crew-plain";

/** Pi's command name: the engine reaches cmd.exe only through a name ending in .cmd. */
export const piCommand = (name: string, platform = process.platform) => (platform === "win32" ? `${name}.cmd` : name);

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

export function alive(pid?: number): boolean {
	if (!pid) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** Its own run, or a `run`/`board` that started before the job existed: those records carry no job id. */
const mayDrive = (r: RunRecord, j: Job) => r.jobId === j.id || (!r.jobId && (r.action === "run" || r.action === "board") && r.startedAt <= j.createdAt);

/** Did this `run` start this job? The same repo and text, and the job was made while the run was going. */
const startedBy = (r: RunRecord, j: Job) =>
	r.action === "run" && !r.jobId && !!r.repo && (j.baseRepo ?? j.repo) === r.repo && r.startedAt <= j.createdAt && (!r.endedAt || j.createdAt <= r.endedAt) && (r.issue ? j.ci?.issue === r.issue : j.task === r.task);

/** The profile a job started with. `runs` is newest first, so the same text run twice goes to the right run. */
const profileOf = (runs: RunRecord[], j: Job) => (runs.find((r) => startedBy(r, j)) ?? runs.findLast((r) => r.jobId === j.id))?.profile;

export function listJobs(home = crewHome(), f: JobFilter = {}): JobView[] {
	const runs = listRuns(home);
	const live = runs.filter((r) => !r.endedAt && alive(r.pid));
	const q = f.q?.toLowerCase();
	return allJobs(home)
		.filter((j) => !f.status || j.status === (f.status as JobStatus))
		.filter((j) => !f.repo || j.repo === f.repo || j.baseRepo === f.repo)
		.filter((j) => f.issue === undefined || j.issue === f.issue)
		.filter((j) => !q || `${j.task} ${j.id} ${j.branch}`.toLowerCase().includes(q))
		.filter((j) => !f.profile || profileOf(runs, j) === f.profile)
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
		.map((j) => {
			const view: JobView = { ...j, next: nextAction(j.status), profile: profileOf(runs, j) };
			if (view.next === "watch") {
				view.liveRun = live.find((r) => mayDrive(r, j))?.id;
				if (stalled(view)) view.next = "resume";
			}
			return view;
		});
}

export function getJob(home: string, id: string): JobView | undefined {
	return listJobs(home).find((j) => j.id === id);
}

/** https, ssh:// or user@host:path. No file path, no ext::, and no host that git could read as an option. */
const SAFE_REMOTE = /^(?:https:\/\/\S+|ssh:\/\/[^\s-]\S*|\w[\w.-]*@\w[\w.-]*:[^\s-]\S*)$/;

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
	const r = await exec("git", [`--git-dir=${missingGitDir()}`, "-c", "protocol.file.allow=never", "ls-remote", "--heads", "--", url]);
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
		for (const s of j.steps ?? []) {
			if (s.status === "running") out.push({ jobId: j.id, role: s.role, round: s.round, startedAt: s.startedAt, elapsedMs: now.getTime() - new Date(s.startedAt).getTime() });
		}
	}
	return out;
}

export const listImprove = (home = crewHome()) =>
	readJsonDir<{ id: string; status: string; [k: string]: unknown }>(join(home, "improve")).sort((a, b) => String(b.id).localeCompare(String(a.id)));

export function boardState(home = crewHome(), now = Date.now()): { locked: boolean; ageMs: number } {
	const lock = join(home, "board.lock");
	if (!existsSync(lock)) return { locked: false, ageMs: 0 };
	return { locked: true, ageMs: now - statSync(lock).mtimeMs };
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
	parent?: string;
	entries: { name: string; path: string; kind: FolderKind }[];
	more: boolean;
}

const MAX_FOLDERS = 500;

/** From the text of the config: this runs when a list opens, so nothing from the folder may run. A worktree's `.git` is a file, and is a repo with no config here. */
function folderKind(dir: string): FolderKind {
	const git = join(dir, ".git");
	if (!existsSync(git)) return "none";
	const config = join(git, "config");
	if (!existsSync(config)) return "git";
	const origin = /\[remote "origin"\]([^[]*)/.exec(readFileSync(config, "utf8"))?.[1] ?? "";
	return /url\s*=\s*\S*github/i.test(origin) ? "github" : "git";
}

/** Folder names under `root`, for the panel's picker. No file names, and a symlink that leaves `root` does not exist here. */
export function listFolders(path: string | undefined, root: string): FolderList {
	if (path !== undefined && (!isAbsolute(path) || path.split(/[\\/]/).includes(".."))) throw new Error("path must be absolute, without ..");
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
	return { path: real, ...(real === top ? {} : { parent: dirname(real) }), entries, more };
}
