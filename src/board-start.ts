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

/** GitHub's `author_association` values of people with write access to the repo (#446). */
const WRITE_ACCESS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
/** The label a maintainer puts on an issue from anyone else so crew may start it: on GitHub only people with triage or write access set labels (#446). */
export const MAINTAINER_LABEL = "crew:ready";

/** The author has no write access: crew starts the issue only through the maintainer's label, from the text it read (#446, #449). */
export const byStranger = (issue: Pick<BoardIssue, "authorAssociation">): boolean => !WRITE_ACCESS.has(issue.authorAssociation ?? "");

/** The GraphQL fields `labelAfterEdits` reads: the last body edit, and the label and title events (the newest 50: anything older is older than the label too). */
export const LABEL_FIELDS = "lastEditedAt timelineItems(itemTypes: [LABELED_EVENT, RENAMED_TITLE_EVENT], last: 50) { nodes { __typename ... on LabeledEvent { createdAt actor { login } label { name } } ... on RenamedTitleEvent { createdAt } } }";
export interface LabelNode {
	lastEditedAt?: string | null;
	timelineItems?: { nodes: { __typename?: string; createdAt?: string; actor?: { login?: string } | null; label?: { name?: string } }[] };
}

/**
 * (#449) Whether the last `crew:ready` label is newer than the last edit of the body and the last change of the title: the author can
 * always edit their own issue, so a label counts only for the text the maintainer read. The same second, or events crew did not read, is no.
 * A label the author set (an issue form's `labels:`, or a workflow acting for them) is no maintainer's: only one by another login counts.
 */
export function labelAfterEdits(node: LabelNode | undefined, author: string | undefined): boolean {
	if (!author) return false;
	const items = node?.timelineItems?.nodes ?? [];
	const time = (s: string | null | undefined) => (s ? Date.parse(s) : Number.NaN);
	const byOther = (e: { actor?: { login?: string } | null }) => !!e.actor?.login && e.actor.login.toLowerCase() !== author.toLowerCase();
	const labels = items.filter((e) => e.__typename === "LabeledEvent" && e.label?.name === MAINTAINER_LABEL && byOther(e)).map((e) => time(e.createdAt));
	if (!labels.length || labels.some(Number.isNaN)) return false;
	const label = Math.max(...labels);
	// null: never edited; absent (not read) or a bad time counts as an edit crew cannot place.
	const edits = [...(node?.lastEditedAt === null ? [] : [time(node?.lastEditedAt)]), ...items.filter((e) => e.__typename === "RenamedTitleEvent").map((e) => time(e.createdAt))];
	return edits.every((t) => !Number.isNaN(t) && t < label);
}

/**
 * Why crew may not start a job from `issue`, or undefined (#446): on a public repo anyone can open an issue, and a job reads its text and
 * spends your models' money. An association crew did not read counts as no write access (fails closed). A maintainer's label counts only
 * when nothing in the issue changed after it (#449).
 */
export const strangerNote = (issue: Pick<BoardIssue, "number" | "authorAssociation" | "labels" | "labelAfterEdits">): string | undefined => {
	if (!byStranger(issue)) return undefined;
	if (!issue.labels.includes(MAINTAINER_LABEL)) return `#${issue.number} is from someone without write access to the repo: a maintainer adds the ${MAINTAINER_LABEL} label before crew starts it`;
	return issue.labelAfterEdits === true ? undefined : `#${issue.number} is from someone without write access to the repo and changed after the ${MAINTAINER_LABEL} label (or crew could not read when): a maintainer reads it and adds the label again`;
};
