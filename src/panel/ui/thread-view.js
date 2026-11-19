// The thread of one job (Job threads, ui-review S3 and S4) at #job/<id>: a sticky header, a one-line pin to the open decision, the messages
// (threadMessages), a note field sent only with a button answer, and the details drawer. Every job and model text goes through esc.
import { approvalsText, parkedWhy } from "/asks.js";
import { canChangeCap } from "/budget.js";
import { canChangePickMode, pickModeLabel } from "/pick-mode.js";
import { stageBar } from "/inbox.js";
import { answersHtml } from "/layers.js";
import { agentMarkdown, taskParts } from "/markdown.js";
import { autoMergeHtml } from "/merge.js";
import { fallbackNotes } from "/models.js";
import { mergeHtml, prNumber } from "/thread-merge.js";
import { actionLabel, actionsFor, costPercent, esc, explainStop, findingsHtml, folderName, formatElapsed, jobFolder, jobIssue, nextHint } from "/render.js";
import { api, skipChip, state, stuckChip, time } from "/core.js";
import { listJobChip } from "/list-runs.js";
import { chatMessageHtml, chatRunState, threadChatBar } from "/chat.js";
import { cardButtons, sandboxText, threadMessages } from "/thread.js";

export const STEP_TONE = { done: "good", failed: "bad", running: "active" };
/** A number from a job file, which a step can write: never markup on the page (#36). */
const num = (v) => esc(String(Number(v)));
const money = (v, digits) => esc(Number(v).toFixed(digits));
const icon = (d, tone = "") => `<svg class="ico ${tone}" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const ICON = { back: "M15 5l-7 7 7 7", done: "M5 12l5 5 9-10", failed: "M6 6l12 12M18 6L6 18", answered: "M4 12a8 8 0 1 0 3-6.2M4 4v4h4", info: "M12 8h.01M11 12h1v5h1M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", close: "M6 6l12 12M18 6L6 18" };
const BTN = { primary: "primary", outline: "outline", danger: "danger", plain: "" };

/** A CI proposal, or for a local or board job that ended as one (#100), its plan. */
const proposalOf = (j) => j.ci?.proposal ?? (j.status === "proposal" ? j.steps?.filter((s) => s.role === "planner").at(-1)?.output : undefined);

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
	const fallback = `Create PR opens it into ${esc(into)}, and stops without pushing if origin has no such branch. To choose another branch, use the command in Details.`;
	if (state.bases.error && Date.now() - state.bases.failedAt > 30_000) state.bases = { jobId: j.id }; // the 30 s refresh tries again
	if (state.bases.error) return `<p class="bad-text">${esc(state.bases.error)}. It tries again within a minute. ${fallback}</p>`;
	if (!state.bases.branches) {
		// Loaded after the page shows: a slow remote must not hold up the thread (#53).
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

/**
 * The PR of a finished job as GitHub shows it now, for the Merge control (#268): the board's read of the job's folder, kept 30 s per job and
 * shown while it reloads, so a refresh never goes back to "Reading". A merge asks for a fresh one (`fresh`).
 */
function livePr(j) {
	if (!prNumber(j)) return undefined;
	if (state.threadPr?.jobId !== j.id) state.threadPr = { jobId: j.id, repo: j.baseRepo ?? j.repo };
	const mine = state.threadPr;
	if (!mine.loading && (!mine.at || Date.now() - mine.at > 30_000)) {
		const query = new URLSearchParams({ repo: mine.repo, ...(mine.fresh && { fresh: "1" }) });
		mine.fresh = false;
		mine.loading = api(`/api/board?${query}`).then(
			({ github }) => Object.assign(mine, { board: github }),
			(e) => Object.assign(mine, { board: { error: e.message } }),
		).finally(() => {
			mine.loading = null;
			mine.at = Date.now();
			if (state.threadPr === mine) window.dispatchEvent(new Event("crew:render"));
		});
	}
	return mine;
}

/** A step with its raw output, for the drawer. The newest step and any that did not finish start open; your choice outlives a refresh. */
/** The gate's rules of a step's refusals (ADR 0008 decision 7), each once; empty for an older gate. */
const ruleList = (s) => [...new Set(Object.values(s.refusalRules ?? {}))].join(", ");

function stepBlock(j, s, i) {
	const key = `${j.id}:${i}`;
	const open = state.openSteps[key] ?? (i === j.steps.length - 1 || s.status !== "done");
	const head = `<h4>${esc(s.role)} · round ${num(s.round)}</h4> <span class="chip ${STEP_TONE[s.status] ?? ""}">${esc(s.status)}</span>
		<span class="meta">${esc(s.model)}${s.fallbackFrom ? ` (fallback for ${esc(s.fallbackFrom.model)})` : ""} · <span class="num">$${money(s.cost, 3)}</span> · ${esc(time(s.startedAt))}${s.status === "running" ? ` · ${formatElapsed(Date.now() - new Date(s.startedAt))}` : ""}${s.blocked?.length ? ` · <b class="bad-text">${s.blocked.length} blocked</b>${ruleList(s) ? ` (rule: ${esc(ruleList(s))})` : ""}` : ""}</span>`;
	if (!s.output && !s.error) return `<div class="entry ${esc(s.status)}">${head}</div>`;
	return `<details class="entry ${esc(s.status)}" data-step="${esc(key)}" ${open ? "open" : ""}><summary>${head}</summary>${s.output ? `<div class="doc md" data-scroll="step-${i}">${agentMarkdown(s.output)}</div>` : `<pre data-scroll="step-${i}">${esc(s.error)}</pre>`}</details>`;
}

/** Why a job stopped and what to do, from what it saved; else the next-step sentence. */
function stopBody(j) {
	const why = explainStop(j);
	if (!why) return nextHint(j, state.prBase).text ? `<p>${esc(nextHint(j, state.prBase).text)}</p>` : "";
	return `<ul class="plain">${why.points.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>${why.todo.length ? `<p class="meta">${why.todo.map(esc).join(" ")}</p>` : ""}`;
}

/** The commands a parked job waits on, each in its own block, one line of why, and the full rules folded (#101, #180). */
function commandBody(j) {
	const why = parkedWhy(j);
	const n = why.commands.length;
	const escaped = j.pendingCommands.some((c, i) => why.commands[i].command !== c.command);
	return `<ul class="park-cmds">${why.commands.map((c) => `<li><pre class="cmd-block"><code>${esc(c.command)}</code></pre><p class="meta">${esc(c.note)}</p></li>`).join("")}</ul>
		<p>In <b>${esc(folderName(jobFolder(j)))}</b> (the job's worktree). The safety check could not rate ${n === 1 ? "it, so it waits" : "them, so they wait"} for you.${escaped ? " A \\n, \\t or \\r is a newline, tab or carriage return, \\\\ a backslash, \\u{hex} any other character." : ""}</p>
		<details class="more"><summary>What each answer does</summary><ul>${why.points.map((t) => `<li>${esc(t)}</li>`).join("")}${why.todo.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></details>`;
}

function cardBody(m, j, picker, merge) {
	const step = j.steps[m.step];
	if (m.kind === "plan") return `<p>Approve to start the work.</p>${step ? `<div class="doc md" data-scroll="decide">${agentMarkdown(step.output)}</div>` : ""}`;
	if (m.kind === "review") return `<dl class="card-facts"><div><dt>Review</dt><dd>${esc(j.verdict ?? "no verdict")}</dd></div><div><dt>Branch</dt><dd class="mono">${esc(j.branch)}</dd></div><div><dt>Cost</dt><dd class="num">$${money(j.costTotal, 2)}</dd></div></dl>${step ? `<div class="doc md" data-scroll="decide">${agentMarkdown(step.output)}</div>` : ""}${picker}`;
	if (m.kind === "command") return commandBody(j);
	if (m.type === "result") return `<p>${esc(m.detail)}</p>${m.prUrl ? `<p><a href="${esc(m.prUrl)}" rel="noopener noreferrer">Open the pull request</a></p>${merge}` : ""}${j.status === "done" ? "" : stopBody(j)}`;
	return `${stopBody(j)}${proposalOf(j) ? `<details class="more"><summary>The proposal</summary><div class="doc md">${agentMarkdown(proposalOf(j))}</div></details>` : ""}`;
}

/**
 * The last card: what waits, why it stopped, or the result. Its buttons open the same confirm sheets as before (`data-confirm`), and say
 * what the card was drawn from (`data-status`, `data-asks`): a job that moved on since gets no sheet (cardStale).
 */
function card(m, j, picker, merge) {
	const tone = m.type === "failed" ? "bad" : m.type === "result" ? (m.outcome === "done" ? "good" : "muted") : "attn";
	const buttons = cardButtons(j, m).map((b) => `<button class="btn ${BTN[b.tone]}" data-confirm="${b.action}" data-id="${esc(j.id)}" data-status="${esc(j.status)}" data-asks="${esc(j.asksHash ?? "")}"${b.scope ? ` data-scope="${b.scope}"` : ""}>${esc(b.label)}</button>`).join("");
	return `<li class="msg from-crew"><section class="dcard ${tone}" aria-labelledby="decide-title"><h3 id="decide-title" tabindex="-1">${esc(m.title)}</h3>${cardBody(m, j, picker, merge)}${buttons ? `<div class="dcard-do" role="group" aria-label="Your answer">${buttons}</div>` : ""}</section></li>`;
}

/** The picker answers with JSON: one readable line for each role, not one long line to scroll, under the step's mode line (#381). Anything else shows as is. */
function pickerOut(text, why) {
	try {
		const picks = JSON.parse(text.match(/```crew-picks\s*([\s\S]*?)```/)?.[1] ?? text);
		const rows = Object.entries(picks).map(([role, p]) => `<li><strong>${esc(role)}</strong> <code>${esc(p?.model ?? "")}</code><br>${esc(p?.why ?? "")}</li>`);
		return rows.length ? `${why ? `<p class="muted pick-why">${esc(why)}</p>` : ""}<ul class="pick-out">${rows.join("")}</ul>` : "";
	} catch {
		return "";
	}
}

const OUT_LABEL = { planner: "Show plan", reviewer: "Show review" };

function message(m, j, picker, cardStep, merge) {
	if (m.type.startsWith("chat-")) return chatMessageHtml(m, j.id);
	if (m.type === "task") return `<li class="msg from-person"><div class="bubble person"><p class="task-title">${esc(m.title)}</p>${m.body ? `<details class="more" data-step="task:${esc(j.id)}" ${state.openSteps[`task:${j.id}`] ? "open" : ""}><summary>More</summary><div class="doc md">${agentMarkdown(m.body)}</div></details>` : ""}</div><p class="msg-meta">You · ${esc(time(m.time))}</p></li>`;
	if (m.type === "person") return `<li class="msg from-person"><div class="bubble person">${esc(m.text)}</div><p class="msg-meta">You · ${esc(time(m.time))}</p></li>`;
	if (m.type === "answered") return `<li class="msg from-crew"><p class="answered">${icon(ICON.answered)}<span>${esc(m.text).replace(/`([^`]+)`/g, "<code>$1</code>")}</span></p></li>`; // after esc: the code holds no markup
	if (m.type === "step-running") return `<li class="msg from-crew"><div class="typing${m.stalled ? " stalled" : ""}"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span>${esc(m.text)}</span>${j.status === "pushing" && j.liveRun ? `<button class="btn small" data-run="${esc(j.liveRun)}">Open the push output</button>` : ""}</div></li>`;
	if (m.type === "step-done") {
		const s = j.steps[m.step];
		const key = `out:${j.id}:${m.step}`;
		// The plan or the review the card shows is not on the page twice.
		const out = m.step === cardStep ? "" : s.output ? (s.role === "picker" && pickerOut(s.output, s.modelWhy)) || `<div class="doc md" data-scroll="out-${m.step}">${agentMarkdown(s.output)}</div>` : s.error ? `<pre>${esc(s.error)}</pre>` : "";
		return `<li class="msg from-crew"><div class="bubble crew">${icon(s.status === "done" ? ICON.done : ICON.failed, s.status === "done" ? "good" : "bad")}<div class="grow"><p>${esc(m.text)}</p>${out ? `<details class="out" data-step="${esc(key)}" ${state.openSteps[key] ? "open" : ""}><summary>${OUT_LABEL[s.role] ?? "Show output"}</summary>${out}</details>` : ""}</div></div></li>`;
	}
	return card(m, j, picker, merge);
}

/** Every action of the job, also the ones no card offers (Delete, Change cost cap), in the drawer; stale ones are refused as a card's are. */
function allActions(j) {
	const acts = actionsFor(j);
	if (canChangeCap(j)) acts.push("cap"); // #113: crew resume --cost-cap, handed to the live run if one drives it
	if (canChangePickMode(j)) acts.push("pick"); // #381: crew resume --pick-mode, the same handover
	return acts.map((a) => `<button class="btn ${a === "reject" || a === "delete" ? "danger" : ""}" data-confirm="${a}" data-id="${esc(j.id)}" data-status="${esc(j.status)}" data-asks="${esc(j.asksHash ?? "")}">${esc(a === "cap" ? "Change cost cap" : a === "pick" ? "Change pick mode" : a === "accept" ? "Create PR" : actionLabel(a, j))}</button>`).join("");
}

function drawer(j) {
	const models = [...new Map((j.steps ?? []).map((s) => [s.role, s.model])).entries()];
	const command = nextHint(j, state.prBase).command ?? `crew status ${j.id}`;
	const notes = [j.note, ...fallbackNotes(j), ...new Set((j.steps ?? []).map((s) => s.gateNote))].filter(Boolean).map((n) => `<p class="job-note">${esc(n)}</p>`).join("");
	return `<aside class="drawer" id="details-${esc(j.id)}" aria-labelledby="details-title" data-results ${state.detailsOpen ? "" : "hidden"}>
		<div class="drawer-head"><h2 id="details-title" tabindex="-1">Details</h2><button type="button" class="icon-btn" data-details aria-expanded="true" aria-label="Close details">${icon(ICON.close)}</button></div>
		<dl class="facts"><dt>Folder</dt><dd>${esc(jobFolder(j))}</dd>${j.baseRepo && j.repo !== j.baseRepo ? `<dt>Worktree</dt><dd>${esc(j.repo)}</dd>` : ""}<dt>Branch</dt><dd class="mono">${esc(j.branch)}</dd><dt>Job</dt><dd class="mono">${esc(j.id)}</dd><dt>Engine</dt><dd>${esc(j.engine ?? "default")}</dd>${approvalsText(j) ? `<dt>Approvals</dt><dd>${esc(approvalsText(j))}</dd>` : ""}${sandboxText(j) ? `<dt>Sandbox</dt><dd>${esc(sandboxText(j))}</dd>` : ""}${models.length ? `<dt>Models</dt><dd>${models.map(([r, m]) => `${esc(r)}: <span class="mono">${esc(m)}</span>`).join("<br>")}</dd>` : ""}${j.pickMode ? `<dt>Pick for</dt><dd>${esc(pickModeLabel(j.pickMode))}</dd>` : ""}${jobIssue(j) ? `<dt>Issue</dt><dd>#${jobIssue(j)}${j.assignedByCrew ? ", assigned to you by crew" : ""}</dd>` : ""}${j.prBase ? `<dt>PR into</dt><dd class="mono">${esc(j.prBase)}</dd>` : ""}${j.repoCommands?.length ? `<dt>Repo scripts</dt><dd class="mono">${esc(j.repoCommands.join(", "))}</dd>` : ""}</dl>
		<div><div class="row"><span class="muted grow">Cost</span><span class="muted num">$${money(j.costTotal, 2)} of $${num(j.costCap)}</span></div><div class="bar" role="progressbar" aria-label="Cost so far" aria-valuenow="${costPercent(j)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${costPercent(j)}%"></span></div></div>
		${notes}${j.gateWarning && !["done", "cancelled"].includes(j.status) ? `<p class="bad-text">${esc(j.gateWarning)}</p>` : ""}
		<div class="row drawer-acts" role="group" aria-label="Actions">${allActions(j)}</div>
		<div class="cmd"><code>${esc(command)}</code><button class="btn" data-copy="${esc(command)}" aria-label="Copy the CLI command">Copy</button></div>
		${findingsHtml(j)}
		${answersHtml(j)}
		${autoMergeHtml(j)}
		<h3>Steps</h3>
		${j.steps.length ? j.steps.map((s, i) => stepBlock(j, s, i)).reverse().join("") : `<p class="muted">No steps yet.</p>`}
	</aside>`;
}

/** The thread page. The messages are a [data-results] part: a refresh while you type a note leaves the note field alone. */
export async function threadScreen(id) {
	const j = await api(`/api/jobs/${id}`);
	const picker = j.status === "awaiting_push_approval" ? await prBasePicker(j) : "";
	const merge = j.status === "done" ? mergeHtml(j, livePr(j), state.threadMethod) : "";
	const run = j.events?.some((e) => e.kind === "chat") || state.chatAsked === j.id ? await chatRunState({ id: j.id }, j.events?.filter((e) => e.kind === "chat").at(-1)?.time) : {};
	const msgs = threadMessages(j, Date.now(), run.pending);
	const now = msgs.findLast((m) => !m.type.startsWith("chat-")); // a chat under the result card is not the thread's state
	announce(j.id, now);
	const open = now.type === "decision" || now.type === "failed";
	const note = actionsFor(j).includes("reject");
	return `<div class="thread-wrap"><article class="thread" aria-labelledby="job-title" ${state.detailsOpen ? "inert" : ""}><div class="thread-main" data-results>
		<header class="thread-head">
			<div class="th-row"><a class="icon-btn th-back" href="#jobs" aria-label="Back to threads">${icon(ICON.back)}</a>
			<div class="th-text"><h2 id="job-title" class="job-title" tabindex="-1">${esc(taskParts(j.task).title)}</h2><p class="th-meta"><span class="num">$${money(j.costTotal, 2)} of $${num(j.costCap)}</span> · ${esc(folderName(jobFolder(j)))} · <span class="mono">${esc(j.branch)}</span></p></div>
			<button type="button" class="icon-btn th-details" data-details aria-expanded="${!!state.detailsOpen}" aria-controls="details-${esc(j.id)}" aria-label="Job details">${icon(ICON.info)}</button></div>
			${j.profile === "crew-plain" || skipChip(j) || stuckChip(j) || listJobChip(j) ? `<div class="row th-chips">${j.profile === "crew-plain" ? `<span class="chip bad">no gate</span>` : ""}${listJobChip(j)}${skipChip(j)}${stuckChip(j)}</div>` : ""}
			${stageBar(j)}
			${open ? `<button type="button" class="pinned" data-jump="decide-title"><span class="dot warn" aria-hidden="true"></span><span class="grow"><b>Waits for you:</b> ${esc(now.text)}</span><span class="pin-open" aria-hidden="true">Open</span></button>` : ""}
		</header>
		${j.gateWarning && !["done", "cancelled"].includes(j.status) ? `<p class="bad-text th-warn">${esc(j.gateWarning)}</p>` : ""}
		<ol class="msgs" aria-label="Messages">${msgs.map((m) => message(m, j, picker, now.kind === "plan" || now.kind === "review" ? now.step : undefined, merge)).join("")}</ol>
	</div>
	${note ? `<div class="note-bar"><label class="sr" for="thread-note">Note for crew</label><textarea id="thread-note" class="note-field" rows="1" maxlength="1000" data-id="${esc(j.id)}" placeholder="Add a note with your answer…" aria-describedby="note-help">${esc(state.notes?.[j.id] ?? "")}</textarea>
		<p id="note-help" class="meta">Goes only with a button: as the reason of Reject or Deny, or as what you did with Go on. Text alone never approves anything.</p></div>` : ""}
	${threadChatBar(j, run)}
	</article>${drawer(j)}</div>`;
}

/**
 * A screen reader hears the thread move on (a step started or ended, a card came), once: through the page's live line, only when the last
 * message changes, and without the time so far, which changes at every refresh. Opening a thread says nothing.
 */
function announce(id, m) {
	const key = `${m.type}:${m.kind ?? ""}:${m.step ?? ""}:${m.stalled ?? ""}:${m.title ?? ""}`;
	const said = state.threadSaid;
	state.threadSaid = { id, key };
	if (said?.id === id && said.key !== key) document.getElementById("live").textContent = m.type === "step-running" ? m.text.replace(/ · [^·]*$/, "") : m.text;
}

// The drawer opens and closes in place (no refresh); the choice outlives a refresh, and Esc closes it.
function toggleDetails(open) {
	state.detailsOpen = open;
	const aside = document.querySelector(".drawer");
	if (aside) aside.hidden = !open;
	document.querySelector(".thread")?.toggleAttribute("inert", open); // the drawer lies over the thread: Tab stays in it
	for (const b of document.querySelectorAll(".th-details")) b.setAttribute("aria-expanded", String(open));
	(open ? document.getElementById("details-title") : document.querySelector(".th-details"))?.focus();
}
document.addEventListener("click", (ev) => {
	if (ev.target.closest?.("[data-details]")) toggleDetails(!state.detailsOpen);
});
document.addEventListener("keydown", (ev) => {
	if (ev.key === "Escape" && state.detailsOpen && !document.querySelector("dialog[open]")) toggleDetails(false);
});
document.addEventListener("input", (ev) => {
	if (ev.target.id === "thread-note") (state.notes ??= {})[ev.target.dataset.id] = ev.target.value;
});
document.addEventListener("change", (ev) => {
	if (ev.target.id === "thread-merge-method") state.threadMethod = ev.target.value; // a refresh keeps the method you chose
});
