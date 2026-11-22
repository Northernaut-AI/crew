// Pure helpers and markup for the Board's search and label filters. No DOM access here: the tests import it.
import { esc } from "./render.js";

/** Every word of the search must appear in `text`; an item must carry every chosen label. Case does not matter. */
function matches(text, labels, f) {
	const hay = text.toLowerCase();
	return f.q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w)) && f.labels.every((l) => labels.includes(l));
}

/** The search reads the number (as `#12`), the title, the body and the labels. */
const issueMatches = (i, f) => matches(`#${i.number} ${i.title} ${i.body ?? ""} ${(i.labels ?? []).join(" ")}`, i.labels ?? [], f);

/** A job card has no labels of its own: it takes those of its issue. */
const jobMatches = (j, title, issue, f) => matches(`${title} ${j.id} ${issue ? `#${issue.number}` : ""}`, issue?.labels ?? [], f);

/** A PR carries no labels in the board data, so only the search applies to it. */
const prMatches = (p, f) => matches(`#${p.number} ${p.title} ${p.author ?? ""} ${p.head ?? ""}`, [], { q: f.q, labels: [] });

/** The labels with `label` added, or removed when it is there. */
const toggled = (labels, label) => (labels.includes(label) ? labels.filter((l) => l !== label) : [...labels, label]);

const isFiltering = (f) => f.q.trim() !== "" || f.labels.length > 0;

/** Every label on the open issues, plus a chosen one that no issue carries any more, so you can still turn it off. */
const boardLabels = (issues, chosen) => [...new Set([...issues.flatMap((i) => i.labels ?? []), ...chosen])].sort((a, b) => a.localeCompare(b));

/** Labels in groups by the word before the colon (`area: gate` is in `area`). A label with no colon is in `General`, which comes first. Each has its issue count. */
function labelGroups(issues, chosen) {
	const count = (l) => issues.filter((i) => i.labels?.includes(l)).length;
	const groups = new Map();
	for (const name of boardLabels(issues, chosen)) {
		const cut = name.indexOf(":");
		const group = cut > 0 ? name.slice(0, cut).trim() : "General";
		groups.set(group, [...(groups.get(group) ?? []), { name, count: count(name) }]);
	}
	return [...groups].map(([group, labels]) => ({ group, labels })).sort((a, b) => (a.group === "General" ? -1 : b.group === "General" ? 1 : a.group.localeCompare(b.group)));
}

/** The label sheet: a search box and a checklist in groups. The checkboxes change the filter; closing the sheet draws the board again. */
function labelSheetHtml(issues, chosen) {
	const groups = labelGroups(issues, chosen);
	const list = groups.map((g, n) => `<section class="bl-group" aria-labelledby="bl-g${n}"><h3 id="bl-g${n}">${esc(g.group)}</h3>${g.labels.map((l) => `<label class="bl-row"><input type="checkbox" data-bl="${esc(l.name)}"${chosen.includes(l.name) ? " checked" : ""}><span class="bl-name">${esc(l.name)}</span><span class="bl-count" aria-label="${l.count} issues">${l.count}</span></label>`).join("")}</section>`).join("");
	return `<h2 id="sheet-title">Filter by label</h2>
		<input class="field" id="bl-q" type="search" placeholder="Find a label" aria-label="Find a label" autocomplete="off">
		<div class="bl-list">${list || `<p class="muted">No issue has a label.</p>`}<p class="muted bl-none" hidden>No label matches.</p></div>
		<p class="muted">An issue must carry every label you tick.</p>
		<div class="row"><button class="btn" data-bl-clear>Clear</button><button class="btn primary" data-close>Show issues</button></div>`;
}

const SEARCH_MARK = `<svg class="search-mark" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>`;

/** The bar above the columns: search, the Labels button, what is chosen (tap to remove), how many issues show. Outside the [data-results] part, so a refresh keeps the focus and what you typed. */
function filterBar(issues, f, shown, total) {
	const picked = f.labels.map((l) => `<button type="button" class="sel-chip" data-board-label="${esc(l)}" aria-label="Remove label ${esc(l)}">${esc(l)}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg></button>`).join("");
	return `<div class="board-filter">
		<div class="search-box">${SEARCH_MARK}<input class="field" id="b-q" type="search" placeholder="Search issues and pull requests" value="${esc(f.q)}" aria-label="Search the board" autocomplete="off"></div>
		<button type="button" class="btn labels-btn" data-board-labels aria-haspopup="dialog">Labels${f.labels.length ? ` <span class="badge" aria-label="${f.labels.length} chosen">${f.labels.length}</span>` : ""}</button>
		${isFiltering(f) ? `<div class="sel-row">${picked}<span class="filter-summary" role="status">${shown} of ${total} issues</span><button type="button" class="link" data-board-clear>Clear all</button></div>` : ""}
	</div>`;
}

export { boardLabels, filterBar, isFiltering, issueMatches, jobMatches, labelGroups, labelSheetHtml, prMatches, toggled };
