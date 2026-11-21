/**
 * The model picker's pick mode in the panel (#381, ADR 0037): the "Pick for" selects of Settings and the job sheets, the thread's
 * Change pick mode, its row in the details drawer and the picker step's mode line. src/pick-mode.ts has the same modes and labels (a
 * test keeps them equal). Pure, no DOM, for the tests.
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
 * The select. `withDefault`: "Default (Settings)" first, which sends no mode; `defaultMode` is the mode Settings has now, shown in its
 * label so the choice is clear. `initial`: the saved value, for the unsaved check.
 * @param {string} id
 * @param {string | undefined} value
 * @param {{ withDefault?: boolean, defaultMode?: string, disabled?: boolean, describedBy?: string, initial?: string }} [o]
 */
export function pickModeSelect(id, value, { withDefault = false, defaultMode, disabled = false, describedBy = "", initial } = {}) {
	const chosen = value || (withDefault ? "" : "best");
	const options = [...(withDefault ? [["", defaultMode ? `Default (Settings): ${pickModeLabel(defaultMode)}` : "Default (Settings)"]] : []), ...PICK_MODE_OPTIONS];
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

/** The confirm sheet's select: the job's mode chosen, with no Default (Settings): the job took its mode when it started. */
export const pickModeField = (job) => `<label for="pick-mode">Pick for</label>${pickModeSelect("pick-mode", job.pickMode)}`;

/** The details drawer's row. A job with no mode shows none: the picker does not pick for it, or it started before #381. */
export const pickModeFact = (job) => (job.pickMode ? `<dt>Pick for</dt><dd>${esc(pickModeLabel(job.pickMode))}</dd>` : "");

/**
 * The picker answers with JSON: one readable line for each role, not one long line to scroll, under the step's mode line (`why`, its
 * modelWhy). Any other output gives "": the thread shows it as markdown.
 */
export function pickerOut(text, why) {
	try {
		const picks = JSON.parse(text.match(/```crew-picks\s*([\s\S]*?)```/)?.[1] ?? text);
		const { phases, ...roles } = picks;
		const rows = Object.entries(roles).map(([role, p]) => `<li><strong>${esc(role)}</strong> <code>${esc(p?.model ?? "")}</code><br>${esc(p?.why ?? "")}</li>`);
		for (const [phase, p] of Object.entries(phases ?? {})) rows.push(`<li><strong>${phase === "plan" ? "Plan" : "Review"}</strong> ${p?.skip ? "skipped" : "kept"}<br>${esc(p?.why ?? "")}</li>`); // ADR 0046
		return rows.length ? `${why ? `<p class="muted pick-why">${esc(why)}</p>` : ""}<ul class="pick-out">${rows.join("")}</ul>` : "";
	} catch {
		return "";
	}
}
