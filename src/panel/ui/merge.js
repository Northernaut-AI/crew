/**
 * Fewer approvals on the panel (#188, #116, #189, ADR 0024): the skips' defaults, the stop list in plain words, the Merge my PRs switch in
 * Settings, and what auto merge and the revert net did on the job page. Results are crew's text with GitHub's check names in them: every
 * piece goes through esc. No DOM access here: the tests import it (autoMergeChange is in settings.js).
 */
import { esc, folderName } from "./render.js";
import { learnMore } from "./settings-sections.js";

/** The skips as Settings and New job show them, as src/run-options.ts reads them: unset, on only when the panel proved the gate (`gateProven`, #188). An old file's `autoApprove` sets both. */
export const settingsSkips = (s, proven = false) => ({ plan: s.skipPlanApproval ?? s.autoApprove ?? proven, push: s.skipPushApproval ?? s.autoApprove ?? proven });

/**
 * The proof of the permission gate crew looks for on the engine new jobs start on (`proofEngine` of GET /api/settings, ADR 0024), in plain
 * words: on Claude Code, crew's own hook and its live check; on Pi (and the durable engine), the gate package in Pi's settings.
 */
export const gateProofText = (engine) => (engine === "claude"
	? "on Claude Code, crew's own hook, checked live on every step: it answered each tool call before the call ran, and its log has every call. A model that is not anthropic/* runs on Pi, which needs the northernaut-pi package in Pi's settings"
	: "plain pi with the northernaut-pi package in Pi's settings, its permission gate not filtered out there or by pi config, and no .pi/settings.json in the repo that drops it");

/** The proof for the engine a sheet has selected ("": the default one), from GET /api/settings `gateProofs` and `proofEngine` (fix round 1). */
export const engineProof = (api, selected) => {
	const engine = selected || api.proofEngine || "pi";
	return { engine, proven: api.gateProofs ? !!api.gateProofs[engine] : !!api.gateProven };
};

/**
 * The skips New job or Settings sends: the ones the person changed (`changed`); with an engine other than the default one, both as
 * shown, so that `crew run` (which reads the chosen engine's proof in the job's own folder) decides exactly what the sheet showed.
 */
export const skipsToSend = (selected, defaultEngine, shown, changed) => (selected && selected !== defaultEngine ? { skipPlanApproval: shown.plan, skipPushApproval: shown.push } : changed);

/** The line under the skips: on with the proof, else off. What proof crew needs folds out under it (`gateProofText`). */
export const skipsNote = (proven) => (proven ? "Both are on until you turn them off: crew has proof of the permission gate." : "Both are off unless you turn them on: crew has no proof of the permission gate.");

/** The stop list (`localStops` in src/list-stops.ts), one short phrase per row. Fixed text; the handbook has every file (configuration.md#the-stop-list). */
export const STOP_LIST = ["Tier 2 files", "crew and tool config", "unplanned deletions", "secrets"];

/** Under the skips: what still stops a job that skips, in one line. */
export const stopListNote = () => `<p class="note" id="s-stop-list">Crew still stops for ${STOP_LIST.slice(0, -1).map(esc).join(", ")} and ${esc(STOP_LIST.at(-1))}, unless you turn its switch off under More places where crew asks you (below); in list mode (Who is asked, below) only for the ones you tick. ${learnMore("configuration/the-stop-list", "the stop list")}</p>`;

/**
 * The `autoMerge` switch of the scope on screen (all folders, or `scope` with its entry: its own value, else the global one). On by
 * default. `data-initial`: Save sends it only when it changed. The rules (when crew merges, crew:hold) are in the handbook (Learn more).
 */
export function autoMergeSection(settings, scope = "", entry = {}) {
	const on = (scope ? (entry.autoMerge ?? settings.autoMerge) : settings.autoMerge) !== false; // on unless set off (#116, owner's ruling)
	return `<div class="group" role="group" aria-labelledby="s-merge-title">
			<div class="setting"><div class="grow"><label for="s-merge" id="s-merge-title">Merge my PRs${scope ? ` in ${esc(folderName(scope))}` : ""}</label>
				<p class="when-off" id="s-merge-off">You merge every PR crew opens.</p>
				<p class="when-on warn" id="s-merge-on">Crew merges its own PRs when checks pass. Label crew:hold to stop one.</p>
				<p class="when-on" id="s-merge-scope">Not issue, CI, fix or list jobs, nor one you approved a step in.</p>
				<p class="when-on" id="s-merge-skip">Unless you chose Merge it for me on that job.</p>
				<p class="learn-row">${learnMore("configuration/auto-merge", "Merge my PRs")}</p></div>
				<input type="checkbox" role="switch" id="s-merge" class="switch" aria-describedby="s-merge-off s-merge-on s-merge-scope s-merge-skip" data-initial="${on ? "1" : "0"}" ${on ? "checked" : ""}></div>
		</div>`;
}

const PHASE = { checks: "Waiting for the checks", watch: "Merged, watching the base branch", end: "Done" };

/** The thread's details: what auto merge and the revert net did, and the revert PR when there is one. */
export function autoMergeHtml(job) {
	const m = job.autoMerge;
	if (!m) return "";
	const revert = m.revert?.url && /^https:\/\//.test(m.revert.url) ? `<p><a href="${esc(m.revert.url)}" rel="noopener noreferrer">Open the revert PR</a></p>` : "";
	return `<section class="answers" aria-labelledby="merge-title"><h2 id="merge-title">Auto merge</h2>
		<p><b>${esc(m.revert ? "Reverted: needs you" : PHASE[m.phase] ?? m.phase)}</b>${m.result ? `: ${esc(m.result)}` : ""}</p>${revert}
	</section>`;
}
