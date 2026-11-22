import type { BoardIssue } from "./board.ts";
import type { StartOptions } from "./flow-new-job.ts";
import type { PickMode } from "./types.ts";

// Moved from src/board.ts (#394): the options a board job starts with, built for `claimIssue`.

/**
 * The settings a board job follows: issue filing and the Tier 2 mode (#100). The global skips never reach a board job: other
 * people write issues, so a person reads the plan and the code before a push (ADR 0008). `tier2: skip` only keeps passes off
 * `risk:tier2` issues; one a person starts asks as usual. The two skips are for `startIssue` alone: the person who starts one
 * issue they picked turns them on for that job (#123). Auto-pick refuses them.
 */
export type BoardJobOptions = { noIssues?: boolean; tier2?: "proposal" | "skip"; skipPlanApproval?: boolean; skipPushApproval?: boolean; skipPlan?: boolean; skipReview?: boolean; /** With a skip: GitHub's `updatedAt` of the issue when the person read it. */ seen?: string; /** #381: each job's pick mode. */ pickMode?: PickMode; /** ADR 0046: the picker decides each job's plan and review skips. */ pickSkips?: boolean };

export const anySkip = (o: BoardJobOptions) => !!(o.skipPlanApproval || o.skipPushApproval || o.skipPlan || o.skipReview); // the phase skips too (ADR 0045)

/** The skips a person turned on for the one issue they started, saved with `handPickedSkips` so the job may use them (#123). */
export const handPicked = (o: BoardJobOptions) => (anySkip(o) ? { ...(o.skipPlanApproval ? { skipPlanApproval: true } : {}), ...(o.skipPushApproval ? { skipPushApproval: true } : {}), ...(o.skipPlan ? { skipPlan: true } : {}), ...(o.skipReview ? { skipReview: true } : {}), handPickedSkips: true } : {});

/** `host/owner/name` of the repo an issue lives in, from its URL: gh's default repo, which in a fork clone is upstream, not origin (#137). */
export function issueRepoOf(url: string, n: number): string | undefined {
	const m = /^https:\/\/(\w[\w.-]*)\/(\w[\w.-]*)\/(\w[\w.-]*)\/issues\/(\d+)$/.exec(url);
	return m && Number(m[4]) === n ? `${m[1]}/${m[2]}/${m[3]}` : undefined;
}

/** The options `crew.start` gets for a claimed issue (`skips`: the list run's or the person's, from `handPicked`). */
export function claimStartOptions(issue: BoardIssue, jobOptions: BoardJobOptions, assignedByCrew: boolean, issueByOwner: boolean, skips: StartOptions): StartOptions {
	return { ...(jobOptions.noIssues ? { noIssues: true } : {}), ...(jobOptions.tier2 === "proposal" ? { tier2: "proposal" as const } : {}), ...(jobOptions.pickMode ? { pickMode: jobOptions.pickMode } : {}), ...(jobOptions.pickSkips ? { pickSkips: true } : {}), issue: issue.number, ...(issueRepoOf(issue.url, issue.number) ? { issueRepo: issueRepoOf(issue.url, issue.number) } : {}), worktree: true, assignedByCrew, ...(issueByOwner ? { issueByOwner } : {}), ...skips };
}
