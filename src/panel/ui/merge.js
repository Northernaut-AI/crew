/**
 * Fewer approvals on the panel (#188, #116, #189, ADR 0024): the skips' defaults, the stop list in plain words, the Merge my PRs switch in
 * Settings, and what auto merge and the revert net did on the job page. Results are crew's text with GitHub's check names in them: every
 * piece goes through esc. No DOM access here: the tests import it (autoMergeChange is in settings.js).
 */
import { esc, folderName } from "./render.js";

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

/** The line under the skips: on with the proof, else off, with the proof this engine needs. */
export const skipsNote = (proven, engine) => (proven ? "Both are on until you turn them off: crew has proof of the permission gate." : `Both are off unless you turn them on: crew has no proof of the permission gate (${gateProofText(engine)}).`);

/** The stop list (`localStops` in src/list-stops.ts), in the words a person reads. Fixed text. */
export const STOP_LIST = [
	"a Tier 2 file: the risk-map.yml list, or crew's built-in list with .env files, .github, package.json, .npmrc and migrations (Files that need a person, below)",
	"a file that changes how crew or your tools run: .crew.json, risk-map.yml, .pi, Claude Code config, git hooks (.githooks, .husky, the core.hooksPath folder), package manager config (.npmrc, .yarnrc, .yarn, .pnpmfile.cjs, bunfig.toml, pnpm-workspace.yaml), AGENTS.md and AGENTS.override.md, hook managers (lefthook, pre-commit, overcommit, husky, lint-staged, simple-git-hooks config), Pi's .agents folders, editor and dev-environment runners (.vscode/tasks.json, .vscode/launch.json, .vscode/settings.json, .devcontainer, mise config, .tool-versions, .envrc), .gitmodules or a nested git repository. Crew always stops for these, with or without a risk map",
	"a tracked file deleted that the plan does not name (one the plan names stops at the plan instead)",
	"a file that looks like a secret: a .env file, a key, a certificate, a keystore, a vault or credentials file",
];

/** Under the skips: what still stops a job that skips, in plain words. */
export const stopListNote = () => `<div class="note" id="s-stop-list"><p>Even with both switches on, crew stops for you only when the change has:</p>
	<ul>${STOP_LIST.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
	<p>Nothing else in the change calls you: a lockfile, CI config or a big change alone does not, unless the repo's risk-map.yml lists it. It also stops with no permission gate, when the reviewer says NEEDS HUMAN or gives no verdict, when crew rewrote the verdict, when origin's push URL changed, and at the cost cap. The job page says which one.</p></div>`;

/**
 * The `autoMerge` switch of the scope on screen (all folders, or `scope` with its entry: its own value, else the global one). On by
 * default. `data-initial`: Save sends it only when it changed. `engine`: the one new jobs start on, for the proof it names.
 */
export function autoMergeSection(settings, scope = "", entry = {}, engine = "pi") {
	const on = (scope ? (entry.autoMerge ?? settings.autoMerge) : settings.autoMerge) !== false; // on unless set off (#116, owner's ruling)
	return `<div class="group" role="group" aria-labelledby="s-merge-title">
			<div class="setting"><div class="grow"><label for="s-merge" id="s-merge-title">Merge my PRs${scope ? ` in ${esc(folderName(scope))}` : ""}</label>
				<p class="when-off" id="s-merge-off">You merge every PR crew opens.</p>
				<p class="when-on warn" id="s-merge-on">Crew merges a PR it opened with no person, once its checks are green. On unless you turn it off.</p>
				<details class="more when-on"><summary>When crew merges, and how to stop it</summary><p>When crew opened a PR with no person (both approvals skipped, nothing on the list above, and crew has proof of the permission gate: <span id="s-merge-proof">${esc(gateProofText(engine))}</span>), it opens the PR ready for review and waits up to 30 minutes for the checks: the ones branch protection or a ruleset requires; with none required, every check on the PR; with no checks at all, crew's own test run on that commit. It merges (squash) only when they are green, the PR is still open, not a draft, has only crew's commits, goes into the same branch, can merge, has no change request and no open review thread. To stop one merge, add the label crew:hold on GitHub. Red or still running after 30 minutes: the PR stays open, and the summary says why. Crew then watches the base branch for 30 minutes: when a check that passed before turns red on its merge (after one re-run), crew opens a revert PR and stops for you at once. Crew never merges a revert, a PR a person approved, a Board job, a fix job or a CI job.${scope ? " This switch is for this folder only (Applies to, below)." : " Choose a folder under Applies to, below, to set it for one folder."}</p></details></div>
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
