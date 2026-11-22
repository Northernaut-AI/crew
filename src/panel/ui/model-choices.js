/**
 * Let the AI pick models, on Settings, Models (#352, ADR 0037): an on/off switch (`modelPicker`), one list of model menus per role for the
 * model picker, and the switch that lets a review run on the writer's model. The page edits them for all folders only, so a folder scope
 * shows them disabled, with the lists that apply to that folder: its own list of a role (`repos.<folder>.modelChoices`, #353), else the
 * global one (#362). Pure, for the tests: model-choices-edit.js adds and removes rows, and settings.js sends `modelChoicesChange`.
 * Each role's list lives in a hidden text box, one model a line: the field Save changes reads and the unsaved check sees.
 */
import { FOR_ALL_FOLDERS } from "./layers.js";
import { joinModel, modelSelect, REASONING_LEVELS, ROLE_INFO, splitModel } from "./models.js";
import { esc } from "./render.js";
import { PICK_MODE_HELP, PICK_MODE_OPTIONS, pickModeSelect } from "./pick-mode.js";

/** The roles the picker picks for, and the most models one list may have: src/config.ts and src/settings-models.ts (a test keeps them equal). */
export const PICK_ROLES = ["planner", "worker", "reviewer"];
export const MAX_MODEL_CHOICES = 10;

const lines = (text) => [...new Set(text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))];
const title = (role) => `${role[0].toUpperCase()}${role.slice(1)}`;
const PLUS = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`;
const CROSS = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`;

/** Saved entries as rows: one row for each model, with its levels ("" is Default reasoning). A row keeps the place of its model's first entry. */
export function groupChoices(list) {
	const rows = new Map();
	for (const entry of list) {
		const { id, level } = splitModel(entry);
		rows.set(id, [...(rows.get(id) ?? []), level]);
	}
	return [...rows].map(([id, levels]) => ({ id, levels }));
}

/** A row as saved entries: one `model[:level]` for each chosen level. A row with no model yet has none. */
export const expandRow = ({ id, levels }) => (id.trim() ? levels.map((level) => joinModel(id, level)) : []);

/** What a role's list does now, by its number of entries. */
export function countLine(n) {
	if (!n) return "Not used: the model above runs";
	if (n === 1) return "Add one more model";
	return `The AI picks from ${n}`;
}

/** One model of a role's list: a model menu, a checkbox for each reasoning level and Remove. `n` counts from 1, for the names a screen reader says. */
export function pickRow(role, n, { id, levels }, models, disabled = false) {
	const name = `${title(role)} model ${n}`;
	const off = disabled ? " disabled" : "";
	const level = (l) => `<label class="pick-level"><input type="checkbox" value="${l}" data-choice-level${levels.includes(l) ? " checked" : ""}${off}><span>${l || "Default"}</span></label>`;
	return `<li class="pick-row">${modelSelect("", id, models, "Choose a model", `aria-label="${name}" data-choice-model${off}`)}
		<fieldset class="pick-levels"><legend class="sr">${name} reasoning</legend>${["", ...REASONING_LEVELS].map(level).join("")}</fieldset>
		<button type="button" class="pick-remove" data-choice-remove aria-label="Remove ${name}"${off}>${CROSS}</button></li>`;
}

/** One role's card: its saved list as rows, and Add model while the list has room. `from`: in a folder scope, whose list it shows (#362). */
function roleCard(role, saved, models, disabled, from = "") {
	const rows = groupChoices(saved);
	const list = rows.flatMap(expandRow); // the saved entries, a model's levels together: what the rows show and the box holds
	return `<div class="pick-role" id="s-pick-${role}" data-choice-role="${role}" data-models="${esc(JSON.stringify(models))}">
		<div class="pick-head"><b>${title(role)}</b><span class="pick-count" data-choice-count>${countLine(list.length)}</span></div>
		<p class="pick-does">${esc(ROLE_INFO[role].does)}</p>${from ? `\n\t\t<p class="pick-does" data-choice-from>${from}</p>` : ""}
		<textarea id="s-choices-${role}" hidden data-initial="${esc(JSON.stringify(list))}">${esc(list.join("\n"))}</textarea>
		<ol class="pick-rows">${rows.map((r, i) => pickRow(role, i + 1, r, models, disabled)).join("")}</ol>
		<p class="pick-note" role="status" data-choice-note></p>
		<button type="button" class="pick-add" id="s-choices-${role}-add" data-choice-add${disabled || list.length >= MAX_MODEL_CHOICES ? " disabled" : ""}>${PLUS}<span>Add model</span></button>
	</div>`;
}

/**
 * The lists that apply in `scope` (#362): with a folder, its own list of a role replaces the global one, as jobs use them
 * (`settingsConfigFor`, #353). `entry`: the folder's settings (`repos.<folder>`). All folders: the global lists.
 */
export function scopeLists(settings, scope, entry = {}) {
	return { ...(settings.modelChoices ?? {}), ...(scope ? (entry.modelChoices ?? {}) : {}) };
}

/**
 * The section, under the model rows. `row`: the page's switch row (settings.js). `models`: Pi's list, for the menus. The switch shows on
 * when the picker has lists and is not turned off; off, the lists fold away and stay saved. `pickerRow`: the picker's own model row
 * (`modelRows`, settings.js), which folds away with the lists. `entry`: in a folder scope, the folder's settings: its lists show, each
 * card saying whose list it is (#362).
 */
export function modelChoicesSection(settings, scope, row, models = [], pickerRow = "", entry = {}) {
	const lists = scopeLists(settings, scope, entry);
	const own = scope ? (entry.modelChoices ?? {}) : {};
	const from = (r) => (!scope || !lists[r] ? "" : own[r] ? "This folder's own list: it replaces the list for all folders." : "The list for all folders: this folder has none of its own.");
	const on = settings.modelPicker !== false && Object.keys(lists).length > 0;
	const all = scope ? ` ${FOR_ALL_FOLDERS}` : "";
	return `<section class="picker" aria-labelledby="s-choices-title">
	<h3 id="s-choices-title">Let the AI pick models</h3>
	<div class="group">${row("s-picker", "Pick models for each job", `Each role runs on its model above.${all}`, `Before a job starts, an AI step picks the best of your lists for the planner, the worker and the reviewer. It picks the worker and the reviewer again after the plan, and after each round that comes back.${all}`, on, { initial: true, disabled: !!scope })}</div>
	<div class="pick-lists">
		<div class="pick-mode"><label for="s-pick-mode"><b>Pick for</b></label>${pickModeSelect("s-pick-mode", settings.pickMode, { initial: settings.pickMode ?? "best", disabled: !!scope, describedBy: "s-pick-mode-help" })}
		<ul class="pick-help" id="s-pick-mode-help">${PICK_MODE_OPTIONS.map(([v, l]) => `<li><b>${l}</b>: ${PICK_MODE_HELP[v]}</li>`).join("")}</ul>
		<p class="pick-help">A job keeps the mode it starts with. A job's own Pick for beats this one.${all}</p></div>
		<p class="pick-help">The picker runs on this model. A stronger one picks better. A job asks it at the start, after the plan, and after each round that comes back.</p>
		<div class="group">${pickerRow}</div>
		<p class="pick-help">Give a role 2 to ${MAX_MODEL_CHOICES} models. A role with no models keeps its model above.</p>
		<div class="pick-roles">${PICK_ROLES.map((r) => roleCard(r, lists[r] ?? [], models, !!scope, from(r))).join("")}</div>
	</div>
	</section>
	<h3>Reviews</h3>
	<div class="group">${row("s-same-review", "Let a review use the writer's model", "A review runs on another model than the one that wrote the code.", "A review may run on the writer's model. That review tends to agree, and it is the only check before an unattended push or merge.", !!settings.allowSameModelReview, { warn: true, initial: true, disabled: !!scope })}</div>`;
}

/**
 * What Save changes sends for the lists: all of them as one object, only when one changed, never from a folder scope. `boxes`: each
 * `{ role, value, initial }` (value: the hidden box, one model a line; initial: the saved list). A list of one model or too many is
 * `{ error, field }`: the field is next to the role's rows.
 */
export function modelChoicesChange(boxes, scope) {
	if (scope) return { update: {} };
	const lists = {};
	for (const { role, value } of boxes) {
		const list = lines(value);
		if (list.length === 1) return { error: `The ${role} list needs two models or more. Add one, or remove it and set the model in the ${role} row.`, field: `#s-choices-${role}-add` };
		if (list.length > MAX_MODEL_CHOICES) return { error: `The ${role} list has ${list.length} models: at most ${MAX_MODEL_CHOICES}.`, field: `#s-pick-${role} [data-choice-remove]` };
		if (list.length) lists[role] = list;
	}
	const changed = boxes.some((b) => JSON.stringify(lists[b.role] ?? []) !== JSON.stringify(b.initial));
	return { update: changed ? { modelChoices: lists } : {} };
}
