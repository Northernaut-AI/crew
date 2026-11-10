/**
 * The user's house rules (#272, ADR 0030): one text for all folders and one per folder, from `settings.json` only (never `.crew.json`,
 * which a worker can write). The rules are prompt text: they go after the repo's AGENTS.md and cannot widen the gate.
 */

/** The most characters of one set of rules: the text enters every step, so it costs tokens each time. */
export const MAX_HOUSE_RULES = 8000;

/** The one sentence that orders the rules. Crew does not look for contradictions: the model follows this order. */
export const ORDER_SENTENCE = "If two rules conflict, follow the one that comes first in this order: crew's gate and Tier 2 rules, then the repo's AGENTS.md, then the user's house rules.";

/** The rules as saved, or a refusal that says what to do. `where` names the setting in the message. */
export function checkHouseRules(v: unknown, where = "houseRules"): string {
	if (typeof v !== "string") throw new Error(`${where} must be text`);
	if (v.length > MAX_HOUSE_RULES) throw new Error(`${where} is ${v.length} characters; the limit is ${MAX_HOUSE_RULES}. Every step carries this text, so shorten it by ${v.length - MAX_HOUSE_RULES} characters or more.`);
	return v;
}

/** A folder's own rules (even an empty text, which means none) replace the global ones. Undefined override: the global text. */
export const resolveHouseRules = (global: string | undefined, override: string | undefined): string => (override ?? global ?? "").trim();

/** The block a step gets, or undefined with no rules. Same text for every engine. */
export const houseRulesBlock = (text: string | undefined): string | undefined => (text?.trim() ? `## House rules (the user's own, set in crew)\n${ORDER_SENTENCE}\n\n${text.trim()}` : undefined);

/**
 * One scope's new value from a panel save. Global: an empty text removes the key. A folder: an empty text is kept, as "no user rules
 * here"; `null` removes the folder's override, so the global text applies again. Undefined: no change.
 */
export function applyHouseRules(target: { houseRules?: string }, value: unknown, folder: boolean): void {
	if (value === undefined) return;
	if (value === null) {
		delete target.houseRules;
		return;
	}
	const text = checkHouseRules(value).trim();
	if (text || folder) target.houseRules = text;
	else delete target.houseRules;
}
