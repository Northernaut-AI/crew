#!/usr/bin/env node
import { dirname, join, resolve } from "node:path";
import { isLoopback } from "./panel/host.ts";
import { GitActions, SAFE_BRANCH } from "./actions.ts";
import { boardMain } from "./board-cli.ts";
import { readFixablePr, startFixJob } from "./fix-pr.ts";
import { readConflictFix } from "./fix-conflicts.ts";
import { readReviewFix } from "./fix-review.ts";
import { mergePr, readyPr } from "./pr.ts";
import { catchesUp, catchUpAutoMerges, driveAutoMerge, mergeAfterApprove, mergeDeps } from "./auto-merge.ts";
import { shownCommand } from "./engines/durable-gate.ts";
import { asksHash } from "./flow-asks.ts";
import { layersRulesProblem } from "./decisions.ts";
import { rulesAgeProblem } from "./rules-age.ts";
import { realExec } from "./panel/health.ts";
import { keptLine, keptOnApprove } from "./decisions.ts";
import { refusedInStep } from "./step-guard.ts"; // a crew step gets no person-only command (#78, ADR 0025)
export { refusedInStep } from "./step-guard.ts";
import { precedentsMain } from "./precedents-cli.ts";
import { summaryLines, summaryReport } from "./calls.ts";
import { fallbackNotes } from "./flow-fallback.ts";
import { proposalPreview } from "./flow-proposal.ts";
import { CI_DROP_ENV, CiGitActions, ciMain, optionValue, parseCostCap, publishMain } from "./ci.ts";
import { type CostCap, operatorModels, parseModelArgs, type RoleModels, withJobModels } from "./config.ts";
import { createEngine, engineKind, jobEngine } from "./engines/select.ts";
import { configModels, gateRulesRepo, jobGateProven } from "./gate-proof.ts";
import { Crew } from "./flow.ts";
import { chatMain } from "./chat-cli.ts";
import { improveMain } from "./improve-cli.ts";
import { logMain } from "./log-cli.ts";
import { retroMain } from "./retro-cli.ts";
import { APPROVALS, type Approvals } from "./owner-rules.ts";
import { issuesLine } from "./issues.ts";
import { readSettings, resolveRunOptions, SETTINGS_ENGINES, type SettingsEngine, settingsConfigFor } from "./settings.ts";
import { proofOnlySkips } from "./run-options.ts";
import { benchMain, realBench, statsMain } from "./stats-cli.ts";
import { dropSentCap, dropUndenies, withJobLock } from "./job-lock.ts";
import { crewHome, DELETABLE, holdsIssue, Store } from "./store.ts";
import type { Job, PickMode } from "./types.ts";
import { pickModeArg } from "./pick-mode.ts";
import { pickSkipsArg } from "./pick-phases.ts";
import { phaseSkipNotes } from "./phase-skips.ts";

export { boardIssueArg } from "./board-cli.ts";
export { approveArgs, need, positional, prArgs, printable, rejectArgs } from "./cli-args.ts";
import { approveArgs, need, positional, prArgs, printable, rejectArgs } from "./cli-args.ts";

const HELP = `crew: planner -> worker -> reviewer, with human approvals

  crew run "<task>" [--repo <path>] [--base <branch>] [--cost-cap <usd or unlimited>] [--no-issues | --file-issues] [--auto-approve | --no-auto-approve] [--run-tests]
                 [--skip-plan-approval | --no-skip-plan-approval] [--skip-push-approval | --no-skip-push-approval] [--skip-plan | --no-skip-plan] [--skip-review | --no-skip-review] [--pick-skips | --no-pick-skips] [--skip-merge-approval] [--triage | --no-triage] [--file-enhancements | --no-file-enhancements] [--engine <pi|claude>] [--approvals <ask|list>] [--model <role>=<model>] [--pick-mode <cost|moderate|best>]
                                      start a job; with the permission gate it skips the plan and push approvals by default and stops for you on the stop list
                                      (--no-skip-plan-approval / --no-skip-push-approval: ask); autoMerge in settings.json merges its PR; --triage: a triager first checks the repo's issues and PRs
                                      for the same work, then the task becomes an issue assigned to you (or the job stops and names it); --file-enhancements: ideas are filed
                                      after each step, not when the job stops; --skip-plan-approval: no person approves the plan; --skip-plan / --skip-review: run no planner step / no reviewer step;
                                      --skip-push-approval: no person approves an approving review; --skip-merge-approval: crew merges this job's PR through auto merge's checks, no person approving (your own jobs only);
                                      --auto-approve: the plan and push skips; --approvals list: a person is asked only for the entries of askOnly in settings.json (a command the gate cannot check and that matches none is refused, not asked);
                                      --engine picks the agent engine (pi or claude) for this job; --model picks one role's model and reasoning for this job, and can repeat; --pick-mode: how the model picker weighs cost for this job (cost effective, moderate, the best); --pick-skips: the picker also decides if the planner and reviewer steps are skipped; each flag beats crew's settings
  crew run --ci (--issue <owner/repo#N> | --task-file <file> | "<task>") [--handoff <dir>] [--cost-cap <usd or unlimited>] [--confirm-pr] [--run-hooks] [--file-issues] [--model <role>=<model>] [--repo <path>] [--result <file>]
                                      headless: reproduce, fix, review, draft PR (--handoff: bundle + handoff.json instead, no token);
                                      --confirm-pr waits for crew approve before pushing; --run-hooks runs repo hooks on crew's commits;
                                      --file-issues files what steps reported: a CI job after the push (off by default; crew issues <job> --file still can);
                                      exit 0 PR or ready, 2 human/proposal/confirm, 3 over budget, 1 failed
  crew issues <job> [--file]          list the bugs and ideas a job's steps reported; --file files what is left
  crew publish --handoff <dir> --repo <path> [--result <file>]
                                      push a verified hand-off and open its draft PR; exit 0 PR, 1 failed
  crew status [<job>]                 list jobs, or show one
  crew stats [--days <n>] [--folder <path>] [--json]   step time (p50, p95) and cost per role, from all jobs; crew's spending cap and the spend in its window;
                                      person touches by cause, rounds, park rate, automatic answers, PRs, for jobs of the last --days (default 30)
  crew approve <job> [--base <branch>] [--asks <hash>] [--result "text"] [--post] [--once]   approve the plan, or the reviewed branch (push + PR into --base, default main); a parked job: allow its refused commands for the step that runs again
                                      (--asks: only if they are still the ones you saw), and keep them for later jobs of this repo (--once: keep none); --result: what you did or found, for the next step;
                                      a board job's proposal: show the comment it would post on its issue; --post: post it with your gh login, and end the job;
                                      --asks <deny id> (any status, also while it runs): undo a "denied without you" answer, approve nothing (#221)
  crew reject <job> [--asks <hash>] [--] ["reason"]   cancel a job; a parked job: deny its refused commands (reject again to cancel; --asks: only if they are still the ones you saw)
  crew precedents [--repo <path>] [--remove <id>[,<id>...]]   your earlier grants and rejects per repo, used before you are asked; --remove: you are asked again
  crew delete <job>                   remove a stopped job (done, cancelled, proposal, ready, failed, over_budget) from the logbook
  crew resume [<job>] [--cost-cap <usd or unlimited>] [--pick-mode <cost|moderate|best>] [--cap-only]   continue a job after a crash or restart (default: all unfinished); --cost-cap sets the job's cap (unlimited needs spendCapUsd),
                                      --pick-mode its pick mode for its next picks, also while it runs or waits (a running job takes them at its next check, with no second run);
                                      --cap-only: only save the cap or the mode, never run the job (the panel's Change cost cap, Change pick mode)
  crew log <job> [planner|reproducer|worker|reviewer|coach|triager|picker]   show step outputs
  crew improve <job> [--pi <path>] [--base <commit>] [--compact <skill>]   learn from a finished job (and recent failed or many-round jobs):
                                      test skill edits, propose winners on a local branch; --compact: a shorter version of one skill (job default: the latest)
  crew chat <job> [--] "<question>" | crew chat --repo <path> [--] "<question>"   one read-only answer about a job or a folder, saved in its chat; costs a few cents, counted toward the spending cap
  crew retro [--since <date>] [--jobs <n>] [--repo <folder>] [--json] [--file <key,key> --repo <folder> [--yes]]   repeating problems across past jobs (plain rules, no model), worst first;
                                      --file: file the ones you pick as GitHub issues after a duplicate search (a dry run shows the text; --yes files)
  crew bench [--jobs <id,...> | --last <n>] [--cost-cap <usd>] [--picker] [--yes] [--json]   replay finished jobs (default the last 5) with today's skills, prompts,
                                      models and engine in scratch worktrees: tests, rounds, touches, cost against the jobs' own; spends only with --yes
  crew board [--repo <path>] [--max <n>] [--dry-run] [--pick-mode <cost|moderate|best>] [--pick-skips]   start jobs for ready GitHub issues (blockers closed), each in its own worktree
  crew merge --repo <path> --pr <n> --sha <commit> [--method squash|merge|rebase]   merge a PR, only at that commit and only if every check passed
  crew pr-ready --repo <path> --pr <n>   take a PR out of draft
  crew fix-pr --repo <path> --pr <n> [--sha <commit>] [--reviews | --conflicts]   start a job that fixes the failing checks of an open PR (--reviews: its open review comments, then replies on each thread;
                                      --conflicts: merges its base in and resolves the conflicts), on the PR's own branch (approve it to push)
  crew board [--repo <path>] --issue <n> [--skip-plan-approval] [--skip-push-approval] [--skip-plan] [--skip-review] [--seen <n>=<time>] [--pick-mode <mode>] [--pick-skips]   start a job for one issue you chose, in its own worktree, and assign it to you; the skips are for this job only
  crew board [--repo <path>] --issues <n,n,...> [--seen <n>=<time>,...] [--pick-mode <mode>] [--pick-skips]   a list run: the issues you chose, in your order, one at a time (each job with that pick mode); it approves each plan
                                      and push and merges each PR itself, unless a stop applies (needs the permission gate)
  crew board --list <run> [--skip | --cancel | --dismiss] [--seen <n>=<time>]   resume a list run (--skip: go on without its current issue; --cancel: stop it;
                                      --dismiss: take a run that ended off the Board);
                                      --seen: when you last looked at each issue (GitHub's updatedAt); a newer issue is refused
  crew panel [--port 4317] [--host <ip>] [--insecure-http] [--allow-plain] [--new-token]   web control panel for your phone (localhost only unless you pass --host)`;

const NEXT: Partial<Record<Job["status"], string>> = {
	awaiting_plan_approval: "read the plan (crew log <job> planner), then: crew approve <job>",
	awaiting_push_approval: "check the review (crew log <job> reviewer), then: crew approve <job>",
	needs_human: "read the note and crew log <job>; crew approve <job> goes on as the note says (the last review to the worker, a worker resolves a base-branch conflict), or fix it by hand first and approve to review your change; or crew reject <job>",
	failed: "see the note; fix the cause, then crew resume <job>",
	over_budget: "continue with a higher cap: crew resume <job> --cost-cap <usd or unlimited> (not for CI jobs), or crew reject <job>",
	proposal: "Tier 2: read the proposal (CI: ci.proposal in the job file; else the plan, crew log <job> planner); a human makes the change. A board job: crew approve <job> shows the comment, crew approve <job> --post posts it on the issue under your gh login and ends the job, crew reject <job> drops it; else copy it by hand. Auto-pick leaves the issue either way: start it by hand",
	ready: "hand-off written: crew publish --handoff <dir> --repo <path> pushes it and opens the draft PR",
};

const CI_PUSH_NEXT = "check the review (crew log <job> reviewer), then: crew approve <job>  (plain git push and a draft PR)";

/** The answers `crew status` shows: the last 5, and every deny without you not undone, for its undo id (#221). */
export const shownAnswers = (job: Pick<Job, "answers">): NonNullable<Job["answers"]> => (job.answers ?? []).filter((a, i, all) => i >= all.length - 5 || (a.cause === "deny" && a.result !== "failed"));

function summary(job: Job): string {
	const next = job.ci && job.status === "awaiting_push_approval" ? CI_PUSH_NEXT : NEXT[job.status];
	const issues = issuesLine(job);
	const lines = [
		`${job.id}  ${job.status}  round ${job.round}  $${job.costTotal.toFixed(2)}/${job.costCap}  ${job.repo}`,
		`  task: ${job.task}`,
		...(job.note ? [`  note: ${job.note}`] : []),
		...(job.gateWarning && !["done", "cancelled"].includes(job.status) ? [`  warning: ${job.gateWarning}`] : []),
		...fallbackNotes(job).map((n) => `  fallback: ${n}`),
		...(job.repoCommands?.length ? [`  repo scripts: ${job.repoCommands.join(", ")}  (exact grants, where this job has an allowed list)`] : []),
		...shownAnswers(job).map((a) => `  answered without you (${a.kind}${a.result ? `, ${a.result}` : ""}): ${a.text}`),
		...(job.status === "needs_human" && job.pendingCommands?.length ? [...job.pendingCommands.map((p) => `  waits on: ${p.why ? `[${p.why}, cannot be granted] ` : ""}${shownCommand(p.command)}${p.rule ? `  (rule: ${p.rule})` : ""}`), `  asks: ${asksHash(job)}  (crew approve ${job.id} --asks ${asksHash(job)})`] : []),
		...(job.prUrl ? [`  PR: ${job.prUrl}`] : []),
		...(job.autoMerge?.result ? [`  auto merge: ${printable(job.autoMerge.result)}`] : []),
		...(issues ? [`  ${issues}`] : []),
		...(next ? [`  next: ${next.replaceAll("<job>", job.id)}`] : []),
	];
	return lines.join("\n");
}

const RUN_VALUE_OPTIONS = ["--repo", "--cost-cap", "--model", "--base", "--engine", "--approvals", "--pick-mode"];
const RUN_FLAGS = ["--no-issues", "--file-issues", "--auto-approve", "--no-auto-approve", "--skip-plan-approval", "--no-skip-plan-approval", "--skip-push-approval", "--no-skip-push-approval", "--skip-merge-approval", "--no-skip-merge-approval", "--run-tests", "--no-run-tests", "--triage", "--no-triage", "--file-enhancements", "--no-file-enhancements", "--skip-plan", "--no-skip-plan", "--skip-review", "--no-skip-review", "--pick-skips", "--no-pick-skips"];

/** `crew run` options, without --ci. A CI-only flag is an error: ignoring it would do what you tried to rule out. */
export function runArgs(args: string[], cwd = process.cwd()): { task: string; repo: string; base?: string; noIssues?: boolean; autoApprove?: boolean; skipPlanApproval?: boolean; skipPushApproval?: boolean; skipPlan?: boolean; skipReview?: boolean; pickSkips?: boolean; skipMergeApproval?: boolean; runTests?: boolean; triage?: boolean; fileEnhancements?: boolean; engine?: SettingsEngine; approvals?: Approvals; models?: RoleModels; costCap?: CostCap; pickMode?: PickMode } {
	for (const flag of ["--confirm-pr", "--run-hooks"]) if (args.includes(flag)) throw new Error(`${flag} needs --ci`);
	// A typo in an opt-out (`--no-auto-aprove`) must not leave the global skip on (#77).
	for (let i = 0; i < args.length; i++) {
		if (RUN_VALUE_OPTIONS.includes(args[i])) i++;
		else if (args[i].startsWith("--") && !RUN_FLAGS.includes(args[i])) throw new Error(`unknown option ${args[i]} (see crew help)`);
	}
	const choice = (on: string, off: string) => {
		if (args.includes(on) && args.includes(off)) throw new Error(`choose one of ${on} and ${off}`);
		return args.includes(on) ? true : args.includes(off) ? false : undefined;
	};
	const task = positional(args, RUN_VALUE_OPTIONS).join(" ").trim();
	if (!task) throw new Error('usage: crew run "<task>" [--repo <path>] [--base <branch>] [--cost-cap <usd or unlimited>] [--no-issues | --file-issues] [--auto-approve | --no-auto-approve] [--skip-plan-approval | --no-skip-plan-approval] [--skip-push-approval | --no-skip-push-approval] [--skip-plan | --no-skip-plan] [--skip-review | --no-skip-review] [--pick-skips | --no-pick-skips] [--skip-merge-approval] [--run-tests | --no-run-tests] [--triage | --no-triage] [--file-enhancements | --no-file-enhancements] [--engine <pi|claude>] [--approvals <ask|list>] [--model <role>=<model>] [--pick-mode <cost|moderate|best>]');
	const costCap = parseCostCap(optionValue(args, "--cost-cap"));
	const pickMode = pickModeArg(args);
	const noIssues = choice("--no-issues", "--file-issues");
	const autoApprove = choice("--auto-approve", "--no-auto-approve");
	const skipPlanApproval = choice("--skip-plan-approval", "--no-skip-plan-approval");
	const skipPushApproval = choice("--skip-push-approval", "--no-skip-push-approval");
	const skipMergeApproval = choice("--skip-merge-approval", "--no-skip-merge-approval");
	const [skipPlan, skipReview, pickSkips] = [choice("--skip-plan", "--no-skip-plan"), choice("--skip-review", "--no-skip-review"), pickSkipsArg(args)]; // ADR 0045, ADR 0046
	const runTests = choice("--run-tests", "--no-run-tests");
	const triage = choice("--triage", "--no-triage");
	const fileEnhancements = choice("--file-enhancements", "--no-file-enhancements");
	const models = parseModelArgs(args);
	const base = optionValue(args, "--base");
	if (base !== undefined && !SAFE_BRANCH.test(base)) throw new Error("--base must be a branch name");
	const engine = optionValue(args, "--engine");
	if (engine !== undefined && !SETTINGS_ENGINES.includes(engine as SettingsEngine)) throw new Error(`--engine must be one of ${SETTINGS_ENGINES.join(", ")}`);
	const approvals = optionValue(args, "--approvals");
	if (approvals !== undefined && !APPROVALS.includes(approvals as Approvals)) throw new Error(`--approvals must be one of ${APPROVALS.join(", ")}`);
	return { task, repo: resolve(optionValue(args, "--repo") ?? cwd), ...(base ? { base } : {}), ...(noIssues !== undefined ? { noIssues } : {}), ...(autoApprove !== undefined ? { autoApprove } : {}), ...(skipPlanApproval !== undefined ? { skipPlanApproval } : {}), ...(skipPushApproval !== undefined ? { skipPushApproval } : {}), ...(skipPlan !== undefined ? { skipPlan } : {}), ...(skipReview !== undefined ? { skipReview } : {}), ...(pickSkips !== undefined ? { pickSkips } : {}), ...(skipMergeApproval !== undefined ? { skipMergeApproval } : {}), ...(runTests !== undefined ? { runTests } : {}), ...(triage !== undefined ? { triage } : {}), ...(fileEnhancements !== undefined ? { fileEnhancements } : {}), ...(engine ? { engine: engine as SettingsEngine } : {}), ...(approvals ? { approvals: approvals as Approvals } : {}), ...(models ? { models } : {}), ...(costCap !== undefined ? { costCap } : {}), ...(pickMode ? { pickMode } : {}) };
}

/** A CI job keeps its rules in whichever process approves or resumes it: no tokens for Pi, plain push, draft PR, its own base. */
export function partsFor(job: Pick<Job, "ci" | "prBase">): { actions: GitActions; dropEnv: string[] } {
	if (!job.ci) return { actions: new GitActions(), dropEnv: [] };
	const actions = new CiGitActions();
	actions.base = job.prBase ?? "";
	return { actions, dropEnv: CI_DROP_ENV };
}

/** Inside a caller's try: a bad CREW_MODELS becomes that caller's error. */
function ciConfig(home: string) {
	return settingsConfigFor(home, operatorModels(process.env.CREW_MODELS));
}

/** `crew panel` options. The host stays on this machine unless you name another one on purpose. */
export function panelArgs(args: string[]): { port: number; host: string; exposed: boolean; allowPlain?: boolean; insecureHttp?: boolean; newToken?: boolean } {
	const opt = (name: string) => {
		const i = args.indexOf(name);
		if (i >= 0 && args[i + 1] === undefined) throw new Error(`${name} needs a value`);
		return i >= 0 ? args[i + 1] : undefined;
	};
	const unknown = args.find((a, i) => a.startsWith("--") && !["--host", "--port", "--allow-plain", "--insecure-http", "--new-token"].includes(a) && !["--host", "--port"].includes(args[i - 1])); if (unknown) throw new Error(`unknown option ${unknown}: crew panel takes --port, --host, --insecure-http, --allow-plain and --new-token`);
	const host = opt("--host") ?? "127.0.0.1";
	if (!/^[A-Za-z0-9.:_-]+$/.test(host) || host.startsWith("-")) throw new Error("--host must be an IP address or host name");
	const portText = opt("--port");
	const port = portText === undefined ? 4317 : Number(portText);
	if (!(Number.isInteger(port) && port >= 1 && port <= 65535)) throw new Error("--port must be a number from 1 to 65535");
	return { port, host, exposed: !isLoopback(host), ...(args.includes("--allow-plain") ? { allowPlain: true } : {}), ...(args.includes("--insecure-http") ? { insecureHttp: true } : {}), ...(args.includes("--new-token") ? { newToken: true } : {}) };
}

/** `crew resume` options. A bad --cost-cap is an error: resuming at the old cap would look like it worked. */
export function resumeArgs(args: string[]): { id?: string; costCap?: CostCap; pickMode?: PickMode; capOnly?: true } {
	const id = positional(args, ["--cost-cap", "--pick-mode"])[0];
	const costCap = parseCostCap(optionValue(args, "--cost-cap"));
	const pickMode = pickModeArg(args); // #381
	const capOnly = args.includes("--cap-only");
	if (capOnly && costCap === undefined && !pickMode) throw new Error("--cap-only needs --cost-cap or --pick-mode: crew resume <job> --cost-cap <usd> --cap-only");
	if (costCap === undefined && !pickMode) return { id };
	if (!id) throw new Error(costCap === undefined ? "--pick-mode needs a job: crew resume <job> --pick-mode <mode>" : "--cost-cap needs a job: crew resume <job> --cost-cap <usd>");
	return { id, ...(costCap !== undefined ? { costCap } : {}), ...(pickMode ? { pickMode } : {}), ...(capOnly ? { capOnly: true as const } : {}) };
}

export const UNFINISHED: Job["status"][] = ["planning", "reproducing", "working", "reviewing", "pushing", "failed"];

/** 1 when a job ended `failed`: the failure is a saved status, not a thrown error, so a script would otherwise see success (#38). */
export function exitCodeFor(jobs: Job[]): number {
	return jobs.some((j) => j.status === "failed") ? 1 : 0;
}

/**
 * `crew delete`. Board passes clean worktrees by walking job files: without the file, nothing would remove its worktree (#79).
 * Under the job's lock, so a resume or approve cannot start on the job while it is deleted.
 */
export async function deleteJob(store: Store, actions: Pick<GitActions, "removeWorktree">, id: string): Promise<Job> {
	return withJobLock(store.dir, id, async () => {
		const found = store.list().find((j) => j.id === id);
		if (found && DELETABLE.includes(found.status) && !holdsIssue(found) && found.baseRepo && found.repo !== found.baseRepo) await actions.removeWorktree(found.baseRepo, found.repo);
		const gone = store.remove(id);
		dropSentCap(store.dir, id); // a cap (#113) or a pick mode (#381) sent for it: nothing will take them now
		dropUndenies(store.dir, id); // and an undo (#221)
		return gone;
	});
}

async function main(argv: string[]) {
	const [cmd, ...rest] = argv;
	const refused = refusedInStep(cmd, rest);
	if (refused) throw new Error(refused);
	if (cmd === "retro") return void console.log(await retroMain(rest, join(crewHome(), "jobs"), new GitActions())); // read only: no Store, which would create the jobs folder
	const store = new Store();
	const home = dirname(store.dir);
	// Each job's engine is built when its step runs (#195), so `crew status` and friends never need CREW_ENGINE to be valid.
	const getCrew = async () => new Crew(store, jobEngine(home, (job) => partsFor(job).dropEnv), new GitActions(), settingsConfigFor(home));
	const merges = () => mergeDeps(home); // auto merge and the revert net (#116, #189): gh from crew's home, after the job's last step
	const crewFor = async (id: string) => {
		const job = store.load(id);
		const { actions, dropEnv } = partsFor(job);
		return new Crew(store, await createEngine({ ci: !!job.ci, dropEnv, job, home }), actions, job.ci ? ciConfig(home) : settingsConfigFor(home)); // the job's own engine (#194)
	};
	switch (cmd) {
		case "run": {
			if (rest.includes("--ci")) {
				// Inside ciMain's try: a bad CREW_MODELS or CREW_ENGINE becomes a failed result, not a crash without one.
				process.exitCode = await ciMain(rest, async () => new Crew(store, await createEngine({ ci: true, dropEnv: CI_DROP_ENV }), new CiGitActions(), ciConfig(home)));
				return;
			}
			const { task, repo, autoApprove, skipPlanApproval, skipPushApproval, skipPlan, skipReview, pickSkips, skipMergeApproval, noIssues, runTests, triage, fileEnhancements, engine, ...opts } = runArgs(rest);
			const flags = { autoApprove, skipPlanApproval, skipPushApproval, skipPlan, skipReview, pickSkips, noIssues, runTests, triage, fileEnhancements, engine };
			const plain = process.env.CREW_PI_NO_EXTENSIONS === "1";
			if (opts.approvals === "list" && plain) throw new Error("the list mode needs the permission gate to refuse what is not listed; this run has none (CREW_PI_NO_EXTENSIONS)");
			if (skipMergeApproval && plain) throw new Error("skipping the merge approval needs the permission gate; this run has none (CREW_PI_NO_EXTENSIONS)");
			const kind = engine ?? engineKind(process.env, readSettings(home).engine); // as newJob picks it (#195)
			const models = configModels(withJobModels(settingsConfigFor(home)(repo, repo), opts.models));
			const chosen = resolveRunOptions(readSettings(home), flags, plain, jobGateProven({ engine: kind }, models, process.env, repo)); // on the job's engine (ADR 0024)
			const skipsByProof = proofOnlySkips(readSettings(home), flags, plain, chosen); // proven again in the job's own tree (`afterBranch`)
			console.log(chosen.triage ? `Checking ${repo}'s issues and PRs for the same work first ...` : `Planning in ${repo} ...`);
			if (chosen.skipPlanApproval) console.log("Plan approval is skipped: no person approves the plan.");
			if (chosen.skipPushApproval) console.log("Push approval is skipped: an approving review opens the PR with no person.");
			phaseSkipNotes(chosen).forEach((line) => console.log(line));
			if (skipMergeApproval) console.log("Merge approval is skipped: when every check passed and the review approved this commit, crew merges the PR with no person.");
			if (chosen.runTests) console.log("WARNING: crew runs the repo's test command on this machine, outside the permission gate. The worker can change what it runs (package.json scripts, test files). A sandbox job runs no tests on the host.");
			const started = await (await getCrew()).start(task, repo, { ...opts, ...chosen, ...(skipMergeApproval ? { skipMergeApproval } : {}), ...(skipsByProof.length ? { skipsByProof } : {}) });
			console.log(summary(started));
			const job = await driveAutoMerge(await merges(), started.id); // with autoMerge on: wait, merge, watch (#116, #189)
			if (job.autoMerge?.result) console.log(`auto merge: ${printable(job.autoMerge.result)}`);
			process.exitCode = exitCodeFor([job]);
			return;
		}
		case "issues": {
			const id = need(rest[0]);
			const job = rest.includes("--file") ? await (await crewFor(id)).fileIssues(id) : store.load(id);
			for (const f of job.findings ?? []) console.log(`${f.issueUrl ?? (f.error ? `not filed (${f.error})` : "not filed")}  [${f.kind}] ${f.title}  ${f.where}`);
			for (const p of job.findingProblems ?? []) console.log(`could not use: ${p}`);
			console.log(issuesLine(job) ?? "no issues reported");
			return;
		}
		case "publish":
			process.exitCode = await publishMain(rest);
			return;
		case "status":
			{
				const old = [await rulesAgeProblem(realExec, gateRulesRepo()), await layersRulesProblem()].filter(Boolean); // review N2, I2: never silent
				console.log([...old.map((w) => `warning: ${w}`), rest[0] ? summary(store.load(rest[0])) : [store.list().map(summary).join("\n\n") || "no jobs", ...summaryLines(summaryReport(home))].join("\n\n")].join("\n\n")); // the summary of calls that can wait (#182)
			}
			return;
		case "stats": // and the outcome metrics (#177)
			return void console.log(statsMain(rest, store, home));
		case "bench": // past jobs again with today's skills, prompts, models and engine (#178)
			process.exitCode = await benchMain(rest, store, { out: console.log, err: console.error }, { bench: () => realBench(store, home) });
			return;
		case "approve":
			{
				const { id, base, asks, result, post, once } = approveArgs(rest);
				// A board proposal (#137): show what --post would post, change nothing, exit 0.
				const preview = post || base || asks || result ? undefined : proposalPreview(store.load(id));
				if (preview) return void console.log(preview);
				const kept = keptOnApprove(store.load(id), !!once); // a parked job's grants, kept for later jobs of its repo (#180)
				const job = await (await crewFor(id)).approve(id, base, asks, result, post, once).then(async (j) => mergeAfterApprove(await merges(), j)); // the merge skip: the approval was the last stop (#267)
				console.log(summary(job));
				if (kept.length) console.log(keptLine(job, kept));
				process.exitCode = exitCodeFor([job]);
			}
			return;
		case "precedents":
			console.log(precedentsMain(rest, home));
			return;
		case "reject": {
			const { id, reason, asks } = rejectArgs(rest);
			console.log(summary(await (await getCrew()).reject(id, reason, asks ?? true))); // a parked job: deny its commands (#101)
			return;
		}
		case "delete": {
			const job = await deleteJob(store, new GitActions(), need(rest[0]));
			console.log(`deleted ${job.id}  (${job.status})`);
			return;
		}
		case "resume": {
			const { id: only, costCap, pickMode, capOnly } = resumeArgs(rest);
			const ids = only ? [only] : store.list().filter((j) => UNFINISHED.includes(j.status)).map((j) => j.id);
			if (!ids.length) console.log("nothing to resume");
			const done: Job[] = [];
			for (const id of ids) {
				const job = await (await crewFor(id)).resume(id, costCap, capOnly, pickMode).then(async (j) => (j.status === "done" && !capOnly ? driveAutoMerge(await merges(), j.id) : j));
				console.log(summary(job));
				done.push(job);
			}
			process.exitCode = exitCodeFor(done);
			return;
		}
		case "log":
			return logMain(rest, store);
		case "improve":
			return improveMain(rest, store, home);
		case "chat":
			return chatMain(rest, store, home);
		case "board":
			return boardMain(rest, { store, home, getCrew, summary, merges });
		case "merge":
		case "pr-ready": {
			const { repo, pr, sha, method } = prArgs(rest);
			const { realExec } = await import("./panel/health.ts");
			// A folder that is not the repo: a repo's own config can run commands.
			const neutral = home;
			if (cmd === "pr-ready") await readyPr(repo, pr, realExec, neutral);
			else {
				if (!sha) throw new Error("crew merge needs --sha: the commit you looked at");
				await mergePr(repo, pr, sha, method, realExec, neutral);
			}
			console.log(`${cmd === "merge" ? "Merged" : "Marked ready"}: PR #${pr}`);
			return;
		}
		case "fix-pr": {
			const { repo, pr, sha: lookedAt } = prArgs(rest);
			const { realExec } = await import("./panel/health.ts");
			// A fix job never skips an approval: it pushes to a branch someone else may own, with commits shaped by CI log text.
			const { noIssues } = resolveRunOptions(readSettings(home), {});
			if (rest.includes("--reviews") && rest.includes("--conflicts")) throw new Error("choose one of --reviews and --conflicts");
			const { branch, sha, author, task, comments, note, base } = await (rest.includes("--reviews") ? readReviewFix : rest.includes("--conflicts") ? readConflictFix : readFixablePr)(repo, pr, realExec, home, lookedAt);
			if (author) console.log(`PR #${pr} is by ${author}: the push adds commits to their branch.`);
			const crew = await getCrew();
			const job = await startFixJob(store, home, repo, pr, branch, () => crew.start(task, repo, { worktree: true, fixBranch: branch, fixSha: sha, fixPr: pr, ...(base ? { mergeBase: base } : {}), ...(comments ? { reviewComments: comments, ...(note ? { reviewNote: note } : {}) } : {}), ...(noIssues ? { noIssues } : {}) }));
			console.log(summary(job));
			process.exitCode = exitCodeFor([job]);
			return;
		}
		case "panel": {
			const { port, host, exposed, allowPlain, insecureHttp, newToken } = panelArgs(rest);
			const { startPanel } = await import("./panel/server.ts");
			const p = await startPanel({ home: store.dir.replace(/[\\/]jobs$/, ""), port, host, allowPlain, insecureHttp, newToken });
			console.log(`crew panel on ${p.url}`);
			console.log(`Open once (the token stays in the page's address fragment, not sent to the server):\n  ${p.url}/#token=${p.token}`);
			console.log(`The token is in ${join(store.dir, "..", "panel", "token")} (mode 0600).`);
			if (exposed) console.log(`WARNING: listening on ${host}, not only this machine. Anyone on that network who has the token can approve jobs. Use a private network (Tailscale) and plain http only there.`);
			if (allowPlain) console.log("WARNING: --allow-plain: New job can start agents with no permission gate.");
			return; // the open server keeps the process alive
		}
		default:
			console.log(HELP);
	}
}

/** After a person's command, never before it: one look at each open merge phase (#116), so a reject, delete or cancel always wins. */
const afterCommand = async ([cmd, ...rest]: string[]) => (catchesUp(cmd, rest) ? catchUpAutoMerges(await mergeDeps(dirname(new Store().dir))) : undefined);

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, "/").replace(/^\//, "")}` || process.argv[1]?.endsWith("cli.ts")) main(process.argv.slice(2)).then(() => afterCommand(process.argv.slice(2))).catch((e) => {
	console.error(`crew: ${e instanceof Error ? e.message : e}`);
	process.exit(1);
});
