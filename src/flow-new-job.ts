import { gateTier2Globs, riskMapGlobs } from "./ci-checks.ts";
import { ciAllowedCommands, ciCostCap, resolveTestCommand, tier2Globs } from "./ci.ts";
import type { CrewConfig, RoleModels } from "./config.ts";
import { newJobId } from "./store.ts";
import type { Job, ReviewComment } from "./types.ts";

/** `crew run` and the board's options for a new job; see `Crew.start`. */
export type StartOptions = { issue?: number; issueRepo?: string; assignedByCrew?: boolean; worktree?: boolean; fixBranch?: string; fixSha?: string; fixPr?: number; mergeBase?: string; /** New job (#114): the duplicate check first. Not saved. */ triage?: boolean; fileEnhancements?: boolean; reviewComments?: ReviewComment[]; reviewNote?: string; tier2?: "proposal"; base?: string; noIssues?: boolean; runTests?: boolean; skipPlanApproval?: boolean; skipPushApproval?: boolean; autoApprove?: boolean; listRun?: string; handPickedSkips?: boolean; models?: RoleModels; costCap?: number; ci?: { issue?: string; handoff?: string; costCap?: number; confirmPr?: boolean; runHooks?: boolean; fileIssues?: boolean } };

/**
 * A new job's file, before any setup. The test command, the allowed list, the budget and the Tier 2 globs (the repo's risk map and
 * the settings in `home`, ADR 0013) are read from the main checkout now, before any step: the worker can write the job's copy later. Moved here from src/flow.ts for its file limit.
 * A local job saves its risk-map.yml globs (#159). Throws, before any job file exists, when the permission gate could not take
 * every Tier 2 glob crew checks (`gateTier2Globs`).
 */
export function newJob(task: string, repo: string, cfg: CrewConfig, opts: StartOptions, home: string): Job {
	const id = newJobId();
	const now = new Date().toISOString();
	const testCommand = resolveTestCommand(repo);
	const globs = opts.ci ? undefined : riskMapGlobs(repo);
	const job: Job = {
		id, task, repo, branch: `${cfg.branchPrefix}${id}`, status: "planning", round: 1,
		steps: [], costTotal: 0, costCap: opts.ci ? ciCostCap(repo, cfg.costCapUsd, opts.ci.costCap) : (opts.costCap ?? cfg.costCapUsd), createdAt: now, updatedAt: now,
		...(opts.issue !== undefined ? { issue: opts.issue, ...(opts.issueRepo ? { issueRepo: opts.issueRepo } : {}) } : {}),
		...(opts.assignedByCrew ? { assignedByCrew: true } : {}),
		...(opts.fixBranch ? { pushTo: opts.fixBranch, ...(opts.fixPr ? { fixPr: opts.fixPr } : {}), ...(opts.reviewComments ? { reviewComments: opts.reviewComments, ...(opts.reviewNote ? { reviewNote: opts.reviewNote } : {}) } : {}) } : {}),
		...(opts.noIssues ? { noIssues: true } : {}), ...(opts.fileEnhancements && !opts.ci ? { fileEnhancements: true } : {}), ...(opts.listRun && !opts.ci ? { listRun: opts.listRun } : {}), ...(opts.handPickedSkips && opts.issue !== undefined && !opts.ci && !opts.listRun && !opts.fixBranch ? { handPickedSkips: true } : {}),
		// Opt-in only: the worker can edit what the test command runs, and crew runs it on the host, outside the gate (#76).
		...(testCommand && !opts.ci && opts.runTests && opts.issue === undefined && !opts.fixBranch ? { testCommand, runTests: true } : {}),
		...((opts.skipPlanApproval ?? opts.autoApprove) && !opts.ci ? { skipPlanApproval: true } : {}),
		...((opts.skipPushApproval ?? opts.autoApprove) && !opts.ci ? { skipPushApproval: true } : {}),
		...(opts.models ? { models: opts.models } : {}), ...(opts.tier2 ? { tier2: opts.tier2 } : {}), ...(opts.base && !opts.ci ? { prBase: opts.base } : {}), ...(opts.ci ? {} : { allowedCommands: ciAllowedCommands(repo, testCommand) }), ...(process.env.CREW_PI_NO_EXTENSIONS === "1" ? { plain: true } : {}),
		// Saved before setup, so a crash mid-setup leaves repo === baseRepo, which advance() refuses to run.
		...(opts.worktree ? { baseRepo: repo } : {}),
		...(opts.ci ? {} : { riskMap: globs ? { globs } : {} }),
		// CI keeps its Tier 2 globs from the job's start; the gate gets the settings' globs read again at each step (CREW_TIER2_GLOBS), which only adds.
		...(opts.ci ? { ci: { ...(opts.ci.issue ? { issue: opts.ci.issue } : {}), ...(opts.ci.handoff ? { handoff: opts.ci.handoff } : {}), ...(opts.ci.confirmPr ? { confirmPr: true } : {}), ...(opts.ci.runHooks ? { runHooks: true } : {}), ...(opts.ci.fileIssues ? { fileIssues: true } : {}), ...(testCommand ? { testCommand } : {}), tier2Globs: tier2Globs(repo, home), allowedCommands: ciAllowedCommands(repo, testCommand), tests: {} } } : {}),
	};
	gateTier2Globs(job, home);
	return job;
}
