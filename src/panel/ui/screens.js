import { actionLabel, actionsFor, boardColumns, canRaiseCap, ciChip, confirmCopy, costPercent, esc, filingFlags, filterLog, findingsHtml, folderName, formatElapsed, groupByFolder, groupJobs, httpsUrl, jobFolder, jobIssue, MAX_COST_CAP_USD, newJobNotice, nextHint, recentFolders, relTime, routeFor, statusChip } from "/render.js";
import { $, api, chip, isSplit, pref, setPref, sheet, short, state, stuckChip, time } from "/core.js";

function confirm(action, job) {
	const accept = action === "accept";
	const c = confirmCopy(action, job, state.prBase);
	sheet(`<h2 id="sheet-title">${esc(c.title)}</h2><p>${esc(c.body)}</p>
		${job.profile === "crew-plain" && (accept || action === "approve" || action === "resume") ? `<p class="bad-text">This job started with no permission gate. Its next steps run the same way.</p>` : ""}
		${action === "reject" ? `<label for="reason">Reason (optional)</label><input id="reason" class="field" maxlength="200">` : ""}
		${action === "resume" && canRaiseCap(job) ? `<label for="cost-cap">New cost cap in dollars (at most ${MAX_COST_CAP_USD})</label><input id="cost-cap" class="field" type="number" inputmode="decimal" min="0" max="${MAX_COST_CAP_USD}" value="${Math.min(MAX_COST_CAP_USD, Math.ceil(job.costTotal) + 5)}">` : ""}
		<div class="row"><button class="btn" data-close ${action === "reject" ? "autofocus" : ""}>Cancel</button><button class="btn ${c.danger ? "danger" : "primary"}" data-do="${accept ? "approve" : action}" data-id="${esc(job.id)}" ${accept ? `data-base="${esc(state.prBase)}"` : ""}>${esc(c.confirm)}</button></div>`);
}

/** The branch choice for a reviewed job. Asked once per visit: each re-render would otherwise go to the network and lose the choice. */
async function prBasePicker(j) {
	if (state.bases?.jobId !== j.id) {
		// The CLI's default, so Accept never depends on this list: `crew approve --base` checks the branch on origin before anything changes.
		state.bases = { jobId: j.id };
		state.prBase = j.prBase ?? "main";
	}
	const fallback = `Accept opens the PR into ${esc(state.prBase)}, and stops without pushing if origin has no such branch. To choose another branch, use the command below.`;
	if (!state.bases.branches) {
		try {
			const { branches } = await api(`/api/jobs/${j.id}/branches`);
			state.bases.branches = branches;
			if (branches.length && !branches.includes(state.prBase)) state.prBase = branches[0];
		} catch (e) {
			if (e.auth) throw e;
			return `<p class="bad-text">${esc(e.message)}. It tries again on refresh. ${fallback}</p>`;
		}
	}
	const { branches } = state.bases;
	if (!branches.length) return `<p class="bad-text">Origin has no other branch to open a PR into. ${fallback}</p>`;
	return `<label for="pr-base">Open the PR into</label>
		<select id="pr-base" class="field">${branches.map((b) => `<option ${b === state.prBase ? "selected" : ""}>${esc(b)}</option>`).join("")}</select>`;
}

function newJobSheet() {
	sheet(`<h2 id="sheet-title">New job</h2>
		<label for="nj-task">What should crew do?</label><textarea id="nj-task" class="field" maxlength="4000">${esc(state.draftTask ?? "")}</textarea>
		<div class="form-2">
			<div><label for="nj-repo">Folder (a repo on this machine)</label>
			<div class="row"><input id="nj-repo" class="field grow" list="repos" value="${esc(pref("lastRepo"))}" autocapitalize="off" autocorrect="off" placeholder="/absolute/path"><button class="btn" type="button" data-pick-folder="nj">Choose folder</button></div>
			<datalist id="repos">${state.config.repos.map((r) => `<option value="${esc(r)}">`).join("")}</datalist></div>
			<div><label for="nj-cap">Cost cap in dollars (optional, at most ${MAX_COST_CAP_USD})</label>
			<input id="nj-cap" class="field" type="number" inputmode="decimal" min="0" max="${MAX_COST_CAP_USD}"></div>
		</div>
		<div class="flag"><div class="row"><input type="checkbox" id="nj-ci" aria-describedby="nj-ci-help"><label for="nj-ci">Run in CI mode (crew run --ci)</label></div>
		<div id="nj-ci-help" class="flag-help">
			<p class="when-off"><b>Off:</b> Crew stops for your approval after the plan and before the push. The push goes through Sphinx.</p>
			<p class="when-on"><b>On:</b> Crew plans, adds a failing test, makes the fix and gets a review. Then it pushes with plain git push (Sphinx does not ask) and opens a draft PR. It asks you first only if the box below is on.</p>
			<p>Crew does not push if the plan or change touches Tier 2 (risky) files, or if the tests do not fail before the fix and pass after it. The repo needs a test command. Crew switches branch in your checkout, so the checkout must have no uncommitted changes.</p>
		</div></div>
		<div id="nj-ci-opts" class="indent" hidden>
			<label for="nj-issue">GitHub issue to work on, in place of the text above (optional)</label>
			<input id="nj-issue" class="field" placeholder="owner/repo#123" autocapitalize="off" autocorrect="off">
			<div class="flag"><div class="row"><input type="checkbox" id="nj-confirm" aria-describedby="nj-confirm-help" checked><label for="nj-confirm">Ask me before the PR</label></div>
			<div id="nj-confirm-help" class="flag-help">
				<p class="when-off"><b>Off:</b> Crew pushes and opens the draft PR without asking.</p>
				<p class="when-on"><b>On:</b> Crew runs every check, then waits. You accept it before it pushes and opens the draft PR.</p>
			</div></div>
			<div class="flag"><div class="row"><input type="checkbox" id="nj-hooks" aria-describedby="nj-hooks-help"><label for="nj-hooks">Run repo hooks on crew's commits</label></div>
			<div id="nj-hooks-help" class="flag-help">
				<p class="when-off"><b>Off:</b> Hooks such as a lint check do not run on these commits. Crew's own test run and the reviewer still do.</p>
				<p class="when-on"><b>On:</b> Hooks run, outside the permission gate. A step can edit a hook. Token variables are removed, but your keyring login still works on this machine.</p>
			</div></div>
		</div>
		<div class="flag"><div class="row"><input type="checkbox" id="nj-issues" aria-describedby="nj-issues-help" checked><label for="nj-issues">File issues automatically</label></div>
		<div id="nj-issues-help" class="flag-help">
			<p class="when-off"><b>Off:</b> Crew only lists them on the job page, and files them when you tap File issues.</p>
			<p class="when-on"><b>On:</b> After the push, crew files the bugs and ideas its steps found outside the task. On by default, but off in CI mode: this is model text, sent with your login.</p>
		</div></div>
		${state.config.allowPlain ? `<div class="flag"><div class="row"><input type="checkbox" id="nj-skip" aria-describedby="nj-skip-help"><label for="nj-skip">Skip permissions (no gate)</label></div>
		<div id="nj-skip-help" class="flag-help">
			<p class="when-off"><b>Off:</b> Agents run on your Pi setup. The permission gate of the northernaut-pi package can block destructive commands, outbound commands, and work on Tier 2 paths or paths outside the project.</p>
			<p class="when-on"><b>On:</b> Agents run on plain Pi with its extensions off, so with no gate and no MCP tools. Nothing checks their commands before they run.</p>
			<p>The job keeps this choice: Approve and Resume run it the same way, so it covers every step. Not for a GitHub issue: other people write that text. Not for a repo with a sandbox: the sandbox needs an extension, so bash would run on the host, and crew refuses the step.</p>
		</div></div>` : ""}
		<div class="sheet-foot"><p id="nj-notice"></p><p id="nj-error" class="bad-text" role="alert"></p>
		<div class="row"><button class="btn" data-close>Cancel</button><button class="btn primary" data-start-job>Start</button></div></div>`, true);
	updateJobNotice();
}

function updateJobNotice() {
	const ci = $("#nj-ci").checked;
	$("#nj-ci-opts").hidden = !ci;
	const n = newJobNotice({ ci, skipPermissions: !!$("#nj-skip")?.checked, confirmPr: $("#nj-confirm").checked, runHooks: $("#nj-hooks").checked, ...filingFlags(ci, $("#nj-issues").checked) });
	const el = $("#nj-notice");
	el.className = n.danger ? "bad-text" : "muted";
	el.innerHTML = esc(n.text);
}

// ---- folder picker: its own dialog over the sheet, so the New job form keeps what you typed ----
function deviceFolders() {
	try {
		const list = JSON.parse(pref("recentFolders") || "[]");
		return Array.isArray(list) ? list.filter((p) => typeof p === "string") : [];
	} catch {
		return [];
	}
}

function rememberFolder(path) {
	setPref("lastRepo", path);
	setPref("recentFolders", JSON.stringify(recentFolders([path], deviceFolders()).slice(0, 8)));
}

const KIND_TAG = { github: `<span class="chip good">GitHub</span>`, git: `<span class="chip">git, no GitHub</span>`, none: "" };

async function browseFolders(path) {
	const body = $("#picker-browse");
	try {
		const r = await api(`/api/folders${path ? `?${new URLSearchParams({ path })}` : ""}`);
		body.innerHTML = `<h3>Browse</h3>
			<div class="pick-row">${r.parent ? `<button class="btn" data-browse="${esc(r.parent)}">Up</button>` : ""}<span class="mono grow">${esc(r.path)}</span></div>
			${r.entries.map((e) => `<div class="pick-row"><button class="link grow" data-browse="${esc(e.path)}">${esc(e.name)}</button>${KIND_TAG[e.kind]}${e.kind === "none" ? "" : `<button class="btn primary" data-pick="${esc(e.path)}">Use</button>`}</div>`).join("") || `<p class="muted">No folders here.</p>`}
			${r.more ? `<p class="muted">This folder has more folders. Type the path to reach them.</p>` : ""}`;
	} catch (e) {
		body.innerHTML = `<p class="bad-text" role="alert">${esc(e.message)}</p>`;
	}
}

/** `target`: "nj" fills the New job field, "board" changes the Board's folder. */
function openPicker(target) {
	state.pickFor = target;
	const recent = recentFolders(deviceFolders(), state.config.repos);
	const root = $("#picker-root");
	root.innerHTML = `<dialog class="sheet picker" aria-labelledby="picker-title"><div class="sheet-body">
		<h2 id="picker-title">Choose folder</h2>
		${recent.length ? `<h3>Recent</h3>${recent.map((p) => `<div class="pick-row"><button class="link grow" data-pick="${esc(p)}"><b>${esc(folderName(p))}</b><span class="mono meta">${esc(p)}</span></button></div>`).join("")}` : ""}
		<div id="picker-browse"><p class="muted">Loading…</p></div>
		<div class="row"><button class="btn" data-picker-close>Close</button></div>
	</div></dialog>`;
	root.firstElementChild.showModal();
	return browseFolders();
}

function closePicker() {
	$("#picker-root dialog")?.close();
	$("#picker-root").innerHTML = "";
}

/** Returns true when the page under the picker must be drawn again. */
function usePickedFolder(path) {
	rememberFolder(path);
	const target = state.pickFor;
	closePicker();
	if (target === "nj") {
		$("#nj-repo").value = path;
		return false;
	}
	state.boardRepo = path;
	setPref("boardRepo", path);
	return true;
}

// ---- screens ----
async function jobList() {
	const { status, q, folder } = state.filters;
	const jobs = await api(`/api/jobs?${new URLSearchParams({ ...(status && { status }), ...(q && { q }) })}`);
	const byFolder = state.jobsView === "folder";
	const folders = [...new Set(jobs.map(jobFolder))];
	const shown = folder && !byFolder ? jobs.filter((j) => jobFolder(j) === folder) : jobs;
	const groups = byFolder ? groupByFolder(shown) : groupJobs(shown);
	const groupHead = (g) => `<h2 class="group-title">${esc(g.title)} <span class="count">${g.jobs.length}</span>${g.path ? ` <span class="mono meta" title="${esc(g.path)}">${esc(g.path)}</span>` : ""}</h2>`;
	const viewBtn = (id, label) => `<button class="seg-btn" data-jobs-view="${id}" aria-pressed="${state.jobsView === id}">${label}</button>`;
	const pill = (path, label) => `<button class="pill" data-folder="${esc(path)}" aria-pressed="${folder === path}" ${path ? `title="${esc(path)}"` : ""}>${esc(label)}</button>`;
	const none = status || q || (folder && !byFolder) ? `<div class="empty"><p>No jobs match these filters.</p><button class="btn" data-clear-filters>Clear filters</button></div>` : `<p class="empty">No jobs yet. Start one with New job.</p>`;
	return `<div class="stack">
		<div class="row toolbar"><select class="field grow" id="f-status" aria-label="Status"><option value="">All statuses</option>${["awaiting_plan_approval", "awaiting_push_approval", "working", "reviewing", "needs_human", "failed", "done", "cancelled"].map((s) => `<option value="${s}" ${status === s ? "selected" : ""}>${esc(statusChip(s).text)}</option>`).join("")}</select>
		<input class="field grow" id="f-q" type="search" placeholder="Search" value="${esc(q)}" aria-label="Search jobs"><button class="fab" data-new-job>+ New job</button></div>
		<div class="row"><div class="seg" role="group" aria-label="Group jobs">${viewBtn("status", "By status")}${viewBtn("folder", "By folder")}</div>
		${!byFolder && folders.length > 1 ? `<div class="pills" role="group" aria-label="Folder">${pill("", "All folders")}${folders.map((p) => pill(p, folderName(p))).join("")}</div>` : ""}</div>
		<div class="stack jobs-list" data-results>${groups.map((g) => `${groupHead(g)}${g.jobs.map(jobCard).join("")}`).join("") || none}</div>
	</div>`;
}

/** One pane on a phone. On a wide screen the list stays beside the job, so you can move through the jobs that wait for you. */
async function jobsScreen() {
	if (!isSplit()) return state.jobId ? jobDetail(state.jobId) : jobList();
	const [list, detail] = await Promise.all([jobList(), state.jobId ? jobDetail(state.jobId) : `<p class="empty">Choose a job from the list.</p>`]);
	return `<div class="split"><div class="split-list" data-scroll="list">${list}</div><div class="split-detail" data-results>${detail}</div></div>`;
}

const jobCard = (j) => `<a class="card tone-${statusChip(j.status).tone}" href="${esc(routeFor({ tab: "jobs", jobId: j.id }))}" ${state.jobId === j.id ? `aria-current="true"` : ""}>
	<div class="row"><span class="chip folder" title="${esc(jobFolder(j))}">${esc(folderName(jobFolder(j)))}</span>${chip(j.status)}${stuckChip(j)}${j.profile === "crew-plain" ? `<span class="chip bad">no gate</span>` : ""}<span class="when" title="${esc(time(j.updatedAt || j.createdAt))}">${esc(relTime(j.updatedAt || j.createdAt))}</span></div>
	<div class="title">${esc(j.task)}</div>
	<div class="meta mono">${esc(jobFolder(j))}</div>
	<div class="meta">${j.issue ? `#${j.issue} · ` : ""}<span class="num">$${j.costTotal.toFixed(2)} of $${j.costCap}</span> · round ${j.round}</div>
	<div class="meta mono">${esc(j.id)}</div></a>`;

const STEP_TONE = { done: "good", failed: "bad", running: "active" };

/** The newest step and any that did not finish start open. Your own choice outlives the refresh that rebuilds the page. */
function stepBlock(j, s, i) {
	const key = `${j.id}:${i}`;
	const open = state.openSteps[key] ?? (i === j.steps.length - 1 || s.status !== "done");
	const head = `<h3>${esc(s.role)} · round ${s.round}</h3> <span class="chip ${STEP_TONE[s.status] ?? ""}">${esc(s.status)}</span>
		<span class="meta">${esc(s.model)} · <span class="num">$${s.cost.toFixed(3)}</span> · ${esc(time(s.startedAt))}${s.status === "running" ? ` · ${formatElapsed(Date.now() - new Date(s.startedAt))}` : ""}${s.blocked?.length ? ` · <b class="bad-text">${s.blocked.length} blocked</b>` : ""}</span>`;
	if (!s.output && !s.error) return `<div class="entry ${esc(s.status)}">${head}</div>`;
	return `<details class="entry ${esc(s.status)}" data-step="${esc(key)}" ${open ? "open" : ""}><summary>${head}</summary><pre data-scroll="step-${i}">${esc(s.output || s.error)}</pre></details>`;
}

async function jobDetail(id) {
	const j = await api(`/api/jobs/${id}`);
	const picker = j.status === "awaiting_push_approval" ? await prBasePicker(j) : "";
	const hint = nextHint(j, state.prBase);
	const acts = actionsFor(j);
	const isMain = (a) => a === "approve" || a === "accept" || a === "resume";
	const tone = statusChip(j.status).tone;
	const nextStep = `${hint.text ? `<p>${esc(hint.text)}</p>` : ""}
		${picker}
		${hint.command ? `<div class="cmd"><code>${esc(hint.command)}</code><button class="btn" data-copy="${esc(hint.command)}">Copy</button></div>` : ""}
		${j.status === "pushing" && j.liveRun ? `<button class="btn primary" data-run="${esc(j.liveRun)}">Open the push output</button>` : ""}`;
	return `<article class="stack job">
		<button class="btn" data-back>← Jobs</button>
		<div class="row">${chip(j.status)}${stuckChip(j)}${j.verdict ? `<span class="chip">${esc(j.verdict)}</span>` : ""}${j.profile === "crew-plain" ? `<span class="chip bad">no gate</span>` : ""}</div>
		<h2 id="job-title" class="job-title" tabindex="-1">${esc(j.task)}</h2>
		${nextStep.trim() ? `<section class="next ${tone === "attention" || tone === "bad" ? tone : ""}" aria-label="Next step">${nextStep}</section>` : ""}
		<dl class="facts"><dt>Folder</dt><dd>${esc(jobFolder(j))}</dd>${j.baseRepo && j.repo !== j.baseRepo ? `<dt>Worktree</dt><dd>${esc(j.repo)}</dd>` : ""}<dt>Branch</dt><dd class="mono">${esc(j.branch)}</dd><dt>Job</dt><dd class="mono">${esc(j.id)}</dd>${j.prBase ? `<dt>PR into</dt><dd class="mono">${esc(j.prBase)}</dd>` : ""}</dl>
		${j.note ? `<p>${esc(j.note)}</p>` : ""}
		${/^https:\/\//.test(j.prUrl ?? "") ? `<p><a href="${esc(j.prUrl)}" rel="noopener noreferrer">Open the pull request</a></p>` : ""}
		<div><div class="row"><span class="muted grow">Cost</span><span class="muted num">$${j.costTotal.toFixed(2)} of $${j.costCap}</span></div><div class="bar" role="progressbar" aria-label="Cost so far" aria-valuenow="${costPercent(j)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${costPercent(j)}%"></span></div></div>
		${findingsHtml(j)}
		${j.ci?.proposal ? `<h2>Proposal</h2><pre>${esc(j.ci.proposal)}</pre>` : ""}
		<h2>Steps</h2>
		${j.steps.length ? j.steps.map((s, i) => stepBlock(j, s, i)).reverse().join("") : `<p class="muted">No steps yet.</p>`}
		${acts.length ? `<div class="action-bar">${[...acts.filter(isMain), ...acts.filter((a) => !isMain(a))].map((a) => `<button class="btn ${isMain(a) ? "primary" : a === "reject" ? "danger" : ""}" data-confirm="${a}" data-id="${esc(j.id)}">${esc(actionLabel(a, j))}</button>`).join("")}</div>` : ""}
	</article>`;
}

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
		${p.blockers.length ? `<div class="meta">${esc(p.blockers.join("; "))}</div>` : ""}</div>`;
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

function logEntry(e, opened) {
	const key = `log:${e.jobId}:${e.role}:${e.round}`;
	const head = `<h3>${esc(e.role)} · round ${e.round}</h3> <span class="chip ${STEP_TONE[e.status] ?? ""}">${esc(e.status)}</span>
		<span class="meta"><a href="${esc(routeFor({ tab: "jobs", jobId: e.jobId }))}" class="mono">${esc(e.jobId)}</a> · ${esc(short(e.repo))} · ${esc(time(e.ts))}</span>`;
	if (!e.text) return `<div class="entry ${esc(e.status)}">${head}</div>`;
	return `<details class="entry ${esc(e.status)}" data-step="${esc(key)}" ${state.openSteps[key] ?? opened ? "open" : ""}><summary>${head}</summary><pre>${esc(e.text.slice(0, 4000))}</pre></details>`;
}

async function logsScreen() {
	const f = state.logFilters;
	const p = new URLSearchParams({ limit: "300", ...(f.role && { role: f.role }), ...(f.jobId && { jobId: f.jobId }), ...(f.repo && { repo: f.repo }) });
	const [entries, running, runs] = await Promise.all([api(`/api/log?${p}`), api("/api/running"), api("/api/runs")]);
	const shown = filterLog(entries, { q: f.q }).reverse();
	return `<div class="stack">
		<div class="row"><select id="l-role" class="field grow" aria-label="Agent"><option value="">All agents</option>${["planner", "reproducer", "worker", "reviewer", "coach"].map((r) => `<option ${f.role === r ? "selected" : ""}>${r}</option>`).join("")}</select>
		<input id="l-q" class="field grow" type="search" placeholder="Search text" value="${esc(f.q)}" aria-label="Search logs">
		<input id="l-job" class="field grow" placeholder="Job id" value="${esc(f.jobId)}" aria-label="Job id" autocapitalize="off"><input id="l-repo" class="field grow" placeholder="Repo path" value="${esc(f.repo)}" aria-label="Repo" autocapitalize="off"></div>
		<div class="columns" data-results>
			<div class="stack">
				${running.length ? `<h2>Running now</h2>${running.map((r) => `<div class="entry running"><h3>${esc(r.role)} · round ${r.round}</h3><span class="meta"><a href="${esc(routeFor({ tab: "jobs", jobId: r.jobId }))}" class="mono">${esc(r.jobId)}</a> · ${formatElapsed(r.elapsedMs)}</span></div>`).join("")}` : ""}
				<h2>Steps</h2>
				${shown.length ? shown.map((e) => logEntry(e, Boolean(f.q))).join("") : `<p class="empty">No log entries match.</p>`}
			</div>
			<div class="stack">
				<h2>Panel runs</h2>
				${runs.slice(0, 15).map((r) => `<button class="card" data-run="${esc(r.id)}"><div class="row"><span class="chip ${r.endedAt ? (r.exitCode === 0 ? "good" : "bad") : "active"}">${r.endedAt ? (r.exitCode === 0 ? "ok" : `exit ${r.exitCode ?? "?"}`) : "running"}</span><b>${esc(r.action)}${r.argv?.includes("--ci") ? " --ci" : ""}</b><span class="muted">${esc(r.profile)}</span><span class="when" title="${esc(time(r.startedAt))}">${esc(relTime(r.startedAt))}</span></div>${r.jobId ? `<div class="meta mono">${esc(r.jobId)}</div>` : ""}</button>`).join("") || `<p class="muted">None yet.</p>`}
			</div>
		</div>
	</div>`;
}

async function improveScreen() {
	const [runs, jobs] = await Promise.all([api("/api/improve"), api("/api/jobs?status=done")]);
	return `<div class="columns">
		<div class="stack">
			<div><label for="i-job">Learn from a finished job</label>
			<select id="i-job" class="field">${jobs.map((j) => `<option value="${esc(j.id)}" ${state.improveJob === j.id ? "selected" : ""}>${esc(j.id)} · ${esc(j.task.slice(0, 40))}</option>`).join("") || `<option value="">No finished jobs</option>`}</select></div>
			<button class="btn primary" data-improve ${jobs.length ? "" : "disabled"}>Start improve</button>
			<p class="muted">It tries skill edits and keeps winners on a local branch in northernaut-pi. Costs money (capped).</p>
		</div>
		<div class="stack" data-results>
			<h2>Runs</h2>
			${runs.length ? runs.map((r) => `<div class="card plain"><div class="row">${chip(r.status)}<b>${esc(r.id)}</b></div>
				<div class="meta">${esc(r.note ?? "")}${r.costTotal !== undefined ? ` · $${Number(r.costTotal).toFixed(2)}` : ""}</div>
				${(r.arms ?? []).map((a) => `<p class="muted">${esc(a.label)}: ${esc(a.why)}${a.edit !== undefined && (r.winners ?? []).includes(a.edit) ? " ★ wins" : ""}</p>`).join("")}
				${r.branch ? `<div class="cmd"><code>${esc(r.branch)}</code><button class="btn" data-copy="${esc(r.branch)}">Copy</button></div>` : ""}</div>`).join("") : `<p class="empty">No improve runs yet.</p>`}
		</div>
	</div>`;
}

async function systemScreen() {
	const s = await api("/api/system");
	return `<div class="stack"><h2 style="margin-top:0">Connections</h2>
		<div class="grid">${s.checks.map((c) => `<div class="card plain"><div><span class="dot ${c.status}" aria-hidden="true"></span><b>${esc(c.name)}</b> <span class="muted">${esc(c.status)}</span></div><div class="meta">${esc(c.detail)}</div>${c.hint ? `<p class="muted">Fix: ${esc(c.hint)}</p>` : ""}</div>`).join("")}</div>
		<h2>northernaut-pi</h2>
		<p class="muted">Branch: ${esc(s.branches.current ?? "unknown")}</p>
		${s.branches.improve.length ? `<p>Waiting for review:</p>${s.branches.improve.map((b) => `<div class="cmd"><code>${esc(b)}</code></div>`).join("")}` : `<p class="muted">No improve/* branches.</p>`}
		<h2>Skills (${s.skills.length})</h2>
		<div class="grid">${s.skills.map((k) => `<div class="card plain"><b>${esc(k.name)}</b><div class="meta">${esc(k.description)}</div></div>`).join("") || `<p class="muted">Not found.</p>`}</div>
		<h2>Pi sessions</h2>
		<div class="grid">${s.sessions.slice(0, 20).map((x) => `<div class="card plain">${esc(x.name)}<div class="meta">${esc(time(x.modifiedAt))} · ${Math.round(x.bytes / 1024)} KB</div></div>`).join("") || `<p class="muted">None.</p>`}</div>
	</div>`;
}

const SCREENS = { jobs: jobsScreen, board: boardScreen, logs: logsScreen, improve: improveScreen, system: systemScreen };

export { browseFolders, closePicker, confirm, issueSheet, startIssueSheet, newJobSheet, openPicker, rememberFolder, SCREENS, updateJobNotice, usePickedFolder };
