import type { CrewSettings } from "./settings.ts";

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
 * the settings' own skip, the settings' old `autoApprove`, then on only with `proven` (`gateProven`: crew saw the gate is loaded for this
 * run; #188, ADR 0024: the stop list still calls a person). Unknown is off. `plain`: this run has no permission gate, and a job with
 * neither a gate nor an approval has nothing left to stop it, so both stay off.
 */
export function resolveRunOptions(settings: CrewSettings, flags: RunFlags, plain = false, proven = false): { skipPlanApproval?: true; skipPushApproval?: true; noIssues?: true; runTests?: true; tier2?: "proposal"; triage?: true; fileEnhancements?: true } {
	if (plain && (flags.autoApprove || flags.skipPlanApproval || flags.skipPushApproval)) throw new Error("skipping an approval needs the permission gate; this run has none (CREW_PI_NO_EXTENSIONS)");
	const triage = flags.triage ?? settings.triageNewJobs ?? false;
	if (plain && triage) throw new Error("the duplicate check reads issues and PRs that other people write, so it needs the permission gate; this run has none (CREW_PI_NO_EXTENSIONS, the panel's crew-plain). Turn off Check for duplicates first in the panel's Settings (triageNewJobs in settings.json), or start with --no-triage, or use the crew profile with the gate");
	const ideas = flags.fileEnhancements ?? settings.fileEnhancements ?? false;
	if (plain && ideas && !(flags.noIssues ?? settings.fileIssues === false)) throw new Error("filing ideas right away puts model text on GitHub before a person read it, so it needs the permission gate; this run has none (CREW_PI_NO_EXTENSIONS, the panel's crew-plain). Turn off File ideas right away in the panel's Settings (fileEnhancements in settings.json), or start with --no-file-enhancements, or use the crew profile with the gate");
	const skip = (own: boolean | undefined, global: boolean | undefined) => !plain && (own ?? flags.autoApprove ?? global ?? settings.autoApprove ?? proven);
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

/** The skips in `chosen` that only the proof of the gate turned on (fix round 4): the job proves them again in its own tree (`afterBranch`). */
export function proofOnlySkips(settings: CrewSettings, flags: RunFlags, plain: boolean, chosen: ReturnType<typeof resolveRunOptions>): ("plan" | "push")[] {
	const unproven = resolveRunOptions(settings, flags, plain);
	return (["plan", "push"] as const).filter((k) => (k === "plan" ? chosen.skipPlanApproval && !unproven.skipPlanApproval : chosen.skipPushApproval && !unproven.skipPushApproval));
}
