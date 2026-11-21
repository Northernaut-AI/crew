// The Board's label sheet (DOM side). The checkboxes change the filter at once; the sheet's close draws the board again (app.js).
import { $, sheet, state } from "/core.js";
import { labelSheetHtml, toggled } from "/board-filter.js";

document.addEventListener("click", (ev) => {
	const t = ev.target.closest("button");
	if (t?.matches("[data-board-labels]")) sheet(labelSheetHtml(state.boardData?.issues ?? [], state.boardFilter.labels));
	if (t?.matches("[data-bl-clear]")) {
		state.boardFilter.labels = [];
		for (const box of document.querySelectorAll("input[data-bl]")) box.checked = false;
	}
});

document.addEventListener("change", (ev) => {
	if (ev.target.matches?.("input[data-bl]")) state.boardFilter.labels = toggled(state.boardFilter.labels, ev.target.dataset.bl);
});

/** Typing hides the rows that do not match, and a group with no row left. */
document.addEventListener("input", (ev) => {
	if (ev.target.id !== "bl-q") return;
	const q = ev.target.value.trim().toLowerCase();
	for (const row of document.querySelectorAll(".bl-row")) row.hidden = !row.textContent.toLowerCase().includes(q);
	for (const g of document.querySelectorAll(".bl-group")) g.hidden = !g.querySelector(".bl-row:not([hidden])");
	$(".bl-none").hidden = !!document.querySelector(".bl-row:not([hidden])");
});
