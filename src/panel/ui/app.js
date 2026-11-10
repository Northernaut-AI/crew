import { splitModel } from "/models.js";
import { esc, filingFlags, linkify, parseRoute, routeFor } from "/render.js";
import { $, api, closeSheet, notify, perform, setPref, sheet, showBanner, showWaiting, SPLIT, state, token, view, viewHeading } from "/core.js";
import { cardStale, navTab, RAIL } from "/inbox.js";
import { acceptSheet, autoPickSheet, fixConflictsSheet, fixReviewSheet, fixSheet, issueSheet, prSheet, startIssueSheet, takeStartIssue } from "/board.js";
import { browseFolders, closePicker, openPicker, paintPicker, pickerKey, rememberFolder, usePickedFolder } from "/picker.js";
import { confirm, newJobSheet, SCREENS, updateJobNotice } from "/screens.js";
import { engineSwitched, JOB_ROLES, readModelRows, removePrecedent, saveRiskMapForm, saveSettingsForm, skipFlags } from "/settings.js";

let painted = null;

function focusKey(el) {
	if (el.id) return `#${CSS.escape(el.id)}`;
	if (el.matches("a[href]")) return `a[href="${CSS.escape(el.getAttribute("href"))}"]`;
	// Every inbox card has the same action: the job id tells them apart.
	if (el.dataset.confirm) return `[data-confirm="${CSS.escape(el.dataset.confirm)}"][data-id="${CSS.escape(el.dataset.id ?? "")}"]`;
	for (const attr of ["data-run", "data-jobs-view", "data-folder", "data-pick-folder", "data-board-auto", "data-board-refresh"]) if (el.hasAttribute(attr)) return `[${attr}="${CSS.escape(el.getAttribute(attr))}"]`;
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
	const next = document.createElement("template");
	next.innerHTML = html;
	const fresh = next.content.querySelectorAll("[data-results]");
	const old = [...view.querySelectorAll("[data-results]")];
	const inControl = active?.matches("input, select, textarea") && view.contains(active) && !old.some((o) => o.contains(active));
	if (inControl && old.length && old.length === fresh.length) old.forEach((o, i) => o.replaceWith(fresh[i]));
	else {
		view.replaceChildren(next.content);
		if (key) (view.querySelector(key) ?? viewHeading())?.focus({ preventScroll: true });
	}
	for (const [name, top, left] of scrolled) {
		const el = view.querySelector(`[data-scroll="${name}"]`);
		if (el) el.scrollTo(left, top);
	}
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
		paint(html);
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

function markTab(tab) {
	for (const b of document.querySelectorAll("[data-tab]")) {
		if (b.dataset.tab === navTab(tab, matchMedia(RAIL).matches)) b.setAttribute("aria-current", "page"); // shortcut: not re-marked when the window crosses RAIL, until the next route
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
		if (r.jobId || r.tab === "settings") $(r.jobId ? "#job-title" : `#s-head-${r.section || "home"}`)?.focus({ preventScroll: true }); // a section's title: the link you tapped is hidden now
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
	if ("boardAuto" in d) return autoPickSheet().catch((e) => notify(e.message, true));
	if (d.issue || d.startIssue) {
		const i = state.boardData?.issues.find((x) => String(x.number) === (d.issue || d.startIssue));
		return i && (d.issue ? issueSheet(i) : startIssueSheet(i));
	}
	if (d.pr || d.accept) {
		const p = state.boardData?.prs.find((x) => String(x.number) === (d.pr || d.accept));
		return p && (d.pr ? prSheet(p) : acceptSheet(p, state.boardData.methods));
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
		const run = await perform({ action: "merge", profile: "crew", repo: state.boardData?.repo, pr: Number(d.doMerge), sha: d.sha, method });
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
	if ("folder" in d) {
		state.filters.folder = d.folder;
		return render();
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
	if ("back" in d) return go("#jobs");
	if (d.confirm) return api(`/api/jobs/${d.id}`).then((j) => (cardStale(d, j) ? (notify("This job changed. Check it first.", true), render()) : confirm(d.confirm, j)), (e) => notify(e.message, true));
	if (d.do) {
		const [reason, result] = [$("#reason")?.value.trim(), $("#result")?.value.trim()]; // result: a parked job's Go on (#101)
		const costCap = $("#cost-cap")?.value;
		closeSheet();
		const once = $('input[name="grant-scope"]:checked')?.value === "once"; // a parked job's grant for this job only (#180)
		const run = await perform({ action: d.do, jobId: d.id, ...(reason && { reason }), ...(d.base && { base: d.base }), ...(d.asks && { asks: d.asks }), ...(once && { once: true }), ...(result && { result }), ...(d.post && { post: true }), ...(costCap && { costCap: Number(costCap) }), ...(d.benchJobs && { jobs: d.benchJobs.split(",") }) });
		if (!run) return;
		await followRun(run.id);
		if (d.do === "delete") go("#jobs");
		return;
	}
	if ("newJob" in d) return newJobSheet();
	if (d.useModel) {
		const { id, level } = splitModel(d.useModel);
		$(`#${d.useField}-model`).value = id;
		$(`#${d.useField}-level`).value = level;
		return;
	}
	if ("saveSettings" in d) return (await saveSettingsForm()) && render();
	if ("removePrecedent" in d) return removePrecedent(d).then(render);
	if ("saveRiskmap" in d) return (await saveRiskMapForm()) && render();
	if ("startJob" in d) {
		const task = $("#nj-task").value.trim();
		const repo = $("#nj-repo").value.trim();
		const ci = $("#nj-ci").checked;
		const skip = !!$("#nj-skip")?.checked;
		const issue = ci ? $("#nj-issue").value.trim() : "";
		const cap = $("#nj-cap").value.trim();
		const { models, error: modelError } = readModelRows("nj", JOB_ROLES);
		const flags = {
			...(issue ? { issue } : { task }),
			...(ci ? { confirmPr: $("#nj-confirm").checked, runHooks: $("#nj-hooks").checked } : {}),
			...filingFlags(ci, $("#nj-issues").checked),
			...(ci ? {} : skipFlags("nj", state.jobDefaults.api)), // a default stays the CLI's, with its own gate proof; another engine sends what it shows
			...(!ci && $("#nj-base").value.trim() ? { base: $("#nj-base").value.trim() } : {}),
			...(!ci && $("#nj-engine")?.value ? { engine: $("#nj-engine").value } : {}), // "": Default, no --engine
			...(models && Object.keys(models).length ? { models } : {}),
			...(cap ? { costCap: Number(cap) } : {}),
		};
		const problem = (message, field) => {
			$("#nj-error").textContent = message;
			for (const f of [$("#nj-task"), $("#nj-repo")]) f.toggleAttribute("aria-invalid", f === field);
			field?.focus();
		};
		if (!task && !issue) return problem("Say what crew should do.", $("#nj-task"));
		if (!repo) return problem("Choose a folder, or give the repo's absolute path.", $("#nj-repo"));
		if (modelError) return problem(modelError);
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
		rememberFolder(repo);
		closeSheet();
		return followRun(run.id);
	}
	if (d.board) {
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
	else if (id === "s-scope") state.settingsScope = ev.target.value;
	else if (id === "rm-scope") state.riskScope = ev.target.value;
	else if (id === "b-max") return void (state.boardMax = Number(ev.target.value));
	else if (id === "i-job") return void (state.improveJob = ev.target.value);
	else if (id === "nj-ci") {
		$("#nj-issues").checked = !ev.target.checked && state.jobDefaults.fileIssues;
		return updateJobNotice();
	} else if (id === "nj-engine" || id === "s-engine") return id === "s-engine" ? engineSwitched("s") : (engineSwitched("nj"), updateJobNotice());
	else if (["nj-skip", "nj-confirm", "nj-hooks", "nj-issues", "nj-skip-plan", "nj-skip-push"].includes(id)) return updateJobNotice();
	else return;
	render();
});
let typing;
document.addEventListener("input", (ev) => {
	if (ev.target.id === "nj-task") state.draftTask = ev.target.value;
	if (ev.target.id === "picker-q") return paintPicker();
	const m = { "f-q": ["filters", "q"], "l-q": ["logFilters", "q"], "l-job": ["logFilters", "jobId"], "l-repo": ["logFilters", "repo"] }[ev.target.id];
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
// A part of a page that loads later (the PR branch list) asks for a render; a sheet or picker on screen is left alone.
window.addEventListener("crew:render", () => {
	if ($("#sheet-root").innerHTML || $("#picker-root").innerHTML) state.renderAfterSheet = true;
	else render();
});
setInterval(() => !$("#sheet-root").innerHTML && !$("#picker-root").innerHTML && state.tab !== "system" && state.tab !== "settings" && render(), 30_000);
