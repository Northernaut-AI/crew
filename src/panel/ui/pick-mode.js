/**
 * The model picker's pick mode in the panel (#381, ADR 0037): the "Pick for" selects of Settings and the job sheets, and the thread's
 * Change pick mode. src/pick-mode.ts has the same modes and labels (a test keeps them equal). Pure, no DOM, for the tests.
 */
import { canChangeCap } from "./budget.js";
import { esc } from "./render.js";

export const PICK_MODE_OPTIONS = [["cost", "Cost effective"], ["moderate", "Moderate"], ["best", "The best"]];

/** One line per mode, for the Settings help. */
export const PICK_MODE_HELP = {
	cost: "The cheapest model that can do the task. A weak pick can cost an extra round.",
	moderate: "The cheapest model that will very likely do the task right the first time.",
	best: "The model that will do the task best. Cost only breaks a tie. The default.",
};

/** A mode's label; no mode is The best. */
export const pickModeLabel = (mode) => (PICK_MODE_OPTIONS.find(([v]) => v === (mode || "best")) ?? PICK_MODE_OPTIONS[2])[1];

/**
 * The select. `withDefault`: "Default (Settings)" first, which sends no mode. `initial`: the saved value, for the unsaved check.
 * @param {string} id
 * @param {string | undefined} value
 * @param {{ withDefault?: boolean, disabled?: boolean, describedBy?: string, initial?: string }} [o]
 */
export function pickModeSelect(id, value, { withDefault = false, disabled = false, describedBy = "", initial } = {}) {
	const chosen = value || (withDefault ? "" : "best");
	const options = [...(withDefault ? [["", "Default (Settings)"]] : []), ...PICK_MODE_OPTIONS];
	const attrs = `${describedBy ? ` aria-describedby="${esc(describedBy)}"` : ""}${initial !== undefined ? ` data-initial="${esc(initial)}"` : ""}${disabled ? " disabled" : ""}`;
	return `<select id="${esc(id)}" class="field"${attrs}>${options.map(([v, l]) => `<option value="${v}"${v === chosen ? " selected" : ""}>${l}</option>`).join("")}</select>`;
}

/** What a Settings save sends: nothing in a folder scope (the mode is for all folders) or when the value did not change. */
export const pickModeChange = (value, initial, scope) => (scope || !value || value === initial ? {} : { pickMode: value });

/** Change pick mode: a job the picker picks for, while it runs or waits (the same rule as the cost cap: crew hands the mode over). */
export const canChangePickMode = (job) => !!(job.pickMode || job.picks?.lists) && canChangeCap(job);

/** The confirm sheet's text. */
export const pickModeCopy = (job) => ({
	title: "Change how the AI picks models?",
	body: `Now: ${pickModeLabel(job.pickMode)}. The change applies from this job's next pick. A step that runs keeps its model.`,
	confirm: "Set mode",
	danger: false,
});
