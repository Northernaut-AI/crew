import { spendSection, spendUpdate } from "/budget.js";
import { collectModels, inheritedModels, modelRows, ROLE_INFO, scopeValues } from "/models.js";
import { esc, folderName } from "/render.js";
import { autoMergeSection, engineProof, gateProofText, settingsSkips, skipsNote, skipsToSend, stopListNote } from "/merge.js";
import { riskMapSection } from "/riskmap.js";
import { riskPathsToSave } from "/riskmap-edit.js";
import { layersSection, precedentsSection, summaryUpdate } from "/layers.js";
import { $, api, changedSwitch, notify, state } from "/core.js";

const ROLES = ["planner", "worker", "reviewer", "reproducer", "coach", "triager"];

/** The `tier2` setting: value, label, what the job does, what happens to a Board issue (#136, ADR 0010). Fixed text, no input in it. */
const TIER2_OPTIONS = [
	["ask", "Ask me (default)", "The job stops after the plan and names the Tier 2 files, even when Skip plan approval is on. Approve only if a person will make those changes; otherwise reject.", "Auto-pick still picks risk:tier2 issues, one at a time, alone."],
	["proposal", "Proposal only", "The job ends with the plan as a proposal. No code is written and nothing is pushed: a person makes the change.", "Accept proposal posts the plan on the issue. Auto-pick does not pick that issue again on its own; start it by hand with Start job."],
	["skip", "Skip on Auto-pick", "A job stops after the plan, as with Ask me.", "Auto-pick leaves risk:tier2 issues alone. Start job on one still works and asks as usual."],
];
/** The `engine` setting (#195, ADR 0021): value, label, what runs on it. */
export const ENGINE_OPTIONS = [
	["pi", "northernaut-pi (Pi, default)", "Every step runs on Pi, with the permission gate of the northernaut-pi package."],
	["claude", "Claude Code", "Steps whose model is anthropic/* run on Claude Code (claude -p), with crew's permission gate as a PreToolUse hook and your login in crew's config folder. Other models still run on Pi. No sandbox."],
];
export const JOB_ROLES = ["planner", "worker", "reviewer", "reproducer"];

/** The choices the model fields offer. Empty when Pi could not list them: the fields still take a typed name. */
export const modelChoicesList = (choices) => `<datalist id="model-choices">${choices.map((m) => `<option value="${esc(m)}">`).join("")}</datalist>`;

/** The role rows of a form, as a `collectModels` answer. A form without fallback fields (New job) sends none. */
export function readModelRows(prefix, roles) {
	return collectModels(Object.fromEntries(roles.map((r) => [r, { id: $(`#${prefix}-${r}-model`).value, level: $(`#${prefix}-${r}-level`).value, fbId: $(`#${prefix}-${r}fb-model`)?.value ?? "", fbLevel: $(`#${prefix}-${r}fb-level`)?.value ?? "" }])));
}

export async function settingsScreen() {
	const riskScope = state.riskScope ?? "";
	const scope = state.settingsScope ?? "";
	const query = new URLSearchParams({ ...(riskScope ? { repo: riskScope } : {}), ...(scope ? { models: scope } : {}) }).toString();
	const [{ settings, defaults, spend, modelChoices, modelsError, riskMap, modelsEntry, gateProven, proofEngine, gateProofs }, { precedents }] = await Promise.all([api(`/api/settings${query ? `?${query}` : ""}`), api("/api/decisions")]);
	const folders = [...new Set([...state.config.repos, ...Object.keys(settings.repos ?? {}), ...(scope ? [scope] : [])])];
	if (riskScope) state.riskLastFolder = riskScope; // so This folder after All folders goes back to it, not to the picker
	state.riskExcluded = riskMap.excluded; // Remove and Put back send the scope's list with one change (#143)
	const riskFolders = [...new Set([...folders, ...(riskScope ? [riskScope] : []), ...(state.riskLastFolder ? [state.riskLastFolder] : [])])];
	const values = scopeValues(settings, scope, modelsEntry);
	const skips = settingsSkips(settings, gateProven);
	state.settingsApi = { settings, gateProven, proofEngine, gateProofs }; // the skips follow the engine you pick (`engineSwitched`)
	return `<div class="settings">
		<h2>How jobs run</h2>
		<h3>Agent engine</h3>
		<div class="group">
			<div class="setting col"><div class="grow"><label for="s-engine">Agent engine</label>
				<p class="muted" id="s-engine-help">Which coding engine new local and board jobs start on. A job keeps the engine it started with. New job can choose for one job.${scope ? " It is for all folders: choose All folders under Applies to, below, to change it." : ""}</p></div>
				<select id="s-engine" class="field" aria-describedby="s-engine-help s-engine-options" data-initial="${esc(settings.engine ?? "pi")}"${scope ? " disabled" : ""}>${ENGINE_OPTIONS.map(([v, t]) => `<option value="${v}" ${(settings.engine ?? "pi") === v ? "selected" : ""}>${t}</option>`).join("")}</select></div>
			<dl class="options" id="s-engine-options">${ENGINE_OPTIONS.map(([, t, d]) => `<dt>${t}</dt><dd>${d}</dd>`).join("")}</dl>
		</div>
		<h3 id="s-skip-title">Run without approval</h3>
		<p class="muted">Pick the approvals crew skips. Each one is its own switch. <span id="s-skips-note">${esc(skipsNote(gateProven, proofEngine))}</span></p>
		<div class="group" role="group" aria-labelledby="s-skip-title">
			<div class="setting"><div class="grow"><label for="s-skip-plan">Skip plan approval</label>
				<p class="when-off" id="s-skip-plan-off">Crew stops for you after the plan, before any work.</p>
				<p class="when-on warn" id="s-skip-plan-on">Work starts as soon as the plan is written. No person reads it first.</p></div>
				<input type="checkbox" role="switch" id="s-skip-plan" class="switch" aria-describedby="s-skip-plan-off s-skip-plan-on s-skip-board" data-initial="${skips.plan ? "1" : "0"}" ${skips.plan ? "checked" : ""}></div>
			<div class="setting"><div class="grow"><label for="s-skip-push">Skip push approval</label>
				<p class="when-off" id="s-skip-push-off">Crew stops for you after the review, before the push.</p>
				<p class="when-on warn" id="s-skip-push-on">Crew pushes and opens a PR when the review says APPROVE. It merges only with Merge my PRs on, below.</p></div>
				<input type="checkbox" role="switch" id="s-skip-push" class="switch" aria-describedby="s-skip-push-off s-skip-push-on s-skip-board" data-initial="${skips.push ? "1" : "0"}" ${skips.push ? "checked" : ""}></div>
		</div>
		<p class="note" id="s-skip-board">These switches are for jobs you start with New job. Board jobs, Auto-pick, Fix checks, Fix review and Fix conflicts still ask for both approvals, because other people write issues and pull requests. A New job that Check for duplicates first turned into an issue is a Board job too, so it asks as well. To skip for one issue you picked, turn the switch on in its Start job sheet: it applies to that job only. A list run has its own rules.</p>
		${stopListNote()}
		${autoMergeSection(settings, scope, modelsEntry, proofEngine)}
		${layersSection(settings, scope, modelsEntry)}
		<h3>Issues</h3>
		<div class="group">
			<div class="setting"><div class="grow"><label for="s-issues">File issues automatically</label>
				<p class="when-off" id="s-issues-off">Crew lists what its steps found on the job page. You file them.</p>
				<p class="when-on" id="s-issues-on">When a job stops, once its plan passed, crew files what its steps found, with your login.</p></div>
				<input type="checkbox" role="switch" id="s-issues" class="switch" aria-describedby="s-issues-off s-issues-on" ${settings.fileIssues === false ? "" : "checked"}></div>
			<div class="setting"><div class="grow"><label for="s-ideas">File ideas right away</label>
				<p class="when-off" id="s-ideas-off">Ideas wait with the bugs until the job stops.</p>
				<p class="when-on" id="s-ideas-on">After each step of a New job, crew files the ideas it found at once, labelled enhancement, with your login. At most 20 per job. Crew skips one that an open issue already has. Bugs still wait until the job stops. Ideas already filed stay filed if you reject the job.</p></div>
				<input type="checkbox" role="switch" id="s-ideas" class="switch" aria-describedby="s-ideas-off s-ideas-on" ${settings.fileEnhancements ? "checked" : ""}></div>
			<div class="setting"><div class="grow"><label for="s-triage">Check for duplicates first</label>
				<p class="when-off" id="s-triage-off">New job starts planning at once. It has no GitHub issue.</p>
				<p class="when-on" id="s-triage-on">Before New job starts, a triager reads the repo's open and closed issues and pull requests. If one already covers the task, the job stops and names it. If none does, crew opens an issue for the task, assigns it to you, and the job works on it. The new issue is public on GitHub, with your task's text and your login. If the triager is not sure, the job asks you. Needs a GitHub remote and a gh login.</p></div>
				<input type="checkbox" role="switch" id="s-triage" class="switch" aria-describedby="s-triage-off s-triage-on" ${settings.triageNewJobs ? "checked" : ""}></div>
		</div>
		<h3>Commands</h3>
		<div class="group">
			<div class="setting"><div class="grow"><label for="s-scripts">Allow the repo's own scripts</label>
				<p class="when-off" id="s-scripts-off">Only the commands in the repo's product-pack.yml, and its test command, run without a check.</p>
				<p class="when-on" id="s-scripts-on">A job may also run some of the repo's package.json scripts without a check, exactly as typed (npm run lint, npm test). Only scripts named build, lint, format, fmt, check, typecheck, types or test (or lint:fix, test:unit and the like), as they were when the job started, and only when every command in them is a known tool: eslint, prettier, tsc, vitest, jest, mocha, ava, node --test, biome, stylelint, vite build, next lint, next build, svelte-check, vue-tsc, ruff, black, pytest, mypy, go test, go vet, go build, cargo test, cargo build, cargo clippy or cargo fmt. This means fewer stops for builds and linters. It does not protect you from the repo's author, or from a worker that edits the test or config files those tools read. Only where a job already has an allowed list: CI, a sandbox with no network, or Run tests on this machine. The job page lists them.</p></div>
				<input type="checkbox" role="switch" id="s-scripts" class="switch" aria-describedby="s-scripts-off s-scripts-on" ${settings.repoScriptCommands === false ? "" : "checked"}></div>
		</div>
		<h3>Tier 2</h3>
		<div class="group">
			<div class="setting col"><div class="grow"><label for="s-tier2">When a plan touches Tier 2</label>
				<p class="muted" id="s-tier2-help">Tier 2 files are the risky ones listed under Files that need a person, below: secrets, dependencies, auth, payments. Crew stops for you before a plan or a push that touches one. This setting says what a job does when its plan names one. <a href="/docs#configuration/when-a-plan-touches-tier-2" target="_blank" rel="noopener">More about Tier 2</a></p></div>
				<select id="s-tier2" class="field" aria-describedby="s-tier2-help s-tier2-options">${TIER2_OPTIONS.map(([v, t]) => `<option value="${v}" ${(settings.tier2 ?? "ask") === v ? "selected" : ""}>${t}</option>`).join("")}</select></div>
			<dl class="options" id="s-tier2-options">${TIER2_OPTIONS.map(([, t, job, board]) => `<dt>${t}</dt><dd>${job} <span class="muted">On the Board: ${board}</span></dd>`).join("")}</dl>
		</div>
		${spendSection(settings, spend)}
		<details class="more"><summary>What still stops a job</summary><ul>
			<li>A review that says NEEDS HUMAN, or gives no verdict.</li>
			<li>The last review round, a moved branch, the job's cost cap, or the spending cap for all jobs.</li>
			<li>Board jobs and jobs with no permission gate always ask for approval. Other people write issues. Start job on one issue can skip, for that job only.</li>
			<li>These switches are defaults for new jobs. New job can change them for one job. CI jobs use their own boxes there.</li>
		</ul></details>

		<h2>Crew models</h2>
		<label for="s-scope">Applies to</label>
		<div class="row scope-row"><select id="s-scope" class="field grow"><option value="">All folders</option>${folders.map((f) => `<option value="${esc(f)}" ${f === scope ? "selected" : ""}>${esc(folderName(f))} (${esc(f)})</option>`).join("")}</select><button class="btn" type="button" data-pick-folder="settings">Choose folder</button></div>
		<p class="muted">${scope ? "This folder only. A blank row uses the model shown." : "A blank row uses the model shown."}</p>
		<div class="group">${modelRows("s", ROLES, values, inheritedModels(defaults, settings, scope), ROLE_INFO, true)}</div>
		${modelChoicesList(modelChoices)}
		${modelsError ? `<p class="muted">${esc(modelsError)}. Type a model name, as provider/model.</p>` : ""}
		<details class="more"><summary>How crew picks a model</summary><ul>
			<li>The later one wins: all folders, the repo's .crew.json, this folder, then one job.</li>
			<li>A fallback runs a step once more when its model cannot run: no credit, a quota or rate limit, a model not found, or a login error. Never for a blocked command, a failed test or a cancel. The job page says when a step used one.</li>
			<li>A fallback belongs to its model: a later layer, or one job's model, replaces both.</li>
			<li>A change reaches the next step of a running job.</li>
			<li>Suggestions are a judgement from each role's job and price, not test results. Radius charges per use.</li>
		</ul></details>

		<p id="s-error" class="bad-text" role="alert"></p>
		<button class="btn primary" data-save-settings>Save changes</button>

		${precedentsSection(precedents)}

		${riskMapSection(settings, riskMap, riskScope, riskFolders)}
	</div>`;
}

/** The button sends the Tier 2 paths of the scope on screen, and nothing else: the models above keep what they have. A row crew refuses stops it, with the reason on the row. */
export async function saveRiskMapForm() {
	const error = $("#rm-error");
	error.textContent = "";
	try {
		const { paths, problem } = await riskPathsToSave();
		if (problem) {
			error.textContent = problem;
			return false;
		}
		await api("/api/settings", { tier2Paths: paths, ...(state.riskScope ? { repo: state.riskScope } : {}) });
		notify("Paths saved.");
		return true;
	} catch (e) {
		if (e.auth) throw e;
		error.textContent = e.message;
		return false;
	}
}

/** The button sends the flags and the models of the folder on screen, as one save. */
export async function saveSettingsForm() {
	const error = $("#s-error");
	error.textContent = "";
	const { models, error: rowError } = readModelRows("s", ROLES);
	const cap = $("#s-spend-cap");
	const spend = spendUpdate(cap.value, cap.validity.badInput, $("#s-spend-window").value);
	const summary = summaryUpdate($("#s-summary").value);
	if (rowError || spend.error || summary.error) {
		error.textContent = rowError ?? spend.error ?? summary.error;
		return false;
	}
	try {
		await api("/api/settings", { ...skipFlags("s", state.settingsApi), fileIssues: $("#s-issues").checked, triageNewJobs: $("#s-triage").checked, fileEnhancements: $("#s-ideas").checked, repoScriptCommands: $("#s-scripts").checked, ...autoAnswerChange(), ...autoMergeChange(), ...summary, tier2: $("#s-tier2").value, ...engineChange(), models, ...spend.update, ...(state.settingsScope ? { repo: state.settingsScope } : {}) });
		notify("Changes saved.");
		return true;
	} catch (e) {
		if (e.auth) throw e;
		error.textContent = e.message;
		return false;
	}
}

/** New job's boxes start from the settings. A failure reaches the caller: the form never guesses an approval. */
export async function jobDefaults() {
	const { settings, modelChoices, gateProven, proofEngine, gateProofs } = await api("/api/settings");
	return { skips: settingsSkips(settings, gateProven), fileIssues: settings.fileIssues !== false, engine: settings.engine ?? "pi", modelChoices, api: { settings, gateProven, proofEngine, gateProofs } };
}

/** The engine select of New job (`nj`) or Settings (`s`) changed: the skips, their note and Merge my PRs follow that engine's proof (fix round 1). */
export function engineSwitched(pre) {
	const shown = pre === "nj" ? state.jobDefaults.api : state.settingsApi;
	const { engine, proven } = engineProof(shown, $(`#${pre}-engine`).value);
	const skips = settingsSkips(shown.settings, proven);
	for (const k of ["plan", "push"]) {
		const box = $(`#${pre}-skip-${k}`);
		box.checked = skips[k];
		box.dataset.initial = skips[k] ? "1" : "0";
	}
	if ($(`#${pre}-skips-note`)) $(`#${pre}-skips-note`).textContent = skipsNote(proven, engine);
	if ($(`#${pre}-merge-proof`)) $(`#${pre}-merge-proof`).textContent = gateProofText(engine);
}

/** The skips New job (`nj`) or Settings (`s`) sends (`skipsToSend`). */
export const skipFlags = (pre, shown) => skipsToSend($(`#${pre}-engine`)?.value, shown.proofEngine, { plan: $(`#${pre}-skip-plan`).checked, push: $(`#${pre}-skip-push`).checked }, { ...changedSwitch(`${pre}-skip-plan`, "skipPlanApproval"), ...changedSwitch(`${pre}-skip-push`, "skipPushApproval") });

/** The switch of the scope on screen, only when it changed: a folder's own value is written only when you set it. */
const autoAnswerChange = () => ($("#s-auto").checked === ($("#s-auto").dataset.initial === "1") ? {} : { autoAnswer: $("#s-auto").checked });

/** The Merge my PRs switch, only when it changed (#116): as autoAnswerChange. */
/** The engine only when the person changed it, as the skips and Merge my PRs: a save of other settings never writes it (ADR 0024). */
const engineChange = () => (state.settingsScope || $("#s-engine").value === $("#s-engine").dataset.initial ? {} : { engine: $("#s-engine").value }); // never from a folder's scope (fix-INT1)
const autoMergeChange = () => ($("#s-merge").checked === ($("#s-merge").dataset.initial === "1") ? {} : { autoMerge: $("#s-merge").checked });

/** Remove on a precedent: crew asks again next time. */
export async function removePrecedent(d) {
	try {
		await api("/api/decisions", { repo: d.repo, command: d.command });
		notify("Removed. Crew asks you again next time.");
	} catch (e) {
		if (e.auth) throw e;
		notify(e.message, true);
	}
}
