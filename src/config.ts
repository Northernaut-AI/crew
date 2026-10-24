import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Role } from "./types.ts";

/**
 * Defaults for every project. A project tweaks them with an optional `.crew.json`
 * in its root (same keys, partial). Nothing project-specific lives here.
 */
export interface CrewConfig {
	models: Record<Role, string>;
	tools: Record<Role, string[]>;
	maxReviewRounds: number;
	costCapUsd: number;
	branchPrefix: string;
	/** crew board: git-ignored files copied from your checkout into each job worktree (e.g. ".env.test"). */
	worktreeCopy: string[];
	/** crew board: command run in each new worktree, as argv without a shell (e.g. ["bun", "install", "--frozen-lockfile"]). */
	worktreeSetup: string[];
}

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
};

export const DEFAULTS: CrewConfig = {
	models: {
		planner: "anthropic/claude-opus-5-5",
		reproducer: "anthropic/claude-sonnet-5-5",
		worker: "anthropic/claude-sonnet-5-5",
		// Always a different vendor from the worker.
		reviewer: "openai/gpt-6-sol",
		// Learns from finished jobs (crew improve). Read-only.
		coach: "anthropic/claude-opus-5-5",
	},
	tools: {
		planner: [...ALLOWED_TOOLS.planner],
		reproducer: [...ALLOWED_TOOLS.reproducer],
		worker: [...ALLOWED_TOOLS.worker],
		// bash so it can rerun tests; the permission gate blocks anything destructive or outbound.
		reviewer: [...ALLOWED_TOOLS.reviewer],
		coach: [...ALLOWED_TOOLS.coach],
	},
	maxReviewRounds: 3,
	costCapUsd: 5,
	branchPrefix: "crew/",
	worktreeCopy: [],
	worktreeSetup: [],
};

/** The highest cost cap any job may have (.crew.json or a CI product-pack budget). */
export const MAX_COST_CAP_USD = 50;

/** Values passed to Pi on the command line: letters, digits and . _ - / : only. */
export const SAFE_ARG = /^[A-Za-z0-9._\-/:]+$/;
/** Folder paths passed to Pi: may contain spaces and backslashes, never quotes or cmd.exe metacharacters. */
export const SAFE_PATH = /^[A-Za-z0-9._\-/:\\ ]+$/;

export function validateConfig(cfg: CrewConfig): CrewConfig {
	for (const role of Object.keys(ALLOWED_TOOLS) as Role[]) {
		const extra = cfg.tools[role].filter((t) => !ALLOWED_TOOLS[role].includes(t));
		if (extra.length) throw new Error(`.crew.json: ${role} may not have ${extra.join(", ")} (allowed: ${ALLOWED_TOOLS[role].join(", ")})`);
		if (!SAFE_ARG.test(cfg.models[role])) throw new Error(`.crew.json: invalid model name for ${role}: ${cfg.models[role]}`);
	}
	if (vendor(cfg.models.reviewer) === vendor(cfg.models.worker)) {
		throw new Error(".crew.json: reviewer must use a different model vendor from worker");
	}
	if (!SAFE_ARG.test(cfg.branchPrefix) || !cfg.branchPrefix.endsWith("/")) throw new Error(".crew.json: branchPrefix must look like 'crew/'");
	if (!(cfg.maxReviewRounds >= 1 && cfg.maxReviewRounds <= 5)) throw new Error(".crew.json: maxReviewRounds must be 1-5");
	if (!(cfg.costCapUsd > 0 && cfg.costCapUsd <= MAX_COST_CAP_USD)) throw new Error(`.crew.json: costCapUsd must be between 0 and ${MAX_COST_CAP_USD}`);
	for (const f of cfg.worktreeCopy) {
		// Relative paths inside the repo only: copied files must never come from or land outside it.
		if (!SAFE_ARG.test(f) || f.startsWith("/") || /^[A-Za-z]:/.test(f) || f.split("/").includes("..")) throw new Error(`.crew.json: worktreeCopy entry not allowed: ${f}`);
	}
	// Run without a shell (cmd.exe /c on Windows), so no metacharacters may reach it.
	if (cfg.worktreeSetup.some((a) => !SAFE_ARG.test(a))) throw new Error(`.crew.json: worktreeSetup may only use letters, digits and . _ - / :`);
	return cfg;
}

export function loadConfig(repo: string): CrewConfig {
	const file = join(repo, ".crew.json");
	if (!existsSync(file)) return DEFAULTS;
	const local = JSON.parse(readFileSync(file, "utf8")) as Partial<CrewConfig>;
	return validateConfig({
		...DEFAULTS,
		...local,
		models: { ...DEFAULTS.models, ...(local.models ?? {}) },
		tools: { ...DEFAULTS.tools, ...(local.tools ?? {}) },
	});
}

/** "github-copilot/claude-sonnet-5.5" -> "claude"; "anthropic/x" -> "anthropic". */
export function vendor(model: string): string {
	const id = model.split("/").pop() ?? model;
	const family = id.split("-")[0];
	return ["claude", "gpt", "gemini", "grok", "mai"].includes(family) ? family : model.split("/")[0];
}
