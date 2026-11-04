import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { GhExec } from "../pr.ts";
import { boardState, listWorktrees, piCommand } from "./data.ts";

export type Exec = GhExec;

export interface Check {
	id: string;
	name: string;
	status: "ok" | "warn" | "fail";
	/** Names and yes/no only. Never a secret value. */
	detail: string;
	hint?: string;
}

export interface HealthOptions {
	home: string;
	/** Pi's agent folder (auth.json, mcp.json, sessions). */
	piDir?: string;
	exec?: Exec;
	env?: Record<string, string | undefined>;
}

export const defaultPiDir = () => process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");

/** Runs a command with no shell and a short time limit. */
export const realExec: Exec = (cmd, args, o = {}) =>
	new Promise((resolve) => {
		execFile(cmd, args, { timeout: o.timeout ?? 5000, windowsHide: true, shell: false, maxBuffer: 16 * 1024 * 1024, ...(o.cwd ? { cwd: o.cwd } : {}) }, (err, stdout, stderr) => {
			const out = `${stdout}${stderr}`;
			if (!err) return resolve({ code: 0, out });
			const code = typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : -1;
			resolve({ code, out: out || err.message });
		});
	});

/** `execFile` cannot start a .cmd by itself. Known limit: a .cmd path with spaces shows as failed here only; jobs are not affected. */
export const piVersionArgs = (command: string): [string, string[]] => (command.toLowerCase().endsWith(".cmd") ? ["cmd.exe", ["/d", "/s", "/c", `${command} --version`]] : [command, ["--version"]]);

/** Is the northernaut-pi package, which brings the permission gate, in Pi's settings? Pi lists a package as a string or as `{ source }`. */
function gatePackageInstalled(piDir: string): boolean {
	const packages = readJson(join(piDir, "settings.json"))?.packages;
	return Array.isArray(packages) && packages.some((p) => /(?:^|[/\\:])northernaut-pi(?:\.git)?(?:@[^/\\]*)?[/\\]?$/.test(String(typeof p === "string" ? p : (p as { source?: unknown })?.source)));
}

const firstLine = (s: string) => s.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 120) ?? "";

function readJson(file: string): Record<string, unknown> | undefined {
	try {
		const v = JSON.parse(readFileSync(file, "utf8"));
		return v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
	} catch {
		return undefined;
	}
}

/** Provider and MCP server names only; the values are never kept. */
export function providerNames(piDir: string): string[] | undefined {
	const auth = readJson(join(piDir, "auth.json"));
	return auth ? Object.keys(auth) : undefined;
}

export function mcpServerNames(piDir: string): string[] | undefined {
	const mcp = readJson(join(piDir, "mcp.json"));
	if (!mcp) return undefined;
	const servers = (mcp.mcpServers ?? mcp.servers) as Record<string, unknown> | undefined;
	return servers && typeof servers === "object" ? Object.keys(servers) : [];
}

export async function checkHealth(o: HealthOptions): Promise<Check[]> {
	const exec = o.exec ?? realExec;
	const env = o.env ?? process.env;
	const piDir = o.piDir ?? defaultPiDir();
	const out: Check[] = [];

	const tool = async (id: string, name: string, cmd: string, args: string[], hint: string) => {
		const r = await exec(cmd, args);
		out.push(r.code === 0 ? { id, name, status: "ok", detail: firstLine(r.out) || "found" } : { id, name, status: "fail", detail: "not found or failed", hint });
	};
	await tool("pi", "Pi", ...piVersionArgs(env.CREW_PI ?? piCommand("pi")), "Install Pi and check that `pi --version` works in a terminal. If you set CREW_PI, check that command.");
	if (gatePackageInstalled(piDir)) out.push({ id: "gate", name: "Permission gate", status: "ok", detail: "northernaut-pi package in Pi's settings" });
	else if (env.CREW_PI) out.push({ id: "gate", name: "Permission gate", status: "warn", detail: "no package in Pi's settings; CREW_PI is set", hint: "Crew cannot see if your CREW_PI command loads the gate. Check it in a terminal." });
	else out.push({ id: "gate", name: "Permission gate", status: "fail", detail: "no northernaut-pi package in Pi's settings", hint: "Install the northernaut-pi package in Pi. Without it, the crew profile has no permission gate." });

	const providers = providerNames(piDir);
	out.push(
		providers?.length
			? { id: "providers", name: "Provider logins", status: "ok", detail: providers.join(", ") }
			: { id: "providers", name: "Provider logins", status: "fail", detail: "none found", hint: "Run `pi`, then /login." },
	);

	const servers = mcpServerNames(piDir);
	if (!servers) out.push({ id: "mcp", name: "MCP servers", status: "warn", detail: "no mcp.json", hint: "Add servers to mcp.json in Pi's agent folder (Arc for UI work)." });
	else if (!servers.some((s) => /arc/i.test(s))) out.push({ id: "mcp", name: "MCP servers", status: "warn", detail: servers.join(", ") || "none", hint: "Arc is not configured." });
	else out.push({ id: "mcp", name: "MCP servers", status: "ok", detail: servers.join(", ") });

	await tool("gh", "GitHub CLI", "gh", ["auth", "status"], "Run `gh auth login`.");
	const spush = await exec("git", ["config", "--get", "alias.spush"]);
	out.push(
		spush.code === 0 && spush.out.trim()
			? { id: "spush", name: "Sphinx (git spush)", status: "ok", detail: "alias set" }
			: { id: "spush", name: "Sphinx (git spush)", status: "fail", detail: "alias missing", hint: "Set up the `git spush` alias (Sphinx) before approving a push." },
	);

	const jev = !!env.TYPESAFE_API_KEY || !!providers?.some((p) => /typesafe|jev/i.test(p));
	out.push({ id: "jev", name: "Jev key", status: jev ? "ok" : "warn", detail: jev ? "set" : "missing", hint: jev ? undefined : "Set TYPESAFE_API_KEY for the permission gate classifier." });

	const names = Object.keys(env).filter((k) => k.startsWith("CREW_") && env[k]);
	out.push({ id: "env", name: "CREW_* variables", status: "ok", detail: names.join(", ") || "none set" });

	const lock = boardState(o.home);
	out.push(
		lock.locked && lock.ageMs > 3600_000
			? { id: "board-lock", name: "Board lock", status: "warn", detail: `held for ${Math.round(lock.ageMs / 60_000)} min`, hint: `If no board run is active, delete ${join(o.home, "board.lock")}.` }
			: { id: "board-lock", name: "Board lock", status: "ok", detail: lock.locked ? "a board pass is running" : "free" },
	);

	const orphans = existsSync(join(o.home, "worktrees")) ? listWorktrees(o.home).filter((w) => !w.jobId) : [];
	out.push(
		orphans.length
			? { id: "worktrees", name: "Worktrees", status: "warn", detail: `no job for: ${orphans.map((w) => w.name).join(", ")}`, hint: "Check with `git worktree list` in the repo, then remove them by hand." }
			: { id: "worktrees", name: "Worktrees", status: "ok", detail: "all belong to a job" },
	);
	return out;
}

/** Health results kept for a short time so a busy phone does not start a dozen `gh` calls. */
export class HealthCache {
	private at = 0;
	private value?: Promise<Check[]>;
	private readonly opts: HealthOptions;
	private readonly ttlMs: number;
	private readonly now: () => number;
	constructor(opts: HealthOptions, ttlMs = 30_000, now: () => number = Date.now) {
		this.opts = opts;
		this.ttlMs = ttlMs;
		this.now = now;
	}
	get(): Promise<Check[]> {
		if (!this.value || this.now() - this.at >= this.ttlMs) {
			this.at = this.now();
			this.value = checkHealth(this.opts);
		}
		return this.value;
	}
}
