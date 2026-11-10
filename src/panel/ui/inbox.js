/**
 * The Jobs page as an inbox: what needs you first, then what runs, then what finished; the stage bar of a job; the one action a card
 * offers; and the five items of the navigation. No DOM access here: the tests import it. Job text goes through esc.
 */
import { parkedLine, parkedOn } from "./asks.js";
import { esc, isWaiting, stalled, stopText } from "./render.js";

export const STAGES = ["Plan", "Work", "Review", "Push"];
const ROLE_STAGE = { triager: 0, planner: 0, reproducer: 1, worker: 1, coach: 1, reviewer: 2 };
const AT = { planning: [0, "current"], awaiting_plan_approval: [0, "waits"], reproducing: [1, "current"], working: [1, "current"], reviewing: [2, "current"], awaiting_push_approval: [3, "waits"], pushing: [3, "current"], ready: [3, "waits"] };
const STOPPED = { failed: "failed", over_budget: "over budget", cancelled: "cancelled", proposal: "ended as a proposal" };

const roleStage = (role) => ROLE_STAGE[role] ?? 0;

/**
 * Where a job is: `index` 0-3 into STAGES (4: all done) and `mark` current, waits (a person must act), stopped or done.
 * A needs-you job waits at the stage of the step it stopped in; a parked one at the stage of the role that asked.
 */
export function stageOf(job) {
	if (job.status === "done") return { index: 4, mark: "done" };
	// A running status that nothing drives (stalled) waits for you to resume or reject it.
	if (AT[job.status]) return { index: AT[job.status][0], mark: stalled(job) ? "waits" : AT[job.status][1] };
	const last = job.steps?.at(-1);
	if (job.status === "needs_human") return { index: roleStage(parkedOn(job)?.[0].role ?? last?.role), mark: "waits" };
	if (job.status === "proposal") return { index: 0, mark: "stopped" };
	if (STOPPED[job.status]) return { index: last ? roleStage(last.role) : 0, mark: "stopped" };
	return { index: 0, mark: "current" };
}

const MARK_WORDS = { current: "running", waits: "needs you", done: "done" };

/** The stage bar: four steps, each with its name on screen and its state in words for a screen reader, never by colour alone. */
export function stageBar(job) {
	const { index, mark } = stageOf(job);
	const word = mark === "stopped" ? (STOPPED[job.status] ?? "stopped") : MARK_WORDS[mark];
	const items = STAGES.map((name, i) => {
		const state = i < index ? "done" : i === index ? mark : "todo";
		const said = i < index ? "done" : i === index ? word : "not yet";
		return `<li class="st ${state}"${i === index ? ` aria-current="step"` : ""}><span class="seg" aria-hidden="true"></span><span class="lbl">${name}<span class="sr">: ${esc(said)}</span></span></li>`;
	});
	return `<ol class="stages" aria-label="Stage">${items.join("")}</ol>`;
}

/**
 * The action a card offers without opening the job, or null: approve a plan, grant a parked job's commands for its repo, approve a
 * push. Each opens the same confirm sheet as on the job page. Reject and Delete stay on the job page.
 */
export function primaryAction(job) {
	if (job.status === "awaiting_plan_approval") return { action: "approve", label: "Approve plan" };
	if (job.status === "awaiting_push_approval") return { action: "accept", label: "Approve push" };
	// The sheet's scope starts on "This repo from now on". A park with nothing grantable needs work by hand first.
	if (parkedOn(job)?.some((c) => !c.why)) return { action: "approve", label: "Grant for this repo" };
	return null;
}

const cut = (text, n = 140) => {
	const line = String(text ?? "").split("\n")[0].trim();
	return line.length > n ? `${line.slice(0, n)}...` : line;
};

/**
 * A card's button was drawn from the list as it was: true when the job has moved on since (another status, or other commands to
 * grant), so the sheet would be about something the card did not say. A button with no `data-status` (the job page's) is never stale.
 * @param {{ status?: string, asks?: string }} button the button's dataset @param {{ status: string, asksHash?: string }} job the job now
 */
export const cardStale = (button, job) => button.status !== undefined && (button.status !== job.status || (button.asks ?? "") !== (job.asksHash ?? ""));

/** Why a job waits for you, in one plain line (job text: escape it before it goes on the page). */
export function waitReason(job) {
	if (parkedOn(job)) return parkedLine(job);
	if (stalled(job)) return "No process runs it. Resume or reject it on the job page.";
	if (job.status === "awaiting_plan_approval") return "The plan is ready for you to read.";
	if (job.status === "awaiting_push_approval") return job.verdict ? `The review says ${job.verdict}. Ready to push.` : "The review is ready. Ready to push.";
	if (job.status === "needs_human" && job.syncMerge?.files?.length) return `${job.syncMerge.base} moved and conflicts with this branch.`;
	if (job.status === "over_budget") return "It reached its cost cap.";
	if (job.status === "failed") return `Failed: ${cut(stopText(job))}`;
	return cut(job.note) || "The review needs a person.";
}

const sameDay = (t, now) => new Date(t ?? NaN).toDateString() === new Date(now).toDateString();

/**
 * The inbox's groups, in this order: Needs you (always, also when empty), push approvals held for the summary (#182), Running,
 * Finished today and Finished earlier. `collapsed`: the group starts folded. Each group keeps the server's order.
 */
export function inboxGroups(jobs, held = [], now = Date.now()) {
	const finished = jobs.filter((j) => !isWaiting(j) && j.next !== "watch");
	const today = finished.filter((j) => sameDay(j.updatedAt ?? j.createdAt, now));
	return [
		{ key: "needs", title: "Needs you", jobs: jobs.filter((j) => isWaiting(j) && !held.includes(j.id)) },
		{ key: "held", title: "Waits for the summary", jobs: jobs.filter((j) => isWaiting(j) && held.includes(j.id)), collapsed: true },
		{ key: "running", title: "Running", jobs: jobs.filter((j) => j.next === "watch") },
		{ key: "today", title: "Finished today", jobs: today, collapsed: true },
		{ key: "earlier", title: "Finished earlier", jobs: finished.filter((j) => !today.includes(j)), collapsed: true },
	].filter((g) => g.key === "needs" || g.jobs.length);
}

/**
 * The job a wide screen opens when you chose none: `kept` while it exists (the pane does not jump), else the first that needs you.
 * @param {{ id: string, next?: string }[]} jobs @param {string[]} [held] @param {string | null} [kept] @returns {string | null}
 */
export const autoSelect = (jobs, held = [], kept = null) => (jobs.some((j) => j.id === kept) ? kept : (jobs.find((j) => isWaiting(j) && !held.includes(j.id))?.id ?? null));

/** The navigation (ui-review S6, P12). A phone shows the first three; the PC rail adds Tools. A test keeps index.html equal to NAV. */
export const NAV = ["jobs", "board", "settings", "tools"];
/** The width at which the tab bar becomes the rail and shows Tools; app.css hides Tools below it. */
export const RAIL = "(min-width: 960px)";
export const TOOLS = [
	{ href: "#logs", tab: "logs", title: "Logs", text: "Every step and every panel run, newest first." },
	{ href: "#improve", tab: "improve", title: "Improve", text: "Let crew learn from a finished job: it tries skill edits on a branch." },
	{ href: "#system", tab: "system", title: "System", text: "Health checks: Pi, the permission gate, GitHub and logins." },
	{ board: true, title: "Board auto-pick", text: "Start the ready issues of the Board's folder, or try a dry run." },
	{ href: "/docs", title: "Docs", text: "The handbook: how crew works, the CLI, the panel and security." },
];

/** The navigation item marked for a screen: a tool's is Tools on the rail, and Settings on a phone, where Tools opens from Settings. */
export const navTab = (tab, rail = true) => (tab === "tools" || TOOLS.some((m) => m.tab === tab) ? (rail ? "tools" : "settings") : tab);

const toolRow = (m) => `<span class="grow"><b>${m.title}</b><span class="meta">${m.text}</span></span><svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>`;
export const toolsScreen = () => `<div class="stack settings"><h2 class="group-title" id="tools-head" tabindex="-1">Tools</h2>
	<ul class="set-list">${TOOLS.map((m) => `<li>${m.board ? `<button type="button" class="set-row" data-board-auto>${toolRow(m)}</button>` : `<a class="set-row" href="${m.href}">${toolRow(m)}</a>`}</li>`).join("")}</ul></div>`;
