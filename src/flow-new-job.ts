import { startSync } from "./base-sync.ts";
import { GateLimitError, gateTier2Globs, riskMapGlobs, settingsTier2Exclude, tier2Builtins } from "./ci-checks.ts";
import { ciAllowedCommands, ciCostCap, resolveTestCommand, tier2Globs } from "./ci.ts";
import { unlimitedCapRefusal } from "./budget.ts";
import { type CostCap, type CrewConfig, loadConfig, type RoleModels, sandboxSetBy } from "./config.ts";
import { repoCommandsAt } from "./repo-scripts.ts";
import { engineKind } from "./engines/select.ts";
import { jobGateProven } from "./gate-proof.ts";
import { routableChoices } from "./model-picks.ts";
import { checkPickMode } from "./pick-mode.ts";
import type { Approvals } from "./owner-rules.ts";
import { ownerRulesOf, readSettings } from "./settings.ts";
import { asks } from "./stops.ts";
import { newJobId } from "./store.ts";
import type { StartAt } from "./git-base.ts";
import type { Actions, EngineKind, Job, PickMode, ReviewComment } from "./types.ts";

/** The start options a New job's setup needs after its triage (#114): `Crew.start`'s, without the ones newJob already saved. */
export interface StartSetup {
	worktree?: boolean;
	fixBranch?: string;
	fixSha?: string;
	base?: string;
}

/** The note of an issue or fix job that was asked to run with approvals set to `list`: the setting never loosens a job that acts on other people's text and code (#123, ADR 0029). */
export const APPROVALS_IGNORED = "approvals \"list\" is ignored for this job: it works from an issue or a PR fix, text and code other people wrote, so a person is asked as in the default mode";

/** The note of a job started with `--pick-mode` that the model picker has nothing to pick for (#381): no silent ignore. */
export const PICK_MODE_IGNORED = "--pick-mode is ignored for this job: the model picker has nothing to pick (it is off, it has no lists in Settings, Models, or --model names every listed role)";

/** `crew run` and the board's options for a new job; see `Crew.start`. */
export type StartOptions = { issue?: number; issueRepo?: string; /** ADR 0034: the logged-in user wrote the issue. */ issueByOwner?: boolean; assignedByCrew?: boolean; worktree?: boolean; fixBranch?: string; fixSha?: string; fixPr?: number; mergeBase?: string; /** New job (#114): the duplicate check first. Not saved. */ triage?: boolean; fileEnhancements?: boolean; reviewComments?: ReviewComment[]; reviewNote?: string; tier2?: "proposal"; base?: string; noIssues?: boolean; runTests?: boolean; skipPlanApproval?: boolean; skipPushApproval?: boolean; skipPlan?: boolean; pickSkips?: boolean; skipReview?: boolean; skipMergeApproval?: boolean; approvals?: Approvals; skipsByProof?: ("plan" | "push")[]; autoApprove?: boolean; listRun?: string; handPickedSkips?: boolean; models?: RoleModels; costCap?: CostCap; engine?: EngineKind; /** #381: beats settings.json. */ pickMode?: PickMode; ci?: { issue?: string; handoff?: string; costCap?: CostCap; confirmPr?: boolean; runHooks?: boolean; fileIssues?: boolean } };

/**
 * A new job's file, before any setup. The test command, the allowed list, the budget and the Tier 2 globs (the repo's risk map and
 * the settings in `home`, ADR 0013) are read from the main checkout now, before any step: the worker can write the job's copy later. Moved here from src/flow.ts for its file limit.
 * A local job saves its risk-map.yml globs (#159). Throws, before any job file exists, when the permission gate could not take
 * every Tier 2 glob crew checks (`gateTier2Globs`), or when its engine is Claude Code and `.crew.json` sets a sandbox (#195).
 */
export function newJob(task: string, repo: string, cfg: CrewConfig, opts: StartOptions, home: string): Job {
	const id = newJobId();
	const now = new Date().toISOString();
	const testCommand = resolveTestCommand(repo);
	const globs = opts.ci ? undefined : riskMapGlobs(repo);
	const rules = opts.ci || opts.listRun ? undefined : ownerRulesOf(readSettings(home), repo);
	const ownJob = opts.issue === undefined && !opts.fixBranch; // the person's own local job: a board, issue or fix job is driven by other people's text and code, so the settings never loosen it (#123, ADR 0029)
	const list = rules && ownJob && (opts.approvals ?? rules.approvals) === "list" && process.env.CREW_PI_NO_EXTENSIONS !== "1" ? rules.askOnly : undefined; // no gate: nothing refuses what is not listed
	const listIgnored = !!rules && !ownJob && (opts.approvals ?? rules.approvals) === "list"; // asked for, and silently dropped before (#299)
	const engine = opts.engine ?? engineKind(process.env, opts.ci ? undefined : readSettings(home).engine); // #194, #195: its approve and resume run on it
	if (engine === "claude" && cfg.sandbox && !opts.ci) throw new Error(`the Claude Code engine does not support the sandbox; ${sandboxSetBy(cfg.sandboxFrom)}, or start this job on another engine`);
	const picks = !opts.ci && Object.keys(routableChoices(cfg, { models: opts.models, engine })).length > 0; // the first pick's own rule (#381)
	const startNote = [listIgnored ? APPROVALS_IGNORED : "", opts.pickMode && !picks ? PICK_MODE_IGNORED : ""].filter(Boolean).join("; ");
	const costCap = opts.ci ? ciCostCap(repo, cfg.costCapUsd, opts.ci.costCap) : (opts.costCap ?? cfg.costCapUsd);
	const capRefusal = unlimitedCapRefusal(costCap, readSettings(home)); // #396: before any job file exists
	if (capRefusal) throw new Error(`no new job: ${capRefusal}`);
	const job: Job = {
		id, task, repo, branch: `${cfg.branchPrefix}${id}`, status: "planning", round: 1,
		steps: [], events: [], costTotal: 0, costCap, createdAt: now, updatedAt: now,
		...(opts.issue !== undefined ? { issue: opts.issue, ...(opts.issueRepo ? { issueRepo: opts.issueRepo } : {}) } : {}),
		...(opts.assignedByCrew ? { assignedByCrew: true } : {}),
		...(opts.issueByOwner && opts.issue !== undefined && !opts.ci && !opts.fixBranch ? { issueByOwner: true as const } : {}),
		// Skip Tier 2 rules (ADR 0034): only a job that works from your own text. Read once here, so a later change reaches only new jobs.
		...(!opts.ci && !opts.fixBranch && !opts.listRun && (opts.issue === undefined || opts.issueByOwner) && readSettings(home).skipTier2 ? { skipTier2: true as const } : {}),
		...(!opts.ci && !asks(readSettings(home), "tier2Gate") ? { tier2Off: true as const } : {}), // the Tier 2 gate row off, or headless (ADR 0036): no Tier 2 at all
		...(startNote ? { startNote } : {}),
		// Read once here (#381): every pick reads the job's mode, so a later Settings change reaches only new jobs.
		...(picks ? { pickMode: checkPickMode(opts.pickMode ?? readSettings(home).pickMode ?? "best", "pickMode") } : {}),
		...(opts.fixBranch ? { pushTo: opts.fixBranch, ...(opts.mergeBase ? { mergeBase: opts.mergeBase } : {}), ...(opts.fixPr ? { fixPr: opts.fixPr } : {}), ...(opts.reviewComments ? { reviewComments: opts.reviewComments, ...(opts.reviewNote ? { reviewNote: opts.reviewNote } : {}) } : {}) } : {}),
		...(opts.noIssues ? { noIssues: true } : {}), ...(opts.fileEnhancements && !opts.ci ? { fileEnhancements: true } : {}), ...(opts.listRun && !opts.ci ? { listRun: opts.listRun } : {}), ...(opts.handPickedSkips && opts.issue !== undefined && !opts.ci && !opts.listRun && !opts.fixBranch ? { handPickedSkips: true } : {}),
		// Opt-in only: the worker can edit what the test command runs, and crew runs it on the host, outside the gate (#76).
		...(testCommand && !opts.ci && opts.runTests && opts.issue === undefined && !opts.fixBranch ? { testCommand, runTests: true } : {}),
		// The list mode (ADR 0029) drops the stop rows and parks that `askOnly` leaves out. The plan, push and merge approvals are the switches' in both modes (ADR 0033).
		...(list ? { askOnly: list } : {}),
		...((opts.skipPlanApproval ?? opts.autoApprove) && !opts.ci ? { skipPlanApproval: true } : {}),
		...((opts.skipPushApproval ?? opts.autoApprove) && !opts.ci ? { skipPushApproval: true } : {}),
		...(opts.skipPlan && !opts.ci ? { skipPlan: true } : {}), ...(opts.skipReview && !opts.ci ? { skipReview: true } : {}), // ADR 0045
		...(opts.pickSkips && !opts.ci && process.env.CREW_PI_NO_EXTENSIONS !== "1" ? { pickSkips: true } : {}), // ADR 0046: the picker decides them at its first pick; never with no gate
		// The person's own local job only (ADR 0028): auto merge refuses the rest with a reason, and nothing here reads it from a repo or the settings.
		...(opts.skipMergeApproval && !opts.ci && ownJob && !opts.listRun ? { skipMergeApproval: true as const } : {}),
		...(opts.skipsByProof?.length && !opts.ci ? { skipsByProof: opts.skipsByProof } : {}),
		...(engine === "claude" && !opts.ci ? { startModels: { models: { ...cfg.models }, ...(cfg.fallbacks && Object.keys(cfg.fallbacks).length ? { fallbacks: { ...cfg.fallbacks } } : {}) } } : {}), // fix-INT1
		...(opts.models ? { models: opts.models } : {}), ...(opts.tier2 ? { tier2: opts.tier2 } : {}), ...(opts.base && !opts.ci ? { prBase: opts.base } : {}), ...(opts.ci ? {} : { allowedCommands: ciAllowedCommands(repo, testCommand) }), ...(process.env.CREW_PI_NO_EXTENSIONS === "1" ? { plain: true } : {}), engine,
		// Saved before setup, so a crash mid-setup leaves repo === baseRepo, which advance() refuses to run.
		...(opts.worktree ? { baseRepo: repo } : {}),
		...(opts.triage ? { startOptions: { ...(opts.worktree ? { worktree: true } : {}), ...(opts.fixBranch ? { fixBranch: opts.fixBranch } : {}), ...(opts.fixSha ? { fixSha: opts.fixSha } : {}), ...(opts.base ? { base: opts.base } : {}) } } : {}),
		...(opts.ci ? {} : { riskMap: globs ? { globs } : {} }),
		// CI keeps its Tier 2 globs from the job's start; the gate gets the settings' globs read again at each step (CREW_TIER2_GLOBS), which only adds.
		...(opts.ci ? { ci: { ...(opts.ci.issue ? { issue: opts.ci.issue } : {}), ...(opts.ci.handoff ? { handoff: opts.ci.handoff } : {}), ...(opts.ci.confirmPr ? { confirmPr: true } : {}), ...(opts.ci.runHooks ? { runHooks: true } : {}), ...(opts.ci.fileIssues ? { fileIssues: true } : {}), ...(testCommand ? { testCommand } : {}), tier2Globs: tier2Globs(repo, home), ...ciExclude(repo, home), allowedCommands: ciAllowedCommands(repo, testCommand), tests: {} } } : {}),
	};
	gateTier2Globs(job, home);
	return job;
}

/**
 * The repo's own scripts as product commands (#176), from the job's start commit `sha`, saved once on the job before any step, so a
 * worker's later edit of package.json or the Makefile cannot add one. Off with `repoScriptCommands: false` in settings.json. Never for a fix
 * job: its start commit is the PR author's, so they would choose what runs without Jev.
 */
export async function saveRepoCommands(job: Job, sha: string, home: string): Promise<void> {
	if (job.repoCommands || job.pushTo || readSettings(home).repoScriptCommands === false) return;
	job.repoCommands = await repoCommandsAt(job.repo, sha);
}

/**
 * The job's own branch in `repo`, or its worktree (`opts.worktree`, crew board), moved from `Crew.setUp` (src/flow.ts) for its file limit.
 * A job asked for in your checkout gets a worktree too when the checkout is off its base or behind origin (#115): `prepareBranch` says
 * where it starts, and its note goes to the job's first stop (`startNote`). A worktree that cannot be made: the note to cancel the job
 * with (no worktree or branch is left). A branch that cannot be made: `cancel` runs, then the error goes on, so the job is never left
 * in planning, where a resume would plan on whatever is checked out.
 */
export async function prepareTree(actions: Actions, job: Job, repo: string, opts: StartOptions, home: string, save: () => void, cancel: (note: string) => void): Promise<string | undefined> {
	let start: StartAt | void = undefined;
	if (!opts.worktree) {
		try {
			start = await actions.prepareBranch(repo, job.branch, opts.base);
		} catch (err) {
			cancel(`branch setup failed: ${err instanceof Error ? err.message : err}`);
			throw err;
		}
		if (start?.note) job.note = job.startNote = [job.startNote, start.note].filter(Boolean).join("; ");
		if (!start?.sha) return void save();
		job.baseRepo = repo; // saved before the setup, as newJob does for a worktree job: a crash mid-setup leaves repo === baseRepo, which advance() refuses to run
		save();
	}
	try {
		// The worktree's own risk-map.yml too (#159), checked before the add (#163); over the gate's limits: cancelled, no worktree or branch left.
		job.repo = await actions.prepareWorktree(repo, job.branch, opts.fixBranch ? { from: opts.fixBranch, ...(opts.fixSha ? { sha: opts.fixSha } : {}) } : undefined, (globs, afterSetup) => addWorktreeMap(job, home, globs, afterSetup), start ?? undefined);
	} catch (err) {
		return `worktree setup failed: ${err instanceof Error ? err.message : err}`;
	}
	if (start?.sha) job.note = job.startNote = [job.startNote, missingSetup(loadConfig(repo))].filter(Boolean).join("; "); // review I4: the same setup as a board job's worktree
	save();
	return undefined;
}

/** What a worktree lacks when .crew.json sets no setup for it (review I4): the person's checkout had both. */
function missingSetup(cfg: Pick<CrewConfig, "worktreeSetup" | "worktreeCopy">): string | undefined {
	const missing = [...(cfg.worktreeSetup.length ? [] : ["no worktreeSetup, so no dependencies are installed there"]), ...(cfg.worktreeCopy.length ? [] : ["no worktreeCopy, so no git-ignored file such as .env is copied"])];
	return missing.length ? `.crew.json sets ${missing.join(", and ")}` : undefined;
}

/**
 * Drops the skips that only the proof of the gate turned on (`skipsByProof`): the proof failed in the job's tree (`afterBranch`), or a
 * Claude Code step failed its live check (`gateUnseen`, src/flow-fallback.ts). A skip the person chose stays. True when it dropped one.
 */
export function dropProofSkips(job: Job): boolean {
	if (!job.skipsByProof?.length) return false;
	if (job.skipsByProof.includes("plan")) delete job.skipPlanApproval;
	if (job.skipsByProof.includes("push")) delete job.skipPushApproval;
	delete job.skipsByProof;
	return true;
}

/**
 * The setup once the job's branch or worktree exists, moved from `Crew.setUp` (src/flow.ts) for its file limit: the start commit's
 * scripts (#176), a conflict fix's merge, which starts in the loop before its plan (#94), and a CI job's PR base and base commit. The
 * note of a CI job that cannot run (no test command), else undefined. `models`: what the job runs on, for its engine's proof of the gate.
 */
export async function afterBranch(actions: Actions, job: Job, home: string, models: readonly string[]): Promise<string | undefined> {
	// The default skips came from the proof for the folder crew started in; the steps run in this tree, whose .pi/settings.json may differ.
	if (job.skipsByProof?.length && !jobGateProven(job, models, process.env, job.repo)) dropProofSkips(job);
	await saveRepoCommands(job, (await actions.head(job.repo)).sha, home);
	await startSync(actions, job);
	if (!job.ci) return undefined;
	if (actions.base) job.prBase = actions.base; // saved: a later approve or resume has no other way to know the PR's base
	job.ci.baseSha = (await actions.head(job.repo)).sha;
	return job.ci.testCommand ? undefined : "no test command: set commands.test in product-pack.yml or a \"test\" script in package.json";
}

/** A CI job's excludes (#143): the settings' `tier2Exclude` when the repo has no risk-map.yml at the start, as `tier2Globs` applied them, saved with them. */
function ciExclude(repo: string, home: string): { tier2Exclude?: string[] } {
	const exclude = riskMapGlobs(repo) === undefined ? settingsTier2Exclude(repo, home) : [];
	return exclude.length ? { tier2Exclude: exclude } : {};
}

/**
 * A job in a worktree (#159): crew's checks also take the worktree's own risk-map.yml (origin's, which the gate reads there),
 * with the main checkout's: the union, and a file's built-in list for a side that has none. `here`: the worktree's map, read from
 * the commit before the worktree exists, then from the tree (#163); undefined: no file there, so the built-in list (ADR 0013).
 * Past the gate's limits it throws, naming the branch whose map broke them (`afterSetup`: or the worktree setup, which ran first).
 */
export function addWorktreeMap(job: Job, home: string, here: string[] | undefined, afterSetup = false): void {
	const main = job.riskMap?.globs;
	if (!job.riskMap || (here === undefined && main === undefined)) return; // CI saves its own list; no map on either side: the built-in list
	// A map on either side: the job gets no excludes (#143, `jobTier2Exclude`), so a side with no map takes the whole built-in list.
	const side = (globs: string[] | undefined) => globs ?? tier2Builtins().defaults;
	job.riskMap = { globs: [...new Set([...side(main), ...side(here)])] };
	try {
		gateTier2Globs(job, home);
	} catch (e) {
		if (!(e instanceof GateLimitError)) throw e; // a broken settings.json says so itself
		// newJob already took the main checkout's map and the settings: what broke the limit came with this branch.
		throw new Error(`${job.pushTo ? `the PR branch's (${job.pushTo}) risk-map.yml` : `the base branch's risk-map.yml${afterSetup ? ", or its worktree setup" : ""}`}, with the main checkout's and the settings, breaks the permission gate's limit: ${e.message}`);
	}
}
