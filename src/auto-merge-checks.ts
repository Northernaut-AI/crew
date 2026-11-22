import { jobRepo } from "./decisions.ts";
import type { MergeDeps } from "./auto-merge.ts";
import { changeRequested, noCiNow, requiredChecks, unresolvedThreads } from "./merge-gh.ts";
import { readListPr } from "./list-pr.ts";
import { type GitHubRepo, HOLD_LABEL } from "./pr.ts";
import { folderKey, readSettings } from "./settings.ts";
import { asks } from "./stops.ts";
import type { AutoMergeState, Job } from "./types.ts";

export const few = (xs: string[]) => `${xs.slice(0, 5).join(", ")}${xs.length > 5 ? `, and ${xs.length - 5} more` : ""}`;

/** A revert crew opened in the job's folder that waits for a person: crew merges nothing else there until it is cleared (#189). */
const revertWaiting = (d: MergeDeps, job: Job): Job | undefined => // only while the revertHold row asks (ADR 0036)
	!asks(readSettings(d.home), "revertHold") ? undefined : d.store.list().find((j) => j.id !== job.id && j.status === "needs_human" && !!j.autoMerge?.revert && folderKey(jobRepo(j)) === folderKey(jobRepo(job)));

export type PrNow = Awaited<ReturnType<typeof readListPr>>;

/**
 * The checks the merge waits for: the base's required checks when it has any, else every check on the head, else, only when the repo has no
 * CI at all (`noCiNow`, decided fresh at this look), crew's own passing test round on this commit ("noCi": the revert net then cannot watch).
 * A reason to wait, `{ leave }`, "noCi", or undefined: green.
 */
async function checksReason(d: MergeDeps, job: Job, s: AutoMergeState, pr: PrNow, origin: GitHubRepo): Promise<string | { leave: string } | "noCi" | undefined> {
	const required = await requiredChecks(origin, s.pr, d.exec, d.cwd);
	if (required !== "none" && required.length) {
		const failed = required.filter((c) => c.bucket === "fail" || c.bucket === "cancel").map((c) => c.name);
		if (failed.length) return `required checks failed: ${few(failed)}`;
		if (required.some((c) => c.bucket === "pending")) return "required checks still run";
		if (!required.some((c) => c.bucket === "pass")) return "every required check was skipped: nothing tested this code";
	}
	if (pr.ci.state === "failing") return `checks failed: ${few(pr.ci.checks.filter((c) => c.state === "failed").map((c) => c.name))}`;
	if (pr.ci.state === "running") return "checks still run";
	if (pr.ci.checks.length) return pr.succeeded.length ? undefined : "every check was skipped: nothing tested this code";
	if (!(await noCiNow(origin, s.base!, pr.head, d.exec, d.cwd).catch(() => false))) return "no check is reported on the PR yet"; // CI there, or unknown: wait
	if (!(job.tested?.sha === job.pushedSha && job.tested?.exitCode === 0) && asks(readSettings(d.home), "mergeNoCi")) return { leave:"the repo has no CI, and crew ran no passing test round on this commit (runTests)" };
	return "noCi";
}

/**
 * Why crew does not merge now, re-validated from GitHub: a reason to wait (it may change), `{ leave }` for good, or undefined. Checked at
 * every look, the catch-up after a restart included (owner's ruling, fix round 1).
 */
export async function notYet(d: MergeDeps, job: Job, s: AutoMergeState, pr: PrNow, origin: GitHubRepo): Promise<string | { leave: string } | { noCi: true } | undefined> {
	const held = revertWaiting(d, job);
	if (held) return `a revert crew opened in this folder (job ${held.id}) waits for you: crew merges nothing here until you clear it`;
	if (pr.base !== s.base) return `the PR goes into ${pr.base}, not ${s.base} where crew opened it`;
	if (pr.isDraft) return "the PR is a draft";
	if (pr.labels.includes(HOLD_LABEL)) return `a person put the ${HOLD_LABEL} label on it`;
	const checks = await checksReason(d, job, s, pr, origin);
	if (checks && checks !== "noCi") return checks;
	if (pr.reviewDecision === "CHANGES_REQUESTED" || (await changeRequested(origin, s.pr, d.exec, d.cwd))) return "a reviewer asks for changes";
	const open = await unresolvedThreads(origin, s.pr, d.exec, d.cwd);
	if (open) return `${open} review thread${open === 1 ? " is" : "s are"} not resolved`;
	if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") return `the PR conflicts with ${pr.base}`;
	if (pr.mergeable === "UNKNOWN" || pr.mergeStateStatus === "UNKNOWN") return "GitHub is still checking whether the PR can merge";
	return checks === "noCi" ? { noCi: true } : undefined;
}
