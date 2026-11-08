/**
 * Accept proposal (#137): `crew approve <job> --post` of a board job that ended as `proposal` posts the proposal (its plan) as a
 * comment on the job's issue, in the repo the issue came from, with the person's gh login; then the job is `done` and gives the
 * issue back (`proposalUrl`): a person makes the change, and starts the next job for the issue by hand. Without `--post`, approve
 * shows the comment and changes nothing. Only a board job can be accepted: a CI job's or a local job's proposal is copied by hand.
 */
import { lastOutput, releaseIssue } from "./flow-steps.ts";
import { cleanModelText } from "./issues.ts";
import { personEvent } from "./job-events.ts";
import { leaveToPeople } from "./proposals-left.ts";
import type { Actions, Job } from "./types.ts";

/** GitHub refuses a comment over 65,536 characters; the rest is room for crew's own lines. */
const MAX_PROPOSAL_CHARS = 60_000;
/** A link reference definition (`[x]: <url> "title"`, `[//]: # (text)`), also in a quote or a list item, renders as nothing: hidden text. */
const LINK_DEFINITION = /^\s*(?:(?:>|[-*+]|\d+[.)])\s*)*\[[^\]]+\]:/;

/** Ends the comment, with the job id: a second accept after a crash between the post and the save finds it. Model text cannot forge it: safeMarkdown drops HTML comments. */
export const proposalMark = (job: Pick<Job, "id">): string => `<!-- crew:proposal ${job.id} -->`;

/**
 * The comment: crew's line, then the plan, which is model text from an issue other people wrote: as a filed issue's text (tokens,
 * emails and home folders hidden, mentions and closing keywords broken, HTML comments dropped), with no line that renders as nothing.
 */
export function proposalComment(job: Job, plan: string): string {
	// After the cleaning: removing an HTML comment can leave a definition at the start of a line (`<!-- x -->[a]: <> (hidden)`).
	const shown = cleanModelText(plan, MAX_PROPOSAL_CHARS).split(/\r?\n/).filter((l) => !LINK_DEFINITION.test(l)).join("\n");
	return [`**Tier 2 proposal from crew job \`${job.id}\`.** Crew wrote no code: the plan touches Tier 2 files, which a person changes. The person who posted this accepted the proposal.`, "", shown, "", proposalMark(job)].join("\n");
}

/**
 * For `Crew.stop` and an accept: a job that becomes, or was, a `proposal` keeps `proposed`, and a board job's issue is recorded in
 * `<CREW_HOME>/proposals.json`, which outlives the job file. A note when the record could not be written, else undefined.
 */
export function markProposed(job: Job, status: Job["status"], home: string): string | undefined {
	if (status !== "proposal" && job.status !== "proposal") return undefined;
	job.proposed = true;
	if (job.issue === undefined || job.ci) return undefined;
	try {
		leaveToPeople(home, job.baseRepo ?? job.repo, job.issue);
		return undefined;
	} catch (e) {
		return `crew could not record that issue #${job.issue} is left to people (${e instanceof Error ? e.message : e}): a board pass may plan it again`;
	}
}

/** The comment a board job's proposal would post, and its issue; why it cannot be posted throws. `flags`: approve got --base, --asks or --result. */
function checkedComment(job: Job, flags: boolean): { comment: string; issue: number } {
	if (job.status !== "proposal") throw new Error(`Job ${job.id} is ${job.status}: --post is for a board job that ended as a proposal`);
	if (flags) throw new Error(`Job ${job.id} is a proposal: approve posts it on its issue, and takes no --base, --asks or --result`);
	if (job.issue === undefined || job.ci) throw new Error(`Job ${job.id} is a proposal, and only a board job's proposal can be posted on its issue: copy it by hand (crew log ${job.id} planner${job.ci ? "; CI: ci.proposal in the job file" : ""})`);
	const plan = lastOutput(job, "planner")?.trim();
	if (!plan) throw new Error(`Job ${job.id} has no plan to post`);
	return { comment: proposalComment(job, plan), issue: job.issue };
}

/** `crew approve <job>` without `--post` (#137): the comment it would post and the command that posts it, changing nothing; undefined for a job that is no proposal. */
export function proposalPreview(job: Job): string | undefined {
	if (job.status !== "proposal") return undefined;
	return `Job ${job.id} is a proposal. Nothing was posted. This is the comment crew would post on issue #${job.issue} under your gh login:\n\n${checkedComment(job, false).comment}\n\nRead it, then run: crew approve ${job.id} --post`;
}

/** Under the job's lock (Crew.approve). Without `post` it throws with the preview: an approve that did not show it posts nothing. */
export async function acceptProposal(actions: Actions, job: Job, save: () => void, o: { flags: boolean; post: boolean }, home: string): Promise<Job> {
	const { comment, issue } = checkedComment(job, o.flags);
	if (!o.post) throw new Error(proposalPreview(job));
	if (!actions.commentIssueOnce) throw new Error("these actions cannot post on an issue");
	personEvent(job, "approve"); // a person touch (#177)
	const left = markProposed(job, "done", home); // a job saved before `proposed`
	job.proposalUrl = await actions.commentIssueOnce(job.baseRepo ?? job.repo, issue, comment, proposalMark(job), job.issueRepo);
	job.status = "done";
	job.note = [`proposal posted on issue #${job.issue} (${job.proposalUrl}): a person makes the change. Auto-pick leaves this issue; start its next job by hand`, left].filter(Boolean).join("; ");
	save();
	await releaseIssue(actions, job, save); // the assignment crew made, as a reject removes it
	return job;
}
