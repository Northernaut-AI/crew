// The Board's list runs (#96, ADR 0012): pick issues in your order and start them as one run; the status button opens each run, its current issue and what is left; resume, skip or cancel it.
import { esc } from "/render.js";
import { $, changedSwitch, closeSheet, perform, sheet, state } from "/core.js";
import { pickSkipsRow } from "/phase.js";
import { listRunsSheet } from "/list-runs.js";
import { pickModeSelect } from "/pick-mode.js";

function pickRows() {
	const order = state.listPick ?? [];
	return (state.boardOpen ?? []).map((i) => {
		const at = order.indexOf(i.number);
		return `<div class="pick-row"><input type="checkbox" id="lp-${i.number}" data-list-pick="${i.number}" ${at >= 0 ? "checked" : ""}><label class="grow" for="lp-${i.number}">${at >= 0 ? `<b>${at + 1}.</b> ` : ""}#${i.number} ${esc(i.title)}${i.waitsForMaintainer ? ` <span class="meta">waits for a maintainer's crew:ready label</span>` : ""}${i.blockers.length ? ` <span class="meta">blocked by ${esc(i.blockers.map((b) => `#${b}`).join(", "))}</span>` : ""}${i.heldFor ? ` <span class="meta">waits for branch ${esc(i.heldFor)}</span>` : ""}</label></div>`;
	}).join("") || `<p class="muted">No open issue without a job.</p>`;
}

function listSheet() {
	state.listPick = [];
	sheet(`<h2 id="sheet-title">Run a list</h2>
		<p>Tick the issues in the order crew should solve them. Crew works on one at a time. For each one, crew approves the plan, pushes, and merges the PR when the review approves, the head is the commit crew pushed, a check succeeded and none failed or runs, and no stop applies. Crew keeps each issue's text as it is when you start the list; an edit before its job starts pauses the run. The next issue starts when the PR is merged or closed. One list run at a time in a folder.</p>
		<p class="warn">Crew merges code into the base branch that no person has read. It stops for a person on a <code>.env</code> file, a deleted file, a changed binary file or many removed lines, a Tier 2 path, CI, dependencies or git config, and on every job stop.</p>
		<div id="list-picks">${pickRows()}</div>
		<p id="list-order" class="meta">Order: none</p>
		<div class="setting"><div class="grow"><label for="list-pick-mode">Pick for</label><p id="list-pick-help">For every job of this run.</p></div>${pickModeSelect("list-pick-mode", "", { withDefault: true, defaultMode: state.config.pickMode, describedBy: "list-pick-help" })}</div>
		${pickSkipsRow("list", !!state.config.pickSkips, { note: " In a list run the push approval is skipped, so only the planner can be skipped. It applies to an issue you wrote only." })}
		<div class="row"><button class="btn" data-close>Cancel</button><button class="btn primary" data-list-start disabled>Start the list</button></div>`, true);
}

function paintPicks() {
	const order = state.listPick ?? [];
	$("#list-picks").innerHTML = pickRows();
	$("#list-order").textContent = `Order: ${order.length ? order.map((n) => `#${n}`).join(", ") : "none"}`;
	$("[data-list-start]").disabled = !order.length;
}

/** GitHub's updatedAt of each issue as this page shows it: crew refuses one that changed after you read it here (#96). */
export const seenFor = (numbers) => Object.fromEntries(numbers.flatMap((n) => {
	const i = state.boardData?.issues.find((x) => x.number === n);
	return i?.updatedAt ? [[n, i.updatedAt]] : [];
}));

document.addEventListener("change", (ev) => {
	const n = ev.target.dataset?.listPick;
	if (!n) return;
	const order = (state.listPick ??= []);
	const i = order.indexOf(Number(n));
	if (ev.target.checked && i < 0) order.push(Number(n));
	else if (!ev.target.checked && i >= 0) order.splice(i, 1);
	paintPicks();
	$(`#lp-${n}`)?.focus();
});

document.addEventListener("click", async (ev) => {
	const t = ev.target.closest("button");
	if (!t) return;
	const d = t.dataset;
	if ("listNew" in d) return listSheet();
	if ("listStatus" in d) return sheet(listRunsSheet(state.boardLists, state.boardJobs), true);
	if ("listStart" in d) {
		const issues = [...(state.listPick ?? [])];
		const pickSkips = changedSwitch("list-pick-skips", "pickSkips"); // ADR 0046
		const pickMode = $("#list-pick-mode")?.value; // #381, read before the sheet closes
		closeSheet();
		if (await perform({ action: "list", profile: "crew", repo: state.boardData?.repo, issues, seen: seenFor(issues), ...(pickMode && { pickMode }), ...pickSkips })) window.dispatchEvent(new Event("crew:render"));
		return;
	}
	if (d.listDo) {
		if (d.listDo === "cancel" && !confirm("Cancel this list run? The current job stops; an open PR stays open; the issues not started stay as they are.")) return;
		const seen = d.listDo === "resume" && d.listIssue ? seenFor([Number(d.listIssue)]) : {};
		closeSheet(); // the sheet shows the run as it was: the Board draws it again after the action
		if (await perform({ action: "list", profile: "crew", listRun: d.listRun, listDo: d.listDo, seen })) window.dispatchEvent(new Event("crew:render"));
	}
});
