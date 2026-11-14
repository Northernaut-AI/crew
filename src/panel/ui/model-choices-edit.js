// Add model and Remove in Settings, Models, Let the AI pick models. The rows are a view of each role's hidden list (model-choices.js):
// every change writes the list back and sends an input event, so the unsaved check and Save changes see it. Pure parts are in model-choices.js.
import { countLine, MAX_MODEL_CHOICES, pickRow } from "/model-choices.js";
import { joinModel } from "/models.js";

const rowsOf = (card) => [...card.querySelectorAll(".pick-row")];
const rowModel = (row) => joinModel(row.querySelector("[data-choice-model]").value, row.querySelector("[data-choice-level]").value);

/** Draws a role's rows from a list of models. An empty entry is a row still to choose. */
function draw(card, models) {
	card.querySelector(".pick-rows").innerHTML = models.map((m, i) => pickRow(card.dataset.choiceRole, i + 1, m, JSON.parse(card.dataset.models))).join("");
}

/** Writes the rows into the hidden list, and the count and Add model follow. */
function sync(card) {
	const rows = rowsOf(card);
	const box = card.querySelector("textarea");
	box.value = rows.map(rowModel).filter(Boolean).join("\n");
	card.querySelector("[data-choice-count]").textContent = countLine(new Set(box.value.split("\n").filter(Boolean)).size);
	card.querySelector("[data-choice-add]").disabled = rows.length >= MAX_MODEL_CHOICES;
	box.dispatchEvent(new Event("input", { bubbles: true }));
}

/** After a redraw put the hidden lists back (settings.js restoreUnsaved): the rows show them again. */
export function drawPickRows() {
	for (const card of document.querySelectorAll("[data-choice-role]")) {
		draw(card, card.querySelector("textarea").value.split("\n").filter(Boolean));
		sync(card);
	}
}

document.addEventListener("click", (ev) => {
	const add = ev.target.closest?.("[data-choice-add]");
	const remove = ev.target.closest?.("[data-choice-remove]");
	const card = (add ?? remove)?.closest("[data-choice-role]");
	if (!card) return;
	const models = rowsOf(card).map(rowModel);
	if (add) {
		draw(card, [...models, ""]);
		rowsOf(card).at(-1).querySelector("[data-choice-model]").focus();
	} else {
		const at = rowsOf(card).indexOf(remove.closest(".pick-row"));
		draw(card, models.filter((_, i) => i !== at));
		(rowsOf(card)[Math.min(at, models.length - 2)]?.querySelector("[data-choice-remove]") ?? card.querySelector("[data-choice-add]")).focus(); // the focus stays in the list
	}
	sync(card);
});

for (const type of ["change", "input"]) document.addEventListener(type, (ev) => {
	if (ev.target.matches?.("[data-choice-model], [data-choice-level]")) sync(ev.target.closest("[data-choice-role]"));
});
