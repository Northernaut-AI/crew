import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, win32 } from "node:path";
import { ARC_TOOLS, piRepoDir, SAFE_ARG, SAFE_PATH, sandboxSetBy, validModelName } from "../config.ts";
import { isClosedPipe, killTree, stepEnv, withCost } from "../engine.ts";
import { gateRulesRepo } from "../gate-proof.ts";
import { type ClaudeSettings, readSettings } from "../settings.ts";
import { LIST_PI_ONLY } from "../engine-types.ts";
import type { Engine, StepRequest, StepResult } from "../types.ts";
import { ClaudeJsonCollector, copyGateLines, parseGateLog } from "./claude-json.ts";
import { type AllowedSkill, allowedSkills, checkSkills, copyAllowedSkills, describeSkill, skillNames, unreadYaml } from "./claude-skills.ts";
import { stepAllows } from "./claude-gate.ts";
import { type GateRules, loadGateRules } from "./durable-gate.ts";
import { type JevAccess, jevAccess, withJevNote } from "./jev.ts";
import { brokerNote, stepBroker } from "./jev-broker.ts";
import { houseRulesBlock } from "../house-rules.ts";
import { withoutSecrets } from "./secrets.ts";

export { allowedSkills, checkSkills, unreadYaml };

/**
 * The Claude Code engine (#172, ADR 0021), opt-in with CREW_ENGINE=claude, local jobs only: RouterEngine runs `anthropic/*` steps here
 * and every other model on PiEngine. One `claude -p` process per step, with crew's tool list, no MCP, no user, project or local
 * settings (`--restricted`), a crew-only config folder (`<CREW_HOME>/claude`), and crew's permission gate as a PreToolUse hook that
 * fails closed (`onFailure: "block"`), run from a copy taken at the step's start, which asks Jev through a broker in crew's process
 * (#205). After the step, every tool call in the stream must have a line in the gate's log.
 */

/** Crew's tool names as Claude Code's. Arc's MCP tools have none: a Claude Code step runs with no MCP, so they are left out, not refused. */
export const CLAUDE_TOOLS: Readonly<Record<string, readonly string[]>> = { read: ["Read", "Glob", "Grep"], grep: ["Grep"], find: ["Glob"], ls: ["Glob"], bash: ["Bash"], edit: ["Edit"], write: ["Write"] };

/** Claude Code's `--effort` levels; crew's `:off` and `:minimal` have none. */
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/** Crew's skills plugin: Claude Code names its skills `crew-roles:<skill>`. */
const PLUGIN = "crew-roles";

/** The files of the gate's snapshot, from this folder: the hook and what it imports. The gate rules come from northernaut-pi. */
const GATE_FILES = ["claude-gate-hook.ts", "claude-gate.ts", "claude-read.ts", "durable-gate.ts", "env-readers.ts", "gate-probes.ts", "refusals.ts"];

/** Phase 1 is Anthropic's own service only: these point Claude Code at another endpoint or vendor. */
const REFUSED_ENV = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];

/**
 * Less of Claude Code's own setup per step (about 380 000 tokens of cache creation in phase 0): no bundled skills or workflows, no
 * built-in agents (there is no Agent tool either), no auto memory, background tasks, cron, advisor or artifact tools, no surveys. Plus
 * `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR`: each Bash command starts in the project folder, where the gate resolves paths.
 */
const STEP_ENV: Readonly<Record<string, string>> = {
	DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "1",
	CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: "1", CLAUDE_CODE_DISABLE_CLAUDE_API_SKILL: "1", CLAUDE_CODE_DISABLE_CLAUDE_CODE_SKILL: "1", CLAUDE_CODE_DISABLE_WORKFLOWS: "1",
	CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: "1", CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
	CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1", CLAUDE_CODE_DISABLE_CRON: "1", CLAUDE_CODE_DISABLE_ADVISOR_TOOL: "1", CLAUDE_CODE_DISABLE_ARTIFACT: "1", CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: "1",
};

/** Claude Code 2.1.319's built-in plugins that add text or tools to a step and that a step does not need; `agents-md`, `sec-default` and `privacy` stay on. */
const PLUGINS_OFF = ["easel", "plugin-authoring", "mods-guide", "tips", "mermaid", "responsive-mode", "diff", "you-should-know", "claude-platform", "claude-test", "telemetry"];

/** A stable Claude Code session id (a UUID) for crew's session id: SHA-1 based, laid out as a version 5 UUID. */
export function claudeSessionId(crewSession: string): string {
	const h = createHash("sha1").update(`crew-session:${crewSession}`).digest();
	h[6] = (h[6] & 0x0f) | 0x50;
	h[8] = (h[8] & 0x3f) | 0x80;
	const x = h.toString("hex", 0, 16);
	return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/** `anthropic/<model>[:<level>]` as Claude Code's `--model` and `--effort`. */
export function claudeModel(model: string): { name: string; effort?: string } {
	const m = /^anthropic\/([^:]+)(?::([a-z]+))?$/.exec(model);
	if (!m || !validModelName(m[1])) throw new Error(`Claude Code runs only anthropic/<model> with a safe name: ${model}`);
	const level = m[2];
	if (level && !EFFORTS.includes(level)) throw new Error(`Claude Code has no thinking level "${level}" (${model}): use ${EFFORTS.join(", ")}, or no level`);
	return { name: m[1], ...(level ? { effort: level } : {}) };
}

/** Claude Code's `--tools` for a role's crew tools, plus `Skill`; none at all for a role with none (the picker, the judge: #356). Never Agent, WebFetch, WebSearch, Config, PowerShell or MCP. A tool with no mapping is refused. */
export function claudeTools(tools: readonly string[]): string[] {
	const unknown = tools.filter((t) => !CLAUDE_TOOLS[t] && !(ARC_TOOLS as readonly string[]).includes(t));
	if (unknown.length) throw new Error(`Refusing tools Claude Code has no crew mapping for: ${unknown.join(", ")}`);
	return tools.length ? [...new Set([...tools.flatMap((t) => CLAUDE_TOOLS[t] ?? []), "Skill"])] : [];
}

/** The path flags: their value is checked as a path (SAFE_PATH), every other argument as SAFE_ARG. */
const PATH_FLAGS = new Set(["--mcp-config", "--settings", "--plugin-dir", "--append-system-prompt-file"]);

/**
 * The Claude Code command when CREW_CLAUDE is not set: `claude`; on Windows the first `claude.exe` (the native installer) or `claude.cmd`
 * (npm's shim) on PATH, since spawn does not try PATHEXT. Neither found: `claude.exe`, so the step's error names it.
 */
export function defaultClaudeCommand(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: (p: string) => boolean = existsSync): string {
	if (platform !== "win32") return "claude";
	const path = Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? "";
	for (const dir of path.split(";").filter(Boolean)) {
		for (const name of ["claude.exe", "claude.cmd"]) if (exists(win32.join(dir, name))) return win32.join(dir, name);
	}
	return "claude.exe";
}

/**
 * `claude`'s arguments for one step. `dir`: the step's folder (settings, MCP config, crew's plugin, system prompt). The prompt goes on stdin.
 * One `--plugin-dir`, crew's own: your allowlisted skills are copies inside it (#195), never your plugin folders.
 */
export function claudeArgs(o: { session: string; resume: boolean; model: string; tools: readonly string[]; dir: string; budgetUsd: number }): string[] {
	const { name, effort } = claudeModel(o.model);
	if (!(Number.isFinite(o.budgetUsd) && o.budgetUsd >= 0.01)) throw Object.assign(new Error(`over budget, or no budget: $${o.budgetUsd} left for this step`), { overBudget: true as const });
	const args = [
		"-p", "--verbose", "--output-format", "stream-json", "--include-hook-events", "--model", name, ...(effort ? ["--effort", effort] : []),
		"--restricted", "--permission-mode", "dontAsk", "--permission-prompts", "none", "--no-chrome",
		"--strict-mcp-config", "--mcp-config", join(o.dir, "mcp.json"), "--tools", claudeTools(o.tools).join(","),
		"--settings", join(o.dir, "settings.json"), "--plugin-dir", join(o.dir, `${PLUGIN}-plugin`),
		"--append-system-prompt-file", join(o.dir, "system.md"),
		"--exclude-dynamic-system-prompt-sections", "--max-budget-usd", (Math.floor(o.budgetUsd * 100) / 100).toFixed(2),
		...(o.resume ? ["--resume", claudeSessionId(o.session)] : ["--session-id", claudeSessionId(o.session)]),
	];
	const bad = args.find((a, i) => !(PATH_FLAGS.has(args[i - 1]) ? SAFE_PATH.test(a) : SAFE_ARG.test(a.replace(/,/g, "")) || (a === "" && args[i - 1] === "--tools"))); // "": no tools at all
	if (bad) throw new Error(`Refusing unsafe argument for claude: ${bad}`);
	return args;
}

/** The settings file of a step: crew's hook on every tool (exec form, no shell, blocks on any failure), and less built-in setup. */
export function claudeSettings(node: string, hook: string): object {
	return {
		hooks: { PreToolUse: [{ matcher: "", hooks: [{ type: "command", command: node, args: [hook], timeout: 30, onFailure: "block" }] }] },
		disableBundledSkills: true,
		// A skill's inline shell (!`cmd`) runs with no tool call, so no hook sees it.
		disableSkillShellExecution: true,
		enabledPlugins: Object.fromEntries(PLUGINS_OFF.map((p) => [`cc-plugin-${p}@builtin`, false])),
	};
}

/** What a person runs once so crew's Claude Code steps have a login: Claude Code with crew's own config folder, then /login. */
export const claudeLoginHint = (configDir: string): string => `Claude Code has no login in crew's config folder ${configDir}. Run \`CLAUDE_CONFIG_DIR=${configDir} claude\` once in a terminal, then /login (on Windows: \`set CLAUDE_CONFIG_DIR=${configDir}\` first).`;

/** Whether crew's Claude Code folder has a login, by the file's existence only (never its content). macOS keeps it in the Keychain: undefined. */
export const hasClaudeLogin = (configDir: string, platform: NodeJS.Platform = process.platform): boolean | undefined => (platform === "darwin" ? undefined : existsSync(join(configDir, ".credentials.json")));

/**
 * The step's environment: `stepEnv` (every CREW_* job variable as it is), with every CLAUDE_* variable of crew's own environment dropped
 * (CLAUDE_CODE_*, CLAUDE_CONFIG_DIR, and the rest: a Claude Code session that runs crew sets dozens, some of which add folders or
 * change the effort) but CLAUDE_CODE_GIT_BASH_PATH, every ANTHROPIC_* but ANTHROPIC_API_KEY (models, headers, beta switches),
 * CLAUDECODE and CREW_CLAUDE_*, and every secret but ANTHROPIC_API_KEY (`withoutSecrets`: Jev's key stays in crew's process, #205); then crew's Claude Code folder, the reductions, and what the hook reads. Throws when a variable points Claude Code at another endpoint or vendor (REFUSED_ENV).
 */
export function claudeEnv(req: StepRequest, base: NodeJS.ProcessEnv, hook: Record<string, string>, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
	const name = (k: string) => (platform === "win32" ? k.toUpperCase() : k);
	const set = REFUSED_ENV.filter((r) => Object.entries(base).some(([k, v]) => name(k) === r && v));
	if (set.length) throw new Error(`${set.join(", ")} ${set.length === 1 ? "is" : "are"} set: crew's Claude Code engine runs only on Anthropic's own service with your Claude Code login (phase 1). Unset ${set.length === 1 ? "it" : "them"}, or use another engine.`);
	const env = stepEnv(req, base, [], platform);
	// Kept: the API key (Anthropic's own service), and Git Bash's path, which Claude Code needs on Windows.
	const kept = (k: string) => name(k) === "ANTHROPIC_API_KEY" || name(k) === "CLAUDE_CODE_GIT_BASH_PATH";
	const dropped = (k: string) => !kept(k) && (/^(CLAUDE_|CREW_CLAUDE_|ANTHROPIC_)/.test(name(k)) || name(k) === "CLAUDECODE");
	return { ...withoutSecrets(Object.fromEntries(Object.entries(env).filter(([k]) => !dropped(k))), (k) => name(k) === "ANTHROPIC_API_KEY"), ...STEP_ENV, ...hook };
}

/** What a step cut off before its result says: the words of LIVE_CHECK_FAILED (src/gate-proof.ts), so the job keeps no proof of the gate. */
export const UNCHECKED = "crew could not finish the live check of its tool calls, so crew refuses its result";

export class ClaudeEngine implements Engine {
	readonly sandbox = false;
	private readonly command: string;
	private readonly home: string;
	private readonly piRepo: string;
	/** `piRepo` when given (tests); else each step copies the gate rules Pi runs (`gateRulesRepo`, #221). */
	private readonly rulesRepo?: string;
	private readonly claude?: ClaudeSettings;
	private readonly userHome: string;
	private readonly timeoutMs: number;
	private readonly spawnClaude: typeof spawn;
	private readonly env: NodeJS.ProcessEnv;
	private readonly jevAccess: () => Promise<JevAccess>;

	/**
	 * `command`: CREW_CLAUDE, else `defaultClaudeCommand()` (a `.cmd` via cmd.exe). `env`: crew's own. `jev`: default `jevAccess(env)`.
	 * `claude`: your skills allowlist, else `settings.json`'s at each step; `userHome`: where `~/.claude/skills` is (default: your home).
	 */
	constructor(o: { command?: string; home?: string; piRepo?: string; claude?: ClaudeSettings; userHome?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv; jev?: () => Promise<JevAccess>; spawnClaude?: typeof spawn } = {}) {
		this.command = o.command ?? process.env.CREW_CLAUDE ?? defaultClaudeCommand();
		if (/["%!^&|<>]/.test(this.command)) throw new Error(`Unsafe CREW_CLAUDE path: ${this.command}`);
		this.home = o.home ?? process.env.CREW_HOME ?? join(homedir(), ".crew");
		this.piRepo = o.piRepo ?? piRepoDir();
		this.rulesRepo = o.piRepo;
		this.claude = o.claude;
		this.userHome = o.userHome ?? homedir();
		this.timeoutMs = o.timeoutMs ?? 45 * 60_000;
		this.spawnClaude = o.spawnClaude ?? spawn;
		this.env = o.env ?? process.env;
		this.jevAccess = o.jev ?? (() => jevAccess(this.env));
	}

	/** Crew's own Claude Code config folder: its login, sessions and state, inside the crew home, which the gate keeps steps out of. */
	get configDir(): string {
		return join(this.home, "claude");
	}

	async runStep(req: StepRequest): Promise<StepResult> {
		if (req.commandRules) throw new Error("command rows need the Pi engine: the Claude Code engine's gate cannot read your commandRows, outsideRows or turnedOff (CREW_COMMAND_RULES); use the default engine, or remove them");
		if (req.sandbox) throw new Error(`the Claude Code engine does not support the sandbox; ${sandboxSetBy(req.sandbox.from)}, or use the default engine`);
		if (!/^[\w.-]+$/.test(req.sessionId)) throw new Error(`refusing session id ${req.sessionId}`);
		if (req.budgetUsd === undefined) throw new Error("crew gave this step no budget, and a Claude Code step needs one (--max-budget-usd)");
		const dir = join(this.home, "claude-steps", req.sessionId);
		const marker = join(dir, "session");
		// An attempt that crew itself never saw end (crew was killed or crashed while Claude Code ran) had no live check of its tool calls.
		const open = join(dir, "attempt-open");
		if (existsSync(open)) {
			rmSync(open, { force: true });
			copyGateLines(req.gateLog, join(dir, "gate-log.jsonl")); // that attempt's shell commands still count in the job's gate log, before the next attempt empties the hook's log (#311)
			// `crashedAttempt`: the flow records it as a failed live check, then runs the step again at once (src/flow-fallback.ts).
			throw Object.assign(new Error(`the last attempt of this ${req.role} step ended with crew itself (crew was stopped or crashed) before Claude Code gave its result: ${UNCHECKED}`), { crashedAttempt: true });
		}
		// A resume whose cut-off attempt never got to Claude Code's init event (no login, a refused variable, a crash) has no session: it starts again, with the whole prompt.
		const resume = req.resume && existsSync(marker);
		const prompt = req.resume && !resume ? req.startPrompt : req.prompt;
		if (prompt === undefined) throw new Error(`no Claude Code session to resume for ${req.sessionId}, and no prompt to start one with`);
		const login = claudeLoginHint(this.configDir);
		if (!this.env.ANTHROPIC_API_KEY && hasClaudeLogin(this.configDir) === false) throw new Error(login);
		const source = req.skillsDir ?? join(this.piRepo, "skills");
		const names = req.tools.length ? skillNames(source) : []; // no tools, no Skill tool: no skills to load (#356)
		checkSkills(source, [], req.cwd); // where the skills come from, before anything is written; their files: on the copy (prepare)
		// Your allowlisted skills (#195): where each comes from, checked before anything is written; their files: on the copy (prepare).
		const extra = req.tools.length ? allowedSkills(this.claude ?? readSettings(this.home).claude, { cwd: req.cwd, home: this.home, userHome: this.userHome }) : [];
		const log = join(dir, "gate-log.jsonl");
		// Checked before anything is written: the arguments, and the environment's refusals.
		const argsFor = (again: boolean) => claudeArgs({ session: req.sessionId, resume: again, model: req.model, tools: req.tools, dir, budgetUsd: req.budgetUsd! });
		argsFor(resume);
		const plugin = join(dir, `${PLUGIN}-plugin`);
		const env = claudeEnv(req, this.env, {
			CLAUDE_CONFIG_DIR: this.configDir, CREW_HOME: this.home, CREW_CLAUDE_GATE_LOG: log, CREW_CLAUDE_ROOT: req.cwd,
			CREW_CLAUDE_PLUGIN: plugin, CREW_CLAUDE_SKILLS: JSON.stringify([...names, ...extra.map((e) => e.copy)].map((n) => `${PLUGIN}:${n}`)),
		});
		try {
			const rules = await this.prepare(req, dir, source, names, extra);
			writeFileSync(open, ""); // removed below whenever crew sees the attempt end, also on an error
			return await this.attempt(req, prompt, resume, argsFor, env, { log, marker, login, rules });
		} finally {
			rmSync(open, { force: true });
			rmSync(plugin, { recursive: true, force: true }); // the skill copies live only while their step runs (#195)
		}
	}

	/** The prepared step, once more as a resume when its session started unmarked; then its notes for Jev and the Arc tools it lacks. */
	private async attempt(req: StepRequest, prompt: string, resume: boolean, argsFor: (again: boolean) => string[], env: NodeJS.ProcessEnv, files: { log: string; marker: string; login: string; rules: GateRules }): Promise<StepResult> {
		// Jev's broker for this step, in crew's process (#205): the hook gets its channel and token, never the key.
		const { broker, unavailable } = await stepBroker(dirname(files.log), await this.jevAccess());
		const jevEnv = broker ? { ...env, CREW_JEV_CHANNEL: broker.channel, CREW_JEV_TOKEN: broker.token } : env;
		let result: StepResult;
		let since = 0; // the broker's requests before this attempt: its gate log starts empty
		try {
			result = await this.spawnStep({ ...req, prompt }, argsFor(resume), jevEnv, files);
		} catch (e) {
			// The session did start, but its mark was not written (cut off right after init): once more, as a resume.
			if (!req.resume || resume || !(e as { sessionInUse?: boolean }).sessionInUse) throw e;
			writeFileSync(files.log, "");
			since = broker?.requests() ?? 0;
			result = await this.spawnStep(req, argsFor(true), jevEnv, files);
		} finally {
			await broker?.close();
		}
		result = withJevNote(result, "Claude Code", unavailable, brokerNote(broker, readFileSync(files.log, "utf8"), since));
		// Not in the spec's tool map (ADR 0021): Arc's MCP tools are left out, and the step's output says so for the person who reads it.
		const arc = req.tools.filter((t) => (ARC_TOOLS as readonly string[]).includes(t));
		return arc.length ? { ...result, text: `${result.text}\n\nClaude Code steps have no Arc tools; left out: ${arc.join(", ")}` } : result;
	}

	/**
	 * The step's folder, written fresh for each attempt: the gate's snapshot (the hook, its imports and northernaut-pi's gate rules, ab2a368
	 * or later, with a package.json so Node reads them as modules), the settings, an empty MCP config, crew's skills plugin and the system
	 * prompt; the gate log starts empty. The session marker stays. `names`: the skills of `source` the plugin gets; `extra`: your allowlisted
	 * skills (#195), copied into the same plugin and checked there.
	 */
	private async prepare(req: StepRequest, dir: string, source: string, names: string[], extra: readonly AllowedSkill[]): Promise<GateRules> {
		const rules = join(this.rulesRepo ?? gateRulesRepo(), "extensions", "lib", "gate-rules.ts"); // the gate Pi runs (#221)
		const loaded = await loadGateRules(rules); // the ab2a368 contract, or the step does not start
		const gate = join(dir, "gate");
		const plugin = join(dir, `${PLUGIN}-plugin`);
		rmSync(gate, { recursive: true, force: true });
		rmSync(plugin, { recursive: true, force: true });
		mkdirSync(gate, { recursive: true });
		for (const f of GATE_FILES) copyFileSync(join(import.meta.dirname, f), join(gate, f));
		copyFileSync(rules, join(gate, "gate-rules.ts"));
		writeFileSync(join(gate, "package.json"), '{ "type": "module" }\n');
		writeFileSync(join(dir, "settings.json"), `${JSON.stringify(claudeSettings(process.execPath, join(gate, "claude-gate-hook.ts")), null, 2)}\n`);
		writeFileSync(join(dir, "mcp.json"), '{ "mcpServers": {} }\n');
		writeFileSync(join(dir, "gate-log.jsonl"), "");
		mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
		writeFileSync(join(plugin, ".claude-plugin", "plugin.json"), `${JSON.stringify({ name: PLUGIN, version: "1.0.0", description: "crew's role skills (northernaut-pi)" })}\n`);
		mkdirSync(join(plugin, "skills"));
		for (const n of names) cpSync(join(source, n), join(plugin, "skills", n), { recursive: true });
		const tools = claudeTools(req.tools);
		checkSkills(join(plugin, "skills"), names, req.cwd, tools); // the copy is what Claude Code loads: checked after the copy, before the spawn
		const mine = copyAllowedSkills(extra, join(plugin, "skills"), PLUGIN, tools, names); // copied and checked the same way (#195)
		const skills = [...names.map((n) => `${PLUGIN}:${n}`), ...mine.names];
		writeFileSync(join(dir, "system.md"), [
			`You run as the ${req.role} step of a crew job, inside crew's permission gate. Your tools: ${tools.join(", ") || "none"}.`,
			"The gate refuses other tools, commands that send work outside, crew's own files, Tier 2 files and paths outside the project. If it refuses a call, do not try variants of it: say so in your report.",
			...(req.noContext ? [] : ["Read the project's AGENTS.md first when it has one: its house rules apply."]), // never for the judge (#208)
			...(req.noContext ? [] : [houseRulesBlock(req.houseRules)].flatMap((block) => block ?? [])), // after AGENTS.md, never for the judge (#272)
			...(tools.length ? [`When the task says to use a skill (\"read its SKILL.md\"), load it with the Skill tool by its full name: ${skills.join(", ") || "none"}.`] : []),
			...names.map((n) => `- ${PLUGIN}:${n}: ${describeSkill(join(source, n, "SKILL.md"))}`),
			...mine.lines,
		].join("\n"));
		return loaded; // the collector asks it, after the fact, about a call Claude Code refused before the hook (#287)
	}

	/** `runClaude`; then the step's shell commands go from the hook's log to the job's gate log (`copyGateLines`, #311), also when the step failed. */
	private spawnStep(req: StepRequest, args: string[], env: NodeJS.ProcessEnv, files: { log: string; marker: string; login: string; rules: GateRules }): Promise<StepResult> {
		const counted = <T extends object>(v: T): T => (copyGateLines(req.gateLog, files.log) ? Object.assign(v, { gateLog: true as const }) : v);
		return this.runClaude(req, args, env, files).then(counted, (e) => Promise.reject(e instanceof Error ? counted(e) : e));
	}

	private runClaude(req: StepRequest, args: string[], env: NodeJS.ProcessEnv, files: { log: string; marker: string; login: string; rules: GateRules }): Promise<StepResult> {
		const isCmd = this.command.toLowerCase().endsWith(".cmd");
		// As PiEngine: cmd /s /c strips one outer pair of quotes; every argument is quoted, and none can hold a quote or % ! ^ (claudeArgs).
		const line = [this.command, ...args].map((a) => `"${a}"`).join(" ");
		const [cmd, cmdArgs] = isCmd ? ["cmd.exe", ["/d", "/s", "/c", `"${line}"`]] : [this.command, args];
		return new Promise((resolve, reject) => {
			const child = this.spawnClaude(cmd, cmdArgs, { cwd: req.cwd, windowsHide: true, windowsVerbatimArguments: isCmd, detached: process.platform !== "win32", env });
			const collector = new ClaudeJsonCollector({ plugin: env.CREW_CLAUDE_PLUGIN, skills: JSON.parse(env.CREW_CLAUDE_SKILLS ?? "[]") as string[], allows: stepAllows(env, files.rules) });
			// A cut-off step reported no result: its spend is unknown, so it counts the whole budget Claude Code was held to (ADR 0021). So N resumes
			// cannot spend N times what is left. One that ended before the init event (no session, the in-use refusal) reached no model: $0.
			const budget = req.budgetUsd ?? 0;
			const spent = () => (collector.sessionStarted ? budget : 0);
			const unknown = () => (collector.sessionStarted ? `its spend is unknown, so crew counts the step's whole budget ($${budget.toFixed(2)})` : "it ended before Claude Code started its session, so it spent nothing");
			const fail = (e: unknown) => reject(withCost(e, spent()));
			// Cut off before its result (a timeout, a kill, Claude Code's own crash): the coverage and input checks never ran, so fail closed.
			const cutOff = (why: string) => (collector.sessionStarted ? `${why}; ${UNCHECKED}` : why);
			// A tool ran that the hook did not answer (a settings file Claude Code ignored, managed settings that drop hooks): stop at once.
			collector.onStop = (why) => {
				killTree(child.pid);
				fail(new Error(why));
			};
			req.signal?.addEventListener("abort", () => {
				killTree(child.pid);
				const reason: unknown = req.signal!.reason;
				fail(collector.sessionStarted ? new Error(cutOff(reason instanceof Error ? reason.message : String(reason))) : reason);
			}, { once: true });
			let err = "";
			let marked = existsSync(files.marker);
			const limit = req.timeoutMs ?? this.timeoutMs;
			const timer = setTimeout(() => {
				killTree(child.pid);
				fail(new Error(cutOff(`${req.role} step timed out after ${Math.round(limit / 60_000)} min; ${unknown()}`)));
			}, limit);
			child.stdout.on("data", (d) => {
				collector.push(String(d));
				if (marked || !collector.sessionStarted) return;
				marked = true;
				try {
					writeFileSync(files.marker, `${claudeSessionId(req.sessionId)}\n`); // a later attempt may --resume it
				} catch (e) {
					killTree(child.pid);
					fail(e);
				}
			});
			child.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
			child.on("error", (e) => {
				clearTimeout(timer);
				reject(e); // claude did not start (ENOENT): nothing was spent
			});
			child.on("close", (code) => {
				clearTimeout(timer);
				try {
					if (!collector.finished) return fail(Object.assign(new Error(cutOff(`claude exited ${code} with no result (${err.slice(-500).trim() || collector.tail || "no output"}); ${unknown()}`)), /session id \S+ is already in use/i.test(err) ? { sessionInUse: true } : {}));
					resolve(collector.result(parseGateLog(readFileSync(files.log, "utf8")), files.login));
				} catch (e) {
					reject(e); // a run that ended with a result: its cost is on the error
				}
			});
			// Claude Code may exit before it reads its prompt: the close handler reports why, so the broken pipe is no second error.
			child.stdin.on("error", (e: NodeJS.ErrnoException) => {
				if (!isClosedPipe(e)) fail(e);
			});
			child.stdin.end(req.prompt);
		});
	}
}

/** CREW_ENGINE=claude: `anthropic/*` steps on Claude Code, every other model on Pi, with its own gate, unchanged. No sandbox. */
export class RouterEngine implements Engine {
	readonly sandbox = false;
	private readonly claude: Engine;
	private readonly pi: Engine;
	constructor(claude: Engine, pi: Engine) {
		this.claude = claude;
		this.pi = pi;
	}
	readonly holdsBudget = (model: string): boolean => model.startsWith("anthropic/"); // Claude Code holds a step to --max-budget-usd; Pi does not (#200)
	runStep(req: StepRequest): Promise<StepResult> {
		return this.holdsBudget(req.model) ? this.claude.runStep(req).then((r) => (req.listRules ? { ...r, gateNote: LIST_PI_ONLY } : r)) : this.pi.runStep(req);
	}
}
