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
}

export const DEFAULTS: CrewConfig = {
	models: {
		planner: "github-copilot/claude-opus-5.5",
		worker: "github-copilot/claude-sonnet-5.5",
		// Always a different vendor from the worker.
		reviewer: "github-copilot/gpt-6-sol",
	},
	tools: {
		planner: ["read", "grep", "find", "ls"],
		worker: ["read", "grep", "find", "ls", "bash", "edit", "write"],
		// bash so it can rerun tests; the permission gate still blocks anything destructive.
		reviewer: ["read", "grep", "find", "ls", "bash"],
	},
	maxReviewRounds: 3,
	costCapUsd: 5,
	branchPrefix: "crew/",
};

export function loadConfig(repo: string): CrewConfig {
	const file = join(repo, ".crew.json");
	if (!existsSync(file)) return DEFAULTS;
	const local = JSON.parse(readFileSync(file, "utf8")) as Partial<CrewConfig>;
	const cfg: CrewConfig = {
		...DEFAULTS,
		...local,
		models: { ...DEFAULTS.models, ...(local.models ?? {}) },
		tools: { ...DEFAULTS.tools, ...(local.tools ?? {}) },
	};
	if (vendor(cfg.models.reviewer) === vendor(cfg.models.worker)) {
		throw new Error(".crew.json: reviewer must use a different model vendor from worker");
	}
	if (cfg.tools.planner.some((t) => ["bash", "edit", "write"].includes(t))) {
		throw new Error(".crew.json: planner must stay read-only");
	}
	return cfg;
}

/** "github-copilot/claude-sonnet-5.5" -> "claude"; "anthropic/x" -> "anthropic". */
export function vendor(model: string): string {
	const id = model.split("/").pop() ?? model;
	const family = id.split("-")[0];
	return ["claude", "gpt", "gemini", "grok", "mai"].includes(family) ? family : model.split("/")[0];
}
