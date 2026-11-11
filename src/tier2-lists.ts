/**
 * Crew's built-in Tier 2 lists, what `tier2Exclude` may take out of them (#143), and the checks of a Tier 2 glob list (moved from
 * src/settings.ts for its file limit). Its own module, so the settings check and crew's Tier 2 checks (src/ci-checks.ts) read one copy.
 */

/**
 * Used when a repo has no risk-map.yml; same defaults and always-Tier-2 files as the northernaut-pi permission gate (#144), so crew
 * checks every path the gate refuses. A settings list adds to them, as the gate adds CREW_TIER2_GLOBS (#153, ADR 0013).
 * `tests/ci.test.ts` fails when these differ from the gate's copy in tests/fixtures/gate-rules.ts, apart from what the pinned gate does not have yet
 * (`tests/helpers/ahead-of-pin.ts`: a `.gitattributes` in any folder, which northernaut-pi phase 0b added: git runs the programs it names).
 */
export const DEFAULT_TIER2: readonly string[] = ["risk-map.yml", ".env*", "**/.env*", ".pi/**", ".github/**", "package.json", "**/package.json", ".npmrc", "**/.npmrc", "**/.gitattributes", "migrations/**", "supabase/migrations/**", "**/auth/**", "**/payments/**", "**/billing/**", "**/product-pack.yml"];
/** The gate's own rules, and product-pack.yml, whose `commands` become the CI allowlist. The gate never removes these (northernaut-pi ADR 0004). */
export const ALWAYS_TIER2: readonly string[] = ["risk-map.yml", ".pi/**", "**/product-pack.yml"];
/**
 * Crew's own always-Tier-2 files (#193), for every engine, whatever risk-map.yml says: Claude Code's project settings (hooks), agents,
 * commands and skills, its MCP servers and its memory file run or steer code on the machine of whoever opens the repo in Claude Code,
 * and a pushed PR carries them. Crew adds them to the gate's list in CREW_TIER2_GLOBS; northernaut-pi does not list them itself yet.
 */
export const CREW_ALWAYS_TIER2: readonly string[] = [".claude/**", "**/.claude/**", ".mcp.json", "**/.mcp.json", "CLAUDE.md", "**/CLAUDE.md", "CLAUDE.local.md", "**/CLAUDE.local.md"];

/** The built-in list less the entries `exclude` names exactly: what the gate uses with no risk-map.yml and CREW_TIER2_EXCLUDE. Never less than ALWAYS_TIER2. */
export const builtinTier2 = (exclude: readonly string[] = []): string[] => DEFAULT_TIER2.filter((g) => ALWAYS_TIER2.includes(g) || !exclude.includes(g));

/**
 * Why `entry` cannot be in `tier2Exclude`, or undefined. Only an exact entry of the built-in list, never one of the gate's own
 * rules: the gate ignores anything else, so crew would check less than the gate.
 */
export function excludeProblem(entry: string): string | undefined {
	const shown = JSON.stringify(entry.slice(0, 40));
	if (ALWAYS_TIER2.includes(entry)) return `${shown} is one of the permission gate's own rules and can never be removed`;
	if (!DEFAULT_TIER2.includes(entry)) return `${shown} is not an entry of the built-in list; tier2Exclude removes only these, as written: ${DEFAULT_TIER2.filter((g) => !ALWAYS_TIER2.includes(g)).join(", ")}`;
	return undefined;
}

/**
 * Entries that only free a file together: the double-star form also matches no folder, so it still protects the root file, while
 * alone it frees every nested one (#143). The panel shows them as one row (src/panel/ui/riskmap.js BUILTIN_PAIRS, kept equal by a test).
 */
export const TIER2_PAIRS: readonly (readonly string[])[] = [[".env*", "**/.env*"], ["package.json", "**/package.json"], [".npmrc", "**/.npmrc"]];

/** Why the excludes that apply together (`exclude`: the global list, or it with a folder's) hold half a pair, or undefined. */
export function pairProblem(exclude: readonly string[]): string | undefined {
	const half = TIER2_PAIRS.find((p) => p.some((g) => exclude.includes(g)) && !p.every((g) => exclude.includes(g)));
	return half && `list both ${half.join(" and ")}, or neither: one alone frees only some of those files, which is easy to miss`;
}

/** The entries of a folder's `list` that are half a pair once the global list and `list` apply together: what a put back of the global entries leaves behind (#167). */
export function orphanHalves(global: readonly string[], list: readonly string[]): string[] {
	const all = [...global, ...list];
	return TIER2_PAIRS.filter((p) => p.some((g) => all.includes(g)) && !p.every((g) => all.includes(g))).flat().filter((g) => list.includes(g));
}

/** `repos` with the half a pair that `global` no longer completes taken out of each folder's `tier2Exclude`; an entry left with nothing goes (#167). */
export function dropOrphans<T extends { tier2Exclude?: string[] }>(repos: Record<string, T>, global: readonly string[]): Record<string, T> {
	const kept: Record<string, T> = {};
	for (const [folder, entry] of Object.entries(repos)) {
		const list = entry.tier2Exclude ?? [];
		const orphans = orphanHalves(global, list);
		const own = { ...entry };
		if (orphans.length) {
			const left = list.filter((g) => !orphans.includes(g));
			if (left.length) own.tier2Exclude = left;
			else delete own.tier2Exclude;
		}
		if (!orphans.length || Object.keys(own).length) kept[folder] = own;
	}
	return kept;
}

/** A `tier2Exclude` list, checked. `exact`: the file's own list must be trimmed and listed once (a save trims and drops repeats instead). */
export function cleanExclude(v: unknown, where: string, exact: boolean): string[] {
	if (!Array.isArray(v)) throw new Error(`${where} must be a list of built-in Tier 2 entries`);
	const out: string[] = [];
	for (const raw of v) {
		if (typeof raw !== "string") throw new Error(`${where}: each entry must be a string`);
		const entry = raw.trim();
		const problem = excludeProblem(entry);
		if (problem) throw new Error(`${where}: ${problem}`);
		if (exact && (entry !== raw || out.includes(entry))) throw new Error(`${where}: entries must be trimmed and listed once`);
		if (!out.includes(entry)) out.push(entry);
	}
	return out;
}

export const MAX_TIER2_GLOBS = 100;
/**
 * `globs` without each `X` whose `**\/X` is also there: the gate reads `**\/` as zero or more whole folders, so `**\/X` already matches `X`.
 * What crew sends the gate (CREW_TIER2_GLOBS) and what the settings' share counts, so a new built-in entry never shrinks an owner's cap.
 */
export const dropCovered = (globs: readonly string[]): string[] => globs.filter((g) => !globs.includes(`**/${g}`));
/**
 * The settings' share of the gate's MAX_TIER2_GLOBS: a job with no risk-map.yml sends the gate the built-in list (the gate's always list in
 * it) and crew's always list (#193) in CREW_TIER2_GLOBS too, so with the most the settings take it still fits.
 */
export const MAX_SETTINGS_TIER2_GLOBS = MAX_TIER2_GLOBS - dropCovered([...new Set([...DEFAULT_TIER2, ...CREW_ALWAYS_TIER2])]).length;
export const MAX_GLOB_LENGTH = 200;

/**
 * Why one Tier 2 glob, as typed, cannot be saved, or undefined when it can (trimmed, it is saved as is). A glob that could never
 * match a repo path (absolute, negated, with `..`) is refused: it would look like it worked. The panel asks this for each row
 * as you type (POST /api/globs), so the rule lives here only (#149).
 */
export function globProblem(raw: string): string | undefined {
	const glob = raw.trim();
	const shown = JSON.stringify(raw.slice(0, 40));
	if (!glob) return "a glob cannot be empty";
	if (glob.length > MAX_GLOB_LENGTH) return `a glob is at most ${MAX_GLOB_LENGTH} characters`;
	if (/[\u0000-\u001f\u007f]/.test(glob)) return `${shown} has a control character`;
	if (glob.startsWith("/") || glob.startsWith("!")) return `${shown} must not start with / or !, it would never match a repo path`;
	if (glob.split(/[\\/]/).includes("..")) return `${shown} must not have a .. segment, it would never match a repo path`;
	return undefined;
}

/** A Tier 2 glob list, trimmed and without repeats, each glob checked by `globProblem`. */
export function cleanGlobs(v: unknown, where: string): string[] {
	if (!Array.isArray(v)) throw new Error(`${where} must be a list of globs`);
	if (v.length > MAX_SETTINGS_TIER2_GLOBS) throw new Error(`${where}: at most ${MAX_SETTINGS_TIER2_GLOBS} globs (the gate takes ${MAX_TIER2_GLOBS}, and ${MAX_TIER2_GLOBS - MAX_SETTINGS_TIER2_GLOBS} go to the built-in and always-Tier-2 files): remove ${v.length - MAX_SETTINGS_TIER2_GLOBS}`);
	const out: string[] = [];
	for (const raw of v) {
		if (typeof raw !== "string") throw new Error(`${where}: each glob must be a string`);
		const problem = globProblem(raw);
		if (problem) throw new Error(`${where}: ${problem}`);
		if (!out.includes(raw.trim())) out.push(raw.trim());
	}
	return out;
}

/** The file's own lists are checked as they stand: a hand-edited glob with spaces around it is an error, not a silent fix. */
export function checkGlobs(v: unknown, where: string): void {
	const clean = cleanGlobs(v, where);
	if ((v as string[]).some((g, i) => g !== clean[i])) throw new Error(`${where}: globs must be trimmed and listed once`);
}
