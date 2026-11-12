// The chat with crew (#265, ADR 0031): read-only questions about a job (in its thread) or a folder (#chat). The messages come from the job file's
// `events` or from GET /api/chat; Send posts the action `chat` (the token, as every action), and the answer arrives when the CLI saves it.
// "Do this" copies an answer into the New job box and starts nothing. Every text, the person's and the model's, goes through esc or agentMarkdown.
import { agentMarkdown } from "/markdown.js";
import { esc, folderName } from "/render.js";
import { $, api, notify, perform, pref, state, time } from "/core.js";
import { chatMessages } from "/thread.js";

const SEND = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>`;
const RECENT_MS = 10 * 60_000;
/** A job's own answer, or the reason there is none: its text starts like this. It has nothing to act on, so no Do this. */
const FAILED = /^crew could not answer:/;

/** The key of a chat target: a job's id, or a folder's path. */
export const chatKey = (t) => t.id ?? t.repo;

/** What the chat of a target is doing now, from the panel's run records: an answer on its way, or the newest refusal (no answer was saved) with its reason. */
export async function chatRunState(target, lastEventTime) {
	const runs = (await api("/api/runs").catch(() => [])).filter((r) => r.action === "chat" && (target.id ? r.jobId === target.id : r.repo === target.repo));
	if (runs.some((r) => !r.endedAt)) return { pending: true };
	const newest = runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
	// A refused question saved nothing (the spending cap, a full chat), so the log is the only place that says why.
	if (!newest || newest.exitCode === 0 || Date.now() - Date.parse(newest.startedAt) > RECENT_MS || (lastEventTime && newest.startedAt < lastEventTime)) return { pending: false };
	const log = await api(`/api/runs/${newest.id}`).then((r) => r.log, () => "");
	return { pending: false, error: log.trim().split("\n").filter(Boolean).at(-1) ?? "crew could not start the chat" };
}

/** One chat message as a list item. `key` names the chat, so Do this can find the answer's text again. */
export function chatMessageHtml(m, key) {
	if (m.type === "chat-person") return `<li class="msg from-person"><div class="bubble person chat-text">${esc(m.text)}</div><p class="msg-meta">You · ${esc(time(m.time))}</p></li>`;
	if (m.type === "chat-pending") return `<li class="msg from-crew"><div class="typing chat-typing"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span>${esc(m.text)}</span></div></li>`;
	(state.chatTexts ??= {})[`${key}:${m.index}`] = m.text; // Do this reads it from here, never from a markup attribute
	const meta = [FAILED.test(m.text) ? "crew" : "crew · read-only", ...(m.cost ? [`$${m.cost.toFixed(2)}`] : [])].join(" · ");
	return `<li class="msg from-crew"><div class="bubble crew chat-answer"><div class="grow"><div class="doc md">${agentMarkdown(m.text)}</div>${FAILED.test(m.text) ? "" : `<button type="button" class="btn outline chat-do" data-chat-do="${esc(`${key}:${m.index}`)}">Do this</button>`}</div></div><p class="msg-meta">${esc(meta)} · ${esc(time(m.time))}</p></li>`;
}

/**
 * The question box under a thread or in a folder's chat: a text field and Send. `why`: the reason there is no box (a job saved before the chat,
 * a job with no gate). `busy`: the job runs now; the box waits. Outside the thread's [data-results] part: a refresh keeps what you type.
 */
export function chatBarHtml(target, { why, busy, error } = {}) {
	if (why) return `<div class="chat-bar"><p class="muted">${esc(why)}</p></div>`;
	const key = chatKey(target);
	const what = target.id ? "this job" : "this folder";
	return `<div class="chat-bar" role="group" aria-label="Ask crew">
		<div class="composer-row"><label class="sr" for="chat-text">Ask crew about ${what}</label><textarea id="chat-text" class="composer-field" rows="1" maxlength="2000" data-chat-key="${esc(key)}" placeholder="Ask about ${what}…" aria-describedby="chat-help"${busy ? " disabled" : ""}>${esc(state.chatDrafts?.[key] ?? "")}</textarea>
		<button type="button" class="send" data-chat-send ${target.id ? `data-id="${esc(target.id)}"` : `data-repo="${esc(target.repo)}"`} aria-label="Send question"${busy ? " disabled" : ""}>${SEND}</button></div>
		<p id="chat-help" class="meta">${busy ? "This job runs now: ask again when it waits. " : ""}Read-only: crew reads the files and answers. It runs no command and changes nothing. One chat answers at a time. An answer costs a few cents and counts toward the spending cap. Do this on an answer fills the New job box; nothing starts until you tap Start there.</p>
		${error ? `<p class="bad-text" role="alert">${esc(error)}</p>` : ""}
	</div>`;
}

/** The bar of a job's thread, with the reasons it may have none. */
export function threadChatBar(j, state_) {
	if (j.ci) return "";
	if (!j.events) return chatBarHtml({ id: j.id }, { why: "This job was saved before the chat existed. Ask in the folder's chat instead." });
	if (j.profile === "crew-plain") return chatBarHtml({ id: j.id }, { why: "A chat needs the permission gate, and this job runs with none." });
	return chatBarHtml({ id: j.id }, { busy: !!j.runner, pending: state_?.pending, error: state_?.error });
}

/** The folder's chat page (#chat): the folder is the one the New job box has. */
export async function chatScreen() {
	const repo = pref("lastRepo");
	const head = (sub) => `<header class="thread-head"><div class="th-row"><a class="icon-btn th-back" href="#jobs" aria-label="Back to threads"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></a><div class="th-text"><h2 id="chat-title" class="job-title" tabindex="-1">Ask about ${esc(folderName(repo) || "a folder")}</h2><p class="th-meta">${esc(sub)}</p></div></div></header>`;
	if (!repo) return `<article class="thread chat-page" aria-labelledby="chat-title">${head("No folder chosen")}<div class="empty"><p>Choose a folder with the folder chip in the New job box first. The chat is about that folder.</p><a class="btn" href="#jobs">Back to threads</a></div></article>`;
	const { messages } = await api(`/api/chat?${new URLSearchParams({ repo })}`);
	const target = { repo };
	const run = await chatRunState(target, messages.at(-1)?.time);
	const items = chatMessages(messages, run.pending).map((m) => chatMessageHtml(m, repo)).join("");
	return `<div class="thread-wrap"><article class="thread chat-page" aria-labelledby="chat-title"><div class="thread-main" data-results>${head(`${repo} · read-only`)}
		<ol class="msgs" aria-label="Messages">${items || `<li class="msg from-crew"><p class="muted">Ask where something is, why a job failed, or what a change does. crew reads the folder and answers; it never changes anything.</p></li>`}</ol></div>
		${chatBarHtml(target, { busy: run.pending, error: run.error })}</article></div>`;
}

document.addEventListener("input", (ev) => {
	if (ev.target.id === "chat-text") (state.chatDrafts ??= {})[ev.target.dataset.chatKey] = ev.target.value;
});
document.addEventListener("keydown", (ev) => {
	if (ev.target.id === "chat-text" && ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) $("[data-chat-send]")?.click();
});
document.addEventListener("click", async (ev) => {
	const t = ev.target.closest?.("button");
	if (!t) return;
	if (t.dataset.chatDo !== undefined) {
		// The New job box only: nothing starts. A task is at most 4000 characters.
		const text = (state.chatTexts?.[t.dataset.chatDo] ?? "").slice(0, 4000);
		Object.assign(state, { draftTask: text, composing: true }); // on a wide screen the box is New job in the right pane (#318)
		const box = $("#nj-task");
		if (box) {
			box.value = text;
			box.focus();
		} else location.hash = "#jobs"; // a thread has no box: the list (phone) or New job (wide screen) does, and shows the text
		return notify("Copied into the New job box. Check it, choose the options, then tap Start.");
	}
	if (t.dataset.chatSend === undefined) return;
	const field = $("#chat-text");
	const message = field?.value.trim();
	if (!message) return notify("Write a question first.", true);
	t.disabled = true;
	const run = await perform({ action: "chat", profile: "crew", message, ...(t.dataset.id ? { jobId: t.dataset.id } : { repo: t.dataset.repo }) });
	t.disabled = false;
	if (!run) return; // the question stays in the box
	field.value = "";
	delete state.chatDrafts?.[field.dataset.chatKey];
	if (t.dataset.id) state.chatAsked = t.dataset.id;
	window.dispatchEvent(new Event("crew:render"));
	watchAnswer();
});

/** The answer comes from a process the page does not follow: look again every 3 s until no answer is on its way (at most 5 minutes). */
function watchAnswer() {
	let looks = 0;
	const timer = setInterval(() => {
		if (++looks > 100 || !document.querySelector(".chat-bar")) return clearInterval(timer);
		if (looks > 1 && !document.querySelector(".chat-typing")) return clearInterval(timer);
		window.dispatchEvent(new Event("crew:render"));
	}, 3000);
}
