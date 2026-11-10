import { esc, isWaiting, parseRoute, skipsOf, stalled, statusChip } from "/render.js";
import { navTab, RAIL } from "/inbox.js";

const $ = (s, r = document) => r.querySelector(s);
const view = $("#view");
const state = { tab: "jobs", jobId: null, filters: { status: "", q: "", folder: "" }, logFilters: { role: "", jobId: "", repo: "", q: "" }, config: { repos: [] }, offline: false, openSteps: {} };

// ---- token: arrives once in the URL fragment (never sent to the server), then lives in localStorage ----
const frag = new URLSearchParams(location.hash.slice(1));
if (frag.get("token")) {
	localStorage.setItem("crew.token", frag.get("token"));
	history.replaceState(null, "", location.pathname);
}
Object.assign(state, parseRoute(location.hash));
const token = () => localStorage.getItem("crew.token") || "";

/** A choice remembered on this device. Storage can be blocked: the page then works, and forgets. */
function pref(key) {
	try {
		return localStorage.getItem(`crew.${key}`) ?? "";
	} catch {
		return "";
	}
}
function setPref(key, value) {
	try {
		localStorage.setItem(`crew.${key}`, value);
	} catch {
		// nothing to do: the choice lasts until the page reloads
	}
}
Object.assign(state, { jobsView: pref("jobsView") || "status", boardRepo: pref("boardRepo") });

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

function showBanner() {
	banner(state.offline ? "Cannot reach the panel." : state.config.allowPlain ? "--allow-plain is on: New job can start agents with NO permission gate." : "", !state.offline && !!state.config.allowPlain);
}

const chip = (status) => {
	const c = statusChip(status);
	return `<span class="chip ${c.tone}">${esc(c.text)}</span>`;
};
/** What no person approved on this job. */
const skipChip = (j) => {
	const { plan, push } = skipsOf(j);
	const text = plan && push ? "no approvals" : plan ? "plan not approved" : push ? "push not approved" : "";
	return text ? `<span class="chip attention">${text}</span>` : "";
};
const stuckChip = (j) => (stalled(j) ? `<span class="chip attention">Stuck?</span>` : "");
const short = (p) => String(p ?? "").split(/[\\/]/).filter(Boolean).slice(-2).join("/");
const time = (t) => (t ? new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
/** The list and the job side by side, from a small tablet up. app.js re-renders when this changes. */
const SPLIT = "(min-width: 768px)";
const isSplit = () => matchMedia(SPLIT).matches;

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
	// The button that opened it can be gone (its card left Needs you while the sheet was open): the focus goes to the heading, not the body.
	if (document.activeElement === document.body) viewHeading()?.focus({ preventScroll: true });
	$("#sheet-root").innerHTML = "";
	// A part of the page that loaded while the sheet was open (the PR branch list) shows now.
	if (state.renderAfterSheet) {
		state.renderAfterSheet = false;
		window.dispatchEvent(new Event("crew:render"));
	}
}

async function perform(req, onError = (message) => notify(message, true)) {
	try {
		const { run } = await api("/api/actions", req);
		notify(`Started ${run.action}${run.jobId ? ` for ${run.jobId}` : ""}.`);
		return run;
	} catch (e) {
		onError(e.message);
		return null;
	}
}

/** Settings is drawn again from the server on the next render, and what you typed and did not save comes back (#238). Saving everything sets `settingsShown` to null instead. */
function redrawKeepingChanges() {
	if (state.settingsShown) state.settingsShown.stale = true;
}

/** The screen's first heading, made focusable: where the focus goes when the control that had it is gone (a card that left Needs you). */
function viewHeading() {
	const h = view.querySelector("h2, h1");
	h?.setAttribute("tabindex", "-1");
	return h;
}

/** A switch's value to save, only when the person changed it (`data-initial`): a default never becomes an explicit value (#188, fix round 2). */
export const changedSwitch = (id, key) => ($(`#${id}`).checked === ($(`#${id}`).dataset.initial === "1") ? {} : { [key]: $(`#${id}`).checked });

/** The tab's waiting count and the page title. A push approval that waits for its summary (`held`, #182) is not counted until then. Moved from app.js for its file limit. */
function showWaiting(jobs, held = []) {
	const n = jobs.filter((j) => isWaiting(j) && !held.includes(j.id)).length;
	const badge = $("#waiting");
	badge.hidden = !n;
	badge.innerHTML = `${n}<span class="sr"> waiting</span>`;
	document.title = n ? `(${n}) crew panel` : "crew panel";
	// Said once when the count changes, not at every refresh, and never on the first paint.
	const live = $("#live");
	if (live.dataset.n !== undefined && live.dataset.n !== String(n)) live.textContent = n ? `${n} ${n === 1 ? "job needs" : "jobs need"} you.` : "Nothing needs you now.";
	live.dataset.n = String(n);
}

/** The nav item of a screen, marked as current; again when the window crosses RAIL, where Tools shows or hides. Moved from app.js for its file limit. */
function markTab(tab) {
	for (const b of document.querySelectorAll("[data-tab]")) {
		if (b.dataset.tab === navTab(tab, matchMedia(RAIL).matches)) b.setAttribute("aria-current", "page");
		else b.removeAttribute("aria-current");
	}
}
matchMedia(RAIL).addEventListener("change", () => markTab(state.tab));

export { $, api, banner, chip, closeSheet, markTab, isSplit, SPLIT, notify, perform, pref, redrawKeepingChanges, setPref, sheet, short, showBanner, showWaiting, skipChip, state, stuckChip, time, token, view, viewHeading };
