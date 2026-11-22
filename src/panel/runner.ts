import { spawn } from "node:child_process";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { capHandedOver } from "../budget.ts";
import { redact } from "../ci-pr-body.ts";
import { alive, getJob, type Profile, type RunRecord } from "./data.ts";
import { listBusyKey, listRecord, listRunEnded } from "./list-command.ts";
import { buildCommand, JOB_ID, NO_AGENT, type ActionRequest } from "./command.ts";

const RUN_ID = /^r[a-z0-9]{12,24}$/;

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

// Moved to command.ts for the size limit; these names still come from here.
export { buildCommand, JOB_ID, repoPath } from "./command.ts";
export type { ActionRequest, Command } from "./command.ts";
