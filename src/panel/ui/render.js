// Pure helpers shared by the browser UI and the tests. No DOM access here.

/** What the human should do next with a job in this status (same meaning as the CLI's NEXT table). */
export function nextAction(status) {
	switch (status) {
		case "awaiting_plan_approval":
		case "awaiting_push_approval":
		case "needs_human":
			return "approve";
		case "failed":
			return "resume";
		case "over_budget":
			return "reject";
		case "planning":
		case "reproducing":
		case "working":
		case "reviewing":
		case "pushing":
			return "watch";
		default:
			return "none";
	}
}

const LABELS = {
	awaiting_plan_approval: ["Plan ready", "attention"],
	awaiting_push_approval: ["Review ready", "attention"],
	needs_human: ["Needs you", "attention"],
	failed: ["Failed", "bad"],
	over_budget: ["Over budget", "bad"],
	cancelled: ["Cancelled", "muted"],
	done: ["Done", "good"],
	ready: ["Hand-off ready", "good"],
	proposal: ["Proposal", "muted"],
};

/**
 * A path from a job file, ready to paste into any shell, or undefined. Only plain path characters: a quote, `$`, `;` or a
 * backtick would run in the shell it is pasted into. Spaces get double quotes, which bash, cmd and PowerShell all read.
 */
export function pathArg(p) {
	if (typeof p !== "string" || !p || !/^[\w@%+=:,./\\ -]+$/.test(p)) return undefined;
	return p.includes(" ") ? `"${p}"` : p;
}

/** Every job status, in the order a job moves through them (the panel's status filter, #52). A test keeps it equal to JobStatus. */
export const STATUSES = ["planning", "awaiting_plan_approval", "reproducing", "working", "reviewing", "awaiting_push_approval", "pushing", "needs_human", "over_budget", "failed", "proposal", "ready", "done", "cancelled"];

/** A job improve can learn from: the same rule as isFinished in src/improve/jobs.ts, which the browser cannot import (#57). */
export const improvable = (job) => (job.status === "done" || job.status === "awaiting_push_approval") && job.verdict === "APPROVE";

/** Text and colour class for a status chip. Colour is never the only signal: the text always says it. */
export function statusChip(status) {
	return LABELS[status] ? { text: LABELS[status][0], tone: LABELS[status][1] } : { text: status.replaceAll("_", " "), tone: "active" };
}

/** A running status with no live panel run: the process died, or a terminal runs it (the panel cannot see terminals). */
export const stalled = (job) => nextAction(job.status) === "watch" && !job.liveRun && !job.runner;

/** Same limit as config.ts, which the browser cannot import; a test keeps them equal. */
export const MAX_COST_CAP_USD = 50;

/** Crew refuses a new cap for a CI job, and for an older job that never saved where to continue. */
export const canRaiseCap = (job) => job.status === "over_budget" && !job.ci && !!job.resumeFrom;
/** The job went over its own cap and a person can raise it: the panel asks. Not a job that crew's spending cap for all jobs stopped under its own cap. */
export const asksNewCap = (job) => canRaiseCap(job) && (job.costTotal > job.costCap || /^over budget/.test(job.note ?? ""));

/** Why a job failed in crew's words: its note, else the error of its last step: an older round may have recovered (#228: a card said "no error text" while the step had it). */
export const stopText = (job) => job.note ?? job.steps?.at(-1)?.error ?? "no error text";

const PROVIDER_DOWN = /connection error|network|econn|etimedout|enotfound|fetch failed|timed? ?out|overloaded|rate.?limit|\b5\d\d\b/i;

/**
 * Why a failed or needs-you job stopped, and what to do, from what the job saved. Plain sentences, no jargon.
 * `null` when the job is in another status or nothing saved says why.
 */
export function explainStop(job) {
	if (job.status !== "failed" && job.status !== "needs_human") return null;
	const steps = job.steps ?? [];
	const last = steps.at(-1);
	const points = [];
	const todo = [];
	if (job.status === "failed") {
		const where = last ? `${last.role} step, round ${last.round}` : "setup";
		const note = stopText(job);
		if (PROVIDER_DOWN.test(note)) {
			points.push(`The ${where} stopped because the model provider did not answer (${note}). This is a network or provider problem. It says nothing about your code.`);
			todo.push("Check your connection, then Resume.");
		} else {
			points.push(`The ${where} failed: ${note}`);
			todo.push("Read the error, fix the cause, then Resume.");
		}
		if (job.resumeFrom) todo.push(`Resume continues from the ${job.resumeFrom} step.`);
	}
	const gated = steps.findLast((s) => s.role === "worker" && s.blocked?.length);
	if (gated) {
		const n = gated.blocked.length;
		const shown = gated.blocked.slice(0, 3).map((c) => `"${c}"${gated.refusalRules && Object.hasOwn(gated.refusalRules, c) ? ` (rule: ${gated.refusalRules[c]})` : ""}`).join(", ");
		points.push(`The permission gate stopped the worker (round ${gated.round}) from running ${n} command${n === 1 ? "" : "s"}: ${shown}${n > 3 ? ` and ${n - 3} more` : ""}. Nobody can answer the gate during a run, so it denies what needs a person: an edit to a Tier 2 path, or a command outside the allowed list. The worker's report says what it could not finish.`);
		todo.push(`Do the blocked work by hand in ${job.repo}, or reject this job and start a new one.`);
	}
	if (job.tested && job.tested.exitCode !== 0) {
		const n = /(\d+) fail/.exec(job.tested.output ?? "")?.[1];
		const count = n ? `${n} test${n === "1" ? "" : "s"} failed` : "The test command failed";
		points.push(job.testsBefore ? `${count} on the last commit. The suite already failed before this job started (exit code ${job.testsBefore}), so crew did not hold the job for it.` : `${count} on the last commit.`);
	}
	return points.length ? { points, todo } : null;
}

/** Next-step sentence; for the push step also the same action as a terminal command, for when the panel cannot be used. */
export function nextHint(job, base) {
	if (job.status === "awaiting_push_approval") {
		const text = job.ci ? "Every check passed. Check the review, choose a branch, then accept: crew pushes with plain git push and opens a draft PR." : "Check the review, choose a branch, then accept: crew pushes the branch and opens a PR.";
		return { text, command: `crew approve ${job.id}${base ? ` --base ${base}` : ""}` };
	}
	if (stalled(job)) {
		if (!job.steps?.length) return { text: "Crew stopped before the first step, so this job never started. The run output in Logs says why. Reject it, fix the cause and start a new job." };
		return { text: `No panel run is working on this job. If a terminal is running it, wait. If not, resume it or reject it.` };
	}
	if (job.status === "pushing") return { text: "Pushing." };
	// The panel has no publish button: a hand-off is pushed from a machine with a GitHub token (#51).
	if (job.status === "ready") {
		const text = "The fix is written as a hand-off. On a machine with a GitHub token, crew publish pushes it and opens the draft PR.";
		const [dir, repo] = [pathArg(job.ci?.handoff), pathArg(job.baseRepo ?? job.repo)];
		return dir && repo ? { text, command: `crew publish --handoff ${dir} --repo ${repo}` } : { text };
	}
	if (job.status === "proposal") return { text: job.issue !== undefined && !job.ci ? `Tier 2: crew wrote no code. Read the proposal below. Accept proposal posts it as a comment on issue #${job.issue} under your name and ends the job; then a person makes the change. Reject drops it. Either way, Auto-pick does not start this issue again: start it by hand on the Board.` : "Tier 2: crew wrote no code. Read the proposal below. Only a board job's proposal can be posted on its issue: copy this one by hand, and a person makes the change." }; // #137
	const a = nextAction(job.status);
	// The base branch conflicts with the job branch (#131): same test as afterSyncStop in src/base-sync.ts.
	if (job.status === "needs_human" && job.syncMerge?.files?.length && job.syncMerge.round === undefined) return { text: `${job.syncMerge.base} moved and conflicts with this branch. Approve to let a worker resolve the conflicts, then the reviewer checks it. Or merge origin/${job.syncMerge.base} into the branch yourself, resolve, commit, and approve: crew reviews your merge. Or reject.` };
	if (a === "approve") return { text: job.status === "needs_human" ? "Approve to send the last review to the worker, or fix it by hand first and approve to review your change. Or reject." : "Read the plan, then approve or reject." };
	if (a === "resume") return { text: "Fix the cause, then resume." };
	if (a === "reject") return { text: canRaiseCap(job) && (job.costCap === "unlimited" || job.costTotal <= job.costCap) ?"Crew's spending cap for all jobs stopped this job (see the note). Raise that cap in Settings or wait for its next window, then Resume. Or reject it." : canRaiseCap(job) ? "This job reached its cost cap. Continue with a higher cap, or reject it." : "This job reached its cost cap and cannot continue. Reject it and start a new one." };
	if (a === "watch") return { text: "Running. This page updates when it moves on." };
	return { text: "" };
}

/** Same list as DELETABLE in src/store.ts, and the same rule as its givesBack, which the browser cannot import; a test keeps them equal. */
export const DELETABLE = ["done", "cancelled", "proposal", "ready", "failed", "over_budget"];
export const givesBack = (job) => job.status === "cancelled" || !!job.proposalUrl;

/** Which action buttons to show. "accept" is `crew approve` of a reviewed branch: it pushes and opens the PR. */
export function actionsFor(job) {
	const a = [];
	if ((job.status === "awaiting_plan_approval" || (job.status === "needs_human" && !job.autoMerge?.revert) || (job.status === "proposal" && job.issue !== undefined && !job.ci))) a.push("approve"); // a board proposal: Accept proposal (#137); a reverted merge: Reject only (#189)
	if (job.status === "awaiting_push_approval") a.push("accept");
	// A job another crew process runs can be rejected: crew stops that process first (#55).
	if (stalled(job) || job.runner || ["awaiting_plan_approval", "awaiting_push_approval", "needs_human", "over_budget", "failed"].includes(job.status) || (job.status === "proposal" && job.issue !== undefined)) a.push("reject"); // a board proposal holds its issue: reject frees it
	// No steps: setup failed (a dirty checkout, say), so the job's branch may not exist and a resume would plan on whatever is checked out.
	if (job.status === "failed" || canRaiseCap(job) || (stalled(job) && job.steps?.length)) a.push("resume");
	// Not while it runs: crew refuses, because two processes would be saving the job.
	if (nextAction(job.status) !== "watch" && pendingFindings(job).length) a.push("issues");
	// Same rule as holdsIssue in src/store.ts: a job that still holds a board issue is rejected first, never deleted (#79).
	if (DELETABLE.includes(job.status) && !((job.issue !== undefined || job.ci?.issue) && !givesBack(job))) a.push("delete");
	return a;
}

export const pendingFindings = (job) => (job.findings ?? []).filter((f) => !f.issueUrl);

export const actionLabel = (a, job) => {
	if (a === "accept") return "Accept and create PR";
	if (a === "approve" && job.status === "proposal") return "Accept proposal";
	if (a === "issues") return `File issues (${pendingFindings(job).length})`;
	return a[0].toUpperCase() + a.slice(1);
};

/** Words for the confirm sheet shown before accept, approve or reject. */
export function confirmCopy(action, job, base = "") {
	if (action === "issues") {
		const n = pendingFindings(job).length;
		return { title: `File ${n} issue${n === 1 ? "" : "s"} on GitHub?`, body: "Crew looks for an issue with the same title first, adds the bug or enhancement label, and removes the secrets and emails it can recognize. A model wrote this text, so read it first. At most 10 go in one pass.", confirm: "File issues", danger: false };
	}
	if (action === "accept" && job.ci) {
		base ||= job.prBase ?? "main";
		const warning = job.prBase && base !== job.prBase ? ` This job started from ${job.prBase}, so the PR into ${base} can also show commits crew never reviewed, or conflicts.` : "";
		return { title: "Accept and create the PR?", body: `Pushes ${job.branch} with plain git push and opens a draft PR into ${base}.${warning}`, confirm: "Push and open PR", danger: false };
	}
	if (action === "accept") {
		// Only a PR into the branch the job started from shows exactly what was reviewed (#41).
		const from = job.prBase ?? "the repo's default branch";
		const into = base || from;
		const warning = !base || base === job.prBase ? "" : job.prBase ? ` This job started from ${from}, so the PR into ${base} can also show commits crew never reviewed, or conflicts.` : ` This job started from ${from}: if that is not ${base}, the PR can also show commits crew never reviewed, or conflicts.`;
		const url = job.pushUrlWas ? ` Origin's push URL changed since crew last pushed from this folder: it was ${job.pushUrlWas}, now ${job.pushUrl}.` : "";
		return { title: "Accept and create the PR?", body: `Pushes ${job.branch} and opens a PR into ${into}.${warning}${url}`, confirm: "Push and open PR", danger: !!url };
	}
	if (action === "reject") return { title: "Reject this job?", body: `${job.id} will be cancelled. This cannot be undone.`, confirm: "Reject", danger: true };
	if (action === "delete") return { title: "Delete this job?", body: `${job.id} and its step logs are removed from the panel, and its worktree if it has one. Its branch stays. This cannot be undone.`, confirm: "Delete", danger: true };
	if (action === "approve" && job.status === "proposal") return { title: "Post this proposal on the issue?", body: `Crew posts the proposal below as a comment on issue #${job.issue}, under your name (your gh login). It hides tokens and breaks mentions, but a model wrote this text: read it first. The job is then done, and crew removes the assignment it made. Auto-pick does not start this issue again; Start job on the Board does.`, confirm: "Post under my name", danger: false };
	if (action === "approve") return { title: "Approve this job?", body: job.status === "awaiting_plan_approval" ? "The worker starts on the plan now." : "If you changed the code, the reviewer looks at it. If not, the worker gets the last review.", confirm: "Approve", danger: false };
	if (job.status === "over_budget") return { title: asksNewCap(job) || job.costTotal > job.costCap ? "Continue with a higher cap?" : "Resume this job?", body: `It has spent $${job.costTotal.toFixed(2)} and continues from where it stopped, up to the new cap, if crew's spending cap for all jobs allows it.`, confirm: "Resume", danger: false };
	return { title: "Resume this job?", body: job.status === "failed" ?"It continues from the failed step." : "It continues from the last saved step. Crew refuses if another process still runs this job.", confirm: "Resume", danger: false };
}

/** Which approvals a settings object or a job skips. A file from before the two skips has `autoApprove`: it skipped both. */
export const skipsOf = (o) => ({ plan: o.skipPlanApproval ?? o.autoApprove === true, push: o.skipPushApproval ?? o.autoApprove === true });

/** The flag of the File issues box. A local job files unless told not to; a CI job files only if told to. */
export function filingFlags(ci, on) {
	if (ci) return on ? { fileIssues: true } : {};
	return on ? { fileIssues: true } : { noIssues: true };
}

/** Warning text under the New job form. Red (danger) when a box removes a safety step. A flag left out is off. @param {{ ci?: boolean, skipPermissions?: boolean, confirmPr?: boolean, runHooks?: boolean, noIssues?: boolean, fileIssues?: boolean, skipPlanApproval?: boolean, skipPushApproval?: boolean, skipMergeApproval?: boolean }} flags */
export function newJobNotice({ ci, skipPermissions, confirmPr, runHooks, noIssues, fileIssues, skipPlanApproval, skipPushApproval, skipMergeApproval, skipPlan }) {
	const parts = [];
	if (!ci && skipPlanApproval) parts.push("Plan approval skipped: no person reads the plan before the work begins.");
	if (!ci && skipPushApproval) parts.push("Push approval skipped: when the review says APPROVE, crew pushes and opens a PR with no person. A review that says NEEDS HUMAN, a review with no verdict, a moved branch and the cost cap still stop it.");
	if (!ci && skipMergeApproval) parts.push("Merge approval skipped: when every check passed and the review approved the pushed commit, crew merges the PR with no person. A Tier 2 change, a CI change, a cost over the cap, a new commit on the PR and the crew:hold label still stop it. It does not go with Check for duplicates: crew refuses the run while that is on in Settings.");
	if (ci && confirmPr) parts.push("CI mode runs every step and check, then asks you before it pushes with plain git push and opens a draft PR. Your checkout must have no uncommitted changes.");
	else if (ci) parts.push("CI mode runs the whole job with no approvals: it pushes the branch with plain git push and opens a draft PR. Your checkout must have no uncommitted changes.");
	if (ci && runHooks) parts.push("Repo hooks run on crew's commits, outside the permission gate, and a step can edit a hook. Token variables are removed, but your keyring login still works on this machine.");
	if (skipPermissions) parts.push("Skip permissions: agents run with no permission gate (plain Pi).");
	const filing = noIssues ? " Crew files no issues by itself: use File issues in the thread." : fileIssues ? ` ${ci ? "After the push" : "When the job stops"}, crew files what its steps found, with your login. This is model text.` : "";
	// Local jobs need a clean checkout too: untracked files count, and the job is cancelled at once (#83).
	if (!ci) parts.unshift("The folder must have no uncommitted changes, untracked files included, or the job is cancelled at its start.");
	if (parts.length === 1 && !ci) return { text: `${parts[0]}${skipPlan ? "" : " It plans first, then waits for your approval."} ${filing.trim()}`.trim(), danger: false };
	return { text: `${parts.join(" ")}${filing}`, danger: true };
}

/** Discovered issues for the thread's details. All model text, except the url gh printed; only an https url becomes a link. */
export function findingsHtml(job) {
	const status = (f) => {
		if (!f.issueUrl) return `<span class="${f.error ? "bad-text" : "muted"}">${esc(f.error ? `Not filed: ${f.error}` : "Not filed")}</span>`;
		return /^https:\/\//.test(f.issueUrl) ? `<a href="${esc(f.issueUrl)}" target="_blank" rel="noopener noreferrer">${f.duplicate ? "Already exists" : "Filed"}</a>` : esc(f.issueUrl);
	};
	const rows = (job.findings ?? []).map((f) => `<div class="card plain"><div class="row"><span class="chip">${esc(f.kind)}</span><b>${esc(f.title)}</b></div>
		<div class="meta">${esc(f.where)}</div><p>${esc(f.impact)}</p><p class="muted">Fix: ${esc(f.fix)}</p><p>${status(f)}</p></div>`);
	const problems = (job.findingProblems ?? []).map((p) => `<p class="bad-text">Could not use: ${esc(p)}</p>`);
	return rows.length || problems.length ? `<h2>Discovered issues</h2>${rows.join("")}${problems.join("")}` : "";
}

/** Filter log entries in the browser. Empty filter values match everything. */
export function filterLog(entries, f = {}) {
	const q = f.q ? f.q.toLowerCase() : "";
	return entries.filter((e) => (!f.role || e.role === f.role) && (!f.jobId || e.jobId === f.jobId) && (!f.repo || e.repo === f.repo) && (!q || e.text.toLowerCase().includes(q)));
}

/** Cost as a 0-100 bar width, never over 100. */
export function costPercent(job) {
	return typeof job.costCap === "number" && job.costCap > 0 ? Math.min(100, Math.round((job.costTotal / job.costCap) * 100)) : 0;
}

export function formatElapsed(ms) {
	const s = Math.max(0, Math.round(ms / 1000));
	if (s < 60) return `${s}s`;
	if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
	return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** The server's `next` says a person must act. An archived job (a failed one you cleared, fix round 1 of #228) never does: it stays out of Needs you and the count. */
export const isWaiting = (j) => !j.archived && (j.next === "approve" || j.next === "resume" || j.next === "reject");

/** The folder a job works for: a Board job runs in a worktree, but it belongs to the checkout it came from. */
export const jobFolder = (job) => job.baseRepo ?? job.repo;

export const folderName = (path) => String(path ?? "").split(/[\\/]/).filter(Boolean).at(-1) ?? "";

/** One group per folder, jobs that wait for you first. Grouped by the full path: two folders can share a name. */
export function groupByFolder(jobs) {
	const groups = new Map();
	for (const j of jobs) {
		const path = jobFolder(j);
		if (!groups.has(path)) groups.set(path, { title: folderName(path), path, jobs: [] });
		groups.get(path).jobs.push(j);
	}
	return [...groups.values()].map((g) => ({ ...g, jobs: [...g.jobs.filter(isWaiting), ...g.jobs.filter((j) => !isWaiting(j))] }));
}

/** Folders to offer: those chosen on this device, then those of past jobs. */
export const recentFolders = (device, past) => [...new Set([...device, ...past])];

/** A path as you would say it: `~/p/app`. A path outside the root stays whole. */
export const tildePath = (path, root) => (path === root ? "~" : path.startsWith(root) && /[\\/]/.test(path[root.length]) ? `~${path.slice(root.length)}` : path);

/** One link per level from the root down to `path`. Each keeps the slashes the server sent. */
export function folderCrumbs(path, root) {
	const crumbs = [{ name: "~", path: root }];
	let end = root.length;
	for (const name of path.slice(root.length).split(/[\\/]/).filter(Boolean)) {
		end = path.indexOf(name, end) + name.length;
		crumbs.push({ name, path: path.slice(0, end) });
	}
	return crumbs;
}

/** The box in the picker takes a path as well as a filter. Returns the absolute path, or null for a filter. */
export function typedPath(text, root) {
	if (/^~([\\/]|$)/.test(text)) return root + text.slice(1);
	return /^([\\/]|[A-Za-z]:[\\/])/.test(text) ? text : null;
}

/** Case does not matter. `of` picks the text to search in. */
export const matchFolders = (items, text, of = (x) => x) => items.filter((x) => of(x).toLowerCase().includes(text.toLowerCase()));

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

/** A link from GitHub's text is used only if it is https. */
export const httpsUrl = (u) => (typeof u === "string" && u.startsWith("https://") ? u : undefined);

/** An age for a list. Past a week the date reads better. */
export function relTime(t, now = Date.now()) {
	const at = new Date(t ?? NaN);
	if (Number.isNaN(at.getTime())) return "";
	const m = Math.floor((now - at.getTime()) / 60_000);
	if (m < 1) return "just now";
	if (m < 60) return `${m}m ago`;
	if (m < 1440) return `${Math.floor(m / 60)}h ago`;
	if (m < 10_080) return `${Math.floor(m / 1440)}d ago`;
	return at.toLocaleDateString([], { month: "short", day: "numeric" });
}

const TABS = ["jobs", "board", "logs", "improve", "system", "settings", "chat"];

/** The screen an address names: untrusted, and a job id goes into an API path. A Settings section is checked by settings.js. #tools and #more (old Tools) open Settings, which holds the tools (#318). */
export function parseRoute(hash) {
	const h = String(hash ?? "").replace(/^#/, "");
	const job = /^job\/([\w-]+)$/.exec(h);
	if (job) return { tab: "jobs", jobId: job[1] };
	const settings = /^settings(?:\/([a-z0-9-]+))?$/.exec(h);
	if (settings) return { tab: "settings", jobId: null, section: settings[1] ?? "" };
	return h === "more" || h === "tools" ? { tab: "settings", jobId: null, section: "" } : { tab: TABS.includes(h) ? h : "jobs", jobId: null };
}

export const routeFor = ({ tab, jobId }) => (jobId ? `#job/${jobId}` : `#${tab}`);

/** Escape text before it goes into innerHTML. Job text and model output are untrusted. */
export function esc(s) {
	return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** The handbook's chapters (docs/handbook), in reading order. A test keeps this list equal to the folder. */
export const CHAPTERS = [
	{ slug: "README", title: "Start here" },
	{ slug: "getting-started", title: "Getting started" },
	{ slug: "how-it-works", title: "How crew works" },
	{ slug: "cli", title: "CLI reference" },
	{ slug: "configuration", title: "Configuration" },
	{ slug: "budget", title: "Budget and cost cap" },
	{ slug: "board", title: "GitHub board" },
	{ slug: "ci-mode", title: "CI mode" },
	{ slug: "issues", title: "Issues a job finds" },
	{ slug: "improve", title: "crew improve" },
	{ slug: "panel", title: "Control panel" },
	{ slug: "panel-api", title: "Panel HTTP API" },
	{ slug: "security", title: "Security" },
	{ slug: "troubleshooting", title: "Troubleshooting" },
	{ slug: "code-reference", title: "Code reference" },
	{ slug: "glossary", title: "Glossary" },
];

/** Run output as safe HTML with http(s) links tappable. */
export function linkify(text) {
	// split() with a capture group: odd parts are the links. A link never ends in sentence punctuation.
	return String(text ?? "").split(/(https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]])/).map((part, i) => (i % 2 ? `<a href="${esc(part)}" target="_blank" rel="noopener noreferrer">${esc(part)}</a>` : esc(part))).join("");
}
