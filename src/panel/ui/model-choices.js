/**
 * Let the AI pick models, on Settings, Models (#352, ADR 0037): one list per role for the model picker, and the switch that lets a review
 * run on the writer's model. Both are for all folders, so a folder scope shows them disabled. Pure, for the tests: settings.js reads the
 * fields and sends `modelChoicesChange`.
 */
import { FOR_ALL_FOLDERS } from "./layers.js";
import { esc } from "./render.js";

/** The roles the picker picks for, and the most models one list may have: src/config.ts and src/settings-models.ts (a test keeps them equal). */
export const PICK_ROLES = ["planner", "worker", "reviewer"];
export const MAX_MODEL_CHOICES = 6;

const lines = (text) => [...new Set(text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))];
const title = (role) => `${role[0].toUpperCase()}${role.slice(1)}`;

/** The section, under the model rows. `row`: the page's switch row (settings.js). */
export function modelChoicesSection(settings, scope, row) {
	const lists = settings.modelChoices ?? {};
	const box = (r) => `<label for="s-choices-${r}">${title(r)} models</label>
		<textarea id="s-choices-${r}" class="field mono" rows="3" data-initial="${esc(JSON.stringify(lists[r] ?? []))}" placeholder="anthropic/claude-haiku-5-5:medium&#10;anthropic/claude-sonnet-5-5:high" autocapitalize="off" autocorrect="off" spellcheck="false" aria-describedby="s-choices-help"${scope ? " disabled" : ""}>${esc((lists[r] ?? []).join("\n"))}</textarea>`;
	return `<h3 id="s-choices-title">Let the AI pick models</h3>
	<p class="muted" id="s-choices-help">For each job, a cheap AI step picks the model of these roles from your list. One model on each line, 2 to ${MAX_MODEL_CHOICES}; add <code>:high</code> or another level to set the reasoning. An empty list keeps the role's row above.${scope ? ` ${FOR_ALL_FOLDERS}` : ""}</p>
	<div role="group" aria-labelledby="s-choices-title">${PICK_ROLES.map(box).join("")}</div>
	<div class="group">${row("s-same-review", "Let a review use the writer's model", "A review runs on another model than the one that wrote the code.", "A review may run on the writer's model. That review tends to agree, and it is the only check before an unattended push or merge.", !!settings.allowSameModelReview, { warn: true, initial: true, disabled: !!scope })}</div>`;
}

/**
 * What Save changes sends for the lists: all of them as one object, only when one changed, never from a folder scope. `boxes`: each
 * `{ role, value, initial }` (initial: the saved list). A list of one model or too many is `{ error, field }`, which names the list.
 */
export function modelChoicesChange(boxes, scope) {
	if (scope) return { update: {} };
	const lists = {};
	for (const { role, value } of boxes) {
		const list = lines(value);
		if (list.length === 1) return { error: `The ${role} list needs two models or more. For one model, set it in the ${role} row.`, field: `#s-choices-${role}` };
		if (list.length > MAX_MODEL_CHOICES) return { error: `The ${role} list has ${list.length} models: at most ${MAX_MODEL_CHOICES}.`, field: `#s-choices-${role}` };
		if (list.length) lists[role] = list;
	}
	const changed = boxes.some((b) => JSON.stringify(lists[b.role] ?? []) !== JSON.stringify(b.initial));
	return { update: changed ? { modelChoices: lists } : {} };
}
