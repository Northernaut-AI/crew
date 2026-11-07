import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spendReport } from "../budget.ts";
import { redact } from "../ci-pr-body.ts";
import { mergeTier2, riskMapGlobs, tier2Builtins } from "../ci-checks.ts";
import { DEFAULTS, piRepoDir } from "../config.ts";
import { type CrewSettings, globProblem, isLocalPath, MAX_GLOB_LENGTH, MAX_TIER2_GLOBS, readSettings, repoEntry, saveSettings, settingsTier2, updateSettings } from "../settings.ts";
import { type BoardData, boardState, getJob, listFolders, listImprove, listJobs, listWorktrees, piCommand, prBases, readBoard, runningSteps, timeline } from "./data.ts";
import { type Exec, HealthCache, defaultPiDir, realExec } from "./health.ts";
import { hostProblem, isLoopback, isWildcard } from "./host.ts";
import { listPiSessions, listSkills, parseModelList, piBranches } from "./pi.ts";
import { JOB_ID, PanelRunner, repoPath } from "./runner.ts";
import { listRuns, listsDir } from "../list-state.ts";
import { resumeLists } from "./list-command.ts";

/**
 * What the Risk map section shows for a scope: the built-in lists, the globs that apply with their sources, the built-in entries
 * the settings leave out (#143): `excluded.global` for all folders, `excluded.folder` this folder's own, and `own`, the folder's entry
 * as the server matches it (`repoEntry`, #82): the page never looks a folder up in `repos` itself, where a key in another letter case
 * on Windows would show no paths, and a save would then replace them.
 */
export function riskMap(settings: CrewSettings, repo: string | undefined, platform: NodeJS.Platform = process.platform) {
	const global = settings.tier2Paths ?? [];
	const globalExclude = settings.tier2Exclude ?? [];
	if (!repo) return { ...tier2Builtins(), sources: mergeTier2(undefined, [], global, globalExclude), excluded: { global: globalExclude, folder: [] }, own: {} };
	const { folder, exclude } = settingsTier2(settings, repo, platform);
	const own = repoEntry(settings, repo, platform) ?? {};
	return { ...tier2Builtins(), sources: mergeTier2(riskMapGlobs(repo), folder, global, exclude), excluded: { global: globalExclude, folder: own.tier2Exclude ?? [] }, own };
}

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

/** The access token: made once (or again with `fresh`, `crew panel --new-token`), stored with mode 0600, never printed again by the server. */
export function loadToken(home: string, fresh = false): string {
	const file = join(home, "panel", "token");
	if (!fresh && existsSync(file)) {
		const t = readFileSync(file, "utf8").trim();
		if (/^[0-9a-f]{48}$/.test(t)) return t;
	}
	mkdirSync(join(home, "panel"), { recursive: true });
	const t = randomBytes(24).toString("hex");
	writeFileSync(file, `${t}\n`, { mode: 0o600 });
	chmodSync(file, 0o600);
	return t;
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
		const r = await exec(piCommand("pi"), ["--list-models"]);
		const found = r.code === 0 ? parseModelList(r.out) : [];
		if (!found.length) return { modelChoices: [], modelsError: `pi --list-models gave no models (exit ${r.code})` };
		modelChoices = found;
		return { modelChoices };
	};

	// Server-Sent Events: one debounced "change" event per watched folder.
	const clients = new Set<ServerResponse>();
	const watchers: FSWatcher[] = [];
	const timers = new Map<string, NodeJS.Timeout>();
	const folders: [string, string][] = [["jobs", join(home, "jobs")], ["improve", join(home, "improve")], ["runs", join(home, "panel", "runs")], ["lists", listsDir(home)]];
	resumeLists(home, runner); // a list run whose process is gone goes on (#96)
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

		if (req.method === "POST") {
			if (path !== "/api/actions" && path !== "/api/settings" && path !== "/api/globs") return sendJson(res, 404, { error: "not found" });
			let body: Record<string, unknown>;
			try {
				body = JSON.parse(await readBody(req, path === "/api/globs" ? GLOBS_BODY_MAX : undefined));
				if (!body || typeof body !== "object") throw new Error("not an object");
			} catch {
				return sendJson(res, 400, { error: "invalid JSON body" });
			}
			if (path === "/api/globs") { // the Risk map rows, checked as you type by the rule a save uses (#149); a body, so 100 long rows fit
				const globs = body.globs;
				if (!Array.isArray(globs) || globs.length > MAX_TIER2_GLOBS || !globs.every((g) => typeof g === "string")) return sendJson(res, 400, { error: `globs must be a list of at most ${MAX_TIER2_GLOBS} strings` });
				return sendJson(res, 200, { problems: globs.map((g) => globProblem(g) ?? null) });
			}
			if (path === "/api/settings") {
				try {
					const settings = updateSettings(readSettings(home), body);
					saveSettings(home, settings);
					// `excluded`: the scope's built-in entries left out now, so the next Remove or Put back starts from them (#143).
					return sendJson(res, 200, { settings, excluded: riskMap(settings, typeof body.repo === "string" ? resolve(body.repo) : undefined).excluded });
				} catch (e) {
					return sendJson(res, 400, { error: e instanceof Error ? e.message : "error" });
				}
			}
			try {
				const run = runner.start(body as never);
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
			case "/api/config": {
				const repos = [...new Set(listJobs(home).map((j) => j.baseRepo ?? j.repo))];
				return sendJson(res, 200, { host, allowPlain, profiles: [{ id: "crew", note: "with the permission gate, if Pi loads the northernaut-pi package" }, ...(allowPlain ? [{ id: "crew-plain", note: "no gate" }] : [])], repos });
			}
			case "/api/settings": {
				const repo = s.get("repo") || undefined;
				const models = s.get("models") || undefined; // the models' scope: its entry, matched here (#82)
				if ([repo, models].some((r) => r !== undefined && !isLocalPath(r))) return sendJson(res, 400, { error: "repo must be an absolute local path without .." });
				const settings = readSettings(home);
				return sendJson(res, 200, { settings, defaults: DEFAULTS.models, spend: spendReport(settings, listJobs(home)), riskMap: riskMap(settings, repo && resolve(repo)), modelsEntry: (models && repoEntry(settings, models)) || {}, ...(await listModels()) });
			}
			case "/api/jobs": {
				const issue = s.get("issue");
				return sendJson(res, 200, listJobs(home, {
					status: s.get("status") || undefined, repo: s.get("repo") || undefined, q: s.get("q") || undefined,
					issue: issue ? Number(issue) : undefined, profile: (s.get("profile") as "crew" | "crew-plain") || undefined,
				}));
			}
			case "/api/log":
				return sendJson(res, 200, timeline(home, {
					jobId: s.get("jobId") || undefined, role: s.get("role") || undefined, repo: s.get("repo") || undefined, limit: Math.min(Number(s.get("limit")) || 200, 1000),
				}));
			case "/api/running":
				return sendJson(res, 200, runningSteps(home));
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
			case "/api/system":
				return sendJson(res, 200, {
					checks: await health.get(),
					sessions: listPiSessions(piDir),
					skills: listSkills(piRepo),
					branches: await piBranches(piRepo, exec),
				});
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
				for (const t of timers.values()) clearTimeout(t);
				for (const w of watchers) w.close();
				for (const c of clients) c.end();
				server.close(() => ok());
				server.closeAllConnections();
			}),
	};
}
