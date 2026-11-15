/**
 * The Board's list runs (#96, ADR 0012) as HTML: one status button in the Board's toolbar with a light (red, yellow, green), the sheet
 * it opens with a card for each run, and the chips on the issues and jobs of a run. No DOM access here: the tests import it.
 */
import { esc, routeFor } from "./render.js";

const OUTCOME = { merged: "good", rejected: "bad", skipped: "muted" };
const RUN_TONE = { running: "active", paused: "attention", done: "good", cancelled: "muted" };
/** The tone of the light as the `.dot` class names it. */
const DOT = { bad: "fail", attention: "warn", good: "ok", muted: "" };

const live = (r) => r.status === "running" || r.status === "paused";
const stalledRun = (r) => r.status === "running" && !r.driver;
const leftOf = (r) => r.issues.length - r.index;

/** The newest job of the run for this issue, or for its PR (a fix job). */
const entryJob = (run, e, jobs) => jobs.filter((j) => j.listRun === run.id && (j.issue === e.number || (e.pr && j.fixPr === e.pr))).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

function entryRow(run, e, i, jobs) {
	const current = i === run.index && !e.outcome && live(run);
	const job = current ? entryJob(run, e, jobs) : undefined;
	const label = e.outcome ?? (current ? "current" : "left");
	return `<li class="pick-row"><span class="chip ${OUTCOME[e.outcome] ?? (current ? "active" : "")}">${esc(label)}</span>
		<span class="grow"><b>#${e.number}</b> ${esc(e.title)}${e.pr ? ` · PR #${e.pr}` : ""}${job ? ` · job <a class="mono" href="${esc(routeFor({ tab: "jobs", jobId: job.id }))}">${esc(job.id)}</a> ${esc(job.status)}` : ""}${e.note ? `<span class="meta"> · ${esc(e.note)}</span>` : ""}</span></li>`;
}

function runCard(run, jobs) {
	const left = leftOf(run);
	const stalled = stalledRun(run);
	const buttons = live(run) ? `<div class="bcard-do">${run.status === "paused" || stalled ? `<button class="btn small primary" data-list-do="resume" data-list-run="${esc(run.id)}" data-list-issue="${run.issues[run.index]?.number ?? ""}">Resume</button><button class="btn small" data-list-do="skip" data-list-run="${esc(run.id)}">Skip #${run.issues[run.index]?.number ?? ""}</button>` : ""}<button class="btn small danger" data-list-do="cancel" data-list-run="${esc(run.id)}">Cancel</button></div>`
		: `<div class="bcard-do"><button class="btn small" data-list-do="dismiss" data-list-run="${esc(run.id)}" title="Take this run off the Board. Its file stays in the crew folder.">Dismiss</button></div>`; // an ended run (#138)
	return `<article class="card plain bcard tone-${RUN_TONE[run.status]}">
		<div class="row"><span class="chip ${RUN_TONE[run.status]}">${esc(run.status)}</span>${stalled ? `<span class="chip attention">No process drives it</span>` : ""}<span class="meta">List run <span class="mono">${esc(run.id)}</span> · ${left > 0 ? `${left} left` : "all resolved"}</span></div>
		${run.note ? `<p class="${run.status === "paused" ? "bad-text" : "meta"}">${esc(run.note)}</p>` : ""}
		<ol class="list-entries">${run.issues.map((e, i) => entryRow(run, e, i, jobs)).join("")}</ol>${buttons}</article>`;
}

/** Running and paused runs, and the newest one that ended, until a person dismisses it (#138). */
export function shownRuns(lists) {
	const ended = (lists ?? []).find((r) => r.status === "done" || r.status === "cancelled");
	return [...(lists ?? []).filter(live), ...(ended && !ended.dismissed ? [ended] : [])];
}

/**
 * One light for the shown runs, the worst first, so you know if you must open it: red when a run has no process to drive it (Resume it),
 * yellow when a run paused and waits for you, green while runs go on or the last one is done, grey when it was cancelled.
 */
export function listLight(runs) {
	if (runs.some(stalledRun)) return { tone: "bad", text: "List run stopped", why: "No crew process drives the list run. Open it to resume or cancel it." };
	const paused = runs.find((r) => r.status === "paused");
	if (paused) return { tone: "attention", text: "List run paused", why: paused.note || "The list run waits for you." };
	const running = runs.find((r) => r.status === "running");
	if (running) return { tone: "good", text: `List run · ${leftOf(running)} left`, why: "The list run goes on. Nothing waits for you." };
	return runs[0].status === "done" ? { tone: "good", text: "List run done", why: "All its issues are resolved." } : { tone: "muted", text: "List run cancelled", why: "A person cancelled the list run." };
}

/** The Board toolbar's status button; nothing when no run is shown. Words go with the light: the colour is never the only sign. */
export function listStatusButton(lists) {
	const runs = shownRuns(lists);
	if (!runs.length) return "";
	const l = listLight(runs);
	return `<button class="btn small list-status" data-list-status aria-haspopup="dialog" title="${esc(l.why)}"><span class="dot ${DOT[l.tone]}" aria-hidden="true"></span>${esc(l.text)}</button>`;
}

/** The sheet the status button opens: a card for each shown run, with Resume, Skip, Cancel or Dismiss. */
export const listRunsSheet = (lists, jobs) => `<h2 id="sheet-title">List runs</h2>
	<div class="list-runs">${shownRuns(lists).map((r) => runCard(r, jobs ?? [])).join("") || `<p class="muted">No list run.</p>`}</div>
	<div class="row"><button class="btn" data-close autofocus>Close</button></div>`;

/** The chip on a Board issue that a running or paused run has not worked yet: its place in the run. */
export function listIssueChip(lists, number) {
	for (const r of (lists ?? []).filter(live)) {
		const at = r.issues.findIndex((e, i) => i >= r.index && !e.outcome && e.number === number);
		if (at >= 0) return `<span class="chip active" title="List run ${esc(r.id)}">List · ${at + 1} of ${r.issues.length}</span>`;
	}
	return "";
}

/** The chip on a job of a list run, while the job is not done or cancelled. */
export const listJobChip = (j) => (j.listRun && j.status !== "done" && j.status !== "cancelled" ? `<span class="chip active" title="List run ${esc(j.listRun)}">List run</span>` : "");
