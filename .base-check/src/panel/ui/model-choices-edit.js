// Add model and Remove in Settings, Models, Let the AI pick models. The rows are a view of each role's hidden list (model-choices.js):
// every change writes the list back and sends an input event, so the unsaved check and Save changes see it. Pure parts are in model-choices.js.
import { countLine, expandRow, groupChoices, MAX_MODEL_CHOICES, pickRow } from "/model-choices.js";

const rowsOf = (card) => [...card.querySelectorAll(".pick-row")];
const rowValue = (row) => ({ id: row.querySelector("[data-choice-model]").value.trim(), levels: [...row.querySelectorAll("[data-choice-level]:checked")].map((c) => c.value) });
// A row counts each chosen level, also before it has a model: a model chosen later cannot take the list over the limit.
const chosen = (card) => rowsOf(card).reduce((n, row) => n + rowValue(row).levels.length, 0);

/** Draws a role's rows from `{ id, levels }` rows. A row with no id is still to choose. */
function draw(card, rows) {
	card.querySelector(".pick-rows").innerHTML = rows.map((r, i) => pickRow(card.dataset.choiceRole, i + 1, r, JSON.parse(card.dataset.models))).join("");
}

/** Writes the rows into the hidden list, and the count and Add model follow. */
function sync(card) {
	const entries = [...new Set(rowsOf(card).flatMap((row) => expandRow(rowValue(row))))];
	const box = card.querySelector("textarea");
	box.value = entries.join("\n");
	card.querySelector("[data-choice-count]").textContent = countLine(entries.length);
	card.querySelector("[data-choice-add]").disabled = chosen(card) >= MAX_MODEL_CHOICES;
	box.dispatchEvent(new Event("input", { bubbles: true }));
}

/** After a redraw put the hidden lists back (settings.js restoreUnsaved): the rows show them again. */
export function drawPickRows() {
	for (const card of document.querySelectorAll("[data-choice-role]")) {
		draw(card, groupChoices(card.querySelector("textarea").value.split("\n").filter(Boolean)));
		sync(card);
	}
}

document.addEventListener("click", (ev) => {
	const add = ev.target.closest?.("[data-choice-add]");
	const remove = ev.target.closest?.("[data-choice-remove]");
	const card = (add ?? remove)?.closest("[data-choice-role]");
	if (!card) return;
	const rows = rowsOf(card).map(rowValue);
	card.querySelector("[data-choice-note]").textContent = "";
	if (add) {
		draw(card, [...rows, { id: "", levels: [""] }]);
		rowsOf(card).at(-1).querySelector("[data-choice-model]").focus();
	} else {
		const at = rowsOf(card).indexOf(remove.closest(".pick-row"));
		draw(card, rows.filter((_, i) => i !== at));
		(rowsOf(card)[Math.min(at, rows.length - 2)]?.querySelector("[data-choice-remove]") ?? card.querySelector("[data-choice-add]")).focus(); // the focus stays in the list
	}
	sync(card);
});

for (const type of ["change", "input"]) document.addEventListener(type, (ev) => {
	const target = ev.target;
	if (!target.matches?.("[data-choice-model], [data-choice-level]")) return;
	const card = target.closest("[data-choice-role]");
	const note = card.querySelector("[data-choice-note]");
	if (target.matches("[data-choice-level]")) {
		if (type === "input") return; // a checkbox sends both: the change is the one that counts
		const over = chosen(card) > MAX_MODEL_CHOICES;
		if (over) target.checked = false;
		note.textContent = over ? `A role takes at most ${MAX_MODEL_CHOICES} choices (a model and a level each). Clear one first.` : "";
	}
	sync(card);
});
