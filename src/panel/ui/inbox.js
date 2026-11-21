/**
 * The Jobs page as a thread list: what needs you first, then what runs, then what finished; the stage bar of a job; and the five
 * items of the navigation. No DOM access here: the tests import it. Job text goes through esc.
 */
import { parkedLine, parkedOn } from "./asks.js";
import { asksNewCap, esc, isWaiting, stalled, stopText } from "./render.js";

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
	if (asksNewCap(job)) return { index: last ? roleStage(last.role) : 0, mark: "waits" }; // a question, not an end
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

const cut = (text, n = 140) => {
	const line = String(text ?? "").split("\n")[0].trim();
	return line.length > n ? `${line.slice(0, n)}...` : line;
};

/**
 * A button was drawn from the list as it was: true when the job has moved on since (another status, or other commands to grant), so
 * the sheet would be about something the button did not say. A button with no `data-status` is never stale.
 * @param {{ status?: string, asks?: string }} button the button's dataset @param {{ status: string, asksHash?: string }} job the job now
 */
export const cardStale = (button, job) => button.status !== undefined && (button.status !== job.status || (button.asks ?? "") !== (job.asksHash ?? ""));

/** Why a job waits for you, in one plain line (job text: escape it before it goes on the page). */
export function waitReason(job) {
	if (parkedOn(job)) return parkedLine(job);
	if (stalled(job)) return "No process runs it. Resume or reject it.";
	if (job.status === "awaiting_plan_approval") return "The plan is ready for you to read.";
	if (job.status === "awaiting_push_approval") return job.verdict ? `The review says ${job.verdict}. Ready to push.` : job.skipReview ? "No reviewer read this diff. Ready to push." : "The review is ready. Ready to push."; // a skipped review has no verdict (ADR 0045)
	if (job.status === "needs_human" && job.syncMerge?.files?.length) return `${job.syncMerge.base} moved and conflicts with this branch.`;
	if (job.status === "over_budget") return asksNewCap(job) ? "It reached its cost cap. Continue with a new cap?" : "It reached its cost cap.";
	if (job.status === "failed") return `Failed: ${cut(stopText(job))}`;
	return cut(job.note) || "The review needs a person.";
}

const sameDay = (t, now) => new Date(t ?? NaN).toDateString() === new Date(now).toDateString();

/**
 * The thread list's sections, in this order: Needs you (always, also when empty), push approvals held for the summary (#182), Running,
 * Done today and Earlier. `collapsed`: the section starts folded. Each keeps the server's order.
 */
export function inboxGroups(jobs, held = [], now = Date.now()) {
	const finished = jobs.filter((j) => !isWaiting(j) && j.next !== "watch");
	const today = finished.filter((j) => sameDay(j.updatedAt ?? j.createdAt, now));
	return [
		{ key: "needs", title: "Needs you", jobs: jobs.filter((j) => isWaiting(j) && !held.includes(j.id)) },
		{ key: "held", title: "Waits for the summary", jobs: jobs.filter((j) => isWaiting(j) && held.includes(j.id)), collapsed: true },
		{ key: "running", title: "Running", jobs: jobs.filter((j) => j.next === "watch") },
		{ key: "today", title: "Done today", jobs: today },
		{ key: "earlier", title: "Earlier", jobs: finished.filter((j) => !today.includes(j)), collapsed: true },
	].filter((g) => g.key === "needs" || g.jobs.length);
}

/**
 * The job a wide screen opens when you chose none: `kept` while it exists (the pane does not jump), else the first that needs you.
 * @param {{ id: string, next?: string }[]} jobs @param {string[]} [held] @param {string | null} [kept] @returns {string | null}
 */
export const autoSelect = (jobs, held = [], kept = null) => (jobs.some((j) => j.id === kept) ? kept : (jobs.find((j) => isWaiting(j) && !held.includes(j.id))?.id ?? null));

/** The navigation (ui-review S6, P12; #318): the same three items on every screen. A test keeps index.html equal to NAV. */
export const NAV = ["jobs", "board", "settings"];
/** The width from which the navigation is a bar in the header and Settings keeps its sections and tools down the left (#318). */
export const RAIL = "(min-width: 960px)";

/** The navigation item marked for a screen: a chat's is Threads; a tool's (Logs, Improve, System) is Settings, which holds the tools (#318). */
export const navTab = (tab) => (tab === "chat" ? "jobs" : NAV.includes(tab) ? tab : "settings");
