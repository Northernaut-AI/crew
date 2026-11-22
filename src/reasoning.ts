/**
 * Pi's reasoning levels and the `:level` at the end of a model entry (#416). The one list for src/: `sameModel`, `higherLevel` and the
 * picker's cost order and ladder read it here. The panel's browser code keeps its own copy (`REASONING_LEVELS` and `splitModel` in
 * src/panel/ui/models.js); tests/reasoning.test.ts keeps the two equal.
 */

/** The reasoning levels, cheapest first. */
export const REASONING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

const isLevel = (s: string): s is ReasoningLevel => (REASONING_LEVELS as readonly string[]).includes(s);

/** A model entry as its name and its level: `x/y:high` is `{ id: "x/y", level: "high" }`. A tail that is not a level stays in the name (`x/y:free`), with level "". */
export function splitModel(model: string): { id: string; level: ReasoningLevel | "" } {
	const at = model.lastIndexOf(":");
	const tail = at < 0 ? "" : model.slice(at + 1);
	return isLevel(tail) ? { id: model.slice(0, at), level: tail } : { id: model, level: "" };
}

/** An entry's place in `REASONING_LEVELS`; undefined for an entry with no level. */
export const levelOf = (entry: string): number | undefined => {
	const { level } = splitModel(entry);
	return level ? REASONING_LEVELS.indexOf(level) : undefined;
};
