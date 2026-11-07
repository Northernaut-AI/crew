import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join, posix, resolve, win32 } from "node:path";
import { ALLOWED_TOOLS, checkModelSetting, DEFAULTS, type CrewConfig, layerModels, loadConfig, MAX_SPEND_CAP_USD, type ModelSettings, validateConfig } from "./config.ts";
import { cleanExclude, orphanHalves, pairProblem } from "./tier2-lists.ts";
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
	 * New job checks for a duplicate first (#114, src/flow-triage.ts): a triager step reads the repo's issues and PRs, then crew files
	 * the task as an issue, assigns it to you and runs the job for it, or stops and names the duplicate. Absent: off. `crew run --triage`
	 * / `--no-triage` beat it. Needs a GitHub remote, a gh login and the permission gate.
	 */
	triageNewJobs?: boolean;
	/**
	 * New jobs file the ideas (`enhancement`) their steps report right after each step that ends cleanly, not when the job stops
	 * (#118, src/issues.ts `fileEnhancementsNow`). Absent: off. `crew run --file-enhancements` / `--no-file-enhancements` beat it.
	 */
	fileEnhancements?: boolean;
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
	/** For every repo, under each repo's `.crew.json`. A role's model, or `{ model, fallback }` (#117). */
	models?: ModelSettings;
	/**
	 * More Tier 2 globs for every folder, on top of the repo's risk-map.yml (or the built-in list, with none: they only add, #153).
	 * They stop crew's own checks (plan, push, list run, CI), and the permission gate gets them as CREW_TIER2_GLOBS (#145).
	 */
	tier2Paths?: string[];
	/**
	 * Built-in Tier 2 entries to leave out, exactly as written, for every folder (#143, northernaut-pi ADR 0004). Only in a folder with
	 * no risk-map.yml; never the gate's own rules (risk-map.yml, .pi, product-pack.yml). The gate gets them as CREW_TIER2_EXCLUDE. Lowers a guard
	 * on purpose: a job can then change those files with no person approving. Only here, never in `.crew.json`.
	 */
	tier2Exclude?: string[];
	/** Per folder (the job's main checkout), over `.crew.json`. Keys are matched by `folderKey`. */
	repos?: Record<string, RepoSettings>;
	/**
	 * One limit on what all jobs together spend in `spendWindow` (#112, src/budget.ts). Reached: no new job or step starts. Only here,
	 * never in `.crew.json`, which a worker can write. Absent: no such limit.
	 */
	spendCapUsd?: number;
	/** The window of `spendCapUsd`: a UTC calendar day, a UTC calendar month, or all time. Absent: month. Only with a cap. */
	spendWindow?: SpendWindow;
}

/** One folder's settings under `repos`. */
export interface RepoSettings {
	models?: ModelSettings;
	tier2Paths?: string[];
	/** Added to the global `tier2Exclude` for this folder: both lists apply. */
	tier2Exclude?: string[];
}

export const SPEND_WINDOWS = ["day", "month", "total"] as const;
export type SpendWindow = (typeof SPEND_WINDOWS)[number];

/** What the panel may send to change the settings. */
export interface SettingsUpdate {
	skipPlanApproval?: boolean;
	skipPushApproval?: boolean;
	autoApprove?: boolean;
	fileIssues?: boolean;
	triageNewJobs?: boolean;
	fileEnhancements?: boolean;
	tier2?: Tier2Mode;
	/** Replaces the global models, or the folder's with `repo`. Empty clears them. A role's model, or `{ model, fallback }` (#117). */
	models?: ModelSettings;
	/** Replaces the global Tier 2 globs, or the folder's with `repo`. Empty clears them. */
	tier2Paths?: string[];
	/** Replaces the global built-in entries to leave out, or the folder's with `repo` (#143). Empty clears them. */
	tier2Exclude?: string[];
	repo?: string;
	/** The spending cap for all jobs, always global, also with `repo`. null removes it, and its window with it. */
	spendCapUsd?: number | null;
	spendWindow?: SpendWindow;
}

const BOOLEANS = ["skipPlanApproval", "skipPushApproval", "autoApprove", "fileIssues", "runTests", "triageNewJobs", "fileEnhancements"];
export const TIER2_MODES = ["ask", "proposal", "skip"] as const;
export type Tier2Mode = (typeof TIER2_MODES)[number];
const checkTier2 = (v: unknown) => {
	if (v !== undefined && !TIER2_MODES.includes(v as Tier2Mode)) throw new Error(`tier2 must be one of ${TIER2_MODES.join(", ")}`);
};
const ROLES = Object.keys(ALLOWED_TOOLS) as Role[];

export const MAX_TIER2_GLOBS = 100;
export const MAX_GLOB_LENGTH = 200;

/**
 * Why one Tier 2 glob, as typed, cannot be saved, or undefined when it can (trimmed, it is saved as is). A glob that could never
 * match a repo path (absolute, negated, with `..`) is refused: it would look like it worked. The panel asks this for each row
 * as you type (POST /api/globs), so the rule lives here only (#149).
 */
export function globProblem(raw: string): string | undefined {
	const glob = raw.trim();
	const shown = JSON.stringify(raw.slice(0, 40));
	if (!glob) return "a glob cannot be empty";
	if (glob.length > MAX_GLOB_LENGTH) return `a glob is at most ${MAX_GLOB_LENGTH} characters`;
	if (/[\u0000-\u001f\u007f]/.test(glob)) return `${shown} has a control character`;
	if (glob.startsWith("/") || glob.startsWith("!")) return `${shown} must not start with / or !, it would never match a repo path`;
	if (glob.split(/[\\/]/).includes("..")) return `${shown} must not have a .. segment, it would never match a repo path`;
	return undefined;
}

/** A Tier 2 glob list, trimmed and without repeats, each glob checked by `globProblem`. */
export function cleanGlobs(v: unknown, where: string): string[] {
	if (!Array.isArray(v)) throw new Error(`${where} must be a list of globs`);
	if (v.length > MAX_TIER2_GLOBS) throw new Error(`${where}: at most ${MAX_TIER2_GLOBS} globs`);
	const out: string[] = [];
	for (const raw of v) {
		if (typeof raw !== "string") throw new Error(`${where}: each glob must be a string`);
		const problem = globProblem(raw);
		if (problem) throw new Error(`${where}: ${problem}`);
		if (!out.includes(raw.trim())) out.push(raw.trim());
	}
	return out;
}

/** The file's own lists are checked as they stand: a hand-edited glob with spaces around it is an error, not a silent fix. */
function checkGlobs(v: unknown, where: string): void {
	const clean = cleanGlobs(v, where);
	if ((v as string[]).some((g, i) => g !== clean[i])) throw new Error(`${where}: globs must be trimmed and listed once`);
}

export const settingsFile = (home: string) => join(home, "settings.json");

/**
 * A folder as `repos` keys compare it (#82): resolved, with no trailing separator, `/` and `\` the same on Windows, and there in
 * any letter case. `folderKey` of a key and of a job's folder are equal when the override is for that folder.
 */
export const folderKey = (folder: string, platform: NodeJS.Platform = process.platform): string => (platform === "win32" ? win32.resolve(folder).toLowerCase() : posix.resolve(folder));

/** The `repos` key for `folder`, as written in the file, or undefined. Every lookup of a folder's override goes through it. */
export const repoKey = (settings: CrewSettings, folder: string, platform: NodeJS.Platform = process.platform): string | undefined =>
	Object.keys(settings.repos ?? {}).find((k) => folderKey(k, platform) === folderKey(folder, platform));

/** The override for `folder`, or undefined. */
export const repoEntry = (settings: CrewSettings, folder: string, platform: NodeJS.Platform = process.platform): RepoSettings | undefined => {
	const key = repoKey(settings, folder, platform);
	return key === undefined ? undefined : settings.repos?.[key];
};

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const isLocalPath = (p: string) => isAbsolute(p) && !/^[\\/]{2}/.test(p) && !p.split(/[\\/]/).includes("..");

function checkModels(v: unknown, where: string): ModelSettings {
	if (!isPlainObject(v)) throw new Error(`${where} must be an object of role: model`);
	for (const [role, model] of Object.entries(v)) {
		if (!ROLES.includes(role as Role)) throw new Error(`${where}: no role named ${role}`);
		checkModelSetting(role, model, where);
	}
	return v as ModelSettings;
}

/** A cap a typo cannot turn into no cap: a finite number above 0, at most MAX_SPEND_CAP_USD. A window only with a cap: alone it would do nothing. */
function checkSpend(v: Record<string, unknown>): void {
	if (v.spendCapUsd !== undefined && !(typeof v.spendCapUsd === "number" && v.spendCapUsd > 0 && v.spendCapUsd <= MAX_SPEND_CAP_USD)) throw new Error(`spendCapUsd must be a number above 0 and at most ${MAX_SPEND_CAP_USD}`);
	if (v.spendWindow !== undefined && !SPEND_WINDOWS.includes(v.spendWindow as SpendWindow)) throw new Error(`spendWindow must be one of ${SPEND_WINDOWS.join(", ")}`);
	if (v.spendWindow !== undefined && v.spendCapUsd === undefined) throw new Error("spendWindow needs spendCapUsd");
}

/**
 * The file's whole shape. Anything else is refused: a setting that is ignored would look like it worked. The `repos` keys come back
 * resolved, with no trailing separator (#82); two keys for one folder (`folderKey`) are refused, since only one could apply.
 */
export function checkSettings(v: unknown, platform: NodeJS.Platform = process.platform): CrewSettings {
	if (!isPlainObject(v)) throw new Error("settings must be an object");
	for (const key of Object.keys(v)) if (![...BOOLEANS, "tier2", "tier2Paths", "tier2Exclude", "models", "repos", "spendCapUsd", "spendWindow"].includes(key)) throw new Error(`unknown setting: ${key}`);
	for (const key of BOOLEANS) if (v[key] !== undefined && typeof v[key] !== "boolean") throw new Error(`${key} must be true or false`);
	checkTier2(v.tier2);
	checkSpend(v);
	if (v.models !== undefined) checkModels(v.models, "models");
	if (v.tier2Paths !== undefined) checkGlobs(v.tier2Paths, "tier2Paths");
	if (v.tier2Exclude !== undefined) cleanExclude(v.tier2Exclude, "tier2Exclude", true);
	const globalExclude = (v.tier2Exclude as string[] | undefined) ?? [];
	const half = pairProblem(globalExclude);
	if (half) throw new Error(`tier2Exclude: ${half}`);
	if (v.repos !== undefined) {
		if (!isPlainObject(v.repos)) throw new Error("repos must be an object of folder: settings");
		const seen = new Map<string, string>();
		for (const [repo, entry] of Object.entries(v.repos)) {
			if (!isLocalPath(repo)) throw new Error(`repos: ${repo} must be an absolute local path without ..`);
			if (!isPlainObject(entry)) throw new Error(`repos: ${repo} must be an object`);
			for (const key of Object.keys(entry)) if (key !== "models" && key !== "tier2Paths" && key !== "tier2Exclude") throw new Error(`repos: ${key} cannot be set for one folder`);
			if (entry.models !== undefined) checkModels(entry.models, `repos: ${repo}`);
			if (entry.tier2Paths !== undefined) checkGlobs(entry.tier2Paths, `repos: ${repo}: tier2Paths`);
			if (entry.tier2Exclude !== undefined) cleanExclude(entry.tier2Exclude, `repos: ${repo}: tier2Exclude`, true);
			// A folder's list and the global one apply together, so a pair split between them is half a pair too (#143).
			const halfHere = pairProblem([...globalExclude, ...((entry.tier2Exclude as string[] | undefined) ?? [])]);
			if (halfHere) throw new Error(`repos: ${repo}: tier2Exclude, with the global tier2Exclude: ${halfHere}`);
			// The gate uses only the first MAX_TIER2_GLOBS of CREW_TIER2_GLOBS (#145): a folder's list and the global one together stay within it.
			const both = new Set([...((entry.tier2Paths as string[] | undefined) ?? []), ...((v.tier2Paths as string[] | undefined) ?? [])]);
			if (both.size > MAX_TIER2_GLOBS) throw new Error(`repos: ${repo}: tier2Paths: with the global tier2Paths, at most ${MAX_TIER2_GLOBS} globs (${both.size})`);
			const twin = seen.get(folderKey(repo, platform));
			if (twin !== undefined) throw new Error(`repos: ${twin} and ${repo} are the same folder: keep one`);
			seen.set(folderKey(repo, platform), repo);
		}
		const pathOf = platform === "win32" ? win32 : posix;
		return { ...v, repos: Object.fromEntries(Object.entries(v.repos).map(([k, e]) => [pathOf.resolve(k), e])) } as CrewSettings;
	}
	return v as CrewSettings;
}

/**
 * The Tier 2 lists in the settings that apply to this folder: its own globs, the global ones, and the built-in entries both scopes
 * leave out (`exclude`, #143: the two lists together). A folder key matches by `folderKey`.
 */
export function settingsTier2(settings: CrewSettings, repo: string, platform: NodeJS.Platform = process.platform): { folder: string[]; global: string[]; exclude: string[] } {
	const own = repoEntry(settings, repo, platform);
	return { folder: own?.tier2Paths ?? [], global: settings.tier2Paths ?? [], exclude: [...new Set([...(settings.tier2Exclude ?? []), ...(own?.tier2Exclude ?? [])])] };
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

/** `repos` with the half a pair that `global` no longer completes taken out of each folder's `tier2Exclude`; an entry left empty goes. */
function dropOrphans(repos: Record<string, RepoSettings>, global: readonly string[]): Record<string, RepoSettings> {
	const kept: Record<string, RepoSettings> = {};
	for (const [folder, entry] of Object.entries(repos)) {
		const list = entry.tier2Exclude ?? [];
		const orphans = orphanHalves(global, list);
		const own: RepoSettings = { ...entry };
		if (orphans.length) {
			const left = list.filter((g) => !orphans.includes(g));
			if (left.length) own.tier2Exclude = left;
			else delete own.tier2Exclude;
		}
		if (!orphans.length || Object.keys(own).length) kept[folder] = own;
	}
	return kept;
}

/** The settings after a save from the panel, refused if no job could run with them. */
export function updateSettings(current: CrewSettings, update: SettingsUpdate): CrewSettings {
	// runTests is set by hand in the file only: a panel token (which a step can read) must not turn on code runs outside the gate.
	// tier2 only makes jobs stop earlier, so the panel may set it. tier2Paths only adds to what stops them, also with no risk-map.yml (#153).
	// The spending cap is the panel's too (#112): a panel token holder can already approve and start jobs.
	// tier2Exclude lowers a guard (#143): the owners chose to let the panel set it, after a confirm sheet that says what it does.
	const unknown = Object.keys(update).filter((k) => ![...BOOLEANS.filter((b) => b !== "runTests"), "tier2", "tier2Paths", "tier2Exclude", "models", "repo", "spendCapUsd", "spendWindow"].includes(k));
	if (unknown.length) throw new Error(`unknown field: ${unknown.join(", ")}`);
	const next: CrewSettings = { ...current };
	if (update.spendCapUsd === null) {
		delete next.spendCapUsd;
		delete next.spendWindow;
	} else if (update.spendCapUsd !== undefined) next.spendCapUsd = update.spendCapUsd;
	if (update.spendWindow !== undefined) next.spendWindow = update.spendWindow;
	if (update.autoApprove !== undefined) next.autoApprove = update.autoApprove;
	for (const key of ["skipPlanApproval", "skipPushApproval"] as const) {
		if (update[key] === undefined) continue;
		next[key] = update[key];
		// The panel saves both skips, so the old shorthand has nothing left to say: dropping it ends the second source of truth.
		if (update.autoApprove === undefined) delete next.autoApprove;
	}
	if (update.fileIssues !== undefined) next.fileIssues = update.fileIssues;
	if (update.triageNewJobs !== undefined) next.triageNewJobs = update.triageNewJobs; // it only adds a stop before a job starts
	if (update.fileEnhancements !== undefined) next.fileEnhancements = update.fileEnhancements; // as fileIssues: the panel can already file
	if (update.tier2 !== undefined) {
		checkTier2(update.tier2);
		if (update.tier2 === "ask") delete next.tier2;
		else next.tier2 = update.tier2;
	}
	if (update.repo !== undefined) {
		if (typeof update.repo !== "string" || !isLocalPath(update.repo)) throw new Error("repo must be an absolute local path without ..");
		if (update.models === undefined && update.tier2Paths === undefined && update.tier2Exclude === undefined) throw new Error("repo needs models, tier2Paths or tier2Exclude");
		const repo = resolve(update.repo);
		// The folder's entry is merged, not rebuilt: a models save keeps its globs, and a globs save keeps its models. A key written another way (#82) is that entry.
		const { [repoKey(next, repo) ?? repo]: old, ...others } = next.repos ?? {};
		const entry: RepoSettings = { ...old };
		const models = update.models === undefined ? undefined : checkModels(update.models, "models");
		if (models) {
			if (Object.keys(models).length) entry.models = models;
			else delete entry.models;
		}
		if (update.tier2Paths !== undefined) {
			const globs = cleanGlobs(update.tier2Paths, "tier2Paths");
			if (globs.length) entry.tier2Paths = globs;
			else delete entry.tier2Paths;
		}
		if (update.tier2Exclude !== undefined) {
			const exclude = cleanExclude(update.tier2Exclude, "tier2Exclude", false);
			if (exclude.length) entry.tier2Exclude = exclude;
			else delete entry.tier2Exclude;
		}
		const repos = Object.keys(entry).length ? { ...others, [repo]: entry } : others;
		if (Object.keys(repos).length) next.repos = repos;
		else delete next.repos;
		if (models && Object.keys(models).length) loadConfig(repo, undefined, { global: next.models, folder: models });
	} else {
		if (update.models !== undefined) {
			const models = checkModels(update.models, "models");
			if (Object.keys(models).length) next.models = models;
			else delete next.models;
			validateConfig({ ...DEFAULTS, ...layerModels(DEFAULTS.models, [models], "crew settings") }, false, "crew settings");
			// Every folder with an override, with its .crew.json: a global save that breaks one would fail each later step there (#82).
			for (const [folder, own] of Object.entries(next.repos ?? {})) {
				try {
					loadConfig(folder, undefined, { global: next.models, folder: own.models });
				} catch (e) {
					throw new Error(`with these models for all folders, ${folder} cannot run a job: ${e instanceof Error ? e.message : e}`);
				}
			}
		}
		if (update.tier2Paths !== undefined) {
			const globs = cleanGlobs(update.tier2Paths, "tier2Paths");
			if (globs.length) next.tier2Paths = globs;
			else delete next.tier2Paths;
		}
		if (update.tier2Exclude !== undefined) {
			const exclude = cleanExclude(update.tier2Exclude, "tier2Exclude", false);
			if (exclude.length) next.tier2Exclude = exclude;
			else delete next.tier2Exclude;
			// A save that only puts protection back is never refused for another folder's half pair: that folder's orphan half goes with it (#167).
			// A save that adds an entry keeps the full check.
			if (next.repos && exclude.every((g) => (current.tier2Exclude ?? []).includes(g))) {
				next.repos = dropOrphans(next.repos, exclude);
				if (!Object.keys(next.repos).length) delete next.repos;
			}
		}
	}
	return checkSettings(next);
}

/**
 * What POST /api/settings answers besides the settings: `excluded`, the scope's built-in entries left out now, so the next Remove or
 * Put back starts from them (#143), and `dropped`, the orphan halves a put back for all folders took out of folder lists (#167).
 * Built from the settings alone, never from risk-map.yml: a map that cannot be read must not turn a saved change into an error (#167).
 */
export function saveAnswer(before: CrewSettings, after: CrewSettings, repo: unknown, platform: NodeJS.Platform = process.platform): { excluded: { global: string[]; folder: string[] }; dropped: { folder: string; entries: string[] }[] } {
	const folder = typeof repo === "string" ? (repoEntry(after, resolve(repo), platform)?.tier2Exclude ?? []) : [];
	// Only a save for all folders drops a folder's entries; a folder's own save changes its own list as asked.
	const dropped = typeof repo === "string" ? [] : Object.entries(before.repos ?? {}).flatMap(([path, e]) => {
		const entries = (e.tier2Exclude ?? []).filter((g) => !(repoEntry(after, path, platform)?.tier2Exclude ?? []).includes(g));
		return entries.length ? [{ folder: path, entries }] : [];
	});
	return { excluded: { global: after.tier2Exclude ?? [], folder }, dropped };
}

/**
 * The config for a step: read fresh each time a command moves a job, like `.crew.json`.
 * `repo` is the job's checkout (its `.crew.json`); `base` is the folder the override is saved under, for a worktree its main checkout.
 */
export function settingsConfigFor(home: string, operator?: Record<Role, string>): (repo: string, base?: string) => CrewConfig {
	return (repo, base = repo) => {
		const s = readSettings(home);
		return loadConfig(repo, operator, { global: s.models, folder: repoEntry(s, base)?.models });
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
	/** The duplicate check first (see `CrewSettings.triageNewJobs`). */
	triage?: boolean;
	/** Ideas filed after each step (see `CrewSettings.fileEnhancements`). */
	fileEnhancements?: boolean;
}

/**
 * The approvals and filing of a new local job. Per approval, the first answer wins: its own flag, the job's `--auto-approve`,
 * the settings' own skip, the settings' old `autoApprove`. `plain`: this run has no permission gate, and a job with neither a
 * gate nor an approval has nothing left to stop it.
 */
export function resolveRunOptions(settings: CrewSettings, flags: RunFlags, plain = false): { skipPlanApproval?: true; skipPushApproval?: true; noIssues?: true; runTests?: true; tier2?: "proposal"; triage?: true; fileEnhancements?: true } {
	if (plain && (flags.autoApprove || flags.skipPlanApproval || flags.skipPushApproval)) throw new Error("skipping an approval needs the permission gate; this run has none (CREW_PI_NO_EXTENSIONS)");
	const triage = flags.triage ?? settings.triageNewJobs ?? false;
	if (plain && triage) throw new Error("the duplicate check reads issues and PRs that other people write, so it needs the permission gate; this run has none (CREW_PI_NO_EXTENSIONS, the panel's crew-plain). Turn off Check for duplicates first in the panel's Settings (triageNewJobs in settings.json), or start with --no-triage, or use the crew profile with the gate");
	const ideas = flags.fileEnhancements ?? settings.fileEnhancements ?? false;
	if (plain && ideas && !(flags.noIssues ?? settings.fileIssues === false)) throw new Error("filing ideas right away puts model text on GitHub before a person read it, so it needs the permission gate; this run has none (CREW_PI_NO_EXTENSIONS, the panel's crew-plain). Turn off File ideas right away in the panel's Settings (fileEnhancements in settings.json), or start with --no-file-enhancements, or use the crew profile with the gate");
	const skip = (own: boolean | undefined, global: boolean | undefined) => !plain && (own ?? flags.autoApprove ?? global ?? settings.autoApprove ?? false);
	const noIssues = flags.noIssues ?? settings.fileIssues === false;
	return {
		...(skip(flags.skipPlanApproval, settings.skipPlanApproval) ? { skipPlanApproval: true } : {}),
		...(skip(flags.skipPushApproval, settings.skipPushApproval) ? { skipPushApproval: true } : {}),
		...(noIssues ? { noIssues: true } : {}),
		...((flags.runTests ?? settings.runTests) ? { runTests: true } : {}),
		// Saved on the job: a Tier 2 plan then ends as a proposal. `skip` is for board passes; a job someone started asks.
		...(settings.tier2 === "proposal" ? { tier2: "proposal" as const } : {}),
		...(triage ? { triage: true } : {}),
		...(!noIssues && ideas ? { fileEnhancements: true } : {}),
	};
}
