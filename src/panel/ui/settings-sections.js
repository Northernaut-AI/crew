/**
 * Settings as short sections (ui-review S6, P3): the landing list of rows (title and current value) and the head of each section page.
 * The whole form stays on the page and a section shows only its parts (settings.css, `#view[data-sec]`), so Save changes still reads
 * every field. No DOM access here: the tests import it.
 */
import { esc } from "./render.js";

/** The section pages, in landing order. `intro`: one line under the title. `doc`: the handbook heading its Learn more opens. */
export const SECTIONS = [
	{ id: "approvals", title: "Approvals and merge", intro: "The engine, the stops crew skips for jobs you start, and whether it merges its own PRs.", doc: "panel/approvals-and-merge" },
	{ id: "answers", title: "Answers before asking", intro: "What crew tries before it stops for you, and when it sums up.", doc: "panel/answers-before-asking" },
	{ id: "issues", title: "Issues crew finds", intro: "What crew does with the bugs and ideas its steps find.", doc: "panel/issues-crew-finds" },
	{ id: "models", title: "Models", intro: "The model of each role, and its fallback.", doc: "panel/models" },
	{ id: "spend", title: "Spending cap", intro: "One limit on what all jobs together may spend.", doc: "panel/spending-cap" },
	{ id: "tier2", title: "Tier 2 files", intro: "Risky files: crew stops for you before a plan or a push that touches one.", doc: "panel/tier-2-files" },
	{ id: "rules", title: "Rules", intro: "What crew and the permission gate ask you for, refuse or allow, and the commands you allow yourself.", doc: "panel/rules" },
	{ id: "house-rules", title: "House rules", intro: "Your own rules, added to every step after the repo's AGENTS.md. One set for all folders, and a folder can have its own.", doc: "panel/house-rules" },
	{ id: "earlier", title: "Your earlier answers", intro: "Commands you allowed or refused for a folder. Remove one and crew asks again.", doc: "panel/your-earlier-answers" },
];

/** The rows under the sections: other screens, opened from here too. */
const LINKS = [
	{ href: "#system", title: "Health", value: "Checks of Pi, the permission gate, GitHub and logins" },
	{ href: "#tools", title: "Tools", value: "Logs, Improve, System, Board auto-pick, Docs" },
];

/** The section a route names, or "home" (the list) for none or an unknown one: the name comes from the address. */
export const sectionOf = (name) => (SECTIONS.some((s) => s.id === name) ? name : "home");

/** A link to the handbook, opened beside the panel. `about` names it for a screen reader. */
export const learnMore = (doc, about) => `<a href="/docs#${esc(doc)}" target="_blank" rel="noopener">Learn more<span class="sr"> about ${esc(about)}</span></a>`;

const on = (b) => (b ? "on" : "off");

/**
 * Each section's current value, in a few words. `v`: the values the section pages show (the scope on screen).
 * @param {{ skips: { plan: boolean, push: boolean }, merge: boolean, auto: boolean, summaryMinutes: number, settings: Record<string, unknown>, engineLabel: string, ownModels: number, spendLine: string, tier2Label: string, ownPaths: number, answers: number, rulesLine: string, houseRulesLine: string }} v
 */
export function sectionValues(v) {
	const asks = v.skips.plan && v.skips.push ? "No approvals" : v.skips.plan ? "Asks before the push" : v.skips.push ? "Asks before the work" : "Asks before work and push";
	const s = v.settings;
	return {
		approvals: `${v.engineLabel} · ${asks} · Merge my PRs ${on(v.merge)}`,
		answers: `${v.auto ? "On" : "Off"} · ${v.summaryMinutes ? `summary every ${v.summaryMinutes} min` : "no summary"}`,
		issues: `File issues ${on(s.fileIssues !== false)} · ideas at once ${on(!!s.fileEnhancements)} · duplicates check ${on(!!s.triageNewJobs)}`,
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
const row = (href, title, value, id = "") => `<li><a class="set-row" href="${href}"><span class="grow"><b>${esc(title)}</b>${id ? ` <span class="chip attention" data-unsaved="${id}" hidden>Not saved</span>` : ""}<span class="meta">${esc(value)}</span></span>${CHEVRON}</a></li>`;

/** The landing list. `folder`: the Applies to folder whose own values some rows show (M5). */
export const settingsHome = (values, folder = "") => `<div data-part="home"><h2 id="s-head-home" tabindex="-1">Settings</h2>
	${folder ? `<p class="muted">Merge my PRs, Answers and Models show the values for ${esc(folder)} (Applies to).</p>` : ""}
	<ul class="set-list" aria-labelledby="s-head-home">${SECTIONS.map((s) => row(`#settings/${s.id}`, s.title, values[s.id], s.id)).join("")}</ul>
	<ul class="set-list">${LINKS.map((l) => row(l.href, l.title, l.value)).join("")}</ul></div>`;

/** Each section page's head: back to the list, the title (the focus goes there), one line on what it holds and its Learn more. */
export const sectionHeads = () => SECTIONS.map((s) => `<div data-part="${s.id}"><a class="back-link" href="#settings">← Settings</a><h2 id="s-head-${s.id}" tabindex="-1">${esc(s.title)}</h2>
	<p class="muted">${esc(s.intro)} ${learnMore(s.doc, s.title)}</p></div>`).join("");
