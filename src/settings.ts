import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, posix, resolve, win32 } from "node:path";
import { type CostCap, type CrewConfig, loadConfig, MAX_CHAT_BUDGET_USD, type ModelSettings } from "./config.ts";
import { checkJobCostCap, checkSpend, SPEND_WINDOWS, type SpendWindow } from "./settings-spend.ts";
import { applyModelChoices, checkModelChoices, checkModels, isPlainObject } from "./settings-models.ts";
import { type ClaudeSettings, checkClaudeSettings, checkEngine, folderKey, isLocalPath, resolveRunOptions, type RunFlags, SETTINGS_ENGINES, type SettingsEngine } from "./run-options.ts";
import { applyOwnerRules, checkOwnerRules, OWNER_KEYS, type OwnerRules, ownerRulesFor, retireAskNames } from "./owner-rules.ts";
import { applyHouseRules, checkHouseRules, resolveHouseRules } from "./house-rules.ts";
import { checkGlobs, cleanExclude, cleanGlobs, dropOrphans, MAX_SETTINGS_TIER2_GLOBS, pairProblem } from "./tier2-lists.ts";
export { cleanGlobs, globProblem, MAX_GLOB_LENGTH, MAX_SETTINGS_TIER2_GLOBS, MAX_TIER2_GLOBS } from "./tier2-lists.ts";
import type { PickMode, Role } from "./types.ts";
import { checkPickMode } from "./pick-mode.ts";
import type { PhaseSkips } from "./phase-skips.ts";
import { type AskFor, checkAskFor, mergeAskFor } from "./stops.ts";

/**
 * Your own settings for this machine: `<CREW_HOME>/settings.json`. Outside every checkout on purpose, because a
 * worker can write `.crew.json`, so nothing that removes an approval may ever be read from a repo.
 */
export interface CrewSettings extends OwnerRules, PhaseSkips {
	/** New local jobs pass the plan with no person. A job's own flag beats it. */
	skipPlanApproval?: boolean;
	/** New local jobs push and open a PR on an approving review with no person. A job's own flag beats it. */
	skipPushApproval?: boolean;
	/** Skip Tier 2 rules (ADR 0034): your own new jobs change the built-in list's files and your paths with no person asked; never secrets, Always or risk-map.yml entries. */
	skipTier2?: boolean;
	/** With `skipTier2`: globs that still ask a person (ADR 0034), for all folders. Sent to the gate as Tier 2, as `tier2Paths` are. */
	skipTier2Except?: string[];
	/** Both of the two above, for a settings file from before they existed. An explicit flag of its own beats it. */
	autoApprove?: boolean;
	/** New local and board jobs file what their steps reported after the push. Absent: on. A CI job asks with --file-issues instead. */
	fileIssues?: boolean;
	/** New job checks for a duplicate first (#114, src/flow-triage.ts). Absent: off. `crew run --triage` / `--no-triage` beat it. Needs a GitHub remote, a gh login and the gate. */
	triageNewJobs?: boolean;
	/** New jobs file the ideas their steps report after each clean step (#118, src/issues.ts `fileEnhancementsNow`). Absent: off. `crew run --file-enhancements` beats it. */
	fileEnhancements?: boolean;
	/** New local jobs (no sandbox) run the repo's tests on this machine, outside the gate, with your login (agent-written code). Absent: off. The panel sets it too (ADR 0036). */
	runTests?: boolean;
	headless?: boolean; // headless mode (ADR 0036, src/stops.ts): every row of the list of stops is off; new jobs skip the plan and the push
	askFor?: AskFor; // the rows of the list of stops you turned off (`false`); an absent row asks, as before
	/** The Docker sandbox for local jobs (#186, ADR 0002): `on`, `off`, absent: on when Docker answers. Set by hand: the panel cannot. A `.crew.json` `sandbox` beats `off`. */
	sandbox?: "on" | "off";
	/**
	 * New jobs let the permission gate run some of the repo's own package.json scripts without Jev, exactly (#176, ADR 0020, src/repo-scripts.ts):
	 * allowed names whose bodies call only known local tools, read from the job's start commit.
	 * Absent: on. Only where the allowed list applies (#69). Only here, never in `.crew.json`.
	 */
	repoScriptCommands?: boolean;
	/**
	 * What a job does when its plan touches Tier 2, which the permission gate never lets a crew step change (#100).
	 * `ask` (absent): stop for a person, even with plan approval skipped. `proposal`: end the job with the plan as a proposal,
	 * with no code written. `skip`: as `ask`, and board passes do not pick `risk:tier2` issues.
	 */
	tier2?: Tier2Mode;
	/** For every repo, under each repo's `.crew.json`. A role's model, or `{ model, fallback }` (#117). */
	models?: ModelSettings;
	/** The model picker's lists (ADR 0037): with one, a job's first planner, worker or reviewer step picks their models. Never in `.crew.json`. */
	modelChoices?: Partial<Record<Role, string[]>>;
	/** The model picker's on/off switch: `false` turns it off and keeps `modelChoices`, the folders' lists too. Absent: on. */
	modelPicker?: boolean;
	/** A review may run on the model that wrote the code (#181 off, ADR 0037): the only check before an unattended push gets weaker. Absent: off. */
	allowSameModelReview?: boolean;
	/** How the model picker weighs cost for a new job (#381, ADR 0037). Global only; a job's `--pick-mode` beats it. Absent: best. */ pickMode?: PickMode;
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
	/** The cost cap of a new job when nothing else sets it (src/settings.ts `settingsConfigFor`): above 0, at most MAX_COST_CAP_USD. `crew run --cost-cap` and a folder's `.crew.json` costCapUsd beat it. Absent: 5. "unlimited" (#396) only with spendCapUsd. */
	jobCostCapUsd?: CostCap;
	/**
	 * Crew answers before it asks a person (#208, #179, ADR 0023): the person's precedents, the judge, one automatic first answer per cause.
	 * Absent: on. A folder's own value under `repos` beats it. Only here, never in `.crew.json`. Off: crew stops for a person as before.
	 */
	autoAnswer?: boolean;
	/** Calls that can wait go into one summary every this many minutes (#182, src/calls.ts), 1 to MAX_SUMMARY_MINUTES. Absent: 60. 0: no summary, each call at once. */
	summaryMinutes?: number;
	/** Crew merges a PR it pushed with no person, once its checks are green (#116, ADR 0024, src/auto-merge.ts). Absent: on, with proof of the gate. A folder's own value wins. Never `.crew.json`. */
	autoMerge?: boolean;
	/** Which coding engine new local and board jobs start on (#195, ADR 0021): `pi` (absent) or `claude`. `crew run --engine` and `CREW_ENGINE` beat it. */
	engine?: SettingsEngine;
	/** The user's house rules for every step, after the repo's AGENTS.md (#272, ADR 0030, src/house-rules.ts). At most MAX_HOUSE_RULES characters. Only here, never in `.crew.json`. */
	houseRules?: string;
	/** What one answer of the thread chat may spend, in USD (#265, ADR 0031, src/chat.ts): above 0, at most MAX_CHAT_BUDGET_USD. Absent: DEFAULT_CHAT_BUDGET_USD. Only here, never in `.crew.json`. */
	chatBudget?: number;
	/** Your own Claude Code plugins and skills for `claude` steps (#195, ADR 0021). Set in `settings.json` or by the panel's Skills and plugins section (ADR 0038); never from `.crew.json`. */
	claude?: ClaudeSettings;
}

/** One folder's settings under `repos`. */
export interface RepoSettings extends OwnerRules {
	models?: ModelSettings;
	tier2Paths?: string[];
	/** Added to the global `tier2Exclude` for this folder: both lists apply. */
	tier2Exclude?: string[];
	/** This folder's `autoAnswer`, over the global one. */
	autoAnswer?: boolean;
	/** This folder's `autoMerge`, over the global one. */
	autoMerge?: boolean;
	/** This folder's house rules, replacing the global ones here; an empty text means none (#272). */
	houseRules?: string;
	modelChoices?: Partial<Record<Role, string[]>>; // this folder's picker lists: each replaces the global list of its role (#353)
}

/** What the panel may send to change the settings. */
export interface SettingsUpdate extends OwnerRules, PhaseSkips {
	skipPlanApproval?: boolean;
	skipPushApproval?: boolean;
	skipTier2?: boolean;
	headless?: boolean; runTests?: boolean; askFor?: AskFor; // always global (ADR 0036); askFor merges row by row
	modelChoices?: Partial<Record<Role, string[]>>; modelPicker?: boolean; allowSameModelReview?: boolean; pickMode?: PickMode; // always global (ADR 0037, #352, #381); the lists are replaced whole
	/** Replaces the exceptions to Skip Tier 2 rules; always global. Empty clears them. */
	skipTier2Except?: string[];
	autoApprove?: boolean;
	fileIssues?: boolean;
	triageNewJobs?: boolean;
	fileEnhancements?: boolean;
	repoScriptCommands?: boolean;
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
	jobCostCapUsd?: CostCap | null; // always global, also with `repo`; null removes it (the built-in cap again)
	autoAnswer?: boolean;
	summaryMinutes?: number;
	/** The global value, or the folder's with `repo` (#116). */
	autoMerge?: boolean;
	engine?: SettingsEngine;
	/** The global house rules, or the folder's with `repo`. Empty removes the global text; for a folder it means no rules, and null removes the override (#272). */
	houseRules?: string | null;
}

const BOOLEANS = ["skipPlanApproval", "skipPushApproval", "skipPlan", "skipReview", "skipTier2", "autoApprove", "fileIssues", "runTests", "triageNewJobs", "fileEnhancements", "repoScriptCommands", "autoAnswer", "autoMerge", "headless", "allowSameModelReview", "modelPicker", "pickSkips"];
export const MAX_SUMMARY_MINUTES = 1440;
const checkSummary = (v: unknown) => {
	if (v !== undefined && !(Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_SUMMARY_MINUTES)) throw new Error(`summaryMinutes must be a whole number from 0 to ${MAX_SUMMARY_MINUTES}`);
};
export const TIER2_MODES = ["ask", "proposal", "skip"] as const;
export type Tier2Mode = (typeof TIER2_MODES)[number];
const checkTier2 = (v: unknown) => {
	if (v !== undefined && !TIER2_MODES.includes(v as Tier2Mode)) throw new Error(`tier2 must be one of ${TIER2_MODES.join(", ")}`);
};

export const settingsFile = (home: string) => join(home, "settings.json");
export { type ClaudeSettings, checkClaudeSettings, checkEngine, folderKey, isLocalPath, resolveRunOptions, type RunFlags, SETTINGS_ENGINES, type SettingsEngine, SPEND_WINDOWS, type SpendWindow };

/** The `repos` key for `folder`, as written in the file, or undefined. Every lookup of a folder's override goes through it. */
export const repoKey = (settings: CrewSettings, folder: string, platform: NodeJS.Platform = process.platform): string | undefined =>
	Object.keys(settings.repos ?? {}).find((k) => folderKey(k, platform) === folderKey(folder, platform));

/** The override for `folder`, or undefined. */
export const repoEntry = (settings: CrewSettings, folder: string, platform: NodeJS.Platform = process.platform): RepoSettings | undefined => {
	const key = repoKey(settings, folder, platform);
	return key === undefined ? undefined : settings.repos?.[key];
};

/**
 * The file's whole shape. Anything else is refused: a setting that is ignored would look like it worked. The `repos` keys come back
 * resolved, with no trailing separator (#82); two keys for one folder (`folderKey`) are refused, since only one could apply.
 */
export function checkSettings(raw: unknown, platform: NodeJS.Platform = process.platform): CrewSettings {
	if (!isPlainObject(raw)) throw new Error("settings must be an object");
	const v = retireAskNames(raw); // a file from before ADR 0033: never asks less
	if (v.askFor !== undefined) checkAskFor(v.askFor);
	for (const key of Object.keys(v)) if (![...BOOLEANS, "askFor", "tier2","tier2Paths", "tier2Exclude", "skipTier2Except", "models", "modelChoices", "repos", "spendCapUsd", "spendWindow", "jobCostCapUsd", "summaryMinutes", "engine", "claude", "sandbox", "houseRules", "chatBudget", "pickMode", ...OWNER_KEYS].includes(key)) throw new Error(`unknown setting: ${key}`);
	checkOwnerRules(v, "");
	for (const key of BOOLEANS) if (v[key] !== undefined && typeof v[key] !== "boolean") throw new Error(`${key} must be true or false`);
	if (v.sandbox !== undefined && v.sandbox !== "on" && v.sandbox !== "off") throw new Error(`sandbox must be "on" or "off"`);
	checkTier2(v.tier2);
	checkEngine(v.engine);
	checkSpend(v);
	checkSummary(v.summaryMinutes);
	if (v.chatBudget !== undefined && !(typeof v.chatBudget === "number" && v.chatBudget > 0 && v.chatBudget <= MAX_CHAT_BUDGET_USD)) throw new Error(`chatBudget must be a number above 0 and at most ${MAX_CHAT_BUDGET_USD}`);
	if (v.houseRules !== undefined) checkHouseRules(v.houseRules);
	const claude = v.claude === undefined ? undefined : checkClaudeSettings(v.claude, platform);
	if (v.models !== undefined) checkModels(v.models, "models");
	if (v.modelChoices !== undefined) checkModelChoices(v.modelChoices);
	if (v.pickMode !== undefined) checkPickMode(v.pickMode, "pickMode");
	if (v.tier2Paths !== undefined) checkGlobs(v.tier2Paths, "tier2Paths");
	if (v.skipTier2Except !== undefined) checkGlobs(v.skipTier2Except, "skipTier2Except");
	if (v.skipTier2Except !== undefined) cleanGlobs([...new Set([...((v.tier2Paths as string[] | undefined) ?? []), ...(v.skipTier2Except as string[])])], "skipTier2Except with tier2Paths"); // both go to the gate (#145)
	if (v.tier2Exclude !== undefined) cleanExclude(v.tier2Exclude, "tier2Exclude", true);
	const globalExclude = (v.tier2Exclude as string[] | undefined) ?? [];
	const half = pairProblem(globalExclude);
	if (half) throw new Error(`tier2Exclude: ${half}`);
	const base = claude !== undefined ? { ...v, claude } : v;
	if (v.repos !== undefined) {
		if (!isPlainObject(v.repos)) throw new Error("repos must be an object of folder: settings");
		const seen = new Map<string, string>();
		for (const [repo, entry] of Object.entries(v.repos)) {
			if (!isLocalPath(repo)) throw new Error(`repos: ${repo} must be an absolute local path without ..`);
			if (!isPlainObject(entry)) throw new Error(`repos: ${repo} must be an object`);
			for (const key of Object.keys(entry)) if (![...OWNER_KEYS, "models", "modelChoices", "tier2Paths", "tier2Exclude", "autoAnswer", "autoMerge", "houseRules"].includes(key)) throw new Error(`repos: ${key} cannot be set for one folder`);
			if (entry.modelChoices !== undefined) checkModelChoices(entry.modelChoices, `repos: ${repo}: `);
			for (const key of ["autoAnswer", "autoMerge"]) if (entry[key] !== undefined && typeof entry[key] !== "boolean") throw new Error(`repos: ${repo}: ${key} must be true or false`);
			checkOwnerRules(entry, `repos: ${repo}: `);
			if (entry.houseRules !== undefined) checkHouseRules(entry.houseRules, `repos: ${repo}: houseRules`);
			if (entry.models !== undefined) checkModels(entry.models, `repos: ${repo}`);
			if (entry.tier2Paths !== undefined) checkGlobs(entry.tier2Paths, `repos: ${repo}: tier2Paths`);
			if (entry.tier2Exclude !== undefined) cleanExclude(entry.tier2Exclude, `repos: ${repo}: tier2Exclude`, true);
			// A folder's list and the global one apply together, so a pair split between them is half a pair too (#143).
			const halfHere = pairProblem([...globalExclude, ...((entry.tier2Exclude as string[] | undefined) ?? [])]);
			if (halfHere) throw new Error(`repos: ${repo}: tier2Exclude, with the global tier2Exclude: ${halfHere}`);
			// The gate uses only the first MAX_TIER2_GLOBS of CREW_TIER2_GLOBS (#145): a folder's list and the global one together stay within the settings' share.
			const both = new Set([...((entry.tier2Paths as string[] | undefined) ?? []), ...((v.tier2Paths as string[] | undefined) ?? []), ...((v.skipTier2Except as string[] | undefined) ?? [])]);
			if (both.size > MAX_SETTINGS_TIER2_GLOBS) throw new Error(`repos: ${repo}: tier2Paths: with the global tier2Paths, at most ${MAX_SETTINGS_TIER2_GLOBS} globs (${both.size}): remove ${both.size - MAX_SETTINGS_TIER2_GLOBS}`);
			const twin = seen.get(folderKey(repo, platform));
			if (twin !== undefined) throw new Error(`repos: ${twin} and ${repo} are the same folder: keep one`);
			seen.set(folderKey(repo, platform), repo);
		}
		const pathOf = platform === "win32" ? win32 : posix;
		return { ...base, repos: Object.fromEntries(Object.entries(v.repos).map(([k, e]) => [pathOf.resolve(k), e])) } as CrewSettings;
	}
	return base as CrewSettings;
}

/**
 * The Tier 2 lists in the settings that apply to this folder: its own globs, the global ones, and the built-in entries both scopes
 * leave out (`exclude`, #143: the two lists together). A folder key matches by `folderKey`.
 */
export function settingsTier2(settings: CrewSettings, repo: string, platform: NodeJS.Platform = process.platform): { folder: string[]; global: string[]; exclude: string[]; except: string[] } {
	const own = repoEntry(settings, repo, platform);
	return { folder: own?.tier2Paths ?? [], global: settings.tier2Paths ?? [], exclude: [...new Set([...(settings.tier2Exclude ?? []), ...(own?.tier2Exclude ?? [])])], except: settings.skipTier2Except ?? [] };
}

/** `autoAnswer` for a job's main checkout: the folder's own value, else the global one, else on (#208). */
export const autoAnswerFor = (settings: CrewSettings, folder: string): boolean => !!settings.headless || (repoEntry(settings, folder)?.autoAnswer ?? settings.autoAnswer ?? true);

/** The owner's rules that apply to a job's main checkout (ADR 0029). */
export const ownerRulesOf = (settings: CrewSettings, folder: string) => ownerRulesFor(settings, repoEntry(settings, folder));

/** The house rules for a job's main checkout: the folder's own text (even an empty one), else the global one, else none (#272). */
export const houseRulesFor = (settings: CrewSettings, folder: string): string => resolveHouseRules(settings.houseRules, repoEntry(settings, folder)?.houseRules);

/** `autoMerge` for a job's main checkout: the folder's own value, else the global one, else on (#116, owner's ruling; it still needs proof of the gate). */
export const autoMergeFor = (settings: CrewSettings, folder: string): boolean => !!settings.headless || (repoEntry(settings, folder)?.autoMerge ?? settings.autoMerge ?? true);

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
	// runTests, headless and askFor are the owner's (ADR 0036): the gate keeps every step away from the panel token, as for the skips.
	// tier2 only makes jobs stop earlier, so the panel may set it. tier2Paths only adds to what stops them, also with no risk-map.yml (#153).
	// The spending cap is the panel's too (#112): a panel token holder can already approve and start jobs.
	// tier2Exclude lowers a guard (#143): the owners chose to let the panel set it, after a confirm sheet that says what it does.
	const unknown = Object.keys(update).filter((k) => ![...BOOLEANS, "askFor", "tier2","tier2Paths", "tier2Exclude", "skipTier2Except", "models", "modelChoices", "repo", "spendCapUsd", "spendWindow", "jobCostCapUsd", "summaryMinutes", "engine", "houseRules", "pickMode", ...OWNER_KEYS].includes(k));
	if (unknown.length) throw new Error(`unknown field: ${unknown.join(", ")}`);
	const next: CrewSettings = { ...current };
	if (update.engine !== undefined) {
		if (update.repo !== undefined) throw new Error("engine is for all folders, not one: choose All folders under Applies to to change it"); // fix-INT1
		checkEngine(update.engine);
		if (update.engine === "pi") delete next.engine;
		else next.engine = update.engine;
	}
	if (update.spendCapUsd === null) {
		delete next.spendCapUsd;
		delete next.spendWindow;
	} else if (update.spendCapUsd !== undefined) next.spendCapUsd = update.spendCapUsd;
	if (update.spendWindow !== undefined) next.spendWindow = update.spendWindow;
	if (update.jobCostCapUsd === null) delete next.jobCostCapUsd;
	else if (update.jobCostCapUsd !== undefined) next.jobCostCapUsd = checkJobCostCap(update.jobCostCapUsd);
	if (update.autoApprove !== undefined) next.autoApprove = update.autoApprove;
	for (const key of ["skipPlanApproval", "skipPushApproval"] as const) {
		if (update[key] === undefined) continue;
		next[key] = update[key];
		// The panel saves both skips, so the old shorthand has nothing left to say: dropping it ends the second source of truth.
		if (update.autoApprove === undefined) delete next.autoApprove;
	}
	if (update.fileIssues !== undefined) next.fileIssues = update.fileIssues;
	if (update.headless === true) next.headless = true;
	if (update.headless === false) delete next.headless; // off is the default: dropped
	for (const key of ["runTests", "skipPlan", "skipReview", "pickSkips"] as const) if (update[key] !== undefined) next[key] = update[key];
	const askFor = update.askFor === undefined ? next.askFor : mergeAskFor(next.askFor, update.askFor);
	if (askFor) next.askFor = askFor;
	else delete next.askFor;
	if (update.skipTier2Except !== undefined) next.skipTier2Except = cleanGlobs(update.skipTier2Except, "skipTier2Except"); // only adds asks
	if (next.skipTier2Except?.length === 0) delete next.skipTier2Except;
	if (update.skipTier2 !== undefined) next.skipTier2 = update.skipTier2; // lowers a guard (ADR 0034), as tier2Exclude: the panel asks first, and the gate keeps secrets, its Always files and risk-map.yml
	if (update.triageNewJobs !== undefined) next.triageNewJobs = update.triageNewJobs; // it only adds a stop before a job starts
	if (update.fileEnhancements !== undefined) next.fileEnhancements = update.fileEnhancements; // as fileIssues: the panel can already file
	if (update.repoScriptCommands !== undefined) next.repoScriptCommands = update.repoScriptCommands; // inside the gate, after its checks: the panel can already grant a refused command
	if (update.summaryMinutes !== undefined) next.summaryMinutes = update.summaryMinutes; // when the panel shows the calls that can wait (#182)
	applyModelChoices(next, update); // the panel is the owner's (ADR 0036); allowSameModelReview lowers a guard, and the page states its risk
	if (update.tier2 !== undefined) {
		checkTier2(update.tier2);
		if (update.tier2 === "ask") delete next.tier2;
		else next.tier2 = update.tier2;
	}
	if (update.repo !== undefined) {
		if (typeof update.repo !== "string" || !isLocalPath(update.repo)) throw new Error("repo must be an absolute local path without ..");
		if (update.models === undefined && update.tier2Paths === undefined && update.tier2Exclude === undefined && update.autoAnswer === undefined && update.autoMerge === undefined && update.houseRules === undefined && !OWNER_KEYS.some((k) => update[k] !== undefined)) throw new Error("repo needs models, tier2Paths, tier2Exclude, autoAnswer, autoMerge, houseRules, allowedCommands, approvals or askOnly");
		const repo = resolve(update.repo);
		// The folder's entry is merged, not rebuilt: a models save keeps its globs, and a globs save keeps its models. A key written another way (#82) is that entry.
		const { [repoKey(next, repo) ?? repo]: old, ...others } = next.repos ?? {};
		const entry: RepoSettings = { ...old };
		if (update.autoAnswer !== undefined) entry.autoAnswer = update.autoAnswer; // the folder's own value (#208)
		if (update.autoMerge !== undefined) entry.autoMerge = update.autoMerge; // as the push skip, which the panel sets too (#116)
		applyOwnerRules(entry, update, true); // the owner's rules (ADR 0029)
		applyHouseRules(entry, update.houseRules, true);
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
	} else {
		if (update.autoAnswer !== undefined) next.autoAnswer = update.autoAnswer; // the layers before a person (#208): the panel can already grant
		if (update.autoMerge !== undefined) next.autoMerge = update.autoMerge; // as the push skip, which the panel sets too (#116)
		applyOwnerRules(next, update, false);
		applyHouseRules(next, update.houseRules, false);
		if (update.models !== undefined) {
			const models = checkModels(update.models, "models");
			if (Object.keys(models).length) next.models = models;
			else delete next.models;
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
 * The config for a step: read fresh each time a command moves a job, like `.crew.json`.
 * `repo` is the job's checkout (its `.crew.json`); `base` is the folder the override is saved under, for a worktree its main checkout.
 */
export function settingsConfigFor(home: string, operator?: Record<Role, string>): (repo: string, base?: string) => CrewConfig {
	return (repo, base = repo) => {
		const s = readSettings(home);
		const cfg = loadConfig(repo, operator, { global: s.models, folder: repoEntry(s, base)?.models, sandbox: s.sandbox ?? "auto", costCap: s.jobCostCapUsd });
		const houseRules = houseRulesFor(s, base);
		const modelChoices = s.modelPicker === false ? {} : { ...s.modelChoices, ...repoEntry(s, base)?.modelChoices }; // a folder's list replaces its role's global one (#353); the switch off keeps them all out
		return { ...cfg, ...(houseRules ? { houseRules } : {}), ...(Object.keys(modelChoices).length ? { modelChoices } : {}), ...(s.allowSameModelReview ? { allowSameModelReview: true } : {}) };
	};
}
