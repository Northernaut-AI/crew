import { ALLOWED_TOOLS, checkModelSetting, type ModelSettings, PICK_ROLES, validModelName } from "./config.ts";
import { checkPickMode } from "./pick-mode.ts";
import type { PickMode, Role } from "./types.ts";

/** The model keys of crew's settings: the role models and the model picker's lists (ADR 0037). Out of src/settings.ts for its file limit. */

const ROLES = Object.keys(ALLOWED_TOOLS) as Role[];

/** The most entries one `modelChoices` list may have: each one is a line of the picker's prompt. */
export const MAX_MODEL_CHOICES = 10;

export const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function checkModels(v: unknown, where: string): ModelSettings {
	if (!isPlainObject(v)) throw new Error(`${where} must be an object of role: model`);
	for (const [role, model] of Object.entries(v)) {
		if (!ROLES.includes(role as Role)) throw new Error(`${where}: no role named ${role}`);
		checkModelSetting(role, model, where);
	}
	return v as ModelSettings;
}

/**
 * `modelChoices` (ADR 0037): for `planner`, `worker` or `reviewer`, 2 to MAX_MODEL_CHOICES distinct names crew can pass to Pi. A list of one is refused, with a message that points to `models.<role>`.
 * `prefix` goes before each message: `repos: <folder>: ` for a folder's lists (#353).
 */
export function checkModelChoices(v: unknown, prefix = ""): Partial<Record<Role, string[]>> {
	const at = `${prefix}modelChoices`;
	if (!isPlainObject(v)) throw new Error(`${at} must be an object of role: [models]`);
	for (const [role, list] of Object.entries(v)) {
		if (!PICK_ROLES.includes(role as Role)) throw new Error(`${at}: no role ${role} (only ${PICK_ROLES.join(", ")})`);
		if (!Array.isArray(list) || !list.every((m) => typeof m === "string")) throw new Error(`${at}: ${role} must be a list of model names`);
		if (list.length < 2) throw new Error(`${at}: ${role} needs two models or more: use models.${role} for one model`);
		if (list.length > MAX_MODEL_CHOICES) throw new Error(`${at}: ${role} has ${list.length} models, at most ${MAX_MODEL_CHOICES}`);
		const bad = list.find((m) => !validModelName(m));
		if (bad !== undefined) throw new Error(`${at}: ${role}: invalid model name ${bad}`);
		const twice = list.find((m, i) => list.indexOf(m) !== i);
		if (twice !== undefined) throw new Error(`${at}: ${role} names ${twice} twice`);
	}
	return v as Partial<Record<Role, string[]>>;
}

type PickerSettings = { modelChoices?: Partial<Record<Role, string[]>>; modelPicker?: boolean; allowSameModelReview?: boolean; pickMode?: PickMode };

/** A panel save of the model picker's keys (#352): always for all folders, also with `repo`. An empty object clears the lists. Each switch stores only its non-default value. */
export function applyModelChoices(next: PickerSettings, update: PickerSettings): void {
	if (update.modelChoices !== undefined) {
		const lists = checkModelChoices(update.modelChoices);
		if (Object.keys(lists).length) next.modelChoices = lists;
		else delete next.modelChoices;
	}
	if (update.allowSameModelReview !== undefined) next.allowSameModelReview = update.allowSameModelReview; // a non-boolean is refused by checkSettings
	if (next.allowSameModelReview === false) delete next.allowSameModelReview;
	if (update.modelPicker !== undefined) next.modelPicker = update.modelPicker; // off keeps the lists, so on brings them back
	if (next.modelPicker === true) delete next.modelPicker;
	if (update.pickMode !== undefined) next.pickMode = checkPickMode(update.pickMode, "pickMode"); // #381
	if (next.pickMode === "best") delete next.pickMode;
}
