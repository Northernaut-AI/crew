// Pure helpers and markup for Tier 2 files on the Approvals and merge page of Settings (ADR 0034). No DOM access here: the tests import it.
import { esc } from "./render.js";
import { learnMore } from "./settings-sections.js";

/** Where each glob comes from, in the words a person reads. */
export const SOURCE_LABELS = {
	always: "Always",
	"risk-map.yml": "risk-map.yml",
	folder: "This folder",
	global: "All folders",
	defaults: "Built-in",
};

/** Why each built-in glob needs a person, in one place: a test fails when crew's built-in lists gain a glob with no reason here. */
export const BUILTIN_REASONS = {
	"risk-map.yml": "crew's own rules: which files need a person",
	".pi/**": "the permission gate's own settings",
	"**/product-pack.yml": "the commands crew may run in CI",
	".env*": "secrets",
	"**/.env*": "secrets",
	".github/**": "CI and workflows",
	"package.json": "dependencies and scripts",
	"**/package.json": "dependencies and scripts",
	".npmrc": "npm's registry and its tokens",
	"**/.npmrc": "npm's registry and its tokens",
	"**/.gitattributes": "git runs the programs a .gitattributes names",
	"migrations/**": "database migrations",
	"supabase/migrations/**": "database migrations",
	"**/auth/**": "sign-in and access",
	"**/payments/**": "payments",
	"**/billing/**": "billing",
};

/**
 * Built-in entries that are removed and put back together (#143): the double-star form also matches no folder, so it protects the
 * root package.json (or .env, or .npmrc) too, and removing one entry of a pair alone frees nothing there. One row each, so a half removal cannot be saved here.
 */
export const BUILTIN_PAIRS = [[".env*", "**/.env*"], ["package.json", "**/package.json"], [".npmrc", "**/.npmrc"]];

/** What a removal of these entries risks most, beyond the confirm sheet's first sentence (northernaut-pi ADR 0004). */
const EXCLUDE_RISKS = {
	".env*": "These files hold secrets.",
	".github/**": "A changed workflow runs with the repo's secrets once a person pushes the branch.",
	".npmrc": "A changed registry with a token line such as _authToken=${VAR} sends that variable's value to another server at the next npm call.",
	"**/.gitattributes": "A changed .gitattributes can name a filter, diff or textconv program that git runs at the next checkout, add or diff.",
};

/** The built-in list as rows: an Always entry alone, a pair together, any other entry alone. */
export function builtinRows(always, defaults) {
	const all = [...always, ...defaults.filter((g) => !always.includes(g))];
	const rows = [];
	for (const g of all) {
		if (rows.some((r) => r.globs.includes(g))) continue;
		const pair = BUILTIN_PAIRS.find((p) => p.includes(g) && p.every((x) => all.includes(x)));
		rows.push({ globs: pair ?? [g], always: always.includes(g) });
	}
	return rows;
}

/** A row's names, for labels and the sheet, joined with "and". */
const names = (globs) => globs.join(" and ");

/** One checkbox row: the box, the paths as its label, then a chip and a reason. `id`: the box's, for the label and for the focus after a redraw. */
const checkRow = (id, box, globs, chip, tail = "", cls = "") => `<li class="check-row${cls}"><input type="checkbox" id="${id}"${box}> <label for="${id}">${globs.map((g) => `<code>${esc(g)}</code>`).join(" ")}</label> ${chip}${reason(globs[0])}${tail}</li>`;

/**
 * One built-in row (#143) as a checkbox: checked = a person must approve a change; unchecked = removed. `own`: the entries this
 * scope leaves out, `global`: the ones all folders leave out (shown in a folder's scope, put back only there). Always rows stay
 * checked and locked, and say why. `n`: the row's place, for the box's id.
 */
export function builtinRow(row, own, global, scope, n) {
	const id = `rm-builtin-${n}`;
	if (row.always) return checkRow(id, " checked disabled", row.globs, `<span class="chip">Always</span>`, ` <span class="muted">Cannot be removed: the permission gate keeps it for every job.</span>`);
	// `some`: one entry of a pair in force already frees files (a hand-edited file from before #143's pair rule), so it shows as removed.
	if (scope && row.globs.some((g) => global.includes(g))) return checkRow(id, " disabled", row.globs, `<span class="chip attention">Removed for all folders</span>`, ` <span class="muted">Put it back under All folders.</span>`, " removed");
	const data = esc(JSON.stringify(row.globs));
	if (row.globs.some((g) => own.includes(g))) return checkRow(id, ` data-rm-putback="${data}"`, row.globs, `<span class="chip attention">Removed</span>`, "", " removed");
	return checkRow(id, ` data-rm-exclude="${data}" checked`, row.globs, `<span class="chip">${SOURCE_LABELS.defaults}</span>`);
}

/** The confirm sheet before a removal is saved (#143). The focus starts on Cancel. */
export function excludeSheet(globs, scope) {
	const risks = [...new Set(globs.map((g) => EXCLUDE_RISKS[g]).filter(Boolean))];
	return `<h2 id="sheet-title">Remove ${esc(names(globs))} from the built-in list?</h2>
		<p id="rx-risk"><b>A job can then change these files with no person approving. Only in folders with no risk-map.yml.</b></p>
		${risks.map((r) => `<p class="warn">${esc(r)}</p>`).join("")}
		<p class="muted">Applies to ${scope ? `this folder (${esc(scope)})` : "all folders"}. A path you set below, or a risk-map.yml in the folder, still makes the file need a person. Put back undoes this. An unattended push or a list run still stops when the change touches package.json, a lockfile or CI config.</p>
		<div class="row"><button class="btn" data-close autofocus>Cancel</button><button class="btn danger" data-rm-exclude-confirm="${esc(JSON.stringify(globs))}">Remove</button></div>`;
}

/** The scope's own `tier2Exclude` after Remove (`add`) or Put back of `globs`: in the order saved, once each. */
export const nextExclude = (own, globs, add) => (add ? [...new Set([...own, ...globs])] : own.filter((g) => !globs.includes(g)));

/** The sentence for a save's `dropped` (#167): the half a pair that a put back for all folders left in a folder's list, taken out with it. Plain text, for the toast. */
export const dropNote = (dropped = []) => dropped.map((d) => ` Also took ${d.entries.join(" and ")} out of ${d.folder}: it held only half a pair.`).join("");

/** The globs set at a scope: "" is global, anything else a folder, whose entry (`own`) the server matched (#82). */
export const ownGlobs = (settings, scope, own) => (scope ? own?.tier2Paths : settings.tier2Paths) ?? [];

// Own keys only: a path named `constructor` or `__proto__` is not a built-in one.
const reason = (glob) => (Object.hasOwn(BUILTIN_REASONS, glob) ? ` <span class="muted">${esc(BUILTIN_REASONS[glob])}</span>` : "");

/**
 * All Tier 2 paths as one checkbox list: the built-in rows first (Always locked, the rest can be unchecked), then the paths that
 * come from elsewhere (risk-map.yml, your own), checked and locked: you change those in the box above or in the file.
 */
export function pathsList(riskMap, scope) {
	const excluded = riskMap.excluded ?? { global: [], folder: [] };
	const builtin = builtinRows(riskMap.always, riskMap.defaults).map((r, n) => builtinRow(r, scope ? excluded.folder : excluded.global, excluded.global, scope, n));
	const others = riskMap.sources.filter((s) => s.source !== "always" && s.source !== "defaults").map((s, n) => checkRow(`rm-other-${n}`, " checked disabled", [s.glob], `<span class="chip">${esc(SOURCE_LABELS[s.source] ?? s.source)}</span>`));
	return `<ul class="risk-list" aria-label="Paths that need a person here">${[...builtin, ...others].join("")}</ul>`;
}

/** The choices of `tier2` for Board jobs (#100, #136): value, label, what a job does. */
export const TIER2_OPTIONS = [
	["ask", "Ask me (default)", "Stops after the plan, even when Skip plan approval is on. Approve to let crew change those files in this job."],
	["proposal", "Proposal only", "The job ends with the plan. No code is written and nothing is pushed."],
	["skip", "Skip on Auto-pick", "As Ask me, and Auto-pick leaves risk:tier2 issues alone."],
];

/** The text box's lines as Tier 2 globs (ADR 0034): trimmed, blank lines and repeats left out, and a folder (`src/payments/`) as everything in it. */
export const tier2Lines = (text) => [...new Set(text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => (l.endsWith("/") ? `${l}**` : l)))];

/** What Save changes sends for a box (`key`: `tier2Paths`, or `skipTier2Except`): the globs only when they differ from the ones the page was drawn with. */
export const tier2PathsChange = (text, initial, key = "tier2Paths") => (JSON.stringify(tier2Lines(text)) === JSON.stringify(initial) ? {} : { [key]: tier2Lines(text) });

/**
 * Tier 2 files, on the Approvals and merge page under Who is asked (ADR 0034): Skip Tier 2 rules (for all folders), your own files
 * and folders for the scope Applies to names (Save changes saves both), then the lists that apply, the built-in list and the Board
 * choice, each folded. `riskMap`: what GET /api/settings answers for that scope. `open`: the list of paths was open when the page was
 * drawn again (a check or uncheck saves and redraws), so it stays open.
 */
export function tier2Section(settings, riskMap, scope, open = false) {
	const own = ownGlobs(settings, scope, riskMap.own);
	const builtinUsed = riskMap.sources.some((s) => s.source === "defaults");
	const skip = !!settings.skipTier2;
	const except = settings.skipTier2Except ?? [];
	return `<h3 id="s-risk-title">Tier 2 files</h3>
		<p class="muted">Risky files: secrets, dependencies, CI, sign-in, payments, and the files and folders you add below.</p>
		<div class="tier2-skip"><div class="group"><div class="setting"><div class="grow"><label for="s-skip-tier2">Skip Tier 2 rules</label>
			<p class="when-off" id="s-skip-tier2-off">Crew asks you once in a job before it changes one. Approve to go on.</p>
			<p class="when-on warn" id="s-skip-tier2-on">Your own jobs change them, no question. Secrets and gate files still ask.${scope ? " For all folders: choose All folders under Applies to to change it." : ""}</p></div>
			<input type="checkbox" role="switch" id="s-skip-tier2" class="switch" aria-describedby="s-skip-tier2-off s-skip-tier2-on" data-initial="${skip ? "1" : "0"}"${scope ? " disabled" : ""} ${skip ? "checked" : ""}></div></div>
		<div class="tier2-except"><label for="s-tier2-except">Exceptions: still ask me for these</label>
		<textarea id="s-tier2-except" class="field mono" rows="3" data-initial="${esc(JSON.stringify(except))}" placeholder="src/payments/&#10;db/schema.sql" autocapitalize="off" autocorrect="off" spellcheck="false" aria-describedby="s-tier2-except-help"${scope ? " disabled" : ""}>${esc(except.join("\n"))}</textarea>
		<p id="s-tier2-except-help" class="muted">Crew still asks you before a job changes one of these. One on each line, as below. For all folders.</p></div></div>
		<label for="s-tier2-paths">${scope ? "Your Tier 2 files and folders for this folder" : "Your Tier 2 files and folders"}</label>
		<textarea id="s-tier2-paths" class="field mono" rows="4" data-initial="${esc(JSON.stringify(own))}" placeholder="src/payments/&#10;config/prod.yml" autocapitalize="off" autocorrect="off" spellcheck="false" aria-describedby="s-tier2-paths-help">${esc(own.join("\n"))}</textarea>
		<p id="s-tier2-paths-help" class="muted">One on each line. End a folder with <code>/</code> (<code>src/payments/</code>). Write a file as its path (<code>config/prod.yml</code>). <code>*</code> and <code>**</code> work too. ${scope ? "The ones for all folders apply here too." : "A folder can add its own: choose it under Applies to."}</p>
		<details class="more" id="rm-apply"${open ? " open" : ""}><summary>All Tier 2 paths${scope ? " in this folder" : ""} (${riskMap.sources.length})</summary>
			<p class="muted">${builtinUsed ? (scope ? "The built-in paths are in use here: this folder has no risk-map.yml." : "The built-in paths are in use in every folder with no risk-map.yml.") : "The built-in paths are not in use here: the folder's risk-map.yml takes their place."}</p>
			<p class="note warn" id="rm-exclude-note">Uncheck a built-in path to let a job change those files with no person approving ${scope ? "in this folder" : "in all folders"} with no risk-map.yml. Crew asks you first. Check it again to put it back.</p>
			${pathsList(riskMap, scope)}
			<p class="muted" id="rm-legend">Always: every folder, and only you change them. Built-in: only where the folder has no risk-map.yml. All folders and This folder: your own, set in the box above. ${scope ? "A risk-map.yml in the folder adds its paths, and only you change them." : "A folder's risk-map.yml adds its paths, and only you change them."}</p></details>
		<details class="more" id="rm-board"><summary>Board jobs</summary>
			<div class="setting col"><label for="s-tier2">When a Board plan touches Tier 2</label>
				<select id="s-tier2" class="field" aria-describedby="s-tier2-options">${TIER2_OPTIONS.map(([v, t]) => `<option value="${v}" ${(settings.tier2 ?? "ask") === v ? "selected" : ""}>${t}</option>`).join("")}</select>
				<dl class="options" id="s-tier2-options">${TIER2_OPTIONS.map(([, t, job]) => `<dt>${t}</dt><dd>${job}</dd>`).join("")}</dl>
				<p class="learn-row">${learnMore("configuration/when-a-plan-touches-tier-2", "the Tier 2 choices on the Board")}</p></div></details>`;
}
