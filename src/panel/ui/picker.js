import { esc, folderCrumbs, folderName, matchFolders, recentFolders, tildePath, typedPath } from "/render.js";
import { $, api, pref, setPref, state } from "/core.js";

// ---- folder picker: its own dialog over the page, so the composer and the Options sheet keep what you typed ----
function deviceFolders() {
	try {
		const list = JSON.parse(pref("recentFolders") || "[]");
		return Array.isArray(list) ? list.filter((p) => typeof p === "string") : [];
	} catch {
		return [];
	}
}

function rememberFolder(path) {
	setPref("lastRepo", path);
	setPref("recentFolders", JSON.stringify(recentFolders([path], deviceFolders()).slice(0, 8)));
}

const FOLDER_ICON = `<svg class="fold-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`;
const KIND_TAG = { github: `<span class="chip good">GitHub</span>`, git: `<span class="chip">git</span>`, none: "" };

/** A repo is what you came for, so its row uses it at once; the arrow is there to look inside. Any other folder only opens. */
const folderRow = (e) => (e.kind === "none"
	? `<li class="fold-row"><button class="fold-main" data-browse="${esc(e.path)}">${FOLDER_ICON}<span class="fold-name">${esc(e.name)}</span><span class="fold-go" aria-hidden="true">›</span></button></li>`
	: `<li class="fold-row"><button class="fold-main" data-pick="${esc(e.path)}" aria-label="Use ${esc(e.name)}">${FOLDER_ICON}<span class="fold-name">${esc(e.name)}</span>${KIND_TAG[e.kind]}<span class="fold-use" aria-hidden="true">Use</span></button><button class="fold-open" data-browse="${esc(e.path)}" aria-label="Look inside ${esc(e.name)}" title="Look inside">›</button></li>`);

const recentRow = (p, root) => `<li class="fold-row"><button class="fold-main" data-pick="${esc(p)}"><span class="fold-name">${esc(folderName(p))}<span class="fold-path">${esc(tildePath(p, root))}</span></span></button></li>`;

let picker = null;

/** On a phone the focus would open the keyboard over the list you came to tap. */
const hasKeys = () => matchMedia("(hover: hover)").matches;

/** Draws the lists from what is loaded. Typing only calls this, so a filter needs no network. */
function paintPicker() {
	const list = $("#picker-list");
	if (!list || !picker.dir) return;
	const { dir, recent } = picker;
	const text = $("#picker-q").value.trim();
	const filter = typedPath(text, dir.root) ? "" : text;
	const recents = matchFolders(recent, filter);
	const entries = matchFolders(dir.entries, filter, (e) => e.name);
	$("#picker-crumbs").innerHTML = folderCrumbs(dir.path, dir.root).map((c, i, all) => (i === all.length - 1 ? `<span aria-current="location">${esc(c.name)}</span>` : `<button class="crumb" data-browse="${esc(c.path)}">${esc(c.name)}</button><span class="crumb-sep" aria-hidden="true">/</span>`)).join("");
	$("#picker-recent").hidden = !recents.length;
	$("#picker-recent-list").innerHTML = recents.map((p) => recentRow(p, dir.root)).join("");
	list.innerHTML = entries.map(folderRow).join("") || `<li class="muted fold-none">${filter ? `No folder here matches “${esc(filter)}”.` : "No folders here."}</li>`;
	$("#picker-more").hidden = !dir.more;
	const use = $("#picker-use");
	use.hidden = dir.kind === "none";
	use.dataset.pick = dir.path;
	use.textContent = `Use ${folderName(dir.path)}`;
}

async function browseFolders(path, keepError) {
	const asked = (picker.asked = (picker.asked ?? 0) + 1);
	try {
		const dir = await api(`/api/folders${path ? `?${new URLSearchParams({ path })}` : ""}`);
		// A slower answer to an older tap must not replace the folder you are in, nor reach a picker you closed.
		if (!$("#picker-q") || asked !== picker.asked) return;
		picker.dir = dir;
		$("#picker-q").value = "";
		$("#picker-error").textContent = "";
		paintPicker();
		// Side by side the folder list scrolls by itself. Stacked on a phone, the panes scroll, and the list must start in view.
		const section = $("#picker-list").closest("section");
		const panes = section.parentElement;
		section.scrollTop = 0;
		panes.scrollTop = Math.min(panes.scrollTop, section.offsetTop - panes.offsetTop);
		if (hasKeys()) $("#picker-q").focus();
	} catch (e) {
		if (!$("#picker-q") || asked !== picker.asked) return;
		if (!picker.dir && path && !keepError) return browseFolders(undefined, true);
		$("#picker-error").textContent = e.message;
	}
}

/** Enter takes the first match, or goes to a typed path, or uses the open repo. The arrows walk the rows. */
function pickerKey(ev) {
	const box = $("#picker-q");
	if (!box || !$("#picker-root dialog").contains(ev.target)) return;
	const rows = [box, ...document.querySelectorAll("#picker-root .fold-main")];
	const at = rows.indexOf(ev.target);
	if (at < 0) return;
	if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
		ev.preventDefault();
		rows[Math.min(rows.length - 1, Math.max(0, at + (ev.key === "ArrowDown" ? 1 : -1)))].focus();
		return;
	}
	if (ev.key !== "Enter" || ev.target !== box) return;
	ev.preventDefault();
	const text = box.value.trim();
	const path = typedPath(text, picker.dir?.root ?? "");
	if (path) return browseFolders(path);
	(text ? rows[1] : $("#picker-use:not([hidden])"))?.click();
}

/** The folder to open at: beside the one you use now, where the next repo most likely is. */
const startPath = (target) => {
	const current = target === "nj" ? $("#nj-repo")?.value.trim() : target === "settings" ? state.settingsScope : target === "risk" ? state.riskScope : state.boardRepo;
	const near = current || pref("lastRepo");
	return near ? near.slice(0, Math.max(near.search(/[\\/][^\\/]*[\\/]?$/), 1)) : undefined;
};

/** `target`: "nj" sets the composer's folder, "board" changes the Board's folder, "settings" the model scope of Settings, "risk" the scope of its Risk map. */
function openPicker(target) {
	state.pickFor = target;
	picker = { recent: recentFolders(deviceFolders(), state.config.repos), dir: null };
	const root = $("#picker-root");
	root.innerHTML = `<dialog class="sheet picker" data-picker-close aria-labelledby="picker-title"><div class="picker-body">
		<div class="picker-head">
			<h2 id="picker-title" tabindex="-1" ${hasKeys() ? "" : "autofocus"}>Choose folder</h2>
			<input id="picker-q" class="field" type="search" placeholder="Filter, or paste a path" aria-label="Filter folders, or paste a path" autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck="false">
			<p id="picker-error" class="bad-text" role="alert"></p>
		</div>
		<div class="picker-panes">
			<section id="picker-recent" aria-labelledby="picker-recent-title" hidden><h3 id="picker-recent-title">Recent</h3><ul id="picker-recent-list" class="fold-list"></ul></section>
			<section aria-label="Browse"><nav id="picker-crumbs" class="crumbs" aria-label="Open folder"></nav><ul id="picker-list" class="fold-list"><li class="muted fold-none">Loading…</li></ul>
			<p id="picker-more" class="muted fold-none" hidden>This folder has more folders than the list shows. Paste the path to reach them.</p></section>
		</div>
		<div class="picker-foot"><button class="btn" data-picker-close>Cancel</button><button id="picker-use" class="btn primary" hidden></button></div>
	</div></dialog>`;
	root.firstElementChild.showModal();
	return browseFolders(startPath(target));
}

function closePicker() {
	$("#picker-root dialog")?.close();
	$("#picker-root").innerHTML = "";
}

/** Returns true when the page under the picker must be drawn again. */
function usePickedFolder(path) {
	rememberFolder(path);
	const target = state.pickFor;
	closePicker();
	if (target === "nj") return true; // the composer draws its folder chip and field from the folder remembered just now
	if (target === "settings") {
		state.settingsScope = path;
		return true;
	}
	if (target === "risk") {
		state.riskScope = path;
		return true;
	}
	state.boardRepo = path;
	setPref("boardRepo", path);
	return true;
}

export { browseFolders, closePicker, openPicker, paintPicker, pickerKey, rememberFolder, usePickedFolder };
