// Pure helpers and markup for the "Files that need a person" (Risk map, Tier 2) section of Settings. No DOM access here: the tests import it.
import { esc, folderName } from "./render.js";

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
	"migrations/**": "database migrations",
	"supabase/migrations/**": "database migrations",
	"**/auth/**": "sign-in and access",
	"**/payments/**": "payments",
	"**/billing/**": "billing",
};

/** The globs set at a scope: "" is global, anything else a folder. */
export const ownGlobs = (settings, scope) => (scope ? settings.repos?.[scope]?.tier2Paths : settings.tier2Paths) ?? [];

// Own keys only: a path named `constructor` or `__proto__` is not a built-in one.
const reason = (glob) => (Object.hasOwn(BUILTIN_REASONS, glob) ? ` <span class="muted">${esc(BUILTIN_REASONS[glob])}</span>` : "");

/** The effective list: each glob with a badge for its source, and why it needs a person when crew knows. */
export function effectiveList(riskMap) {
	return `<ul class="risk-list" aria-label="Paths that need a person here">${riskMap.sources.map((s) => `<li><code>${esc(s.glob)}</code> <span class="chip">${esc(SOURCE_LABELS[s.source] ?? s.source)}</span>${reason(s.glob)}</li>`).join("")}</ul>`;
}

/** One path you set: an input checked as you type, its problem under it, and a Remove button. `n` keeps ids unique on the page. */
export const pathRow = (glob, n) => `<li class="rm-row"><div class="row"><input id="rm-path-${n}" class="field grow mono" data-rm-path value="${esc(glob)}" aria-label="Path ${n + 1}" aria-describedby="rm-path-${n}-problem" autocapitalize="off" autocorrect="off" spellcheck="false">
	<button class="btn small" type="button" data-rm-remove="${n}" aria-label="Remove ${esc(glob)}">Remove</button></div><p class="bad-text" id="rm-path-${n}-problem" aria-live="polite"></p></li>`;

const TIERS = `<div class="note" id="rm-tiers"><b>The three tiers</b>
	<ul><li><b>Tier 0</b>, low risk: for example docs (<code>**/*.md</code>). Any reviewer may approve a pull request.</li>
	<li><b>Tier 1</b>: one person approves the pull request, for example tests (<code>tests/**</code>).</li>
	<li><b>Tier 2</b>, needs a person: crew stops for you before a plan or a push that touches one, for example <code>.env</code> files with secrets.</li></ul>
	<p>Only Tier 2 is set here, because it is the only tier crew acts on. Tier 0 and Tier 1 are notes in a repo's risk-map.yml for the people who review its pull requests.</p></div>`;

const LEGEND = `<dl class="options legend" id="rm-legend"><dt><span class="chip">Always</span></dt><dd>Needs a person in every folder, whatever else is set: crew's and the gate's own rules.</dd>
	<dt><span class="chip">Built-in</span></dt><dd>Crew's starting list. Used only in a folder with no risk-map.yml, when you set no path.</dd>
	<dt><span class="chip">risk-map.yml</span></dt><dd>From the repo's own file.</dd>
	<dt><span class="chip">All folders</span> <span class="chip">This folder</span></dt><dd>Paths you set here.</dd></dl>`;

/**
 * The section. `scope`: "" for all folders, or a folder. `riskMap`: what GET /api/settings answers for that scope.
 * Its own save button: a save of the models above never sends, and never clears, these paths.
 */
export function riskMapSection(settings, riskMap, scope, folders) {
	const own = ownGlobs(settings, scope);
	const builtin = [...riskMap.always, ...riskMap.defaults.filter((g) => !riskMap.always.includes(g))];
	const builtinUsed = riskMap.sources.some((s) => s.source === "defaults");
	return `<h2 id="s-risk-title">Files that need a person <span class="chip muted">Tier 2</span></h2>
		<p>Crew stops for you before a plan or a push that touches one of these files. A repo's risk-map.yml calls them Tier 2.</p>
		${TIERS}
		<fieldset class="choice"><legend>Applies to</legend>
			<label class="radio"><input type="radio" id="rm-scope-all" name="rm-scope-kind" value="all" ${scope ? "" : "checked"}> All folders</label>
			<label class="radio"><input type="radio" id="rm-scope-folder" name="rm-scope-kind" value="folder" ${scope ? "checked" : ""}> This folder</label></fieldset>
		<div class="row scope-row" ${scope ? "" : "hidden"}><select id="rm-scope" class="field grow" aria-label="Folder">${folders.map((f) => `<option value="${esc(f)}" ${f === scope ? "selected" : ""}>${esc(folderName(f))} (${esc(f)})</option>`).join("")}</select><button class="btn" type="button" data-pick-folder="risk">Choose folder</button></div>
		<p class="muted" id="rm-merge">The lists add up: a folder uses its repo's risk-map.yml, the paths for all folders and its own paths together. In a folder with no risk-map.yml, the paths you set replace the built-in list.</p>
		<h3>Paths that apply${scope ? " to this folder" : ""}</h3>
		${effectiveList(riskMap)}
		<p class="muted" id="rm-note">${scope ? "A risk-map.yml in the folder adds its own paths." : "A folder with a risk-map.yml adds its own paths."}</p>
		<p class="note warn" id="rm-gate"><b>Crew's checks use these paths; the permission gate does not.</b> The gate reads only the repo's risk-map.yml. A path you add here makes crew stop at the plan and before a push, but it does not stop a worker step from editing that file. To have the gate block it too, add it to the repo's risk-map.yml.</p>
		${LEGEND}
		<h3>The built-in list</h3>
		<p class="muted">${builtinUsed ? "In use here: nothing else is set." : "Not in use here. Crew uses it only in a folder with no risk-map.yml, when no path is set."} The Always paths apply everywhere.</p>
		<ul class="risk-list" aria-label="The built-in list">${builtin.map((g) => `<li><code>${esc(g)}</code>${riskMap.always.includes(g) ? ` <span class="chip">Always</span>` : ""}${reason(g)}</li>`).join("")}</ul>
		<h3>${scope ? "Your paths for this folder" : "Your paths for all folders"}</h3>
		<ul class="rm-rows" id="rm-rows" aria-label="Your paths">${own.map(pathRow).join("")}</ul>
		${own.length ? "" : `<p class="muted" id="rm-none">None yet.</p>`}
		<label for="rm-add">Add a path</label>
		<div class="row"><input id="rm-add" class="field grow mono" placeholder="src/payments/**" aria-describedby="rm-add-problem rm-add-help" autocapitalize="off" autocorrect="off" spellcheck="false"><button class="btn" type="button" data-rm-add>Add path</button></div>
		<p class="bad-text" id="rm-add-problem" aria-live="polite"></p>
		<p class="muted" id="rm-add-help">For example <code>src/payments/**</code> (a folder and everything in it), <code>**/*.sql</code> (every .sql file), <code>config/keys.json</code> (one file). <code>*</code> stays inside one folder, <code>**</code> crosses folders.</p>
		<p class="warn" id="rm-warn" ${riskMap.lowers ? "" : "hidden"}>These paths replace the built-in list here, because there is no risk-map.yml. Add the built-in paths too if you still want them.</p>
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
