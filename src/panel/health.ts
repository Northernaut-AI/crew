import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULTS, layerModels, piRepoDir } from "../config.ts";
import { defaultPiDir, gatePackageInstalled } from "../engine.ts";
import { allowedSkills, CLAUDE_TOOLS, claudeLoginHint, claudeTools, defaultClaudeCommand, hasClaudeLogin } from "../engines/claude.ts";
import { copyAllowedSkills } from "../engines/claude-skills.ts";
import { missingGateRules } from "../engines/durable-gate.ts";
import type { GhExec } from "../pr.ts";
import { type ClaudeSettings, type CrewSettings, readSettings } from "../settings.ts";
import { STEP_VARS } from "../step-guard.ts";
import { layersRulesProblem } from "../decisions.ts";
import { type GateRulesFrom, gateRulesSource, installedGateRoots, sandboxBashProven } from "../gate-proof.ts";
import { rulesAgeProblem } from "../rules-age.ts";
import { type DockerCli, probeDocker } from "../sandbox.ts";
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
	/** Pi's agent folder (settings.json, mcp.json). Crew never reads Pi's auth.json (#207). */
	piDir?: string;
	exec?: Exec;
	env?: Record<string, string | undefined>;
	/** The northernaut-pi checkout, where the gate's rules are looked for last. Default `piRepoDir()`. */
	piRepo?: string;
	/** The northernaut-pi folder whose rules the layers read. Default `gateRulesRepo()`. */
	layersRepo?: string;
	/** Where `~/.claude` is, for your allowlisted Claude Code skills (#195). Default: your home. */
	userHome?: string;
}

export { defaultPiDir };

/** Runs a command with no shell and a short time limit. A spawn that throws at once (a .cmd on Windows: EINVAL, #227) is a failed result, never a rejection. */
export const realExec: Exec = (cmd, args, o = {}) =>
	new Promise((resolve) => {
		try {
			execFile(cmd, args, { timeout: o.timeout ?? 5000, windowsHide: true, shell: false, maxBuffer: 16 * 1024 * 1024, ...(o.cwd ? { cwd: o.cwd } : {}) }, (err, stdout, stderr) => {
				const out = `${stdout}${stderr}`;
				if (!err) return resolve({ code: 0, out });
				const code = typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : -1;
				resolve({ code, out: out || err.message });
			});
		} catch (e) {
			resolve({ code: -1, out: e instanceof Error ? e.message : String(e) });
		}
	});

/** `execFile` cannot start a .cmd by itself. Known limit: a .cmd path with spaces shows as failed here only; jobs are not affected. */
export const piCommandArgs = (command: string, args: string[]): [string, string[]] => (command.toLowerCase().endsWith(".cmd") ? ["cmd.exe", ["/d", "/s", "/c", `${command} ${args.join(" ")}`]] : [command, args]);
export const piVersionArgs = (command: string): [string, string[]] => piCommandArgs(command, ["--version"]);

/**
 * Whether Pi has a login for `provider`: `pi auth check --provider <p> --json --no-refresh` says `ready` (#207, #212). Never `--credentials`.
 * `--no-refresh`: Pi only reads its auth file (no lock, no write, no token refresh over the network, which a 5 s kill could cut off). Only the
 * status is read, and Pi's output is never shown. Crew never opens Pi's auth file.
 */
async function piLoginReady(exec: Exec, env: Record<string, string | undefined>, provider: string): Promise<boolean> {
	const r = await exec(...piCommandArgs(env.CREW_PI ?? piCommand("pi"), ["auth", "check", "--provider", provider, "--json", "--no-refresh"]));
	// `out` has stderr too: a line of Pi's JSON must say ready.
	return r.code === 0 && r.out.split(/\r?\n/).some((l) => {
		try {
			return JSON.parse(l)?.status === "ready";
		} catch {
			return false;
		}
	});
}

/** Where Jev gets its key, as the engines find it (#205, #207): TYPESAFE_API_KEY, else Pi's TypeSafe login (`piLoginReady`). */
async function jevFrom(exec: Exec, env: Record<string, string | undefined>): Promise<"TYPESAFE_API_KEY" | "Pi's login" | undefined> {
	if (env.TYPESAFE_API_KEY) return "TYPESAFE_API_KEY";
	return (await piLoginReady(exec, env, "typesafe")) ? "Pi's login" : undefined;
}

/**
 * The providers of the models jobs run with by crew's settings, for Pi's login row (#212): each role's model and fallback after the global
 * models, and after each folder's on top (`layerModels`), so a default that the settings replace for every role is not asked. A repo's
 * `.crew.json` is not read here. A name with no `provider/` part names no provider. With the Claude Code engine, `anthropic` is left out:
 * its steps log in through Claude Code (the Claude Code login row).
 */
export function configuredProviders(settings: CrewSettings, claude: boolean): string[] {
	const stacks = [[settings.models], ...Object.values(settings.repos ?? {}).map((r) => [settings.models, r.models])];
	const lists = [settings.modelChoices, ...Object.values(settings.repos ?? {}).map((r) => r.modelChoices)].flatMap((c) => Object.values(c ?? {}).flat()); // a folder's too (#353)
	const picks = lists.length > 0; // the picker runs only with lists, and may run a job on any of them (ADR 0037)
	const used = (byRole: Partial<Record<string, string>>) => Object.entries(byRole).filter(([role]) => picks || role !== "picker").map(([, m]) => m);
	const models = [...stacks.flatMap((layers) => {
		const { models, fallbacks } = layerModels(DEFAULTS.models, layers, "settings.json");
		return [...used(models), ...used(fallbacks)];
	}), ...lists];
	return [...new Set(models.flatMap((m) => (m?.includes("/") ? [m.split("/")[0]] : [])))].filter((p) => !(claude && p === "anthropic")).sort();
}

/** The "Provider logins" row: Pi's login for each provider of the configured models, by name and ready or not only. */
async function providersCheck(exec: Exec, env: Record<string, string | undefined>, providers: string[]): Promise<Check> {
	const ready = await Promise.all(providers.map((p) => piLoginReady(exec, env, p)));
	const missing = providers.filter((_, i) => !ready[i]);
	const [id, name] = ["providers", "Provider logins"];
	if (!missing.length) return { id, name, status: "ok", detail: `ready in Pi: ${providers.join(", ") || "none needed"}` };
	return { id, name, status: "warn", detail: `not ready in Pi: ${missing.join(", ")}${missing.length < providers.length ? `; ready: ${providers.filter((p) => !missing.includes(p)).join(", ")}` : ""}`, hint: `Steps on their models fail. Log in with \`pi\`, then /login, or set the provider's API key variable for crew.` };
}

const JEV_HINT = "Set TYPESAFE_API_KEY, or log in to TypeSafe in Pi (`pi`, then /login), so the gate can ask Jev about commands its rules cannot check.";

/** Whether Claude Code steps get Jev (#205), where ClaudeEngine finds its key (`jevFrom`). */
const claudeJevCheck = (from: string | undefined): Check => from ? { id: "claude-jev", name: "Claude Code Jev", status: "ok", detail: `Jev: from ${from}` }
	: { id: "claude-jev", name: "Claude Code Jev", status: "warn", detail: "Jev: not available (steps park on unchecked commands)", hint: JEV_HINT };

export const firstLine = (s: string) => s.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 120) ?? "";

function readJson(file: string): Record<string, unknown> | undefined {
	try {
		const v = JSON.parse(readFileSync(file, "utf8"));
		return v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
	} catch {
		return undefined;
	}
}

/** MCP server names only; the values are never kept. */
export function mcpServerNames(piDir: string): string[] | undefined {
	const mcp = readJson(join(piDir, "mcp.json"));
	if (!mcp) return undefined;
	const servers = (mcp.mcpServers ?? mcp.servers) as Record<string, unknown> | undefined;
	return servers && typeof servers === "object" ? Object.keys(servers) : [];
}

const RULES = ["extensions", "lib", "gate-rules.ts"];

/** The gate rules file crew loads (`gateRulesSource`, the one resolver, #221), or undefined. `dev`: the checkout looked for last. */
export function gateRulesFile(piDir: string, dev: string, env: Record<string, string | undefined> = {}): string | undefined {
	const file = join(gateRulesSource({ ...env, PI_CODING_AGENT_DIR: piDir }, dev).dir, ...RULES);
	return existsSync(file) ? file : undefined;
}

const FROM_LABEL: Record<GateRulesFrom, string> = { CREW_PI_REPO: "CREW_PI_REPO", package: "the northernaut-pi package Pi runs", dev: "your northernaut-pi checkout" };
/**
 * Where crew's gate rules come from (#221): the source and its commit, and every other copy (an installed or local-path package, the dev
 * checkout) whose commit differs, which crew does not use. `exec` runs `git rev-parse`; no git: the commit is not named.
 */
async function rulesSource(exec: Exec, piDir: string, dev: string, env: Record<string, string | undefined>): Promise<{ found: string; file: string | undefined; older: string | undefined }> {
	const e = { ...env, PI_CODING_AGENT_DIR: piDir };
	const src = gateRulesSource(e, dev);
	const commit = async (d: string) => {
		const r = await exec("git", ["-C", d, "rev-parse", "--short", "HEAD"]);
		return r.code === 0 ? firstLine(r.out) || undefined : undefined;
	};
	const mine = await commit(src.dir);
	const others = [...new Set([...installedGateRoots(e), resolve(dev)])].filter((d) => resolve(d) !== resolve(src.dir) && existsSync(join(d, ...RULES)));
	const differ = (await Promise.all(others.map(async (d) => ({ d, c: await commit(d) })))).filter((o) => o.c !== mine);
	const found = `from ${FROM_LABEL[src.from]} (${src.dir}${mine ? `, commit ${mine}` : ""})${differ.map((o) => `; ${o.d} differs (${o.c ? `commit ${o.c}` : "commit unknown"}): crew does not use it`).join("")}`;
	return { found, file: gateRulesFile(piDir, dev, env), older: await rulesAgeProblem(exec, src.dir, dev) };
}
/** A rules check, a warning when the source is older than the dev checkout or crew's pin (#221 final review I2). */
const withAge = (c: Check, older: string | undefined): Check => (older ? { ...c, status: c.status === "fail" ? "fail" : "warn", detail: `${c.detail}; ${older}` } : c);

/** Whether the gate crew loads has the contract crew needs (northernaut-pi ab2a368, #22), by the check DurableEngine makes. Health only: no step is refused. */
async function gateCheck(exec: Exec, piDir: string, dev: string, env: Record<string, string | undefined>): Promise<Check> {
	const { found, file, older } = await rulesSource(exec, piDir, dev, env);
	return withAge(await rulesCheck("gate", "Permission gate", found, file), older);
}

/** The check of one gate rules file; `found`: where crew found the gate. */
async function rulesCheck(id: string, name: string, found: string, file: string | undefined): Promise<Check> {
	if (!file) return { id, name, status: "ok", detail: `${found}; needs northernaut-pi ab2a368 or later; crew could not check the version` };
	let missing: string[];
	try {
		// The modified time in the URL: a gate updated while the panel runs is read again, not taken from the import cache.
		missing = missingGateRules(await import(`${pathToFileURL(file).href}?mtime=${statSync(file).mtimeMs}`));
	} catch (e) {
		return { id, name, status: "warn", detail: `${found}; could not read ${file}`, hint: `${e instanceof Error ? e.message : String(e)}`.slice(0, 200) };
	}
	if (!missing.length) return { id, name, status: "ok", detail: `${found}; ab2a368 or later (${file})` };
	return {
		id, name, status: "warn",
		detail: `${found}, but the gate (${file}) is older than northernaut-pi ab2a368: update it`,
		hint: "With an older gate a crew step can read crew's own state by a relative path (the panel token too), a one-time grant is ignored (the command is refused again), and the Tier 2 paths in the settings stop only crew's own checks, not a worker step. Update the package (`pi update`) or your northernaut-pi checkout.",
	};
}

/**
 * Your allowlisted Claude Code skills (#195), checked as a step's start checks them: the folders (`allowedSkills`, with no project here)
 * and a copy of each skill (`copyAllowedSkills`, into a folder deleted after), with every crew tool, since the role is not known here.
 */
export function claudePluginsCheck(claude: ClaudeSettings | undefined, home: string, userHome: string): Check {
	const [id, name] = ["claude-plugins", "Claude Code skills"];
	const dir = mkdtempSync(join(tmpdir(), "crew-skills-check-"));
	try {
		const skills = allowedSkills(claude, { home, userHome });
		copyAllowedSkills(skills, dir, "crew-roles", claudeTools(Object.keys(CLAUDE_TOOLS)), []);
		return { id, name, status: "ok", detail: `crew-roles${skills.length ? `; yours: ${skills.map((x) => x.name).join(", ")}` : ""}` };
	} catch (e) {
		return { id, name, status: "fail", detail: (e instanceof Error ? e.message : String(e)).slice(0, 300), hint: "Every Claude Code step refuses to start until this is fixed: check claude.pluginDirs, claude.skillDirs and claude.skills in settings.json." };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** crew's settings; a broken settings.json does not stop the health check. */
function settingsOrNone(home: string): CrewSettings {
	try {
		return readSettings(home);
	} catch {
		return {};
	}
}

/**
 * Claude Code (#172, #195), when chosen (`CREW_ENGINE=claude` or `settings.json`) or `claude` runs: its version, whether crew's own config
 * folder has a login (by the file's existence only, never its content; macOS keeps it in the Keychain), the gate rules ClaudeEngine copies
 * from the northernaut-pi checkout, Jev, and the plugin folders by name.
 */
async function claudeChecks(exec: Exec, env: Record<string, string | undefined>, home: string, piDir: string, dev: string, jev: string | undefined, userHome: string): Promise<Check[]> {
	const settings = settingsOrNone(home);
	const r = await exec(...piVersionArgs(env.CREW_CLAUDE ?? defaultClaudeCommand(env)));
	const chosen = env.CREW_ENGINE === "claude" || settings.engine === "claude" || Boolean(settings.claude?.skills?.length);
	if (r.code !== 0 && !chosen) return [];
	const dir = join(home, "claude");
	const login = hasClaudeLogin(dir);
	const rules = await rulesSource(exec, piDir, dev, env); // the gate rules Claude Code steps copy: the ones Pi runs (#221)
	return [
		r.code === 0 ? { id: "claude", name: "Claude Code", status: "ok", detail: firstLine(r.out) || "found" } : { id: "claude", name: "Claude Code", status: "fail", detail: "not found or failed", hint: "CREW_ENGINE=claude needs Claude Code: install it, or set CREW_CLAUDE to its path." },
		login === undefined ? { id: "claude-login", name: "Claude Code login", status: "warn", detail: `macOS keeps it in the Keychain; crew cannot check ${dir}`, hint: claudeLoginHint(dir) }
			: login ? { id: "claude-login", name: "Claude Code login", status: "ok", detail: `found in ${dir}` } : { id: "claude-login", name: "Claude Code login", status: "fail", detail: `none in ${dir}`, hint: claudeLoginHint(dir) },
		rules.file ? withAge(await rulesCheck("claude-gate", "Claude Code gate rules", rules.found, rules.file), rules.older)
			: { id: "claude-gate", name: "Claude Code gate rules", status: "fail", detail: `no gate rules ${rules.found}`, hint: "Claude Code steps copy the gate rules Pi runs: install the northernaut-pi package in Pi, or set CREW_PI_REPO to a checkout." },
		claudeJevCheck(jev),
		claudePluginsCheck(settings.claude, home, userHome),
	];
}

/**
 * The "Sandbox" row (#186): whether new local jobs get the Docker sandbox, as a job's first step decides: settings.json `sandbox`, the engine
 * new jobs start on (`engine`: Claude Code and durable have none), the proof that Pi loads sandbox-bash (`proven`, review M2; a repo's own
 * `.pi/settings.json` can still turn it off there), and Docker (`probeDocker`, the jobs' own probe).
 */
export async function sandboxCheck(exec: Exec, setting: CrewSettings["sandbox"], engine = "pi", proven = true): Promise<Check> {
	const [id, name] = ["sandbox", "Sandbox"];
	if (setting === "off") return { id, name, status: "ok", detail: "off: set in Settings (a repo's .crew.json sandbox still turns it on there)" };
	const off = (why: string, fix: string): Check => setting === "on"
		? { id, name, status: "fail", detail: `on in Settings, but ${why}: local jobs fail before their first step`, hint: `${fix}, or remove "sandbox": "on" from crew's settings.json.` }
		: { id, name, status: "warn", detail: `off: ${why}`, hint: `Local jobs run without the sandbox, each with a note. ${fix}, or set "sandbox": "off" in crew's settings.json.` };
	if (engine !== "pi") return off(`the ${engine === "claude" ? "Claude Code" : engine} engine cannot use the sandbox`, "Start new jobs on the northernaut-pi engine");
	if (!proven) return off("crew cannot see northernaut-pi's sandbox-bash extension in Pi's settings", "Install northernaut-pi in Pi with sandbox-bash on (no filter that drops extensions/sandbox-bash.ts)");
	const docker: DockerCli = {
		run: async (args) => {
			const r = await exec("docker", args); // stdout then stderr in one: the version is its first line
			return { code: r.code, stdout: firstLine(r.out), stderr: r.out };
		},
	};
	const probe = await probeDocker(docker);
	if ("version" in probe) return { id, name, status: "ok", detail: `on (Docker ${probe.version})` };
	return off(probe.problem, probe.problem === "Docker is not installed" ? "Install Docker Desktop (on Windows with the WSL 2 backend)" : "Start Docker Desktop (on Windows with the WSL 2 backend)");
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
	const dev = o.piRepo ?? piRepoDir();
	if (gatePackageInstalled(piDir)) out.push(await gateCheck(exec, piDir, dev, env));
	else if (env.CREW_PI) out.push({ id: "gate", name: "Permission gate", status: "warn", detail: "no package in Pi's settings; CREW_PI is set", hint: "Crew cannot see if your CREW_PI command loads the gate. Check it in a terminal." });
	else out.push({ id: "gate", name: "Permission gate", status: "fail", detail: "no northernaut-pi package in Pi's settings", hint: "Install the northernaut-pi package in Pi. Without it, the crew profile has no permission gate." });
	const old = await layersRulesProblem(o.layersRepo ?? gateRulesSource({ ...env, PI_CODING_AGENT_DIR: piDir }, dev).dir); // review N2: too old or missing rules turn the layers and Jev off, never silently
	out.push(old ? { id: "layers", name: "Answers before you", status: "warn", detail: old, hint: "With these rules crew's judge, your earlier answers, deny and continue and Jev allow nothing: every command the gate cannot read waits for you." } : { id: "layers", name: "Answers before you", status: "ok", detail: "the gate rules Pi runs are northernaut-pi 59840fb or later" });

	const servers = mcpServerNames(piDir);
	if (!servers) out.push({ id: "mcp", name: "MCP servers", status: "warn", detail: "no mcp.json", hint: "Add servers to mcp.json in Pi's agent folder (Arc for UI work)." });
	else if (!servers.some((s) => /arc/i.test(s))) out.push({ id: "mcp", name: "MCP servers", status: "warn", detail: servers.join(", ") || "none", hint: "Arc is not configured." });
	else out.push({ id: "mcp", name: "MCP servers", status: "ok", detail: servers.join(", ") });

	await tool("gh", "GitHub CLI", "gh", ["auth", "status"], "Run `gh auth login`.");
	const jev = await jevFrom(exec, env);
	const settings = settingsOrNone(o.home);
	out.push(await sandboxCheck(exec, settings.sandbox, env.CREW_ENGINE ?? settings.engine, sandboxBashProven({ ...env, PI_CODING_AGENT_DIR: piDir })));
	out.push(await providersCheck(exec, env, configuredProviders(settings, (env.CREW_ENGINE ?? settings.engine) === "claude")));
	out.push(...(await claudeChecks(exec, env, o.home, piDir, dev, jev, o.userHome ?? homedir())));
	out.push({ id: "jev", name: "Jev key", status: jev ? "ok" : "warn", detail: jev ? `from ${jev}` : "missing", hint: jev ? undefined : JEV_HINT });

	const names = Object.keys(env).filter((k) => k.startsWith("CREW_") && env[k]);
	// A step variable, even empty, makes crew refuse every person-only command the panel starts (src/step-guard.ts).
	const stepVars = STEP_VARS.filter((k) => env[k] !== undefined);
	out.push(stepVars.length
		? { id: "env", name: "CREW_* variables", status: "warn", detail: `${stepVars.join(", ")} set: crew takes this panel for a crew step and refuses approve, run, resume and the other actions for you`, hint: `Start crew panel from a shell without ${stepVars.join(", ")} (unset ${stepVars.join(" ")}).` }
		: { id: "env", name: "CREW_* variables", status: "ok", detail: names.join(", ") || "none set" });

	const lock = boardState(o.home);
	out.push(
		lock.locked && lock.ageMs > 3600_000
			? { id: "board-lock", name: "Board lock", status: "warn", detail: `held for ${Math.round(lock.ageMs / 60_000)} min`, hint: `If no board run is active, delete ${lock.file}.` }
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
