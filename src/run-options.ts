import { homedir } from "node:os";
import { isAbsolute, posix, win32 } from "node:path";
import { SAFE_PATH } from "./config.ts";
import type { CrewSettings } from "./settings.ts";
import type { PhaseSkips } from "./phase-skips.ts";
import { asks } from "./stops.ts";
import { PINNED_PHASE } from "./pick-phases.ts";

export const SETTINGS_ENGINES = ["pi", "claude"] as const;
export type SettingsEngine = (typeof SETTINGS_ENGINES)[number];

/**
 * Your own Claude Code skills in `<CREW_HOME>/settings.json` (#195, ADR 0021): `skills` is the allowlist, each `<plugin>:<skill>` (a
 * plugin in `pluginDirs`) or `user:<skill>` (in `skillDirs` or `~/.claude/skills`). Crew copies each one into its own plugin per step;
 * it never passes these folders to Claude Code.
 */
export interface ClaudeSettings {
	pluginDirs?: string[];
	skillDirs?: string[];
	skills?: string[];
}

/** A plugin or skill name in `claude.skills`: letters, digits, `-` and `_`. */
export const SKILL_PART = /^[A-Za-z0-9_-]+$/;

export const isLocalPath = (p: string) => isAbsolute(p) && !/^[\\/]{2}/.test(p) && !p.split(/[\\/]/).includes("..");

/**
 * A folder as `repos` keys compare it (#82): resolved, with no trailing separator, `/` and `\` the same on Windows, and there in
 * any letter case. `folderKey` of a key and of a job's folder are equal when the override is for that folder.
 */
export const folderKey = (folder: string, platform: NodeJS.Platform = process.platform): string => (platform === "win32" ? win32.resolve(folder).toLowerCase() : posix.resolve(folder));

export const checkEngine = (v: unknown): void => {
	if (v !== undefined && !SETTINGS_ENGINES.includes(v as SettingsEngine)) throw new Error(`engine must be one of ${SETTINGS_ENGINES.join(", ")}`);
};

/**
 * Checks `claude` in `settings.json` (#195): `pluginDirs` and `skillDirs`, each a list of safe absolute local paths without repeats, none
 * that is or holds `~/.claude` (`userHome`: your Claude Code login is there); `skills`, a list of `<plugin>:<skill>` or `user:<skill>`.
 */
export function checkClaudeSettings(v: unknown, platform: NodeJS.Platform = process.platform, userHome: string = homedir()): ClaudeSettings {
	if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("claude must be an object");
	const obj = v as Record<string, unknown>;
	for (const k of Object.keys(obj)) if (!["pluginDirs", "skillDirs", "skills"].includes(k)) throw new Error(`unknown claude setting: ${k} (claude takes pluginDirs, skillDirs and skills; enabledPlugins is never read)`);
	const pathOf = platform === "win32" ? win32 : posix;
	const userClaude = folderKey(pathOf.join(userHome, ".claude"), platform);
	const checkList = (raw: unknown, where: string): string[] | undefined => {
		if (raw === undefined) return undefined;
		if (!Array.isArray(raw)) throw new Error(`${where} must be a list of paths`);
		const seen = new Map<string, string>();
		return raw.map((d) => {
			if (typeof d !== "string" || d !== d.trim() || !isLocalPath(d) || !SAFE_PATH.test(d)) throw new Error(`${where}: ${String(d)} must be a safe absolute local path without ..`);
			const key = folderKey(d, platform);
			const rel = pathOf.relative(key, userClaude);
			if (rel === "" || !(rel.startsWith("..") || pathOf.isAbsolute(rel))) throw new Error(`${where}: ${d} is or holds ${pathOf.join(userHome, ".claude")}, where your Claude Code login is: name a folder inside it (such as its skills folder) instead`);
			const twin = seen.get(key);
			if (twin !== undefined) throw new Error(`${where}: ${twin} and ${d} are the same folder: keep one`);
			seen.set(key, d);
			return pathOf.resolve(d);
		});
	};
	const pluginDirs = checkList(obj.pluginDirs, "claude.pluginDirs");
	const skillDirs = checkList(obj.skillDirs, "claude.skillDirs");
	if (obj.skills !== undefined && !Array.isArray(obj.skills)) throw new Error("claude.skills must be a list of <plugin>:<skill> or user:<skill>");
	const skills = (obj.skills as unknown[] | undefined)?.map((n) => {
		const parts = typeof n === "string" ? n.split(":") : [];
		if (parts.length === 1 && SKILL_PART.test(parts[0])) throw new Error(`claude.skills: "${n}" is a bare name, which a repo's own skill could take the place of: write <plugin>:${n} for a skill of a plugin in claude.pluginDirs, or user:${n} for one of yours (claude.skillDirs or ~/.claude/skills)`);
		if (parts.length !== 2 || !parts.every((p) => SKILL_PART.test(p))) throw new Error(`claude.skills: ${String(n)} must be <plugin>:<skill> or user:<skill> (letters, digits, - and _)`);
		if (parts[0] === "crew-roles") throw new Error(`claude.skills: ${n}: crew-roles is crew's own plugin, which crew always loads`);
		return n as string;
	});
	const twin = skills?.find((n, i) => skills.indexOf(n) !== i);
	if (twin) throw new Error(`claude.skills names ${twin} twice: keep one`);
	return { ...(pluginDirs !== undefined ? { pluginDirs } : {}), ...(skillDirs !== undefined ? { skillDirs } : {}), ...(skills !== undefined ? { skills } : {}) };
}

export interface RunFlags extends PhaseSkips {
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
 * The approvals, filing and `--engine` of a new local job (newJob resolves the rest: `CREW_ENGINE`, then `settings.engine`). Per approval, the first answer wins: its own flag, the job's `--auto-approve`,
 * the settings' own skip, the settings' old `autoApprove`, then on only with `proven` (`gateProven`: crew saw the gate is loaded for this
 * run; #188, ADR 0024: the stop list still calls a person). Unknown is off. `plain`: this run has no permission gate, and a job with
 * neither a gate nor an approval has nothing left to stop it, so both stay off.
 */
export function resolveRunOptions(settings: CrewSettings, flags: RunFlags, plain = false, proven = false): { skipPlanApproval?: true; skipPushApproval?: true; skipPlan?: true; skipReview?: true; pickSkips?: true; noIssues?: true; runTests?: true; tier2?: "proposal"; triage?: true; fileEnhancements?: true; engine?: SettingsEngine } {
	checkEngine(flags.engine);
	if (plain && (flags.engine ?? (process.env.CREW_ENGINE || settings.engine)) === "claude") throw new Error("the Claude Code engine always runs crew's permission gate, so it does not run with crew-plain (CREW_PI_NO_EXTENSIONS=1): use the crew profile, or another engine");
	const strict = plain && asks(settings, "noGate"); // no gate: these refusals and the "both off" stay only while the noGate row asks (ADR 0036)
	if (strict && (flags.autoApprove || flags.skipPlanApproval || flags.skipPushApproval || flags.skipPlan || flags.skipReview)) throw new Error("skipping an approval or a step needs the permission gate; this run has none (CREW_PI_NO_EXTENSIONS)");
	const triage = flags.triage ?? settings.triageNewJobs ?? false;
	if (strict && triage) throw new Error("the duplicate check reads issues and PRs that other people write, so it needs the permission gate; this run has none (CREW_PI_NO_EXTENSIONS, the panel's crew-plain). Turn off Check for duplicates first in the panel's Settings (triageNewJobs in settings.json), or start with --no-triage, or use the crew profile with the gate");
	const ideas = flags.fileEnhancements ?? settings.fileEnhancements ?? false;
	if (strict && ideas && !(flags.noIssues ?? settings.fileIssues === false)) throw new Error("filing ideas right away puts model text on GitHub before a person read it, so it needs the permission gate; this run has none (CREW_PI_NO_EXTENSIONS, the panel's crew-plain). Turn off File ideas right away in the panel's Settings (fileEnhancements in settings.json), or start with --no-file-enhancements, or use the crew profile with the gate");
	const skip = (own: boolean | undefined, global: boolean | undefined) => !strict && (own ?? flags.autoApprove ?? (settings.headless || global) ?? settings.autoApprove ?? proven); // headless: both skips (ADR 0036)
	const noIssues = flags.noIssues ?? settings.fileIssues === false;
	const pickSkips = !plain && (flags.pickSkips ?? settings.pickSkips); // ADR 0046: the picker decides the phases; never with no gate
	if (pickSkips && (flags.skipPlan === false || flags.skipReview === false)) throw new Error(PINNED_PHASE);
	return {
		...(skip(flags.skipPlanApproval, settings.skipPlanApproval) ? { skipPlanApproval: true } : {}),
		...(skip(flags.skipPushApproval, settings.skipPushApproval) ? { skipPushApproval: true } : {}),
		...(!strict && (flags.skipPlan ?? settings.skipPlan) ? { skipPlan: true } : {}), // a phase is skipped only by choice: not by headless, the old shorthand or the proof of the gate; and never with no gate, which is what stops a Tier 2 change (ADR 0045)
		...(!strict && (flags.skipReview ?? settings.skipReview) ? { skipReview: true } : {}),
		...(pickSkips ? { pickSkips: true as const } : {}),
		...(noIssues ? { noIssues: true } : {}),
		...((flags.runTests ?? settings.runTests) ? { runTests: true } : {}),
		// Saved on the job: a Tier 2 plan then ends as a proposal. `skip` is for board passes; a job someone started asks.
		...(settings.tier2 === "proposal" ? { tier2: "proposal" as const } : {}),
		...(triage ? { triage: true } : {}),
		...(!noIssues && ideas ? { fileEnhancements: true } : {}),
		...(flags.engine ? { engine: flags.engine } : {}),
	};
}

/** The skips in `chosen` that only the proof of the gate turned on (fix round 4): the job proves them again in its own tree (`afterBranch`). */
export function proofOnlySkips(settings: CrewSettings, flags: RunFlags, plain: boolean, chosen: ReturnType<typeof resolveRunOptions>): ("plan" | "push")[] {
	const unproven = resolveRunOptions(settings, flags, plain);
	return (["plan", "push"] as const).filter((k) => (k === "plan" ? chosen.skipPlanApproval && !unproven.skipPlanApproval : chosen.skipPushApproval && !unproven.skipPushApproval));
}
