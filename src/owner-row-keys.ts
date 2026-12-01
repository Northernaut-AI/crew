/**
 * The owner's command rows in settings (ADR 0008 decision 4, ADR 0029): `commandRows` (block and ask), `outsideRows` and `turnedOff`, in `settings.json`
 * and in a folder's entry under `repos`. This file only keeps their shape (a hand-edited file is an error, never fixed in silence); the limits that
 * the gate also checks (id pattern, 60 rows, `cmd` without shell operators, `*` only last) are checked by the gate's own parser (src/owner-rows.ts), so
 * crew and the gate never disagree.
 */

export interface CommandRow {
	id: string;
	do: "block" | "ask";
	cmd: string;
	note?: string;
}

export interface OutsideRow {
	id: string;
	path: string;
	do: "allow" | "ask" | "block";
	note?: string;
}

/**
 * Built-in rows that delete a folder or untracked files: crew keeps them on. `danger:git-clean` is one (#313): `git clean -f` without `-d` or `-x` removes an
 * untracked Tier 2 file, and the gate's folder-writer check (northernaut-pi #103) does not read that form, so only this row refuses it.
 * `danger:git-rm` (northernaut-pi #112) deletes tracked folders from disk, as `rm -r` does.
 */
export const FOLDER_DELETERS: readonly string[] = ["danger:rm-rf", "danger:git-rm", "danger:find-delete", "danger:xargs-rm", "danger:rmdir-s", "danger:remove-item", "danger:git-clean"];
export const DELETER_LOCK = "it deletes folders or untracked files: crew keeps it on, it cannot be turned off";
export const deleterProblem = (id: string): string | undefined => (FOLDER_DELETERS.includes(id) ? `${JSON.stringify(id)}: ${DELETER_LOCK}` : undefined);

/** The ids crew itself gives to the rows it builds from `allowedCommands` and `askOnly`: an owner's row may not use them. */
export const RESERVED_PREFIX = "crew.";

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A row's own shape: the keys, and a string for each. Returns the problem, or undefined. */
function rowProblem(row: unknown, keys: readonly string[], kinds: readonly string[]): string | undefined {
	if (!isObject(row)) return "each row must be an object";
	const odd = Object.keys(row).find((k) => !keys.includes(k));
	if (odd) return `a row has an unknown field ${JSON.stringify(odd.slice(0, 40))}`;
	for (const k of keys.filter((n) => n !== "note")) if (typeof row[k] !== "string") return `a row needs a text ${k}`;
	if (row.note !== undefined && typeof row.note !== "string") return "a row's note must be text";
	if (!kinds.includes(row.do as string)) return `a row's do must be ${kinds.join(", ")}`;
	return String(row.id).startsWith(RESERVED_PREFIX) ? `row id ${JSON.stringify(String(row.id).slice(0, 40))}: ids starting with ${RESERVED_PREFIX} are crew's own` : undefined;
}

const SHAPES = { commandRows: [["id", "do", "cmd", "note"], ["block", "ask"]], outsideRows: [["id", "do", "path", "note"], ["allow", "ask", "block"]] } as const;

/** The three keys of one settings object (the file's global part, or a folder's entry): a bad shape is an error. */
export function checkRowKeys(v: Record<string, unknown>, where: string): void {
	for (const key of ["commandRows", "outsideRows"] as const) {
		if (v[key] === undefined) continue;
		if (!Array.isArray(v[key])) throw new Error(`${where}${key} must be a list of rows`);
		for (const row of v[key]) {
			const problem = rowProblem(row, SHAPES[key][0], SHAPES[key][1]);
			if (problem) throw new Error(`${where}${key}: ${problem}`);
		}
	}
	if (v.turnedOff === undefined) return;
	if (!Array.isArray(v.turnedOff) || v.turnedOff.some((e) => typeof e !== "string")) throw new Error(`${where}turnedOff must be a list of row ids`);
	const hit = v.turnedOff.map((id) => deleterProblem(id as string)).find(Boolean);
	if (hit) throw new Error(`${where}turnedOff: ${hit}`);
}

/** A panel save: each key sent replaces the old value, empty clears it (as for `allowedCommands`). Whole rows come from the form; the gate's parser checks them (src/owner-rows.ts). */
export function applyRowKeys(next: Record<string, unknown>, update: Record<string, unknown>): void {
	const sent = { commandRows: update.commandRows, outsideRows: update.outsideRows, turnedOff: update.turnedOff };
	checkRowKeys(sent, "");
	for (const [key, value] of Object.entries(sent)) {
		if (value === undefined) continue;
		if ((value as unknown[]).length) next[key] = value;
		else delete next[key];
	}
}

/** Both scopes' rows: a folder's row with the same id replaces the global one. */
export const mergeRows = <T extends { id: string }>(global: T[] = [], folder: T[] = []): T[] => [...new Map([...global, ...folder].map((r) => [r.id, r])).values()];
