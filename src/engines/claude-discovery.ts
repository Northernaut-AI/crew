import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { SKILL_PART } from "../run-options.ts";
import { describeSkill, pluginFolderName, skillNames } from "./claude-skills.ts";

/** A skill of yours that Claude Code has installed, found read-only (#346, ADR 0038). */
export interface FoundSkill {
	/** `user:<skill>` or `<plugin>:<skill>`, as `claude.skills` names it. */
	name: string;
	/** `user`, or the plugin's name. */
	source: string;
	description: string;
	/** The plugin's `installPath` (plugin skills only). */
	pluginDir?: string;
	/** Why this entry is listed and never added: an unsafe name, an unreadable `plugin.json`, a file too large. */
	problem?: string;
}

/** The most discovery reads of one file: a SKILL.md or installed_plugins.json over it is listed with a problem, unread. */
const MAX_READ_BYTES = 1_000_000;

const tooLarge = (file: string): boolean => statSync(file).size > MAX_READ_BYTES;

function skillsIn(dir: string, source: string, pluginDir?: string): FoundSkill[] {
	return skillNames(dir).map((skill) => {
		const name = `${source}:${skill}`;
		const entry = { name, source, ...(pluginDir !== undefined ? { pluginDir } : {}) };
		if (!SKILL_PART.test(skill)) return { ...entry, description: "", problem: `the folder name "${skill}" is not letters, digits, - and _ only` };
		const file = join(dir, skill, "SKILL.md");
		if (tooLarge(file)) return { ...entry, description: "", problem: "SKILL.md is over 1 MB, so crew did not read it" };
		return { ...entry, description: describeSkill(file) };
	});
}

/** The `installPath` of every plugin in `installed_plugins.json` (version 2), without repeats, each with its key's plugin name; or why the file is not that. */
function installPaths(file: string): { paths: string[]; names: Map<string, string> } | { problem: string } {
	try {
		if (tooLarge(file)) return { problem: "installed_plugins.json is over 1 MB, so crew did not read it" };
		const raw = JSON.parse(readFileSync(file, "utf8")) as { plugins?: Record<string, { installPath?: unknown }[]> };
		if (!raw || typeof raw.plugins !== "object" || raw.plugins === null || Array.isArray(raw.plugins)) return { problem: "installed_plugins.json has no plugins list in the version 2 shape" };
		const names = new Map<string, string>();
		for (const [key, entries] of Object.entries(raw.plugins)) {
			if (!Array.isArray(entries)) return { problem: `installed_plugins.json: "${key}" is not a list` };
			for (const e of entries) if (typeof e?.installPath === "string" && isAbsolute(e.installPath) && !names.has(e.installPath)) names.set(e.installPath, key.split("@")[0]);
		}
		return { paths: [...names.keys()], names };
	} catch (e) {
		return { problem: `installed_plugins.json cannot be read (${e instanceof Error ? e.message : String(e)})` };
	}
}

/**
 * Your own Claude Code skills: `~/.claude/skills/*` as `user:<skill>`, and the skills of each plugin `~/.claude/plugins/installed_plugins.json`
 * names, at the `installPath` it names (an older version folder beside it is not read). It reads only that file, each
 * `.claude-plugin/plugin.json` and each `skills/<skill>/SKILL.md`: never `settings.json`, `.credentials.json` or any other file in
 * `~/.claude`. It never throws; what it cannot read is an entry with a `problem`.
 */
export function discoverClaudeSkills(userHome: string): FoundSkill[] {
	const claude = join(userHome, ".claude");
	const found = skillsIn(join(claude, "skills"), "user");
	const listFile = join(claude, "plugins", "installed_plugins.json");
	if (!existsSync(listFile)) return found;
	const listed = installPaths(listFile);
	if ("problem" in listed) return [...found, { name: "plugins", source: "plugins", description: "", problem: listed.problem }];
	for (const dir of listed.paths) {
		let plugin: string;
		try {
			plugin = pluginFolderName(dir);
		} catch (e) {
			const key = listed.names.get(dir) ?? "plugin";
			found.push({ name: `${key}:*`, source: key, description: "", pluginDir: dir, problem: e instanceof Error ? e.message : String(e) });
			continue;
		}
		found.push(...skillsIn(join(dir, "skills"), plugin, dir));
	}
	return found;
}
