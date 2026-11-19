import { parkedConfirm } from "/asks.js";
import { grantScope } from "/layers.js";
import { outcomesHtml } from "/metrics.js";
import { boardScreen } from "/board.js";
import { benchSection } from "/bench.js";
import { capCopy, unlimitedBox } from "/budget.js";
import { pickModeCopy, pickModeField } from "/pick-mode.js";
import { asksNewCap, canRaiseCap, improvable, confirmCopy, esc, filterLog, formatElapsed, MAX_COST_CAP_USD, relTime, routeFor } from "/render.js";
import { autoSelect } from "/inbox.js";
import { chatScreen } from "/chat.js";
import { composerHtml } from "/composer.js";
import { jobList } from "/jobs.js";
import { agentMarkdown, taskParts } from "/markdown.js";
import { api, chip, isSplit, sheet, short, state, time } from "/core.js";
import { settingsScreen } from "/settings.js";
import { sectionNav, TOOLS } from "/settings-sections.js";
import { STEP_TONE, threadScreen } from "/thread-view.js";

/** The confirm sheet of a button. `scope`: the park sheet starts on that grant scope (#180). A note typed in the thread goes in as the reason or the result. */
function confirm(action, job, scope) {
	const accept = action === "accept";
	// A card's Approve push opens this sheet without the job page: a branch chosen on another job's page must not go with it.
	const base = state.bases?.jobId === job.id ? state.prBase : "";
	const c = parkedConfirm(action, job) ?? (action === "cap" ? capCopy(job) : action === "pick" ? pickModeCopy(job) : confirmCopy(action, job, base));
	const note = state.notes?.[job.id]?.trim() ?? "";
	sheet(`<h2 id="sheet-title">${esc(c.title)}</h2><p>${esc(c.body)}</p>${c.list ? `<ul>${c.list.map((x) => `<li class="mono">${esc(x)}</li>`).join("")}</ul>` : ""}
		${job.profile === "crew-plain" && (accept || action === "approve" || action === "resume") ? `<p class="bad-text">This job started with no permission gate. Its next steps run the same way.</p>` : ""}
		${action === "reject" ? `<label for="reason">Reason (optional)</label><input id="reason" class="field" maxlength="500" value="${esc(note.slice(0, 500))}">${note.length > 500 ? `<p class="muted">Your note is cut to 500 characters, crew's limit for a reason.</p>` : ""}` : ""}
		${c.scope ? grantScope(scope === "once") : ""}
		${c.result ? `<label for="result">What you did or found (optional, for the next step)</label><textarea id="result" class="field" maxlength="1000">${esc(note)}</textarea>` : ""}
		${note && action !== "reject" && !c.result ? `<p class="muted">Your note is not sent with this answer. It stays in the thread.</p>` : ""}
		${(action === "resume" && canRaiseCap(job)) || action === "cap" ? `<label for="cost-cap">New cost cap in dollars (at most ${MAX_COST_CAP_USD})</label><input id="cost-cap" class="field" type="number" inputmode="decimal" min="0" max="${MAX_COST_CAP_USD}" step="any" value="${job.costCap !== "unlimited" && (action === "cap" || (job.costTotal < job.costCap && !asksNewCap(job))) ? job.costCap : Math.min(MAX_COST_CAP_USD, Math.ceil(job.costTotal) + 5)}"${job.costCap === "unlimited" ? " disabled" : ""}>${unlimitedBox("cost-cap", job.costCap === "unlimited")}` : ""}
		${action === "pick" ? pickModeField(job) : ""}
		<div class="row"><button class="btn" data-close ${action === "reject" ? "autofocus" : ""}>Cancel</button><button class="btn ${c.danger ? "danger" : "primary"}" data-do="${accept ? "approve" : action === "cap" || action === "pick" ? "resume" : action}" data-id="${esc(job.id)}" ${accept ? `data-base="${esc(base)}"` : ""} ${action === "approve" && job.status === "proposal" ? `data-post="1"` : action === "approve" && job.asksHash ? `data-asks="${esc(job.asksHash)}"` : action === "reject" ? `data-asks="${esc(job.asksHash ?? "none")}"` : ""}>${esc(c.confirm)}</button></div>`);
}

// ---- screens ----
/**
 * With no job in the address on a wide screen: the first job that needs you. It stays while it exists, so the pane does not jump when
 * the list changes; the address is left alone, so a phone turned back upright shows the inbox.
 */
async function autoJob() {
	const [jobs, report] = await Promise.all([state.allJobs ?? api("/api/jobs"), (state.summary ?? Promise.resolve(undefined)).catch(() => undefined)]);
	return (state.autoJobId = autoSelect(jobs, report?.held, state.autoJobId));
}

/** The right pane with no thread in it (#318): the composer, as the page's one question. */
const newJobPane = () => `<section class="new-job" aria-labelledby="new-job-title"><h2 id="new-job-title">What should crew do?</h2>${composerHtml()}</section>`;

/**
 * One pane on a phone: the thread list, or one thread. On a wide screen the list stays beside the thread, or beside New job: after its
 * button, while you type in it, or when nothing needs you.
 */
async function jobsScreen() {
	if (!isSplit()) return state.jobId ? threadScreen(state.jobId) : jobList();
	const shown = state.jobId ?? (state.composing ? (state.autoJobId = null) : await autoJob());
	const [list, detail] = await Promise.all([jobList(), shown ? threadScreen(shown) : newJobPane()]);
	return `<div class="split"><div class="split-list" data-scroll="list" data-pane>${list}</div><div class="split-detail" data-pane>${detail}</div></div>`;
}

/** A job as a log row names it: its title as the link, its id after it (#228: rows showed only the id). A job deleted since shows its id. */
const jobLink = (id, titles) => `<a href="${esc(routeFor({ tab: "jobs", jobId: id }))}">${esc(titles.get(id) ?? id)}</a>${titles.has(id) ? ` <span class="mono">${esc(id)}</span>` : ""}`;

function logEntry(e, opened, titles) {
	const key = `log:${e.jobId}:${e.role}:${e.round}`;
	const head = `<h3>${esc(e.role)} · round ${e.round}</h3> <span class="chip ${STEP_TONE[e.status] ?? ""}">${esc(e.status)}</span>
		<span class="meta">${jobLink(e.jobId, titles)} · ${esc(short(e.repo))} · ${esc(time(e.ts))}</span>`;
	if (!e.text) return `<div class="entry ${esc(e.status)}">${head}</div>`;
	return `<details class="entry ${esc(e.status)}" data-step="${esc(key)}" ${state.openSteps[key] ?? opened ? "open" : ""}><summary>${head}</summary><div class="doc md">${agentMarkdown(e.text.slice(0, 4000))}</div></details>`;
}

async function logsScreen() {
	const f = state.logFilters;
	const p = new URLSearchParams({ limit: "300", ...(f.role && { role: f.role }), ...(f.jobId && { jobId: f.jobId }), ...(f.repo && { repo: f.repo }) });
	const [entries, running, runs, jobs] = await Promise.all([api(`/api/log?${p}`), api("/api/running"), api("/api/runs"), state.allJobs ?? api("/api/jobs")]);
	const shown = filterLog(entries, { q: f.q }).reverse();
	const titles = new Map(jobs.map((j) => [j.id, taskParts(j.task).title]));
	return `<div class="stack">
		<div class="row"><select id="l-role" class="field grow" aria-label="Agent"><option value="">All agents</option>${["planner", "reproducer", "worker", "reviewer", "coach", "triager"].map((r) => `<option ${f.role === r ? "selected" : ""}>${r}</option>`).join("")}</select>
		<input id="l-q" class="field grow" type="search" placeholder="Search text" value="${esc(f.q)}" aria-label="Search logs">
		<input id="l-job" class="field grow" placeholder="Job id" value="${esc(f.jobId)}" aria-label="Job id" autocapitalize="off"><input id="l-repo" class="field grow" placeholder="Repo path" value="${esc(f.repo)}" aria-label="Repo" autocapitalize="off"></div>
		<div class="columns" data-results>
			<div class="stack">
				${running.length ? `<h2>Running now</h2>${running.map((r) => `<div class="entry running"><h3>${esc(r.role)} · round ${r.round}</h3><span class="meta">${jobLink(r.jobId, titles)} · ${formatElapsed(r.elapsedMs)}</span></div>`).join("")}` : ""}
				<h2>Steps</h2>
				${shown.length ? shown.map((e) => logEntry(e, Boolean(f.q), titles)).join("") : `<p class="empty">No log entries match.</p>`}
			</div>
			<div class="stack">
				<h2>Panel runs</h2>
				${runs.slice(0, 15).map((r) => `<button class="card" data-run="${esc(r.id)}"><div class="row"><span class="chip ${r.endedAt ? (r.exitCode === 0 ? "good" : "bad") : "active"}">${r.endedAt ? (r.exitCode === 0 ? "ok" : `exit ${r.exitCode ?? "?"}`) : "running"}</span><b>${esc(r.action)}${r.argv?.includes("--ci") ? " --ci" : ""}</b><span class="muted">${esc(r.profile)}</span><span class="when" title="${esc(time(r.startedAt))}">${esc(relTime(r.startedAt))}</span></div>${r.jobId ? `<div class="meta">${esc(titles.get(r.jobId) ?? "")} <span class="mono">${esc(r.jobId)}</span></div>` : ""}</button>`).join("") || `<p class="muted">None yet.</p>`}
			</div>
		</div>
	</div>`;
}

async function improveScreen() {
	const [runs, all] = await Promise.all([api("/api/improve"), state.allJobs ?? api("/api/jobs")]);
	const jobs = all.filter(improvable); // the jobs crew accepts, no more and no fewer (#57)
	return `<div class="columns">
		<div class="stack">
			<div><label for="i-job">Learn from a finished job</label>
			<select id="i-job" class="field">${jobs.map((j) => `<option value="${esc(j.id)}" ${state.improveJob === j.id ? "selected" : ""}>${esc(j.id)} · ${esc(taskParts(j.task).title.slice(0, 40))}</option>`).join("") || `<option value="">No finished jobs</option>`}</select></div>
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

/** What a person must fix first: failed checks, then warnings, then the rest, each in the server's order (#228). */
const CHECK_ORDER = { fail: 0, warn: 1, ok: 2 };

async function systemScreen() {
	const s = await api("/api/system");
	return `<div class="stack"><h2 style="margin-top:0">Connections</h2>
		<div class="grid">${[...s.checks].sort((a, b) => CHECK_ORDER[a.status] - CHECK_ORDER[b.status]).map((c) => `<div class="card plain"><div><span class="dot ${c.status}" aria-hidden="true"></span><b>${esc(c.name)}</b> <span class="muted">${esc(c.status)}</span></div><div class="meta">${esc(c.detail)}</div>${c.hint ? `<p class="muted">Fix: ${esc(c.hint)}</p>` : ""}</div>`).join("")}</div>
		<h2>northernaut-pi</h2>
		<p class="muted">Branch: ${esc(s.branches.current ?? "unknown")}</p>
		${s.branches.improve.length ? `<p>Waiting for review:</p>${s.branches.improve.map((b) => `<div class="cmd"><code>${esc(b)}</code></div>`).join("")}` : `<p class="muted">No improve/* branches.</p>`}
		<h2>Skills (${s.skills.length})</h2>
		<div class="grid">${s.skills.map((k) => `<div class="card plain"><b>${esc(k.name)}</b><div class="meta">${esc(k.description)}</div></div>`).join("") || `<p class="muted">Not found.</p>`}</div>
		${outcomesHtml(s.metrics)}
		${benchSection()}
		<h2>Pi sessions</h2>
		<div class="grid">${s.sessions.slice(0, 20).map((x) => `<div class="card plain">${esc(x.name)}<div class="meta">${esc(time(x.modifiedAt))} · ${Math.round(x.bytes / 1024)} KB</div></div>`).join("") || `<p class="muted">None.</p>`}</div>
	</div>`;
}

/** A tool opens inside Settings (#318): the side list stays beside it on a wide screen, and a phone gets the way back to the list. */
const inSettings = (id, screen) => async () => `<div class="settings-page">${sectionNav(id)}<div class="tool-page"><a class="back-link" href="#settings">← Settings</a>
	<h2 id="tool-head" tabindex="-1">${TOOLS.find((t) => t.id === id).title}</h2>${await screen()}</div></div>`;

const SCREENS = { jobs: jobsScreen, board: boardScreen, logs: inSettings("logs", logsScreen), improve: inSettings("improve", improveScreen), system: inSettings("system", systemScreen), settings: settingsScreen, chat: chatScreen };

export { confirm, SCREENS };
