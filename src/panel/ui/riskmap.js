// Pure helpers and markup for the Risk map section of Settings. No DOM access here: the tests import it.
import { esc, folderName } from "./render.js";

/** Where each glob comes from, in the words a person reads. */
export const SOURCE_LABELS = {
	always: "Always",
	"risk-map.yml": "risk-map.yml",
	folder: "This folder",
	global: "All folders",
	defaults: "Built-in",
};

/** The globs set at a scope: "" is global, anything else a folder. */
export const ownGlobs = (settings, scope) => (scope ? settings.repos?.[scope]?.tier2Paths : settings.tier2Paths) ?? [];

/** One glob per line, as typed. Blank lines go; crew checks the rest. */
export const parseGlobLines = (text) => String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/** The effective list: each glob with a badge for its source. */
export function effectiveList(riskMap) {
	return `<ul class="risk-list" aria-label="Tier 2 paths that apply">${riskMap.sources.map((s) => `<li><code>${esc(s.glob)}</code> <span class="chip">${esc(SOURCE_LABELS[s.source] ?? s.source)}</span></li>`).join("")}</ul>`;
}

/**
 * The Risk map section. `scope`: "" for all folders, or a folder. `riskMap`: what GET /api/settings answers for that scope.
 * Its own save button: a save of the models above never sends, and never clears, these paths.
 */
export function riskMapSection(settings, riskMap, scope, folders) {
	const own = ownGlobs(settings, scope);
	return `<h2>Risk map</h2>
		<p class="muted">Tier 2 paths are files a crew step may never change. Crew stops for a person when a plan, a push, a list run or a CI job touches one.</p>
		<label for="rm-scope">Applies to</label>
		<div class="row scope-row"><select id="rm-scope" class="field grow"><option value="">All folders</option>${folders.map((f) => `<option value="${esc(f)}" ${f === scope ? "selected" : ""}>${esc(folderName(f))} (${esc(f)})</option>`).join("")}</select><button class="btn" type="button" data-pick-folder="risk">Choose folder</button></div>
		<h3>Paths that apply${scope ? " to this folder" : ""}</h3>
		${effectiveList(riskMap)}
		<p class="muted" id="rm-note">${scope ? "A risk-map.yml in the folder adds its own paths." : "A folder with a risk-map.yml adds its own paths."} ${riskMap.sources.some((s) => s.source === "defaults") ? "Nothing is set, so the built-in list applies." : ""}</p>
		<h3>${scope ? "Paths for this folder" : "Paths for all folders"}</h3>
		<label for="rm-paths">One path pattern per line, like src/payments/** or **/*.sql</label>
		<textarea id="rm-paths" class="field" rows="5" aria-describedby="rm-warn rm-gate" autocapitalize="off" autocorrect="off" spellcheck="false">${esc(own.join("\n"))}</textarea>
		<p class="warn" id="rm-warn" ${riskMap.lowers ? "" : "hidden"}>These paths replace the built-in list here, because there is no risk-map.yml. Add the built-in paths too if you still want them.</p>
		<p class="muted" id="rm-gate">Only crew's own checks use these paths. The permission gate reads the repo's risk-map.yml alone, so it does not stop a worker from changing them.</p>
		<details class="more"><summary>The built-in list</summary><p class="muted">Used when a folder has no risk-map.yml and no path is set: <code>${esc([...riskMap.always, ...riskMap.defaults.filter((g) => !riskMap.always.includes(g))].join("  "))}</code></p></details>
		<p id="rm-error" class="bad-text" role="alert"></p>
		<button class="btn primary" data-save-riskmap>Save paths</button>`;
}
