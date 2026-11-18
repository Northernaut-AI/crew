// The buttons of the "House rules" section (#272): count as you type, Import, Save, Remove the override. The decisions are pure functions
// in house-rules.js, where the tests reach them; this file only reads and changes the page.
import { $, api, notify, redrawKeepingChanges, state } from "/core.js";
import { countLine, overrideRemoval, rulesToSave } from "/house-rules.js";

const limit = () => Number($("#hr-text").dataset.limit);

function showCount() {
	const c = countLine($("#hr-text").value.length, limit());
	$("#hr-count").textContent = c.text;
	$("#hr-count").className = c.over ? "bad-text" : "muted";
}

/** The folder on screen is Settings' Applies to; the server answers for it again after a save. */
const redraw = () => {
	redrawKeepingChanges();
	window.dispatchEvent(new Event("crew:render"));
};

async function save(body, done) {
	$("#hr-error").textContent = "";
	try {
		await api("/api/settings", body);
		notify(done);
		redraw();
	} catch (e) {
		if (e.auth) throw e;
		$("#hr-error").textContent = e.message;
	}
}

/** Import: the server reads ~/.claude/CLAUDE.md only for this tap. The text goes into the box for you to trim; nothing is saved. */
async function importFile() {
	$("#hr-error").textContent = "";
	try {
		const { text } = await api("/api/house-rules/import", {});
		$("#hr-text").value = text;
		showCount();
		notify("Imported into the box. Review and trim it, then save.");
	} catch (e) {
		if (e.auth) throw e;
		$("#hr-error").textContent = e.message;
	}
}

document.addEventListener("input", (ev) => {
	if (ev.target.id === "hr-text") showCount();
});

document.addEventListener("click", (ev) => {
	const t = ev.target.closest?.("button");
	if (!t || !("hrSave" in t.dataset || "hrRemove" in t.dataset || "hrImport" in t.dataset)) return;
	if ("hrImport" in t.dataset) return void importFile();
	if ("hrRemove" in t.dataset) return void save(overrideRemoval(state.settingsScope), "Override removed. This folder uses the rules for all folders again.");
	const { body, problem } = rulesToSave($("#hr-text").value, state.settingsScope ?? "", limit());
	if (problem) $("#hr-error").textContent = problem;
	else save(body, state.settingsScope ? "Saved for this folder only." : "Saved for all folders.");
});
