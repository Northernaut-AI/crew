import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Job, Role } from "./types.ts";

/**
 * Defaults for every project. A project tweaks them with an optional `.crew.json`
 * in its root (same keys, partial). Nothing project-specific lives here.
 */
export interface CrewConfig {
	/** Each role's model; in `.crew.json` a name, or `{ model, fallback }` (#117, see `ModelSetting`). */
	models: Record<Role, string>;
	/** Worked out from the model settings (#117): the model a role's step runs on once more when its own model cannot serve it. Never a `.crew.json` key of its own. */
	fallbacks?: RoleModels;
	tools: Record<Role, string[]>;
	maxReviewRounds: number;
	costCapUsd: CostCap;
	branchPrefix: string;
	/** crew board: git-ignored files copied from your checkout into each job worktree (e.g. ".env.test"). */
	worktreeCopy: string[];
	/** crew board: command run in each new worktree, as argv without a shell (e.g. ["bun", "install", "--frozen-lockfile"]). */
	worktreeSetup: string[];
	/** Local jobs: run each job's `bash` tool in its own Docker container (see src/sandbox.ts). Absent: `sandboxDefault` decides. */
	sandbox?: SandboxConfig;
	/**
	 * From crew's settings only, never `.crew.json` (#186): with no `sandbox`, `auto` runs a local job in DEFAULT_SANDBOX when Docker answers,
	 * `off` never. Absent (no settings read, as in tests): off, the opt-in from before.
	 */
	sandboxDefault?: "auto" | "off";
	/** `settings`: `sandbox` is DEFAULT_SANDBOX because crew's settings say `on` (#186), not the repo's `.crew.json`. From the settings only. */
	sandboxFrom?: "settings";
	/** The user's house rules for this job's steps (#272, ADR 0030). From crew's settings only (`settingsConfigFor`), never `.crew.json`. */
	houseRules?: string;
	/** The model picker's lists (ADR 0037). From crew's settings only (`settingsConfigFor`), never `.crew.json`. */
	modelChoices?: Partial<Record<Role, string[]>>;
	/** A review may run on the model that wrote the code (#181 off, ADR 0037). From crew's settings only, never `.crew.json`. */
	allowSameModelReview?: boolean;
}

/** A model per role, for the roles it names. */
export type RoleModels = Partial<Record<Role, string>>;

/** A role's model in the settings or `.crew.json`: a name, or a name with a fallback for when that model cannot serve the step (#117). */
export type ModelSetting = string | { model: string; fallback: string };
export type ModelSettings = Partial<Record<Role, ModelSetting>>;

export interface SandboxConfig {
	image: string;
	/** "none" (default): no network inside the container. */
	network: "none" | "bridge";
}

/** The sandbox a local job gets with no `.crew.json` `sandbox` (#186, settings `sandbox`): the README's image, no network. */
export const DEFAULT_SANDBOX: SandboxConfig = { image: "node:24-bookworm-slim", network: "none" };

/** How to turn a sandbox off where it was set (#186 review M1): settings `on`, crew's default, or (absent) the repo's `.crew.json`. */
export const sandboxSetBy = (from?: "default" | "settings"): string =>
	from === "settings" ? `remove "sandbox": "on" from crew's settings.json` : from === "default" ? `set "sandbox": "off" in crew's settings.json` : "remove `sandbox` from .crew.json";

/**
 * Arc UI library tools (MCP server "arc" in ~/.pi/agent/mcp.json). All read-only:
 * search, docs, Arc's rule files, and the text of an install command (never runs it).
 * Listed by exact name so a tool the server adds later never reaches crew.
 */
export const ARC_TOOLS = [
	"mcp__arc__search_components",
	"mcp__arc__get_component",
	"mcp__arc__list_components",
	"mcp__arc__get_skill",
	"mcp__arc__get_install_command",
] as const;

/** The most each role may ever have. `.crew.json` can only narrow these. */
export const ALLOWED_TOOLS: Record<Role, readonly string[]> = {
	planner: ["read", "grep", "find", "ls", ...ARC_TOOLS],
	// CI only: writes and commits the failing test (reproducer skill).
	reproducer: ["read", "grep", "find", "ls", "bash", "edit", "write"],
	worker: ["read", "grep", "find", "ls", "bash", "edit", "write", ...ARC_TOOLS],
	reviewer: ["read", "grep", "find", "ls", "bash", ...ARC_TOOLS],
	coach: ["read", "grep", "find", "ls"],
	// Reads only: crew runs the gh reads itself and puts the issues and PRs in the prompt (#114), so it never needs bash or gh.
	triager: ["read", "grep", "find", "ls"],
	// None (ADR 0037): it answers from the task and the lists in its prompt, which keeps its step small.
	picker: [],
	// The reviewer's reads, and no more (ADR 0031): no `bash`, so the chat runs no command on the host, whatever the job's sandbox is.
	chat: ["read", "grep", "find", "ls", ...ARC_TOOLS],
};

export const DEFAULTS: CrewConfig = {
	models: {
		planner: "anthropic/claude-opus-5-5",
		reproducer: "anthropic/claude-sonnet-5-5",
		worker: "anthropic/claude-sonnet-5-5",
		reviewer: "openai/gpt-6-sol",
		// Learns from finished jobs (crew improve). Read-only.
		coach: "anthropic/claude-opus-5-5",
		// New job's duplicate check (#114). Writes no code and reviews none; crew checks its answer.
		triager: "anthropic/claude-sonnet-5-5",
		// The model picker (ADR 0037): its picks decide every planner, worker and reviewer step, so the strongest model. Its answers are short.
		picker: "anthropic/claude-opus-5-5:medium",
		// The reviewer's model (ADR 0031): `layerModels` makes it follow the reviewer when no layer names `chat`.
		chat: "openai/gpt-6-sol",
	},
	tools: {
		planner: [...ALLOWED_TOOLS.planner],
		reproducer: [...ALLOWED_TOOLS.reproducer],
		worker: [...ALLOWED_TOOLS.worker],
		// bash so it can rerun tests; the permission gate blocks anything destructive or outbound.
		reviewer: [...ALLOWED_TOOLS.reviewer],
		coach: [...ALLOWED_TOOLS.coach],
		triager: [...ALLOWED_TOOLS.triager],
		picker: [...ALLOWED_TOOLS.picker],
		chat: [...ALLOWED_TOOLS.chat],
	},
	maxReviewRounds: 3,
	costCapUsd: 5,
	branchPrefix: "crew/",
	worktreeCopy: [],
	worktreeSetup: [],
};

/** The highest cost cap any job may have (.crew.json or a CI product-pack budget). */
export const MAX_COST_CAP_USD = 50;
/** A job cost cap of no amount (#396, ADR 0041): only this exact word. It needs crew's spending cap for all jobs (`spendCapUsd`). */
export const UNLIMITED = "unlimited";
export type CostCap = number | typeof UNLIMITED;
/** A job cost cap from any source, checked: `UNLIMITED`, or a finite number above 0 and at most MAX_COST_CAP_USD. `got`: the text a person typed, for the message. */
export function checkCostCapValue(v: unknown, what: string, got?: string): CostCap {
	if (v === UNLIMITED || (typeof v === "number" && v > 0 && v <= MAX_COST_CAP_USD)) return v;
	throw new Error(`${what} must be a number above 0 and at most ${MAX_COST_CAP_USD}, or "${UNLIMITED}"${got === undefined ? "" : `, got ${got}`}`);
}
/** True when a job spent more than its cap; never for an unlimited cap. */
export const overCap = (spent: number, cap: CostCap): boolean => cap !== UNLIMITED && spent > cap;
/** What a cap leaves after `spent`: Infinity for an unlimited cap. */
export const capLeftUsd = (cap: CostCap, spent: number): number => (cap === UNLIMITED ? Infinity : cap - spent);
/** A cap for people to read: "$5" or "unlimited". Same as capLabel in src/panel/ui/budget.js; a test keeps them equal. */
export const capText = (cap: CostCap): string => (cap === UNLIMITED ? UNLIMITED : `$${cap}`);
/** The highest spending cap for all jobs together (settings.json `spendCapUsd`, #112): a typo of a few zeros is refused. */
export const MAX_SPEND_CAP_USD = 100 * MAX_COST_CAP_USD;
/** The thread chat's budget for one answer (#265, ADR 0031, settings `chatBudget`): the default, and the most a typo may set. */
export const DEFAULT_CHAT_BUDGET_USD = 0.05;
export const MAX_CHAT_BUDGET_USD = 5;
/** How long crew's own test run may take, on the host or in a sandbox container. */
export const TEST_TIMEOUT_MS = 30 * 60_000;

/** Values passed to Pi on the command line: letters, digits and . _ - / : only. */
export const SAFE_ARG = /^[A-Za-z0-9._\-/:]+$/;
/**
 * Folder paths passed to Pi: may contain spaces and backslashes, never quotes or cmd.exe metacharacters.
 * `~` is allowed for Windows 8.3 short names (C:\Users\FURKAN~1), which os.tmpdir() returns when the user name has a space.
 */
export const SAFE_PATH = /^[A-Za-z0-9._\-/:\\ ~]+$/;

export function validateConfig(cfg: CrewConfig, source = ".crew.json"): CrewConfig {
	for (const role of Object.keys(ALLOWED_TOOLS) as Role[]) {
		const extra = cfg.tools[role].filter((t) => !ALLOWED_TOOLS[role].includes(t));
		if (extra.length) throw new Error(`${source}: ${role} may not have ${extra.join(", ")} (allowed: ${ALLOWED_TOOLS[role].join(", ")})`);
		if (!validModelName(cfg.models[role])) throw new Error(`${source}: invalid model name for ${role}: ${cfg.models[role]}`);
	}
	for (const [role, fallback] of Object.entries(cfg.fallbacks ?? {}) as [Role, string][]) {
		if (!validModelName(fallback)) throw new Error(`${source}: invalid fallback model name for ${role}: ${fallback}`);
		if (sameModel(fallback, cfg.models[role])) throw new Error(`${source}: the fallback for ${role} is its own model (${fallback}): choose another model, or no fallback`);
	}
	if (!SAFE_ARG.test(cfg.branchPrefix) || !cfg.branchPrefix.endsWith("/")) throw new Error(`${source}: branchPrefix must look like 'crew/'`);
	if (!(cfg.maxReviewRounds >= 1 && cfg.maxReviewRounds <= 5)) throw new Error(`${source}: maxReviewRounds must be 1-5`);
	checkCostCapValue(cfg.costCapUsd, `${source}: costCapUsd`);
	for (const f of cfg.worktreeCopy) {
		// Relative paths inside the repo only: copied files must never come from or land outside it.
		if (!SAFE_ARG.test(f) || f.startsWith("/") || /^[A-Za-z]:/.test(f) || f.split("/").includes("..")) throw new Error(`${source}: worktreeCopy entry not allowed: ${f}`);
	}
	// Run without a shell (cmd.exe /c on Windows), so no metacharacters may reach it.
	if (cfg.worktreeSetup.some((a) => !SAFE_ARG.test(a))) throw new Error(`${source}: worktreeSetup may only use letters, digits and . _ - / :`);
	if (cfg.sandbox !== undefined) {
		const { image, network } = (cfg.sandbox ?? {}) as Partial<SandboxConfig>;
		// Never a flag: `docker run` reads the image name as an argument.
		if (typeof image !== "string" || !SAFE_ARG.test(image) || image.startsWith("-")) throw new Error(`${source}: sandbox.image must be an image name of letters, digits and . _ - / :`);
		if (network !== "none" && network !== "bridge") throw new Error(`${source}: sandbox.network must be "none" or "bridge"`);
	}
	return cfg;
}

/** The repo's own `.crew.json`, not yet validated; undefined without one. */
export function repoConfig(repo: string): (Partial<Omit<CrewConfig, "models">> & { models?: ModelSettings }) | undefined {
	const file = join(repo, ".crew.json");
	return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Partial<CrewConfig>) : undefined;
}

/** The same model, whatever its reasoning level: a fallback that only changes the level cannot help when the model cannot run. */
export const sameModel = (a: string, b: string): boolean => a.replace(/:(off|minimal|low|medium|high|xhigh|max)$/, "") === b.replace(/:(off|minimal|low|medium|high|xhigh|max)$/, "");

/** One role's model setting as written (#117): a name, or exactly `{ model, fallback }`, two names crew can pass to Pi, not the same model. */
export function checkModelSetting(role: string, setting: unknown, where: string): void {
	if (typeof setting === "string") {
		if (!validModelName(setting)) throw new Error(`${where}: invalid model name for ${role}`);
		return;
	}
	const o = setting as Record<string, unknown>;
	if (!o || typeof o !== "object" || Array.isArray(o) || Object.keys(o).sort().join() !== "fallback,model" || typeof o.model !== "string" || typeof o.fallback !== "string") {
		throw new Error(`${where}: ${role} must be a model name, or { "model": ..., "fallback": ... }`);
	}
	if (!validModelName(o.model) || !validModelName(o.fallback)) throw new Error(`${where}: invalid model name for ${role}`);
	if (sameModel(o.model, o.fallback)) throw new Error(`${where}: the fallback for ${role} is its own model (${o.fallback}): choose another model, or no fallback`);
}

/**
 * Each role's model and fallback from model settings in order (#117): a later layer that names a role replaces its model and its
 * fallback both, so a fallback never outlives the model it was chosen for. A plain name is checked later, by `validateConfig`.
 */
export function layerModels(base: Record<Role, string>, layers: (ModelSettings | undefined)[], source: string): { models: Record<Role, string>; fallbacks: RoleModels } {
	const models = { ...base };
	const fallbacks: RoleModels = {};
	for (const layer of layers) {
		for (const [role, setting] of Object.entries(layer ?? {}) as [Role, ModelSetting][]) {
			if (typeof setting === "string") {
				models[role] = setting;
				delete fallbacks[role];
				continue;
			}
			checkModelSetting(role, setting, source);
			models[role] = setting.model;
			fallbacks[role] = setting.fallback;
		}
	}
	if (!layers.some((l) => l && "chat" in l)) models.chat = models.reviewer; // the chat's default is the reviewer's model (ADR 0031)
	return { models, fallbacks };
}

/**
 * `models` (CI only, from CREW_MODELS): the operator's models replace the repo's and the defaults, and the
 * repo may not raise maxReviewRounds above the default (each round is spent on the operator's key).
 */
export function loadConfig(repo: string, models?: Record<Role, string>, layers: { global?: ModelSettings; folder?: ModelSettings; sandbox?: "auto" | "on" | "off"; costCap?: CostCap } = {}): CrewConfig {
	const local = repoConfig(repo);
	const fromSettings = !!(layers.global || layers.folder);
	if (!local && !models && !fromSettings && !layers.sandbox && layers.costCap === undefined) return DEFAULTS;
	const source = fromSettings ? ".crew.json or crew settings" : ".crew.json";
	const cfg: CrewConfig = {
		...DEFAULTS,
		...(layers.costCap === undefined ? {} : { costCapUsd: layers.costCap }), // the settings' default for a job's cap: over the built-in one only, a `.crew.json` below beats it
		...local,
		// The operator's models (CI) replace every layer, fallbacks too.
		...(models ? { models, fallbacks: {} } : layerModels(DEFAULTS.models, [layers.global, local?.models, layers.folder], source)),
		tools: { ...DEFAULTS.tools, ...(local?.tools ?? {}) },
	};
	if (cfg.sandbox && typeof cfg.sandbox === "object") cfg.sandbox = { ...cfg.sandbox, network: "network" in cfg.sandbox ? cfg.sandbox.network : "none" }; // .crew.json may leave it out
	// A worker can write .crew.json: only crew's settings choose the default, and say where a sandbox came from (#186).
	delete cfg.sandboxDefault;
	delete cfg.sandboxFrom;
	delete cfg.houseRules; // a worker's `.crew.json` cannot give the steps rules (#272)
	delete cfg.modelChoices; // nor the model picker's lists (ADR 0037)
	delete cfg.allowSameModelReview; // nor turn #181 off
	if (layers.sandbox === "on" && !cfg.sandbox) Object.assign(cfg, { sandbox: { ...DEFAULT_SANDBOX }, sandboxFrom: "settings" }); // as a `.crew.json` sandbox: Docker missing fails the job
	else if (layers.sandbox && layers.sandbox !== "on") cfg.sandboxDefault = layers.sandbox;
	if (models) cfg.maxReviewRounds = Math.min(cfg.maxReviewRounds, DEFAULTS.maxReviewRounds);
	return validateConfig(cfg, source);
}

/** One job's own models, over everything else. They stay with the job, so a later `.crew.json` cannot change them. A role it names has no fallback (#117). */
export function withJobModels(cfg: CrewConfig, models: RoleModels | undefined): CrewConfig {
	if (!models) return cfg;
	const fallbacks = Object.fromEntries(Object.entries(cfg.fallbacks ?? {}).filter(([role]) => !(role in models)));
	return validateConfig({ ...cfg, models: { ...cfg.models, ...models }, fallbacks }, "job models");
}

/**
 * A job's config for its steps: `withJobModels`, then a Claude Code job's models as saved at its start (`startModels`, fix-INT1), so a
 * worker's edit of `.crew.json` in the job's tree cannot move a step from Claude Code to Pi, or change the proof the job was started with;
 * then the model picker's picks (`applyPicks`, ADR 0037).
 */
export function jobConfig(cfg: CrewConfig, job: Pick<Job, "models" | "startModels" | "picks">): CrewConfig {
	const own = withJobModels(cfg, job.models);
	return applyPicks(job.startModels ? validateConfig({ ...own, models: { ...own.models, ...job.startModels.models }, fallbacks: job.startModels.fallbacks ?? {} }, "the job's models at its start") : own, job);
}

/**
 * The model picker's picks (ADR 0037) over the role models, never over the job's own `--model`. A picked role falls back to its own
 * model; a pick of its own model at another level keeps its fallback (dropped if that is the picked model too). Idempotent.
 */
export function applyPicks(cfg: CrewConfig, job: Pick<Job, "models" | "picks">): CrewConfig {
	const picked = (Object.entries(job.picks?.models ?? {}) as [Role, string][]).filter(([role]) => job.models?.[role] === undefined);
	if (!picked.length) return cfg;
	const models = { ...cfg.models };
	const fallbacks: RoleModels = { ...cfg.fallbacks };
	for (const [role, model] of picked) {
		const own = models[role];
		if (!sameModel(own, model)) fallbacks[role] = own;
		else if (fallbacks[role] && sameModel(fallbacks[role], model)) delete fallbacks[role];
		models[role] = model;
	}
	return validateConfig({ ...cfg, models, fallbacks }, "the model picker's picks");
}

/** A model name crew passes to Pi. Never a flag: Pi reads the value as an argument. */
export const validModelName = (model: string) => SAFE_ARG.test(model) && !model.startsWith("-");

/** Every `--model <role>=<model>`, undefined with none. Only the roles of a job: the coach runs in `crew improve`. */
export function parseModelArgs(args: string[]): RoleModels | undefined {
	const out: RoleModels = {};
	args.forEach((arg, i) => {
		if (arg !== "--model") return;
		const [, role, model] = /^([^=]*)=(.*)$/.exec(args[i + 1] ?? "") ?? [];
		if (!JOB_ROLES.includes(role as Role) || !validModelName(model ?? "")) throw new Error(`--model needs <role>=<model>, with a role of ${JOB_ROLES.join(", ")} and a model of letters, digits and . _ - / : (got ${args[i + 1] ?? "nothing"})`);
		out[role as Role] = model;
	});
	return Object.keys(out).length ? out : undefined;
}

/** Roles a CI job runs; CREW_MODELS must name exactly these (the coach only runs in `crew improve`). */
export const CI_ROLES: Role[] = ["planner", "reproducer", "worker", "reviewer"];
/** Roles one job's `--model` can name: a CI job's, and the triager of a New job's duplicate check (#114). */
export const JOB_ROLES: Role[] = [...CI_ROLES, "triager"];
/** Roles the model picker may pick a model for (ADR 0037). */
export const PICK_ROLES: Role[] = ["planner", "worker", "reviewer"];

/**
 * CI only: CREW_MODELS, JSON `{planner, reproducer, worker, reviewer}` set by whoever runs crew (never the repo).
 * Undefined when the variable is not set.
 */
export function operatorModels(raw: string | undefined): Record<Role, string> | undefined {
	if (raw === undefined) return undefined;
	let m: Record<string, unknown>;
	try {
		m = JSON.parse(raw);
	} catch {
		throw new Error("CREW_MODELS must be a JSON object {role: model}");
	}
	if (!m || typeof m !== "object" || Array.isArray(m)) throw new Error("CREW_MODELS must be a JSON object {role: model}");
	const bad = CI_ROLES.filter((r) => typeof m[r] !== "string" || !validModelName(m[r] as string));
	const unknown = Object.keys(m).filter((k) => !CI_ROLES.includes(k as Role));
	if (bad.length || unknown.length) throw new Error(`CREW_MODELS needs a valid model name for each of ${CI_ROLES.join(", ")} and nothing else (bad: ${[...bad, ...unknown].join(", ")})`);
	return { ...(m as Record<Role, string>), coach: DEFAULTS.models.coach, triager: DEFAULTS.models.triager, picker: DEFAULTS.models.picker, chat: (m as Record<Role, string>).reviewer };
}

/** The northernaut-pi checkout: `--pi`, then `CREW_PI_REPO`, then `~/dev/northernaut-pi`. One rule for the CLI, the panel and the durable engine (#56). */
export const piRepoDir = (given?: string) => resolve(given ?? (process.env.CREW_PI_REPO || join(homedir(), "dev", "northernaut-pi")));
