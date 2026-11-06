/**
 * Accept proposal (#137): `crew approve` of a board job that ended as `proposal` posts the proposal (its plan) as a comment on the
 * job's issue with the person's gh login, marks the job `done` and gives the issue back (`proposalUrl`): a person makes the change,
 * and starts the next job for the issue by hand. A job with no issue has nothing to post it on: the person copies it by hand.
 */
import { safeMarkdown } from "./ci-pr-body.ts";
import { lastOutput, releaseIssue } from "./flow-steps.ts";
import type { Actions, Job } from "./types.ts";

/** GitHub refuses a comment over 65,536 characters; the rest is room for crew's own lines. */
const MAX_PROPOSAL_CHARS = 60_000;

/** Ends the comment, with the job id: a second accept after a crash between the post and the save finds it. Model text cannot forge it: safeMarkdown drops HTML comments. */
export const proposalMark = (job: Pick<Job, "id">): string => `<!-- crew:proposal ${job.id} -->`;

/** The comment: crew's line, then the plan as model text from an issue that others wrote, so tokens hidden, mentions and closing keywords broken (safeMarkdown, as a PR body). */
export function proposalComment(job: Job, plan: string): string {
	return [`**Tier 2 proposal from crew job \`${job.id}\`.** Crew wrote no code: the plan touches Tier 2 files, which a person changes. The person who posted this accepted the proposal.`, "", safeMarkdown(plan, MAX_PROPOSAL_CHARS), "", proposalMark(job)].join("\n");
}

/** Under the job's lock (Crew.approve). `flags`: approve got --base, --asks or --result, which mean nothing here. */
export async function acceptProposal(actions: Actions, job: Job, save: () => void, flags: boolean): Promise<Job> {
	if (flags) throw new Error(`Job ${job.id} is a proposal: approve posts it on its issue, and takes no --base, --asks or --result`);
	if (job.issue === undefined || job.ci) throw new Error(`Job ${job.id} is a proposal with no issue to post it on: copy it by hand (crew log ${job.id} planner)`);
	const plan = lastOutput(job, "planner")?.trim();
	if (!plan) throw new Error(`Job ${job.id} has no plan to post`);
	if (!actions.commentIssueOnce) throw new Error("these actions cannot post on an issue");
	job.proposalUrl = await actions.commentIssueOnce(job.baseRepo ?? job.repo, job.issue, proposalComment(job, plan), proposalMark(job));
	job.status = "done";
	job.note = `proposal posted on issue #${job.issue} (${job.proposalUrl}): a person makes the change. Auto-pick leaves this issue; start its next job by hand`;
	save();
	await releaseIssue(actions, job, save); // the assignment crew made, as a reject removes it
	return job;
}
