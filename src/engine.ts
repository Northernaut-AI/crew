import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { prepareGateLog } from "./gate-log.ts";
import { gateWhere } from "./gate-where.ts";
import { hostClassXBase } from "./host-class-x.ts";
import { houseRulesBlock } from "./house-rules.ts";
import { ARC_TOOLS, SAFE_ARG, SAFE_PATH, validModelName } from "./config.ts";
import { removeOnExit } from "./exit-cleanup.ts";
import { isLoginAccess } from "./engines/secrets.ts";
import { npmScriptShell } from "./repo-scripts.ts";
import { sandboxBashProven, sandboxExtensionArgs, trustedGateSource } from "./gate-proof.ts";
import { ADVISORY_VARS, commandRulesSent, restrictingSent, warnNoGateMarker, warnOnce } from "./pi-markers.ts";
import { STEP_VARS } from "./step-guard.ts";
import { markerError, PiJsonCollector } from "./pi-json.ts";
export { parsePiJson, PiJsonCollector } from "./pi-json.ts";
import type { Engine, StepRequest, StepResult } from "./types.ts";

/**
 * Pi's arguments for one crew step. Crew steps get only the listed tools.
 * MCP stays off (--no-mcp) unless the list names Arc tools; then Pi keeps only the
 * MCP tools named exactly in --tools, so no other server or tool can appear.
 * Any other MCP name is refused. No tools at all (the judge's one call, #208): --no-tools.
 */
export function piArgs(sessionId: string, model: string, tools: readonly string[]): string[] {
	const mcp = tools.filter((t) => t.startsWith("mcp__"));
	const unknown = mcp.filter((t) => !(ARC_TOOLS as readonly string[]).includes(t));
	if (unknown.length) throw new Error(`Refusing MCP tools not on the Arc allowlist: ${unknown.join(", ")}`);
	if (!validModelName(model)) throw new Error(`Refusing unsafe model name for pi: ${model}`); // a leading - would be read as a flag (#82)
	return ["--mode", "json", "--session-id", sessionId, "--model", model, ...(tools.length ? ["--tools", tools.join(",")] : ["--no-tools"]), ...(mcp.length ? [] : ["--no-mcp"]), "--print"];
}

/** #186 review C1: why a sandboxed step (explicit or default; role steps, fallbacks, bench, improve) does not start without `sandboxBashProven`. */
export const SANDBOX_UNPROVEN = "This step runs in the sandbox, but crew cannot see that Pi loads northernaut-pi's sandbox-bash extension (crew-plain, a CREW_PI of your own, or Pi's settings or .pi/settings.json in the checkout turn it off), so bash would run on this machine. Crew refuses the step: install northernaut-pi in Pi with sandbox-bash on, and use the crew profile.";

/** The panel's crew-plain profile: Pi loads no package, so also not the permission gate. */
export const extensionArgs = (env: NodeJS.ProcessEnv = process.env) => (env.CREW_PI_NO_EXTENSIONS === "1" ? ["--no-extensions"] : []);

/**
 * Runs one role step as a Pi process. Pi brings the user's logins, skills, house rules,
 * permission gate and router. Each step has its own saved Pi session (`--session-id`),
 * so a step that was cut off continues in the same conversation.
 *
 * - The prompt goes in on stdin, so no prompt text passes through any shell.
 * - CREW_ROLE is set, so the permission gate blocks every outbound command (push, PR, POST)
 *   inside the step: only the crew pushes, after a human approves.
 * - CREW_ALLOWED_COMMANDS (JSON) lists the product's own commands and the test command, which the gate
 *   then allows without a human or Jev (CI, and local jobs since #69). CREW_GRANTED_COMMANDS (JSON) holds a person's
 *   one-time grants, which the gate allows only as typed (#101), CREW_TIER2_GLOBS (JSON) every Tier 2 glob crew's checks use: the job's risk map and the settings (#145, #159),
 *   and CREW_TIER2_EXCLUDE (JSON) the built-in entries the settings leave out (#143).
 * - Every argument is checked against SAFE_ARG before it reaches cmd.exe on Windows.
 */
/**
 * A step's error, with the cost the step reported before it failed (#54). A run Pi ended itself also carries Pi's `stopReason` and,
 * from the provider, `modelError` (Pi's `errorMessage`): src/flow-fallback.ts reads them to tell "this model cannot serve" (#117).
 * `markerRefused`: crew refused the step for its start-of-session markers (src/pi-markers.ts), so the job keeps no proof of the gate (#309).
 * `overBudget`: the engine stopped the step at its own budget (Claude Code `--max-budget-usd`, what the job's cap or crew's spending cap left): the flow waits the job as `over_budget`, with its place kept, never `failed`.
 */
export type StepError = Error & { cost?: number; stopReason?: string; modelError?: string; gateLog?: true; markerRefused?: true; overBudget?: true };

/** `e` as an Error that carries `cost` (when above 0), counted toward the job's cap. */
export function withCost(e: unknown, cost: number): StepError {
	const err: StepError = e instanceof Error ? e : new Error(String(e));
	if (cost > 0) err.cost = cost;
	return err;
}

/** Pi's command when CREW_PI is not set: `pi`, `pi.cmd` on Windows (spawn reaches cmd.exe only through a name ending in .cmd). */
export const defaultPiCommand = (platform: NodeJS.Platform = process.platform): string => (platform === "win32" ? "pi.cmd" : "pi");

/** Pi's agent folder: its settings.json lists the packages Pi loads. */
export const defaultPiDir = (env: NodeJS.ProcessEnv = process.env) => env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");

/** The northernaut-pi package sources, which bring the permission gate, in Pi's settings. Pi lists a package as a string or as `{ source }`. */
export function gatePackageSources(piDir: string, env: NodeJS.ProcessEnv = process.env): string[] {
	let packages: unknown;
	try {
		packages = JSON.parse(readFileSync(join(piDir, "settings.json"), "utf8"))?.packages;
	} catch {
		return [];
	}
	const sources = Array.isArray(packages) ? packages.map((p) => String(typeof p === "string" ? p : (p as { source?: unknown })?.source)) : [];
	// The name, as before; or a git source of the trusted gate repo, which a fork may name otherwise (CREW_GATE_REPO, #447).
	return sources.filter((s) => /(?:^|[/\\:])northernaut-pi(?:\.git)?(?:@[^/\\]*)?[/\\]?$/.test(s) || trustedGateSource(s, env));
}

/** Is the northernaut-pi package in Pi's settings? */
export const gatePackageInstalled = (piDir: string, env: NodeJS.ProcessEnv = process.env): boolean => gatePackageSources(piDir, env).length > 0;

/**
 * Why a step must not start with no permission gate (#48), or undefined. Plain `pi` loads the gate only through the package in
 * Pi's settings, so without it every step would run ungated while crew still reports a gate. Allowed: crew-plain on purpose
 * (CREW_PI_NO_EXTENSIONS=1), and a command of your own (CREW_PI not named pi), which crew cannot look into.
 */
export function missingGate(command: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
	if (extensionArgs(env).length || !/^pi(\.cmd|\.exe)?$/i.test(command.split(/[\\/]/).pop() ?? "")) return undefined;
	const dir = defaultPiDir(env);
	if (gatePackageInstalled(dir, env)) return undefined;
	return `Pi's settings (${join(dir, "settings.json")}) have no northernaut-pi package, so this step would run with no permission gate. Install it (pi install git:github.com/Northernaut-AI/northernaut-pi), or set CREW_PI to a command that loads it.`;
}

export class PiEngine implements Engine {
	private readonly command: string;
	private readonly timeoutMs: number;
	private readonly dropEnv: string[];
	private readonly spawnPi: typeof spawn;

	/**
	 * `dropEnv`: variables Pi (and every command it runs) must not get, e.g. the GitHub token in CI. `spawnPi`: tests only, to reach
	 * the child's streams (a Windows-only pipe error, #82).
	 */
	constructor(command = process.env.CREW_PI ?? defaultPiCommand(), timeoutMs = 45 * 60_000, dropEnv: string[] = [], spawnPi: typeof spawn = spawn) {
		if (/["%!^&|<>]/.test(command)) throw new Error(`Unsafe CREW_PI path: ${command}`);
		this.command = command;
		this.timeoutMs = timeoutMs;
		this.dropEnv = dropEnv;
		this.spawnPi = spawnPi;
	}

	runStep(request: StepRequest): Promise<StepResult> {
		// The gate log (northernaut-pi c189c06): created empty first, so crew can tell a step with no commands from a log that is gone. No file, no variable.
		const logged = request.gateLog === undefined || prepareGateLog(request.gateLog);
		if (!logged) warnOnce(`crew: could not create the gate log ${request.gateLog}; this job's gate counts are unknown`);
		const req = logged ? request : { ...request, gateLog: undefined };
		let args: string[];
		try {
			args = piArgs(req.sessionId, req.model, req.tools);
		} catch (e) {
			return Promise.reject(e);
		}
		const bad = args.find((a) => !SAFE_ARG.test(a.replace(/,/g, "")));
		if (bad) return Promise.reject(new Error(`Refusing unsafe argument for pi: ${bad}`));
		if (req.skillsDir) {
			if (!SAFE_PATH.test(req.skillsDir)) return Promise.reject(new Error(`Refusing unsafe skills path: ${req.skillsDir}`));
			args.push("--no-skills", "--skill", req.skillsDir);
		}
		if (req.noContext) args.push("--no-context-files"); // the judge (#208): no AGENTS.md or CLAUDE.md (Pi 1.4.0 and 1.5.0 have the flag)
		const noGate = missingGate(this.command);
		if (noGate) return Promise.reject(new Error(noGate));
		// ADR 0008 decision 6: a sandboxed step loads only crew's two extensions (the load marker then confirms them), never Pi's settings, packages or the checkout's.
		const sandboxExtensions = req.sandbox ? sandboxExtensionArgs() : undefined;
		if (req.sandbox && (!sandboxExtensions || !sandboxBashProven(process.env, req.cwd))) return Promise.reject(new Error(SANDBOX_UNPROVEN));
		const unsafe = sandboxExtensions?.find((a) => !SAFE_PATH.test(a));
		if (unsafe) return Promise.reject(new Error(`Refusing unsafe extension path: ${unsafe}`));
		// #186 fix round 2 (N1): the container writes this folder, so Pi must not load its .pi settings, extensions, skills, prompts or mcp.json on the host.
		if (req.sandbox) args.push("--no-approve", ...(sandboxExtensions ?? []));
		args.push(...extensionArgs());
		const rules = req.noContext ? undefined : houseRulesBlock(req.houseRules); // never for the judge (#208, #272)
		const rulesDir = rules === undefined ? undefined : houseRulesDir(rules);
		if (rulesDir) {
			if (!SAFE_PATH.test(rulesDir)) {
				rmSync(rulesDir, { recursive: true, force: true });
				return Promise.reject(new Error(`Refusing unsafe house rules path: ${rulesDir}`));
			}
			args.push("--append-system-prompt", join(rulesDir, HOUSE_RULES_FILE)); // Pi reads a file named here as the text: the rules never touch the command line
		}
		const host = hostClassXBase(req, process.env, this.command); // ADR 0040: a scrubbed environment, so class X can apply on this machine
		if (host && "why" in host) warnOnce(`crew: the repo's scripts and test runners (class X) stay with Jev in this step: ${host.why}. Log in to the provider in Pi (\`pi\`, then /login) to let crew start such a step without your environment's keys (ADR 0040).`);
		const env = stepEnv(req.listRules ? { ...req, commandRules: req.listRules } : req, host && "env" in host ? host.env : process.env, this.dropEnv); // only a Pi step sends the `gateList` value (`list: 1`); `stepEnv` is the other engines' too
		const rulesSent = commandRulesSent(env);
		const expect = { sandbox: !!req.sandbox, noBash: !req.tools.includes("bash"), restricting: restrictingSent(env), ...(rulesSent ? { rules: rulesSent } : {}) };
		const isCmd = this.command.toLowerCase().endsWith(".cmd");
		// cmd /s /c strips one outer pair of quotes, so the inner quotes keep a path with spaces intact.
		// Every argument is quoted; validation above guarantees none contains a quote or % ! ^ characters.
		const line = [this.command, ...args].map((a) => `"${a}"`).join(" ");
		const [cmd, cmdArgs] = isCmd ? ["cmd.exe", ["/d", "/s", "/c", `"${line}"`]] : [this.command, args];
		return new Promise<StepResult>((resolve, reject) => {
			const child = this.spawnPi(cmd, cmdArgs, {
				cwd: req.cwd,
				windowsHide: true,
				windowsVerbatimArguments: isCmd,
				// Own process group off Windows, so a timeout can stop everything the step started.
				detached: process.platform !== "win32",
				env,
			});
			// Pi streams every token as an event: never keep the whole stream, only what parsing needs.
			const collector = new PiJsonCollector(expect);
			// A failed or cut-off step has spent model money too: the error carries what Pi reported so far (#54).
			const logs = () => !!req.gateLog && collector.gateLogs; // the gate wrote this step's log: the gate says so, and crew gave it a file
			const fail = (e: unknown) => reject(Object.assign(withCost(e, collector.spent), logs() ? { gateLog: true as const } : {}));
			// A reject from another process: stop this step's whole process group (#55).
			req.signal?.addEventListener("abort", () => {
				killTree(child.pid);
				fail(req.signal!.reason);
			}, { once: true });
			let err = "";
			const limit = req.timeoutMs ?? this.timeoutMs;
			const timer = setTimeout(() => {
				killTree(child.pid);
				fail(new Error(`${req.role} step timed out after ${Math.round(limit / 60_000)} min`));
			}, limit);
			let refused = false;
			child.stdout.on("data", (d) => {
				collector.push(String(d));
				if (refused || !collector.refused) return;
				// The markers do not show the setup the step was asked for: stop it before it goes on.
				refused = true;
				clearTimeout(timer);
				killTree(child.pid);
				fail(markerError(collector.refused));
			});
			child.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
			child.on("error", (e) => {
				clearTimeout(timer);
				fail(e);
			});
			child.on("close", (code) => {
				clearTimeout(timer);
				try {
					if (code !== 0) return fail(collector.refused ? markerError(collector.refused) : new Error(`pi exited ${code}: ${err.slice(-500) || collector.tail}`));
					const result = collector.result();
					const advice = collector.gateAdvice(restrictingSent(env, ADVISORY_VARS));
					const note = collector.rulesNote(rulesSent);
					if (note) warnOnce(note);
					// #339: which Pi and which gate package this step used, and crew's pin: a terminal can find another `pi` than the panel. Built only
					// when the warning is written; a failure there never fails a step that finished.
					const where = () => {
						try {
							return gateWhere(this.command, env);
						} catch (e) {
							return `(crew could not check which Pi and gate this step used: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)})`;
						}
					};
					if (advice) warnOnce(advice, advice, where);
					else if (!collector.gateMarked) warnNoGateMarker(req.sessionId.split("-")[0], where); // a step's session is `<job>-<role>-r<round>`
					const done = logs() || !result.gateLog ? result : { ...result, gateLog: undefined };
					const shown = note ?? collector.liveNote(rulesSent, req.listLeft);
					resolve(shown ? { ...done, gateNote: shown } : done);
				} catch (e) {
					fail(e);
				}
			});
			// Pi may exit before it reads its prompt. The close handler reports that exit code, so the broken pipe is not a second error.
			child.stdin.on("error", (e: NodeJS.ErrnoException) => {
				if (!isClosedPipe(e)) fail(e);
			});
			child.stdin.end(req.prompt);
		}).finally(() => rulesDir && rmSync(rulesDir, { recursive: true, force: true }));
	}
}

/** A write to a Pi that already exited: EPIPE, on Windows often EOF or ECONNRESET (#82), on macOS ENOTCONN (its stdio is a socket pair). The exit code says why, so this is no error of its own. */
export const isClosedPipe = (e: NodeJS.ErrnoException): boolean => e.code === "EPIPE" || e.code === "EOF" || e.code === "ECONNRESET" || e.code === "ENOTCONN";

const HOUSE_RULES_FILE = "house-rules.md";
/** A new folder with the rules block in a file (Pi's `--append-system-prompt` takes a file's contents). Only crew can write it (mode 0700 folder); the step removes it when it ends, before it returns. */
function houseRulesDir(block: string): string {
	const dir = mkdtempSync(join(tmpdir(), "crew-house-rules-"));
	writeFileSync(join(dir, HOUSE_RULES_FILE), block, { mode: 0o600 });
	return dir;
}

let emptyGhConfig: string | undefined;
/** A new empty folder; a read-only temp folder gets a path that does not exist, which gh reads as empty too. */
function emptyDir(): string {
	try {
		return removeOnExit(mkdtempSync(join(tmpdir(), "crew-no-gh-")));
	} catch {
		return join(tmpdir(), `crew-no-gh-${process.pid}-${Date.now()}`);
	}
}

/**
 * Every step's git (#211, local steps as CI's, #47): an empty credential helper list (an empty value resets it, at command-line scope, so it
 * beats every config file, Apple's and Git Credential Manager's included), no `core.askPass` from your config (review I3; GIT_ASKPASS and
 * SSH_ASKPASS are dropped as `isLoginAccess`), no generic `http.extraHeader` (a header with a token) and no terminal prompt. Crew's own push
 * runs in crew's process and keeps yours. Defence in depth, not a boundary: a URL-scoped header, a token in a URL, ssh keys stay (security.md).
 * One variable with a non-empty value: Windows and some shells drop an empty one. Crew's own: the step's own GIT_CONFIG_* are gone (#209).
 */
export const NO_GIT_LOGIN = { GIT_CONFIG_PARAMETERS: "'credential.helper=' 'core.askPass=' 'http.extraHeader='", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
/** Code a worker wrote that crew runs on the host, outside the gate (the test command, review I5): no way to log in as you that a step lacks, `NO_GIT_LOGIN`. */
export const withoutGitLogin = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...Object.fromEntries(Object.entries(env).filter(([k]) => !isLoginAccess(k))), ...NO_GIT_LOGIN });

/**
 * No GitHub login of yours, for a step that drops tokens (CI, also run locally with --ci): dropping GH_TOKEN left gh's keyring login
 * working (#47). gh gets an empty config folder (not logged in), and no ssh keys (every step already has no ssh agent or askpass, #209,
 * and no credential helper, `NO_GIT_LOGIN`). Defence in depth: the gate still blocks outbound commands.
 */
function noGitHubLogin(rest: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return { ...rest, GH_CONFIG_DIR: (emptyGhConfig ??= emptyDir()), ...NO_GITHUB_LOGIN };
}
/** No ssh key or agent for git (`noGitHubLogin`); the gate keeps a copy for its class X check (northernaut-pi ADR 0008 decision 4.5), and a test keeps the two equal. */
export const NO_GITHUB_LOGIN = { GIT_SSH_COMMAND: "ssh -F none -o IdentitiesOnly=yes -o IdentityFile=none -o IdentityAgent=none -o BatchMode=yes" };

/**
 * The step's environment: crew's own minus `dropEnv` and every way to log in as you that is no secret by name (`isLoginAccess`, #209: the ssh agent,
 * askpass and credential helpers; every engine's steps come through here), with no git credential helper or prompt (`NO_GIT_LOGIN`, #211), plus CREW_ROLE. A step that drops tokens also gets no GitHub login.
 * CREW_ALLOWED_COMMANDS, CREW_GRANTED_COMMANDS, CREW_TIER2_GLOBS, CREW_TIER2_EXCLUDE, CREW_GATE_LOG (the job's log in the crew home, `gateLogPath`), CREW_SANDBOX/CREW_SANDBOX_ROOT and CREW_JEV_CHANNEL/CREW_JEV_TOKEN (the Claude Code engine's Jev broker, #205) come only from the job,
 * never from crew's own environment (a value in your shell would reach every step). A step with repo scripts (#176, `scriptShell`) gets
 * npm_config_script_shell set to npm's default shell (`npmScriptShell`), so no `.npmrc`, the worktree's or yours, can point `npm run` at another
 * program. The durable engine uses it too, for its commands (#206). A `.npmrc` `node-options` can still run worker code (the trust of #69).
 */
export function stepEnv(req: StepRequest, base: NodeJS.ProcessEnv, dropEnv: string[], platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
	const fromJob = STEP_VARS; // also the signs of a step for the person-only commands (src/step-guard.ts)
	// Windows reads `crew_tier2_exclude` as CREW_TIER2_EXCLUDE: there a name in any letter case is the same variable (#82).
	const name = (k: string) => (platform === "win32" ? k.toUpperCase() : k);
	const dropped = new Set([...dropEnv, ...fromJob].map(name));
	// With repo scripts (#176) npm's script shell is crew's: env beats a .npmrc, and npm reads any letter case of the name, with `_` or `-`.
	// No RIPGREP_CONFIG_PATH: your rg config (`--no-ignore`) would make Claude Code's Grep (system rg) read ignored files the gate counts as skipped.
	const kept = Object.fromEntries(Object.entries(base).filter(([k]) => !dropped.has(name(k)) && name(k) !== "RIPGREP_CONFIG_PATH" && !isLoginAccess(k) && !(req.scriptShell && /^npm_config_script[-_]shell$/i.test(k))));
	const comSpec = Object.entries(base).find(([k]) => k.toLowerCase() === "comspec")?.[1];
	return {
		...(dropEnv.length ? noGitHubLogin(kept) : kept),
		...NO_GIT_LOGIN,
		CREW_ROLE: req.role,
		...(req.allowedCommands ? { CREW_ALLOWED_COMMANDS: JSON.stringify(req.allowedCommands) } : {}),
		...(req.grantedCommands?.length ? { CREW_GRANTED_COMMANDS: JSON.stringify(req.grantedCommands) } : {}),
		...(req.tier2Globs?.length ? { CREW_TIER2_GLOBS: JSON.stringify(req.tier2Globs) } : {}),
		...(req.tier2Exclude?.length ? { CREW_TIER2_EXCLUDE: JSON.stringify(req.tier2Exclude) } : {}),
		...(req.tier2Off ? { CREW_TIER2_OFF: "1" } : {}),
		...(req.gateLog ? { CREW_GATE_LOG: req.gateLog } : {}),
		...(req.commandRules ? { CREW_COMMAND_RULES: req.commandRules } : {}),
		...(req.sandbox ? { CREW_SANDBOX: req.sandbox.name, CREW_SANDBOX_ROOT: req.sandbox.root } : {}),
		...(req.scriptShell ? { npm_config_script_shell: npmScriptShell(platform, comSpec) } : {}),
	};
}

/**
 * Stops what a process that already exited left running: a server the tests started still holds the pipes and its port (#76).
 * On Windows, taskkill /t finds children only through a live parent, so the tree is rebuilt from ParentProcessId, keeping only
 * processes started after `since`: a pid reused since then by another program's tree is left alone.
 */
export function killOrphans(pid: number | undefined, since: number): void {
	if (!pid || process.platform !== "win32") return killTree(pid);
	const script = `$t=[DateTimeOffset]::FromUnixTimeMilliseconds(${Math.floor(since)}).UtcDateTime; $all=@(Get-CimInstance Win32_Process); $ids=@(${pid}); do { $n=$ids.Count; $ids += @($all | Where-Object { ($ids -contains $_.ParentProcessId) -and ($ids -notcontains $_.ProcessId) -and ($_.CreationDate.ToUniversalTime() -ge $t) } | ForEach-Object { $_.ProcessId }) } while ($ids.Count -gt $n); $ids | Select-Object -Skip 1 | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }`;
	spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, stdio: "ignore" }).on("error", () => undefined); // best effort: no PowerShell, nothing stopped
}

/** Stops a step and everything it started (a hung test command, for example). */
export function killTree(pid: number | undefined): void {
	if (!pid) return;
	if (process.platform === "win32") spawn("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
	else {
		try {
			process.kill(-pid, "SIGKILL");
		} catch {
			// already gone
		}
	}
}
