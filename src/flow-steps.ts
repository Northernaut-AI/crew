import { MAX_ASKS } from "./engines/durable-gate.ts";
import { gateTier2Globs, jobTier2Exclude, reproTestEdits, scenarioProblems, TEST_FILE, TEST_SETUP, tier2Hits } from "./ci-checks.ts";
import { ciPlan, redact, safeMarkdown, splitPrSummary } from "./ci-pr-body.ts";
import type { CrewConfig } from "./config.ts";
import type { StepError } from "./engine.ts";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { endGrant, grantedTo } from "./flow-asks.ts";
import { openFixPr, pinPushUrl } from "./flow-stops.ts";
import { replyToReviews } from "./fix-review.ts";
import { runWatched } from "./job-lock.ts";
import { listRunActive } from "./list-state.ts";
import { sandboxRoot, sandboxWidens } from "./sandbox.ts";
import { mergesItself } from "./auto-merge.ts";
import { notOnGitHub } from "./gh-hosts.ts";
import { addFindings, withoutFindings } from "./issues.ts";
import { type Actions, type CiState, type CommandAsk, type Engine, type Job, PrBaseMismatch, type Role, type Step, type StepRequest, type StepResult, type TestRunner } from "./types.ts";

/** Helpers for the dispatcher in flow.ts: step output lookup, the PR title and body, the CI proposal, the checks on what a human chooses. */

/** Without issue blocks: this is what later steps, plan checks and PR bodies read. */
export function lastOutput(job: Job, role: Role, round?: number): string | undefined {
	const output = job.steps.filter((s) => s.role === role && s.status === "done" && (round === undefined || s.round === round)).at(-1)?.output;
	return output === undefined ? undefined : withoutFindings(output);
}

/** Reviews that finished. The round number also counts test fixes and approvals, so it is no measure of reviews. */
export const reviewCount = (job: Job) => job.steps.filter((s) => s.role === "reviewer" && s.status === "done").length;

/**
 * Crew runs a local job's tests itself, outside the gate: only when a person opted in for this job (#76). On the host, or in the
 * job's container when it has a sandbox (`testRunnerFor`). Never for a board or fix job, and never for a job saved before the
 * opt-in existed (it has `testCommand` but no `runTests`).
 */
export const testsLocally = (job: Job) => !job.ci && !!job.testCommand && job.runTests === true && job.issue === undefined && !job.pushTo;

/** The tests fail, and they passed before this job started: this job caused it. A job crew moved into a worktree (#115, review I4) gates anyway: there they may not run before. */
export const testsFail = (job: Job) => !!job.tested && job.tested.exitCode !== 0 && (job.testsBefore === 0 || job.baseRepo !== undefined);

const RUNNING: Job["status"][] = ["planning", "reproducing", "working", "reviewing", "pushing"];

/** Another process may be saving a job with this status. */
export const isRunning = (job: Job) => RUNNING.includes(job.status);

/**
 * A local job files at every stop once a person or the settings passed its plan: a job that never finishes still leaves its findings.
 * Never when a person rejected it (#81): what they threw away is not filed under their login.
 * A CI job's text comes from an outside report, so it files only after its push, and only with `ci.fileIssues`. So does a board or
 * fix job (other people wrote its issue or its CI log); `crew issues <job> --file` still files on request.
 */
export function filesOnStop(job: Job): boolean {
	if (job.ci) return job.status === "done" && !!job.ci.fileIssues;
	if (job.noIssues || job.status === "cancelled" || isRunning(job)) return false;
	if (job.issue !== undefined || job.pushTo) return job.status === "done";
	return job.steps.some((s) => s.role === "worker");
}

/** Agents may not be able to commit (a sandbox has `.git` read-only; the gate can block git commit), so crew commits what a step left on the host, with no repo hooks (true if it committed). Moved from src/flow.ts for its file limit. */
export async function commitStep(actions: Actions, job: Job, message: string): Promise<boolean> {
	if (!actions.commitAll) throw new Error("these actions cannot commit");
	return actions.commitAll(job.repo, message, job.ci?.runHooks);
}

/** What a person changed by hand while the job waited, committed before crew goes on. Uncommitted edits would be reviewed but never pushed. A sandbox job's tree stays as it is: a person checks it, then commits (see nestedGitDirs). */
export async function commitHandEdits(actions: Actions, job: Job): Promise<void> {
	const before = await actions.head(job.repo);
	if (job.ci || job.sandboxCfg || before.branch !== job.branch) return;
	if (!actions.commitAll) throw new Error("these actions cannot commit");
	await actions.commitAll(job.repo, "fix: changes made by hand (crew)", false, job.baseRepo === undefined); // your own checkout: no untracked notes or .env (#80)
}

/**
 * Where a job goes on from needs_human. New code: the reviewer reads it. No new code: a review would only read the same
 * code again, so the worker gets what is blocking it. A review with no verdict has nothing to hand over, so it runs again.
 */
export async function afterHuman(actions: Actions, job: Job): Promise<"working" | "reviewing"> {
	await commitHandEdits(actions, job);
	const { sha } = await actions.head(job.repo);
	const worker = job.steps.findLast((s) => s.role === "worker");
	const rejected = job.reviewedSha === sha && job.verdict === "REQUEST CHANGES";
	const failing = job.tested?.sha === sha && testsFail(job);
	const nothingDone = worker?.headBefore === sha && !worker.headAfter;
	return rejected || failing || nothingDone ? "working" : "reviewing";
}

/** Runs the test command on this commit, once: a resume or a second review of the same commit reuses the result. */

/** A note-sized file list: an untracked folder can hold thousands of files. */
export const fewFiles = (files: string[]): string => `${files.slice(0, 10).join(", ")}${files.length > 10 ? ` and ${files.length - 10} more` : ""}`;

type TidyActions = Pick<Actions, "statusEntries" | "discardNew">;

/** Runs the test command, then undoes what the run wrote: snapshots, coverage or a test database must not reach the review, a commit or the PR (#76). */
export async function runTestsTidy(actions: TidyActions | undefined, repo: string, command: string, runTests: TestRunner): Promise<Awaited<ReturnType<TestRunner>>> {
	const before = actions?.statusEntries && actions.discardNew ? await actions.statusEntries(repo).catch(() => undefined) : undefined;
	const since = Date.now();
	try {
		return await runTests(repo, command);
	} finally {
		// Best effort: what stays is seen by the uncommitted-changes checks, and the test result still counts.
		if (before) await actions!.discardNew!(repo, before, since).catch(() => undefined);
	}
}

export async function testOnce(job: Job, sha: string, runTests: TestRunner, save: () => void, actions?: TidyActions & Pick<Actions, "changedFiles">): Promise<void> {
	if (job.tested?.sha === sha) return;
	const { exitCode, output } = await runTestsTidy(actions, job.repo, job.testCommand!, runTests);
	const base = job.syncedSha ?? job.steps.find((s) => s.role === "worker" && s.headBefore)?.headBefore; // the merged base: what came from main is not this diff (#131)
	const changed = actions && base ? await actions.changedFiles(job.repo, base, sha).catch(() => undefined) : undefined;
	const setup = changed?.filter((f) => TEST_SETUP.test(f) || (TEST_FILE.test(f) && !existsSync(join(job.repo, f))));
	job.tested = { sha, exitCode, ...(exitCode !== 0 && output ? { output: redact(output) } : {}), ...(setup?.length ? { setupChanged: setup.slice(0, 10) } : {}) };
	save();
}

/**
 * CI checks after an approving review, all measured by crew on the reviewed commit: no Tier 2 file changed,
 * nothing left uncommitted, the reproduction test untouched by the fix, and the test command passes.
 * Returns why the job stops, with the proposal if it becomes one.
 */
export async function ciChecks(actions: Actions, job: Job, ci: CiState, sha: string, runTests: TestRunner, save: () => void): Promise<{ note: string; proposal?: string } | undefined> {
	ci.changed = await actions.changedFiles(job.repo, ci.baseSha!, sha);
	const tier2 = tier2Hits(ci.changed, ci.tier2Globs);
	if (tier2.length) return { proposal: ciProposal(job, tier2), note: `change touches Tier 2: ${tier2.join(", ")}` };
	const loose = await actions.uncommitted(job.repo);
	if (loose.length) return { note: `uncommitted changes after the fix: ${fewFiles(loose)}` };
	if (!actions.diff) throw new Error("these actions cannot diff");
	const reproFiles = await actions.changedFiles(job.repo, ci.baseSha!, ci.reproSha!);
	const touched = reproTestEdits(await actions.diff(job.repo, ci.reproSha!, sha, reproFiles));
	if (touched.length) return { note: `the fix changed the reproduction test: ${touched.join(", ")}` };
	const testFiles = ci.changed.filter((f) => TEST_FILE.test(f) || reproFiles.includes(f));
	const scenarios = scenarioProblems(await actions.diff(job.repo, ci.baseSha!, sha, testFiles), ci.scenarios ?? []);
	if (scenarios.length) return { note: `scenario tests: ${scenarios.join("; ")}` };
	ci.tests.after = { exitCode: (await runTests(job.repo, ci.testCommand!)).exitCode };
	save();
	if (ci.tests.after.exitCode !== 0) return { note: `\`${ci.testCommand}\` still fails after the fix (exit ${ci.tests.after.exitCode})` };
	return undefined;
}

/** The branch a human chose for the PR. Called before the status changes: a bad choice leaves the job waiting, ready for a good one. */
export async function checkedPrBase(job: Job, base: string, actions: Actions): Promise<string> {
	if (job.status !== "awaiting_push_approval") throw new Error(`Job ${job.id} is ${job.status}; --base only applies when approving the push`);
	if (base === job.branch) throw new Error(`${base} is this job's own branch; the PR needs another branch to go into`);
	if (!(await actions.remoteSha(job.repo, base, job.pushUrl))) throw new Error(`Base branch ${base} not found on origin`);
	return base;
}

export function prTitle(job: Job): string {
	return `crew: ${job.ci ? job.task.split("\n")[0].slice(0, 70) : job.task.slice(0, 60)}`;
}

/** Plan, the Tier 2 files the change touched (never pushed), and the review. */
export function ciProposal(job: Job, tier2: string[]): string {
	return [
		ciPlan(lastOutput(job, "planner") ?? ""),
		...(tier2.length ? ["", `Tier 2 files the change touched (not pushed): ${tier2.join(", ")}`] : []),
		"",
		"Review:",
		lastOutput(job, "reviewer") ?? "",
	].join("\n");
}

/**
 * A job saved before the two flags has `autoApprove`: it skipped both. A board job (`issue`) or a fix job (`pushTo`) never
 * skips, whatever it saved: other people write issues, and a fix pushes to someone else's branch (#90). This also covers
 * jobs saved while #88 and #89 let them skip. Only a list run's own job does, while its run is running (#96, ADR 0012): the run sets its skips, never the settings.
 * And a board job a person started for one issue they picked, with the Start job switches on (`handPickedSkips`, #123): that start sets them, never the settings.
 */
const maySkip = (job: Job) => (!job.pushTo && (job.issue === undefined || !!job.handPickedSkips)) || (job.listRun !== undefined && listRunActive(job.listRun));
export const skipsPlan = (job: Job) => maySkip(job) && !!(job.skipPlanApproval ?? job.autoApprove);
export const skipsPush = (job: Job) => maySkip(job) && !!(job.skipPushApproval ?? job.autoApprove);

/** `owner/name#n` when the issue's repo is known (`host/owner/name`), so the PR closes it also from another repo (a fork clone, #114). */
const closesRef = (n: number, repo?: string) => `${repo ? `${repo.split("/").slice(-2).join("/")}` : ""}#${n}`;

export function prBody(job: Job): string {
	if (job.ci) return ciPrBody(job, job.ci);
	return [
		`Crew job \`${job.id}\`: ${job.task}`,
		"",
		...(job.issue !== undefined ? [`Closes ${closesRef(job.issue, job.issueRepo)}`, ""] : []),
		`Review rounds: ${reviewCount(job)}. Verdict: ${job.verdict ?? "n/a"}. Cost: $${job.costTotal.toFixed(2)}.`,
		...(skipsPlan(job) && skipsPush(job)
			? ["Plan and push approved automatically: no person looked at this before the PR."]
			: skipsPlan(job) ? ["Plan approved automatically: no person read it before the work began."]
			: skipsPush(job) ? ["Push approved automatically: a person read the plan, but no one looked at the review before the PR."] : []),
		...(job.skipMergeApproval ? ["Merge approval skipped: crew merges this PR itself, with no person approving, when every check passed and the review approved this commit. If it does not, the job page says why (ADR 0028)."] : []),
		...(job.listRun ? [`List run \`${job.listRun}\`: crew merges this PR itself when the review approves, its head is the commit crew pushed, a check succeeded and none failed or runs, and no stop applies (ADR 0012).`] : []),
		...(job.note ? [`Note: ${job.note}`] : []),
		...(job.sameModelReview ? ["The review used the same model that wrote the code, at a higher reasoning level: no other model was set (#181)."] : []),
		"",
		"<details><summary>Plan</summary>",
		"",
		lastOutput(job, "planner") ?? "",
		"",
		"</details>",
	].join("\n");
}

/**
 * The draft PR a person reviews: the reviewer's plain summary (model text, sanitized), the evidence crew
 * measured itself, a checklist for the human reviewer, then the plan and review collapsed.
 * The issue body is never copied here: `Closes` links it.
 */
export function ciPrBody(job: Job, ci: CiState): string {
	const { review, summary } = splitPrSummary(lastOutput(job, "reviewer") ?? "");
	const model = (role: Role) => job.steps.findLast((s) => s.role === role)?.model ?? "unknown model";
	const sha = (s?: string) => `\`${s?.slice(0, 7) ?? "?"}\``;
	const files = (ci.changed ?? []).map((f) => `\`${f.replace(/`/g, "")}\``).join(", ");
	const collapsed = (title: string, text: string) => ["", `<details><summary>${title}</summary>`, "", safeMarkdown(text, 6000), "", "</details>"];
	return [
		...(ci.issue ? [`Closes ${ci.issue}`, ""] : []),
		"Draft from the fix team. A person reviews and merges it; nothing merges on its own.",
		"",
		"## Summary",
		"",
		summary ? safeMarkdown(summary, 3000) : "_The reviewer wrote no summary: see the plan and review below._",
		"",
		"## Test in staging",
		"",
		"Each scenario has an automated test (`scenario-<n>`) that crew ran: all passed on the reviewed commit. Repeat them in staging before you merge.",
		"",
		...(ci.scenarios ?? []).flatMap((s) => {
			const cell = (t: string) => safeMarkdown(t, 400).replace(/\s*\n\s*/g, " ");
			return [`- [ ] **S${s.n}: ${cell(s.name)}**`, `  - Steps: ${cell(s.steps)}`, `  - Data: ${cell(s.data)}`, `  - Expected: ${cell(s.expected)}`];
		}),
		"",
		"## Evidence (checked by crew, not reported by a model)",
		"",
		`- [x] Reproduced: \`${ci.testCommand}\` exited ${ci.tests.before?.exitCode} with the new failing test (${sha(ci.reproSha)})`,
		`- [x] Fixed: \`${ci.testCommand}\` exited ${ci.tests.after?.exitCode} on the reviewed commit (${sha(job.reviewedSha)})`,
		"- [x] The fix kept every line of the reproduction test (it may add tests, never change, skip or remove them)",
		`- [x] Every scenario has its test (${(ci.scenarios ?? []).map((s) => `\`scenario-${s.n}\``).join(", ")}), none skipped, focused or todo`,
		"- [x] No Tier 2 file changed (risk-map.yml)",
		"- [x] Nothing left uncommitted",
		`- [x] Reviewed by ${model("reviewer")}, written by ${model("worker")}: ${job.verdict} after ${job.round} round(s)`,
		...(files ? [`- Files changed: ${files}`] : []),
		`- Cost: $${job.costTotal.toFixed(2)} of the $${job.costCap.toFixed(2)} cap. Crew job \`${job.id}\`.`,
		"",
		"## Before you merge",
		"",
		"- [ ] The cause in the summary matches the report in the linked issue",
		"- [ ] The new test checks what the user saw, not only the changed line",
		"- [ ] The change is small and touches nothing unrelated",
		"- [ ] Every plan step is done, or skipped for a good reason (Plan check)",
		"- [ ] Every scenario above passed in staging",
		"- [ ] Severity 4 or 5: a second person approved",
		...collapsed("Plan", ciPlan(lastOutput(job, "planner") ?? "")),
		...collapsed("Review", review),
	].join("\n");
}

/**
 * A cancelled job takes back the assignment crew made, once: a later reject must not remove a person who assigned
 * themselves since (#78). The job stays cancelled if this fails: the note says so, and the flag stays for a retry.
 */
export async function releaseIssue(actions: Actions, job: Job, save: () => void): Promise<void> {
	if (job.issueOpened && job.status === "cancelled") {
		job.note = `${job.note ?? ""}; issue #${job.issue}${job.issueRepo ? ` in ${job.issueRepo}` : ""}, which crew opened for this task, stays open: close it on GitHub if nobody needs it`;
		save();
	}
	if (!job.assignedByCrew || !actions.releaseIssue) return;
	await actions.releaseIssue(job).then(() => {
		delete job.assignedByCrew;
		save();
	}, (e) => {
		job.note = `${job.note ?? ""}; the issue is still assigned to you (${e instanceof Error ? e.message : e})`;
		save();
	});
}

/** Push and open the PR, each at most once: a resume after a crash skips what already happened. Returns why the push waits for a person instead (an open PR into another base, #40), else pushes. */
export async function pushOnce(actions: Actions, job: Job, save: () => void, jobsDir?: string): Promise<string | undefined> {
	const reviewed = await reviewedHead(actions, job);
	// A PR fix pushes to the PR's own branch; the local job branch is only a worktree name.
	const remote = job.pushTo ?? job.branch;
	if (!job.pushTo && !job.ci && !job.prUrl && !job.noPr && (await notOnGitHub(actions, job))) job.noPr = true; // #223: a push, no PR call
	let fixPr: string | undefined;
	let open: string | undefined;
	try {
		// Before the push: once pushed, the commits are already in a hand-opened PR into another branch (#40).
		if (!job.pushTo && !job.prUrl && !job.noPr) open = await actions.findPr(job.repo, remote, job.prBase);
	} catch (e) {
		if (e instanceof PrBaseMismatch) return e.message;
		throw e;
	}
	// A fix job that already pushed this commit goes straight on (#132): the PR's author may have pushed on top since.
	if (!(job.pushTo && job.pushedSha === reviewed) && (await actions.remoteSha(job.repo, remote, job.pushUrl)) !== reviewed) {
		// A PR fix pushes only into its open PR: never a branch recreated after its PR was merged or closed (#90).
		if (job.pushTo && !(fixPr = await openFixPr(actions, job))) throw new Error(`the PR from ${remote} is no longer open (merged or closed): crew does not push to it. Reject this job.`);
		// From the main checkout: worktrees share its commits.
		await actions.push(job.baseRepo ?? job.repo, remote, reviewed, job.pushUrl);
		const now = await actions.remoteSha(job.repo, remote, job.pushUrl);
		if (now !== reviewed) throw new Error(`remote ${remote} is ${now?.slice(0, 7) ?? "missing"}, expected the reviewed ${reviewed.slice(0, 7)}`);
	}
	job.pushedSha = reviewed;
	if (jobsDir && job.pushUrl) pinPushUrl(jobsDir, job.baseRepo ?? job.repo, job.pushUrl); // a person approved a changed URL, or it matched (best effort)
	delete job.pushUrlWas;
	save();
	if (job.pushTo) {
		// Never a second PR from someone else's branch.
		if (!job.prUrl && (job.prUrl = fixPr ?? (await openFixPr(actions, job)))) save();
		return void (await replyToReviews(actions, job, save)); // a review fix answers its threads, only once pushed (#132)
	}
	if (!job.prUrl && !job.noPr) {
		// No person approved this push: a draft, so a merge queue or auto-merge cannot take it before someone looks. A list run merges its own (#96).
		job.prUrl = open ?? (await actions.createPr(job.repo, remote, prTitle(job), prBody(job), job.prBase, !!job.autoPushed && !job.listRun && !(jobsDir && mergesItself(dirname(jobsDir), job))));
		save();
	}
	return undefined;
}

/** The reviewed commit, checked out on the job branch; anything else is refused. */
async function reviewedHead(actions: Actions, job: Job): Promise<string> {
	const head = await actions.head(job.repo);
	if (head.branch !== job.branch) throw new Error(`expected ${job.branch} checked out to push, found ${head.branch}`);
	if (!job.reviewedSha) throw new Error("no completed review; refusing to push");
	if (head.sha !== job.reviewedSha) {
		throw new Error(`branch moved since the review (reviewed ${job.reviewedSha.slice(0, 7)}, now ${head.sha.slice(0, 7)}); run crew approve on the needs_human job to review again`);
	}
	return job.reviewedSha;
}

/** CI hand-off: the reviewed commit and the draft PR crew would have opened go to `dir`; the publish job pushes them. */
export async function handOff(actions: Actions, job: Job, ci: CiState, dir: string): Promise<void> {
	if (!actions.handoff) throw new Error("these actions cannot write a hand-off");
	const headSha = await reviewedHead(actions, job);
	await actions.handoff(job.repo, dir, {
		jobId: job.id, branch: job.branch, baseSha: ci.baseSha!, headSha, title: prTitle(job), body: prBody(job),
		...(ci.issue ? { closes: ci.issue } : {}),
	});
}

/**
 * The engine request for a step: CI allowlist and sandbox come only from the job. A person's one-time grant (#101) goes to the gate
 * on its own (CREW_GRANTED_COMMANDS), which allows only that exact command: they saw it, so the #69 limit on the list does not apply.
 * The repo's script commands go there too, exactly (#176), and pin npm's script shell (`scriptShell`).
 * Every Tier 2 glob crew's own checks use goes to the gate too (#145, #159): the job's risk map and the settings, read fresh, and the built-in entries the settings leave out of a job with no map (#143, `jobTier2Exclude`). `home`: the crew home.
 */
export function stepRequest(job: Job, step: Step, cfg: CrewConfig, prompt: string, resume: boolean, home: string): StepRequest {
	const allowed = allowedFor(job) ?? [];
	const repo = allowedFor(job) ? (job.repoCommands ?? []) : []; // only where the job has an allowed list at all (#69)
	const granted = [...new Set([...grantedTo(job, step), ...repo, ...(step.precedents ?? [])])]; // and the person's precedents in this repo (#180, `usePrecedents`)
	const tier2 = gateTier2Globs(job, home);
	const exclude = jobTier2Exclude(job, home);
	return {
		role: step.role, sessionId: step.sessionId, model: step.model, tools: cfg.tools[step.role],
		prompt, cwd: job.repo, resume,
		...(allowed.length ? { allowedCommands: allowed } : {}),
		...(granted.length ? { grantedCommands: granted } : {}),
		...(repo.length ? { scriptShell: true } : {}),
		...(cfg.houseRules ? { houseRules: cfg.houseRules } : {}), // from settings.json only (`settingsConfigFor`, #272)
		...(tier2.length ? { tier2Globs: tier2 } : {}),
		...(exclude.length ? { tier2Exclude: exclude } : {}),
		...(job.sandbox ? { sandbox: { name: job.sandbox, root: sandboxRoot(job.repo), ...(job.sandboxFrom ? { from: job.sandboxFrom } : {}) } } : {}),
	};
}

/**
 * The commands the gate runs with no Jev and no person. An allowed command runs files the worker can write, with your login,
 * so a local job gets the list only where that is already accepted (#69): in a sandbox container with no network that this step really runs in (`sandboxWidens`; nothing
 * it reads, such as a copied .env, can leave), or with crew's own test run opted in (`testsLocally`: never a board or fix job,
 * which act on other people's text and code).
 */
export const allowedFor = (job: Job): string[] | undefined => job.ci?.allowedCommands ?? (sandboxWidens(job) || testsLocally(job) ? job.allowedCommands : undefined);

/** A finished step's output, findings, tool counts and cost, on the step and the job. */
export function recordStep(job: Job, step: Step, result: StepResult): void {
	step.status = "done";
	step.output = result.text;
	if (step.role !== "triager") addFindings(job, result.text); // the triager read anyone's issue text: only its verdict is used (#114)
	step.cost += result.cost;
	if (result.toolCalls !== undefined) step.toolCalls = (step.toolCalls ?? 0) + result.toolCalls;
	for (const k of ["blocked", "tier2Blocked", "crewStateBlocked"] as const) if (result[k]?.length) step[k] = [...new Set([...(step[k] ?? []), ...result[k]])];
	if (result.otherRefusals) step.otherRefusals = (step.otherRefusals ?? 0) + result.otherRefusals;
	const asks = (old: CommandAsk[] | undefined, more: CommandAsk[]) => [...new Map([...(old ?? []), ...more].map((a) => [a.command, a])).values()].slice(0, MAX_ASKS);
	if (result.asks?.length) step.asks = asks(step.asks, result.asks);
	if (result.ungrantable?.length) step.ungrantable = asks(step.ungrantable, result.ungrantable);
	step.endedAt = new Date().toISOString();
	job.costTotal += result.cost;
}

/**
 * Runs a step that stops when its job is rejected, and records it. A step that fails still spent money: its cost so far
 * goes to the step and the job before the error goes on (#54), so the cap sees it and a resume adds only the rest.
 * A one-time grant (#101) ends when a step finishes; the step it was for keeps it in `granted`.
 */
export async function runCounted(engine: Engine, dir: string, job: Job, step: Step, req: StepRequest, save: () => void): Promise<void> {
	try {
		recordStep(job, step, await runWatched(engine, dir, job.id, req));
		endGrant(job, step); // only once the step finished: a failed or killed step resumes with its grant (#101)
	} catch (e) {
		const cost = (e as StepError).cost ?? 0;
		if (cost > 0) {
			step.cost += cost;
			job.costTotal += cost;
			save();
		}
		throw e;
	}
}
