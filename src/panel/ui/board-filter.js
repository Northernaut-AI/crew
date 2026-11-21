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

/** The search box and the label toggles. They sit outside the [data-results] part, so a refresh keeps the focus and what you typed. */
function filterBar(issues, f) {
	const labels = boardLabels(issues, f.labels);
	const chips = labels.map((l) => `<button type="button" class="btn small label-chip" data-board-label="${esc(l)}" aria-pressed="${f.labels.includes(l)}">${esc(l)}</button>`).join("");
	return `<div class="board-filter">
		<input class="field" id="b-q" type="search" placeholder="Search the board" value="${esc(f.q)}" aria-label="Search the board">
		${labels.length ? `<div class="label-chips" role="group" aria-label="Filter by label">${chips}</div>` : ""}
		${isFiltering(f) ? `<button type="button" class="btn small" data-board-clear>Clear filters</button>` : ""}
	</div>`;
}

export { boardLabels, filterBar, isFiltering, issueMatches, jobMatches, prMatches, toggled };
