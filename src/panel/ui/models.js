// Pure helpers for the rows of model and reasoning, shared by the browser UI and the tests. No DOM access here.
import { esc } from "./render.js";

/** Pi's reasoning levels: the `:level` at the end of a model name. */
export const REASONING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * What each role does, in one short line, and what to run it on. The suggestions are a judgement from the
 * role's job and its price against the default $5 cap: not benchmarked. The first one is the suggestion, others are for when it cannot run.
 */
export const ROLE_INFO = {
	planner: { does: "Reads the code and writes the plan.", suggest: [["Suggested", "anthropic/claude-opus-5-5:high"]] },
	worker: { does: "Writes the code. Runs again each review round.", suggest: [["Suggested", "anthropic/claude-sonnet-5-5:medium"]] },
	reviewer: { does: "Checks the work and gives the verdict.", suggest: [["Suggested", "radius/gpt-6.1-sol:high"], ["No Radius balance", "zai/glm-5.3:high"]] },
	reproducer: { does: "CI only. Writes a test that shows the bug.", suggest: [["Suggested", "anthropic/claude-sonnet-5-5:medium"]] },
	coach: { does: "crew improve only. Suggests skill edits.", suggest: [["Suggested", "anthropic/claude-opus-5-5:high"]] },
	triager: { does: "Checks New job for a duplicate issue or PR.", suggest: [["Suggested", "anthropic/claude-sonnet-5-5:low"]] },
};

export function splitModel(model) {
	const m = /^(.*):([a-z]+)$/.exec(model ?? "");
	return m && REASONING_LEVELS.includes(m[2]) ? { id: m[1], level: m[2] } : { id: model ?? "", level: "" };
}

export function joinModel(id, level) {
	const name = String(id ?? "").trim();
	return name && level ? `${name}:${level}` : name;
}

/** A role's setting as `{ model, fallback }`: the settings hold a name, or a name with a fallback (#117). */
const ownModel = (v) => (v && typeof v === "object" ? v : { model: v });

/**
 * `rows`: {role: {id, level, fbId, fbLevel}}. A blank row inherits. A level with no model is an error: crew cannot know the model it
 * belongs to, because a repo's `.crew.json` may choose it. So is a fallback with no model: a fallback belongs to its main model (#117).
 */
export function collectModels(rows) {
	const models = {};
	for (const [role, { id, level, fbId = "", fbLevel = "" }] of Object.entries(rows)) {
		if (level && !id.trim()) return { error: `Choose a model for the ${role}, to set its reasoning.` };
		if (fbLevel && !fbId.trim()) return { error: `Choose a fallback model for the ${role}, to set its reasoning.` };
		if (fbId.trim() && !id.trim()) return { error: `Choose a model for the ${role} first: a fallback belongs to its main model.` };
		if (id.trim()) models[role] = fbId.trim() ? { model: joinModel(id, level), fallback: joinModel(fbId, fbLevel) } : joinModel(id, level);
	}
	return { models };
}

function suggestion(prefix, role, [label, model], current) {
	const { id, level } = splitModel(model);
	const name = level ? `${id}, ${level}` : id;
	const shown = esc(name).replace("/", "/<wbr>"); // a narrow column breaks at the provider, not inside the model's name (M4)
	if (model === current) return `<p>${esc(label)}: ${shown}. In use.</p>`;
	return `<p>${esc(label)}: ${shown} <button type="button" class="link" data-use-model="${esc(model)}" data-use-field="${prefix}-${role}" aria-label="Use ${esc(name)} for ${esc(role)}">Use</button></p>`;
}

const levelOptions = (level, none) => `<option value="">${none}</option>${REASONING_LEVELS.map((l) => `<option value="${l}"${l === level ? " selected" : ""}>${l}</option>`).join("")}`;

/** The fallback fields of a row (#117), folded until one is set: ids `<prefix>-<role>fb-model` and `-level`, so a suggestion's Use button can fill them too. */
function fallbackFields(prefix, role, fallback) {
	const f = splitModel(fallback);
	const key = `${prefix}-${role}fb`;
	return `<details class="role-fb"${f.id ? " open" : ""}><summary id="${key}-help">Fallback, if this model cannot run</summary>
			<div class="role-fb-fields"><div><label for="${key}-model" class="col-label"><span class="sr">${esc(role)} </span>Fallback model</label>
			<input id="${key}-model" class="field" list="model-choices" value="${esc(f.id)}" placeholder="None" aria-describedby="${key}-help" autocapitalize="off" autocorrect="off" spellcheck="false"></div>
			<div><label for="${key}-level" class="col-label"><span class="sr">${esc(role)} </span>Fallback reasoning</label>
			<select id="${key}-level" class="field">${levelOptions(f.level, "Default")}</select></div></div></details>`;
}

/**
 * One row per role: what it does, a model field (with the shared `model-choices` list), a reasoning list and its suggestions. A blank
 * model shows what it inherits. `withFallback` (Settings): a second model and reasoning per role, for when the first cannot run (#117).
 */
export function modelRows(prefix, roles, values = {}, inherited = {}, info = {}, withFallback = false) {
	const rows = roles.map((role) => {
		const own = ownModel(values[role]);
		const { id, level } = splitModel(own.model);
		const { does, suggest = [] } = info[role] ?? {};
		return `<div class="model-row${withFallback ? " has-fb" : ""}">
			<div class="role-name"><b>${esc(role)}</b>${does ? `<p id="${prefix}-${role}-help">${esc(does)}</p>` : ""}</div>
			<div class="role-model"><label for="${prefix}-${role}-model" class="col-label"><span class="sr">${esc(role)} </span>Model</label>
			<input id="${prefix}-${role}-model" class="field" list="model-choices" value="${esc(id)}" placeholder="${esc(inherited[role] ?? "From settings")}"${does ? ` aria-describedby="${prefix}-${role}-help"` : ""} autocapitalize="off" autocorrect="off" spellcheck="false"></div>
			<div class="role-level"><label for="${prefix}-${role}-level" class="col-label"><span class="sr">${esc(role)} </span>Reasoning</label>
			<select id="${prefix}-${role}-level" class="field">${levelOptions(level, "Inherit")}</select></div>
			${withFallback ? fallbackFields(prefix, role, own.fallback) : ""}
			${suggest.length ? `<div class="role-suggest">${suggest.map((s) => suggestion(prefix, role, s, own.model)).join("")}</div>` : ""}
		</div>`;
	});
	return `<div class="model-head" aria-hidden="true"><span>Role</span><span>Model</span><span>Reasoning</span></div>${rows.join("")}`;
}

/** What is set at a scope: "" is global, anything else a folder, whose entry (`own`) the server matched (#82, GET /api/settings `modelsEntry`). */
export const scopeValues = (settings, scope, own) => (scope ? own?.models : settings.models) ?? {};

/** What a blank row at this scope gets, as far as the settings know: a repo's `.crew.json` can still choose first. */
export const inheritedModels = (defaults, settings, scope) => (scope ? { ...defaults, ...Object.fromEntries(Object.entries(settings.models ?? {}).map(([r, m]) => [r, ownModel(m).model])) } : { ...defaults });

/** Same text as fallbackNotes in src/flow-fallback.ts, which the browser cannot import; a test keeps them equal. */
export const fallbackNotes = (job) =>
	(job.steps ?? []).flatMap((s) => [
		...(s.fallbackFailed ?? []).map((f) => `${s.role} round ${s.round}: fallback ${f.model} failed too (${f.error})`),
		...(s.fallbackFrom ? [`${s.role} round ${s.round}: used fallback ${s.model} because ${s.fallbackFrom.model} could not run (${s.fallbackFrom.reason})`] : []),
	]);
