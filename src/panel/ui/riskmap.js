// Pure helpers and markup for the "Files that need a person" (Risk map, Tier 2) section of Settings. No DOM access here: the tests import it.
import { esc, folderName } from "./render.js";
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

/**
 * One built-in row (#143). `own`: the entries this scope leaves out, `global`: the ones all folders leave out (shown in a folder's
 * scope, put back only there). Always rows say why they stay, with no button. `n`: the row's place, for the button's id, so the
 * focus stays on it when Remove turns into Put back after a save.
 */
export function builtinRow(row, own, global, scope, n) {
	const code = row.globs.map((g) => `<code>${esc(g)}</code>`).join(" ");
	const label = esc(names(row.globs));
	if (row.always) return `<li>${code} <span class="chip">Always</span>${reason(row.globs[0])} <span class="muted">Cannot be removed: the permission gate keeps it for every job.</span></li>`;
	const why = reason(row.globs[0]);
	// `some`: one entry of a pair in force already frees files (a hand-edited file from before #143's pair rule), so it shows as removed.
	if (scope && row.globs.some((g) => global.includes(g))) return `<li class="removed">${code} <span class="chip attention">Removed for all folders</span>${why} <span class="muted">Put it back under All folders.</span></li>`;
	const data = esc(JSON.stringify(row.globs));
	if (row.globs.some((g) => own.includes(g))) return `<li class="removed">${code} <span class="chip attention">Removed</span>${why} <button id="rm-builtin-${n}" class="btn small" type="button" data-rm-putback="${data}" aria-label="Put back ${label}">Put back</button></li>`;
	return `<li>${code}${why} <button id="rm-builtin-${n}" class="btn small" type="button" data-rm-exclude="${data}" aria-label="Remove ${label} from the built-in list">Remove</button></li>`;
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

/** The effective list: each glob with a badge for its source, and why it needs a person when crew knows. */
export function effectiveList(riskMap) {
	return `<ul class="risk-list" aria-label="Paths that need a person here">${riskMap.sources.map((s) => `<li><code>${esc(s.glob)}</code> <span class="chip">${esc(SOURCE_LABELS[s.source] ?? s.source)}</span>${reason(s.glob)}</li>`).join("")}</ul>`;
}

/** One path you set: an input checked as you type, its problem under it, and a Remove button. `n` keeps ids unique on the page. */
export const pathRow = (glob, n) => `<li class="rm-row"><div class="row"><input id="rm-path-${n}" class="field grow mono" data-rm-path value="${esc(glob)}" aria-label="Path ${n + 1}" aria-describedby="rm-path-${n}-problem" autocapitalize="off" autocorrect="off" spellcheck="false">
	<button class="btn small" type="button" data-rm-remove="${n}" aria-label="Remove ${esc(glob)}">Remove</button></div><p class="bad-text" id="rm-path-${n}-problem" aria-live="polite"></p></li>`;

/**
 * The section. `scope`: "" for all folders, or a folder. `riskMap`: what GET /api/settings answers for that scope.
 * Its own save button: a save of the models above never sends, and never clears, these paths.
 */
export function riskMapSection(settings, riskMap, scope, folders) {
	const own = ownGlobs(settings, scope, riskMap.own);
	const excluded = riskMap.excluded ?? { global: [], folder: [] };
	const builtinUsed = riskMap.sources.some((s) => s.source === "defaults");
	return `<h3 id="s-risk-title">Files that need a person</h3>
		<fieldset class="choice"><legend>Applies to</legend>
			<label class="radio"><input type="radio" id="rm-scope-all" name="rm-scope-kind" value="all" ${scope ? "" : "checked"}> All folders</label>
			<label class="radio"><input type="radio" id="rm-scope-folder" name="rm-scope-kind" value="folder" ${scope ? "checked" : ""}> This folder</label></fieldset>
		<div class="row scope-row" ${scope ? "" : "hidden"}><select id="rm-scope" class="field grow" aria-label="Folder">${folders.map((f) => `<option value="${esc(f)}" ${f === scope ? "selected" : ""}>${esc(folderName(f))} (${esc(f)})</option>`).join("")}</select><button class="btn" type="button" data-pick-folder="risk">Choose folder</button></div>
		<p class="muted learn-row" id="rm-merge">The lists add up: your paths never remove a path. ${learnMore("panel/files-that-need-a-person", "the lists and their labels")}</p>
		<details class="more" id="rm-apply"><summary>Paths that apply${scope ? " to this folder" : ""} (${riskMap.sources.length})</summary>${effectiveList(riskMap)}</details>
		<p class="muted" id="rm-note">${scope ? "A risk-map.yml in the folder adds its own paths." : "A folder with a risk-map.yml adds its own paths."}</p>
		<p class="note" id="rm-gate">The permission gate refuses a worker's edit of these paths too (northernaut-pi ab2a368 or later).</p>
		<p class="muted" id="rm-legend">Always: every folder. Built-in: only where no risk-map.yml. All folders and This folder: your paths.</p>
		<h3>The built-in list</h3>
		<p class="muted">${builtinUsed ? (scope ? "In use here: this folder has no risk-map.yml." : "In use in every folder with no risk-map.yml.") : "Not in use here: the folder's risk-map.yml takes its place."} The Always paths apply everywhere.</p>
		<p class="note warn" id="rm-exclude-note">Remove lets a job change those files with no person approving ${scope ? "in this folder" : "in all folders"} with no risk-map.yml. Crew asks you first.</p>
		<ul class="risk-list" aria-label="The built-in list">${builtinRows(riskMap.always, riskMap.defaults).map((r, n) => builtinRow(r, scope ? excluded.folder : excluded.global, excluded.global, scope, n)).join("")}</ul>
		<h3>${scope ? "Your paths for this folder" : "Your paths for all folders"}</h3>
		<ul class="rm-rows" id="rm-rows" aria-label="Your paths" data-initial="${esc(JSON.stringify(own))}">${own.map(pathRow).join("")}</ul>
		${own.length ? "" : `<p class="muted" id="rm-none">None yet.</p>`}
		<label for="rm-add">Add a path</label>
		<div class="row"><input id="rm-add" class="field grow mono" placeholder="src/payments/**" aria-describedby="rm-add-problem rm-add-help" autocapitalize="off" autocorrect="off" spellcheck="false"><button class="btn" type="button" data-rm-add>Add path</button></div>
		<p class="bad-text" id="rm-add-problem" aria-live="polite"></p>
		<p class="muted" id="rm-add-help">For example <code>src/payments/**</code> or <code>**/*.sql</code>. <code>*</code> stays in one folder, <code>**</code> crosses folders.</p>
		<p id="rm-error" class="bad-text" role="alert"></p>
		<button class="btn primary" data-save-riskmap>Save paths</button>`;
}

/** What Save paths sends: the rows as typed, blank ones left out, or why it must wait. `problems`: the server's answer per row, none when the check could not run. */
export function pathsToSave(values, problems, addText) {
	if (addText.trim()) return { paths: [], problem: "Tap Add path to add what you typed, or clear that box, then save." };
	const kept = values.filter((v) => v.trim());
	return { paths: kept.map((v) => v.trim()), problem: problems.some(Boolean) ? "Fix the paths marked in red, then save." : "" };
}

/** Why Add path refuses `path`: the server's problem, or a path that is in the list already. Null to add it. */
export const addProblem = (path, problem, values) => problem ?? (values.some((v) => v.trim() === path.trim()) ? `${path.trim()} is in the list already` : null);

/** The scope after a tap on All folders or This folder: this folder is the last one picked, else the first one listed, else the picker opens. */
export function scopeChoice(kind, lastFolder, folders) {
	if (kind === "all") return { scope: "" };
	const folder = lastFolder || folders[0];
	return folder ? { scope: folder } : { pick: true };
}
