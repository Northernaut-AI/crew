import { timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, watch, type FSWatcher } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { reservedUsd, spendReport, withChatSpend } from "../budget.ts";
import { redact } from "../ci-pr-body.ts";
import { DEFAULTS, piRepoDir } from "../config.ts";
import { globProblem, isLocalPath, MAX_GLOB_LENGTH, MAX_TIER2_GLOBS, readSettings, repoEntry } from "../settings.ts";
import { type BoardData, readBoard } from "./board-data.ts";
import { boardState, getJob, listFolders, listImprove, listJobs, listWorktrees, piCommand, prBases, runningSteps, timeline } from "./data.ts";
import { type Exec, HealthCache, defaultPiDir, firstLine, piCommandArgs, realExec } from "./health.ts";
import { watchAutoMerges } from "../auto-merge.ts";
import { hostProblem, isLoopback, isWildcard } from "./host.ts";
import { defaultGateProven, gateProofs, parseModelList, proofEngine, systemData } from "./pi.ts";
import { JOB_ID, PanelRunner, repoPath } from "./runner.ts";
import { listRuns, listsDir } from "../list-state.ts";
import { resumeLists } from "./list-command.ts";
import { riskMap, saveAnswer } from "./risk-map.ts";
import { gateView, replacedNotes, rulesView, saveChecked } from "./rules-save.ts";
import { chatApi, chatChecked } from "./chat-api.ts";
import { houseRulesApi, SETTINGS_BODY_MAX } from "./house-rules-api.ts";
import { listPrecedents, removePrecedent } from "../decisions.ts";
import { summaryReport } from "../calls.ts";
import { benchEstimate } from "./bench-command.ts";
import { ARCHIVE_BODY_MAX, archiveChecks, markArchived, setArchived } from "./archive.ts";
export { riskMap };
export { loadToken } from "./token.ts";
import { loadToken } from "./token.ts";

export interface PanelOptions {
	home: string;
	port?: number;
	host?: string;
	/** `--allow-plain`: jobs may run on plain Pi. Only on this machine. */
	allowPlain?: boolean;
	/** `--new-token`: replace the stored token, so an old link or a copied token stops working. */
	newToken?: boolean;
	/** `--insecure-http`: accept a --host where the token travels as clear text. */
	insecureHttp?: boolean;
	piDir?: string;
	/** northernaut-pi checkout (skills, improve branches). */
	piRepo?: string;
	/** The folder picker lists folders inside this one. Default: the user's home. */
	browseRoot?: string;
	uiDir?: string;
	cli?: string;
	exec?: Exec;
}

export interface PanelHandle {
	server: Server;
	token: string;
	url: string;
	close(): Promise<void>;
}

const BOARD_CACHE_MS = 30_000;

const TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".webmanifest": "application/manifest+json",
	".svg": "image/svg+xml",
	".png": "image/png",
	".md": "text/markdown; charset=utf-8",
};

/** The handbook's chapters: the page at /docs fetches and renders them. */
const HANDBOOK_DIR = fileURLToPath(new URL("../../docs/handbook/", import.meta.url));

function sameToken(given: string | undefined, token: string): boolean {
	if (!given) return false;
	const a = Buffer.from(given);
	const b = Buffer.from(token);
	return a.length === b.length && timingSafeEqual(a, b);
}

const SECURITY_HEADERS = {
	"x-content-type-options": "nosniff",
	"referrer-policy": "no-referrer",
	"cache-control": "no-store",
	// Inline styles only: the page sets a few widths in its markup. The token is in localStorage, so no script from elsewhere and no framing.
	"content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'",
};

function sendJson(res: ServerResponse, status: number, body: unknown) {
	res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...SECURITY_HEADERS });
	res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage, max = 16_384): Promise<string> {
	let size = 0;
	const chunks: Buffer[] = [];
	for await (const c of req) {
		size += (c as Buffer).length;
		if (size > max) throw new Error("body too large");
		chunks.push(c as Buffer);
	}
	return Buffer.concat(chunks).toString("utf8");
}

/** 100 rows of 200 characters, each character escaped in JSON at worst. */
const GLOBS_BODY_MAX = MAX_TIER2_GLOBS * (MAX_GLOB_LENGTH + 3) * 6;

/** The Host a browser sends for a panel on this machine. */
const LOCAL_HOST = /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|localhost\.?|\[::1\])(:\d+)?$/i;

/** Starts the control panel. Binds to 127.0.0.1 unless `host` is given on purpose. */
export async function startPanel(o: PanelOptions): Promise<PanelHandle> {
	const home = o.home;
	const host = o.host ?? "127.0.0.1";
	const problem = hostProblem(host, o);
	if (problem) throw new Error(problem);
	const allowPlain = o.allowPlain ?? false;
	const token = loadToken(home, o.newToken);
	const uiDir = resolve(o.uiDir ?? fileURLToPath(new URL("./ui/", import.meta.url)));
	const piDir = o.piDir ?? defaultPiDir();
	const piRepo = o.piRepo ?? piRepoDir();
	const exec = o.exec ?? realExec;
	const browseRoot = o.browseRoot ?? homedir();
	const runner = new PanelRunner(home, { cli: o.cli, allowPlain, piRepo });
	const health = new HealthCache({ home, piDir, exec, piRepo });

	// GitHub's answer per folder, for BOARD_CACHE_MS: every open page polls, and a run that ends may have changed it.
	const boardCache = new Map<string, { at: number; data: BoardData }>();
	const boardData = async (repo: string, fresh: boolean): Promise<BoardData> => {
		const hit = boardCache.get(repo);
		if (!fresh && hit && Date.now() - hit.at < BOARD_CACHE_MS) return hit.data;
		const data = await readBoard(repo, exec, home);
		boardCache.set(repo, { at: Date.now(), data });
		return data;
	};

	// Asked once: the Settings form must not change under your typing. A failure is asked again, and the model field still takes a typed name.
	// ponytail: never refreshed, restart the panel after `pi update` if a new model must show in the list.
	let modelChoices: string[] | undefined;
	const listModels = async (): Promise<{ modelChoices: string[]; modelsError?: string }> => {
		if (modelChoices) return { modelChoices };
		// Through cmd.exe for a .cmd, as the health checks: Node refuses to start a .cmd with no shell (#227). Any failure leaves Settings usable.
		const r = await exec(...piCommandArgs(process.env.CREW_PI ?? piCommand("pi"), ["--list-models"])).catch((e: unknown) => ({ code: -1, out: e instanceof Error ? e.message : String(e) }));
		const found = r.code === 0 ? parseModelList(r.out) : [];
		if (!found.length) return { modelChoices: [], modelsError: `pi --list-models gave no models (exit ${r.code}): ${firstLine(redact(r.out))}` }; // the cause (EINVAL, "not recognized") reaches the page
		modelChoices = found;
		return { modelChoices };
	};

	// Server-Sent Events: one debounced "change" event per watched folder.
	const clients = new Set<ServerResponse>();
	const watchers: FSWatcher[] = [];
	const timers = new Map<string, NodeJS.Timeout>();
	const folders: [string, string][] = [["jobs", join(home, "jobs")], ["improve", join(home, "improve")], ["runs", join(home, "panel", "runs")], ["lists", listsDir(home)]];
	resumeLists(home, runner); // a list run whose process is gone goes on (#96)
	const merging = watchAutoMerges(home); // the panel waits for auto merges, so a run ends at done (#116)
	for (const [kind, dir] of folders) {
		mkdirSync(dir, { recursive: true });
		// The real name: on Windows, a short (8.3) name in the path makes fs.watch abort the whole process.
		const w = watch(realpathSync.native(dir), () => {
			if (timers.has(kind)) return;
			timers.set(kind, setTimeout(() => {
				timers.delete(kind);
				if (kind === "runs") boardCache.clear();
				for (const c of clients) c.write(`event: change\ndata: ${JSON.stringify({ kind })}\n\n`);
			}, 100));
		});
		w.on("error", () => {});
		watchers.push(w);
	}
	const heartbeat = setInterval(() => {
		for (const c of clients) c.write(": ping\n\n");
	}, 25_000);
	heartbeat.unref();

	const server = createServer((req, res) => {
		handle(req, res).catch((e) => {
			if (!res.headersSent) sendJson(res, 500, { error: e instanceof Error ? e.message : "error" });
			else res.end();
		});
	});

	async function handle(req: IncomingMessage, res: ServerResponse) {
		// DNS rebinding: a page from another site resolving its own name to 127.0.0.1 sends its own Host (#36).
		if (isLoopback(host) && !LOCAL_HOST.test(req.headers.host ?? "")) return sendJson(res, 421, { error: "this panel answers only to localhost" });
		const url = new URL(req.url ?? "/", "http://panel.local");
		const path = url.pathname;
		if (!path.startsWith("/api/")) return serveStatic(req, res, path);

		const header = req.headers["x-panel-token"];
		const given = typeof header === "string" ? header : undefined;
		if (req.method === "POST") {
			// Header only: a token in the URL ends up in logs and history.
			if (!sameToken(given, token)) return sendJson(res, 401, { error: "token required" });
			const origin = req.headers.origin;
			if (origin && !URL.canParse(origin)) return sendJson(res, 403, { error: "cross-origin request refused" });
			if (origin && new URL(origin).host !== req.headers.host) return sendJson(res, 403, { error: "cross-origin request refused" });
		} else if (req.method === "GET") {
			// EventSource cannot set headers, so the event stream (only) also accepts ?token=.
			const q = path === "/api/events" ? (url.searchParams.get("token") ?? undefined) : undefined;
			if (!sameToken(given, token) && !sameToken(q, token)) return sendJson(res, 401, { error: "token required" });
		} else return sendJson(res, 405, { error: "method not allowed" });
		const rules = houseRulesApi(req.method, path, url.searchParams, home) ?? chatApi(req.method, path, url.searchParams, home); // after the token: the rules view and the Import button (#272), a folder's chat (#265)
		if (rules) return sendJson(res, rules.status, rules.body);

		if (req.method === "POST") {
			if (!["/api/actions", "/api/settings", "/api/globs", "/api/decisions", "/api/archive"].includes(path)) return sendJson(res, 404, { error: "not found" });
			let body: Record<string, unknown>;
			try {
				body = JSON.parse(await readBody(req, path === "/api/globs" ? GLOBS_BODY_MAX : path === "/api/settings" ? SETTINGS_BODY_MAX : path === "/api/archive" ? ARCHIVE_BODY_MAX : undefined));
				if (!body || typeof body !== "object") throw new Error("not an object");
			} catch (e) {
				return sendJson(res, 400, { error: e instanceof Error && e.message === "body too large" ? "The request is too large. House rules take at most 8000 characters; shorten the text." : "invalid JSON body" });
			}
			if (path === "/api/globs") { // the Risk map rows, checked as you type by the rule a save uses (#149); a body, so 100 long rows fit
				const globs = body.globs;
				if (!Array.isArray(globs) || globs.length > MAX_TIER2_GLOBS || !globs.every((g) => typeof g === "string")) return sendJson(res, 400, { error: `globs must be a list of at most ${MAX_TIER2_GLOBS} strings` });
				return sendJson(res, 200, { problems: globs.map((g) => globProblem(g) ?? null) });
			}
			if (path === "/api/decisions") { // a person's Remove of a precedent (#180): crew asks again
				const { repo, command } = body;
				if (typeof repo !== "string" || !isLocalPath(repo) || typeof command !== "string" || !command || command.length > 2000) return sendJson(res, 400, { error: "repo must be an absolute local path, and command the precedent's command" });
				return removePrecedent(home, repo, command) ? sendJson(res, 200, { removed: true }) : sendJson(res, 404, { error: "no such precedent in this folder" });
			}
			if (path === "/api/archive") { // Clear finished and Put back (#228): the panel's own list, never a job file
				try {
					return sendJson(res, 200, setArchived(home, body));
				} catch (e) {
					return sendJson(res, 400, { error: e instanceof Error ? e.message : "error" });
				}
			}
			if (path === "/api/settings") {
				try {
					const before = readSettings(home);
					const settings = await saveChecked(home, before, body);
					return sendJson(res, 200, { settings, ...saveAnswer(before, settings, body.repo), rowNotes: replacedNotes(settings, body) }); // after the save: a failure here must not look like a refused save (#167)
				} catch (e) {
					return sendJson(res, 400, { error: e instanceof Error ? e.message : "error" });
				}
			}
			try {
				const run = runner.start(chatChecked(home, body) as never);
				return sendJson(res, 202, { run });
			} catch (e) {
				const msg = e instanceof Error ? e.message : "error";
				return sendJson(res, msg.startsWith("busy") ? 409 : 400, { error: msg });
			}
		}

		const s = url.searchParams;
		switch (path) {
			case "/api/events":
				res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", connection: "keep-alive", ...SECURITY_HEADERS });
				res.write(": connected\n\n");
				clients.add(res);
				req.on("close", () => clients.delete(res));
				return;
			case "/api/config":
				return sendJson(res, 200, { host, allowPlain, profiles: [{ id: "crew", note: "with the permission gate, if Pi loads the northernaut-pi package" }, ...(allowPlain ? [{ id: "crew-plain", note: "no gate" }] : [])], repos: [...new Set(listJobs(home).map((j) => j.baseRepo ?? j.repo))] });
			case "/api/settings": {
				const repo = s.get("repo") || undefined;
				const models = s.get("models") || undefined; // the models' scope: its entry, matched here (#82)
				if ([repo, models].some((r) => r !== undefined && !isLocalPath(r))) return sendJson(res, 400, { error: "repo must be an absolute local path without .." });
				const settings = readSettings(home);
				return sendJson(res, 200, { settings, defaults: DEFAULTS.models, spend: spendReport(settings, withChatSpend(home, listJobs(home)), new Date(), reservedUsd(home)), riskMap: riskMap(settings, repo && resolve(repo)), rules: rulesView(settings, models && resolve(models), await gateView(), repo ? resolve(repo) : undefined), modelsEntry: (models && repoEntry(settings, models)) || {}, gateProven: defaultGateProven(home, repo && resolve(repo)), proofEngine: proofEngine(home), gateProofs: gateProofs(home, repo && resolve(repo)), ...(await listModels()) }); // the skips' default (#188)
			}
			case "/api/jobs": {
				const issue = s.get("issue");
				return sendJson(res, 200, markArchived(home, listJobs(home, {
					status: s.get("status") || undefined, repo: s.get("repo") || undefined, q: s.get("q") || undefined,
					issue: issue ? Number(issue) : undefined, profile: (s.get("profile") as "crew" | "crew-plain") || undefined,
				})));
			}
			case "/api/log":
				return sendJson(res, 200, timeline(home, {
					jobId: s.get("jobId") || undefined, role: s.get("role") || undefined, repo: s.get("repo") || undefined, limit: Math.min(Number(s.get("limit")) || 200, 1000),
				}));
			case "/api/running":
				return sendJson(res, 200, runningSteps(home));
			case "/api/decisions": // your earlier answers per folder (#180)
				return sendJson(res, 200, { precedents: listPrecedents(home) });
			case "/api/summary": // the calls that can wait (#182)
				return sendJson(res, 200, summaryReport(home));
			case "/api/improve":
				return sendJson(res, 200, listImprove(home));
			case "/api/board": {
				const given = s.get("repo");
				if (!given) return sendJson(res, 200, { lock: boardState(home), worktrees: listWorktrees(home), jobs: [] });
				let repo: string;
				try {
					// One spelling per folder: a trailing slash or C:/x for C:\x would match no job (#78).
					repo = resolve(repoPath(given));
				} catch (e) {
					return sendJson(res, 400, { error: e instanceof Error ? e.message : "error" });
				}
				const state = { lock: boardState(home, repo), worktrees: listWorktrees(home), lists: listRuns(home, repo) };
				if (s.get("lockOnly") === "1") return sendJson(res, 200, { ...state, jobs: [] }); // the Auto-pick sheet: no wait on GitHub
				const jobs = listJobs(home, { repo });
				try {
					return sendJson(res, 200, { ...state, jobs, github: await boardData(repo, s.get("fresh") === "1") });
				} catch (e) {
					return sendJson(res, 200, { ...state, jobs, github: { error: redact(e instanceof Error ? e.message : "error") } });
				}
			}
			case "/api/bench": // the Run benchmark sheet's estimate (#228)
				return sendJson(res, 200, benchEstimate(home));
			case "/api/health": // the System checks alone, for the Jobs page's banner (#228): no skills, sessions or metrics
				return sendJson(res, 200, { checks: [...(await health.get()), ...archiveChecks(home)] });
			case "/api/system": // and the outcome metrics (#177)
				return sendJson(res, 200, await systemData({ checks: health.get().then((c) => [...c, ...archiveChecks(home)]), piDir, piRepo, exec, home, jobs: listJobs(home) }));
			case "/api/runs":
				return sendJson(res, 200, runner.list());
			case "/api/folders":
				try {
					return sendJson(res, 200, listFolders(s.get("path") ?? undefined, browseRoot));
				} catch (e) {
					return sendJson(res, 400, { error: e instanceof Error ? e.message : "error" });
				}
		}
		const bases = /^\/api\/jobs\/([^/]+)\/branches$/.exec(path);
		if (bases) {
			if (!JOB_ID.test(bases[1])) return sendJson(res, 400, { error: "invalid job id" });
			const j = getJob(home, bases[1]);
			if (!j) return sendJson(res, 404, { error: "no such job" });
			try {
				return sendJson(res, 200, { branches: await prBases(j.baseRepo ?? j.repo, j.branch, exec) });
			} catch (e) {
				return sendJson(res, 502, { error: redact(e instanceof Error ? e.message : "error") });
			}
		}
		const job = /^\/api\/jobs\/([^/]+)$/.exec(path);
		if (job) {
			if (!JOB_ID.test(job[1])) return sendJson(res, 400, { error: "invalid job id" });
			const j = getJob(home, job[1]);
			return j ? sendJson(res, 200, j) : sendJson(res, 404, { error: "no such job" });
		}
		const run = /^\/api\/runs\/([^/]+)$/.exec(path);
		if (run) {
			const rec = runner.get(run[1]);
			return rec ? sendJson(res, 200, { run: rec, log: runner.readLog(run[1]) }) : sendJson(res, 404, { error: "no such run" });
		}
		return sendJson(res, 404, { error: "not found" });
	}

	function sendFile(req: IncomingMessage, res: ServerResponse, file: string) {
		if (!TYPES[extname(file)] || !existsSync(file)) return sendJson(res, 404, { error: "not found" });
		res.writeHead(200, { "content-type": TYPES[extname(file)], ...SECURITY_HEADERS, "cache-control": "no-cache" });
		res.end(req.method === "HEAD" ? undefined : readFileSync(file));
	}

	function serveStatic(req: IncomingMessage, res: ServerResponse, path: string) {
		if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { error: "method not allowed" });
		// One folder and one name shape, so a chapter's path can never leave the handbook.
		const chapter = /^\/docs\/([A-Za-z0-9-]+\.md)$/.exec(path);
		if (chapter) return sendFile(req, res, join(HANDBOOK_DIR, chapter[1]));
		let rel: string;
		try {
			rel = decodeURIComponent(path);
		} catch {
			return sendJson(res, 400, { error: "bad path" });
		}
		if (rel.includes("\0")) return sendJson(res, 400, { error: "bad path" });
		if (rel === "/") rel = "/index.html";
		if (rel === "/docs" || rel === "/docs/") rel = "/docs.html";
		const file = resolve(uiDir, `.${rel}`);
		// Never serve anything outside the UI folder (.. segments, encoded slashes).
		if (!file.startsWith(uiDir + sep)) return sendJson(res, 404, { error: "not found" });
		return sendFile(req, res, file);
	}

	await new Promise<void>((ok, fail) => {
		server.once("error", fail);
		server.listen(o.port ?? 4317, host, ok);
	});
	const addr = server.address();
	// A name can still resolve to a wildcard: `hostProblem` only sees the name.
	if (typeof addr === "object" && addr && isWildcard(addr.address)) {
		server.close();
		for (const w of watchers) w.close();
		clearInterval(heartbeat);
		clearInterval(merging);
		throw new Error(`--host ${host} listens on every network. Name one address.`);
	}
	const port = typeof addr === "object" && addr ? addr.port : (o.port ?? 4317);
	return {
		server,
		token,
		url: `http://${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${port}`,
		close: () =>
			new Promise<void>((ok) => {
				clearInterval(heartbeat);
				clearInterval(merging);
				for (const t of timers.values()) clearTimeout(t);
				for (const w of watchers) w.close();
				for (const c of clients) c.end();
				server.close(() => ok());
				server.closeAllConnections();
			}),
	};
}
