import { mergeRoundMessage, workerRoundStop, beforeWorker, syncBase } from "./base-sync.ts";
import { ciChecks, ciProposal, commitStep, lastOutput, MAX_TEST_FIXES, prTitle, reviewCount, skipsPush, skipsReviewStep, testOnce, testsFail, testsLocally } from "./flow-steps.ts";
import { measureTestsBefore, noteRewrite, tier2BlockNote, unattendedPushStop, withPushUrlNote } from "./flow-stops.ts";
import { denyAndGo, onJobBranch, reviewAgain, tryAuto, workerAgain } from "./flow-auto.ts";
import { checkJudged, judgeGrant, type LayerCtx } from "./flow-judge.ts";
import { parkOn, workerStop } from "./flow-asks.ts";
import { skipModeGoOn, skipModeNote } from "./skip-mode.ts";
import { skippedReview } from "./flow-skip-review.ts";
import { strayCopyNote } from "./stray-copy.ts";
import { stepEndTier2Note } from "./tier2-step-end.ts";
import { withoutFindings } from "./issues.ts";
import { parseVerdict, reviewerPrompt, reviewVerdict, workerPrompt } from "./prompts.ts";
import { nestedGitDirs, testRunnerFor, type DockerCli } from "./sandbox.ts";
import type { CrewConfig } from "./config.ts";
import type { Store } from "./store.ts";
import type { Actions, CiState, Engine, Job, Role, Step, TestRunner } from "./types.ts";
import type { StopId } from "./flow-go-on.ts";
import { dirname } from "node:path";

/**
 * The working and reviewing cases of Crew's loop (src/flow.ts), moved here unchanged (#394).
 * Each returns the job to stop the loop with, or undefined to go round the loop again.
 */
export interface RoundDeps {
	actions: Actions;
	store: Store;
	runTests: TestRunner;
	docker: DockerCli;
	step: (job: Job, role: Role, cfg: CrewConfig, prompt: string) => Promise<Step>;
	stop: (job: Job, status: Job["status"], note?: string, cause?: StopId) => Job;
	propose: (job: Job, ci: CiState, proposal: string, note: string) => Job;
	ctx: (engine: Engine) => LayerCtx;
}

export async function workingRound(d: RoundDeps, job: Job, cfg: CrewConfig, engine: Engine): Promise<Job | undefined> {
	const home = dirname(d.store.dir);
	const save = () => d.store.save(job);
	if (await beforeWorker(d.actions, job, () => d.store.save(job))) return undefined;
	if (testsLocally(job) && job.testsBefore === undefined) await measureTestsBefore(d.actions, job, testRunnerFor(job, d.runTests, d.docker), cfg.worktreeSetup, () => d.store.save(job));
	const feedback = testsFail(job) ? undefined : lastOutput(job, "reviewer"); // a test-fix round: only the failure, not a review already addressed (#81)
	const step = await d.step(job, "worker", cfg, workerPrompt(job, lastOutput(job, "planner") ?? "", feedback, true));
	let head = await onJobBranch(d.actions, home, job, await d.actions.head(job.repo)); // left it: back once (#179)
	if (head.branch !== job.branch) return d.stop(job, "needs_human", `worker left branch ${job.branch} (now on ${head.branch || "a detached HEAD"})`, "branch");
	const nested = job.sandboxCfg ? nestedGitDirs(job.repo) : [];
	if (nested.length) return d.stop(job, "needs_human", `a step created a git repository inside the checkout: ${nested.slice(0, 5).join(", ")}; not committed (its config could run commands on the host): remove it, then approve`, "nestedRepo");
	const stray = await strayCopyNote(d.actions, job); // before crew's job commit adds it to the PR (#388)
	if (stray) return d.stop(job, "needs_human", stray, "branch");
	const message = job.ci ? `fix: make the reproduction test pass (crew round ${job.round})` : (mergeRoundMessage(job) ?? (job.round === 1 ? prTitle(job) : `fix: worker round ${job.round} (crew)`)); // one commit: its message becomes the squash title (#90)
	if (await commitStep(d.actions, job, message)) head = await d.actions.head(job.repo);
	const undone = (await checkJudged(d.ctx(engine), job, step)) ?? tier2BlockNote(step, job, home) ?? (await stepEndTier2Note(d.actions, job, step, head.sha, home, lastOutput(job, "planner") ?? "")); // a judge's grant broke the tests: tree restored (#208); a Tier 2 file a command changed (#273)
	if (undone) return d.stop(job, "needs_human", undone);
	const advanced = !!step.headBefore && head.sha !== step.headBefore && (await d.actions.isAncestor(job.repo, step.headBefore, head.sha));
	const held = workerStop(job, step, await workerRoundStop(d.actions, job, step, head.sha, advanced), head.sha, advanced);
	if (held && ((await denyAndGo(d.actions, home, job, step, head.sha, advanced, save)) || (await judgeGrant(d.ctx(engine), job, step)) || (await skipModeGoOn(d.actions, home, job, step, held, head.sha, advanced, save)) || (await workerAgain(d.actions, home, job, step, held, head.sha, advanced, save)))) return undefined; // before a person (#221, #208, ADR 0034, #179)
	if (held) return d.stop(job, "needs_human", skipModeNote(job, step, held));
	step.headAfter = head.sha;
	job.status = "reviewing";
	d.store.save(job);
	return undefined;
}

export async function reviewingRound(d: RoundDeps, job: Job, cfg: CrewConfig, engine: Engine): Promise<Job | undefined> {
	const home = dirname(d.store.dir);
	const save = () => d.store.save(job);
	const head = await onJobBranch(d.actions, home, job, await d.actions.head(job.repo));
	if (head.branch !== job.branch) return d.stop(job, "needs_human", `expected branch ${job.branch} checked out for review, found ${head.branch}`, "branch");
	if (testsLocally(job)) {
		await testOnce(job, head.sha, testRunnerFor(job, d.runTests, d.docker), () => d.store.save(job), d.actions);
		if (testsFail(job)) {
			if ((job.testFixes ?? 0) >= MAX_TEST_FIXES && !tryAuto(home, job, "tests", `\`${job.testCommand}\` still failed after ${MAX_TEST_FIXES} fix rounds: one more worker round with the test output`)) return d.stop(job, "needs_human", `\`${job.testCommand}\` still fails after ${MAX_TEST_FIXES} fix rounds (exit ${job.tested!.exitCode})`, "tests");
			job.testFixes = (job.testFixes ?? 0) + 1;
			job.round += 1;
			job.status = "working";
			d.store.save(job);
			return undefined;
		}
		delete job.testFixes;
	}
	if (skipsReviewStep(job)) { const out = await skippedReview(d.actions, job, head.sha, home, save); if (out) return d.stop(job, out.status, out.note, out.cause); return undefined; } // ADR 0045: no reviewer step
	const step = await d.step(job, "reviewer", cfg, reviewerPrompt(job, lastOutput(job, "planner") ?? ""));
	const after = await onJobBranch(d.actions, home, job, await d.actions.head(job.repo)); // before any check, restore or push (#179, #208)
	if (after.branch !== job.branch) return d.stop(job, "needs_human", `the reviewer left branch ${job.branch} (now on ${after.branch || "a detached HEAD"})`, "branch");
	step.headAfter = head.sha;
	job.reviewedSha = head.sha;
	const report = withoutFindings(step.output ?? "");
	const verdict = reviewVerdict(report);
	job.verdict = verdict;
	job.note = noteRewrite(job, verdict, report);
	const parked = (await checkJudged(d.ctx(engine), job, step)) ?? parkOn(job, step, job.note); // before any check or push: a person decides on the refused commands first
	if (parked && (await judgeGrant(d.ctx(engine), job, step))) return undefined; // or the judge (#208)
	if (parked && !(await skipModeGoOn(d.actions, home, job, step, parked, head.sha, false, save))) return d.stop(job, "needs_human", parked); // skip mode: denied, the verdict stands (ADR 0034)
	if (job.ci && verdict === "NEEDS HUMAN") return d.propose(job, job.ci, ciProposal(job, []), "reviewer: needs human (Tier 2)");
	if (job.ci && verdict === "APPROVE") {
		const stop = await ciChecks(d.actions, job, job.ci, head.sha, d.runTests, () => d.store.save(job));
		if (stop) return stop.proposal ? d.propose(job, job.ci, stop.proposal, stop.note) : d.stop(job, "needs_human", stop.note);
		if (job.ci.confirmPr) return d.stop(job, "awaiting_push_approval", "every check passed; approve to push and open the draft PR");
		job.status = "pushing";
		d.store.save(job);
		return undefined;
	}
	const loose = verdict === "APPROVE" ? await d.actions.uncommitted(job.repo) : []; // the push sends the reviewed commit: anything left in the tree would stay behind unreviewed
	if (loose.length) return d.stop(job, "needs_human", `uncommitted changes after the review: ${loose.slice(0, 5).join(", ")}: commit or remove them, then approve`, "branch");
	if (verdict === "APPROVE" && (await syncBase(d.actions, job, "push", () => d.store.save(job)))) return undefined; // the base moved: tested and reviewed again first
	if (verdict === "APPROVE" && !skipsPush(job)) return d.stop(job, "awaiting_push_approval", withPushUrlNote(job, job.note));
	if (verdict === "APPROVE") {
		const guard = await unattendedPushStop(d.actions, job, head.sha, verdict !== parseVerdict(report), dirname(d.store.dir));
		if (guard) return d.stop(job, "awaiting_push_approval", guard);
		job.autoPushed = true;
		job.status = "pushing";
		d.store.save(job);
		return undefined;
	}
	if (verdict === "NEEDS HUMAN") return d.stop(job, "awaiting_push_approval", withPushUrlNote(job, "reviewer: needs human (Tier 2)"), skipsPush(job) ? "reviewerNeedsHuman" : undefined);
	if (verdict === undefined && reviewAgain(home, job, save)) return undefined; // once more, in a fresh session (#179)
	if (verdict === undefined) return d.stop(job, "needs_human", "reviewer gave no verdict", "reviewRounds");
	if (reviewCount(job) >= cfg.maxReviewRounds) return d.stop(job, "needs_human", `still REQUEST CHANGES after ${reviewCount(job)} rounds`, "reviewRounds");
	job.round += 1;
	job.status = "working";
	d.store.save(job);
	return undefined;
}
