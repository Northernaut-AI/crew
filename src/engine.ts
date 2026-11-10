import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { ARC_TOOLS, SAFE_ARG, SAFE_PATH, validModelName } from "./config.ts";
import { MAX_ASK_CHARS, Refusals } from "./engines/durable-gate.ts";
import { isLoginAccess } from "./engines/secrets.ts";
import { npmScriptShell } from "./repo-scripts.ts";
import { sandboxBashProven } from "./gate-proof.ts";
import { STEP_VARS } from "./step-guard.ts";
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
 */
export type StepError = Error & { cost?: number; stopReason?: string; modelError?: string };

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
export function gatePackageSources(piDir: string): string[] {
	let packages: unknown;
	try {
		packages = JSON.parse(readFileSync(join(piDir, "settings.json"), "utf8"))?.packages;
	} catch {
		return [];
	}
	const sources = Array.isArray(packages) ? packages.map((p) => String(typeof p === "string" ? p : (p as { source?: unknown })?.source)) : [];
	return sources.filter((s) => /(?:^|[/\\:])northernaut-pi(?:\.git)?(?:@[^/\\]*)?[/\\]?$/.test(s));
}

/** Is the northernaut-pi package in Pi's settings? */
export const gatePackageInstalled = (piDir: string): boolean => gatePackageSources(piDir).length > 0;

/**
 * Why a step must not start with no permission gate (#48), or undefined. Plain `pi` loads the gate only through the package in
 * Pi's settings, so without it every step would run ungated while crew still reports a gate. Allowed: crew-plain on purpose
 * (CREW_PI_NO_EXTENSIONS=1), and a command of your own (CREW_PI not named pi), which crew cannot look into.
 */
export function missingGate(command: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
	if (extensionArgs(env).length || !/^pi(\.cmd|\.exe)?$/i.test(command.split(/[\\/]/).pop() ?? "")) return undefined;
	const dir = defaultPiDir(env);
	if (gatePackageInstalled(dir)) return undefined;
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

	runStep(req: StepRequest): Promise<StepResult> {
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
		if (req.sandbox && !sandboxBashProven(process.env, req.cwd)) return Promise.reject(new Error(SANDBOX_UNPROVEN));
		args.push(...extensionArgs());
		const isCmd = this.command.toLowerCase().endsWith(".cmd");
		// cmd /s /c strips one outer pair of quotes, so the inner quotes keep a path with spaces intact.
		// Every argument is quoted; validation above guarantees none contains a quote or % ! ^ characters.
		const line = [this.command, ...args].map((a) => `"${a}"`).join(" ");
		const [cmd, cmdArgs] = isCmd ? ["cmd.exe", ["/d", "/s", "/c", `"${line}"`]] : [this.command, args];
		return new Promise((resolve, reject) => {
			const child = this.spawnPi(cmd, cmdArgs, {
				cwd: req.cwd,
				windowsHide: true,
				windowsVerbatimArguments: isCmd,
				// Own process group off Windows, so a timeout can stop everything the step started.
				detached: process.platform !== "win32",
				env: stepEnv(req, process.env, this.dropEnv),
			});
			// Pi streams every token as an event: never keep the whole stream, only what parsing needs.
			const collector = new PiJsonCollector();
			// A failed or cut-off step has spent model money too: the error carries what Pi reported so far (#54).
			const fail = (e: unknown) => reject(withCost(e, collector.spent));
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
			child.stdout.on("data", (d) => collector.push(String(d)));
			child.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
			child.on("error", (e) => {
				clearTimeout(timer);
				fail(e);
			});
			child.on("close", (code) => {
				clearTimeout(timer);
				try {
					if (code !== 0) return fail(new Error(`pi exited ${code}: ${err.slice(-500) || collector.tail}`));
					const result = collector.result();
					resolve(result);
				} catch (e) {
					fail(e);
				}
			});
			// Pi may exit before it reads its prompt. The close handler reports that exit code, so the broken pipe is not a second error.
			child.stdin.on("error", (e: NodeJS.ErrnoException) => {
				if (!isClosedPipe(e)) fail(e);
			});
			child.stdin.end(req.prompt);
		});
	}
}

/** A write to a Pi that already exited: EPIPE, or on Windows often EOF or ECONNRESET (#82). The exit code says why, so this is no error of its own. */
export const isClosedPipe = (e: NodeJS.ErrnoException): boolean => e.code === "EPIPE" || e.code === "EOF" || e.code === "ECONNRESET";

let emptyGhConfig: string | undefined;
/** A new empty folder; a read-only temp folder gets a path that does not exist, which gh reads as empty too. */
function emptyDir(): string {
	try {
		return mkdtempSync(join(tmpdir(), "crew-no-gh-"));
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
const NO_GIT_LOGIN = { GIT_CONFIG_PARAMETERS: "'credential.helper=' 'core.askPass=' 'http.extraHeader='", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
/** Code a worker wrote that crew runs on the host, outside the gate (the test command, review I5): no way to log in as you that a step lacks, `NO_GIT_LOGIN`. */
export const withoutGitLogin = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...Object.fromEntries(Object.entries(env).filter(([k]) => !isLoginAccess(k))), ...NO_GIT_LOGIN });

/**
 * No GitHub login of yours, for a step that drops tokens (CI, also run locally with --ci): dropping GH_TOKEN left gh's keyring login
 * working (#47). gh gets an empty config folder (not logged in), and no ssh keys (every step already has no ssh agent or askpass, #209,
 * and no credential helper, `NO_GIT_LOGIN`). Defence in depth: the gate still blocks outbound commands.
 */
function noGitHubLogin(rest: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return {
		...rest,
		GH_CONFIG_DIR: (emptyGhConfig ??= emptyDir()),
		GIT_SSH_COMMAND: "ssh -F none -o IdentitiesOnly=yes -o IdentityFile=none -o IdentityAgent=none -o BatchMode=yes",
	};
}

/**
 * The step's environment: crew's own minus `dropEnv` and every way to log in as you that is no secret by name (`isLoginAccess`, #209: the ssh agent,
 * askpass and credential helpers; every engine's steps come through here), with no git credential helper or prompt (`NO_GIT_LOGIN`, #211), plus CREW_ROLE. A step that drops tokens also gets no GitHub login.
 * CREW_ALLOWED_COMMANDS, CREW_GRANTED_COMMANDS, CREW_TIER2_GLOBS, CREW_TIER2_EXCLUDE, CREW_SANDBOX/CREW_SANDBOX_ROOT and CREW_JEV_CHANNEL/CREW_JEV_TOKEN (the Claude Code engine's Jev broker, #205) come only from the job,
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
	const kept = Object.fromEntries(Object.entries(base).filter(([k]) => !dropped.has(name(k)) && !isLoginAccess(k) && !(req.scriptShell && /^npm_config_script[-_]shell$/i.test(k))));
	const comSpec = Object.entries(base).find(([k]) => k.toLowerCase() === "comspec")?.[1];
	return {
		...(dropEnv.length ? noGitHubLogin(kept) : kept),
		...NO_GIT_LOGIN,
		CREW_ROLE: req.role,
		...(req.allowedCommands ? { CREW_ALLOWED_COMMANDS: JSON.stringify(req.allowedCommands) } : {}),
		...(req.grantedCommands?.length ? { CREW_GRANTED_COMMANDS: JSON.stringify(req.grantedCommands) } : {}),
		...(req.tier2Globs?.length ? { CREW_TIER2_GLOBS: JSON.stringify(req.tier2Globs) } : {}),
		...(req.tier2Exclude?.length ? { CREW_TIER2_EXCLUDE: JSON.stringify(req.tier2Exclude) } : {}),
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

interface PiEvent {
	type?: string;
	message?: { role?: string; content?: unknown; stopReason?: string; errorMessage?: string; usage?: { cost?: { total?: number } } };
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.filter((b: { type?: string }) => b?.type === "text").map((b: { text?: string }) => b.text ?? "").join("");
}

/**
 * A tool call the northernaut-pi permission gate refused. Pi (agent-loop prepareToolCall) turns a `tool_call`
 * block into an error result before running anything, so its tool_execution_end has no durationMs, and the
 * text is the gate's reason ("... (blocked: no UI to confirm): ...", "crew <role> may not send work outside ...").
 */
const GATE_BLOCK = /blocked|may not send work outside|may not read or change crew's own state|not approved/i;

/**
 * Reads Pi's JSON event stream incrementally. Keeps only completed assistant messages
 * (message_end), the running cost, the number of tool calls, the shell commands the permission gate
 * blocked (one line, 120 chars), the full ones a person may grant (#101), and a short tail for error reports.
 */
export class PiJsonCollector {
	private buf = "";
	private cost = 0;
	/** What Pi reported so far, for a step that does not finish. A message cut off before its end has no cost yet. */
	get spent(): number {
		return this.cost;
	}
	private last: PiEvent["message"] | undefined;
	private tooLarge = false;
	private toolCalls = 0;
	/** Shell commands started and not yet ended, by tool call id: at most one character past what a grant may hold, and whether the whole was longer. */
	private commands = new Map<string, { command: string; tooLong: boolean }>();
	private refusals = new Refusals();
	/** Every tool call started and not yet ended, so a Tier 2 refusal of a file change is seen too. */
	private open = new Set<string>();
	tail = "";

	push(chunk: string): void {
		this.buf += chunk;
		let nl = this.buf.indexOf("\n");
		while (nl >= 0) {
			this.line(this.buf.slice(0, nl));
			this.buf = this.buf.slice(nl + 1);
			nl = this.buf.indexOf("\n");
		}
		// A single huge line is never kept: streaming updates are dropped, and an oversized final message fails the step.
		if (this.buf.length > 5_000_000) {
			if (this.buf.startsWith('{"type":"message_end"')) this.tooLarge = true;
			this.buf = "";
		}
	}

	private line(raw: string): void {
		if (raw.length > 5_000_000) {
			if (raw.includes('"type":"message_end"')) this.tooLarge = true;
			return;
		}
		const line = raw.trim();
		if (line) this.tail = line.slice(-500);
		if (line.startsWith('{"type":"tool_execution_')) return this.tool(line);
		if (!line.startsWith('{"type":"message_end"') && !line.includes('"type":"message_end"')) return;
		let ev: PiEvent;
		try {
			ev = JSON.parse(line);
		} catch {
			return;
		}
		if (ev.type !== "message_end" || ev.message?.role !== "assistant") return;
		this.cost += ev.message.usage?.cost?.total ?? 0;
		this.last = ev.message;
	}

	private tool(line: string): void {
		const start = line.startsWith('{"type":"tool_execution_start"');
		if (!start && (!line.startsWith('{"type":"tool_execution_end"') || !this.open.size)) return;
		let ev: { toolCallId?: string; toolName?: string; args?: { command?: unknown }; isError?: boolean; durationMs?: number; result?: { content?: unknown } };
		try {
			ev = JSON.parse(line);
		} catch {
			return;
		}
		const id = String(ev.toolCallId);
		if (start) {
			this.toolCalls++;
			this.open.add(id);
			const command = ev.args?.command;
			if ((ev.toolName === "bash" || ev.toolName === "powershell") && typeof command === "string") {
				const trimmed = command.trim(); // as the gate compares it; measured before the cut (#101)
				this.commands.set(id, { command: trimmed.slice(0, MAX_ASK_CHARS + 1), tooLong: trimmed.length > MAX_ASK_CHARS });
			}
			return;
		}
		if (!this.open.delete(id)) return;
		const open = this.commands.get(id);
		this.commands.delete(id);
		const reason = textOf(ev.result?.content);
		if (ev.isError && ev.durationMs === undefined && GATE_BLOCK.test(reason)) this.refusals.add(String(ev.toolName), reason, open?.command, open?.tooLong);
	}

	result(): StepResult {
		if (this.buf) this.line(this.buf);
		this.buf = "";
		if (this.tooLarge) throw new Error("pi's final message was larger than 5 MB; refusing it");
		const last = this.last;
		if (!last) throw new Error("pi produced no assistant message");
		if (last.stopReason !== "stop") {
			const err: StepError = new Error(`pi run did not finish cleanly (stopReason ${last.stopReason ?? "missing"}${last.errorMessage ? `: ${last.errorMessage}` : ""})`);
			throw Object.assign(err, { stopReason: last.stopReason ?? "missing", ...(last.errorMessage ? { modelError: last.errorMessage } : {}) });
		}
		const text = textOf(last.content);
		if (!text.trim()) throw new Error("pi's final message has no text");
		return { text, cost: this.cost, toolCalls: this.toolCalls, ...this.refusals.result() };
	}
}

/**
 * Final assistant text and total cost from Pi's JSON event stream.
 * Throws when the run did not finish cleanly: the final assistant message must exist,
 * have text, and end with stopReason "stop" (not error, aborted or length).
 */
export function parsePiJson(stream: string): StepResult {
	const c = new PiJsonCollector();
	c.push(stream);
	return c.result();
}
