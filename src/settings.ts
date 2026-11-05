import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { ALLOWED_TOOLS, DEFAULTS, type CrewConfig, loadConfig, type RoleModels, validateConfig, validModelName } from "./config.ts";
import type { Role } from "./types.ts";

/**
 * Your own settings for this machine: `<CREW_HOME>/settings.json`. Outside every checkout on purpose, because a
 * worker can write `.crew.json`, so nothing that removes an approval may ever be read from a repo.
 */
export interface CrewSettings {
	/** New local jobs pass the plan with no person. A job's own flag beats it. */
	skipPlanApproval?: boolean;
	/** New local jobs push and open a PR on an approving review with no person. A job's own flag beats it. */
	skipPushApproval?: boolean;
	/** Both of the two above, for a settings file from before they existed. An explicit flag of its own beats it. */
	autoApprove?: boolean;
	/** New local and board jobs file what their steps reported after the push. Absent: on. A CI job asks with --file-issues instead. */
	fileIssues?: boolean;
	/**
	 * New local jobs (no sandbox) run the repo's test command on this machine, outside the permission gate. Absent: off.
	 * The worker can edit what that command runs (package.json scripts, test files), so this runs agent-written code
	 * with your login. Never for board or fix jobs.
	 */
	runTests?: boolean;
	/**
	 * What a job does when its plan touches Tier 2, which the permission gate never lets a crew step change (#100).
	 * `ask` (absent): stop for a person, even with plan approval skipped. `proposal`: end the job with the plan as a proposal,
	 * with no code written. `skip`: as `ask`, and board passes do not pick `risk:tier2` issues.
	 */
	tier2?: Tier2Mode;
	/** For every repo, under each repo's `.crew.json`. */
	models?: RoleModels;
	/** Per folder (the job's main checkout), over `.crew.json`. */
	repos?: Record<string, { models?: RoleModels }>;
}

/** What the panel may send to change the settings. */
export interface SettingsUpdate {
	skipPlanApproval?: boolean;
	skipPushApproval?: boolean;
	autoApprove?: boolean;
	fileIssues?: boolean;
	tier2?: Tier2Mode;
	/** Replaces the global models, or the folder's with `repo`. Empty clears them. */
	models?: RoleModels;
	repo?: string;
}

const BOOLEANS = ["skipPlanApproval", "skipPushApproval", "autoApprove", "fileIssues", "runTests"];
export const TIER2_MODES = ["ask", "proposal", "skip"] as const;
export type Tier2Mode = (typeof TIER2_MODES)[number];
const checkTier2 = (v: unknown) => {
	if (v !== undefined && !TIER2_MODES.includes(v as Tier2Mode)) throw new Error(`tier2 must be one of ${TIER2_MODES.join(", ")}`);
};
const ROLES = Object.keys(ALLOWED_TOOLS) as Role[];

export const settingsFile = (home: string) => join(home, "settings.json");

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isLocalPath = (p: string) => isAbsolute(p) && !/^[\\/]{2}/.test(p) && !p.split(/[\\/]/).includes("..");

function checkModels(v: unknown, where: string): RoleModels {
	if (!isPlainObject(v)) throw new Error(`${where} must be an object of role: model`);
	for (const [role, model] of Object.entries(v)) {
		if (!ROLES.includes(role as Role)) throw new Error(`${where}: no role named ${role}`);
		if (typeof model !== "string" || !validModelName(model)) throw new Error(`${where}: invalid model name for ${role}`);
	}
	return v as RoleModels;
}

/** The file's whole shape. Anything else is refused: a setting that is ignored would look like it worked. */
export function checkSettings(v: unknown): CrewSettings {
	if (!isPlainObject(v)) throw new Error("settings must be an object");
	for (const key of Object.keys(v)) if (![...BOOLEANS, "tier2", "models", "repos"].includes(key)) throw new Error(`unknown setting: ${key}`);
	for (const key of BOOLEANS) if (v[key] !== undefined && typeof v[key] !== "boolean") throw new Error(`${key} must be true or false`);
	checkTier2(v.tier2);
	if (v.models !== undefined) checkModels(v.models, "models");
	if (v.repos !== undefined) {
		if (!isPlainObject(v.repos)) throw new Error("repos must be an object of folder: settings");
		for (const [repo, entry] of Object.entries(v.repos)) {
			if (!isLocalPath(repo)) throw new Error(`repos: ${repo} must be an absolute local path without ..`);
			if (!isPlainObject(entry)) throw new Error(`repos: ${repo} must be an object`);
			for (const key of Object.keys(entry)) if (key !== "models") throw new Error(`repos: ${key} cannot be set for one folder`);
			if (entry.models !== undefined) checkModels(entry.models, `repos: ${repo}`);
		}
	}
	return v as CrewSettings;
}

/** No file: no settings. A broken file stops the command: falling back to defaults could silently change who approves. */
export function readSettings(home: string): CrewSettings {
	const file = settingsFile(home);
	if (!existsSync(file)) return {};
	try {
		return checkSettings(JSON.parse(readFileSync(file, "utf8")));
	} catch (e) {
		throw new Error(`${file}: ${e instanceof Error ? e.message : e}`);
	}
}

/** Written whole, so a reader never sees half a file. */
export function saveSettings(home: string, settings: CrewSettings): void {
	const file = settingsFile(home);
	const tmp = `${file}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(checkSettings(settings), null, 2)}\n`, { mode: 0o600 });
	chmodSync(tmp, 0o600);
	renameSync(tmp, file);
}

/** The settings after a save from the panel, refused if no job could run with them. */
export function updateSettings(current: CrewSettings, update: SettingsUpdate): CrewSettings {
	// runTests is set by hand in the file only: a panel token (which a step can read) must not turn on code runs outside the gate.
	// tier2 only makes jobs stop earlier, so the panel may set it.
	const unknown = Object.keys(update).filter((k) => ![...BOOLEANS.filter((b) => b !== "runTests"), "tier2", "models", "repo"].includes(k));
	if (unknown.length) throw new Error(`unknown field: ${unknown.join(", ")}`);
	const next: CrewSettings = { ...current };
	if (update.autoApprove !== undefined) next.autoApprove = update.autoApprove;
	for (const key of ["skipPlanApproval", "skipPushApproval"] as const) {
		if (update[key] === undefined) continue;
		next[key] = update[key];
		// The panel saves both skips, so the old shorthand has nothing left to say: dropping it ends the second source of truth.
		if (update.autoApprove === undefined) delete next.autoApprove;
	}
	if (update.fileIssues !== undefined) next.fileIssues = update.fileIssues;
	if (update.tier2 !== undefined) {
		checkTier2(update.tier2);
		if (update.tier2 === "ask") delete next.tier2;
		else next.tier2 = update.tier2;
	}
	if (update.repo !== undefined) {
		if (typeof update.repo !== "string" || !isLocalPath(update.repo)) throw new Error("repo must be an absolute local path without ..");
		if (update.models === undefined) throw new Error("repo needs models");
		const repo = resolve(update.repo);
		const models = checkModels(update.models, "models");
		const { [repo]: _old, ...others } = next.repos ?? {};
		const repos = Object.keys(models).length ? { ...others, [repo]: { models } } : others;
		if (Object.keys(repos).length) next.repos = repos;
		else delete next.repos;
		if (Object.keys(models).length) loadConfig(repo, undefined, { global: next.models, folder: models });
	} else if (update.models !== undefined) {
		const models = checkModels(update.models, "models");
		if (Object.keys(models).length) next.models = models;
		else delete next.models;
		validateConfig({ ...DEFAULTS, models: { ...DEFAULTS.models, ...models } }, false, "crew settings");
	}
	return checkSettings(next);
}

/**
 * The config for a step: read fresh each time a command moves a job, like `.crew.json`.
 * `repo` is the job's checkout (its `.crew.json`); `base` is the folder the override is saved under, for a worktree its main checkout.
 */
export function settingsConfigFor(home: string, operator?: Record<Role, string>): (repo: string, base?: string) => CrewConfig {
	return (repo, base = repo) => {
		const s = readSettings(home);
		return loadConfig(repo, operator, { global: s.models, folder: s.repos?.[base]?.models });
	};
}

export interface RunFlags {
	skipPlanApproval?: boolean;
	skipPushApproval?: boolean;
	/** Shorthand for both skips. */
	autoApprove?: boolean;
	noIssues?: boolean;
	/** Crew runs the test command on this machine (see `CrewSettings.runTests`). */
	runTests?: boolean;
}

/**
 * The approvals and filing of a new local job. Per approval, the first answer wins: its own flag, the job's `--auto-approve`,
 * the settings' own skip, the settings' old `autoApprove`. `plain`: this run has no permission gate, and a job with neither a
 * gate nor an approval has nothing left to stop it.
 */
export function resolveRunOptions(settings: CrewSettings, flags: RunFlags, plain = false): { skipPlanApproval?: true; skipPushApproval?: true; noIssues?: true; runTests?: true; tier2?: "proposal" } {
	if (plain && (flags.autoApprove || flags.skipPlanApproval || flags.skipPushApproval)) throw new Error("skipping an approval needs the permission gate; this run has none (CREW_PI_NO_EXTENSIONS)");
	const skip = (own: boolean | undefined, global: boolean | undefined) => !plain && (own ?? flags.autoApprove ?? global ?? settings.autoApprove ?? false);
	const noIssues = flags.noIssues ?? settings.fileIssues === false;
	return {
		...(skip(flags.skipPlanApproval, settings.skipPlanApproval) ? { skipPlanApproval: true } : {}),
		...(skip(flags.skipPushApproval, settings.skipPushApproval) ? { skipPushApproval: true } : {}),
		...(noIssues ? { noIssues: true } : {}),
		...((flags.runTests ?? settings.runTests) ? { runTests: true } : {}),
		// Saved on the job: a Tier 2 plan then ends as a proposal. `skip` is for board passes; a job someone started asks.
		...(settings.tier2 === "proposal" ? { tier2: "proposal" as const } : {}),
	};
}
