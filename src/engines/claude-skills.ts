import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { SAFE_PATH } from "../config.ts";
import { isLocalPath } from "../run-options.ts";

/** The skills of a plugin or skills source folder: each `<name>/SKILL.md`, but `release` (it tags and publishes). */
export const skillNames = (dir: string): string[] =>
	existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== "release" && existsSync(join(dir, d.name, "SKILL.md"))).map((d) => d.name) : [];

/** A skill's `description:` from its front matter. */
export const describeSkill = (file: string): string => readFileSync(file, "utf8").match(/^---\r?\n[\s\S]*?^description:\s*(.+)$/m)?.[1].trim() ?? "";

/** `child` is `parent` or inside it; path.relative compares as the platform does (on Windows in any case). */
const isUnder = (child: string, parent: string) => {
	const rel = relative(parent, child);
	return rel === "" || !(rel === ".." || /^\.\.[\\/]/.test(rel) || isAbsolute(rel));
};

/** Claude Code 2.1.319's own rule for a SKILL.md's front matter, after it strips a BOM: it does not normalise CRLF. */
const CLAUDE_FRONT_MATTER = /^---\s*\n([\s\S]*?)---/;

/**
 * A SKILL.md's front matter as Claude Code finds it, or undefined when it finds none. Crew reads it a second way too, line by line (a
 * `---` line, with spaces or tabs after it, then the next one); when the two do not find the same block, crew cannot know what Claude
 * Code applies, so it throws. It throws also for a front matter that opens and never closes.
 */
function frontMatter(file: string): string | undefined {
	const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
	const theirs = CLAUDE_FRONT_MATTER.exec(text)?.[1];
	const lines = text.split(/\r?\n/);
	const fence = (l: string) => /^---[ \t]*$/.test(l);
	const end = fence(lines[0]) ? lines.findIndex((l, i) => i > 0 && fence(l)) : -1;
	if (fence(lines[0]) && end < 0) throw new Error(`the skill ${file} opens its front matter with --- and never closes it; refusing the step`);
	const ours = end > 0 ? lines.slice(1, end).join("\n") : undefined;
	if (theirs?.replace(/\r/g, "").replace(/\n$/, "") !== ours) throw new Error(`crew cannot tell where the front matter of the skill ${file} ends (it reads it otherwise than Claude Code does); refusing the step`);
	return theirs;
}

/**
 * The YAML syntax in a front matter that crew does not read line by line, or undefined: an escape (`\`), a flow mapping or sequence
 * (`{` or `[` starting a key or a value), an explicit key (`? `), a tag (`!`), an anchor or alias (`&x`, `*x`), a merge key (`<<`), or a
 * document marker. Any of these could build a `hooks` key the text check does not see.
 */
export function unreadYaml(block: string): string | undefined {
	const rules: [string, RegExp][] = [
		["an escape", /\\/],
		["a flow mapping or sequence", /(^[ \t]*|:[ \t]+|^[ \t]*-[ \t]+)[[{]/m],
		["an explicit key", /^[ \t]*\?([ \t]|$)/m],
		["a tag", /(^|[\s:,[{-])!/m],
		["an anchor or alias", /(^|[\s:,[{-])[&*]\S/m],
		["a merge key", /<</],
		["a document marker", /^(---|\.\.\.)/m],
	];
	return rules.find(([, re]) => re.test(block))?.[0];
}

function checkSkillFile(file: string, name: string): void {
	const block = frontMatter(file);
	if (block === undefined) return;
	const why = unreadYaml(block);
	if (why) throw new Error(`the skill ${name} (${file}) uses YAML syntax crew does not read in its front matter (${why}); refusing the step`);
	const key = /hooks|allowed[-_]?tools/i.exec(block.replace(/["']/g, ""))?.[0];
	if (key) throw new Error(`the skill ${name} (${file}) names \`${key}\` in its front matter, which Claude Code would apply with no crew gate; refusing the step`);
}

/**
 * Refuses skills that could run code past the gate (#172): a source folder inside the step's project (the worker could write the skills
 * its next step loads), and a SKILL.md whose front matter names `hooks` (they run as the skill loads) or `allowed-tools` (tools with no
 * permission check), or that crew cannot read for sure (`frontMatter`, `unreadYaml`).
 */
export function checkSkills(source: string, names: string[], cwd: string): void {
	if (existsSync(source) && isUnder(realpathSync.native(source), realpathSync.native(cwd))) throw new Error(`the skills folder ${source} is inside the step's project ${cwd}: a step there could change the skills crew loads; refusing the step`);
	// Every SKILL.md of a skill folder, in any letter case: a case-insensitive file system, or a later Claude Code, may load another one.
	for (const n of names) {
		for (const name of readdirSync(join(source, n)).filter((f) => /^skill\.md$/i.test(f))) checkSkillFile(join(source, n, name), n);
	}
}

/** A plugin folder's name (#195): `.claude-plugin/plugin.json`'s `name` when safe, else the folder's own name. */
export function pluginFolderName(dir: string): string {
	try {
		const raw = JSON.parse(readFileSync(join(dir, ".claude-plugin", "plugin.json"), "utf8")) as { name?: unknown };
		if (typeof raw?.name === "string" && /^[A-Za-z0-9._-]+$/.test(raw.name)) return raw.name;
	} catch {
		// no plugin.json or invalid JSON: fall back to the folder's name
	}
	return basename(resolve(dir));
}

/**
 * Checks the user's allowlisted `claude.pluginDirs` and `claude.skillDirs` (#195, ADR 0021) before a step starts: each folder must exist,
 * lie outside the step's project and crew's home folder (and contain neither, through symlinks too), and every `SKILL.md` inside it must
 * pass `checkSkillFile`. Returns the skill names `Skill` may load and their lines for `system.md`.
 */
export function checkExtraDirs(pluginDirs: readonly string[], skillDirs: readonly string[], cwd: string, home: string): { skills: string[]; lines: string[] } {
	if (!pluginDirs.length && !skillDirs.length) return { skills: [], lines: [] };
	const realCwd = realpathSync.native(cwd);
	const realHome = existsSync(home) ? realpathSync.native(home) : resolve(home);
	const guard = (p: string, shown: string) => {
		const real = realpathSync.native(p);
		if (isUnder(real, realCwd) || isUnder(realCwd, real)) throw new Error(`the skills folder ${shown} is inside or contains the step's project ${cwd}: a step there could change the skills crew loads; refusing the step`);
		if (isUnder(real, realHome) || isUnder(realHome, real)) throw new Error(`the skills folder ${shown} is inside or contains crew's home folder ${home}; refusing the step`);
	};
	const walk = (dir: string, root: string) => {
		guard(dir, root);
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			guard(full, root);
			if (entry.isDirectory()) walk(full, root);
			else if (/^skill\.md$/i.test(entry.name)) checkSkillFile(full, basename(dir));
		}
	};
	for (const d of [...pluginDirs, ...skillDirs]) {
		if (!isLocalPath(d) || !SAFE_PATH.test(d)) throw new Error(`unsafe Claude Code folder path: ${d}`);
		if (!existsSync(d)) throw new Error(`Claude Code folder does not exist: ${d}`);
		walk(d, d);
	}
	const skills: string[] = [];
	const lines: string[] = [];
	for (const p of pluginDirs) {
		const pName = pluginFolderName(p);
		for (const base of [join(p, "skills"), p]) {
			for (const s of skillNames(base)) {
				skills.push(`${pName}:${s}`, s);
				lines.push(`- ${pName}:${s}: ${describeSkill(join(base, s, "SKILL.md"))}`);
			}
		}
	}
	for (const d of skillDirs) {
		if (existsSync(join(d, "SKILL.md"))) {
			const s = basename(resolve(d));
			skills.push(s);
			lines.push(`- ${s}: ${describeSkill(join(d, "SKILL.md"))}`);
		}
		for (const base of [d, join(d, "skills"), join(d, ".claude", "skills")]) {
			for (const s of skillNames(base)) {
				skills.push(s);
				lines.push(`- ${s}: ${describeSkill(join(base, s, "SKILL.md"))}`);
			}
		}
	}
	return { skills: [...new Set(skills)], lines: [...new Set(lines)] };
}
