// The two phase skips (ADR 0045) in the panel: the switch rows of New job's Options sheet, the Board's Start job sheet and Settings, and
// their warning. Pure, so a test can read them. The ids are `<pre>-skip-planner` and `<pre>-skip-reviewer`, apart from the approval switches `<pre>-skip-plan` and `<pre>-skip-push`.
const PHASES = [
	["planner", "plan", "Skip the planner", "Crew plans first, then the worker follows the plan.", "No plan is written: the worker gets the task text only."],
	["reviewer", "review", "Skip the reviewer", "A reviewer reads the diff after the work and the tests.", "No reviewer reads the diff: the job goes to the push with no verdict, and it never merges itself. Crew's tests run first only when crew runs your tests (Settings)."],
];

/** What Settings gives a new job. */
export const phaseDefaults = (settings) => ({ plan: !!settings.skipPlan, review: !!settings.skipReview });

/** The two switch rows. `on`: `{ plan, review }`; `data-initial` is what the form showed, so a save sends only a change (`changedSwitch`). */
export const phaseRows = (pre, on, { disabled = false, also = "" } = {}) =>
	PHASES.map(([name, key, label, off, onText]) => {
		const id = `${pre}-skip-${name}`;
		return `<div class="setting"><div class="grow"><label for="${id}">${label}</label>
				<p class="when-off" id="${id}-off">${off}</p>
				<p class="when-on warn" id="${id}-on">${onText}</p></div>
				<input type="checkbox" role="switch" id="${id}" class="switch" aria-describedby="${id}-off ${id}-on${also}" data-initial="${on[key] ? "1" : "0"}"${disabled ? " disabled" : ""}${on[key] ? " checked" : ""}></div>`;
	}).join("");

/**
 * ADR 0046: the switch that hands the two skips to the model picker. `on`: the start value; `note`: what this sheet adds. While it is on,
 * the two switches above it are off limits (`syncPhaseRows`): a pinned phase and a picked one cannot go together.
 */
export const pickSkipsRow = (pre, on, { disabled = false, note = "" } = {}) => {
	const id = `${pre}-pick-skips`;
	return `<div class="setting"><div class="grow"><label for="${id}">Let the AI decide</label>
				<p class="when-off" id="${id}-off">You choose whether the planner and the reviewer are skipped.</p>
				<p class="when-on warn" id="${id}-on">The model picker reads the task and decides, for each job, whether to skip the planner or the reviewer. It never skips the reviewer when the push approval is skipped.${note}</p></div>
				<input type="checkbox" role="switch" id="${id}" class="switch" aria-describedby="${id}-off ${id}-on" data-initial="${on ? "1" : "0"}"${disabled ? " disabled" : ""}${on ? " checked" : ""}></div>`;
};

/** The planner and reviewer switches of a sheet cannot be set while the picker decides. A sheet without them: nothing to do. */
export function syncPhaseRows(pre, picking, root = document) {
	for (const name of ["planner", "reviewer"]) {
		const el = root.querySelector(`#${pre}-skip-${name}`);
		if (el) el.disabled = picking;
	}
}

/**
 * The warning under the New job form for the phases it skips. Red when no reviewer and no person read the code: review and push approval both skipped. A CI job skips no phase.
 * @param {{ ci?: boolean, skipPlan?: boolean, skipReview?: boolean, skipPushApproval?: boolean, pickSkips?: boolean }} o
 */
export function phaseNotice({ ci, skipPlan, skipReview, skipPushApproval, pickSkips }) {
	if (ci) return { text: "", danger: false };
	const parts = [];
	if (pickSkips) parts.push("The AI decides if the planner and the reviewer are skipped, from the task. It never skips the reviewer when the push approval is skipped.");
	if (skipPlan) parts.push("Planner skipped: no plan is written; the worker gets the task text only.");
	if (skipReview) parts.push(skipPushApproval ? "Reviewer skipped and push approval skipped: nobody reads this code before the PR opens." : "Reviewer skipped: no reviewer reads the diff; the push still waits for you.");
	return { text: parts.join(" "), danger: !!(skipReview && skipPushApproval) };
}
