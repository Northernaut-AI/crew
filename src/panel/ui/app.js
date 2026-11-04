import { actionLabel, actionsFor, canRaiseCap, confirmCopy, costPercent, esc, filterLog, filingFlags, findingsHtml, formatElapsed, groupJobs, isWaiting, linkify, MAX_COST_CAP_USD, newJobNotice, nextHint, parseRoute, relTime, routeFor, stalled, statusChip } from "/render.js";

const $ = (s, r = document) => r.querySelector(s);
const view = $("#view");
const state = { tab: "jobs", profile: localStorage.getItem("crew.profile") || "crew", jobId: null, filters: { status: "", q: "" }, logFilters: { role: "", jobId: "", repo: "", q: "" }, config: { repos: [] }, offline: false, openSteps: {} };

// ---- token: arrives once in the URL fragment (never sent to the server), then lives in localStorage ----
const frag = new URLSearchParams(location.hash.slice(1));
if (frag.get("token")) {
	localStorage.setItem("crew.token", frag.get("token"));
	history.replaceState(null, "", location.pathname);
}
Object.assign(state, parseRoute(location.hash));
const token = () => localStorage.getItem("crew.token") || "";

async function api(path, body) {
	const res = await fetch(path, {
		method: body ? "POST" : "GET",
		headers: { "x-panel-token": token(), ...(body ? { "content-type": "application/json" } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	});
	const data = await res.json().catch(() => ({}));
	if (res.status === 401) throw Object.assign(new Error("Token missing or wrong. Open the link printed by `crew panel`."), { auth: true });
	if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
	return data;
}

function banner(text, bad = false) {
	const b = $("#banner");
	b.hidden = !text;
	b.textContent = text || "";
	b.className = bad ? "banner bad" : "banner";
}

let toastTimer;
function notify(text, bad = false) {
	const t = $("#toast");
	$("#toast-text").textContent = text;
	t.classList.toggle("bad", bad);
	t.setAttribute("role", bad ? "alert" : "status");
	t.hidden = false;
	clearTimeout(toastTimer);
	// An error stays until you dismiss it: you may be looking away.
	if (!bad) toastTimer = setTimeout(() => (t.hidden = true), 6000);
}

function setProfileUi() {
	for (const b of document.querySelectorAll("[data-profile]")) b.setAttribute("aria-pressed", String(b.dataset.profile === state.profile));
	banner(state.profile === "crew-plain" ? "crew-plain: plain Pi, NO permission gate. Agents can run commands without the checks." : state.offline ? "Offline: showing the last data." : "", state.profile === "crew-plain");
}

const chip = (status) => {
	const c = statusChip(status);
	return `<span class="chip ${c.tone}">${esc(c.text)}</span>`;
};
const stuckChip = (j) => (stalled(j) ? `<span class="chip attention">Stuck?</span>` : "");
const short = (p) => String(p ?? "").split(/[\\/]/).filter(Boolean).slice(-2).join("/");
const time = (t) => (t ? new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const isSplit = () => matchMedia("(min-width: 1100px)").matches;

// ---- actions and the confirm sheet ----
function sheet(html, wide = false) {
	const root = $("#sheet-root");
	root.innerHTML = `<dialog class="sheet${wide ? " wide" : ""}" data-close aria-labelledby="sheet-title"><div class="sheet-body">${html}</div></dialog>`;
	root.firstElementChild.showModal();
	// Chrome's own choice would be the scrolling body of the sheet, which is no use to anyone.
	(root.querySelector("[autofocus]") ?? root.querySelector("button, textarea, input, select"))?.focus();
}
function closeSheet() {
	// close() first: it gives the focus back to the button that opened the sheet.
	$("#sheet-root dialog")?.close();
	$("#sheet-root").innerHTML = "";
}

async function perform(req, onError = (message) => notify(message, true)) {
	try {
		const { run } = await api("/api/actions", { profile: state.profile, ...req });
		notify(`Started ${run.action}${run.jobId ? ` for ${run.jobId}` : ""}.`);
		return run;
	} catch (e) {
		onError(e.message);
		return null;
	}
}

function confirm(action, job) {
	const accept = action === "accept";
	const c = confirmCopy(action, job, state.prBase);
	sheet(`<h2 id="sheet-title">${esc(c.title)}</h2><p>${esc(c.body)}</p>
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
			<div><label for="nj-repo">Repo (absolute path)</label>
			<input id="nj-repo" class="field" list="repos" value="${esc(state.config.repos[0] ?? "")}" autocapitalize="off" autocorrect="off">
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
		<div class="flag"><div class="row"><input type="checkbox" id="nj-skip" aria-describedby="nj-skip-help" ${state.profile === "crew-plain" ? "checked" : ""}><label for="nj-skip">Skip permissions (no gate)</label></div>
		<div id="nj-skip-help" class="flag-help">
			<p class="when-off"><b>Off:</b> Agents run on northernaut-pi. Its permission gate can block destructive commands, outbound commands, and work on Tier 2 paths or paths outside the project.</p>
			<p class="when-on"><b>On:</b> Agents run on plain Pi, with no gate. Nothing checks their commands before they run.</p>
			<p>This box applies to this start only. Without CI mode, it covers only the planning step: Approve and Resume later use the switch in the header. With CI mode, it covers every step.</p>
		</div></div>
		<div class="sheet-foot"><p id="nj-notice"></p><p id="nj-error" class="bad-text" role="alert"></p>
		<div class="row"><button class="btn" data-close>Cancel</button><button class="btn primary" data-start-job>Start</button></div></div>`, true);
	updateJobNotice();
}

function updateJobNotice() {
	const ci = $("#nj-ci").checked;
	$("#nj-ci-opts").hidden = !ci;
	const n = newJobNotice({ ci, skipPermissions: $("#nj-skip").checked, confirmPr: $("#nj-confirm").checked, runHooks: $("#nj-hooks").checked, ...filingFlags(ci, $("#nj-issues").checked) });
	const el = $("#nj-notice");
	el.className = n.danger ? "bad-text" : "muted";
	el.innerHTML = esc(n.text);
}

// ---- screens ----
async function jobList() {
	const { status, q } = state.filters;
	const jobs = await api(`/api/jobs?${new URLSearchParams({ ...(status && { status }), ...(q && { q }) })}`);
	const groups = groupJobs(jobs);
	const none = status || q ? `<div class="empty"><p>No jobs match these filters.</p><button class="btn" data-clear-filters>Clear filters</button></div>` : `<p class="empty">No jobs yet. Start one with New job.</p>`;
	return `<div class="stack">
		<div class="row toolbar"><select class="field grow" id="f-status" aria-label="Status"><option value="">All statuses</option>${["awaiting_plan_approval", "awaiting_push_approval", "working", "reviewing", "needs_human", "failed", "done", "cancelled"].map((s) => `<option value="${s}" ${status === s ? "selected" : ""}>${esc(statusChip(s).text)}</option>`).join("")}</select>
		<input class="field grow" id="f-q" type="search" placeholder="Search" value="${esc(q)}" aria-label="Search jobs"><button class="fab" data-new-job>+ New job</button></div>
		<div class="stack jobs-list" data-results>${groups.map((g) => `<h2 class="group-title">${esc(g.title)} <span class="count">${g.jobs.length}</span></h2>${g.jobs.map(jobCard).join("")}`).join("") || none}</div>
	</div>`;
}

/** One pane on a phone. On a wide screen the list stays beside the job, so you can move through the jobs that wait for you. */
async function jobsScreen() {
	if (!isSplit()) return state.jobId ? jobDetail(state.jobId) : jobList();
	const [list, detail] = await Promise.all([jobList(), state.jobId ? jobDetail(state.jobId) : `<p class="empty">Choose a job from the list.</p>`]);
	return `<div class="split"><div class="split-list" data-scroll="list">${list}</div><div class="split-detail" data-results>${detail}</div></div>`;
}

const jobCard = (j) => `<a class="card tone-${statusChip(j.status).tone}" href="${esc(routeFor({ tab: "jobs", jobId: j.id }))}" ${state.jobId === j.id ? `aria-current="true"` : ""}>
	<div class="row">${chip(j.status)}${stuckChip(j)}${j.profile === "crew-plain" ? `<span class="chip bad">no gate</span>` : ""}<span class="when" title="${esc(time(j.updatedAt || j.createdAt))}">${esc(relTime(j.updatedAt || j.createdAt))}</span></div>
	<div class="title">${esc(j.task)}</div>
	<div class="meta">${esc(short(j.repo))}${j.issue ? ` #${j.issue}` : ""} · <span class="num">$${j.costTotal.toFixed(2)} of $${j.costCap}</span> · round ${j.round}</div>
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
		<dl class="facts"><dt>Repo</dt><dd>${esc(j.repo)}</dd><dt>Branch</dt><dd class="mono">${esc(j.branch)}</dd><dt>Job</dt><dd class="mono">${esc(j.id)}</dd>${j.prBase ? `<dt>PR into</dt><dd class="mono">${esc(j.prBase)}</dd>` : ""}</dl>
		${j.note ? `<p>${esc(j.note)}</p>` : ""}
		${j.prUrl ? `<p><a href="${esc(j.prUrl)}" rel="noopener noreferrer">Open the pull request</a></p>` : ""}
		<div><div class="row"><span class="muted grow">Cost</span><span class="muted num">$${j.costTotal.toFixed(2)} of $${j.costCap}</span></div><div class="bar" role="progressbar" aria-label="Cost so far" aria-valuenow="${costPercent(j)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${costPercent(j)}%"></span></div></div>
		${findingsHtml(j)}
		${j.ci?.proposal ? `<h2>Proposal</h2><pre>${esc(j.ci.proposal)}</pre>` : ""}
		<h2>Steps</h2>
		${j.steps.length ? j.steps.map((s, i) => stepBlock(j, s, i)).reverse().join("") : `<p class="muted">No steps yet.</p>`}
		${acts.length ? `<div class="action-bar">${[...acts.filter(isMain), ...acts.filter((a) => !isMain(a))].map((a) => `<button class="btn ${isMain(a) ? "primary" : a === "reject" ? "danger" : ""}" data-confirm="${a}" data-id="${esc(j.id)}">${esc(actionLabel(a, j))}</button>`).join("")}</div>` : ""}
	</article>`;
}

async function boardScreen() {
	const [b, runs] = await Promise.all([api("/api/board"), api("/api/runs")]);
	const last = runs.find((r) => r.action === "board");
	const lastLog = last ? (await api(`/api/runs/${last.id}`)).log || "(no output)" : null;
	return `<div class="columns">
		<div class="stack">
			<div><label for="b-repo">Repo</label>
			<input id="b-repo" class="field" list="repos" value="${esc(state.boardRepo ?? state.config.repos[0] ?? "")}" autocapitalize="off">
			<datalist id="repos">${state.config.repos.map((r) => `<option value="${esc(r)}">`).join("")}</datalist></div>
			<div class="row row-end"><div><label for="b-max">Jobs at once</label><select id="b-max" class="field">${[1, 2, 3, 4].map((n) => `<option ${n === (state.boardMax ?? 2) ? "selected" : ""}>${n}</option>`).join("")}</select></div>
			<button class="btn grow" data-board="dry">Dry run</button><button class="btn primary grow" data-board="start">Start</button></div>
			<div class="stack" data-results><p class="muted">${b.lock.locked ? "A board pass is running." : "Board is free."} Dry run shows what would start.</p>
			${last ? `<h2>Last board output</h2><pre>${esc(lastLog)}</pre>` : ""}</div>
		</div>
		<div class="stack" data-results>
			<h2>Issues with jobs</h2>
			${b.jobs.length ? b.jobs.map(jobCard).join("") : `<p class="empty">No board jobs.</p>`}
			<h2>Worktrees</h2>
			${b.worktrees.length ? b.worktrees.map((w) => `<div class="card plain">${esc(w.name)}<div class="meta">${w.jobId ? esc(w.jobId) : "no job"}</div></div>`).join("") : `<p class="muted">None.</p>`}
		</div>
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

let painted = null;

function focusKey(el) {
	if (el.id) return `#${CSS.escape(el.id)}`;
	if (el.matches("a[href]")) return `a[href="${CSS.escape(el.getAttribute("href"))}"]`;
	for (const attr of ["data-confirm", "data-run"]) if (el.hasAttribute(attr)) return `[${attr}="${CSS.escape(el.getAttribute(attr))}"]`;
	return null;
}

/**
 * Put a screen on the page without taking anything from you. A refresh that changes nothing touches nothing.
 * While you use a control outside the [data-results] parts, only those parts change, so the phone keyboard stays open and your typing is safe.
 */
function paint(html) {
	if (html === painted) return;
	painted = html;
	const active = document.activeElement;
	const key = active && view.contains(active) && active !== view ? focusKey(active) : null;
	const scrolled = [...view.querySelectorAll("[data-scroll]")].map((el) => [el.dataset.scroll, el.scrollTop]);
	const next = document.createElement("template");
	next.innerHTML = html;
	const fresh = next.content.querySelectorAll("[data-results]");
	const old = [...view.querySelectorAll("[data-results]")];
	const inControl = active?.matches("input, select, textarea") && view.contains(active) && !old.some((o) => o.contains(active));
	if (inControl && old.length && old.length === fresh.length) old.forEach((o, i) => o.replaceWith(fresh[i]));
	else {
		view.replaceChildren(next.content);
		if (key) view.querySelector(key)?.focus({ preventScroll: true });
	}
	for (const [name, top] of scrolled) {
		const el = view.querySelector(`[data-scroll="${name}"]`);
		if (el) el.scrollTop = top;
	}
}

function showWaiting(jobs) {
	const n = jobs.filter(isWaiting).length;
	const badge = $("#waiting");
	badge.hidden = !n;
	badge.innerHTML = `${n}<span class="sr"> waiting</span>`;
	document.title = n ? `(${n}) crew panel` : "crew panel";
}

let rendering = false;
let renderAgain = false;
let afterRender = null;
async function render() {
	// A job can change while this render waits on the network: dropping that would keep its button hidden until the next poll.
	if (rendering) {
		renderAgain = true;
		return;
	}
	rendering = true;
	try {
		if (!token()) {
			paint(`<div class="stack"><h2>Sign in</h2><p>Open the link printed by <code>crew panel</code>, or paste the token:</p><div><label for="tok">Token</label><input id="tok" class="field" autocapitalize="off" autocorrect="off" autocomplete="off"></div><button class="btn primary" data-save-token>Save</button></div>`);
			return;
		}
		const [html, jobs] = await Promise.all([SCREENS[state.tab](), api("/api/jobs")]);
		paint(html);
		showWaiting(jobs);
		state.offline = false;
		setProfileUi();
	} catch (e) {
		if (e.auth) localStorage.removeItem("crew.token");
		state.offline = !e.auth && e instanceof TypeError;
		paint(`<div class="empty"><p>${esc(state.offline ? "Cannot reach the panel." : e.message)}</p><button class="btn" data-retry>Try again</button>${state.jobId ? `<p><a href="#jobs">Back to jobs</a></p>` : ""}</div>`);
		setProfileUi();
	} finally {
		rendering = false;
		if (renderAgain) {
			renderAgain = false;
			render();
		} else {
			const then = afterRender;
			afterRender = null;
			then?.();
		}
	}
}

function markTab(tab) {
	for (const b of document.querySelectorAll("[data-tab]")) {
		if (b.dataset.tab === tab) b.setAttribute("aria-current", "page");
		else b.removeAttribute("aria-current");
	}
}

/** The address is the screen, so the back button, a reload and a saved link all work. */
function showRoute() {
	const r = parseRoute(location.hash);
	if (r.jobId !== state.jobId) state.bases = null;
	if (!state.jobId && r.jobId) state.listY = scrollY;
	const backToList = state.jobId && !r.jobId && r.tab === "jobs";
	Object.assign(state, r);
	markTab(r.tab);
	closeSheet();
	view.setAttribute("aria-busy", "true");
	afterRender = () => {
		view.removeAttribute("aria-busy");
		scrollTo(0, backToList ? state.listY : 0);
		if (r.jobId) $("#job-title")?.focus({ preventScroll: true });
	};
	render();
}

function go(hash) {
	if ((location.hash || "#jobs") !== hash) location.hash = hash;
	else {
		scrollTo(0, 0);
		render();
	}
}

// ---- run output follow: poll a run until it ends, show its output in a sheet ----
async function followRun(id) {
	sheet(`<h2 id="sheet-title">Output</h2><pre id="run-out" aria-live="polite">starting…</pre><div class="row"><button class="btn" data-close>Close</button></div>`);
	let shown = "";
	let ended = false;
	for (let i = 0; i < 600 && $("#run-out"); i++) {
		try {
			const { run, log } = await api(`/api/runs/${id}`);
			const out = $("#run-out");
			if (!out) break;
			ended = Boolean(run.endedAt);
			const html = linkify(log || "(no output yet)") + (ended ? `\n\n[finished, exit ${esc(run.exitCode)}]` : "");
			// Only on a change: replacing a link while a finger is on it loses the tap.
			if (html !== shown) {
				out.innerHTML = html;
				out.scrollTop = out.scrollHeight;
				shown = html;
			}
			if (ended) break;
		} catch (e) {
			// The phone pauses this page while you answer Sphinx in another app: keep trying, unless the token is bad.
			if (e.auth) break;
		}
		await new Promise((r) => setTimeout(r, 1500));
	}
	const out = $("#run-out");
	if (out && !ended) out.append("\n\n[stopped following; it may still be running. Open it again from the job or Logs.]");
	render();
}

// ---- events ----
document.addEventListener("click", async (ev) => {
	const t = ev.target.closest("button, [data-close]");
	if (!t) return;
	const d = t.dataset;
	// The dialog itself is only hit outside its content: that is the backdrop.
	if (t.matches("dialog") && ev.target !== t) return;
	// Live updates skip the page under a sheet, so it may be out of date now.
	if ("close" in d) {
		closeSheet();
		return render();
	}
	if (d.tab) return go(routeFor({ tab: d.tab, jobId: null }));
	if ("dismiss" in d) {
		$("#toast").hidden = true;
		return;
	}
	if ("retry" in d) return render();
	if ("clearFilters" in d) {
		state.filters = { status: "", q: "" };
		// The filters are not rebuilt while one has the focus, so clear what they show.
		$("#f-q").value = "";
		$("#f-status").value = "";
		return render();
	}
	if (d.profile) {
		state.profile = d.profile;
		localStorage.setItem("crew.profile", d.profile);
		return setProfileUi();
	}
	if ("back" in d) return go("#jobs");
	if (d.confirm) return api(`/api/jobs/${d.id}`).then((j) => confirm(d.confirm, j), (e) => notify(e.message, true));
	if (d.do) {
		const reason = $("#reason")?.value.trim();
		const costCap = $("#cost-cap")?.value;
		closeSheet();
		const run = await perform({ action: d.do, jobId: d.id, ...(reason && { reason }), ...(d.base && { base: d.base }), ...(costCap && { costCap: Number(costCap) }) });
		return run && followRun(run.id);
	}
	if ("newJob" in d) return newJobSheet();
	if ("startJob" in d) {
		const task = $("#nj-task").value.trim();
		const repo = $("#nj-repo").value.trim();
		const ci = $("#nj-ci").checked;
		const skip = $("#nj-skip").checked;
		const issue = ci ? $("#nj-issue").value.trim() : "";
		const cap = $("#nj-cap").value.trim();
		const flags = {
			...(issue ? { issue } : { task }),
			...(ci ? { confirmPr: $("#nj-confirm").checked, runHooks: $("#nj-hooks").checked } : {}),
			...filingFlags(ci, $("#nj-issues").checked),
			...(cap ? { costCap: Number(cap) } : {}),
		};
		const problem = (message, field) => {
			$("#nj-error").textContent = message;
			for (const f of [$("#nj-task"), $("#nj-repo")]) f.toggleAttribute("aria-invalid", f === field);
			field?.focus();
		};
		if (!task && !issue) return problem("Say what crew should do.", $("#nj-task"));
		if (!repo) return problem("Give the repo's absolute path.", $("#nj-repo"));
		problem("");
		t.disabled = true;
		t.textContent = "Starting…";
		const run = await perform({ action: "run", repo, ci, ...flags, profile: skip ? "crew-plain" : "crew" }, problem);
		if (!run) {
			t.disabled = false;
			t.textContent = "Start";
			return;
		}
		state.draftTask = "";
		closeSheet();
		return followRun(run.id);
	}
	if (d.board) {
		state.boardRepo = $("#b-repo").value.trim();
		const run = await perform({ action: "board", repo: state.boardRepo, max: Number($("#b-max").value), dryRun: d.board === "dry" });
		return run && followRun(run.id);
	}
	if ("improve" in d) {
		const run = await perform({ action: "improve", jobId: $("#i-job").value });
		return run && followRun(run.id);
	}
	if (d.run) return followRun(d.run);
	if (d.copy !== undefined) {
		try {
			await navigator.clipboard.writeText(d.copy);
			t.textContent = "Copied";
			setTimeout(() => (t.textContent = "Copy"), 2000);
		} catch {
			t.textContent = "Select and copy";
		}
		return;
	}
	if ("saveToken" in d) {
		localStorage.setItem("crew.token", $("#tok").value.trim());
		live();
		return render();
	}
});

document.addEventListener("change", (ev) => {
	const id = ev.target.id;
	if (id === "f-status") state.filters.status = ev.target.value;
	else if (id === "l-role") state.logFilters.role = ev.target.value;
	else if (id === "pr-base") state.prBase = ev.target.value;
	else if (id === "b-max") return void (state.boardMax = Number(ev.target.value));
	else if (id === "i-job") return void (state.improveJob = ev.target.value);
	else if (id === "nj-ci") {
		$("#nj-issues").checked = !ev.target.checked;
		return updateJobNotice();
	} else if (["nj-skip", "nj-confirm", "nj-hooks", "nj-issues"].includes(id)) return updateJobNotice();
	else return;
	render();
});
let typing;
document.addEventListener("input", (ev) => {
	if (ev.target.id === "nj-task") state.draftTask = ev.target.value;
	if (ev.target.id === "b-repo") state.boardRepo = ev.target.value;
	const m = { "f-q": ["filters", "q"], "l-q": ["logFilters", "q"], "l-job": ["logFilters", "jobId"], "l-repo": ["logFilters", "repo"] }[ev.target.id];
	if (!m) return;
	state[m[0]][m[1]] = ev.target.value.trim();
	clearTimeout(typing);
	typing = setTimeout(render, 350);
});

// Esc, and the phone's back gesture, close a sheet with no click.
document.addEventListener("close", (ev) => {
	if (!ev.target.matches?.("dialog.sheet")) return;
	closeSheet();
	render();
}, true);
document.addEventListener("toggle", (ev) => {
	const key = ev.target.dataset?.step;
	if (key) state.openSteps[key] = ev.target.open;
}, true);
addEventListener("hashchange", showRoute);
matchMedia("(min-width: 1100px)").addEventListener("change", () => render());

// ---- live updates (Server-Sent Events), with a slow poll as the fallback ----
function live() {
	if (!token()) return;
	const es = new EventSource(`/api/events?token=${encodeURIComponent(token())}`);
	let t;
	es.addEventListener("change", () => {
		clearTimeout(t);
		t = setTimeout(() => !$("#sheet-root").innerHTML && render(), 300);
	});
	// Nothing announces what changed while the phone slept or the connection was down.
	es.onopen = () => !$("#sheet-root").innerHTML && render();
	es.onerror = () => {
		es.close();
		setTimeout(live, 5000);
	};
}

// ---- pull to refresh ----
let y0 = null;
addEventListener("touchstart", (e) => { y0 = scrollY === 0 ? e.touches[0].clientY : null; }, { passive: true });
addEventListener("touchmove", (e) => { if (y0 !== null) $("#ptr").hidden = e.touches[0].clientY - y0 < 80; }, { passive: true });
addEventListener("touchend", (e) => {
	if (y0 !== null && e.changedTouches[0].clientY - y0 >= 80) render();
	$("#ptr").hidden = true;
	y0 = null;
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
setProfileUi();
markTab(state.tab);
api("/api/config").then((c) => (state.config = c)).catch(() => {}).finally(() => {
	render();
	live();
});
setInterval(() => !$("#sheet-root").innerHTML && state.tab !== "system" && render(), 30_000);
