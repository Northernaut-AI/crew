// The buttons of the "Skills and plugins" section (#346, ADR 0038): load when the section opens, search as you type, Add, Remove, Update and
// Import all. The decisions and the markup are pure functions in claude-skills.js, where the tests reach them; this file reads and changes
// the page. It saves through POST /api/claude-skills only, by names: never through the general settings save, never a folder.
import { $, api, closeSheet, notify, sheet, state, view } from "/core.js";
import { importSheet, importSummary, resultNote, skillsBody, skillsList } from "/claude-skills.js";
import { esc } from "/render.js";

let data = null;
let query = "";
let filter = "all";

const body = () => $("#sk-body");
const fail = (e) => {
	if (e.auth) throw e;
	$("#sk-error").textContent = e.message;
};

function paint() {
	const el = body();
	if (el && data) el.innerHTML = skillsBody(data, query, filter);
}

/** The section opened and its place on the page is empty: read ~/.claude now (never on every Settings load). */
async function load() {
	const el = body();
	if (!el || el.dataset.loaded || view.dataset.sec !== "skills") return;
	el.dataset.loaded = "1";
	try {
		data = await api("/api/claude-skills");
		paint();
	} catch (e) {
		if (e.auth) throw e;
		el.innerHTML = `<p class="bad-text">${esc(e.message)}</p><button class="btn" type="button" data-sk-retry>Try again</button>`;
	}
}

/** Names go to the server; the page is drawn again from what it answers, so a skipped entry shows its reason. */
async function save(update, button) {
	$("#sk-error").textContent = "";
	if (button) button.disabled = true;
	try {
		const result = await api("/api/claude-skills", update);
		state.settingsShown = null; // the list's "N skills allowed" is read again
		notify(resultNote(result), result.skipped.length > 0);
		data = await api("/api/claude-skills");
		paint();
	} catch (e) {
		if (button) button.disabled = false;
		fail(e);
	}
}

new MutationObserver(() => void load()).observe(view, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-sec"] });
void load();

document.addEventListener("input", (ev) => {
	if (!ev.target.matches?.("[data-sk-search]") || !data) return;
	query = ev.target.value;
	$("#sk-list").innerHTML = skillsList(data, query, filter);
});

document.addEventListener("click", (ev) => {
	const t = ev.target.closest?.("button");
	if (!t) return;
	const d = t.dataset;
	if ("skFilter" in d) {
		filter = d.skFilter;
		paint();
	} else if ("skRetry" in d) {
		body().dataset.loaded = "";
		void load();
	} else if ("skAdd" in d) void save({ add: [d.skAdd] }, t);
	else if ("skRemove" in d) void save({ remove: [d.skRemove] }, t);
	else if ("skUpdate" in d) void save({ update: [d.skUpdate] }, t);
	else if ("skImport" in d && data) sheet(importSheet(importSummary(data.found)));
	else if ("skConfirm" in d && data) {
		const { add } = importSummary(data.found);
		closeSheet();
		void save({ add });
	}
});
