// Pure markup and decisions for the "Skills and plugins" section of Settings (#346, ADR 0038). No DOM access here: the tests import it.
// `view` is GET /api/claude-skills: { found: Row[], allowlist: { name, status, problem? }[] }. Every text that came from a folder is escaped.
import { esc } from "./render.js";

/**
 * @typedef {{ name: string, source: string, description: string, added: boolean, status: "ok" | "refused", problem?: string, pluginDir?: string, newer?: string }} Row
 */

/** The rows whose name or description holds the query, in any letter case. */
export const filterSkills = (rows, query) => {
	const q = query.trim().toLowerCase();
	return q ? rows.filter((r) => `${r.name} ${r.description}`.toLowerCase().includes(q)) : rows;
};

/** The state filters: each keeps the rows it names. "Refused" rows can never be added. */
export const SKILL_FILTERS = [
	{ id: "all", label: "All", keep: () => true },
	{ id: "added", label: "Added", keep: (r) => r.added },
	{ id: "available", label: "Not added", keep: (r) => !r.added && r.status === "ok" },
	{ id: "updates", label: "Updates available", keep: (r) => Boolean(r.newer) },
	{ id: "refused", label: "Refused", keep: (r) => r.status !== "ok" },
];

/** The rows the state filter keeps (an unknown id keeps all). */
export const filterByState = (rows, id) => rows.filter((SKILL_FILTERS.find((f) => f.id === id) ?? SKILL_FILTERS[0]).keep);

/** What Import all would do: the names to add, how many are added already, and each refused row with its reason. */
export function importSummary(rows) {
	return {
		add: rows.filter((r) => !r.added && r.status === "ok").map((r) => r.name),
		already: rows.filter((r) => r.added).length,
		refused: rows.filter((r) => !r.added && r.status !== "ok").map((r) => ({ name: r.name, problem: r.problem ?? "refused" })),
	};
}

/** The toast after a save: what was added and what the server skipped, with each reason. */
export function resultNote({ saved, skipped }) {
	if (!saved.length && !skipped.length) return "Nothing changed.";
	const added = saved.length ? `Added ${saved.length}.` : "";
	const left = skipped.length ? `Skipped ${skipped.length}: ${skipped.map((s) => `${s.name} (${s.problem})`).join("; ")}.` : "";
	return [added, left].filter(Boolean).join(" ");
}

/** The sheet Import all opens: the counts first, then every skipped name with its reason, then Confirm. */
export function importSheet({ add, already, refused }) {
	return `<h2 id="sheet-title">Import all your skills</h2>
		<p>Add ${add.length}. Already added: ${already}. Skipped: ${refused.length}.</p>
		${refused.length ? `<p class="muted">Crew does not add these, because a step would refuse them:</p><ul class="sk-skipped">${refused.map((r) => `<li><code>${esc(r.name)}</code> <span class="muted">${esc(r.problem)}</span></li>`).join("")}</ul>` : ""}
		<p class="muted">Crew checks the whole list again before it saves, and may skip more.</p>
		<div class="row"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="button" data-sk-confirm autofocus${add.length ? "" : " disabled"}>Add ${add.length}</button></div>`;
}

const STATUS_CHIP = { ok: `<span class="chip good">ok</span>`, refused: `<span class="chip bad">refused</span>`, missing: `<span class="chip attention">missing</span>` };

/** One found skill: name, where it comes from, its status and the reason a refusal gives, its description, Add or Remove (a refused row has no Add). */
function skillRow(r) {
	const name = esc(r.name);
	const action = r.added
		? `<button class="btn small" type="button" data-sk-remove="${name}" aria-label="Remove ${name}">Remove</button>`
		: r.status === "ok" ? `<button class="btn small primary" type="button" data-sk-add="${name}" aria-label="Add ${name}">Add</button>` : "";
	return `<li class="sk-row"><div class="sk-info"><b class="sk-name">${name}</b> <span class="chip">${esc(r.source)}</span> ${STATUS_CHIP[r.status]}${r.added ? ` <span class="chip active">allowed</span>` : ""}${r.newer ? ` <span class="chip attention">Newer version installed</span>` : ""}
		${r.problem ? `<p class="bad-text sk-why">${esc(r.problem)}</p>` : ""}${r.description ? `<p class="muted sk-desc">${esc(r.description)}</p>` : ""}</div>${action}</li>`;
}

/** The found skills the query and the state filter match, with a count a screen reader hears (the box has no button: it filters as you type). "Updates available" adds the plugin Update rows on top; "Not found" shows the allowed names with no folder. */
export function skillsList(view, query = "", filter = "all") {
	if (filter === "missing") return missingBlock(view) || `<p class="muted">No skill in this filter.</p>`;
	const top = filter === "updates" ? updatesBlock(view) : "";
	if (!view.found.length) return `<p class="muted">Crew found no skills in your Claude Code folder.</p>`;
	const rows = filterByState(filterSkills(view.found, query), filter);
	if (!rows.length) return `${top}<p class="muted">${query.trim() ? `No skill matches "${esc(query)}" here.` : "No skill in this filter."}</p>`;
	return `${top}<p class="muted sk-count">${rows.length} of ${view.found.length} skill${view.found.length === 1 ? "" : "s"}</p><ul class="sk-list">${rows.map(skillRow).join("")}</ul>`;
}

/** The filter buttons with how many skills each holds; the pressed one is the filter in use. */
function filterBar(view, filter) {
	const gone = missingNames(view).length;
	const filters = gone ? [...SKILL_FILTERS, { id: "missing", label: "Not found", keep: () => false }] : SKILL_FILTERS;
	return `<div class="seg sk-filters" role="group" aria-label="Filter skills by state">${filters.map((f) => `<button type="button" class="seg-btn" data-sk-filter="${f.id}" aria-pressed="${f.id === filter}">${f.label} <span class="sk-n">${f.id === "missing" ? gone : view.found.filter(f.keep).length}</span></button>`).join("")}</div>`;
}

/** The plugins saved from an older version folder, each once, with Update. */
function updatesBlock(view) {
	const plugins = [...new Set(view.found.filter((r) => r.newer).map((r) => r.source))];
	if (!plugins.length) return "";
	return `<h3>Plugin updates</h3><ul class="sk-list">${plugins.map((p) => `<li class="sk-row"><div class="sk-info"><b class="sk-name">${esc(p)}</b> <span class="chip attention">Newer version installed</span><p class="muted sk-desc">Crew still loads the version you added. Update checks every skill of it first.</p></div><button class="btn small" type="button" data-sk-update="${esc(p)}" aria-label="Update ${esc(p)}">Update</button></li>`).join("")}</ul>`;
}

/** Allowed names that no folder holds any more (the Added filter cannot show them), each with Remove. The rest of the allowlist is the Added filter. */
const missingNames = (view) => {
	const here = new Set(view.found.map((r) => r.name));
	return view.allowlist.filter((a) => !here.has(a.name));
};
function missingBlock(view) {
	const gone = missingNames(view);
	if (!gone.length) return "";
	return `<ul class="sk-list">${gone.map((a) => `<li class="sk-row"><div class="sk-info"><b class="sk-name">${esc(a.name)}</b> ${STATUS_CHIP[a.status]}${a.problem ? `<p class="bad-text sk-why">${esc(a.problem)}</p>` : ""}</div><button class="btn small" type="button" data-sk-remove="${esc(a.name)}" aria-label="Remove ${esc(a.name)}">Remove</button></li>`).join("")}</ul>`;
}

/** The loaded section: Import all, the search box and the list. */
export const skillsBody = (view, query = "", filter = "all") => `<h3>Skills on this computer</h3>
	<div class="row"><button class="btn" type="button" data-sk-import${view.found.length ? "" : " disabled"}>Import all…</button></div>
	<p class="muted">Import all shows what it would add first. Nothing is saved until you confirm.</p>
	${view.found.length || missingNames(view).length ? filterBar(view, filter) : ""}
	<input type="search" class="field" aria-label="Search skills" placeholder="Search by name or description" autocomplete="off" spellcheck="false" value="${esc(query)}" data-sk-search>
	<div id="sk-list" aria-live="polite">${skillsList(view, query, filter)}</div>`;

/** The section. `view` undefined: it has not loaded yet (the page reads ~/.claude only when this section opens). */
export const skillsSection = (view, query = "", filter = "all") => `<p class="muted">Claude Code engine only. An allowed skill is offered to each step; the model decides when to use it. Crew does not force it.</p>
	<div id="sk-body">${view ? skillsBody(view, query, filter) : `<p class="muted" role="status">Loading your skills…</p>`}</div>
	<p id="sk-error" class="bad-text" role="alert"></p>`;
