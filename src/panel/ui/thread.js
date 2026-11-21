/**
 * A job as one conversation (Job threads, ui-review 4.2). Your task is the first message; crew's steps, what crew answered without you
 * and your answers follow in time order; last comes what the job waits on now (a decision card), why it stopped, or its result. Built
 * from the job file alone. A job saved before `events` existed shows its steps only. No DOM access here: the tests import it. Every
 * text is plain job or model text: the page escapes it.
 */
import { parkedOn, shownCommand } from "./asks.js";
import { capLabel } from "./budget.js";
import { waitReason } from "./inbox.js";
import { taskParts } from "./markdown.js";
import { actionLabel, actionsFor, asksNewCap, formatElapsed, nextAction, pendingFindings, stalled, stopText } from "./render.js";

const ROLE = { planner: "Planner", reproducer: "Reproducer", worker: "Worker", reviewer: "Reviewer", coach: "Coach", triager: "Triager" };
const who = (role) => ROLE[role] ?? String(role ?? "");
const money = (n) => `$${(Number(n) || 0).toFixed(2)}`;
const capMoney = (cap) => (cap === "unlimited" ? capLabel(cap) : money(cap)); // #396
const at = (t) => new Date(t ?? NaN).getTime() || 0;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const firstLine = (text, n = 120) => {
	const line = String(text ?? "").split("\n")[0].trim();
	return line.length > n ? `${line.slice(0, n)}...` : line;
};

/** The numbered lines of a plan: "Planner wrote a plan: 4 steps". */
const planSteps = (output) => (String(output ?? "").match(/^\s*\d+[.)]\s/gm) ?? []).length;
export const verdictOf = (output) => /VERDICT:\s*(APPROVE|REQUEST CHANGES|NEEDS HUMAN)/.exec(output ?? "")?.[1];

function doneLine(s) {
	if (s.status === "failed") return `${who(s.role)} failed: ${firstLine(s.error) || "no error text"}`;
	if (s.status === "running") return `${who(s.role)} did not finish`;
	if (s.role === "planner") return `Planner wrote a plan${planSteps(s.output) ? `: ${plural(planSteps(s.output), "step")}` : ""}`;
	if (s.role === "reviewer") return verdictOf(s.output) ? `Reviewer: ${verdictOf(s.output)}` : "Reviewer finished";
	return `${who(s.role)} finished${s.round > 1 ? ` round ${s.round}` : ""}`;
}

/** A step: one line with its cost and time once it ended; the step that runs now as a typing row with the time so far (no live output). */
function stepMessage(job, s, i, now) {
	if (s.status === "running" && nextAction(job.status) === "watch") {
		return { type: "step-running", from: "crew", time: s.startedAt, step: i, stalled: stalled(job), text: stalled(job) ? `${who(s.role)} stopped: no process runs this job` : `${who(s.role)} is working · ${formatElapsed(now - at(s.startedAt))}` };
	}
	const meta = [money(s.cost), ...(s.endedAt ? [formatElapsed(at(s.endedAt) - at(s.startedAt))] : [])].join(" · ");
	return { type: "step-done", from: "crew", time: s.endedAt ?? s.startedAt, step: i, status: s.status, text: `${doneLine(s)} · ${meta}` };
}

const ANSWERED = { precedent: "crew used your earlier answer", judge: "The judge answered", auto: "crew answered by itself" };
// park: events cannot tell an Allow from a Go on without them.
const APPROVED = { plan: "Approved the plan", push: "Approved the push", park: "Answered the commands", conflict: "Approved: resolve the conflict" };

/** Your answer to a stop, from `events` (#177). A reject of a parked job denies its commands; the reject that ends the job says so. */
function personText(e, last, job) {
	if (e.cause === "undo") return "Took back an answer crew gave without you";
	if (e.act === "reject") return e.cause === "park" && !(last && job.status === "cancelled") ? "Denied the commands" : "Rejected the job";
	if (e.act === "resume") return e.cause === "cap" ? "Resumed with a new cost cap" : "Resumed the job";
	return APPROVED[e.cause] ?? "Approved";
}

const STATUS_LINE = { planning: "crew is planning", reproducing: "crew is adding a failing test", working: "crew is working", reviewing: "crew is reviewing", pushing: "crew is pushing" };

/** What the job waits on now, why it stopped, or how it ended; null while it runs. */
function nowCard(job) {
	const time = job.updatedAt;
	const steps = job.steps ?? [];
	const parked = parkedOn(job);
	if (parked) {
		const shown = parked.map((c) => shownCommand(c.command));
		return { type: "decision", kind: "command", from: "crew", time, title: `crew wants to run ${plural(parked.length, "command")}`, text: `Allow ${plural(parked.length, "command")}? ${firstLine(shown[0], 60)}`, commands: shown };
	}
	if (job.status === "awaiting_plan_approval") {
		const step = steps.findLastIndex((s) => s.role === "planner" && s.output);
		const n = step >= 0 ? planSteps(steps[step].output) : 0;
		return { type: "decision", kind: "plan", from: "crew", time, step, title: "Plan ready", text: `Plan ready${n ? ` · ${plural(n, "step")}` : ""} · approve to start the work` };
	}
	if (job.status === "awaiting_push_approval") {
		const step = steps.findLastIndex((s) => s.role === "reviewer" && s.output);
		return { type: "decision", kind: "review", from: "crew", time, step, title: "Ready for a PR", text: job.verdict || !job.skipReview ? `Review: ${job.verdict ?? "ready"} · create the PR?` : "Review skipped · create the PR?" };
	}
	if (asksNewCap(job)) return { type: "decision", kind: "cap", from: "crew", time, step: steps.findLastIndex((s) => s.error), title: "Cost cap reached", text: `${money(job.costTotal)} of ${capMoney(job.costCap)} spent · continue with a new cap?` };
	if (job.status === "failed" || job.status === "over_budget") {
		const step = steps.findLastIndex((s) => s.error);
		const text = job.status === "failed" ? `Failed: ${firstLine(stopText(job))}` : `Over budget: ${money(job.costTotal)} of ${capMoney(job.costCap)}`;
		return { type: "failed", from: "crew", time, step, title: job.status === "failed" ? "Failed" : job.costCap === "unlimited" ? "Stopped by the cap for all jobs" : "Reached its cost cap", text };
	}
	if (nextAction(job.status) === "watch" && !stalled(job)) return null;
	if (actionsFor(job).some((a) => a === "approve" || a === "reject")) {
		const title = stalled(job) ? "No process runs this job" : job.status === "proposal" ? "Proposal ready" : "crew needs you";
		return { type: "decision", kind: "other", from: "crew", time, title, text: waitReason(job) };
	}
	const findings = pendingFindings(job).length;
	const end = { done: job.prUrl ? "PR opened" : "Done", ready: "Hand-off ready: crew publish pushes it", proposal: "Ended as a proposal: no code written", cancelled: "Job cancelled" }[job.status] ?? job.status;
	const detail = [...(job.status === "done" && job.verdict ? [job.verdict] : []), money(job.costTotal), ...(findings ? [plural(findings, "discovered issue")] : [])].join(" · ");
	return { type: "result", from: "crew", time, outcome: job.status, title: end, text: `${end} · ${detail}`, detail, prUrl: /^https:\/\//.test(job.prUrl ?? "") ? job.prUrl : undefined };
}

/**
 * The messages of a chat (#265, ADR 0031) from `events` of kind `chat`, oldest first: `chat-person` and `chat-crew` (with the step's `cost`
 * and `model`, and its `index` among the chat messages), then a `chat-pending` row while an answer is on its way (`answering`) and the last
 * message is the person's. The text is the person's or the model's: the page escapes it.
 */
export function chatMessages(events, answering = false) {
	const chats = (events ?? []).filter((e) => e.kind === "chat");
	const msgs = chats.map((e, index) => ({ type: e.from === "person" ? "chat-person" : "chat-crew", from: e.from === "person" ? "person" : "crew", time: e.time, text: String(e.text ?? ""), cost: Number(e.cost) || 0, model: e.model, index }));
	return answering && chats.at(-1)?.from === "person" ? [...msgs, { type: "chat-pending", from: "crew", time: chats.at(-1).time, text: "crew is answering" }] : msgs;
}

/**
 * The thread of `job`, oldest first. Types: task, step-done, step-running, answered (without you), person (your answer), decision
 * (kind plan, command, review or other), failed (failed or over budget), result, and the chat messages (`chatMessages`; `answering`: a chat
 * run for this job is still going). Each has `from` (person or crew), `time` and a one-line `text`, which the inbox shows as the row's
 * preview (`threadMessages(job).at(-1)`).
 */
export function threadMessages(job, now = Date.now(), answering = false) {
	const { title, body } = taskParts(job.task);
	const steps = job.steps ?? [];
	const people = (job.events ?? []).filter((e) => e.kind === "person");
	const stepMsgs = steps.map((s, i) => stepMessage(job, s, i, now));
	const chat = chatMessages(job.events, answering);
	const card = nowCard(job);
	const chatAfterCard = card?.type === "result"; // a finished job: the result is the end of the work, and the chat goes under it
	const timed = [
		...stepMsgs.filter((m) => m.type !== "step-running"),
		...(job.answers ?? []).map((a) => ({ type: "answered", from: "crew", time: a.time, text: `${ANSWERED[a.kind] ?? "crew answered"}: ${a.text}${a.result ? ` (${a.result})` : ""}` })),
		...people.map((e, i) => ({ type: "person", from: "person", time: e.time, act: e.act, text: personText(e, i === people.length - 1, job) })),
		...(chatAfterCard ? [] : chat),
	].sort((a, b) => at(a.time) - at(b.time));
	const idle = nextAction(job.status) === "watch" && !steps.some((s) => s.status === "running");
	// The step that runs now stays last, after an answer crew gave during it.
	const running = idle ? [{ type: "step-running", from: "crew", time: job.updatedAt, stalled: stalled(job), text: stalled(job) ? "No process runs this job" : (STATUS_LINE[job.status] ?? "crew is working") }] : [];
	return [{ type: "task", from: "person", time: job.createdAt, text: title, title, body }, ...timed, ...stepMsgs.filter((m) => m.type === "step-running"), ...running, ...(card ? [card] : []), ...(chatAfterCard ? chat : [])];
}

/**
 * The buttons of the last card, each opening the same confirm sheet as before (`data-confirm`). A parked command: Allow once (the
 * primary), Allow for this repo (the sheet starts on that scope) and Deny; with nothing grantable, Go on without them. A plan: Approve
 * plan; a review: Create PR; otherwise the job's approve or resume. Reject last. A result: File issues when some are not filed.
 * @returns {{ action: string, label: string, tone: "primary" | "outline" | "danger" | "plain", scope?: "once" | "repo" }[]}
 */
export function cardButtons(job, msg) {
	const acts = actionsFor(job);
	const b = (action, label, tone, scope) => ({ action, label, tone, ...(scope ? { scope } : {}) });
	if (msg?.type === "result") return acts.includes("issues") ? [b("issues", actionLabel("issues", job), "plain")] : [];
	if (msg?.type !== "decision" && msg?.type !== "failed") return [];
	const deny = acts.includes("reject") ? [b("reject", msg.kind === "command" ? "Deny" : "Reject", "danger")] : [];
	if (msg.kind === "command") {
		const grantable = parkedOn(job).some((c) => !c.why);
		const allow = !acts.includes("approve") ? [] : grantable ? [b("approve", "Allow once", "primary", "once"), b("approve", "Allow for this repo…", "outline", "repo")] : [b("approve", "Go on without them", "primary")];
		return [...allow, ...deny];
	}
	const label = (a) => (a === "approve" && msg.kind === "plan" ? "Approve plan" : a === "resume" && msg.kind === "cap" ? "Continue with a new cap" : a === "accept" ? "Create PR" : actionLabel(a, job));
	return [...acts.filter((a) => a === "approve" || a === "accept" || a === "resume").map((a, i) => b(a, label(a), i ? "outline" : "primary")), ...deny];
}

/** Whether the job's steps ran in the Docker sandbox (#186), and why not; undefined for a CI job, or a local one saved before #186 that had none. */
export const sandboxText = (j) => (j.sandboxCfg ? `on: ${j.sandboxCfg.image}, ${j.sandboxCfg.network === "none" ? "no network" : "with network"}` : j.sandboxOff ? `off: ${j.sandboxOff}` : undefined);
