// Pure markup and decisions for the "House rules" section of Settings (#272, ADR 0030). No DOM access here: the tests import it.
import { esc } from "./render.js";

/** "412 of 8000 characters", and whether the text is over the limit. */
export const countLine = (length, limit) => ({ text: `${length} of ${limit} characters`, over: length > limit });

/** The words under a part of the effective view: its source and its size. */
const sizeOf = (n) => `${n} character${n === 1 ? "" : "s"}`;

/** One part of the effective view: a title, where it comes from, how big it is, and its text as escaped text in a `<pre>`, never as HTML or Markdown. */
const part = (n, title, source, size, body) => `<li class="rules-part"><b>${n}. ${esc(title)}</b> <span class="chip">${esc(source)}</span> <span class="muted">${esc(size)}</span>${body}</li>`;

/**
 * The collapsible "Rules this folder's job will use": the order note, the user's rules (the folder's own or the global ones, labelled),
 * then the repo's AGENTS.md. `data`: GET /api/house-rules for the folder on screen. The repo's text is untrusted: only `esc` and `<pre>`.
 * @param {{ order: string, effective: { source: string, text: string }, agents: null | { unknown?: boolean, absent?: boolean, problem?: string, source?: string, text?: string, size?: number } }} data
 */
export function effectiveRulesView(data, scope) {
	const own = data.effective;
	const rules = own.text
		? part(2, "Your house rules", own.source === "this folder" ? "this folder's own rules" : "all folders", sizeOf(own.text.length), `<pre id="hr-view-rules">${esc(own.text)}</pre>`)
		: part(2, "Your house rules", own.source === "this folder" ? "this folder's own rules" : "none set", sizeOf(0), `<p class="muted">${own.source === "this folder" ? "This folder's rules are empty, so jobs here get no house rules." : "Jobs get no house rules."}</p>`);
	const a = data.agents;
	let agents;
	if (!scope || a === null) agents = part(3, "The repo's AGENTS.md", "no folder chosen", sizeOf(0), `<p class="muted">Choose a folder under Applies to to see its AGENTS.md.</p>`);
	else if (a.unknown) agents = part(3, "The repo's AGENTS.md", "unknown folder", sizeOf(0), `<p class="muted">Crew shows AGENTS.md only for a folder it has a job or settings for. Save a rule for this folder, or run a job in it.</p>`);
	else if (a.absent) agents = part(3, "The repo's AGENTS.md", a.source, sizeOf(0), `<p class="muted">This folder has no AGENTS.md.</p>`);
	else if (a.problem) agents = part(3, "The repo's AGENTS.md", a.source, "not shown", `<p class="bad-text">${esc(a.problem)}</p>`);
	else agents = part(3, "The repo's AGENTS.md", a.source, sizeOf(a.size), `<pre id="hr-view-agents">${esc(a.text)}</pre>`);
	return `<details class="more" id="hr-effective"><summary>${scope ? "Rules this folder's job will use" : "Rules a job in every folder will use"}</summary>
		<p class="muted">What is saved now, in the order crew gives it. If two rules conflict, the one higher in this list wins.</p>
		<ol class="rules-parts">${part(1, "Crew's order and gate", "crew", sizeOf(data.order.length), `<p id="hr-view-order">${esc(data.order)}</p>`)}${rules}${agents}</ol></details>`;
}

/**
 * The section. `scope`: "" for all folders, or a folder (Settings' Applies to). `data`: GET /api/house-rules for that scope.
 * Its own save buttons, like the Tier 2 paths: Save changes never sends these rules.
 */
export function houseRulesSection(data, scope) {
	const text = scope ? data.effective.text : data.global;
	const count = countLine(text.length, data.limit);
	const inherited = scope && data.override === null;
	return `<h3 id="s-house-rules-title">House rules</h3>
		<p class="muted">Your own rules. Crew adds them to every step, after the repo's AGENTS.md. A folder can have its own set, which replaces this one there.</p>
		<p class="note warn" id="hr-secret">This text goes to the model provider with every step, as AGENTS.md does. Put no API key, token or password in it.</p>
		<label for="hr-text">${scope ? "Rules for this folder only" : "Rules for all folders"}</label>
		<textarea id="hr-text" class="field mono" rows="10" aria-describedby="hr-count hr-help" autocapitalize="off" spellcheck="false" data-limit="${data.limit}">${esc(text)}</textarea>
		<p id="hr-count" class="${count.over ? "bad-text" : "muted"}" aria-live="polite">${count.text}</p>
		<p class="muted" id="hr-help">${scope ? (inherited ? "This folder uses the rules for all folders. Save here to give it its own set. " : "This folder has its own set. ") + "Save an empty box to turn the rules off for this folder." : "Save an empty box to remove the rules."}</p>
		<div class="row"><button class="btn" type="button" data-hr-import>Import CLAUDE.md</button></div>
		<p class="muted">Copies the text of ~/.claude/CLAUDE.md into the box once. Review and trim it, then save. Crew reads that file only when you tap this button, and saves nothing until you do.</p>
		<p id="hr-error" class="bad-text" role="alert"></p>
		<div class="row"><button class="btn primary" type="button" data-hr-save>${scope ? "Save for this folder only" : "Save for all folders"}</button>${scope && !inherited ? `<button class="btn" type="button" data-hr-remove>Remove the override</button>` : ""}</div>
		${effectiveRulesView(data, scope)}`;
}

/** What Save sends for the scope on screen, or why it must wait. A text over the limit never goes. */
export function rulesToSave(text, scope, limit) {
	if (text.length > limit) return { problem: `The text is ${text.length} characters; the limit is ${limit}. Shorten it by ${text.length - limit} and save again.` };
	return { body: { houseRules: text, ...(scope ? { repo: scope } : {}) } };
}

/** What Remove the override sends: the folder's own set goes, and the global rules apply again. */
export const overrideRemoval = (scope) => ({ houseRules: null, repo: scope });

/** The Settings list row's value for this section. */
export const rulesRowValue = (data, scope) => (scope ? (data.override === null ? (data.global.trim() ? "This folder uses the rules for all folders" : "No rules") : data.override.trim() ? `This folder's own rules, ${data.override.trim().length} characters` : "Off for this folder") : data.global.trim() ? `${data.global.trim().length} characters, all folders` : "No rules");
