import { parkedLine } from "/asks.js";
import { capLabel } from "/budget.js";
import { boardColumns, ciChip, esc, folderName, httpsUrl, issuesCutNote, jobIssue, routeFor, statusChip } from "/render.js";
import { agentMarkdown, taskParts } from "/markdown.js";
import { $, api, changedSwitch, chip, closeSheet, sheet, state, stuckChip } from "/core.js";
import { seenFor } from "/list.js";
import "/board-labels.js";
import { filterBar, isFiltering, issueMatches, jobMatches, prMatches } from "/board-filter.js";
import { pickModeSelect } from "/pick-mode.js";
import { listIssueChip, listJobChip, listStatusButton } from "/list-runs.js";
import { phaseRows, pickSkipsRow, syncPhaseRows } from "/phase.js";

const safeLink = (u, text) => (httpsUrl(u) ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>` : esc(text));

const GITHUB_MARK = `<svg class="repo-mark" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>`;
const FOLDER_MARK = `<svg class="repo-mark line" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`;

/** Titles read as text, not as a wall of links. The title opens the full text in a sheet, so a long one can be cut here. */
const cardTitle = (attr, n, title) => `<button class="link bcard-title" ${attr}="${n}"><span class="bcard-num">#${n}</span> ${esc(title)}</button>`;

/** Logins that are not the viewer. Case does not matter. */
const othersThan = (assignees, me) => assignees.filter((a) => a.toLowerCase() !== (me ?? "").toLowerCase());

/** A PR has no Assigned to me column, so its card names you too. */
const assigneeChips = (assignees, me) => { const others = othersThan(assignees, me); return `${others.length < assignees.length ? `<span class="chip good">Assigned to you</span>` : ""}${others.length ? `<span class="chip">Assigned to ${esc(others.join(", "))}</span>` : ""}`; };

function issueCard(i, me, lists) {
	const listed = listIssueChip(lists, i.number);
	const others = othersThan(i.assignees, me);
	const blocked = [...(i.blockers.length ? [`Blocked by ${i.blockers.map((n) => `#${n}`).join(", ")}`] : []), ...(i.heldFor ? [`Waits for a PR from branch ${i.heldFor} to merge`] : []), ...(i.waitsForMaintainer ? ["Waits for a maintainer: the author has no write access, so crew starts it only with a crew:ready label added after its last edit"] : [])].join(". "); // #330: crew's hold in the issue text
	const start = i.job || blocked ? "" : `<button class="btn small" data-start-issue="${i.number}">Start job</button>`;
	return `<article class="card plain bcard">${cardTitle("data-issue", i.number, i.title)}
		${others.length || listed ? `<div class="row">${listed}${others.length ? `<span class="chip attention">Assigned to ${esc(others.join(", "))}</span>` : ""}</div>` : ""}
		${blocked ? `<div class="meta bad-text">${esc(blocked)}</div>` : ""}
		${i.job ? `<div class="meta">Job <a class="mono" href="${esc(routeFor({ tab: "jobs", jobId: i.job.id }))}">${esc(i.job.id)}</a> is done, with no open PR.</div>` : ""}
		${i.labels.length || start ? `<div class="bcard-foot"><div class="row">${i.labels.map((l) => `<span class="chip">${esc(l)}</span>`).join("")}</div>${start}</div>` : ""}</article>`;
}

const boardJobCard = (j) => `<a class="card bcard tone-${statusChip(j.status).tone}" href="${esc(routeFor({ tab: "jobs", jobId: j.id }))}">
	<div class="row">${chip(j.status)}${stuckChip(j)}${listJobChip(j)}${j.assignedToMe ? `<span class="chip good">Assigned to you</span>` : ""}</div>
	<div class="title">${esc(taskParts(j.task).title)}</div>
	<div class="meta">${jobIssue(j) ? `#${jobIssue(j)} · ` : ""}<span class="num">$${j.costTotal.toFixed(2)} of ${esc(capLabel(j.costCap))}</span> · round ${j.round}</div>${parkedLine(j) ? `<div class="meta mono">${esc(parkedLine(j))}</div>` : ""}</a>`;

function prCard(p, me) {
	const c = ciChip(p.ci);
	return `<article class="card plain bcard tone-${esc(c.tone)}">${cardTitle("data-pr", p.number, p.title)}
		<div class="row"><span class="chip ${c.tone}">${esc(c.text)}</span>${p.draft ? `<span class="chip attention">Draft</span>` : ""}${p.fork ? `<span class="chip attention">Fork</span>` : ""}${p.job ? `<a class="chip active" href="${esc(routeFor({ tab: "jobs", jobId: p.job.id }))}">Crew</a>` : ""}${p.review === "APPROVED" ? `<span class="chip good">Approved</span>` : p.review === "CHANGES_REQUESTED" ? `<span class="chip bad">Changes asked</span>` : ""}${assigneeChips(p.assignees, me)}</div>
		<div class="meta">${esc(p.author)} · ${esc(p.head)} into ${esc(p.base)}</div>
		${p.blockers.length ? `<div class="meta">${esc(p.blockers.join("; "))}</div>` : ""}
		<div class="bcard-do">${p.draft ? `<button class="btn small" data-pr-ready="${p.number}">Mark ready</button>` : ""}${fixButtons(p)}<button class="btn small ${p.blockers.length ? "" : "primary"}" data-accept="${p.number}" ${p.blockers.length ? "disabled" : ""}>Accept</button></div></article>`;
}

/** Fix checks for failing CI, Fix review for changes asked (#132), Fix conflicts for a conflict or a branch behind its base (#94); one fix job per PR at a time, and never on a fork. */
function fixButtons(p) {
	const checks = p.ci.state === "failing", review = p.review === "CHANGES_REQUESTED", conflicts = p.conflicted === true;
	if (p.fork || !(checks || review || conflicts)) return "";
	if (p.fixing) return `<span class="chip active">Fixing</span>`;
	return `${checks ? `<button class="btn small" data-fix-pr="${p.number}">Fix checks</button>` : ""}${review ? `<button class="btn small" data-fix-review="${p.number}">Fix review</button>` : ""}${conflicts ? `<button class="btn small" data-fix-conflicts="${p.number}">Fix conflicts</button>` : ""}`;
}

const CHECK_TONE = { passed: "good", failed: "bad", running: "active" };

function prSheet(p) {
	sheet(`<h2 id="sheet-title">#${p.number} ${esc(p.title)}</h2>
		<p class="meta">${esc(p.author)} · ${esc(p.head)} into ${esc(p.base)}</p>
		${p.blockers.length ? `<p class="bad-text">Cannot merge now: ${esc(p.blockers.join("; "))}.</p>` : ""}
		<h3>Checks</h3>
		${p.ci.checks.map((c) => `<div class="pick-row"><span class="chip ${CHECK_TONE[c.state]}">${esc(c.state)}</span><span class="grow">${safeLink(c.url, c.name)}</span></div>`).join("") || `<p class="muted">No checks ran on this PR.</p>`}
		<div class="row"><button class="btn" data-close>Close</button>${safeLink(p.url, "Open on GitHub")}</div>`);
}

function fixSheet(p) {
	const failed = p.ci.checks.filter((c) => c.state === "failed");
	sheet(`<h2 id="sheet-title">Fix the checks of #${p.number}?</h2><p>${esc(p.title)}</p>
		<p>Crew starts a job on <span class="mono">${esc(p.head)}</span> with the failing checks and their log. It always asks you to approve the plan and the push. A push updates this PR, and its checks run again.</p>
		<p class="meta">Failing: ${esc(failed.map((c) => c.name).join(", "))}</p>
		${p.author ? `<p class="warn">This PR is by <b>${esc(p.author)}</b>: the push adds commits to their branch.</p>` : ""}
		<div class="row"><button class="btn" data-close>Cancel</button><button class="btn primary" data-do-fix-pr="${p.number}" data-sha="${esc(p.sha)}">Start job</button></div>`);
}

function fixReviewSheet(p) {
	sheet(`<h2 id="sheet-title">Fix the review of #${p.number}?</h2><p>${esc(p.title)}</p>
		<p>Crew starts a job on <span class="mono">${esc(p.head)}</span> with the open review comments from people with write access to the repo. It always asks you to approve the plan and the push. After the push, crew replies on each thread with what changed; the reviewer resolves it.</p>
		${p.author ? `<p class="warn">This PR is by <b>${esc(p.author)}</b>: the push adds commits to their branch.</p>` : ""}
		<div class="row"><button class="btn" data-close>Cancel</button><button class="btn primary" data-do-fix-review="${p.number}" data-sha="${esc(p.sha)}">Start job</button></div>`);
}

function fixConflictsSheet(p) {
	sheet(`<h2 id="sheet-title">Fix the conflicts of #${p.number}?</h2><p>${esc(p.title)}</p>
		<p>Crew starts a job on <span class="mono">${esc(p.head)}</span>. It merges <b>${esc(p.base)}</b> into it, and a worker resolves the conflicts. Crew tells the worker to keep what both sides meant, and stops for you when a file keeps only one side. The reviewer reads the resolution. It always asks you to approve the plan and the push. A push adds a merge commit to this PR, and its checks run again.</p>
		<p class="meta">${esc(p.blockers.join("; "))}</p>
		${p.author ? `<p class="warn">This PR is by <b>${esc(p.author)}</b>: the push adds commits to their branch.</p>` : ""}
		<div class="row"><button class="btn" data-close autofocus>Cancel</button><button class="btn primary" data-do-fix-conflicts="${p.number}" data-sha="${esc(p.sha)}">Start job</button></div>`);
}

/** `repo`: the folder of the PR, which the Merge button sends (the Board and a job thread both open this sheet). `method`: the one chosen before. */
function acceptSheet(p, methods, repo, method = "") {
	sheet(`<h2 id="sheet-title">Merge #${p.number}?</h2><p>${esc(p.title)}</p>
		<p>This merges <span class="mono">${esc(p.head)}</span> into <b>${esc(p.base)}</b> and deletes the branch. Crew merges only this commit: <span class="mono">${esc(p.sha.slice(0, 7))}</span>.</p>
		<p class="meta">By ${esc(p.author)}</p>
		${p.ci.state === "none" ? `<p class="bad-text">No checks ran on this PR, so nothing has checked this code.</p>` : ""}
		${p.fork ? `<p class="bad-text">This PR comes from a fork: someone outside this repo wrote it.</p>` : ""}
		<label for="merge-method">Merge method</label>
		<select id="merge-method" class="field">${methods.map((m) => `<option ${m === method ? "selected" : ""}>${esc(m)}</option>`).join("")}</select>
		<div class="row"><button class="btn" data-close autofocus>Cancel</button><button class="btn danger" data-do-merge="${p.number}" data-sha="${esc(p.sha)}" data-repo="${esc(repo)}">Merge</button></div>`);
}

/** The head stays put and only the body scrolls. `data-scroll` keeps your place through a refresh; the id keeps the keyboard focus. */
const boardColumn = (key, title, cards, empty, note = "") => `<section class="board-col" aria-labelledby="col-${key}-title">
	<h2 id="col-${key}-title" class="board-col-head">${esc(title)} <span class="count">${cards.length}</span></h2>
	<div id="col-${key}" class="board-col-body" data-scroll="col-${key}" tabindex="0" aria-labelledby="col-${key}-title">${note ? `<p class="meta">${esc(note)}</p>` : ""}${cards.join("") || `<p class="muted board-col-empty">${esc(empty)}</p>`}</div>
</section>`;

function issueSheet(i) {
	sheet(`<h2 id="sheet-title">#${i.number} ${esc(i.title)}</h2>
		${i.body ? `<div class="doc md">${agentMarkdown(i.body)}</div>` : `<p class="muted">No text.</p>`}
		<div class="row"><button class="btn" data-close>Close</button>${httpsUrl(i.url) ? safeLink(i.url, "Open on GitHub") : ""}</div>`);
}

function startIssueSheet(i) {
	const others = othersThan(i.assignees, state.boardData?.viewer);
	// An issue you wrote starts the switches from Settings (ADR 0042). An issue by someone else starts them off: its text is not yours.
	const mine = !!i.author && i.author.toLowerCase() === (state.boardData?.viewer ?? "").toLowerCase();
	const on = { plan: mine && !!state.config.skips?.plan, push: mine && !!state.config.skips?.push, noPlanner: mine && !!state.config.phase?.plan, noReviewer: mine && !!state.config.phase?.review };
	const active = state.boardActive ?? 0;
	const alone = i.labels.includes("risk:tier2");
	const warn = [
		...(alone ? ["This issue is labelled risk:tier2, so a board pass would run it alone."] : []),
		...(active ? [`${active} other job${active === 1 ? " is" : "s are"} active in this folder.`] : []),
		...(others.length ? [`Already assigned to ${others.join(", ")}.`] : []),
	];
	sheet(`<h2 id="sheet-title">Start a job for #${i.number}?</h2><p>${esc(i.title)}</p>
		<p>Crew works in its own worktree and assigns the issue to you. It asks you to approve the plan and the push, unless you turn a switch on below.</p>
		${warn.map((w) => `<p class="bad-text">${esc(w)}</p>`).join("")}
		<h3 id="si-skip-title">For this job only</h3>
		<div class="group" role="group" aria-labelledby="si-skip-title">
			<div class="setting"><div class="grow"><label for="si-skip-plan">Skip plan approval</label>
				<p class="when-off" id="si-skip-plan-off">Crew stops for you after the plan, before any work.</p>
				<p class="when-on warn" id="si-skip-plan-on">Work starts as soon as the plan is written. No person reads it first: the issue's text, shown below, is the whole task.</p></div>
				<input type="checkbox" role="switch" id="si-skip-plan" class="switch" aria-describedby="si-skip-plan-off si-skip-plan-on si-skip-note si-text-note"${on.plan ? " checked" : ""}></div>
			<div class="setting"><div class="grow"><label for="si-skip-push">Skip push approval</label>
				<p class="when-off" id="si-skip-push-off">Crew stops for you after the review, before the push.</p>
				<p class="when-on warn" id="si-skip-push-on">Crew pushes and opens the PR when the review says APPROVE. It still stops for you when the change touches CI, package or other protected files. It merges only with Merge my PRs on in Settings.</p></div>
				<input type="checkbox" role="switch" id="si-skip-push" class="switch" aria-describedby="si-skip-push-off si-skip-push-on si-skip-note si-text-note"${on.push ? " checked" : ""}></div>
		</div>
		<div class="group" role="group" aria-label="Skip steps for this job only">${phaseRows("si", { plan: on.noPlanner, review: on.noReviewer }, { also: " si-skip-note si-text-note", disabled: !!state.config.pickSkips })}</div>
		<p class="muted" id="si-skip-note">For an issue you wrote, the switches start as in Settings. For an issue by someone else they start off. Auto-pick, Fix checks and Fix review always ask.</p>
		${pickSkipsRow("si", !!state.config.pickSkips, { note: " It applies to an issue you wrote only." })}
		<div class="setting"><label for="si-pick-mode" class="grow">Pick for</label>${pickModeSelect("si-pick-mode", "", { withDefault: true, defaultMode: state.config.pickMode })}</div>
		<section class="si-text" id="si-text" aria-labelledby="si-text-title"${on.plan || on.push || on.noPlanner || on.noReviewer ? "" : " hidden"}><h3 id="si-text-title">The text crew works from</h3>
			<p class="muted" id="si-text-note">With a switch on, this text is the whole task, as you see it now. Crew refuses to start if the issue changed on GitHub since this page loaded it.</p>
			${i.body ? `<div class="doc md">${agentMarkdown(i.body)}</div>` : `<p class="muted">No text.</p>`}</section>
		<div class="row"><button class="btn" data-close autofocus>Cancel</button><button class="btn primary" data-do-issue="${i.number}">Start job</button></div>`);
}

document.addEventListener("change", (ev) => ev.target.id === "si-pick-skips" && syncPhaseRows("si", ev.target.checked)); // ADR 0046: the picker decides, so the two switches are off limits

/**
 * The Start job request, with the sheet's switches read before the sheet closes: they apply to this one job (#123). With a skip
 * it sends when the page loaded the issue (`seen`), so crew works from the text shown here, or refuses.
 */
function takeStartIssue(n) {
	const picking = $("#si-pick-skips")?.checked; // ADR 0046: Let the AI decide pins no phase
	const skips = { ...($("#si-skip-plan")?.checked && { skipPlanApproval: true }), ...($("#si-skip-push")?.checked && { skipPushApproval: true }), ...(!picking && $("#si-skip-planner")?.checked && { skipPlan: true }), ...(!picking && $("#si-skip-reviewer")?.checked && { skipReview: true }) };
	const pickSkips = $("#si-pick-skips") && changedSwitch("si-pick-skips", "pickSkips"); // ADR 0046: no seen for it either; a job on an issue you wrote only
	const pickMode = $("#si-pick-mode")?.value; // #381: no seen for it, it is no skip
	const req = { action: "board", profile: "crew", repo: state.boardData?.repo, issueNumber: n, ...skips, ...(Object.keys(skips).length && { seen: seenFor([n]) }), ...pickSkips, ...(pickMode && { pickMode }) };
	closeSheet();
	return req;
}

/** Asks the server each time it opens: the board lock and the worktrees do not belong to one folder. */
async function autoPickSheet() {
	const repo = state.boardRepo ?? "";
	// The lock is per folder (#61): another folder's pass does not make this one busy.
	const [b, runs] = await Promise.all([api(`/api/board${repo ? `?${new URLSearchParams({ repo, lockOnly: "1" })}` : ""}`), api("/api/runs")]);
	const last = runs.find((r) => r.action === "board");
	const lastLog = last ? (await api(`/api/runs/${last.id}`)).log || "(no output)" : null;
	sheet(`<h2 id="sheet-title">Auto-pick and worktrees</h2>
		<p class="muted">${b.lock.locked ? (repo ? "A board pass is running in this folder." : "A board pass is running.") : "Board is free."} Starts the issues that are ready, up to the number below. Dry run shows what would start.</p>
		${repo ? "" : `<p class="bad-text">Choose a folder first.</p>`}
		<div class="row row-end"><div><label for="b-max">Jobs at once</label><select id="b-max" class="field">${[1, 2, 3, 4].map((n) => `<option ${n === (state.boardMax ?? 2) ? "selected" : ""}>${n}</option>`).join("")}</select></div>
			<div><label for="b-pick-mode">Pick for</label>${pickModeSelect("b-pick-mode", "", { withDefault: true, defaultMode: state.config.pickMode })}</div>
		<button class="btn grow" data-board="dry" ${repo ? "" : "disabled"}>Dry run</button><button class="btn primary grow" data-board="start" ${repo ? "" : "disabled"}>Start</button></div>
		${last ? `<h3>Last board output</h3><pre>${esc(lastLog)}</pre>` : ""}
		<h3>Worktrees</h3>
		${b.worktrees.length ? b.worktrees.map((w) => `<div class="card plain">${esc(w.name)}<div class="meta">${w.jobId ? esc(w.jobId) : "no job"}</div></div>`).join("") : `<p class="muted">None.</p>`}
		<div class="row"><button class="btn" data-close>Close</button></div>`);
}

async function boardScreen() {
	const repo = state.boardRepo ?? "";
	const fresh = state.boardFresh;
	state.boardFresh = false;
	const b = await api(`/api/board${repo ? `?${new URLSearchParams({ repo, ...(fresh && { fresh: "1" }) })}` : ""}`);
	const gh = b.github;
	// The folder goes with the cards: an action on a card must name the repo whose cards are on screen (#78).
	state.boardData = gh && !gh.error ? { ...gh, repo } : null;
	const cols = state.boardData ? boardColumns(b.jobs, gh.issues, gh.prs, gh.viewer) : null;
	state.boardActive = cols?.progress.length ?? 0;
	state.boardOpen = cols ? [...cols.todo, ...cols.mine].filter((i) => !i.job) : []; // what a list run can take (#96)
	state.boardLists = b.lists;
	state.boardJobs = b.jobs; // the status button's sheet shows the runs of this drawing
	if (!repo) {
		return `<div class="board"><div class="empty"><p>Choose a folder to see its issues and pull requests.</p><button class="btn primary" data-pick-folder="board">Choose folder</button></div></div>`;
	}
	const f = state.boardFilter;
	const todo = cols?.todo.filter((i) => issueMatches(i, f)) ?? [], mine = cols?.mine.filter((i) => issueMatches(i, f)) ?? [];
	const none = (what) => (isFiltering(f) ? "Nothing matches the filters." : `No ${what}.`);
	const main = gh?.error ? `<div class="empty"><p class="bad-text" role="alert">${esc(gh.error)}</p><p class="muted">If gh is not logged in, run <code>gh auth login</code> on this machine.</p></div>`
		: `${filterBar(gh.issues, f, todo.length + mine.length, cols.todo.length + cols.mine.length)}<div class="kanban" data-scroll="kanban" data-results>
			${boardColumn("todo", "To do", todo.map((i) => issueCard(i, gh.viewer, b.lists)), none("open issues to start"), issuesCutNote(gh.issuesNotShown))}
			${boardColumn("mine", "Assigned to me", mine.map((i) => issueCard(i, gh.viewer, b.lists)), none("open issues are assigned to you"), issuesCutNote(gh.issuesNotShown))}
			${boardColumn("progress", "In progress", cols.progress.filter((j) => jobMatches(j, taskParts(j.task).title, gh.issues.find((i) => i.number === jobIssue(j)), f)).map(boardJobCard), none("job is running here"))}
			${boardColumn("prs", "Pull requests", cols.prs.filter((p) => prMatches(p, f)).map((p) => prCard(p, gh.viewer)), none("open pull requests"))}</div>`;
	const onGithub = state.boardData !== null;
	const cut = onGithub ? gh.slug.lastIndexOf("/") : -1;
	const label = onGithub ? gh.slug : folderName(repo);
	return `<div class="board">
		<div class="board-head">
			<button class="repo-switch" data-pick-folder="board" aria-label="Change folder. Now ${esc(label)}" title="${esc(repo)}">
				${onGithub ? GITHUB_MARK : FOLDER_MARK}
				${onGithub ? `<span class="repo-owner">${esc(gh.slug.slice(0, cut))} /</span>` : ""}
				<span class="repo-name">${esc(onGithub ? gh.slug.slice(cut + 1) : label)}</span>
				<svg class="repo-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>
			</button>
			${onGithub && httpsUrl(gh.url) ? `<a class="btn small icon" href="${esc(gh.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${esc(gh.slug)} on GitHub" title="Open on GitHub"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 16 17 7M9 7h8v8"/></svg></a>` : ""}
			<button class="btn small" data-board-auto title="Start the issues that are ready, up to a number you choose">Auto-pick</button>
			${onGithub ? `<button class="btn small" data-list-new title="Pick issues in your order: crew solves and merges them one after another">Run a list</button>` : ""}
			<button class="btn small" data-board-refresh>Refresh</button>
			${listStatusButton(b.lists)}
		</div>
		${main}
	</div>`;
}

/** The issue's text shows once a switch is on: it is then the whole task (#123). */
document.addEventListener("change", (ev) => {
	if (["si-skip-plan", "si-skip-push", "si-skip-planner", "si-skip-reviewer"].includes(ev.target.id)) $("#si-text").hidden = !["plan", "push", "planner", "reviewer"].some((k) => $(`#si-skip-${k}`).checked);
});

export { acceptSheet, autoPickSheet, boardScreen, fixConflictsSheet, fixReviewSheet, fixSheet, issueSheet, prSheet, startIssueSheet, takeStartIssue };
