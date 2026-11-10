// The rows of "Files that need a person" in Settings: add, remove, and check each path as you type, with crew's own rule (#149).
// The decisions are pure functions in riskmap.js, where the tests reach them; this file only reads and changes the page.
import { $, api, closeSheet, notify, redrawKeepingChanges, sheet, state } from "/core.js";
import { openPicker } from "/picker.js";
import { addProblem, dropNote, excludeSheet, nextExclude, pathRow, pathsToSave, scopeChoice } from "/riskmap.js";

/** Rows added on this page get ids after the ones the screen drew. */
let added = 1000;
const rows = () => [...document.querySelectorAll("[data-rm-path]")];

/** An added or removed row is a change you did not save: Settings marks the section and asks before you leave (#264). */
const rowsChanged = () => $("#rm-rows").dispatchEvent(new Event("input", { bubbles: true }));

/** "Path 1", "Path 2" ... in the order on screen, after a row is added or removed: an added row's id number is not its place. */
const renumber = () => rows().forEach((r, i) => r.setAttribute("aria-label", `Path ${i + 1}`));

/** Asks the server why each path cannot be saved (POST /api/globs): the rule lives in src/settings.ts only. Null for a good one. */
async function problemsOf(paths) {
	if (!paths.length) return [];
	return (await api("/api/globs", { globs: paths })).problems;
}

function showProblem(input, problem) {
	const out = document.getElementById(input.getAttribute("aria-describedby").split(" ")[0]);
	out.textContent = problem ?? "";
	if (problem) input.setAttribute("aria-invalid", "true");
	else input.removeAttribute("aria-invalid");
}

/** A failed check (offline, a wrong token) says so where you look; Save paths still goes to the server, which checks again. */
const checkFailed = (e) => ($("#rm-error").textContent = `Could not check the paths: ${e.message}`);

async function checkRow(input) {
	try {
		const sent = input.value;
		const [problem] = await problemsOf([sent]);
		// An answer for older text is stale; an empty row is dropped on save, not an error.
		if (input.isConnected && input.value === sent) showProblem(input, sent.trim() ? problem : null);
	} catch (e) {
		checkFailed(e);
	}
}

async function addPath() {
	const input = $("#rm-add");
	const sent = input.value;
	let problem;
	try {
		problem = addProblem(sent, (await problemsOf([sent]))[0], rows().map((r) => r.value));
	} catch (e) {
		return checkFailed(e);
	}
	if (input.value !== sent) return; // typed on while the check ran: that text is not checked, so it stays in the box
	showProblem(input, problem);
	if (problem) return input.focus();
	$("#rm-none")?.remove();
	$("#rm-rows").insertAdjacentHTML("beforeend", pathRow(sent.trim(), added++));
	renumber();
	input.value = "";
	rowsChanged();
	input.focus();
}

function removePath(button) {
	const row = button.closest(".rm-row");
	const next = row.nextElementSibling?.querySelector("[data-rm-path]") ?? row.previousElementSibling?.querySelector("[data-rm-path]") ?? $("#rm-add");
	row.remove();
	renumber();
	rowsChanged();
	next.focus(); // the focus stays in the list, not on the page's top
}

/**
 * The paths to save, blank rows left out, or why the save must wait. Every row is checked again first. When the check itself
 * cannot run, the paths go to the server anyway: its own check (cleanGlobs) refuses a bad one, and that error shows.
 */
export async function riskPathsToSave() {
	const inputs = rows().filter((r) => r.value.trim());
	let problems = [];
	try {
		problems = await problemsOf(inputs.map((r) => r.value));
		inputs.forEach((r, i) => showProblem(r, problems[i]));
	} catch {
		problems = [];
	}
	return pathsToSave(inputs.map((r) => r.value), problems, $("#rm-add").value);
}

/**
 * Saves the scope's built-in entries to leave out (#143), with Remove (`add`, after the confirm sheet) or Put back. On its own, as
 * the paths are: it never sends, and never clears, the rows above. `state.riskExcluded`: what the screen showed (GET /api/settings).
 */
async function saveExclude(globs, add) {
	if (saving) return notify(SAVING); // a repaint during the save drew fresh buttons with no aria-disabled: say why nothing happened (#167)
	saving = true;
	// One save at a time: a second tap would send a list made before the first one saved. aria-disabled keeps the focus on the button.
	const buttons = [...document.querySelectorAll("[data-rm-exclude], [data-rm-putback]")];
	buttons.forEach((b) => b.setAttribute("aria-disabled", "true"));
	const excluded = state.riskExcluded ?? { global: [], folder: [] };
	const own = state.riskScope ? excluded.folder : excluded.global;
	try {
		const answer = await api("/api/settings", { tier2Exclude: nextExclude(own, globs, add), ...(state.riskScope ? { repo: state.riskScope } : {}) });
		state.riskExcluded = answer.excluded;
		notify((add ? `Removed ${globs.join(" and ")} from the built-in list.` : `Put back ${globs.join(" and ")}.`) + dropNote(answer.dropped));
	} catch (e) {
		notify(e.message, true);
	} finally {
		saving = false;
		buttons.forEach((b) => b.removeAttribute("aria-disabled"));
	}
	redrawKeepingChanges(); // drawn again from the server; unsaved changes elsewhere on Settings come back
	window.dispatchEvent(new Event("crew:render"));
}
let saving = false;
const SAVING = "A save is still running; try again in a moment";

/** One wait per row, so typing in the next row does not cancel this one's check. */
const typing = new WeakMap();
document.addEventListener("input", (ev) => {
	if (ev.target.matches?.("[data-rm-path]")) {
		ev.target.closest(".rm-row").querySelector("[data-rm-remove]").setAttribute("aria-label", `Remove ${ev.target.value.trim()}`);
		clearTimeout(typing.get(ev.target));
		typing.set(ev.target, setTimeout(() => checkRow(ev.target), 300));
	} else if (ev.target.id === "rm-add") showProblem(ev.target, null);
});

document.addEventListener("keydown", (ev) => {
	if (ev.target.id === "rm-add" && ev.key === "Enter") {
		ev.preventDefault();
		addPath();
	}
});

document.addEventListener("click", (ev) => {
	const t = ev.target.closest("button");
	if (t?.dataset.rmRemove !== undefined) removePath(t);
	else if (t && "rmAdd" in t.dataset) addPath();
	else if (t?.getAttribute("aria-disabled") === "true") return notify(SAVING); // a Remove or Put back is saving
	else if (t?.dataset.rmExclude) sheet(excludeSheet(JSON.parse(t.dataset.rmExclude), state.riskScope ?? ""));
	else if (t?.dataset.rmExcludeConfirm) {
		closeSheet();
		saveExclude(JSON.parse(t.dataset.rmExcludeConfirm), true);
	} else if (t?.dataset.rmPutback) saveExclude(JSON.parse(t.dataset.rmPutback), false); // puts a guard back: no sheet
});

document.addEventListener("change", (ev) => {
	if (ev.target.name !== "rm-scope-kind") return;
	const next = scopeChoice(ev.target.value, state.riskLastFolder, [...($("#rm-scope")?.options ?? [])].map((o) => o.value));
	if (next.pick) {
		$("#rm-scope-all").checked = true; // stays true to what is on screen if the picker is cancelled
		return openPicker("risk");
	}
	state.riskScope = next.scope;
	window.dispatchEvent(new Event("crew:render"));
});
