import { jobCapUpdate, spendShort, spendSection, spendUpdate } from "/budget.js";
import { collectModels, inheritedModels, modelRows, ROLE_INFO, scopeValues } from "/models.js";
import { esc, folderName, parseRoute } from "/render.js";
import { phaseDefaults, phaseRows, pickSkipsRow } from "/phase.js";
import { autoMergeSection, engineProof, gateProofText, settingsSkips, skipsNote, skipsToSend, stopListNote } from "/merge.js";
import { tier2PathsChange, tier2Section } from "/riskmap.js";
import { askForChanges, headlessSection, STOP_ROW, stopRowsSection } from "/stops.js";
import { modelChoicesChange, modelChoicesSection, PICK_ROLES } from "/model-choices.js";
import { pickModeChange } from "/pick-mode.js";
import { drawPickRows } from "/model-choices-edit.js";
import "/riskmap-edit.js";
import { approvalsWarning, askSection, rulesSection, rulesUpdate } from "/rules.js";
import { houseRulesSection, rulesRowValue } from "/house-rules.js";
import "/house-rules-edit.js";
import { skillsSection } from "/claude-skills.js";
import "/claude-skills-edit.js";
import { DEFAULT_SUMMARY_MINUTES, FOR_ALL_FOLDERS, layersSection, precedentsSection, summaryUpdate } from "/layers.js";
import { learnMore, SECTIONS, sectionHeads, sectionNav, sectionOf, sectionValues, settingsHome } from "/settings-sections.js";
import { $, api, changedSwitch, closeSheet, notify, redrawKeepingChanges, sheet, state, view } from "/core.js";

const ROLES = ["planner", "worker", "reviewer", "reproducer", "coach", "triager", "picker"];
/** The rows of Model for each role: the picker's row is in its own section (`modelChoicesSection`). */
const ROLE_ROWS = ROLES.filter((r) => r !== "picker");

/** The `engine` setting (#195, ADR 0021): value and label. What runs on each is in the handbook (configuration.md#claude-code-engine). */
export const ENGINE_OPTIONS = [["pi", "northernaut-pi (Pi, default)"], ["claude", "Claude Code"]];
export const JOB_ROLES = ["planner", "worker", "reviewer", "reproducer"];

/** The role rows of a form, as a `collectModels` answer. A form without fallback fields (New job) sends none. */
export function readModelRows(prefix, roles) {
	return collectModels(Object.fromEntries(roles.map((r) => [r, { id: $(`#${prefix}-${r}-model`).value, level: $(`#${prefix}-${r}-level`).value, fbId: $(`#${prefix}-${r}fb-model`)?.value ?? "", fbLevel: $(`#${prefix}-${r}fb-level`)?.value ?? "" }])));
}

/** A part of the Settings page: shown only on the sections it names (settings.css). */
const part = (sections, html) => `<div data-part="${sections}">${html}</div>`;

/** A switch row with its off and on lines (each at most 2 lines on a phone). `warn`: the on line is a risk. `disabled`: for all folders, in a folder scope (#322). */
const switchRow = (id, label, off, onText, checked, { warn = false, initial = false, also = "", disabled = false } = {}) => `<div class="setting"><div class="grow"><label for="${id}">${label}</label>
				<p class="when-off" id="${id}-off">${off}</p>
				<p class="when-on${warn ? " warn" : ""}" id="${id}-on">${onText}</p></div>
				<input type="checkbox" role="switch" id="${id}" class="switch" aria-describedby="${id}-off ${id}-on${also}"${initial ? ` data-initial="${checked ? "1" : "0"}"` : ""}${disabled ? " disabled" : ""} ${checked ? "checked" : ""}></div>`;

/**
 * Settings: a list of sections (`#settings`), each a short page (`#settings/<section>`). The whole form is on every one of them, and a
 * section shows only its parts, keyed on `#view[data-sec]`: so Save changes reads every field as before, and the page is the same HTML
 * for every section, so moving between them keeps a change you did not save yet.
 */
export async function settingsScreen() {
	view.dataset.sec = sectionOf(state.section); // before the fetch: the old page, if it is this one, shows the section at once
	const scope = state.settingsScope ?? "";
	// A change you did not save yet outlives a refresh and a move between sections (I2): the page on screen stays as it is.
	const shown = state.settingsShown;
	if (shown?.key === scope && !shown.stale && unsavedSections().size) return shown.html;
	// A redraw that needs fresh data (a Remove, another folder) keeps what you typed elsewhere (#238): `restoreUnsaved` puts it back.
	if (shown && view.querySelector(".settings")) carryUnsaved(shown.key !== scope);
	const query = new URLSearchParams(scope ? { repo: scope, models: scope } : {}).toString(); // one scope for the whole page, Tier 2 files too (ADR 0034)
	const [{ settings, defaults, spend, modelChoices, modelsError, riskMap, rules, modelsEntry, gateProven, proofEngine, gateProofs, stops = [] }, { precedents }, houseRules] = await Promise.all([api(`/api/settings${query ? `?${query}` : ""}`), api("/api/decisions"), api(`/api/house-rules${scope ? `?repo=${encodeURIComponent(scope)}` : ""}`)]);
	const folders = [...new Set([...state.config.repos, ...Object.keys(settings.repos ?? {}), ...(scope ? [scope] : [])])];
	state.riskExcluded = riskMap.excluded; // Remove and Put back send the scope's list with one change (#143)
	const values = scopeValues(settings, scope, modelsEntry);
	const inherited = inheritedModels(defaults, settings, scope);
	const skips = settingsSkips(settings, gateProven);
	const merge = (scope ? (modelsEntry.autoMerge ?? settings.autoMerge) : settings.autoMerge) !== false;
	const auto = (scope ? (modelsEntry.autoAnswer ?? settings.autoAnswer) : settings.autoAnswer) !== false;
	state.settingsApi = { settings, gateProven, proofEngine, gateProofs }; // the skips follow the engine you pick (`engineSwitched`)
	const home = settingsHome(sectionValues({ skips, merge, auto, summaryMinutes: settings.summaryMinutes ?? DEFAULT_SUMMARY_MINUTES, settings, engineLabel: engineLabel(settings.engine ?? "pi"), ownModels: Object.keys(values).length, spendLine: spendShort(spend), skipTier2: !!settings.skipTier2, answers: precedents.length, houseRulesLine: rulesRowValue(houseRules, scope), listMode: rules.approvals === "list", rulesLine: `${rules.allowedCommands.length} allowed command${rules.allowedCommands.length === 1 ? "" : "s"} · repo scripts ${settings.repoScriptCommands !== false ? "on" : "off"}`, folderLists: scope ? modelsEntry.modelChoices : undefined }), scope && folderName(scope));
	const html = `<div class="settings-page">${sectionNav(sectionOf(state.section))}<div class="settings">${home}${sectionHeads()}
		${part("approvals", `${headlessSection(settings, scope, switchRow)}<div class="group">
			<div class="setting col"><label for="s-engine">Agent engine</label>
				<select id="s-engine" class="field" aria-describedby="s-engine-help s-engine-skips" data-initial="${esc(settings.engine ?? "pi")}"${scope ? " disabled" : ""}>${ENGINE_OPTIONS.map(([v, t]) => `<option value="${v}" ${(settings.engine ?? "pi") === v ? "selected" : ""}>${t}</option>`).join("")}</select>
				<p id="s-engine-help">${scope ? FOR_ALL_FOLDERS : "Where new jobs run. Its proof of the gate sets the skips below."}</p>
				<p class="note warn" id="s-engine-skips" role="status" hidden></p></div>
		</div>
		<h3 id="s-skip-title">Run without approval</h3>
		<p class="muted"><span id="s-skips-note">${esc(skipsNote(gateProven))}</span></p>
		<details class="more"><summary>What proof crew needs</summary><p id="s-gate-proof">${esc(gateProofText(proofEngine))}</p></details>
		<div class="group" role="group" aria-labelledby="s-skip-title">
			${switchRow("s-skip-plan", "Skip plan approval", "Crew stops for you after the plan, before any work.", "Work starts once the plan is written. No person reads it first.", skips.plan, { warn: true, initial: true, also: " s-skip-board", disabled: !!scope || !!settings.headless })}
			${switchRow("s-skip-push", "Skip push approval", "Crew stops for you after the review, before the push.", "Crew pushes and opens a PR on APPROVE. It merges only with Merge my PRs.", skips.push, { warn: true, initial: true, also: " s-skip-board", disabled: !!scope || !!settings.headless })}
		</div>
		<p class="note" id="s-skip-board">${scope ? `${FOR_ALL_FOLDERS} ` : ""}These are the New job defaults. A Board job's Start job sheet starts its switches from them for an issue you wrote; Auto-pick and the Fix jobs still ask for both. In list mode too, these two decide the plan and the push.</p>
		<h3 id="s-phase-title">Skip steps</h3>
		<div class="group" role="group" aria-labelledby="s-phase-title">${phaseRows("s", phaseDefaults(settings), { disabled: !!scope })}${pickSkipsRow("s", !!settings.pickSkips, { disabled: !!scope, note: " A job on someone else's issue, a CI job and a fix job skip nothing." })}</div>
		<p class="note" id="s-phase-note">${scope ? `${FOR_ALL_FOLDERS} ` : ""}These are the New job defaults: a job with no planner step, or no reviewer step. A Board job follows them only for an issue you wrote; Auto-pick and the Fix jobs never skip a step. A job that skips its review never merges itself.</p>
		${stopListNote()}`)}
		${part("approvals answers models rules house-rules", `<label for="s-scope">Applies to</label>
		<div class="row scope-row"><select id="s-scope" class="field grow"><option value="">All folders</option>${folders.map((f) => `<option value="${esc(f)}" ${f === scope ? "selected" : ""}>${esc(folderName(f))} (${esc(f)})</option>`).join("")}</select><button class="btn" type="button" data-pick-folder="settings">Choose folder</button></div>`)}
		${part("approvals", `${autoMergeSection(settings, scope, modelsEntry)}${askSection(rules, scope)}${tier2Section(settings, riskMap, scope, !!state.riskOpen)}${stopRowsSection(settings, stops, scope, switchRow)}`)}
		${part("answers", layersSection(settings, scope, modelsEntry, rules.approvals === "list"))}
		${part("issues", `<div class="group">
			${switchRow("s-issues", "File issues automatically", "Crew lists what its steps found. You file them.", "When a job stops, crew files what its steps found, with your login.", settings.fileIssues !== false)}
			${switchRow("s-ideas", "File ideas right away", "Ideas wait until the job stops. Needs File issues on.", "After each step, crew files new ideas at once, at most 20 a job.", !!settings.fileEnhancements, { disabled: settings.fileIssues === false })}
			${switchRow("s-triage", "Check for duplicates first", "New job starts planning at once, with no issue.", "A triager looks for a matching issue or PR, else opens a public one.", !!settings.triageNewJobs)}
		</div>`)}
		${part("models", `<h3>Model for each role</h3>
		<p class="muted">${scope ? "This folder only. " : ""}Choose a model and its reasoning. Default uses the model shown.</p>
		${modelsError ? `<p class="note warn" id="s-models-error" role="status">Could not read models. Type a model name.</p>` : ""}
		<div class="group">${modelRows("s", ROLE_ROWS, values, inherited, ROLE_INFO, true, modelChoices)}</div>
		${modelChoicesSection(settings, scope, switchRow, modelChoices, modelRows("s", ["picker"], values, inherited, ROLE_INFO, true, modelChoices), modelsEntry)}
		<p class="muted learn-row">How crew picks a model, and fallbacks: ${learnMore("configuration/which-model-a-step-uses", "how crew picks a model")}</p>`)}
		${part("spend", spendSection(settings, spend))}
		${part("approvals answers issues models spend rules", `<p id="s-error" class="bad-text" role="alert"></p>
		<div class="row save-row"><button class="btn primary" data-save-settings>Save changes</button><p id="s-also" class="muted" aria-live="polite" hidden></p></div>`)}
		${part("house-rules", houseRulesSection(houseRules, scope))}
		${part("skills", `<div id="sk-root">${skillsSection(undefined)}</div>`)}
		${part("earlier", precedentsSection(precedents))}
		${part("rules", `<h3>Commands</h3>
		<div class="group">
			${switchRow("s-scripts", "Allow the repo's own scripts", `Only product-pack.yml commands and the test command skip the check.${scope ? ` ${FOR_ALL_FOLDERS}` : ""}`, `Some build, lint and test scripts of package.json skip the check too.${scope ? ` ${FOR_ALL_FOLDERS}` : ""}`, settings.repoScriptCommands !== false, { disabled: !!scope })}
		</div>${rulesSection(rules, scope)}`)}
	</div></div>`;
	state.settingsShown = { key: scope, html };
	return html;
}

/** A control's value differs from the one the page was drawn with (`defaultValue`, `defaultChecked`, the `selected` option). */
const changed = (el) => (el.type === "checkbox" ? el.checked !== el.defaultChecked : el.tagName === "SELECT" ? el.selectedIndex !== Math.max(0, [...el.options].findIndex((o) => o.defaultSelected)) : el.value !== el.defaultValue);

/** The Save changes fields you changed and did not save. The scope menu is not among them. */
const changedFields = () => [...view.querySelectorAll(".settings [data-part] :is(input, select, textarea)")].filter((el) => el.id && el.id !== "s-scope" && changed(el));
const sectionIdOf = (el) => el.closest("[data-part]").dataset.part.split(" ")[0];

/** The sections whose fields you changed and did not save. */
export const unsavedSections = () => new Set(changedFields().map(sectionIdOf));

let carried = null;
let carrying = null;
/** A value that belongs to the folder on screen (the engine, the models, Merge my PRs, Answer before asking): another folder shows its own. */
const perFolder = (el) => (["models", "rules", "house-rules"].includes(sectionIdOf(el)) && !/^s-(scripts|same-review|picker|pick-mode|choices-)/.test(el.id)) || ["s-merge", "s-auto", "s-engine", "s-approvals", "s-ask-patterns", "s-tier2-paths"].includes(el.id) || !!el.dataset.askName;

const FIELD_NAME = { "s-engine": "Agent engine", "s-merge": "Merge my PRs", "s-auto": "Answer before asking", "s-approvals": "Who is asked", "s-ask-patterns": "Commands you want to be asked for", "s-allowed": "Allowed commands", "s-command-rows": "Block or ask for a command", "s-outside-rows": "Places outside the project", "s-gate-list": "Judge a compound command part by part", "s-tier2-paths": "Your Tier 2 files and folders", "s-tier2-except": "Exceptions to Skip Tier 2 rules" };
/** A folder value as the toast names it: "Merge my PRs", "worker model", "worker fallback reasoning". */
const valueName = (el) => {
	const row = /^s-([a-z]+?)(fb)?-(model|level)$/.exec(el.id);
	return FIELD_NAME[el.id] ?? (row ? `${row[1]} ${row[2] ? "fallback " : ""}${row[3] === "level" ? "reasoning" : "model"}` : el.id);
};

/** The unsaved values a redraw keeps. The folder you leave (`drop`) keeps no model, engine, switch or Tier 2 file of its own. */
const snapshot = (drop) => ({ fields: changedFields().filter((el) => !(drop.folder && perFolder(el))).map((el) => [el.id, el.type === "checkbox" ? el.checked : el.value]) });

/** Before a redraw: remember the unsaved values. Those of the folder you leave do not go to the next one, and the toast names them (#238, #264). */
function carryUnsaved(folderChanged) {
	const dropped = folderChanged ? changedFields().filter(perFolder).map(valueName) : [];
	carrying = { folder: folderChanged };
	carried = snapshot(carrying);
	if (dropped.length) notify(`These unsaved values were for the folder you left, so they were not carried over: ${[...new Set(dropped)].join(", ")}.`);
}

/** Just before the page is painted: what you typed since `carryUnsaved` (the page is read in between) is kept, not the older value (#264). */
export function recaptureUnsaved() {
	if (carrying && state.tab === "settings") carried = snapshot(carrying);
	carrying = null;
}

/** After the redraw: put the remembered values back, so the page still has them as unsaved. */
export function restoreUnsaved() {
	const list = carried;
	carried = null;
	if (!list || !$("#s-scope")) return;
	for (const [id, value] of list.fields) {
		const el = document.getElementById(id);
		if (!el) continue;
		if (el.type === "checkbox") el.checked = value;
		else el.value = value;
		if (id === "s-engine") engineSwitched("s"); // the skips follow the engine; the switches you set come after it in the list
	}
	drawPickRows(); // the picker's rows show the lists put back
	showUnsaved();
}

/** Marks unsaved sections on the list, and says next to Save changes which other sections it saves too (I1). */
function showUnsaved() {
	const found = unsavedSections();
	for (const m of view.querySelectorAll("[data-unsaved]")) m.hidden = !found.has(m.dataset.unsaved);
	for (const a of state.tab === "settings" ? view.querySelectorAll(".set-nav a") : []) a.dataset.sec === view.dataset.sec ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"); // a section change that redraws nothing
	const also = $("#s-also");
	if (!also) return;
	const others = SECTIONS.filter((x) => found.has(x.id) && x.id !== view.dataset.sec);
	also.hidden = !others.length;
	also.innerHTML = others.length ? `Also saves: ${others.map((x) => `<a href="#settings/${x.id}">${esc(x.title)}</a>`).join(", ")}` : "";
}
document.addEventListener("input", showUnsaved);
document.addEventListener("change", showUnsaved);
addEventListener("hashchange", () => setTimeout(showUnsaved)); // after app.js has set the section

/** What gets the focus after a route change: a field a failed save named, else the section's title, else Tools' title (M2). */
export function routeFocus(tab, section) {
	const pending = state.pendingFocus && $(state.pendingFocus);
	state.pendingFocus = null;
	if (tab === "settings") return pending ?? $(`#s-head-${sectionOf(section)}`);
	if (tab === "jobs" && state.composing) return $("#nj-task"); // New job: the cursor goes to the task
	return ["logs", "improve", "system"].includes(tab) ? $("#tool-head") : null;
}

let leaveTo = null;
let leaving = false;
/**
 * Leaving Settings (the nav bar, a tool row, the back button, a typed address) with a change not saved asks first (#238).
 * Every way out is a hash change, so app.js asks here before it shows the new route: the address goes back and a sheet asks.
 * @returns {boolean} true when it asked: the route stays where it was.
 */
export function askBeforeLeaving(next) {
	const sections = SECTIONS.filter((x) => unsavedSections().has(x.id));
	if (leaving) {
		leaving = false;
		return false;
	}
	if (state.tab !== "settings" || next.tab === "settings" || !sections.length) return false;
	leaveTo = location.hash;
	history.replaceState(null, "", settingsHash);
	sheet(`<h2 id="sheet-title">Unsaved changes</h2><p>You have unsaved changes in: ${sections.map((x) => esc(x.title)).join(", ")}. Save, discard or stay?</p>
		<div class="row"><button class="btn" data-close autofocus>Stay</button><button class="btn danger" data-leave="discard">Discard</button><button class="btn primary" data-leave="save">Save</button></div>`);
	return true;
}
let settingsHash = location.hash;
addEventListener("hashchange", () => parseRoute(location.hash).tab === "settings" && (settingsHash = location.hash)); // runs before app.js's: the route you leave

/** The sheet's Save or Discard: then the move goes on. A save that fails stays on Settings with its reason. */
export async function leaveChoice(choice) {
	const target = leaveTo;
	if (target === null) return; // a second tap while the first save runs: the first one moves on (a stuck `leaving` would skip the next ask)
	leaveTo = null;
	if (choice === "save" && !(await saveSettingsForm())) return closeSheet();
	closeSheet();
	leaving = true;
	// The move (or Back) left one extra Settings entry in the history: it becomes the target, so Back is one press (#264).
	history.replaceState(null, "", target || location.pathname + location.search);
	dispatchEvent(new HashChangeEvent("hashchange"));
}

// A reload or a closed tab loses what you did not save: the browser asks first (#264).
addEventListener("beforeunload", (ev) => {
	if (!unsavedSections().size) return;
	ev.preventDefault();
	ev.returnValue = ""; // some browsers ask only with this set
});

/** A failed save names a field: its message stays under Save changes, and the focus goes to the field, on its own section (I1). */
function failOn(message, field) {
	$("#s-error").textContent = message;
	const el = field && $(field);
	if (!el) return false;
	const sec = el.closest("[data-part]").dataset.part.split(" ")[0];
	if (sec === view.dataset.sec) el.focus();
	else {
		state.pendingFocus = field;
		location.hash = `#settings/${sec}`;
	}
	return false;
}

/** The button sends the flags and the models of the folder on screen, as one save. */
export async function saveSettingsForm() {
	const error = $("#s-error");
	error.textContent = "";
	const { models, error: rowError } = readModelRows("s", ROLES);
	const cap = $("#s-spend-cap");
	const spend = spendUpdate(cap.value, cap.validity.badInput, $("#s-spend-window").value);
	const jobCap = jobCapUpdate($("#s-job-cap").value, $("#s-job-cap").validity.badInput, $("#s-job-cap-unlimited").checked);
	const summary = summaryUpdate($("#s-summary").value);
	if (rowError) return failOn(rowError, `#s-${ROLES.find((r) => rowError.includes(`the ${r}`)) ?? ROLES[0]}-model`);
	if (spend.error) return failOn(spend.error, "#s-spend-cap");
	if (jobCap.error) return failOn(jobCap.error, "#s-job-cap");
	if (summary.error) return failOn(summary.error, "#s-summary");
	const choices = modelChoicesChange(PICK_ROLES.map((role) => ({ role, value: $(`#s-choices-${role}`).value, initial: JSON.parse($(`#s-choices-${role}`).dataset.initial) })), state.settingsScope);
	if (choices.error) return failOn(choices.error, choices.field);
	try {
		const answer = await api("/api/settings", { ...skipFlags("s", state.settingsApi), ...(state.settingsScope ? {} : { skipPlan: $("#s-skip-planner").checked, skipReview: $("#s-skip-reviewer").checked, ...changedSwitch("s-pick-skips", "pickSkips") }), ...choices.update, ...(state.settingsScope ? {} : { ...changedSwitch("s-same-review", "allowSameModelReview"), ...changedSwitch("s-picker", "modelPicker"), ...pickModeChange($("#s-pick-mode").value, $("#s-pick-mode").dataset.initial, state.settingsScope) }), fileIssues: $("#s-issues").checked, triageNewJobs: $("#s-triage").checked, fileEnhancements: $("#s-ideas").checked, repoScriptCommands: $("#s-scripts").checked, ...autoAnswerChange(), ...autoMergeChange(), ...rulesChange(), ...tier2Change(), ...stopsChange(), ...summary, tier2: $("#s-tier2").value, ...engineChange(), models, ...spend.update, ...jobCap.update, ...(state.settingsScope ? { repo: state.settingsScope } : {}) });
		notify(["Changes saved.", ...(answer.rowNotes ?? [])].join(" ")); // a folder row that replaces an All folders row is said, never silent (#313)
		api("/api/config").then((c) => (state.config = c)).catch(() => {}); // the job sheets read the pick mode and the skips from it
		state.settingsShown = null;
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
	return { skips: settingsSkips(settings, gateProven), phase: phaseDefaults(settings), pickSkips: !!settings.pickSkips, fileIssues: settings.fileIssues !== false, engine: settings.engine ?? "pi", modelChoices, api: { settings, gateProven, proofEngine, gateProofs } };
}

/** The engine select of New job (`nj`) or Settings (`s`) changed: the skips, their note and the proof it names follow that engine (fix round 1). */
export function engineSwitched(pre) {
	const shown = pre === "nj" ? state.jobDefaults.api : state.settingsApi;
	const { engine, proven } = engineProof(shown, $(`#${pre}-engine`).value);
	const skips = settingsSkips(shown.settings, proven);
	for (const k of ["plan", "push"]) {
		const box = $(`#${pre}-skip-${k}`);
		box.checked = skips[k];
		box.dataset.initial = skips[k] ? "1" : "0";
	}
	if ($(`#${pre}-skips-note`)) $(`#${pre}-skips-note`).textContent = skipsNote(proven);
	if ($(`#${pre}-gate-proof`)) $(`#${pre}-gate-proof`).textContent = gateProofText(engine);
	const line = $(`#${pre}-engine-skips`); // Settings: what the skips are with this engine, before you save (C1)
	if (!line) return;
	line.hidden = $(`#${pre}-engine`).value === $(`#${pre}-engine`).dataset.initial;
	line.textContent = `With ${engineLabel(engine)}: plan approval ${skips.plan ? "skipped" : "asked"}, push approval ${skips.push ? "skipped" : "asked"}.`;
}

const engineLabel = (engine) => ENGINE_OPTIONS.find(([v]) => v === engine)?.[1].replace(/ \(.*/, "") ?? engine;

/**
 * The skips New job (`nj`) or Settings (`s`) sends (`skipsToSend`). Settings' engine becomes the default one, so there only the switches
 * you changed are sent: an engine change alone never writes a skip, and crew proves the gate again for each job (C1, `proofOnlySkips`).
 */
export const skipFlags = (pre, shown) => skipsToSend(pre === "nj" ? $("#nj-engine")?.value : "", shown.proofEngine, { plan: $(`#${pre}-skip-plan`).checked, push: $(`#${pre}-skip-push`).checked }, { ...changedSwitch(`${pre}-skip-plan`, "skipPlanApproval"), ...changedSwitch(`${pre}-skip-push`, "skipPushApproval") });

/** The switch of the scope on screen, only when it changed: a folder's own value is written only when you set it. */
const autoAnswerChange = () => ($("#s-auto").checked === ($("#s-auto").dataset.initial === "1") ? {} : { autoAnswer: $("#s-auto").checked });

/** The Rules section's values that changed (`rulesUpdate`): the approvals mode, the `askOnly` list, the allowed commands. */
const rulesChange = () => rulesUpdate({
	approvals: $("#s-approvals").value, approvalsInitial: $("#s-approvals").dataset.initial,
	ticked: [...view.querySelectorAll("[data-ask-name]")].filter((c) => c.checked).map((c) => c.dataset.askName),
	patterns: $("#s-ask-patterns").value, initialAsk: JSON.parse($("#s-ask-patterns").dataset.initial),
	allowed: $("#s-allowed").value, initialAllowed: JSON.parse($("#s-allowed").dataset.initial),
	commandRows: $("#s-command-rows").value, initialCommandRows: JSON.parse($("#s-command-rows").dataset.initial),
	outsideRows: $("#s-outside-rows").value, initialOutsideRows: JSON.parse($("#s-outside-rows").dataset.initial),
	turnedOff: [...view.querySelectorAll("[data-off-id]")].filter((c) => c.checked).map((c) => c.dataset.offId), initialOff: JSON.parse($("#s-off-initial").dataset.initial),
	offBoxes: [...view.querySelectorAll("[data-off-id]")].map((c) => c.dataset.offId), gateList: $("#s-gate-list").checked, initialGateList: $("#s-gate-list").dataset.initial === "1",
});
document.addEventListener("change", (ev) => ev.target.id === "s-approvals" && ($("#s-approvals-warn").hidden = approvalsWarning(ev.target.value).hidden));
document.addEventListener("change", (ev) => ev.target.id === "s-issues" && ($("#s-ideas").disabled = !ev.target.checked)); // ideas are filed only with issues on (`resolveRunOptions`, #322)

/** Tier 2 files (ADR 0034): Skip Tier 2 rules, its exceptions and your files and folders, each only when it changed. The switch and the exceptions are for all folders. */
const tier2Change = () => ({
	...(state.settingsScope ? {} : { ...changedSwitch("s-skip-tier2", "skipTier2"), ...tier2PathsChange($("#s-tier2-except").value, JSON.parse($("#s-tier2-except").dataset.initial), "skipTier2Except") }),
	...tier2PathsChange($("#s-tier2-paths").value, JSON.parse($("#s-tier2-paths").dataset.initial)),
});

/** The Merge my PRs switch, only when it changed (#116): as autoAnswerChange. */
/** The engine only when the person changed it, as the skips and Merge my PRs: a save of other settings never writes it (ADR 0024). */
const engineChange = () => (state.settingsScope || $("#s-engine").value === $("#s-engine").dataset.initial ? {} : { engine: $("#s-engine").value }); // never from a folder's scope (fix-INT1)
const autoMergeChange = () => ($("#s-merge").checked === ($("#s-merge").dataset.initial === "1") ? {} : { autoMerge: $("#s-merge").checked });

/** The list of stops (ADR 0036): only what changed, never from a folder scope. */
function stopsChange() {
	if (state.settingsScope || !$("#s-headless")) return {};
	const askFor = askForChanges([...view.querySelectorAll(STOP_ROW)].map((b) => ({ id: b.id, checked: b.checked, initial: b.dataset.initial })));
	return { ...changedSwitch("s-headless", "headless"), ...changedSwitch("s-run-tests", "runTests"), ...(askFor ? { askFor } : {}) };
}
document.addEventListener("change", (ev) => { // headless on: every row is off, so the rows are disabled at once
	if (ev.target.id !== "s-headless") return;
	for (const b of view.querySelectorAll(`${STOP_ROW}, #s-skip-plan, #s-skip-push`)) b.disabled = ev.target.checked || (!!state.settingsScope && !b.id.startsWith("s-stop-"));
	$("#s-stops-headless").hidden = !ev.target.checked;
});

/** Remove on a precedent: crew asks again next time. */
export async function removePrecedent(d) {
	try {
		await api("/api/decisions", { repo: d.repo, command: d.command });
		notify("Removed. Crew asks you again next time.");
		redrawKeepingChanges();
	} catch (e) {
		if (e.auth) throw e;
		notify(e.message, true);
	}
}
