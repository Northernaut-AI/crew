import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { SAFE_PATH } from "../config.ts";
import { type ClaudeSettings, isLocalPath, SKILL_PART } from "../run-options.ts";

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
function frontMatter(text: string, file: string): string | undefined {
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

/**
 * The tools a front matter's `allowed-tools` names (`Read, Grep`, `Bash(git status:*)` as `Bash`, or a `- Tool` list under the key), or
 * undefined when it has none. Throws when the key word is anywhere else in the block: crew reads only a top-level key.
 */
function allowedToolsOf(block: string, file: string): string[] | undefined {
	const lines = block.replace(/\r/g, "").split("\n");
	const KEY = /allowed[-_]?tools/i;
	const at = lines.findIndex((l) => /^allowed[-_]?tools[ \t]*:/i.test(l));
	const rest = lines.filter((l, i) => i !== at && KEY.test(l));
	if (rest.length || (at >= 0 && lines.slice(at + 1).some((l) => /^allowed[-_]?tools[ \t]*:/i.test(l)))) throw new Error(`the skill ${file} names \`allowed-tools\` in its front matter where crew does not read it; refusing the step`);
	if (at < 0) return undefined;
	const list = [lines[at].replace(/^[^:]*:/, "")];
	for (const l of lines.slice(at + 1)) {
		if (!/^[ \t]+\S/.test(l)) break;
		list.push(l.replace(/^[ \t]*-?/, ""));
	}
	return list.join(" ").replace(/\([^)]*\)/g, "").split(/[\s,]+/).filter(Boolean);
}

/** The front-matter keys a skill crew loads may have (#195); 2.1.319 also takes `mcpServers`, `context`, `agent`, `model`, `shell` and more. */
export const FRONT_MATTER_KEYS = ["name", "description", "license", "version", "when_to_use", "argument-hint", "metadata", "allowed-tools"];

/**
 * The first top-level key of a front matter that is not in FRONT_MATTER_KEYS, or a line crew does not read as one: `metadata` takes
 * only indented `key: text` lines, and a top-level line must be `key: ...`, a comment or blank.
 */
function keyCrewRefuses(block: string): string | undefined {
	let key: string | undefined;
	for (const l of block.replace(/\r/g, "").split("\n")) {
		if (!l.trim() || /^[ \t]*#/.test(l)) continue;
		if (/^[ \t]/.test(l)) {
			if (key === "metadata" && !/^[ \t]+[\w.-]+:[ \t]+\S/.test(l)) return "metadata (a value that is not text)";
			continue;
		}
		const m = /^([^:]+?)[ \t]*:(.*)$/.exec(l);
		if (!m) return l.trim().slice(0, 40);
		key = m[1];
		if (!FRONT_MATTER_KEYS.includes(key)) return key;
		if (key === "metadata" && m[2].trim()) return "metadata (a value that is not a block of key: text lines)";
	}
	return undefined;
}

/**
 * A skill's inline shell, by Claude Code 2.1.319's own two rules: a ```` ```! ```` block, or `` !`cmd` `` at a line's start or after a
 * space. It runs as the skill loads, with no tool call for the gate; `disableSkillShellExecution` stops it too. A `!` in other text is fine.
 */
const SKILL_SHELL = [/```!\s*\n?[\s\S]*?\n?```/, /(?<=^|\s)!`[^`]+`/m];

/**
 * Refuses a SKILL.md whose front matter names `hooks` (they run as the skill loads), a key not in FRONT_MATTER_KEYS, `allowed-tools`
 * beyond `tools` (the step's Claude Code tools), or that crew cannot read for sure (`frontMatter`, `unreadYaml`), or whose text holds an inline shell command.
 */
function checkSkillFile(file: string, name: string, tools: readonly string[]): void {
	const text = readFileSync(file, "utf8").replace(/^﻿/, "");
	if (SKILL_SHELL.some((re) => re.test(text))) throw new Error(`the skill ${name} (${file}) holds an inline shell command (!\`...\`), which Claude Code would run with no crew gate; refusing the step`);
	const block = frontMatter(text, file);
	if (block === undefined) return;
	const why = unreadYaml(block);
	if (why) throw new Error(`the skill ${name} (${file}) uses YAML syntax crew does not read in its front matter (${why}); refusing the step`);
	const plain = block.replace(/["']/g, "");
	if (/hooks/i.test(plain)) throw new Error(`the skill ${name} (${file}) names \`hooks\` in its front matter, which Claude Code would apply with no crew gate; refusing the step`);
	const key = keyCrewRefuses(plain);
	if (key !== undefined) throw new Error(`the skill ${name} (${file}) names \`${key}\` in its front matter, which crew does not load (it takes only ${FRONT_MATTER_KEYS.join(", ")}); refusing the step`);
	const beyond = (allowedToolsOf(plain, file) ?? []).filter((t) => !tools.includes(t));
	if (beyond.length) throw new Error(`the skill ${name} (${file}) names \`allowed-tools\` in its front matter beyond this step's tools (${beyond.join(", ")}); refusing the step`);
}

/**
 * Refuses skills that could run code past the gate (#172): a source folder inside the step's project (the worker could write the skills
 * its next step loads), and a SKILL.md that `checkSkillFile` refuses. `tools`: the step's Claude Code tools (none: no `allowed-tools`).
 */
export function checkSkills(source: string, names: string[], cwd: string, tools: readonly string[] = []): void {
	if (existsSync(source) && isUnder(realpathSync.native(source), realpathSync.native(cwd))) throw new Error(`the skills folder ${source} is inside the step's project ${cwd}: a step there could change the skills crew loads; refusing the step`);
	// Every SKILL.md of a skill folder, in any letter case: a case-insensitive file system, or a later Claude Code, may load another one.
	for (const n of names) {
		for (const name of readdirSync(join(source, n)).filter((f) => /^skill\.md$/i.test(f))) checkSkillFile(join(source, n, name), n, tools);
	}
}

/** An allowlisted skill (#195): `name` as settings.json names it, its source folder, and the folder name of its copy in crew's plugin. */
export interface AllowedSkill {
	name: string;
	source: string;
	copy: string;
}

/** Plugin names crew keeps for itself: its own plugin, and the namespace of your own skills. */
const RESERVED_PLUGINS = ["crew-roles", "user"];

/** A plugin folder's name (#195): `.claude-plugin/plugin.json`'s `name`, else the folder's name. Throws for an unsafe or unreadable one. */
export function pluginFolderName(dir: string): string {
	const manifest = join(dir, ".claude-plugin", "plugin.json");
	let name = basename(resolve(dir));
	if (existsSync(manifest)) {
		let raw: { name?: unknown };
		try {
			raw = JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown };
		} catch (e) {
			throw new Error(`the plugin ${dir} has a ${manifest} crew cannot read (${e instanceof Error ? e.message : String(e)}): fix it, or remove the folder from claude.pluginDirs`);
		}
		if (raw?.name !== undefined) name = String(raw.name);
	}
	if (!SKILL_PART.test(name)) throw new Error(`the plugin ${dir} is named "${name}": a plugin name in claude.pluginDirs is letters, digits, - and _ only`);
	return name;
}

/** Files that hold a login or a key: never copied, and a folder that holds one directly is refused. */
const CREDENTIAL = /^(\.credentials\.json|credentials(\.json)?|\.env(\..*)?|\.netrc|\.npmrc|\.pypirc|\.pgpass|\.git-credentials|\.?token|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx|kdbx)|.*service-account.*\.json)$/i;

/**
 * Where your allowlisted skills come from (#195, ADR 0021), checked before a step writes anything: every `claude.pluginDirs` and
 * `claude.skillDirs` folder must be a safe absolute local path that exists, is not inside or around the step's project (`cwd`) or crew's
 * home, is not `~/.claude` (`userHome`) and does not hold it, and holds no login file. `<plugin>:<skill>` is `<plugin>/skills/<skill>` of
 * the plugin of that name; `user:<skill>` is `<skill>` in exactly one of `claude.skillDirs` and `~/.claude/skills`.
 */
export function allowedSkills(settings: ClaudeSettings | undefined, o: { cwd?: string; home: string; userHome: string }): AllowedSkill[] {
	const names = settings?.skills ?? [];
	if (!names.length) return [];
	const real = (p: string) => (existsSync(p) ? realpathSync.native(p) : resolve(p));
	const [realHome, userClaude] = [real(o.home), real(join(o.userHome, ".claude"))];
	const realCwd = o.cwd === undefined ? undefined : real(o.cwd);
	const guard = (d: string) => {
		if (!isLocalPath(d) || !SAFE_PATH.test(d)) throw new Error(`unsafe Claude Code folder path: ${d}`);
		if (!existsSync(d)) throw new Error(`Claude Code folder does not exist: ${d}`);
		const r = realpathSync.native(d);
		if (realCwd !== undefined && (isUnder(r, realCwd) || isUnder(realCwd, r))) throw new Error(`the skills folder ${d} is inside or contains the step's project ${o.cwd}: a step there could change the skills crew loads; refusing the step`);
		if (isUnder(r, realHome) || isUnder(realHome, r)) throw new Error(`the skills folder ${d} is inside or contains crew's home folder ${o.home}; refusing the step`);
		if (isUnder(userClaude, r)) throw new Error(`the skills folder ${d} is or contains ${join(o.userHome, ".claude")}, which holds your Claude Code login: name a folder inside it (such as its skills folder) instead; refusing the step`);
		const login = readdirSync(r).find((f) => CREDENTIAL.test(f));
		if (login) throw new Error(`the skills folder ${d} holds ${login}, a login or key file; refusing the step`);
	};
	const plugins = new Map<string, string>();
	for (const p of settings?.pluginDirs ?? []) {
		guard(p);
		const name = pluginFolderName(p);
		if (RESERVED_PLUGINS.includes(name)) throw new Error(`the plugin ${p} is named "${name}", a name crew keeps for itself: rename it in its plugin.json`);
		if (plugins.has(name)) throw new Error(`the plugins ${plugins.get(name)} and ${p} are both named "${name}": keep one in claude.pluginDirs`);
		plugins.set(name, p);
	}
	const userDirs = [...(settings?.skillDirs ?? []), join(o.userHome, ".claude", "skills")];
	for (const d of settings?.skillDirs ?? []) guard(d);
	return names.map((name) => {
		const [plugin, skill] = name.split(":");
		const copy = `${plugin}__${skill}`;
		if (plugin !== "user") {
			const dir = plugins.get(plugin);
			if (dir === undefined) throw new Error(`claude.skills names ${name}, but no folder in claude.pluginDirs is the plugin "${plugin}"`);
			const source = join(dir, "skills", skill);
			if (!existsSync(join(source, "SKILL.md"))) throw new Error(`claude.skills names ${name}, but the plugin ${dir} has no skills/${skill}/SKILL.md`);
			return { name, source, copy };
		}
		const found = userDirs.map((d) => join(d, skill)).filter((d) => existsSync(join(d, "SKILL.md")));
		if (found.length !== 1) throw new Error(found.length ? `claude.skills names ${name}, which is in more than one folder (${found.join(", ")}): keep one` : `claude.skills names ${name}, but no ${skill}/SKILL.md is in ${userDirs.join(" or ")}`);
		return { name, source: found[0], copy };
	});
}

/** The most a skill's copy may hold: files and folders, and bytes. */
export const SKILL_COPY_LIMITS = { entries: 200, bytes: 1_000_000 };

/** What a skill's copy never holds: plugin parts Claude Code runs (hooks, servers, programs), and login files. */
const NOT_COPIED = /^(hooks|bin|\.claude-plugin|plugin\.json|\.mcp\.json|\.lsp\.json|hooks\.json|node_modules)$/i;

/**
 * Copies one skill folder from `source` to `dest` (which must not exist): regular files and folders only, read through a handle that
 * does not follow a link, each file the one `lstat` saw, with one link (a hard link may share a file outside), not executable, and
 * the whole under SKILL_COPY_LIMITS. Each folder must still be the one crew listed (real path and inode) after its listing and after
 * each file of it is opened, so a parent swapped for a link mid-copy is refused. `afterList`: for a test only.
 */
export function copySkill(source: string, dest: string, name: string, afterList?: (dir: string) => void): void {
	const left = { ...SKILL_COPY_LIMITS };
	const refuse = (why: string): never => {
		throw new Error(`the skill ${name} (${source}) ${why}; refusing the step`);
	};
	const walk = (from: string, realFrom: string, to: string) => {
		const at = lstatSync(from);
		// The folder is still the one crew listed: same real path and inode, after its listing and after each file is opened.
		const still = () => {
			const now = statSync(from);
			if (realpathSync.native(from) !== realFrom || now.ino !== at.ino || now.dev !== at.dev) refuse(`changed while crew copied it (${from})`);
		};
		still();
		mkdirSync(to);
		const entries = readdirSync(from);
		afterList?.(from); // a test's race, between the listing and the copy
		still();
		for (const entry of entries) {
			const [src, out] = [join(from, entry), join(to, entry)];
			if (--left.entries < 0) refuse(`holds more than ${SKILL_COPY_LIMITS.entries} files and folders`);
			if (NOT_COPIED.test(entry)) refuse(`holds ${entry}, which a skill crew loads may not hold`);
			if (CREDENTIAL.test(entry)) refuse(`holds ${entry}, a login or key file`);
			const st = lstatSync(src);
			if (st.isSymbolicLink()) refuse(`holds a symbolic link (${src}): copy its target into the skill instead`);
			if (st.isDirectory()) {
				walk(src, join(realFrom, entry), out);
				continue;
			}
			if (!st.isFile()) refuse(`holds ${src}, which is not a regular file`);
			// O_NOFOLLOW: a link put there after the lstat is not followed (Windows has no such flag: the fstat and folder checks stand).
			const fd = openSync(src, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
			try {
				const f = fstatSync(fd);
				still();
				if (!f.isFile() || f.ino !== st.ino || f.dev !== st.dev) refuse(`changed while crew copied it (${src})`);
				if (f.nlink > 1) refuse(`holds ${src}, a file with more than one hard link: it may be a file outside the skill`);
				// shortcut: Windows reports no execute bit, so an executable there is not refused; its copy is never run either.
				if (process.platform !== "win32" && f.mode & 0o111) refuse(`holds ${src}, an executable file`);
				left.bytes -= f.size;
				if (left.bytes < 0) refuse(`is larger than ${SKILL_COPY_LIMITS.bytes} bytes`);
				writeFileSync(out, readFileSync(fd), { mode: 0o644, flag: "wx" });
			} finally {
				closeSync(fd);
			}
		}
	};
	if (lstatSync(source).isSymbolicLink()) refuse("is a symbolic link: name the folder it points to");
	walk(source, realpathSync.native(source), dest);
}

/**
 * The copy is what Claude Code loads, so the copy is what crew checks: folders and regular files with one link only, none that
 * NOT_COPIED or CREDENTIAL names, within SKILL_COPY_LIMITS, and each SKILL.md (any letter case) through `checkSkillFile`. Returns the first.
 */
function checkCopy(dir: string, name: string, tools: readonly string[]): string {
	let [entries, bytes] = [0, 0];
	const walk = (d: string) => {
		for (const entry of readdirSync(d)) {
			const p = join(d, entry);
			const st = lstatSync(p);
			entries++;
			if (NOT_COPIED.test(entry) || CREDENTIAL.test(entry) || st.isSymbolicLink() || !(st.isDirectory() || (st.isFile() && st.nlink === 1))) throw new Error(`the copy of the skill ${name} holds ${p}, which crew does not load; refusing the step`);
			if (st.isDirectory()) walk(p);
			else bytes += st.size;
		}
	};
	walk(dir);
	if (entries > SKILL_COPY_LIMITS.entries || bytes > SKILL_COPY_LIMITS.bytes) throw new Error(`the copy of the skill ${name} is over crew's limits; refusing the step`);
	const files = readdirSync(dir).filter((f) => /^skill\.md$/i.test(f));
	if (!files.length) throw new Error(`the copy of the skill ${name} has no SKILL.md; refusing the step`);
	for (const f of files) checkSkillFile(join(dir, f), name, tools);
	return join(dir, files[0]);
}

/**
 * 2.1.319 shows a plugin skill by its front matter's `name` (`crew-roles:<name>`): a copy says its own folder name there, so a copy
 * named `planner` is never shown as crew's `crew-roles:planner`. A name that runs on to indented lines loses them too.
 */
function nameCopy(dir: string, copy: string): void {
	for (const f of readdirSync(dir).filter((x) => /^skill\.md$/i.test(x))) {
		const file = join(dir, f);
		const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
		if (frontMatter(text, file) === undefined) continue;
		const lines = text.split(/\r?\n/);
		const end = lines.findIndex((l, i) => i > 0 && /^---[ \t]*$/.test(l));
		const at = lines.findIndex((l, i) => i > 0 && i < end && /^name[ \t]*:/.test(l));
		if (at < 0) continue;
		let more = 0;
		while (at + 1 + more < end && /^[ \t]+\S/.test(lines[at + 1 + more])) more++;
		lines.splice(at, 1 + more, `name: ${copy}`);
		writeFileSync(file, lines.join("\n"));
	}
}

/**
 * Copies each allowlisted skill into crew's plugin (`skillsDir`, its `skills` folder: crew's own namespace, so a repo's
 * `.claude/skills/<same name>` never takes its place), then checks each copy. `taken`: the plugin's skill names already used.
 * Returns each skill's name as the Skill tool loads it (`<plugin>:<copy>`) and its line for `system.md`.
 */
export function copyAllowedSkills(skills: readonly AllowedSkill[], skillsDir: string, plugin: string, tools: readonly string[], taken: readonly string[]): { names: string[]; lines: string[] } {
	const names: string[] = [];
	const lines: string[] = [];
	for (const s of skills) {
		if (taken.includes(s.copy) || names.includes(`${plugin}:${s.copy}`)) throw new Error(`claude.skills names ${s.name}, whose copy ${plugin}:${s.copy} would take the place of another skill; refusing the step`);
		const dest = join(skillsDir, s.copy);
		copySkill(s.source, dest, s.name);
		nameCopy(dest, s.copy);
		const file = checkCopy(dest, s.name, tools);
		names.push(`${plugin}:${s.copy}`);
		lines.push(`- ${plugin}:${s.copy} (your ${s.name}): ${describeSkill(file)}`);
	}
	return { names, lines };
}
