// The composer under the thread list (Job threads, ui-review S2 and S5): the task, a folder chip and an Options chip. The Options sheet holds the
// rest of the old New job form; it is built once and stays in the page until a job starts, so what you set there waits for Start. Start
// sends the same request as New job did (POST /api/actions, action run). Text from the person goes through esc.
import { esc, filingFlags, folderName, MAX_COST_CAP_USD, newJobNotice } from "/render.js";
import { capFieldValue, capLabel, unlimitedBox } from "/budget.js";
import { modelRows, ROLE_INFO } from "/models.js";
import { LIST_RISK } from "/rules.js";
import { $, changedSwitch, notify, perform, pref, state } from "/core.js";
import { phaseNotice, phaseRows, pickSkipsRow, syncPhaseRows } from "/phase.js";
import { rememberFolder } from "/picker.js";
import { pickModeSelect } from "/pick-mode.js";
import { ENGINE_OPTIONS, JOB_ROLES, jobDefaults, readModelRows, skipFlags } from "/settings.js";

const svg = (body, cls = "ico") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const FOLDER = svg(`<path d="M3 6h7l2 2h9v11H3z"/>`);
const CHEVRON = svg(`<path d="M6 9l6 6 6-6"/>`, "ico small");
const SLIDERS = svg(`<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>`);
const SEND = svg(`<path d="M12 19V5M5 12l7-7 7 7"/>`);
const CLOSE = svg(`<path d="M6 6l12 12M18 6L6 18"/>`);

/** The composer, under the list and outside its [data-results] part: a refresh never takes what you type. */
export function composerHtml() {
	const repo = pref("lastRepo");
	const cap = capFieldValue($("#nj-cap")?.value, $("#nj-cap-unlimited")?.checked);
	return `<div class="composer" role="group" aria-label="New job">
		<div class="composer-chips">
			<button type="button" class="chip-btn${repo ? "" : " bad"}" data-pick-folder="nj" aria-label="${repo ? `Folder: ${esc(folderName(repo))}. Change folder` : "Choose a folder"}" title="${esc(repo)}">${FOLDER}<span class="chip-text">${repo ? esc(folderName(repo)) : "Choose a folder"}</span>${CHEVRON}</button>
			<button type="button" class="chip-btn" data-job-options aria-haspopup="dialog">${SLIDERS}<span class="chip-text">Options${cap !== undefined ? ` · ${esc(capLabel(cap))} cap` : ""}</span></button>
			${repo ? `<a class="chip-btn" href="#chat"><span class="chip-text">Ask about this folder</span></a>` : ""}
		</div>
		<input type="hidden" id="nj-repo" value="${esc(repo)}">
		<div class="composer-row"><label class="sr" for="nj-task">Task for crew</label><textarea id="nj-task" class="composer-field" rows="1" maxlength="4000" placeholder="Tell crew what to do…" aria-describedby="nj-error">${esc(state.draftTask ?? "")}</textarea>
		<button type="button" class="send" data-start-job aria-label="Start job"${state.starting ? ` disabled aria-busy="true"` : ""}>${SEND}</button></div>
		${state.jobNotice?.danger ? `<p class="bad-text composer-note">${esc(state.jobNotice.text)}</p>` : ""}
		<p id="nj-error" class="bad-text composer-note" role="alert">${esc(state.startError ?? "")}</p>
	</div>`;
}

/** The Options sheet: the two approvals as "Ask me" switches over the skip boxes that skipFlags and engineSwitched read and write. */
function optionsHtml(defaults) {
	const ask = (k, title, on, off) => `<div class="setting"><div class="grow"><label for="nj-ask-${k}">${title}</label><p class="when-on" id="nj-ask-${k}-on">${on}</p><p class="when-off" id="nj-ask-${k}-off">${off}</p></div>
		<input type="checkbox" role="switch" class="switch" id="nj-ask-${k}" aria-describedby="nj-ask-${k}-on nj-ask-${k}-off" ${defaults.skips[k] ? "" : "checked"}></div>`;
	return `<dialog id="opt-sheet" class="sheet wide opt-sheet" aria-labelledby="opt-title"><div class="sheet-body">
		<div class="opt-head"><h2 id="opt-title">Job options</h2><button type="button" class="icon-btn" data-options-done aria-label="Close options">${CLOSE}</button></div>
		<p class="muted">For this job only. Defaults come from Settings.</p>
		<div class="setting"><div class="grow"><label for="nj-cap">Cost cap</label><p id="nj-cap-help">crew stops and asks when the job reaches it. In dollars, at most ${MAX_COST_CAP_USD}; empty: crew's default.</p></div>
		<input id="nj-cap" class="field opt-num" type="number" inputmode="decimal" min="0" max="${MAX_COST_CAP_USD}" placeholder="default" aria-describedby="nj-cap-help"></div>
		${unlimitedBox("nj-cap", false)}
		<div class="setting" id="nj-pick-wrap"><div class="grow"><label for="nj-pick-mode">Pick for</label><p id="nj-pick-help">How the AI picks models for this job, when it picks. Default: the mode in Settings, Models.</p></div>
		${pickModeSelect("nj-pick-mode", "", { withDefault: true, defaultMode: state.config.pickMode, describedBy: "nj-pick-help" })}</div>
		<div id="nj-auto-wrap">
			${ask("plan", "Ask me before the work starts", "You approve the plan first.", "Work starts as soon as the plan is written. No person reads it first.")}
			<input type="checkbox" id="nj-skip-plan" hidden data-initial="${defaults.skips.plan ? "1" : "0"}" ${defaults.skips.plan ? "checked" : ""}>
			${ask("push", "Ask me before the PR", "crew stops for you after the review, before the push.", "When the review says APPROVE, crew pushes and opens a PR. It still stops for you on the stop list, and merges only with Merge my PRs on in Settings.")}
			<input type="checkbox" id="nj-skip-push" hidden data-initial="${defaults.skips.push ? "1" : "0"}" ${defaults.skips.push ? "checked" : ""}>
			${pickSkipsRow("nj", defaults.pickSkips)}
			${phaseRows("nj", defaults.phase, { disabled: defaults.pickSkips })}
			<div class="setting"><div class="grow"><label for="nj-skip-merge">Merge it for me</label><p class="when-off" id="nj-skip-merge-off">You merge the PR yourself, or Merge my PRs does when you approved nothing.</p><p class="when-on warn" id="nj-skip-merge-on">crew merges the PR with no person approving, when every check passed and the review approved this commit. Never a Tier 2 change or one over the cost cap.</p></div>
			<input type="checkbox" role="switch" class="switch" id="nj-skip-merge" aria-describedby="nj-skip-merge-on nj-skip-merge-off"></div>
			<div class="setting col"><div class="grow"><label for="nj-approvals">Who is asked</label><p id="nj-approvals-help" class="muted">Default follows Settings, Rules. The list mode asks you only for what that list names.</p></div>
			<select id="nj-approvals" class="field" aria-describedby="nj-approvals-help nj-approvals-warn"><option value="" selected>Default (Settings)</option><option value="ask">Ask me as usual</option><option value="list">Ask me only for my list</option></select>
			<p class="note warn" id="nj-approvals-warn" role="status" hidden>${esc(LIST_RISK)}</p></div>
		</div>
		<div id="nj-engine-wrap" class="setting col"><div class="grow"><label for="nj-engine">Engine</label>
		<p id="nj-engine-help" class="muted">Default sends no engine: the crew process decides as for crew run, so its CREW_ENGINE beats Settings. The job keeps this engine for Approve and Resume.</p></div>
		<select id="nj-engine" class="field" aria-describedby="nj-engine-help"><option value="" selected>Default (Settings: ${esc(ENGINE_OPTIONS.find(([v]) => v === (defaults.engine ?? "pi"))?.[1].replace(/ \(.*/, "") ?? "northernaut-pi")})</option>${ENGINE_OPTIONS.map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</select></div>
		<details class="flag opt-more"><summary><span>More options <span class="muted">· CI mode, branch, models per role, file issues</span></span></summary>
			<label for="nj-base">Start from branch (optional, not for CI mode)</label>
			<input id="nj-base" class="field" autocapitalize="off" autocorrect="off" placeholder="origin's default branch" aria-describedby="nj-base-help"><p id="nj-base-help" class="muted">The review and the PR go against this branch.</p>
			<div class="flag"><div class="row"><input type="checkbox" id="nj-ci" aria-describedby="nj-ci-help"><label for="nj-ci">Run in CI mode (crew run --ci)</label></div>
			<div id="nj-ci-help" class="flag-help">
				<p class="when-off"><b>Off:</b> Crew stops for your approval after the plan and before the push, as the switches above say.</p>
				<p class="when-on"><b>On:</b> Crew plans, adds a failing test, makes the fix and gets a review. Then it pushes with plain git push and opens a draft PR. It asks you first only if the box below is on.</p>
				<p>Crew does not push if the plan or change touches Tier 2 (risky) files, or if the tests do not fail before the fix and pass after it. The repo needs a test command. Crew switches branch in your checkout, so the checkout must have no uncommitted changes.</p>
			</div></div>
			<div id="nj-ci-opts" class="indent" hidden>
				<label for="nj-issue">GitHub issue to work on, in place of the task (optional)</label>
				<input id="nj-issue" class="field" placeholder="owner/repo#123" autocapitalize="off" autocorrect="off">
				<div class="flag"><div class="row"><input type="checkbox" id="nj-confirm" aria-describedby="nj-confirm-help" checked><label for="nj-confirm">Ask me before the PR</label></div>
				<div id="nj-confirm-help" class="flag-help">
					<p class="when-off"><b>Off:</b> Crew pushes and opens the draft PR without asking.</p>
					<p class="when-on"><b>On:</b> Crew runs every check, then waits. You accept it before it pushes and opens the draft PR.</p>
				</div></div>
				<div class="flag"><div class="row"><input type="checkbox" id="nj-hooks" aria-describedby="nj-hooks-help"><label for="nj-hooks">Run repo hooks on crew's commits</label></div>
				<div id="nj-hooks-help" class="flag-help">
					<p class="when-off"><b>Off:</b> Hooks such as a lint check do not run on these commits. Crew's own test run and the reviewer still do.</p>
					<p class="when-on"><b>On:</b> Hooks run, outside the permission gate. A step can edit a hook. Token variables are removed, but your keyring login still works on this machine.</p>
				</div></div>
			</div>
			<div class="flag"><div class="row"><input type="checkbox" id="nj-issues" aria-describedby="nj-issues-help" ${defaults.fileIssues ? "checked" : ""}><label for="nj-issues">File issues automatically</label></div>
			<div id="nj-issues-help" class="flag-help">
				<p class="when-off"><b>Off:</b> Crew only lists them in the thread's details, and files them when you tap File issues.</p>
				<p class="when-on"><b>On:</b> When the job stops, once its plan passed (CI mode: after the push), crew files the bugs and ideas its steps found outside the task. Settings holds the default for a local job. Off by default in CI mode: this is model text, sent with your login.</p>
			</div></div>
			${state.config.allowPlain ? `<div class="flag"><div class="row"><input type="checkbox" id="nj-skip" aria-describedby="nj-skip-help"><label for="nj-skip">Skip permissions (no gate)</label></div>
			<div id="nj-skip-help" class="flag-help">
				<p class="when-off"><b>Off:</b> Agents run on your Pi setup. The permission gate of the northernaut-pi package can block destructive commands, outbound commands, and work on Tier 2 paths or paths outside the project.</p>
				<p class="when-on"><b>On:</b> Agents run on plain Pi with its extensions off, so with no gate and no MCP tools. Nothing checks their commands before they run.</p>
				<p>The job keeps this choice: Approve and Resume run it the same way, so it covers every step. Not for a GitHub issue: other people write that text. The sandbox needs an extension: a repo whose .crew.json sets one refuses the step (bash would run on the host), and the default sandbox steps aside, so the job runs without it.</p>
			</div></div>` : ""}
			<details class="flag"><summary>Models for this job (optional)</summary>
				${modelRows("nj", JOB_ROLES, {}, {}, ROLE_INFO, false, defaults.modelChoices)}
			</details>
		</details>
		<div class="sheet-foot"><p id="nj-notice"></p><div class="row"><button type="button" class="btn primary" data-options-done>Done</button></div></div>
	</div></dialog>`;
}

/** The sheet, built on first use from Settings' defaults (also for a Start that never opened it). */
async function optionsDialog() {
	if (!$("#opt-sheet")) {
		const defaults = (state.jobDefaults = await jobDefaults());
		document.body.insertAdjacentHTML("beforeend", optionsHtml(defaults));
		updateJobNotice();
	}
	return $("#opt-sheet");
}

/** CI mode hides what it does not use; the switches show the skips; the warning says what a choice removes (red when risky). */
export function updateJobNotice() {
	const ci = $("#nj-ci").checked;
	$("#nj-ci-opts").hidden = !ci;
	$("#nj-auto-wrap").hidden = ci;
	if ($("#nj-engine-wrap")) $("#nj-engine-wrap").hidden = ci;
	$("#nj-pick-wrap").hidden = ci; // #381: the model picker never runs in a CI job
	for (const k of ["plan", "push"]) $(`#nj-ask-${k}`).checked = !$(`#nj-skip-${k}`).checked; // engineSwitched may have changed a skip
	const base = newJobNotice({ ci, skipPermissions: !!$("#nj-skip")?.checked, confirmPr: $("#nj-confirm").checked, runHooks: $("#nj-hooks").checked, skipPlanApproval: $("#nj-skip-plan").checked, skipPushApproval: $("#nj-skip-push").checked, skipMergeApproval: $("#nj-skip-merge").checked, skipPlan: $("#nj-skip-planner").checked, ...filingFlags(ci, $("#nj-issues").checked) });
	const picking = !ci && $("#nj-pick-skips").checked; // ADR 0046: the picker decides, so the two switches below it are off limits
	syncPhaseRows("nj", picking);
	const phase = phaseNotice({ ci, skipPlan: $("#nj-skip-planner").checked, skipReview: $("#nj-skip-reviewer").checked, skipPushApproval: $("#nj-skip-push").checked, pickSkips: picking });
	const n = (state.jobNotice = { text: [base.text, phase.text].filter(Boolean).join(" "), danger: base.danger || phase.danger });
	const el = $("#nj-notice");
	el.className = n.danger ? "bad-text" : "muted";
	el.innerHTML = esc(n.text);
}

async function startJob(t) {
	const problem = (message, field) => {
		state.startError = message;
		$("#nj-error").textContent = message;
		$("#nj-task").setAttribute("aria-invalid", String(field === $("#nj-task")));
		field?.focus();
	};
	let dialog;
	try {
		dialog = await optionsDialog();
	} catch (e) {
		return problem(e.message);
	}
	const task = $("#nj-task").value.trim();
	const repo = $("#nj-repo").value.trim();
	const ci = $("#nj-ci").checked;
	const skip = !!$("#nj-skip")?.checked;
	const issue = ci ? $("#nj-issue").value.trim() : "";
	const cap = capFieldValue($("#nj-cap").value, $("#nj-cap-unlimited").checked);
	const { models, error: modelError } = readModelRows("nj", JOB_ROLES);
	const flags = {
		...(issue ? { issue } : { task }),
		...(ci ? { confirmPr: $("#nj-confirm").checked, runHooks: $("#nj-hooks").checked } : {}),
		...filingFlags(ci, $("#nj-issues").checked),
		...(ci ? {} : { ...skipFlags("nj", state.jobDefaults.api), ...changedSwitch("nj-skip-planner", "skipPlan"), ...changedSwitch("nj-skip-reviewer", "skipReview") }), // a default stays the CLI's, with its own gate proof; another engine sends what it shows
		...(!ci && $("#nj-skip-merge")?.checked ? { skipMergeApproval: true } : {}), // the box only: never a default, never from Settings (ADR 0028)
		...(!ci && $("#nj-approvals")?.value ? { approvals: $("#nj-approvals").value } : {}), // "": Default, no --approvals (ADR 0029)
		...(!ci && $("#nj-base").value.trim() ? { base: $("#nj-base").value.trim() } : {}),
		...(!ci && $("#nj-engine")?.value ? { engine: $("#nj-engine").value } : {}), // "": Default, no --engine
		...(models && Object.keys(models).length ? { models } : {}),
		...(cap !== undefined ? { costCap: cap } : {}),
		...(!ci && $("#nj-pick-mode").value ? { pickMode: $("#nj-pick-mode").value } : {}),
	};
	if (!ci) {
		Object.assign(flags, changedSwitch("nj-pick-skips", "pickSkips")); // ADR 0046: Let the AI decide pins no phase, so the two phase switches send nothing then
		if ($("#nj-pick-skips").checked) {
			delete flags.skipPlan;
			delete flags.skipReview;
		}
	}
	if (!task && !issue) return problem("Say what crew should do.", $("#nj-task"));
	if (!repo) return problem("Choose a folder: tap the folder chip.", $("[data-pick-folder]"));
	if (modelError) return problem(modelError);
	problem("");
	state.starting = true; // a refresh that draws the composer again keeps Start off, so a second tap cannot start a second job
	t.disabled = true;
	t.setAttribute("aria-busy", "true");
	const run = await perform({ action: "run", repo, ci, ...flags, profile: skip ? "crew-plain" : "crew" }, problem);
	state.starting = false;
	const send = $("[data-start-job]");
	if (send) {
		send.disabled = false;
		send.removeAttribute("aria-busy");
	}
	if (!run) return; // the task and the options stay as you left them
	// The job is on its way: the right pane goes back to what needs you, not an empty New job (#319).
	Object.assign(state, { draftTask: "", composing: false });
	$("#nj-task").value = "";
	rememberFolder(repo);
	dialog.remove(); // the next job starts from Settings' defaults again
	state.jobNotice = undefined;
	window.dispatchEvent(new CustomEvent("crew:follow", { detail: run.id }));
}

document.addEventListener("click", async (ev) => {
	const t = ev.target.closest?.("button");
	if (!t) return;
	if ("jobOptions" in t.dataset) return optionsDialog().then((d) => d.showModal(), (e) => notify(e.message, true));
	if ("optionsDone" in t.dataset) return $("#opt-sheet")?.close();
	if ("startJob" in t.dataset) return startJob(t);
});
document.addEventListener("change", (ev) => {
	if (ev.target.dataset?.capUnlimited) $(`#${ev.target.dataset.capUnlimited}`).disabled = ev.target.checked; // #396: every "No job cap" box (unlimitedBox)
	if (ev.target.id === "nj-approvals") $("#nj-approvals-warn").hidden = ev.target.value !== "list";
	if (["nj-skip-merge", "nj-skip-planner", "nj-skip-reviewer", "nj-pick-skips"].includes(ev.target.id)) return updateJobNotice();
	const k = /^nj-ask-(plan|push)$/.exec(ev.target.id)?.[1];
	if (!k) return;
	$(`#nj-skip-${k}`).checked = !ev.target.checked;
	updateJobNotice();
});
