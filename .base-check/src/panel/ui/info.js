// Help text behind an info button (#318). The text stays in the DOM with its id, so a control's aria-describedby still reads it; on
// screen it waits in a popover that opens on hover, on keyboard focus and on a tap, and closes on Escape or a tap elsewhere (WCAG 1.4.13).
// Risk text (.warn, .note), live text ([role], [aria-live]) and a note that several controls share stay on the page.
// ponytail: one observer for the whole page, so no screen has to call it; every render costs one querySelectorAll.
const ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5h.01"/></svg>`;
const HELP = [
	':is(.settings, .sheet, .note-bar, .chat-bar) :is([id$="-help"], [id$="-options"], .when-on, .when-off, .flag-help)',
	'h2[id^="s-head-"]:not(#s-head-home) + p.muted',
	".settings h3 + p.muted",
	".setting p.learn-row",
].join(", ");
const KEEP = ".warn, .note, [role], [aria-live], [hidden], .spend-now";
let made = 0;
/** One id for a tip at each paint: paint gives the focus back by id, so a refresh keeps it on the button (#319). */
const tipKey = (help, anchor) => help.id || anchor.id || anchor.getAttribute("for") || `n${++made}`;

/** What a help text explains: the heading above it, the label of the one control that reads it, or that control when its label is for screen readers only. */
function anchorFor(help) {
	if (help.matches("h2 + p, h3 + p")) return help.previousElementSibling;
	if (help.matches(".learn-row")) return help.closest(".setting")?.querySelector("label") ?? null;
	if (!help.id) return null;
	const users = document.querySelectorAll(`[aria-describedby~="${CSS.escape(help.id)}"]`);
	if (users.length !== 1) return null; // shared by several controls: it stays on the page
	const label = users[0].id ? document.querySelector(`label[for="${CSS.escape(users[0].id)}"]`) : null;
	return label && !label.classList.contains("sr") ? label : users[0];
}

/** The info button of an anchor, made once. A label or heading gets a line of its own with the button beside it; a field gets it right after. */
function tipFor(anchor, key) {
	const field = !anchor.matches("label, h2, h3");
	let host = anchor.parentElement;
	if (!field && !host.classList.contains("info-line")) {
		const focused = document.activeElement === anchor; // a heading code just focused: moving it would drop the focus
		host = document.createElement("div");
		host.className = "info-line";
		anchor.replaceWith(host);
		host.append(anchor);
		if (focused) anchor.focus({ preventScroll: true });
	}
	const next = field ? anchor.nextElementSibling : host.querySelector(":scope > .info");
	if (next?.classList.contains("info")) return next;
	const tip = document.createElement("span");
	tip.className = "info";
	tip.innerHTML = `<button type="button" class="info-btn" aria-expanded="false">${ICON}</button><div class="info-pop" popover="manual"></div>`;
	tip.firstChild.id = `info-${key}-btn`;
	tip.firstChild.setAttribute("aria-controls", (tip.lastChild.id = `info-${key}`));
	const name = (field ? anchor.labels?.[0]?.textContent : anchor.textContent)?.trim() || "this";
	tip.firstChild.setAttribute("aria-label", `About ${name}`);
	if (field) anchor.after(tip);
	else host.append(tip);
	return tip;
}

/** Moves each help text behind its info button. paint calls it before it gives the focus back; the observer below catches the rest. */
export function enhance() {
	for (const help of document.querySelectorAll(HELP)) {
		if (help.closest(".info-pop") || help.matches(KEEP) || !help.textContent.trim()) continue;
		const anchor = anchorFor(help);
		if (!anchor) continue;
		const tip = tipFor(anchor, tipKey(help, anchor));
		const pop = tip.lastChild;
		pop.append(help);
		// A switch's text for one state only: the button hides in the other state, where it would open an empty box (design.css).
		const kids = [...pop.children];
		tip.dataset.tip = kids.every((k) => k.matches(".when-off")) ? "off" : kids.every((k) => k.matches(".when-on")) ? "on" : "";
	}
}

const popOf = (btn) => document.getElementById(btn.getAttribute("aria-controls"));
const openPops = () => [...document.querySelectorAll(".info-pop:popover-open")];

/**
 * The tip open in `root`, for paint to open again after it redraws the page (#319). Only one a tap pinned or the keyboard focus is in: a
 * tip open by hover closes when the pointer leaves, and its timer closes the old element, not the redrawn one.
 */
export function openTip(root) {
	const focused = document.activeElement?.matches(":focus-visible") ? document.activeElement : null;
	const pop = openPops().find((p) => root.contains(p) && (p.dataset.pinned === "1" || p.parentElement.contains(focused)));
	return pop ? { id: pop.id, pinned: pop.dataset.pinned === "1" } : null;
}
export function reopenTip(tip) {
	const btn = tip && document.querySelector(`[aria-controls="${CSS.escape(tip.id)}"]`);
	if (btn) show(btn, tip.pinned);
}

/** Under the button, or over it when there is no room below; never past the screen's edge. */
function place(pop) {
	const btn = document.querySelector(`[aria-controls="${pop.id}"]`);
	if (!btn) return pop.hidePopover();
	const r = btn.getBoundingClientRect();
	const gap = 6;
	const below = r.bottom + gap + pop.offsetHeight <= innerHeight - 8 || r.top - gap - pop.offsetHeight < 8;
	pop.style.left = `${Math.max(8, Math.min(r.left - 8, innerWidth - pop.offsetWidth - 8))}px`;
	pop.style.top = `${below ? r.bottom + gap : r.top - gap - pop.offsetHeight}px`;
}

function show(btn, pinned) {
	const pop = popOf(btn);
	for (const other of openPops()) if (other !== pop) hide(other);
	if (!pop.matches(":popover-open")) pop.showPopover();
	pop.dataset.pinned = pinned || pop.dataset.pinned === "1" ? "1" : "";
	btn.setAttribute("aria-expanded", "true");
	place(pop);
}

function hide(pop) {
	if (pop.matches(":popover-open")) pop.hidePopover();
	pop.dataset.pinned = "";
	document.querySelector(`[aria-controls="${pop.id}"]`)?.setAttribute("aria-expanded", "false");
}

let closing = null;
document.addEventListener("pointerover", (e) => {
	const tip = e.pointerType === "mouse" && e.target.closest?.(".info");
	if (!tip) return;
	clearTimeout(closing);
	if (e.target.closest(".info-btn")) show(tip.firstChild, false);
});
document.addEventListener("pointerout", (e) => {
	const tip = e.pointerType === "mouse" && e.target.closest?.(".info");
	if (!tip || tip.contains(e.relatedTarget) || tip.lastChild.dataset.pinned === "1") return;
	closing = setTimeout(() => hide(tip.lastChild), 250); // time to move the pointer onto the text, and click its link
});
// A tap pins it open; a second tap, Escape or a tap anywhere else closes it.
document.addEventListener("click", (e) => {
	const btn = e.target.closest?.(".info-btn");
	if (!btn) return;
	const pop = popOf(btn);
	if (pop.matches(":popover-open") && pop.dataset.pinned === "1") hide(pop);
	else show(btn, true);
});
document.addEventListener("pointerdown", (e) => {
	for (const pop of openPops()) if (!pop.parentElement.contains(e.target)) hide(pop);
});
document.addEventListener("keydown", (e) => {
	if (e.key !== "Escape" || !openPops().length) return;
	for (const pop of openPops()) {
		if (pop.contains(document.activeElement)) pop.previousElementSibling.focus();
		hide(pop);
	}
	e.preventDefault(); // Escape closes the text, not the sheet under it
	e.stopPropagation();
}, true);
document.addEventListener("focusin", (e) => e.target.matches?.(".info-btn:focus-visible") && show(e.target, false));
document.addEventListener("focusout", (e) => {
	const tip = e.target.closest?.(".info");
	if (tip && !tip.contains(e.relatedTarget) && tip.lastChild.dataset.pinned !== "1") hide(tip.lastChild);
});
addEventListener("scroll", () => openPops().forEach(place), { capture: true, passive: true });
addEventListener("resize", () => openPops().forEach(place));

let queued = false;
new MutationObserver(() => {
	if (queued) return;
	queued = true;
	queueMicrotask(() => {
		queued = false;
		enhance();
	});
}).observe(document.body, { childList: true, subtree: true });
enhance();
