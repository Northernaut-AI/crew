import { isAbsolute, posix, win32 } from "node:path";
import { SAFE_PATH } from "./config.ts";
import type { CrewSettings } from "./settings.ts";

export const SETTINGS_ENGINES = ["pi", "claude"] as const;
export type SettingsEngine = (typeof SETTINGS_ENGINES)[number];

/** Your own Claude Code plugins (`--plugin-dir`) and skills (`--add-dir`) in `<CREW_HOME>/settings.json` (#195, ADR 0021). */
export interface ClaudeSettings {
	pluginDirs?: string[];
	skillDirs?: string[];
}

export const isLocalPath = (p: string) => isAbsolute(p) && !/^[\\/]{2}/.test(p) && !p.split(/[\\/]/).includes("..");

/**
 * A folder as `repos` keys compare it (#82): resolved, with no trailing separator, `/` and `\` the same on Windows, and there in
 * any letter case. `folderKey` of a key and of a job's folder are equal when the override is for that folder.
 */
export const folderKey = (folder: string, platform: NodeJS.Platform = process.platform): string => (platform === "win32" ? win32.resolve(folder).toLowerCase() : posix.resolve(folder));

export const checkEngine = (v: unknown): void => {
	if (v !== undefined && !SETTINGS_ENGINES.includes(v as SettingsEngine)) throw new Error(`engine must be one of ${SETTINGS_ENGINES.join(", ")}`);
};

/** Checks `claude` in `settings.json` (#195): `pluginDirs` and `skillDirs` only, each a list of safe absolute local paths without repeats. */
export function checkClaudeSettings(v: unknown, platform: NodeJS.Platform = process.platform): ClaudeSettings {
	if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("claude must be an object");
	const obj = v as Record<string, unknown>;
	for (const k of Object.keys(obj)) if (k !== "pluginDirs" && k !== "skillDirs") throw new Error(`unknown claude setting: ${k} (claude takes pluginDirs and skillDirs; enabledPlugins is never read)`);
	const pathOf = platform === "win32" ? win32 : posix;
	const checkList = (raw: unknown, where: string): string[] | undefined => {
		if (raw === undefined) return undefined;
		if (!Array.isArray(raw)) throw new Error(`${where} must be a list of paths`);
		const seen = new Map<string, string>();
		return raw.map((d) => {
			if (typeof d !== "string" || d !== d.trim() || !isLocalPath(d) || !SAFE_PATH.test(d)) throw new Error(`${where}: ${String(d)} must be a safe absolute local path without ..`);
			const twin = seen.get(folderKey(d, platform));
			if (twin !== undefined) throw new Error(`${where}: ${twin} and ${d} are the same folder: keep one`);
			seen.set(folderKey(d, platform), d);
			return pathOf.resolve(d);
		});
	};
	const pluginDirs = checkList(obj.pluginDirs, "claude.pluginDirs");
	const skillDirs = checkList(obj.skillDirs, "claude.skillDirs");
	return { ...(pluginDirs !== undefined ? { pluginDirs } : {}), ...(skillDirs !== undefined ? { skillDirs } : {}) };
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
	/** The agent engine for this job (#195): `pi` or `claude`. Beats `CREW_ENGINE` and `settings.engine`. */
	engine?: SettingsEngine;
}

/**
 * The approvals, filing and engine of a new local job. Per approval, the first answer wins: its own flag, the job's `--auto-approve`,
 * the settings' own skip, the settings' old `autoApprove`. `plain`: this run has no permission gate, and a job with neither a
 * gate nor an approval has nothing left to stop it.
 */
export function resolveRunOptions(settings: CrewSettings, flags: RunFlags, plain = false): { skipPlanApproval?: true; skipPushApproval?: true; noIssues?: true; runTests?: true; tier2?: "proposal"; triage?: true; fileEnhancements?: true; engine?: SettingsEngine } {
	checkEngine(flags.engine);
	if (plain && (flags.engine ?? settings.engine) === "claude") throw new Error("the Claude Code engine always runs crew's permission gate, so it does not run with crew-plain (CREW_PI_NO_EXTENSIONS=1): use the crew profile, or another engine");
	if (plain && (flags.autoApprove || flags.skipPlanApproval || flags.skipPushApproval)) throw new Error("skipping an approval needs the permission gate; this run has none (CREW_PI_NO_EXTENSIONS)");
	const triage = flags.triage ?? settings.triageNewJobs ?? false;
	if (plain && triage) throw new Error("the duplicate check reads issues and PRs that other people write, so it needs the permission gate; this run has none (CREW_PI_NO_EXTENSIONS, the panel's crew-plain). Turn off Check for duplicates first in the panel's Settings (triageNewJobs in settings.json), or start with --no-triage, or use the crew profile with the gate");
	const ideas = flags.fileEnhancements ?? settings.fileEnhancements ?? false;
	if (plain && ideas && !(flags.noIssues ?? settings.fileIssues === false)) throw new Error("filing ideas right away puts model text on GitHub before a person read it, so it needs the permission gate; this run has none (CREW_PI_NO_EXTENSIONS, the panel's crew-plain). Turn off File ideas right away in the panel's Settings (fileEnhancements in settings.json), or start with --no-file-enhancements, or use the crew profile with the gate");
	const skip = (own: boolean | undefined, global: boolean | undefined) => !plain && (own ?? flags.autoApprove ?? global ?? settings.autoApprove ?? false);
	const noIssues = flags.noIssues ?? settings.fileIssues === false;
	const engine = flags.engine ?? (!plain && !process.env.CREW_ENGINE && settings.engine === "claude" ? "claude" : undefined);
	return {
		...(skip(flags.skipPlanApproval, settings.skipPlanApproval) ? { skipPlanApproval: true } : {}),
		...(skip(flags.skipPushApproval, settings.skipPushApproval) ? { skipPushApproval: true } : {}),
		...(noIssues ? { noIssues: true } : {}),
		...((flags.runTests ?? settings.runTests) ? { runTests: true } : {}),
		// Saved on the job: a Tier 2 plan then ends as a proposal. `skip` is for board passes; a job someone started asks.
		...(settings.tier2 === "proposal" ? { tier2: "proposal" as const } : {}),
		...(triage ? { triage: true } : {}),
		...(!noIssues && ideas ? { fileEnhancements: true } : {}),
		...(engine ? { engine } : {}),
	};
}
