import { parkedConfirm, parkedHint, parkedOn, parkedWhy } from "/asks.js";
import { answersHtml, grantScope, summaryHtml } from "/layers.js";
import { autoMergeHtml } from "/merge.js";
import { outcomesHtml } from "/metrics.js";
import { boardScreen } from "/board.js";
import { benchSection } from "/bench.js";
import { canChangeCap, capCopy } from "/budget.js";
import { actionLabel, actionsFor, canRaiseCap, improvable, confirmCopy, costPercent, esc, explainStop, filingFlags, filterLog, findingsHtml, formatElapsed, jobFolder, jobIssue, MAX_COST_CAP_USD, newJobNotice, nextHint, relTime, routeFor, statusChip } from "/render.js";
import { autoSelect, stageBar, toolsScreen } from "/inbox.js";
import { jobList } from "/jobs.js";
import { agentMarkdown, taskParts } from "/markdown.js";
import { fallbackNotes, modelRows, ROLE_INFO } from "/models.js";
import { $, api, chip, isSplit, notify, pref, sheet, short, skipChip, state, stuckChip, time } from "/core.js";
import { ENGINE_OPTIONS, JOB_ROLES, jobDefaults, modelChoicesList, settingsScreen } from "/settings.js";

/** A CI proposal, or for a local or board job that ended as one (#100), its plan. */
const proposalOf = (j) => j.ci?.proposal ?? (j.status === "proposal" ? j.steps?.filter((s) => s.role === "planner").at(-1)?.output : undefined);

function confirm(action, job) {
	const accept = action === "accept";
	// A card's Approve push opens this sheet without the job page: a branch chosen on another job's page must not go with it.
	const base = state.bases?.jobId === job.id ? state.prBase : "";
	const c = parkedConfirm(action, job) ?? (action === "cap" ? capCopy(job) : confirmCopy(action, job, base));
	sheet(`<h2 id="sheet-title">${esc(c.title)}</h2><p>${esc(c.body)}</p>${c.list ? `<ul>${c.list.map((x) => `<li class="mono">${esc(x)}</li>`).join("")}</ul>` : ""}
		${job.profile === "crew-plain" && (accept || action === "approve" || action === "resume") ? `<p class="bad-text">This job started with no permission gate. Its next steps run the same way.</p>` : ""}
		${action === "reject" ? `<label for="reason">Reason (optional)</label><input id="reason" class="field" maxlength="200">` : ""}
		${c.scope ? grantScope() : ""}
		${c.result ? `<label for="result">What you did or found (optional, for the next step)</label><textarea id="result" class="field" maxlength="1000"></textarea>` : ""}
		${(action === "resume" && canRaiseCap(job)) || action === "cap" ? `<label for="cost-cap">New cost cap in dollars (at most ${MAX_COST_CAP_USD})</label><input id="cost-cap" class="field" type="number" inputmode="decimal" min="0" max="${MAX_COST_CAP_USD}" step="any" value="${action === "cap" || job.costTotal < job.costCap ? job.costCap : Math.min(MAX_COST_CAP_USD, Math.ceil(job.costTotal) + 5)}">` : ""}
		<div class="row"><button class="btn" data-close ${action === "reject" ? "autofocus" : ""}>Cancel</button><button class="btn ${c.danger ? "danger" : "primary"}" data-do="${accept ? "approve" : action === "cap" ? "resume" : action}" data-id="${esc(job.id)}" ${accept ? `data-base="${esc(base)}"` : ""} ${action === "approve" && job.status === "proposal" ? `data-post="1"` : action === "approve" && job.asksHash ? `data-asks="${esc(job.asksHash)}"` : action === "reject" ? `data-asks="${esc(job.asksHash ?? "none")}"` : ""}>${esc(c.confirm)}</button></div>`);
}

/**
 * The branch choice for a reviewed job. Asked once per visit: each re-render would otherwise go to the network and lose the
 * choice. An empty choice sends no --base: the job's own base, else the repo's default branch (#41).
 */
async function prBasePicker(j) {
	if (state.bases?.jobId !== j.id) {
		// The CLI's default, so Accept never depends on this list: `crew approve --base` checks the branch on origin before anything changes.
		state.bases = { jobId: j.id };
		state.prBase = "";
	}
	const into = state.prBase || j.prBase || "the repo's default branch";
	const fallback = `Accept opens the PR into ${esc(into)}, and stops without pushing if origin has no such branch. To choose another branch, use the command below.`;
	if (state.bases.error && Date.now() - state.bases.failedAt > 30_000) state.bases = { jobId: j.id }; // the 30 s refresh tries again
	if (state.bases.error) return `<p class="bad-text">${esc(state.bases.error)}. It tries again within a minute. ${fallback}</p>`;
	if (!state.bases.branches) {
		// Loaded after the page shows: a slow remote must not hold up the job page (#53).
		const mine = state.bases;
		mine.loading ??= api(`/api/jobs/${j.id}/branches`).then(
			({ branches }) => {
				if (state.bases === mine) mine.branches = branches;
			},
			(e) => {
				if (state.bases === mine) Object.assign(mine, { error: e.message, failedAt: Date.now() });
			},
		).finally(() => window.dispatchEvent(new Event("crew:render")));
		return `<p class="muted">Reading origin's branches... ${fallback}</p>`;
	}
	const { branches } = state.bases;
	if (!branches.length) return `<p class="bad-text">Origin has no other branch to open a PR into. ${fallback}</p>`;
	return `<label for="pr-base">Open the PR into</label>
		<select id="pr-base" class="field"><option value="" ${state.prBase ? "" : "selected"}>${esc(j.prBase ? `${j.prBase} (where it started)` : "the repo's default branch")}</option>${branches.filter((b) => b !== j.prBase).map((b) => `<option ${b === state.prBase ? "selected" : ""}>${esc(b)}</option>`).join("")}</select>`;
}

async function newJobSheet() {
	let defaults;
	try {
		defaults = await jobDefaults();
	} catch (e) {
		return notify(e.message, true);
	}
	state.jobDefaults = defaults;
	sheet(`<h2 id="sheet-title">New job</h2>
		<label for="nj-task">What should crew do?</label><textarea id="nj-task" class="field" maxlength="4000">${esc(state.draftTask ?? "")}</textarea>
		<div class="form-2">
			<div><label for="nj-repo">Folder (a repo on this machine)</label>
			<div class="row"><input id="nj-repo" class="field grow" list="repos" value="${esc(pref("lastRepo"))}" autocapitalize="off" autocorrect="off" placeholder="/absolute/path"><button class="btn" type="button" data-pick-folder="nj">Choose folder</button></div>
			<datalist id="repos">${state.config.repos.map((r) => `<option value="${esc(r)}">`).join("")}</datalist></div>
			<div><label for="nj-cap">Cost cap in dollars (optional, at most ${MAX_COST_CAP_USD})</label>
			<input id="nj-cap" class="field" type="number" inputmode="decimal" min="0" max="${MAX_COST_CAP_USD}"></div>
			<div><label for="nj-base">Start from branch (optional, not for CI mode)</label>
			<input id="nj-base" class="field" autocapitalize="off" autocorrect="off" placeholder="origin's default branch" aria-describedby="nj-base-help"><p id="nj-base-help" class="muted">The review and the PR go against this branch.</p></div>
			<div id="nj-engine-wrap"><label for="nj-engine">Agent engine (not for CI mode)</label>
			<select id="nj-engine" class="field" aria-describedby="nj-engine-help"><option value="" selected>Default (Settings: ${esc(ENGINE_OPTIONS.find(([v]) => v === (defaults.engine ?? "pi"))?.[1].replace(/ \(.*/, "") ?? "northernaut-pi")})</option>${ENGINE_OPTIONS.map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</select>
			<p id="nj-engine-help" class="muted">Default sends no engine: the crew process decides as for crew run, so its CREW_ENGINE beats Settings. The job keeps this engine for Approve and Resume.</p></div>
		</div>
		<div class="flag"><div class="row"><input type="checkbox" id="nj-ci" aria-describedby="nj-ci-help"><label for="nj-ci">Run in CI mode (crew run --ci)</label></div>
		<div id="nj-ci-help" class="flag-help">
			<p class="when-off"><b>Off:</b> Crew stops for your approval after the plan and before the push.</p>
			<p class="when-on"><b>On:</b> Crew plans, adds a failing test, makes the fix and gets a review. Then it pushes with plain git push and opens a draft PR. It asks you first only if the box below is on.</p>
			<p>Crew does not push if the plan or change touches Tier 2 (risky) files, or if the tests do not fail before the fix and pass after it. The repo needs a test command. Crew switches branch in your checkout, so the checkout must have no uncommitted changes.</p>
		</div></div>
		<div id="nj-ci-opts" class="indent" hidden>
			<label for="nj-issue">GitHub issue to work on, in place of the text above (optional)</label>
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
		<fieldset id="nj-auto-wrap" class="approvals"><legend>Run without approval</legend>
			<div class="flag"><div class="row"><input type="checkbox" id="nj-skip-plan" aria-describedby="nj-skip-plan-help" data-initial="${defaults.skips.plan ? "1" : "0"}" ${defaults.skips.plan ? "checked" : ""}><label for="nj-skip-plan">Skip plan approval</label></div>
			<div id="nj-skip-plan-help" class="flag-help">
				<p class="when-off"><b>Off:</b> Crew stops for you after the plan, before any work.</p>
				<p class="when-on"><b>On:</b> Work starts as soon as the plan is written. No person reads it first.</p>
			</div></div>
			<div class="flag"><div class="row"><input type="checkbox" id="nj-skip-push" aria-describedby="nj-skip-push-help" data-initial="${defaults.skips.push ? "1" : "0"}" ${defaults.skips.push ? "checked" : ""}><label for="nj-skip-push">Skip push approval</label></div>
			<div id="nj-skip-push-help" class="flag-help">
				<p class="when-off"><b>Off:</b> Crew stops for you after the review, before the push.</p>
				<p class="when-on"><b>On:</b> When the review says APPROVE, crew pushes and opens a PR. It still stops for you on the stop list. It merges only with Merge my PRs on in Settings, which holds the defaults.</p>
			</div></div>
		</fieldset>
		<div class="flag"><div class="row"><input type="checkbox" id="nj-issues" aria-describedby="nj-issues-help" ${defaults.fileIssues ? "checked" : ""}><label for="nj-issues">File issues automatically</label></div>
		<div id="nj-issues-help" class="flag-help">
			<p class="when-off"><b>Off:</b> Crew only lists them on the job page, and files them when you tap File issues.</p>
			<p class="when-on"><b>On:</b> When the job stops, once its plan passed (CI mode: after the push), crew files the bugs and ideas its steps found outside the task. Settings holds the default for a local job. Off by default in CI mode: this is model text, sent with your login.</p>
		</div></div>
		${state.config.allowPlain ? `<div class="flag"><div class="row"><input type="checkbox" id="nj-skip" aria-describedby="nj-skip-help"><label for="nj-skip">Skip permissions (no gate)</label></div>
		<div id="nj-skip-help" class="flag-help">
			<p class="when-off"><b>Off:</b> Agents run on your Pi setup. The permission gate of the northernaut-pi package can block destructive commands, outbound commands, and work on Tier 2 paths or paths outside the project.</p>
			<p class="when-on"><b>On:</b> Agents run on plain Pi with its extensions off, so with no gate and no MCP tools. Nothing checks their commands before they run.</p>
			<p>The job keeps this choice: Approve and Resume run it the same way, so it covers every step. Not for a GitHub issue: other people write that text. Not for a repo with a sandbox: the sandbox needs an extension, so bash would run on the host, and crew refuses the step.</p>
		</div></div>` : ""}
		<details class="flag"><summary>Models for this job (optional)</summary>
			${modelRows("nj", JOB_ROLES, {}, {}, ROLE_INFO)}
			${modelChoicesList(defaults.modelChoices)}
		</details>
		<div class="sheet-foot"><p id="nj-notice"></p><p id="nj-error" class="bad-text" role="alert"></p>
		<div class="row"><button class="btn" data-close>Cancel</button><button class="btn primary" data-start-job>Start</button></div></div>`, true);
	updateJobNotice();
}

function updateJobNotice() {
	const ci = $("#nj-ci").checked;
	$("#nj-ci-opts").hidden = !ci;
	$("#nj-auto-wrap").hidden = ci;
	if ($("#nj-engine-wrap")) $("#nj-engine-wrap").hidden = ci;
	const n = newJobNotice({ ci, skipPermissions: !!$("#nj-skip")?.checked, confirmPr: $("#nj-confirm").checked, runHooks: $("#nj-hooks").checked, skipPlanApproval: $("#nj-skip-plan").checked, skipPushApproval: $("#nj-skip-push").checked, ...filingFlags(ci, $("#nj-issues").checked) });
	const el = $("#nj-notice");
	el.className = n.danger ? "bad-text" : "muted";
	el.innerHTML = esc(n.text);
}

/** A number from a job file, which a step can write: never markup on the page (#36). */
const num = (v) => esc(String(Number(v)));
const money = (v, digits) => esc(Number(v).toFixed(digits));

// ---- screens ----
/**
 * With no job in the address on a wide screen: the first job that needs you. It stays while it exists, so the pane does not jump when
 * the list changes; the address is left alone, so a phone turned back upright shows the inbox.
 */
async function autoJob() {
	const [jobs, report] = await Promise.all([state.allJobs ?? api("/api/jobs"), (state.summary ?? Promise.resolve(undefined)).catch(() => undefined)]);
	return (state.autoJobId = autoSelect(jobs, report?.held, state.autoJobId));
}

/** One pane on a phone. On a wide screen the list stays beside the job, so you can move through the jobs that wait for you. */
async function jobsScreen() {
	if (!isSplit()) return state.jobId ? jobDetail(state.jobId) : jobList();
	const shown = state.jobId ?? (await autoJob());
	const [list, detail] = await Promise.all([jobList(), shown ? jobDetail(shown) : `<p class="empty">Nothing needs you. Choose a job from the list.</p>`]);
	return `<div class="split"><div class="split-list" data-scroll="list">${list}</div><div class="split-detail" data-results>${detail}</div></div>`;
}

const STEP_TONE = { done: "good", failed: "bad", running: "active" };

/** The newest step and any that did not finish start open. Your own choice outlives the refresh that rebuilds the page. */
function stepBlock(j, s, i) {
	const key = `${j.id}:${i}`;
	const open = state.openSteps[key] ?? (i === j.steps.length - 1 || s.status !== "done");
	const head = `<h3>${esc(s.role)} · round ${num(s.round)}</h3> <span class="chip ${STEP_TONE[s.status] ?? ""}">${esc(s.status)}</span>
		<span class="meta">${esc(s.model)}${s.fallbackFrom ? ` (fallback for ${esc(s.fallbackFrom.model)})` : ""} · <span class="num">$${money(s.cost, 3)}</span> · ${esc(time(s.startedAt))}${s.status === "running" ? ` · ${formatElapsed(Date.now() - new Date(s.startedAt))}` : ""}${s.blocked?.length ? ` · <b class="bad-text">${s.blocked.length} blocked</b>` : ""}</span>`;
	if (!s.output && !s.error) return `<div class="entry ${esc(s.status)}">${head}</div>`;
	return `<details class="entry ${esc(s.status)}" data-step="${esc(key)}" ${open ? "open" : ""}><summary>${head}</summary>${s.output ? `<div class="doc md" data-scroll="step-${i}">${agentMarkdown(s.output)}</div>` : `<pre data-scroll="step-${i}">${esc(s.error)}</pre>`}</details>`;
}

/** The step whose output is next to the buttons: one line here, so the plan or the review is not on the page twice. */
const shownAbove = (j, s) => `<div class="entry ${esc(s.status)}"><h3>${esc(s.role)} · round ${num(s.round)}</h3> <button type="button" class="link" data-jump="decide-title">Shown above, next to the buttons</button></div>`;

async function jobDetail(id) {
	const j = await api(`/api/jobs/${id}`);
	const picker = j.status === "awaiting_push_approval" ? await prBasePicker(j) : "";
	const hint = parkedHint(j) ?? nextHint(j, state.prBase);
	const acts = actionsFor(j);
	if (canChangeCap(j)) acts.push("cap"); // #113: crew resume --cost-cap, handed to the live run if one drives it
	const isMain = (a) => a === "approve" || a === "accept" || a === "resume";
	const tone = statusChip(j.status).tone;
	const task = taskParts(j.task);
	const taskKey = `task:${j.id}`;
	const why = parkedWhy(j) ?? explainStop(j);
	const nextStep = `${hint.text ? `<p>${esc(hint.text)}</p>` : ""}
		${picker}
		${hint.command ? `<div class="cmd"><code>${esc(hint.command)}</code><button class="btn" data-copy="${esc(hint.command)}">Copy</button></div>` : ""}
		${j.status === "pushing" && j.liveRun ? `<button class="btn primary" data-run="${esc(j.liveRun)}">Open the push output</button>` : ""}`;
	const bar = acts.length ? `<div class="action-bar" role="group" aria-label="Decide">${[...acts.filter(isMain), ...acts.filter((a) => !isMain(a))].map((a) => `<button class="btn ${isMain(a) ? "primary" : a === "reject" || a === "delete" ? "danger" : ""}" data-confirm="${a}" data-id="${esc(j.id)}">${esc(a === "cap" ? "Change cost cap" : actionLabel(a, j))}</button>`).join("")}</div>` : "";
	// The decision box sits next to what it decides on: the plan, the review, or a parked job's commands under What happened.
	const about = { awaiting_plan_approval: ["The plan", "planner"], awaiting_push_approval: ["The review", "reviewer"] }[j.status];
	const aboutStep = about && j.steps.findLast((s) => s.role === about[1] && s.output);
	const decision = aboutStep ? `<section class="decision" aria-labelledby="decide-title"><div class="decision-doc"><h2 id="decide-title" tabindex="-1">${about[0]}</h2><div class="doc md" data-scroll="decide">${agentMarkdown(aboutStep.output)}</div></div>${bar}</section>` : parkedOn(j) ? bar : "";
	return `<article class="stack job">
		<button class="btn" data-back>← Jobs</button>
		<div class="row">${chip(j.status)}${stuckChip(j)}${j.verdict ? `<span class="chip">${esc(j.verdict)}</span>` : ""}${j.profile === "crew-plain" ? `<span class="chip bad">no gate</span>` : ""}${skipChip(j)}</div>
		<h2 id="job-title" class="job-title" tabindex="-1">${esc(task.title)}</h2>
		${stageBar(j)}
		${why ? `<section class="next ${tone === "attention" || tone === "bad" ? tone : ""}" aria-label="What happened"><h2>What happened</h2><ul>${why.points.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>${why.commands ? `<ul class="park-cmds">${why.commands.map((c) => `<li><pre class="cmd-block"><code>${esc(c.command)}</code></pre><p class="meta">${esc(c.note)}</p></li>`).join("")}</ul>` : ""}${why.todo.length ? `<h3>What to do</h3><ul>${why.todo.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}</section>` : ""}
		${nextStep.trim() ? `<section class="next ${tone === "attention" || tone === "bad" ? tone : ""}" aria-label="Next step">${nextStep}</section>` : ""}
		${decision}
		<dl class="facts"><dt>Folder</dt><dd>${esc(jobFolder(j))}</dd>${j.baseRepo && j.repo !== j.baseRepo ? `<dt>Worktree</dt><dd>${esc(j.repo)}</dd>` : ""}<dt>Branch</dt><dd class="mono">${esc(j.branch)}</dd><dt>Job</dt><dd class="mono">${esc(j.id)}</dd>${jobIssue(j) ? `<dt>Issue</dt><dd>#${jobIssue(j)}${j.assignedByCrew ? ", assigned to you by crew" : ""}</dd>` : ""}${j.prBase ? `<dt>PR into</dt><dd class="mono">${esc(j.prBase)}</dd>` : ""}${j.repoCommands?.length ? `<dt>Repo scripts</dt><dd class="mono">${esc(j.repoCommands.join(", "))}</dd>` : ""}</dl>
		${task.body ? `<details class="flag" data-step="${esc(taskKey)}" ${state.openSteps[taskKey] ?? true ? "open" : ""}><summary>Task details</summary><div class="doc md" data-scroll="task">${agentMarkdown(task.body)}</div></details>` : ""}
		${j.note ? `<p class="job-note">${esc(j.note)}</p>` : ""}${fallbackNotes(j).map((n) => `<p class="job-note">${esc(n)}</p>`).join("")}${j.gateWarning && !["done", "cancelled"].includes(j.status) ? `<p class="bad-text">${esc(j.gateWarning)}</p>` : ""}
		${/^https:\/\//.test(j.prUrl ?? "") ? `<p><a href="${esc(j.prUrl)}" rel="noopener noreferrer">Open the pull request</a></p>` : ""}
		<div><div class="row"><span class="muted grow">Cost</span><span class="muted num">$${money(j.costTotal, 2)} of $${num(j.costCap)}</span></div><div class="bar" role="progressbar" aria-label="Cost so far" aria-valuenow="${costPercent(j)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${costPercent(j)}%"></span></div></div>
		${findingsHtml(j)}
		${answersHtml(j)}
		${autoMergeHtml(j)}
		${proposalOf(j) ? `<h2>Proposal</h2><div class="doc md">${agentMarkdown(proposalOf(j))}</div>` : ""}
		<h2>Steps</h2>
		${j.steps.length ? j.steps.map((s, i) => (s === aboutStep ? shownAbove(j, s) : stepBlock(j, s, i))).reverse().join("") : `<p class="muted">No steps yet.</p>`}
		${decision ? "" : bar}
	</article>`;
}

/** A job as a log row names it: its title as the link, its id after it (#228: rows showed only the id). A job deleted since shows its id. */
const jobLink = (id, titles) => `<a href="${esc(routeFor({ tab: "jobs", jobId: id }))}">${esc(titles.get(id) ?? id)}</a>${titles.has(id) ? ` <span class="mono">${esc(id)}</span>` : ""}`;

function logEntry(e, opened, titles) {
	const key = `log:${e.jobId}:${e.role}:${e.round}`;
	const head = `<h3>${esc(e.role)} · round ${e.round}</h3> <span class="chip ${STEP_TONE[e.status] ?? ""}">${esc(e.status)}</span>
		<span class="meta">${jobLink(e.jobId, titles)} · ${esc(short(e.repo))} · ${esc(time(e.ts))}</span>`;
	if (!e.text) return `<div class="entry ${esc(e.status)}">${head}</div>`;
	return `<details class="entry ${esc(e.status)}" data-step="${esc(key)}" ${state.openSteps[key] ?? opened ? "open" : ""}><summary>${head}</summary><div class="doc md">${agentMarkdown(e.text.slice(0, 4000))}</div></details>`;
}

async function logsScreen() {
	const f = state.logFilters;
	const p = new URLSearchParams({ limit: "300", ...(f.role && { role: f.role }), ...(f.jobId && { jobId: f.jobId }), ...(f.repo && { repo: f.repo }) });
	const [entries, running, runs, jobs] = await Promise.all([api(`/api/log?${p}`), api("/api/running"), api("/api/runs"), state.allJobs ?? api("/api/jobs")]);
	const shown = filterLog(entries, { q: f.q }).reverse();
	const titles = new Map(jobs.map((j) => [j.id, taskParts(j.task).title]));
	return `<div class="stack">
		<div class="row"><select id="l-role" class="field grow" aria-label="Agent"><option value="">All agents</option>${["planner", "reproducer", "worker", "reviewer", "coach", "triager"].map((r) => `<option ${f.role === r ? "selected" : ""}>${r}</option>`).join("")}</select>
		<input id="l-q" class="field grow" type="search" placeholder="Search text" value="${esc(f.q)}" aria-label="Search logs">
		<input id="l-job" class="field grow" placeholder="Job id" value="${esc(f.jobId)}" aria-label="Job id" autocapitalize="off"><input id="l-repo" class="field grow" placeholder="Repo path" value="${esc(f.repo)}" aria-label="Repo" autocapitalize="off"></div>
		<div class="columns" data-results>
			<div class="stack">
				${running.length ? `<h2>Running now</h2>${running.map((r) => `<div class="entry running"><h3>${esc(r.role)} · round ${r.round}</h3><span class="meta">${jobLink(r.jobId, titles)} · ${formatElapsed(r.elapsedMs)}</span></div>`).join("")}` : ""}
				<h2>Steps</h2>
				${shown.length ? shown.map((e) => logEntry(e, Boolean(f.q), titles)).join("") : `<p class="empty">No log entries match.</p>`}
			</div>
			<div class="stack">
				<h2>Panel runs</h2>
				${runs.slice(0, 15).map((r) => `<button class="card" data-run="${esc(r.id)}"><div class="row"><span class="chip ${r.endedAt ? (r.exitCode === 0 ? "good" : "bad") : "active"}">${r.endedAt ? (r.exitCode === 0 ? "ok" : `exit ${r.exitCode ?? "?"}`) : "running"}</span><b>${esc(r.action)}${r.argv?.includes("--ci") ? " --ci" : ""}</b><span class="muted">${esc(r.profile)}</span><span class="when" title="${esc(time(r.startedAt))}">${esc(relTime(r.startedAt))}</span></div>${r.jobId ? `<div class="meta">${esc(titles.get(r.jobId) ?? "")} <span class="mono">${esc(r.jobId)}</span></div>` : ""}</button>`).join("") || `<p class="muted">None yet.</p>`}
			</div>
		</div>
	</div>`;
}

async function improveScreen() {
	const [runs, all] = await Promise.all([api("/api/improve"), state.allJobs ?? api("/api/jobs")]);
	const jobs = all.filter(improvable); // the jobs crew accepts, no more and no fewer (#57)
	return `<div class="columns">
		<div class="stack">
			<div><label for="i-job">Learn from a finished job</label>
			<select id="i-job" class="field">${jobs.map((j) => `<option value="${esc(j.id)}" ${state.improveJob === j.id ? "selected" : ""}>${esc(j.id)} · ${esc(taskParts(j.task).title.slice(0, 40))}</option>`).join("") || `<option value="">No finished jobs</option>`}</select></div>
			<button class="btn primary" data-improve ${jobs.length ? "" : "disabled"}>Start improve</button>
			<p class="muted">It tries skill edits and keeps winners on a local branch in northernaut-pi. Costs money (capped).</p>
		</div>
		<div class="stack" data-results>
			<h2>Runs</h2>
			${runs.length ? runs.map((r) => `<div class="card plain"><div class="row">${chip(r.status)}<b>${esc(r.id)}</b></div>
				<div class="meta">${esc(r.note ?? "")}${r.costTotal !== undefined ? ` · $${Number(r.costTotal).toFixed(2)}` : ""}</div>
				${(r.arms ?? []).map((a) => `<p class="muted">${esc(a.label)}: ${esc(a.why)}${a.edit !== undefined && (r.winners ?? []).includes(a.edit) ? " ★ wins" : ""}</p>`).join("")}
				${r.branch ? `<div class="cmd"><code>${esc(r.branch)}</code><button class="btn" data-copy="${esc(r.branch)}">Copy</button></div>` : ""}</div>`).join("") : `<p class="empty">No improve runs yet.</p>`}
		</div>
	</div>`;
}

/** What a person must fix first: failed checks, then warnings, then the rest, each in the server's order (#228). */
const CHECK_ORDER = { fail: 0, warn: 1, ok: 2 };

async function systemScreen() {
	const s = await api("/api/system");
	return `<div class="stack"><h2 style="margin-top:0">Connections</h2>
		<div class="grid">${[...s.checks].sort((a, b) => CHECK_ORDER[a.status] - CHECK_ORDER[b.status]).map((c) => `<div class="card plain"><div><span class="dot ${c.status}" aria-hidden="true"></span><b>${esc(c.name)}</b> <span class="muted">${esc(c.status)}</span></div><div class="meta">${esc(c.detail)}</div>${c.hint ? `<p class="muted">Fix: ${esc(c.hint)}</p>` : ""}</div>`).join("")}</div>
		<h2>northernaut-pi</h2>
		<p class="muted">Branch: ${esc(s.branches.current ?? "unknown")}</p>
		${s.branches.improve.length ? `<p>Waiting for review:</p>${s.branches.improve.map((b) => `<div class="cmd"><code>${esc(b)}</code></div>`).join("")}` : `<p class="muted">No improve/* branches.</p>`}
		<h2>Skills (${s.skills.length})</h2>
		<div class="grid">${s.skills.map((k) => `<div class="card plain"><b>${esc(k.name)}</b><div class="meta">${esc(k.description)}</div></div>`).join("") || `<p class="muted">Not found.</p>`}</div>
		${outcomesHtml(s.metrics)}
		${benchSection()}
		<h2>Pi sessions</h2>
		<div class="grid">${s.sessions.slice(0, 20).map((x) => `<div class="card plain">${esc(x.name)}<div class="meta">${esc(time(x.modifiedAt))} · ${Math.round(x.bytes / 1024)} KB</div></div>`).join("") || `<p class="muted">None.</p>`}</div>
	</div>`;
}

const SCREENS = { jobs: jobsScreen, board: boardScreen, logs: logsScreen, improve: improveScreen, system: systemScreen, settings: settingsScreen, tools: async () => toolsScreen() };

export { confirm, newJobSheet, SCREENS, updateJobNotice };
