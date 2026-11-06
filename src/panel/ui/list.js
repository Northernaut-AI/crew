// The Board's list runs (#96, ADR 0012): pick issues in your order and start them as one run; see each run, its current issue and what is left; resume, skip or cancel it.
import { esc, routeFor } from "/render.js";
import { $, closeSheet, perform, sheet, state } from "/core.js";

const OUTCOME = { merged: "good", rejected: "bad", skipped: "muted" };
const RUN_TONE = { running: "active", paused: "attention", done: "good", cancelled: "muted" };

/** The newest job of the run for this issue, or for its PR (a fix job). */
const entryJob = (run, e, jobs) => jobs.filter((j) => j.listRun === run.id && (j.issue === e.number || (e.pr && j.fixPr === e.pr))).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

function entryRow(run, e, i, jobs) {
	const current = i === run.index && !e.outcome && (run.status === "running" || run.status === "paused");
	const job = current ? entryJob(run, e, jobs) : undefined;
	const label = e.outcome ?? (current ? "current" : "left");
	return `<li class="pick-row"><span class="chip ${OUTCOME[e.outcome] ?? (current ? "active" : "")}">${esc(label)}</span>
		<span class="grow"><b>#${e.number}</b> ${esc(e.title)}${e.pr ? ` · PR #${e.pr}` : ""}${job ? ` · job <a class="mono" href="${esc(routeFor({ tab: "jobs", jobId: job.id }))}">${esc(job.id)}</a> ${esc(job.status)}` : ""}${e.note ? `<span class="meta"> · ${esc(e.note)}</span>` : ""}</span></li>`;
}

function runCard(run, jobs) {
	const live = run.status === "running" || run.status === "paused";
	const left = run.issues.length - run.index;
	const stalled = run.status === "running" && !run.driver;
	const buttons = live ? `<div class="bcard-do">${run.status === "paused" || stalled ? `<button class="btn small primary" data-list-do="resume" data-list-run="${esc(run.id)}" data-list-issue="${run.issues[run.index]?.number ?? ""}">Resume</button><button class="btn small" data-list-do="skip" data-list-run="${esc(run.id)}">Skip #${run.issues[run.index]?.number ?? ""}</button>` : ""}<button class="btn small danger" data-list-do="cancel" data-list-run="${esc(run.id)}">Cancel</button></div>`
		: `<div class="bcard-do"><button class="btn small" data-list-do="dismiss" data-list-run="${esc(run.id)}" title="Take this run off the Board. Its file stays in the crew folder.">Dismiss</button></div>`; // an ended run (#138)
	return `<article class="card plain bcard tone-${RUN_TONE[run.status]}">
		<div class="row"><span class="chip ${RUN_TONE[run.status]}">${esc(run.status)}</span>${stalled ? `<span class="chip attention">No process drives it</span>` : ""}<span class="meta">List run <span class="mono">${esc(run.id)}</span> · ${left > 0 ? `${left} left` : "all resolved"}</span></div>
		${run.note ? `<p class="${run.status === "paused" ? "bad-text" : "meta"}">${esc(run.note)}</p>` : ""}
		<ol class="list-entries">${run.issues.map((e, i) => entryRow(run, e, i, jobs)).join("")}</ol>${buttons}</article>`;
}

/** Running and paused runs, and the newest one that ended, until a person dismisses it (#138). */
export function listStrip(lists, jobs) {
	const live = (lists ?? []).filter((r) => r.status === "running" || r.status === "paused");
	const ended = (lists ?? []).find((r) => r.status === "done" || r.status === "cancelled");
	const shown = [...live, ...(ended && !ended.dismissed ? [ended] : [])];
	return shown.length ? `<section class="list-runs" aria-label="List runs">${shown.map((r) => runCard(r, jobs ?? [])).join("")}</section>` : "";
}

function pickRows() {
	const order = state.listPick ?? [];
	return (state.boardOpen ?? []).map((i) => {
		const at = order.indexOf(i.number);
		return `<div class="pick-row"><input type="checkbox" id="lp-${i.number}" data-list-pick="${i.number}" ${at >= 0 ? "checked" : ""}><label class="grow" for="lp-${i.number}">${at >= 0 ? `<b>${at + 1}.</b> ` : ""}#${i.number} ${esc(i.title)}${i.blockers.length ? ` <span class="meta">blocked by ${esc(i.blockers.map((b) => `#${b}`).join(", "))}</span>` : ""}</label></div>`;
	}).join("") || `<p class="muted">No open issue without a job.</p>`;
}

function listSheet() {
	state.listPick = [];
	sheet(`<h2 id="sheet-title">Run a list</h2>
		<p>Tick the issues in the order crew should solve them. Crew works on one at a time. For each one, crew approves the plan, pushes, and merges the PR when the review approves, the head is the commit crew pushed, a check succeeded and none failed or runs, and no stop applies. Crew keeps each issue's text as it is when you start the list; an edit before its job starts pauses the run. The next issue starts when the PR is merged or closed. One list run at a time in a folder.</p>
		<p class="warn">Crew merges code into the base branch that no person has read. It stops for a person on a <code>.env</code> file, a deleted file, a changed binary file or many removed lines, a Tier 2 path, CI, dependencies or git config, and on every job stop.</p>
		<div id="list-picks">${pickRows()}</div>
		<p id="list-order" class="meta">Order: none</p>
		<div class="row"><button class="btn" data-close>Cancel</button><button class="btn primary" data-list-start disabled>Start the list</button></div>`, true);
}

function paintPicks() {
	const order = state.listPick ?? [];
	$("#list-picks").innerHTML = pickRows();
	$("#list-order").textContent = `Order: ${order.length ? order.map((n) => `#${n}`).join(", ") : "none"}`;
	$("[data-list-start]").disabled = !order.length;
}

/** GitHub's updatedAt of each issue as this page shows it: crew refuses one that changed after you read it here (#96). */
export const seenFor = (numbers) => Object.fromEntries(numbers.flatMap((n) => {
	const i = state.boardData?.issues.find((x) => x.number === n);
	return i?.updatedAt ? [[n, i.updatedAt]] : [];
}));

document.addEventListener("change", (ev) => {
	const n = ev.target.dataset?.listPick;
	if (!n) return;
	const order = (state.listPick ??= []);
	const i = order.indexOf(Number(n));
	if (ev.target.checked && i < 0) order.push(Number(n));
	else if (!ev.target.checked && i >= 0) order.splice(i, 1);
	paintPicks();
	$(`#lp-${n}`)?.focus();
});

document.addEventListener("click", async (ev) => {
	const t = ev.target.closest("button");
	if (!t) return;
	const d = t.dataset;
	if ("listNew" in d) return listSheet();
	if ("listStart" in d) {
		const issues = [...(state.listPick ?? [])];
		closeSheet();
		if (await perform({ action: "list", profile: "crew", repo: state.boardData?.repo, issues, seen: seenFor(issues) })) window.dispatchEvent(new Event("crew:render"));
		return;
	}
	if (d.listDo) {
		if (d.listDo === "cancel" && !confirm("Cancel this list run? The current job stops; an open PR stays open; the issues not started stay as they are.")) return;
		const seen = d.listDo === "resume" && d.listIssue ? seenFor([Number(d.listIssue)]) : {};
		if (await perform({ action: "list", profile: "crew", listRun: d.listRun, listDo: d.listDo, seen })) window.dispatchEvent(new Event("crew:render"));
	}
});
