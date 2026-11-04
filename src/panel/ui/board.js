import { boardColumns, ciChip, esc, httpsUrl, jobIssue, routeFor, statusChip } from "/render.js";
import { api, chip, sheet, state, stuckChip } from "/core.js";

const safeLink = (u, text) => (httpsUrl(u) ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>` : esc(text));

function issueCard(i) {
	const blocked = i.blockers.length ? `Blocked by ${i.blockers.map((n) => `#${n}`).join(", ")}` : "";
	return `<div class="card plain"><button class="link" data-issue="${i.number}"><b>#${i.number} ${esc(i.title)}</b></button>
		${i.labels.length ? `<div class="row">${i.labels.map((l) => `<span class="chip">${esc(l)}</span>`).join("")}</div>` : ""}
		${i.assignees.length ? `<div class="meta">Assigned to ${esc(i.assignees.join(", "))}</div>` : ""}
		${blocked ? `<div class="meta bad-text">${esc(blocked)}</div>` : ""}
		${i.job ? `<div class="meta">Job <a class="mono" href="${esc(routeFor({ tab: "jobs", jobId: i.job.id }))}">${esc(i.job.id)}</a> is done, with no open PR.</div>` : ""}
		${i.job || blocked ? "" : `<div class="row"><button class="btn primary" data-start-issue="${i.number}">Start job</button></div>`}</div>`;
}

const boardJobCard = (j) => `<a class="card tone-${statusChip(j.status).tone}" href="${esc(routeFor({ tab: "jobs", jobId: j.id }))}">
	<div class="row">${chip(j.status)}${stuckChip(j)}</div>
	<div class="title">${esc(j.task)}</div>
	<div class="meta">${jobIssue(j) ? `#${jobIssue(j)} · ` : ""}<span class="num">$${j.costTotal.toFixed(2)} of $${j.costCap}</span> · round ${j.round}</div></a>`;

function prCard(p) {
	const c = ciChip(p.ci);
	return `<div class="card plain"><button class="link" data-pr="${p.number}"><b>#${p.number} ${esc(p.title)}</b></button>
		<div class="row"><span class="chip ${c.tone}">${esc(c.text)}</span>${p.draft ? `<span class="chip attention">Draft</span>` : ""}${p.fork ? `<span class="chip attention">Fork</span>` : ""}${p.job ? `<a class="chip active" href="${esc(routeFor({ tab: "jobs", jobId: p.job.id }))}">Crew</a>` : ""}${p.review === "APPROVED" ? `<span class="chip good">Approved</span>` : p.review === "CHANGES_REQUESTED" ? `<span class="chip bad">Changes asked</span>` : ""}</div>
		<div class="meta">${esc(p.author)} · ${esc(p.head)} into ${esc(p.base)}</div>
		${p.blockers.length ? `<div class="meta">${esc(p.blockers.join("; "))}</div>` : ""}
		<div class="row">${p.draft ? `<button class="btn" data-pr-ready="${p.number}">Mark ready</button>` : ""}<button class="btn primary" data-accept="${p.number}" ${p.blockers.length ? "disabled" : ""}>Accept</button></div></div>`;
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

function acceptSheet(p, methods) {
	sheet(`<h2 id="sheet-title">Merge #${p.number}?</h2><p>${esc(p.title)}</p>
		<p>This merges <span class="mono">${esc(p.head)}</span> into <b>${esc(p.base)}</b> and deletes the branch. Sphinx does not ask about a merge. Crew merges only this commit: <span class="mono">${esc(p.sha.slice(0, 7))}</span>.</p>
		<p class="meta">By ${esc(p.author)}</p>
		${p.ci.state === "none" ? `<p class="bad-text">No checks ran on this PR, so nothing has checked this code.</p>` : ""}
		${p.fork ? `<p class="bad-text">This PR comes from a fork: someone outside this repo wrote it.</p>` : ""}
		<label for="merge-method">Merge method</label>
		<select id="merge-method" class="field">${methods.map((m) => `<option>${esc(m)}</option>`).join("")}</select>
		<div class="row"><button class="btn" data-close autofocus>Cancel</button><button class="btn danger" data-do-merge="${p.number}" data-sha="${esc(p.sha)}">Merge</button></div>`);
}

const boardColumn = (title, cards, empty) => `<section class="board-col" aria-label="${esc(title)}"><h2 class="group-title">${esc(title)} <span class="count">${cards.length}</span></h2>${cards.join("") || `<p class="muted">${esc(empty)}</p>`}</section>`;

function issueSheet(i) {
	sheet(`<h2 id="sheet-title">#${i.number} ${esc(i.title)}</h2>
		<pre class="issue-body">${esc(i.body || "(no text)")}</pre>
		<div class="row"><button class="btn" data-close>Close</button>${httpsUrl(i.url) ? safeLink(i.url, "Open on GitHub") : ""}</div>`);
}

function startIssueSheet(i) {
	const active = state.boardActive ?? 0;
	const safe = i.labels.includes("parallel-safe") && !i.labels.includes("risk:tier2");
	const warn = [
		...(!safe ? ["This issue is not labelled parallel-safe, so a board pass would run it alone."] : []),
		...(active ? [`${active} other job${active === 1 ? " is" : "s are"} active in this folder.`] : []),
		...(i.assignees.length ? [`Already assigned to ${i.assignees.join(", ")}.`] : []),
	];
	sheet(`<h2 id="sheet-title">Start a job for #${i.number}?</h2><p>${esc(i.title)}</p>
		<p>Crew works in its own worktree and assigns the issue to you. It stops for you to approve the plan and the push.</p>
		${warn.map((w) => `<p class="bad-text">${esc(w)}</p>`).join("")}
		<div class="row"><button class="btn" data-close>Cancel</button><button class="btn primary" data-do-issue="${i.number}">Start job</button></div>`);
}

async function boardScreen() {
	const repo = state.boardRepo ?? "";
	const fresh = state.boardFresh;
	state.boardFresh = false;
	const [b, runs] = await Promise.all([api(`/api/board${repo ? `?${new URLSearchParams({ repo, ...(fresh && { fresh: "1" }) })}` : ""}`), api("/api/runs")]);
	const last = runs.find((r) => r.action === "board");
	const lastLog = last ? (await api(`/api/runs/${last.id}`)).log || "(no output)" : null;
	const gh = b.github;
	state.boardData = gh && !gh.error ? gh : null;
	const cols = state.boardData ? boardColumns(b.jobs, gh.issues, gh.prs) : null;
	state.boardActive = cols?.progress.length ?? 0;
	const main = !repo ? `<p class="empty">Choose a folder to see its issues and pull requests.</p>`
		: gh?.error ? `<div class="empty"><p class="bad-text" role="alert">${esc(gh.error)}</p><p class="muted">If gh is not logged in, run <code>gh auth login</code> on this machine.</p></div>`
		: `<p class="meta">${safeLink(gh.url, gh.slug)}</p><div class="kanban">
			${boardColumn("To do", cols.todo.map(issueCard), "No open issues to start.")}
			${boardColumn("In progress", cols.progress.map(boardJobCard), "No job is running here.")}
			${boardColumn("Pull requests", cols.prs.map(prCard), "No open pull requests.")}</div>`;
	return `<div class="stack">
		<div><label for="b-repo">Folder</label>
		<div class="row"><input id="b-repo" class="field grow" list="repos" value="${esc(repo)}" autocapitalize="off" autocorrect="off" placeholder="/absolute/path"><button class="btn" data-pick-folder="board">Choose folder</button><button class="btn" data-board-refresh>Refresh</button></div>
		<datalist id="repos">${state.config.repos.map((r) => `<option value="${esc(r)}">`).join("")}</datalist></div>
		<div data-results>${main}</div>
		<details class="entry" data-step="board:auto" ${state.openSteps["board:auto"] ? "open" : ""}><summary><h3>Auto-pick and worktrees</h3></summary>
			<div class="row row-end"><div><label for="b-max">Jobs at once</label><select id="b-max" class="field">${[1, 2, 3, 4].map((n) => `<option ${n === (state.boardMax ?? 2) ? "selected" : ""}>${n}</option>`).join("")}</select></div>
			<button class="btn grow" data-board="dry">Dry run</button><button class="btn primary grow" data-board="start">Start</button></div>
			<div class="stack" data-results><p class="muted">${b.lock.locked ? "A board pass is running." : "Board is free."} Starts the issues that are ready, up to the number above. Dry run shows what would start.</p>
			${last ? `<h3>Last board output</h3><pre>${esc(lastLog)}</pre>` : ""}
			<h3>Worktrees</h3>
			${b.worktrees.length ? b.worktrees.map((w) => `<div class="card plain">${esc(w.name)}<div class="meta">${w.jobId ? esc(w.jobId) : "no job"}</div></div>`).join("") : `<p class="muted">None.</p>`}</div>
		</details>
	</div>`;
}

export { acceptSheet, boardScreen, issueSheet, prSheet, startIssueSheet };
