// The built-in list's Remove and Put back in Settings, Tier 2 files (#143): each saves at once, Remove after a confirm sheet. Your own
// files and folders are a text box that Save changes saves (ADR 0034). The decisions are pure functions in riskmap.js, where the tests reach them.
import { api, closeSheet, notify, redrawKeepingChanges, sheet, state } from "/core.js";
import { dropNote, excludeSheet, nextExclude } from "/riskmap.js";

/**
 * Saves the scope's built-in entries to leave out (#143), with Remove (`add`, after the confirm sheet) or Put back. On its own: it
 * never sends, and never clears, the fields of Save changes. `state.riskExcluded`: what the screen showed (GET /api/settings).
 */
async function saveExclude(globs, add) {
	if (saving) return notify(SAVING); // a repaint during the save drew fresh buttons with no aria-disabled: say why nothing happened (#167)
	saving = true;
	// One save at a time: a second tap would send a list made before the first one saved. aria-disabled keeps the focus on the button.
	const buttons = [...document.querySelectorAll("[data-rm-exclude], [data-rm-putback]")];
	buttons.forEach((b) => b.setAttribute("aria-disabled", "true"));
	const excluded = state.riskExcluded ?? { global: [], folder: [] };
	const scope = state.settingsScope ?? "";
	try {
		const answer = await api("/api/settings", { tier2Exclude: nextExclude(scope ? excluded.folder : excluded.global, globs, add), ...(scope ? { repo: scope } : {}) });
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

// `toggle` does not bubble: capture it. The list of paths stays open through the redraw that a check or uncheck causes.
document.addEventListener("toggle", (ev) => { if (ev.target.id === "rm-apply") state.riskOpen = ev.target.open; }, true);

document.addEventListener("click", (ev) => {
	const t = ev.target.closest("button, input[data-rm-exclude], input[data-rm-putback]");
	if (t?.type === "checkbox") ev.preventDefault(); // the box does not flip here: the page is drawn again from the saved list, and Cancel leaves it checked
	if (t?.getAttribute("aria-disabled") === "true" && (t.dataset.rmExclude || t.dataset.rmPutback)) return notify(SAVING); // a Remove or Put back is saving
	if (t?.dataset.rmExclude) sheet(excludeSheet(JSON.parse(t.dataset.rmExclude), state.settingsScope ?? ""));
	else if (t?.dataset.rmExcludeConfirm) {
		closeSheet();
		saveExclude(JSON.parse(t.dataset.rmExcludeConfirm), true);
	} else if (t?.dataset.rmPutback) saveExclude(JSON.parse(t.dataset.rmPutback), false); // puts a guard back: no sheet
});
