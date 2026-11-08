/**
 * Fewer approvals on the panel (#188, #116, #189, ADR 0024): the skips' defaults, the stop list in plain words, the Merge my PRs switch in
 * Settings, and what auto merge and the revert net did on the job page. Results are crew's text with GitHub's check names in them: every
 * piece goes through esc. No DOM access here: the tests import it (autoMergeChange is in settings.js).
 */
import { esc, folderName } from "./render.js";

/** The skips as Settings and New job show them, as src/run-options.ts reads them: unset, on only when the panel proved the gate (`gateProven`, #188). An old file's `autoApprove` sets both. */
export const settingsSkips = (s, proven = false) => ({ plan: s.skipPlanApproval ?? s.autoApprove ?? proven, push: s.skipPushApproval ?? s.autoApprove ?? proven });

/** The stop list (`localStops` in src/list-stops.ts), in the words a person reads. Fixed text. */
export const STOP_LIST = [
	"a Tier 2 file: the risk-map.yml list, or crew's built-in list with .env files, .github, package.json, .npmrc and migrations (Files that need a person, below)",
	"a tracked file deleted that the plan does not name (one the plan names stops at the plan instead)",
	"a file that looks like a secret: a .env file, a key, a certificate, a keystore, a vault or credentials file",
];

/** Under the skips: what still stops a job that skips, in plain words. */
export const stopListNote = () => `<div class="note" id="s-stop-list"><p>Even with both switches on, crew stops for you only when the change has:</p>
	<ul>${STOP_LIST.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
	<p>Nothing else in the change calls you: a lockfile, CI config or a big change alone does not, unless the repo's risk-map.yml lists it. It also stops with no permission gate, when the reviewer says NEEDS HUMAN or gives no verdict, when crew rewrote the verdict, when origin's push URL changed, and at the cost cap. The job page says which one.</p></div>`;

/**
 * The `autoMerge` switch of the scope on screen (all folders, or `scope` with its entry: its own value, else the global one). Off by
 * default. `data-initial`: Save sends it only when it changed.
 */
export function autoMergeSection(settings, scope = "", entry = {}) {
	const on = (scope ? (entry.autoMerge ?? settings.autoMerge) : settings.autoMerge) === true;
	return `<div class="group" role="group" aria-labelledby="s-merge-title">
			<div class="setting"><div class="grow"><label for="s-merge" id="s-merge-title">Merge my PRs${scope ? ` in ${esc(folderName(scope))}` : ""}</label>
				<p class="when-off" id="s-merge-off">You merge every PR crew opens.</p>
				<p class="when-on warn" id="s-merge-on">When crew opened a PR with no person (both approvals skipped and nothing on the list above), it waits up to 30 minutes for the checks and merges the PR (squash) when every check the branch protection or a ruleset requires passed, no other check failed, no review asks for changes and no review thread is open. A repo with no required checks is never merged: set them on GitHub first. Crew then watches the base branch for 30 minutes: when a check that passed before turns red on its merge, crew opens a revert PR and stops for you at once. Crew never merges a revert, a PR a person approved, a Board job, a fix job or a CI job.${scope ? " This switch is for this folder only (Applies to, below)." : " Choose a folder under Applies to, below, to set it for one folder."}</p></div>
				<input type="checkbox" role="switch" id="s-merge" class="switch" aria-describedby="s-merge-off s-merge-on" data-initial="${on ? "1" : "0"}" ${on ? "checked" : ""}></div>
		</div>`;
}

const PHASE = { checks: "Waiting for the checks", watch: "Merged, watching the base branch", end: "Done" };

/** The job page: what auto merge and the revert net did, and the revert PR when there is one. */
export function autoMergeHtml(job) {
	const m = job.autoMerge;
	if (!m) return "";
	const revert = m.revert?.url && /^https:\/\//.test(m.revert.url) ? `<p><a href="${esc(m.revert.url)}" rel="noopener noreferrer">Open the revert PR</a></p>` : "";
	return `<section class="answers" aria-labelledby="merge-title"><h2 id="merge-title">Auto merge</h2>
		<p><b>${esc(m.revert ? "Reverted: needs you" : PHASE[m.phase] ?? m.phase)}</b>${m.result ? `: ${esc(m.result)}` : ""}</p>${revert}
	</section>`;
}
