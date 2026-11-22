// The Board's columns and the CI chip. Pure; no DOM access. Moved from render.js for its size limit.

/** The issue a job works on: a board job has its number, a CI job its `owner/repo#N`. */
export const jobIssue = (job) => job.issue ?? (/#(\d+)$/.exec(job.ci?.issue ?? "") ? Number(/#(\d+)$/.exec(job.ci.issue)[1]) : undefined);

/**
 * The Board's four columns. A job holds its issue, a `done` job only while its PR is open: with no open PR it is
 * shown with `job` in Assigned to me or To do, so you see why it cannot start again. `me` is the gh login; an issue
 * assigned to it (case does not matter) goes to `mine`, and an empty `me` matches nothing.
 */
/** The Board reads the newest 100 open issues; this says how many it left out (#85). */
export function issuesCutNote(notShown) {
	return notShown > 0 ? `Showing the newest 100 open issues. ${notShown} older ${notShown === 1 ? "issue is" : "issues are"} not shown: start ${notShown === 1 ? "it" : "them"} from GitHub or with crew board --issue <n>.` : "";
}

export function boardColumns(jobs, issues, prs, me = "") {
	const you = me.toLowerCase();
	const isMine = (i) => you !== "" && i.assignees?.some((a) => a.toLowerCase() === you);
	const prFor = new Set(prs.map((p) => p.head));
	// The issue card is hidden while its job runs, so the job card says whether GitHub has the issue assigned to you.
	const progress = jobs
		.filter((j) => j.status !== "done" && j.status !== "cancelled")
		.map((j) => ({ ...j, assignedToMe: !!isMine(issues.find((i) => i.number === jobIssue(j)) ?? {}) }));
	const hidden = new Set([...progress, ...jobs.filter((j) => j.status === "done" && prFor.has(j.branch))].map(jobIssue));
	const open = issues.filter((i) => !hidden.has(i.number)).map((i) => {
		const job = jobs.find((j) => j.status === "done" && !j.proposalUrl && jobIssue(j) === i.number); // an accepted proposal gave its issue back (#137)
		return job ? { ...i, job } : i;
	});
	return {
		mine: open.filter(isMine),
		todo: open.filter((i) => !isMine(i)),
		progress,
		prs: prs.map((p) => {
			const job = jobs.find((j) => j.branch === p.head);
			// A fix job pushes to the PR's branch, so it is a live job for the PR even though its own branch differs.
			const fixing = progress.some((j) => j.pushTo === p.head);
			return { ...p, ...(job ? { job } : {}), fixing };
		}),
	};
}

/** CI in words: colour is never the only signal. */
export function ciChip(ci) {
	if (ci.state === "failing") return { text: `${ci.checks.filter((c) => c.state === "failed").length} failing`, tone: "bad" };
	if (ci.state === "running") return { text: "Checks running", tone: "active" };
	return ci.state === "passing" ? { text: "Checks pass", tone: "good" } : { text: "No checks", tone: "muted" };
}
