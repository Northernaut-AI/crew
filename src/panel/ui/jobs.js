// The thread list (Job threads, ui-review S1): Needs you first, then Running, Done today and Earlier (folded); each row is one job's thread with
// its last message; the composer under it starts a job (on a wide screen, the New job button opens it in the right pane). Moved out of screens.js for its file limit.
import { inboxGroups } from "/inbox.js";
import { summaryHtml } from "/layers.js";
import { esc, folderName, groupByFolder, isWaiting, jobFolder, relTime, routeFor, STATUSES, statusChip } from "/render.js";
import { taskParts } from "/markdown.js";
import { api, closeSheet, isSplit, notify, sheet, state, stuckChip, time } from "/core.js";
import { listJobChip } from "/list-runs.js";
import { composerHtml } from "/composer.js";
import { threadMessages } from "/thread.js";

/**
 * One thread: a status dot, the title, the time, and the last message as its preview. The title is the link, and it covers the whole row,
 * so a tap anywhere opens the thread; the status is said in words after the title, never by the dot's colour alone.
 */
function jobCard(j) {
	const href = esc(routeFor({ tab: "jobs", jobId: j.id }));
	const c = statusChip(j.status);
	const tone = isWaiting(j) && c.tone !== "bad" ? "attention" : c.tone; // a running job with no process waits for you too
	const chips = `${stuckChip(j)}${listJobChip(j)}${j.profile === "crew-plain" ? `<span class="chip bad">no gate</span>` : ""}${j.archived ? `<span class="chip muted">Archived</span>` : ""}`;
	return `<article class="card trow tone-${tone}"><span class="tdot ${tone}" aria-hidden="true"></span><div class="tmain">
		<div class="trow-top"><h3 class="title"><a class="card-link" href="${href}" ${(state.jobId ?? (isSplit() ? state.autoJobId : null)) === j.id ? `aria-current="true"` : ""}>${esc(taskParts(j.task).title)}<span class="sr">, ${esc(c.text)}</span></a></h3><span class="when" title="${esc(time(j.updatedAt || j.createdAt))}">${esc(relTime(j.updatedAt || j.createdAt))}</span></div>
		<p class="tprev">${esc(threadMessages(j).at(-1).text)}</p>
		<p class="tmeta"><span title="${esc(jobFolder(j))}">${esc(folderName(jobFolder(j)))}</span>${chips}</p></div></article>`;
}

const groupLabel = (g) => `${esc(g.title)} <span class="count">${g.jobs.length}<span class="sr"> ${g.jobs.length === 1 ? "job" : "jobs"}</span></span>${g.path ? ` <span class="mono meta" title="${esc(g.path)}">${esc(g.path)}</span>` : ""}`;
const groupHead = (g, inner = groupLabel(g)) => `<h2 class="group-title" id="g-${g.key}" tabindex="-1">${inner}</h2>`;

/** The first heading carries the phone's Filter button, so Needs you is the first thing under the header. */
const headRow = (g, extra) => (extra ? `<div class="group-head">${groupHead(g)}${extra}</div>` : groupHead(g));

/**
 * A folded group is a heading with a disclosure button in it (not a heading inside a summary element, which some screen readers do not read as
 * a heading). Your choice outlives the refresh that rebuilds the page.
 */
function groupHtml(g, extra) {
	const cards = g.jobs.map(jobCard).join("");
	if (!g.collapsed) return `<section class="group-sec" aria-labelledby="g-${g.key}">${headRow(g, extra)}${cards || `<p class="none">Nothing needs you.</p>`}</section>`;
	const key = `group:${g.key}`;
	const open = !!state.openSteps[key];
	return `<section class="group-sec" aria-labelledby="g-${g.key}">${groupHead(g, `<button type="button" class="group-toggle" id="gt-${g.key}" aria-expanded="${open}" aria-controls="gb-${g.key}" data-group="${key}">${groupLabel(g)}</button>`)}<div class="group-body" id="gb-${g.key}" ${open ? "" : "hidden"}>${cards}</div></section>`;
}

/** What Clear finished may hide: nothing left for a person, or a failed or over-budget job; never one that waits on a decision. Same rule as `clearable` in src/panel/archive.ts. */
const clearable = (j) => j.next === "none" || j.status === "failed" || j.status === "over_budget";
const failedJob = (j) => j.status === "failed" || j.status === "over_budget";

/** Clear finished (#228) for these jobs: one folder's (`path`), or all the list shows. The ids (and the failed ones, which the sheet names) wait in state for the confirm sheet. */
function clearButton(jobs, path = "") {
	const shown = jobs.filter((j) => clearable(j) && !j.archived);
	const ids = shown.map((j) => j.id);
	state.clearIds.set(path, { ids, failed: shown.filter(failedJob).map((j) => taskParts(j.task).title) });
	return ids.length ? `<button type="button" class="btn small" data-clear-finished="${esc(path)}">Clear finished (${ids.length})</button>` : "";
}

const HEALTH_EVERY_MS = 5 * 60_000;

/**
 * The System checks that failed, as a line above the list (#228): a job started on a broken setup only says so when it stops. Asked at
 * most every five minutes and never waited for: the page shows the line when the answer comes. Checks that cannot be read get a muted
 * line. Plain text, not a live region: it is drawn again at every list refresh.
 */
function healthLine() {
	const h = state.health;
	if (!h || Date.now() - h.at > HEALTH_EVERY_MS) {
		const mine = (state.health = { at: Date.now(), failed: h?.failed ?? [] });
		api("/api/health").then(({ checks }) => Object.assign(mine, { failed: checks.filter((c) => c.status === "fail").map((c) => c.name), error: "" }), (e) => Object.assign(mine, { failed: [], error: e.message })).finally(() => window.dispatchEvent(new Event("crew:render")));
	}
	const { failed, error } = state.health;
	if (error) return `<p class="health-line muted"><span class="grow">Could not read the setup checks: ${esc(error)}</span><a class="btn small" href="#system">Open System</a></p>`;
	const n = failed.length;
	const names = n > 3 ? `${failed.slice(0, 2).join(", ")} and ${n - 2} more` : failed.join(", ");
	return n ? `<p class="health-line"><span class="dot fail" aria-hidden="true"></span><span class="grow">${n === 1 ? "A setup check failed" : `${n} setup checks failed`}: ${esc(names)}. A job can stop at its first step.</span><a class="btn small" href="#system">Open System</a></p>` : "";
}

/** Under the list: Clear finished (the status view; the folder view has one per folder), and Show archived with Put back. */
function archiveRow(jobs, path, archived) {
	const n = archived.length;
	const row = `${clearButton(jobs, path)}${n ? `<button type="button" class="btn small" data-show-archived aria-pressed="${!!state.showArchived}">${state.showArchived ? "Hide" : "Show"} archived (${n})</button>` : ""}${n && state.showArchived ? `<button type="button" class="btn small" data-put-back>Put all back</button>` : ""}`;
	return row ? `<div class="row archive-row">${row}</div>` : "";
}

export async function jobList() {
	const { status, q, folder } = state.filters;
	// Unfiltered, the list is the one render() already fetches for the waiting count (#36).
	const jobs = await (status || q ? api(`/api/jobs?${new URLSearchParams({ ...(status && { status }), ...(q && { q }) })}`) : state.allJobs ?? api("/api/jobs"));
	const byFolder = state.jobsView === "folder";
	const archived = jobs.filter((j) => j.archived);
	const visible = state.showArchived ? jobs : jobs.filter((j) => !j.archived);
	const folders = [...new Set(visible.map(jobFolder))];
	const shown = folder && !byFolder ? visible.filter((j) => jobFolder(j) === folder) : visible;
	state.clearIds = new Map();
	const report = await (state.summary ?? Promise.resolve(undefined)).catch(() => undefined); // the calls that can wait (#182)
	const digest = summaryHtml(report, !!state.openSteps.digest);
	const groups = byFolder ? groupByFolder(shown) : inboxGroups(shown, report?.held ?? []);
	const viewBtn = (id, label) => `<button class="seg-btn" data-jobs-view="${id}" aria-pressed="${state.jobsView === id}">${label}</button>`;
	const none = status || q || (folder && !byFolder) ? `<div class="empty"><p>No jobs match these filters.</p><button class="btn" data-clear-filters>Clear filters</button></div>` : archived.length ? `<p class="empty">Every job is archived. Show archived brings them back.</p>` : `<p class="empty">No jobs yet. Tell crew what to do in the box below.</p>`;
	const active = [status, q, folder && !byFolder].filter(Boolean).length;
	// A phone shows the filters only after a tap on this button (the CSS hides it from 768 px, where the filters always show).
	const toggle = `<button type="button" class="btn small filter-toggle" id="filter-toggle" aria-expanded="${!!state.filtersOpen}" aria-controls="filter-body">Filter${active ? ` <span class="count">${active}<span class="sr"> active</span></span>` : ""}</button>`;
	// The summary row comes right after what needs you: it is what crew did without you.
	const body = byFolder ? groups.map((g, i) => `${headRow(g, `${clearButton(g.jobs, g.path)}${i ? "" : toggle}`)}${g.jobs.map(jobCard).join("")}`).join("") : groups.map((g, i) => `${groupHtml(g, i ? "" : toggle)}${g.key === "needs" ? digest : ""}`).join("");
	// Side by side, a new job is written in the right pane (#318): the list has the button that opens it.
	const split = isSplit();
	return `<div class="stack">
		${healthLine()}
		${split ? `<button type="button" class="btn primary new-job-btn" data-new-job ${state.composing && !state.jobId ? `aria-current="true"` : ""}>New job</button>` : ""}
		<div id="filter-body" class="filter-body${state.filtersOpen ? " open" : ""}">
			<div class="row toolbar"><input class="field grow" id="f-q" type="search" placeholder="Search" value="${esc(q)}" aria-label="Search jobs"><select class="field grow" id="f-status" aria-label="Status"><option value="">All statuses</option>${STATUSES.map((s) => `<option value="${s}" ${status === s ? "selected" : ""}>${esc(statusChip(s).text)}</option>`).join("")}</select>
			${!byFolder && folders.length > 1 ? `<select class="field grow" id="f-folder" aria-label="Folder"><option value="">All folders</option>${folders.map((p) => `<option value="${esc(p)}" ${folder === p ? "selected" : ""}>${esc(folderName(p))}</option>`).join("")}</select>` : ""}</div>
			<div class="seg" role="group" aria-label="Group jobs">${viewBtn("status", "By status")}${viewBtn("folder", "By folder")}</div>
		</div>
		<div class="stack jobs-list" data-results>${shown.length ? body : `<div class="group-head">${toggle}</div>${none}`}${archiveRow(byFolder ? [] : shown, folder && !byFolder ? folder : "", archived)}</div>
		${split ? "" : composerHtml()}
	</div>`;
}

/** POST /api/archive, then the list again. */
const archive = (body) => api("/api/archive", body).then(() => {
	closeSheet();
	notify(body.archived ? `Cleared ${body.ids.length} job${body.ids.length === 1 ? "" : "s"}. Show archived brings them back.` : "Put back.");
	window.dispatchEvent(new Event("crew:render"));
}, (e) => notify(e.message, true));

document.addEventListener("click", (ev) => {
	const t = ev.target.closest?.("button");
	if (t?.dataset.clearFinished !== undefined) {
		const { ids, failed } = (state.archiveIds = state.clearIds?.get(t.dataset.clearFinished) ?? { ids: [], failed: [] });
		const where = t.dataset.clearFinished ? ` in ${folderName(t.dataset.clearFinished)}` : "";
		sheet(`<h2 id="sheet-title">Clear ${ids.length} job${ids.length === 1 ? "" : "s"}${esc(where)}?</h2>
			${failed.length ? `<p class="warn">${failed.length} failed or over-budget job${failed.length === 1 ? "" : "s"} will be hidden; ${failed.length === 1 ? "it" : "they"} will not be resumed or rejected, and ${failed.length === 1 ? "leaves" : "leave"} Needs you.</p><ul>${failed.slice(0, 10).map((t) => `<li>${esc(t)}</li>`).join("")}${failed.length > 10 ? `<li>and ${failed.length - 10} more</li>` : ""}</ul>` : ""}
			<p>They leave the Jobs list. Nothing is deleted: their files stay, so crew status, Logs, stats and bench still have them, and Show archived brings them back.</p>
			<div class="row"><button class="btn" data-close autofocus>Cancel</button><button class="btn primary" data-archive-now>Clear finished</button></div>`);
	}
	if (t && "archiveNow" in t.dataset) archive({ ids: state.archiveIds?.ids ?? [], archived: true });
	if (t && "putBack" in t.dataset) archive({ all: true, archived: false }); // one small body, however many jobs are archived
	if (t && "showArchived" in t.dataset) {
		state.showArchived = !state.showArchived;
		window.dispatchEvent(new Event("crew:render"));
	}
	// A link inside the page: a #hash would change the screen, so the button moves the view and the focus.
	if (t?.dataset.jump) document.getElementById(t.dataset.jump)?.focus();
	if (t?.dataset.group) {
		const open = t.getAttribute("aria-expanded") !== "true";
		state.openSteps[t.dataset.group] = open;
		t.setAttribute("aria-expanded", String(open));
		document.getElementById(t.getAttribute("aria-controls")).hidden = !open;
	}
	if (t?.id === "filter-toggle") {
		state.filtersOpen = !state.filtersOpen;
		t.setAttribute("aria-expanded", String(state.filtersOpen));
		document.getElementById("filter-body")?.classList.toggle("open", state.filtersOpen);
	}
});
