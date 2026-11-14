import { homedir } from "node:os";
import { dryRunAllowlist } from "../engines/claude-allowlist.ts";
import { discoverClaudeSkills, type FoundSkill } from "../engines/claude-discovery.ts";
import { pluginFolderName } from "../engines/claude-skills.ts";
import { type ClaudeSettings, readSettings, saveSettings } from "../settings.ts";

/** A skill discovery found, for the Settings section (#346, ADR 0038). `problem` is why it is refused: discovery's, or the dry run's. */
export interface SkillRow extends FoundSkill {
	added: boolean;
	status: "ok" | "refused";
	/** The plugin's `installPath`, when the saved path of the same plugin name is another folder: an update left the saved one behind. */
	newer?: string;
}

export interface AllowlistRow {
	name: string;
	status: "ok" | "refused" | "missing";
	problem?: string;
}

export interface SkillsSaved {
	saved: string[];
	skipped: { name: string; problem: string }[];
}

export type SkillsAnswer<T> = { status: number; body: T | { error: string } };

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The problem `dryRunAllowlist` finds in `claude`, or undefined when it passes. */
function problemOf(claude: ClaudeSettings, o: { home: string; userHome: string }): string | undefined {
	try {
		dryRunAllowlist(claude, o);
		return undefined;
	} catch (e) {
		return why(e);
	}
}

/** A saved plugin folder's name; undefined for one crew cannot name (it is then never taken for any plugin, and the dry run reports it). */
function pluginNameOf(dir: string): string | undefined {
	try {
		return pluginFolderName(dir);
	} catch {
		return undefined;
	}
}

/** `claude` with the skill (and its plugin folder) added; throws when the plugin name is already saved from another folder. */
function withSkill(claude: ClaudeSettings, found: FoundSkill): ClaudeSettings {
	const dirs = claude.pluginDirs ?? [];
	const addDir = found.pluginDir !== undefined && !dirs.includes(found.pluginDir);
	const saved = addDir ? dirs.find((d) => pluginNameOf(d) === found.source) : undefined;
	if (saved !== undefined) throw new Error(`a plugin named "${found.source}" is already saved from another folder (${saved}): press Update if this is its newer version, or remove its skills first`);
	return { ...claude, skills: [...(claude.skills ?? []), found.name], ...(addDir ? { pluginDirs: [...dirs, found.pluginDir as string] } : {}) };
}

/** Empty lists go; no keys left, no `claude` at all. */
function tidy(claude: ClaudeSettings): ClaudeSettings | undefined {
	const out: ClaudeSettings = {};
	for (const k of ["pluginDirs", "skillDirs", "skills"] as const) if (claude[k]?.length) out[k] = claude[k];
	return Object.keys(out).length ? out : undefined;
}

/**
 * What the Settings section shows (#346): every skill discovery found, with whether it is allowed and whether it would pass the checks
 * a step runs (`dryRunAllowlist`: the current allowlist plus that entry alone), and each name in the allowlist with its own status.
 * Reads `~/.claude` only through `discoverClaudeSkills`.
 */
export function claudeSkillsView(home: string, userHome: string = homedir()): { found: SkillRow[]; allowlist: AllowlistRow[] } {
	const claude = readSettings(home).claude ?? {};
	const o = { home, userHome };
	const names = claude.skills ?? [];
	const found = discoverClaudeSkills(userHome);
	const known = new Set(found.map((f) => f.name));
	const alone = new Map<string, string | undefined>(names.map((name) => [name, problemOf({ ...claude, skills: [name] }, o)]));
	const allowlist = names.map((name): AllowlistRow => {
		const problem = alone.get(name);
		if (problem === undefined) return { name, status: "ok" };
		return { name, status: known.has(name) ? "refused" : "missing", problem };
	});
	const savedPlugins = new Map<string, string>();
	for (const dir of claude.pluginDirs ?? []) {
		const name = pluginNameOf(dir);
		if (name !== undefined) savedPlugins.set(name, dir);
	}
	const rows = found.map((f): SkillRow => {
		const added = names.includes(f.name);
		let problem = f.problem;
		if (problem === undefined) {
			if (added) problem = alone.get(f.name);
			else {
				try {
					problem = problemOf(withSkill(claude, f), o);
				} catch (e) {
					problem = why(e);
				}
			}
		}
		const saved = f.pluginDir === undefined ? undefined : savedPlugins.get(f.source);
		return { ...f, added, status: problem === undefined ? "ok" : "refused", ...(problem !== undefined ? { problem } : {}), ...(saved !== undefined && saved !== f.pluginDir ? { newer: f.pluginDir } : {}) };
	});
	return { found: rows, allowlist };
}

/** GET /api/claude-skills, after the panel's token check. Undefined: another path. */
export function claudeSkillsApi(method: string | undefined, path: string, home: string, userHome: string = homedir()): SkillsAnswer<ReturnType<typeof claudeSkillsView>> | undefined {
	if (method !== "GET" || path !== "/api/claude-skills") return undefined;
	try {
		return { status: 200, body: claudeSkillsView(home, userHome) };
	} catch (e) {
		return { status: 500, body: { error: why(e) } };
	}
}

const KEYS = ["add", "remove", "update"] as const;
const MAX_NAMES = 500;

/** The three lists of a POST body, each of short strings, or why not. The browser sends names only, never a path. */
function parseBody(body: unknown): { add: string[]; remove: string[]; update: string[] } | string {
	if (!body || typeof body !== "object" || Array.isArray(body)) return "the body must be an object with add, remove or update";
	const obj = body as Record<string, unknown>;
	const unknown = Object.keys(obj).filter((k) => !(KEYS as readonly string[]).includes(k));
	if (unknown.length) return `unknown field: ${unknown.join(", ")} (this takes only add, remove and update: lists of skill names)`;
	const lists = { add: [] as string[], remove: [] as string[], update: [] as string[] };
	for (const k of KEYS) {
		const v = obj[k];
		if (v === undefined) continue;
		if (!Array.isArray(v) || v.length > MAX_NAMES || v.some((n) => typeof n !== "string" || !n || n.length > 200)) return `${k} must be a list of at most ${MAX_NAMES} names`;
		lists[k] = v as string[];
	}
	return lists;
}

/**
 * POST /api/claude-skills (#346, ADR 0038): the only write path for `claude.*`. The body names skills (`add`, `remove`) and plugins
 * (`update`), never a folder: each name is mapped to a folder from discovery, and a name discovery did not find is refused. Each added
 * entry goes through `dryRunAllowlist` on the whole next list and is skipped, with its reason, when it fails; the result goes through
 * it once more, so nothing is saved that would stop a Claude Code step. Nothing is saved on a refusal.
 */
export function saveClaudeSkills(home: string, body: unknown, userHome: string = homedir()): SkillsAnswer<SkillsSaved> {
	const parsed = parseBody(body);
	if (typeof parsed === "string") return { status: 400, body: { error: parsed } };
	try {
		const settings = readSettings(home);
		const o = { home, userHome };
		const found = discoverClaudeSkills(userHome);
		for (const name of parsed.add) {
			const f = found.find((x) => x.name === name);
			if (!f || f.problem) return { status: 400, body: { error: f?.problem ? `${name} cannot be added: ${f.problem}` : `${name} is not a skill crew found in your Claude Code folder` } };
		}
		let claude: ClaudeSettings = { ...settings.claude };
		for (const name of parsed.remove) {
			const rest = (claude.skills ?? []).filter((n) => n !== name);
			const plugin = name.split(":")[0];
			const stillUsed = rest.some((n) => n.split(":")[0] === plugin);
			claude = { ...claude, skills: rest, ...(plugin === "user" || stillUsed ? {} : { pluginDirs: (claude.pluginDirs ?? []).filter((d) => pluginNameOf(d) !== plugin) }) };
		}
		for (const plugin of parsed.update) {
			const dir = found.find((f) => f.source === plugin && f.pluginDir !== undefined)?.pluginDir;
			if (dir === undefined) return { status: 400, body: { error: `${plugin} is not a plugin crew found in your Claude Code folder` } };
			const dirs = claude.pluginDirs ?? [];
			if (!dirs.some((d) => pluginNameOf(d) === plugin)) return { status: 400, body: { error: `${plugin} is not in your allowlist: there is nothing to update` } };
			claude = { ...claude, pluginDirs: dirs.map((d) => (pluginNameOf(d) === plugin ? dir : d)) };
		}
		const saved: string[] = [];
		const skipped: SkillsSaved["skipped"] = [];
		for (const name of parsed.add) {
			if (claude.skills?.includes(name)) continue;
			const f = found.find((x) => x.name === name) as FoundSkill;
			try {
				const next = withSkill(claude, f);
				dryRunAllowlist(next, o);
				claude = next;
				saved.push(name);
			} catch (e) {
				skipped.push({ name, problem: why(e) });
			}
		}
		const next = tidy(claude);
		if (JSON.stringify(next) !== JSON.stringify(settings.claude)) {
			dryRunAllowlist(next, o);
			const { claude: _old, ...rest } = settings;
			saveSettings(home, next === undefined ? rest : { ...rest, claude: next });
		}
		return { status: 200, body: { saved, skipped } };
	} catch (e) {
		return { status: 400, body: { error: why(e) } };
	}
}
