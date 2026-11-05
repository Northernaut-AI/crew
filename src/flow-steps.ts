import { ciPlan, safeMarkdown, splitPrSummary } from "./ci-pr-body.ts";
import { MAX_COST_CAP_USD } from "./config.ts";
import { withoutFindings } from "./issues.ts";
import type { Actions, CiState, Job, Role } from "./types.ts";

/** Helpers for the dispatcher in flow.ts: step output lookup, the PR title and body, the CI proposal, the checks on what a human chooses. */

/** Without issue blocks: this is what later steps, plan checks and PR bodies read. */
export function lastOutput(job: Job, role: Role, round?: number): string | undefined {
	const output = job.steps.filter((s) => s.role === role && s.status === "done" && (round === undefined || s.round === round)).at(-1)?.output;
	return output === undefined ? undefined : withoutFindings(output);
}

/** A human's higher cap for an over-budget job; it continues where it stopped. Checked before any change: a refused cap leaves the job as it was. */
export function raiseCostCap(job: Job, costCap: number): void {
	if (job.status !== "over_budget") throw new Error(`Job ${job.id} is ${job.status}; --cost-cap only applies to an over-budget job`);
	if (job.ci) throw new Error(`Job ${job.id} is a CI job: whoever runs it sets its budget when it starts`);
	if (!job.resumeFrom) throw new Error(`Job ${job.id} went over budget before crew saved where to continue; reject it and start a new job`);
	if (!(costCap > job.costTotal && costCap <= MAX_COST_CAP_USD)) throw new Error(`--cost-cap must be above the $${job.costTotal.toFixed(2)} already spent and at most $${MAX_COST_CAP_USD}`);
	job.costCap = costCap;
	job.status = job.resumeFrom;
}

/** The branch a human chose for the PR. Called before the status changes: a bad choice leaves the job waiting, ready for a good one. */
export async function checkedPrBase(job: Job, base: string, actions: Actions): Promise<string> {
	if (job.status !== "awaiting_push_approval") throw new Error(`Job ${job.id} is ${job.status}; --base only applies when approving the push`);
	if (base === job.branch) throw new Error(`${base} is this job's own branch; the PR needs another branch to go into`);
	if (!(await actions.remoteSha(job.repo, base))) throw new Error(`Base branch ${base} not found on origin`);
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

/** A job saved before the two flags has `autoApprove`: it skipped both. */
export const skipsPlan = (job: Job) => !!(job.skipPlanApproval ?? job.autoApprove);
export const skipsPush = (job: Job) => !!(job.skipPushApproval ?? job.autoApprove);

export function prBody(job: Job): string {
	if (job.ci) return ciPrBody(job, job.ci);
	return [
		`Crew job \`${job.id}\`: ${job.task}`,
		"",
		...(job.issue !== undefined ? [`Closes #${job.issue}`, ""] : []),
		`Review rounds: ${job.round}. Verdict: ${job.verdict ?? "n/a"}. Cost: $${job.costTotal.toFixed(2)}.`,
		...(skipsPlan(job) && skipsPush(job)
			? ["Plan and push approved automatically: no person looked at this before the PR."]
			: skipsPlan(job) ? ["Plan approved automatically: no person read it before the work began."]
			: skipsPush(job) ? ["Push approved automatically: a person read the plan, but no one looked at the review before the PR."] : []),
		...(job.note ? [`Note: ${job.note}`] : []),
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

/** A cancelled job takes back the assignment crew made. The job stays cancelled if this fails: the note says so. */
export async function releaseIssue(actions: Actions, job: Job, save: () => void): Promise<void> {
	if (!job.assignedByCrew || !actions.releaseIssue) return;
	await actions.releaseIssue(job).catch((e) => {
		job.note = `${job.note ?? ""}; the issue is still assigned to you (${e instanceof Error ? e.message : e})`;
		save();
	});
}

/** Push and open the PR, each at most once: a resume after a crash skips what already happened. */
export async function pushOnce(actions: Actions, job: Job, save: () => void): Promise<void> {
	const reviewed = await reviewedHead(actions, job);
	if ((await actions.remoteSha(job.repo, job.branch)) !== reviewed) {
		// From the main checkout: worktrees share its commits.
		await actions.push(job.baseRepo ?? job.repo, job.branch, reviewed);
		const now = await actions.remoteSha(job.repo, job.branch);
		if (now !== reviewed) throw new Error(`remote ${job.branch} is ${now?.slice(0, 7) ?? "missing"}, expected the reviewed ${reviewed.slice(0, 7)}`);
	}
	job.pushedSha = reviewed;
	save();
	if (!job.prUrl) {
		job.prUrl = (await actions.findPr(job.repo, job.branch)) ?? (await actions.createPr(job.repo, job.branch, prTitle(job), prBody(job), job.prBase));
		save();
	}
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
