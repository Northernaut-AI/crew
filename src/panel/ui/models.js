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
};

export function splitModel(model) {
	const m = /^(.*):([a-z]+)$/.exec(model ?? "");
	return m && REASONING_LEVELS.includes(m[2]) ? { id: m[1], level: m[2] } : { id: model ?? "", level: "" };
}

export function joinModel(id, level) {
	const name = String(id ?? "").trim();
	return name && level ? `${name}:${level}` : name;
}

/** `rows`: {role: {id, level}}. A blank row inherits. A level with no model is an error: crew cannot know the model it belongs to, because a repo's `.crew.json` may choose it. */
export function collectModels(rows) {
	const models = {};
	for (const [role, { id, level }] of Object.entries(rows)) {
		if (level && !id.trim()) return { error: `Choose a model for the ${role}, to set its reasoning.` };
		if (id.trim()) models[role] = joinModel(id, level);
	}
	return { models };
}

function suggestion(prefix, role, [label, model], current) {
	const { id, level } = splitModel(model);
	const name = level ? `${id}, ${level}` : id;
	if (model === current) return `<p>${esc(label)}: ${esc(name)}. In use.</p>`;
	return `<p>${esc(label)}: ${esc(name)} <button type="button" class="link" data-use-model="${esc(model)}" data-use-field="${prefix}-${role}" aria-label="Use ${esc(name)} for ${esc(role)}">Use</button></p>`;
}

/** One row per role: what it does, a model field (with the shared `model-choices` list), a reasoning list and its suggestions. A blank model shows what it inherits. */
export function modelRows(prefix, roles, values = {}, inherited = {}, info = {}) {
	const rows = roles.map((role) => {
		const { id, level } = splitModel(values[role]);
		const { does, suggest = [] } = info[role] ?? {};
		return `<div class="model-row">
			<div class="role-name"><b>${esc(role)}</b>${does ? `<p id="${prefix}-${role}-help">${esc(does)}</p>` : ""}</div>
			<div class="role-model"><label for="${prefix}-${role}-model" class="col-label"><span class="sr">${esc(role)} </span>Model</label>
			<input id="${prefix}-${role}-model" class="field" list="model-choices" value="${esc(id)}" placeholder="${esc(inherited[role] ?? "From settings")}"${does ? ` aria-describedby="${prefix}-${role}-help"` : ""} autocapitalize="off" autocorrect="off" spellcheck="false"></div>
			<div class="role-level"><label for="${prefix}-${role}-level" class="col-label"><span class="sr">${esc(role)} </span>Reasoning</label>
			<select id="${prefix}-${role}-level" class="field"><option value="">Inherit</option>${REASONING_LEVELS.map((l) => `<option value="${l}"${l === level ? " selected" : ""}>${l}</option>`).join("")}</select></div>
			${suggest.length ? `<div class="role-suggest">${suggest.map((s) => suggestion(prefix, role, s, values[role])).join("")}</div>` : ""}
		</div>`;
	});
	return `<div class="model-head" aria-hidden="true"><span>Role</span><span>Model</span><span>Reasoning</span></div>${rows.join("")}`;
}

/** What is set at a scope: "" is global, anything else a folder. */
export const scopeValues = (settings, scope) => (scope ? settings.repos?.[scope]?.models : settings.models) ?? {};

/** What a blank row at this scope gets, as far as the settings know: a repo's `.crew.json` can still choose first. */
export const inheritedModels = (defaults, settings, scope) => (scope ? { ...defaults, ...settings.models } : { ...defaults });
