import { CHAPTERS, esc } from "/render.js";
import { markdownToHtml } from "/markdown.js";

const doc = document.querySelector("#doc");
const picker = document.querySelector("#chapter");
const nav = document.querySelector("#chapters");
const toc = document.querySelector("#toc");
picker.innerHTML = CHAPTERS.map((c) => `<option value="${esc(c.slug)}">${esc(c.title)}</option>`).join("");
nav.innerHTML = CHAPTERS.map((c) => `<a href="#${esc(c.slug)}">${esc(c.title)}</a>`).join("");

/** `#cli/crew-run` is a chapter and a heading in it. An empty address is the first chapter. */
function route() {
	const [slug, anchor] = location.hash.slice(1).split("/");
	return { slug: slug || CHAPTERS[0].slug, anchor };
}

function pager(i) {
	const link = (c, text) => (c ? `<a href="#${esc(c.slug)}">${esc(text)}</a>` : "<span></span>");
	const [prev, next] = [CHAPTERS[i - 1], CHAPTERS[i + 1]];
	return `<nav class="pager" aria-label="Chapters">${link(prev, prev && `← ${prev.title}`)}${link(next, next && `${next.title} →`)}</nav>`;
}

function contents(slug) {
	const heads = [...doc.querySelectorAll("h2")];
	if (heads.length < 3) return "";
	return `<ul>${heads.map((h) => `<li><a href="#${esc(slug)}/${esc(h.id)}">${esc(h.textContent)}</a></li>`).join("")}</ul>`;
}

function markChapter(slug) {
	picker.value = slug;
	for (const a of nav.querySelectorAll("a")) {
		if (a.getAttribute("href") === `#${slug}`) a.setAttribute("aria-current", "page");
		else a.removeAttribute("aria-current");
	}
}

function goToAnchor(anchor) {
	doc.querySelector(".on-page")?.removeAttribute("open");
	const target = anchor && document.getElementById(anchor);
	if (target) {
		target.setAttribute("tabindex", "-1");
		target.scrollIntoView();
		target.focus({ preventScroll: true });
	} else {
		scrollTo(0, 0);
		doc.focus({ preventScroll: true });
	}
}

/** The chapter on the page, once it loaded. A chapter that failed stays unset, so asking again tries again. */
let loaded = null;

async function show() {
	const { slug, anchor } = route();
	// Same chapter: only move. Loading it again would redraw the page for one link.
	if (slug === loaded) return goToAnchor(anchor);
	loaded = null;
	toc.innerHTML = "";
	const i = CHAPTERS.findIndex((c) => c.slug === slug);
	if (i < 0) {
		markChapter(CHAPTERS[0].slug);
		doc.innerHTML = `<p class="empty">No such chapter. <a href="#${esc(CHAPTERS[0].slug)}">Go to the start</a>.</p>`;
		return;
	}
	markChapter(slug);
	document.title = `${CHAPTERS[i].title} · crew handbook`;
	let html;
	let ok = false;
	try {
		const res = await fetch(`/docs/${slug}.md`);
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		html = markdownToHtml(await res.text(), slug);
		ok = true;
	} catch (e) {
		html = `<p class="empty">This chapter did not load (${esc(e.message)}). Check that crew panel is running, then refresh.</p>`;
	}
	// You may have moved on while this one loaded.
	if (route().slug !== slug) return;
	doc.innerHTML = html + pager(i);
	if (ok) loaded = slug;
	const list = contents(slug);
	if (list) {
		toc.innerHTML = `<p class="doc-toc-title">On this page</p>${list}`;
		doc.querySelector("h1")?.insertAdjacentHTML("afterend", `<details class="on-page"><summary>On this page</summary>${list}</details>`);
	}
	goToAnchor(anchor);
}

picker.addEventListener("change", () => {
	location.hash = picker.value;
});
addEventListener("hashchange", show);
show();
