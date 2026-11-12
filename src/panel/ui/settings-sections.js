/**
 * Settings as short sections (ui-review S6, P3): the landing list of rows (title and current value) and the head of each section page.
 * The whole form stays on the page and a section shows only its parts (settings.css, `#view[data-sec]`), so Save changes still reads
 * every field. No DOM access here: the tests import it.
 */
import { esc } from "./render.js";

/** The section pages, in landing order. `intro`: one line under the title. `doc`: the handbook heading its Learn more opens. */
export const SECTIONS = [
	{ id: "approvals", title: "Approvals and merge", intro: "The engine, the stops crew skips for jobs you start, whether it merges its own PRs, and who is asked.", doc: "panel/approvals-and-merge" },
	{ id: "answers", title: "Answers before asking", intro: "What crew tries before it stops for you, and when it sums up.", doc: "panel/answers-before-asking" },
	{ id: "issues", title: "Issues crew finds", intro: "What crew does with the bugs and ideas its steps find.", doc: "panel/issues-crew-finds" },
	{ id: "models", title: "Models", intro: "The model of each role, and its fallback.", doc: "panel/models" },
	{ id: "spend", title: "Spending cap", intro: "One limit on what all jobs together may spend.", doc: "panel/spending-cap" },
	{ id: "tier2", title: "Tier 2 files", intro: "Risky files: crew stops for you before a plan or a push that touches one.", doc: "panel/tier-2-files" },
	{ id: "rules", title: "Rules", intro: "The commands that run without asking, and what crew and the permission gate ask you for, refuse or allow.", doc: "panel/rules" },
	{ id: "house-rules", title: "House rules", intro: "Your own rules, added to every step after the repo's AGENTS.md. One set for all folders, and a folder can have its own.", doc: "panel/house-rules" },
	{ id: "earlier", title: "Your earlier answers", intro: "Commands you allowed or refused for a folder. Remove one and crew asks again.", doc: "panel/your-earlier-answers" },
];

/** The tools, under the sections (#318): each opens inside Settings. `id`: its screen, which the side list marks. Docs opens the handbook. */
export const TOOLS = [
	{ id: "logs", href: "#logs", title: "Logs", value: "Every step and every panel run, newest first" },
	{ id: "improve", href: "#improve", title: "Improve", value: "Let crew learn from a finished job: it tries skill edits on a branch" },
	{ id: "system", href: "#system", title: "System", value: "Health checks of Pi, the permission gate, GitHub and logins" },
	{ id: "docs", href: "/docs", title: "Docs", value: "The handbook: how crew works, the CLI, the panel and security" },
];

/** A line icon for each row, so the eye finds a section before it reads (#318). Fixed markup, no user text. */
const ICONS = {
	approvals: `<path d="M12 3 4.5 6v5.5c0 4.4 3.1 8.2 7.5 9.5 4.4-1.3 7.5-5.1 7.5-9.5V6z"/><path d="m8.8 12 2.2 2.2 4.3-4.4"/>`,
	answers: `<path d="M4 5h16v11H9l-5 4z"/><path d="M9 10.5h6"/>`,
	issues: `<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2"/>`,
	models: `<rect x="5" y="5" width="14" height="14" rx="2.5"/><path d="M9 2.5v2.5M15 2.5v2.5M9 19v2.5M15 19v2.5M2.5 9H5M2.5 15H5M19 9h2.5M19 15h2.5"/>`,
	spend: `<circle cx="12" cy="12" r="8.5"/><path d="M14.8 9.2c-.5-.9-1.6-1.4-2.8-1.4-1.6 0-2.8.9-2.8 2.1 0 2.9 5.6 1.4 5.6 4.2 0 1.2-1.2 2.1-2.8 2.1-1.3 0-2.4-.6-2.9-1.5M12 6.3v1.5M12 16.2v1.5"/>`,
	tier2: `<path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4.5M12 17h.01"/>`,
	rules: `<path d="M4 6h16M4 12h10M4 18h7"/><path d="m15 17 2 2 4-4"/>`,
	"house-rules": `<path d="M4 11 12 4l8 7v9H4z"/><path d="M10 20v-5h4v5"/>`,
	earlier: `<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>`,
	logs: `<path d="M5 4h11l3 3v13H5z"/><path d="M8.5 10h7M8.5 13.5h7M8.5 17h4"/>`,
	improve: `<path d="M12 3v3M12 18v3M3 12h3M18 12h3"/><path d="m8 12 2.5 2.5L16 9"/>`,
	system: `<path d="M3 12h4l2.5-6 5 12 2.5-6h4"/>`,
	docs: `<path d="M4 5.5C6.5 4 9.5 4 12 5.5 14.5 4 17.5 4 20 5.5V19c-2.5-1.5-5.5-1.5-8 0-2.5-1.5-5.5-1.5-8 0z"/><path d="M12 5.5V19"/>`,
};
const icon = (name) => `<span class="set-ico" aria-hidden="true"><svg viewBox="0 0 24 24">${ICONS[name]}</svg></span>`;

/** The section a route names, or "home" (the list) for none or an unknown one: the name comes from the address. */
export const sectionOf = (name) => (SECTIONS.some((s) => s.id === name) ? name : "home");

/** A link to the handbook, opened beside the panel. `about` names it for a screen reader. */
export const learnMore = (doc, about) => `<a href="/docs#${esc(doc)}" target="_blank" rel="noopener">Learn more<span class="sr"> about ${esc(about)}</span></a>`;

const on = (b) => (b ? "on" : "off");

/**
 * Each section's current value, in a few words. `v`: the values the section pages show (the scope on screen).
 * @param {{ skips: { plan: boolean, push: boolean }, merge: boolean, auto: boolean, listMode?: boolean, summaryMinutes: number, settings: Record<string, unknown>, engineLabel: string, ownModels: number, spendLine: string, tier2Label: string, ownPaths: number, answers: number, rulesLine: string, houseRulesLine: string }} v
 */
export function sectionValues(v) {
	const asks = v.skips.plan && v.skips.push ? "No approvals" : v.skips.plan ? "Asks before the push" : v.skips.push ? "Asks before the work" : "Asks before work and push";
	const s = v.settings;
	return {
		approvals: `${v.engineLabel} · ${asks} · Merge my PRs ${on(v.merge)}${v.listMode ? " · asks only for your list" : ""}`,
		answers: `${v.auto ? "On" : "Off"} · ${v.summaryMinutes ? `summary every ${v.summaryMinutes} min` : "no summary"}`,
		issues: `File issues ${on(s.fileIssues !== false)} · ideas at once ${on(s.fileIssues !== false && !!s.fileEnhancements)} · duplicates check ${on(!!s.triageNewJobs)}`,
		models: v.ownModels ? `${v.ownModels} role${v.ownModels === 1 ? "" : "s"} set` : "Default models",
		spend: v.spendLine,
		tier2: `${v.tier2Label} · ${v.ownPaths ? `${v.ownPaths} path${v.ownPaths === 1 ? "" : "s"} of your own` : "no paths of your own"}`,
		rules: v.rulesLine,
		"house-rules": v.houseRulesLine,
		earlier: v.answers ? `${v.answers} answer${v.answers === 1 ? "" : "s"}` : "None yet",
	};
}

const CHEVRON = `<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>`;
/** A row; a section's row has a "Not saved" mark that settings.js shows while that section has a change you did not save (I1). */
/** The icon comes after the text in the markup (design.css puts it first), so a screen reader starts on the title. */
const row = (href, title, value, id, iconName) => `<li><a class="set-row" href="${href}"><span class="grow"><b>${esc(title)}</b>${id ? ` <span class="chip attention" data-unsaved="${id}" hidden>Not saved</span>` : ""}<span class="meta">${esc(value)}</span></span>${icon(iconName)}${CHEVRON}</a></li>`;

/** The landing list. `folder`: the Applies to folder whose own values some rows show (M5). */
export const settingsHome = (values, folder = "") => `<div data-part="home"><h2 id="s-head-home" tabindex="-1">Settings</h2>
	${folder ? `<p class="muted">Merge my PRs, Who is asked, Answers, Models and Rules show the values for ${esc(folder)} (Applies to).</p>` : ""}
	<ul class="set-list" aria-labelledby="s-head-home">${SECTIONS.map((s) => row(`#settings/${s.id}`, s.title, values[s.id], s.id, s.id)).join("")}</ul>
	<h3 class="set-list-title" id="s-tools-title">Tools</h3><ul class="set-list" aria-labelledby="s-tools-title">${TOOLS.map((t) => row(t.href, t.title, t.value, "", t.id)).join("")}</ul></div>`;

/** Each section page's head: back to the list, the title (the focus goes there), one line on what it holds and its Learn more. */
export const sectionHeads = () => SECTIONS.map((s) => `<div data-part="${s.id}"><a class="back-link" href="#settings">← Settings</a><h2 id="s-head-${s.id}" tabindex="-1">${esc(s.title)}</h2>
	<p class="muted">${esc(s.intro)} ${learnMore(s.doc, s.title)}</p></div>`).join("");

/**
 * The side list of a wide screen (#318): the sections, then the tools. A section or tool opens beside it, so there is no list page there.
 * Hidden on a phone, where the list page does this. `current`: the section or tool on screen. Not saved shows as a dot.
 */
export const sectionNav = (current) => {
	const link = (s, dirty) => `<li><a href="${s.href}" data-sec="${s.id}"${s.id === current ? ` aria-current="page"` : ""}>${icon(s.id)}<span class="grow">${esc(s.title)}</span>${dirty ? `<span class="nav-dirty" data-unsaved="${s.id}" hidden><span class="sr">, not saved</span></span>` : ""}</a></li>`;
	return `<nav class="set-nav" aria-label="Settings and tools"><ul>${SECTIONS.map((s) => link({ ...s, href: `#settings/${s.id}` }, true)).join("")}</ul>
	<ul aria-label="Tools">${TOOLS.map((t) => link(t, false)).join("")}</ul></nav>`;
};
