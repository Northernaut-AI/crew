import { splitModel } from "/models.js";
import { esc, linkify, parseRoute, routeFor } from "/render.js";
import { $, api, closeSheet, markTab, notify, perform, setPref, sheet, showBanner, showWaiting, SPLIT, state, token, view, viewHeading } from "/core.js";
import { cardStale, RAIL } from "/inbox.js";
import { SECTIONS, sectionOf } from "/settings-sections.js";
import { acceptSheet, autoPickSheet, fixConflictsSheet, fixReviewSheet, fixSheet, issueSheet, prSheet, startIssueSheet, takeStartIssue } from "/board.js";
import { toggled } from "/board-filter.js";
import { browseFolders, closePicker, openPicker, paintPicker, pickerKey, usePickedFolder } from "/picker.js";
import { confirm, SCREENS } from "/screens.js";
import { updateJobNotice } from "/composer.js";
import { enhance, openTip, reopenTip } from "/info.js";
import { askBeforeLeaving, engineSwitched, leaveChoice, recaptureUnsaved, removePrecedent, restoreUnsaved, routeFocus, saveSettingsForm } from "/settings.js";

let painted = null;

function focusKey(el) {
	if (el.id) return `#${CSS.escape(el.id)}`;
	if (el.matches("a[href]")) return `a[href="${CSS.escape(el.getAttribute("href"))}"]`;
	// Buttons of one action: the job id, the scope (Allow once, Allow for this repo) and the drawer tell them apart.
	if (el.dataset.confirm) return `${el.closest(".drawer") ? ".drawer " : ""}[data-confirm="${CSS.escape(el.dataset.confirm)}"][data-id="${CSS.escape(el.dataset.id ?? "")}"]${el.dataset.scope ? `[data-scope="${CSS.escape(el.dataset.scope)}"]` : ""}`;
	for (const attr of ["data-run", "data-jobs-view", "data-new-job", "data-pick-folder", "data-job-options", "data-board-auto", "data-board-refresh", "data-board-label", "data-board-clear"]) if (el.hasAttribute(attr)) return `[${attr}="${CSS.escape(el.getAttribute(attr))}"]`;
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
	const scrolled = [...view.querySelectorAll("[data-scroll]")].map((el) => [el.dataset.scroll, el.scrollTop, el.scrollLeft]);
	const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 80; // a thread read at its newest message follows the next one
	const tip = openTip(view);
	const next = document.createElement("template");
	next.innerHTML = html;
	const fresh = next.content.querySelectorAll("[data-results]");
	const old = [...view.querySelectorAll("[data-results]")];
	const inControl = active?.matches("input, select, textarea") && view.contains(active) && !old.some((o) => o.contains(active));
	// Side by side (list and thread): the pane you type in swaps only its [data-results] parts and the other pane is drawn anew, so the
	// composer keeps its element, cursor and IME composition when the thread pane comes or goes (#242).
	const panes = [...view.querySelectorAll("[data-pane]")];
	const freshPanes = [...next.content.querySelectorAll("[data-pane]")];
	const mine = inControl && panes.length === freshPanes.length ? panes.findIndex((p) => p.contains(active)) : -1;
	const mineOld = mine < 0 ? [] : [...panes[mine].querySelectorAll("[data-results]")];
	const mineFresh = mine < 0 ? [] : [...freshPanes[mine].querySelectorAll("[data-results]")];
	if (inControl && old.length && old.length === fresh.length) old.forEach((o, i) => o.replaceWith(fresh[i]));
	else if (mine >= 0 && mineOld.length === mineFresh.length) {
		mineOld.forEach((o, i) => o.replaceWith(mineFresh[i]));
		panes.forEach((p, i) => i !== mine && p.replaceChildren(...freshPanes[i].childNodes));
	} else view.replaceChildren(next.content);
	enhance(); // the info buttons exist before the focus goes back to one (#319)
	reopenTip(tip); // and the tip is open again: a link in it can take the focus back
	// A control you type in kept its element; after a full redraw the focus goes back by key.
	if (key && !view.contains(document.activeElement)) (view.querySelector(key) ?? viewHeading())?.focus({ preventScroll: true });
	for (const [name, top, left] of scrolled) {
		const el = view.querySelector(`[data-scroll="${name}"]`);
		if (el) el.scrollTo(left, top);
	}
	if (atEnd && view.querySelector(".thread")) scrollTo(0, document.documentElement.scrollHeight);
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
		state.allJobs = api("/api/jobs"); // one fetch, shared with the job list (#36)
		state.summary = api("/api/summary");
		const [html, jobs, summary] = await Promise.all([SCREENS[state.tab](), state.allJobs, state.summary.catch(() => undefined)]);
		recaptureUnsaved(); // what you typed while the page was read, not what it was when the read began (#264)
		paint(html);
		restoreUnsaved();
		showWaiting(jobs, summary?.held);
		state.offline = false;
		showBanner();
	} catch (e) {
		if (e.auth) localStorage.removeItem("crew.token");
		state.offline = !e.auth && e instanceof TypeError;
		paint(`<div class="empty"><p>${esc(state.offline ? "Cannot reach the panel." : e.message)}</p><button class="btn" data-retry>Try again</button>${state.jobId ? `<p><a href="#jobs">Back to jobs</a></p>` : ""}</div>`);
		showBanner();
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

/** A wide screen's side list is the list (#318): Settings with no section, or one it does not know, opens the first section (#319). */
const wideSection = (r) => (r.tab === "settings" && sectionOf(r.section) === "home" && matchMedia(RAIL).matches ? SECTIONS[0].id : r.section);
// A window made wide on the Settings list: the side list and the list page would show together.
matchMedia(RAIL).addEventListener("change", () => {
	if (state.tab !== "settings" || wideSection(state) === state.section) return;
	state.section = wideSection(state);
	render();
});

/** The address is the screen, so the back button, a reload and a saved link all work. */
function showRoute() {
	const r = parseRoute(location.hash);
	if (askBeforeLeaving(r)) return;
	if (r.jobId !== state.jobId) Object.assign(state, { bases: null, detailsOpen: false }); // another thread opens with its drawer closed
	if (r.jobId || r.tab !== "jobs") state.composing = false; // a thread you open, or another screen, takes the right pane back from New job (#319)
	r.section = wideSection(r);
	if (!state.jobId && r.jobId) state.listY = scrollY;
	const backToList = state.jobId && !r.jobId && r.tab === "jobs";
	Object.assign(state, r);
	markTab(r.tab);
	closeSheet();
	// A note field that keeps the focus would keep the old thread's parts on the page (paint's [data-results] rule).
	if (view.contains(document.activeElement)) document.activeElement.blur();
	view.setAttribute("aria-busy", "true");
	afterRender = () => {
		view.removeAttribute("aria-busy");
		// A thread opens at its newest message, as a chat does.
		scrollTo(0, backToList ? state.listY : r.jobId ? document.documentElement.scrollHeight : 0);
		(r.jobId ? $("#job-title") : routeFocus(r.tab, r.section))?.focus({ preventScroll: true }); // on Settings the link you tapped is hidden now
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
			// The phone pauses this page while another app is in front: keep trying, unless the token is bad.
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
	const t = ev.target.closest("button, [data-close], [data-picker-close]");
	if (!t) return;
	const d = t.dataset;
	// The dialog itself is only hit outside its content: that is the backdrop.
	if (t.matches("dialog") && ev.target !== t) return;
	if ("pickFolder" in d) return openPicker(d.pickFolder);
	if ("browse" in d) return browseFolders(d.browse);
	if ("pick" in d) return usePickedFolder(d.pick) && render();
	if ("pickerClose" in d) return closePicker();
	if ("boardRefresh" in d) {
		state.boardFresh = true;
		// GitHub takes a moment, and the page may look the same after: this shows the tap was heard.
		view.setAttribute("aria-busy", "true");
		afterRender = () => view.removeAttribute("aria-busy");
		return render();
	}
	if ("boardLabel" in d) return (state.boardFilter.labels = toggled(state.boardFilter.labels, d.boardLabel)), render();
	if ("boardClear" in d) return (state.boardFilter = { q: "", labels: [] }), render();
	if ("boardAuto" in d) return autoPickSheet().catch((e) => notify(e.message, true));
	if (d.issue || d.startIssue) {
		const i = state.boardData?.issues.find((x) => String(x.number) === (d.issue || d.startIssue));
		return i && (d.issue ? issueSheet(i) : startIssueSheet(i));
	}
	if (d.pr || d.accept) {
		const p = state.boardData?.prs.find((x) => String(x.number) === (d.pr || d.accept));
		return p && (d.pr ? prSheet(p) : acceptSheet(p, state.boardData.methods, state.boardData.repo));
	}
	if (d.threadMerge) {
		const { board, repo } = state.threadPr ?? {};
		const p = board?.prs?.find((x) => String(x.number) === d.threadMerge);
		return p && acceptSheet(p, board.methods, repo, $("#thread-merge-method")?.value);
	}
	if (d.fixPr || d.fixReview || d.fixConflicts) {
		const p = state.boardData?.prs.find((x) => String(x.number) === (d.fixPr || d.fixReview || d.fixConflicts));
		return p && (d.fixPr ? fixSheet(p) : d.fixReview ? fixReviewSheet(p) : fixConflictsSheet(p));
	}
	if (d.doFixPr || d.doFixReview || d.doFixConflicts) {
		closeSheet();
		const run = await perform({ action: "fix-pr", profile: "crew", repo: state.boardData?.repo, pr: Number(d.doFixPr || d.doFixReview || d.doFixConflicts), sha: d.sha, ...(d.doFixReview && { reviews: true }), ...(d.doFixConflicts && { conflicts: true }) });
		return run && followRun(run.id);
	}
	if (d.prReady) {
		const run = await perform({ action: "pr-ready", profile: "crew", repo: state.boardData?.repo, pr: Number(d.prReady) });
		return run && followRun(run.id);
	}
	if (d.doMerge) {
		const method = $("#merge-method").value;
		closeSheet();
		const run = await perform({ action: "merge", profile: "crew", repo: d.repo, pr: Number(d.doMerge), sha: d.sha, method });
		if (state.threadPr) Object.assign(state.threadPr, { at: 0, fresh: true }); // the thread reads the PR again, past the cache
		return run && followRun(run.id);
	}
	if (d.doIssue) {
		const run = await perform(takeStartIssue(Number(d.doIssue)));
		return run && followRun(run.id);
	}
	if (d.jobsView) {
		state.jobsView = d.jobsView;
		setPref("jobsView", d.jobsView);
		return render();
	}
	// New job (#318): the right pane shows the composer until you open a thread. The address stays #jobs.
	if ("newJob" in d) {
		Object.assign(state, { composing: true, autoJobId: null });
		if ((location.hash || "#jobs") !== "#jobs") return void (location.hash = "#jobs"); // routeFocus puts the cursor in the task
		return render().then(() => $("#nj-task")?.focus());
	}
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
	if (d.confirm) return api(`/api/jobs/${d.id}`).then((j) => (cardStale(d, j) ? (notify("This job changed. Check it first.", true), render()) : confirm(d.confirm, j, d.scope)), (e) => notify(e.message, true));
	if (d.do) {
		const [reason, result] = [$("#reason")?.value.trim(), $("#result")?.value.trim()]; // result: a parked job's Go on (#101)
		const [costCap, pickMode] = [$("#cost-cap-unlimited")?.checked ? "unlimited" : $("#cost-cap")?.value, $("#pick-mode")?.value]; // #113, #381, #396 (the No job cap box): read before the sheet closes
		closeSheet();
		const once = $('input[name="grant-scope"]:checked')?.value === "once"; // a parked job's grant for this job only (#180)
		const run = await perform({ action: d.do, jobId: d.id, ...(reason && { reason }), ...(d.base && { base: d.base }), ...(d.asks && { asks: d.asks }), ...(once && { once: true }), ...(result && { result }), ...(d.post && { post: true }), ...(costCap && { costCap: costCap === "unlimited" ? costCap : Number(costCap) }), ...(pickMode && { pickMode }), ...(d.benchJobs && { jobs: d.benchJobs.split(",") }) });
		if (!run) return;
		if ((reason || result) && state.notes) delete state.notes[d.id]; // the note went with this answer
		await followRun(run.id);
		if (d.do === "delete") go("#jobs");
		return;
	}
	if (d.useModel) {
		const { id, level } = splitModel(d.useModel);
		const field = $(`#${d.useField}-model`);
		if (field.tagName === "SELECT" && ![...field.options].some((o) => o.value === id)) field.add(new Option(id, id)); // Pi may not list it
		field.value = id;
		$(`#${d.useField}-level`).value = level;
		return;
	}
	if (d.leave) return leaveChoice(d.leave);
	if ("saveSettings" in d) return (await saveSettingsForm()) && render();
	if ("removePrecedent" in d) return removePrecedent(d).then(render);
	if (d.board) {
		const run = await perform({ action: "board", repo: state.boardRepo, max: Number($("#b-max").value), dryRun: d.board === "dry", ...($("#b-pick-mode")?.value && { pickMode: $("#b-pick-mode").value }) });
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
	else if (id === "f-folder") state.filters.folder = ev.target.value;
	else if (id === "l-role") state.logFilters.role = ev.target.value;
	else if (id === "pr-base") state.prBase = ev.target.value;
	else if (id === "s-scope") state.settingsScope = ev.target.value;
	else if (id === "b-max") return void (state.boardMax = Number(ev.target.value));
	else if (id === "i-job") return void (state.improveJob = ev.target.value);
	else if (id === "nj-ci") {
		$("#nj-issues").checked = !ev.target.checked && state.jobDefaults.fileIssues;
		return updateJobNotice();
	} else if (id === "nj-engine" || id === "s-engine") return id === "s-engine" ? engineSwitched("s") : (engineSwitched("nj"), updateJobNotice());
	else if (["nj-skip", "nj-confirm", "nj-hooks", "nj-issues"].includes(id)) return updateJobNotice();
	else return;
	render();
});
let typing;
document.addEventListener("input", (ev) => {
	if (ev.target.id === "nj-task") Object.assign(state, { draftTask: ev.target.value, composing: true }); // a thread that comes to need you does not take the pane you type in
	if (ev.target.id === "picker-q") return paintPicker();
	const m = { "f-q": ["filters", "q"], "b-q": ["boardFilter", "q"], "l-q": ["logFilters", "q"], "l-job": ["logFilters", "jobId"], "l-repo": ["logFilters", "repo"] }[ev.target.id];
	if (!m) return;
	state[m[0]][m[1]] = ev.target.value.trim();
	clearTimeout(typing);
	typing = setTimeout(render, 350);
});

document.addEventListener("keydown", pickerKey);

// Esc, and the phone's back gesture, close a sheet with no click.
document.addEventListener("close", (ev) => {
	if (ev.target.matches?.("dialog.picker")) return closePicker();
	if (!ev.target.matches?.("dialog.sheet")) return;
	closeSheet();
	render();
}, true);
document.addEventListener("toggle", (ev) => {
	const key = ev.target.dataset?.step;
	if (key) state.openSteps[key] = ev.target.open;
}, true);
addEventListener("hashchange", showRoute);
matchMedia(SPLIT).addEventListener("change", () => render());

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
addEventListener("touchstart", (e) => { y0 = scrollY === 0 && !e.target.closest?.("[data-scroll]")?.scrollTop ? e.touches[0].clientY : null; }, { passive: true });
addEventListener("touchmove", (e) => { if (y0 !== null) $("#ptr").hidden = e.touches[0].clientY - y0 < 80; }, { passive: true });
addEventListener("touchend", (e) => {
	if (y0 !== null && e.changedTouches[0].clientY - y0 >= 80) render();
	$("#ptr").hidden = true;
	y0 = null;
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
markTab(state.tab);
api("/api/config").then((c) => (state.config = c)).catch(() => {}).finally(() => {
	showBanner();
	render();
	live();
});
// The composer started a job: its output, as for every other action.
window.addEventListener("crew:follow", (ev) => followRun(ev.detail));
// A part of a page that loads later (the PR branch list) asks for a render; a sheet or picker on screen is left alone.
window.addEventListener("crew:render", () => {
	if ($("#sheet-root").innerHTML || $("#picker-root").innerHTML) state.renderAfterSheet = true;
	else render();
});
setInterval(() => !$("#sheet-root").innerHTML && !$("#picker-root").innerHTML && state.tab !== "system" && state.tab !== "settings" && render(), 30_000);
