/**
 * Proof that a run's steps get the northernaut-pi permission gate (#188, ADR 0024), before an approval is skipped by default or a PR is
 * merged. The gate only hooks tool calls and answers no question of its own, so crew has no handshake that needs no model; this reads
 * what Pi will load instead, with Pi's own rules (src/core/package-manager.js of Pi 1.5), and fails closed on anything it cannot read.
 *
 * Not crew-plain; plain `pi` (a command of your own in CREW_PI is one crew cannot look into); the gate's own package source in Pi's
 * settings (`gitRepoOf`: Northernaut-AI/northernaut-pi on GitHub, in any spelling Pi takes; a decoy that only ends in northernaut-pi is
 * another package); and every filter that applies keeps the gate's extension files (fix round 3): each entry of the real source, its
 * `extensions` filter (`pi config` writes `-extensions/permission-gate.ts` there), the top-level `extensions` globs of Pi's settings and
 * of the repo's `.pi/settings.json` (in the folder where the steps run). The gate's files must exist where Pi loads them. A real entry in the repo's settings that is not an
 * `autoload: false` change of a personal one loads the gate from inside the job's tree, which the repo controls: no proof. A glob past
 * what crew can read (`piGlob`) is no proof either.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { defaultPiCommand, defaultPiDir, extensionArgs } from "./engine.ts";

/** The gate's own extension files in the package. */
const GATE_FILES = ["extensions/permission-gate.ts"];

type Settings = { packages?: unknown; extensions?: unknown };
type Entry = { source?: unknown; extensions?: unknown; autoload?: unknown };
/** A git package as Pi names it: its host, and `owner/repo` as written. */
type GitRepo = { host: string; path: string };
/** true, false, or undefined: crew cannot tell. */
type Maybe = boolean | undefined;

/** A settings file: undefined when there is none, "broken" when it cannot be read as an object. */
function read(file: string): Settings | "broken" | undefined {
	if (!existsSync(file)) return undefined;
	try {
		const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
		return v && typeof v === "object" && !Array.isArray(v) ? (v as Settings) : "broken";
	} catch {
		return "broken";
	}
}

const REF = String.raw`(?:\.git)?\/?(?:[@#].*)?$`;
const URL_FORM = new RegExp(String.raw`^(?:https?|ssh|git):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/([^/]+)\/([^/@#]+?)${REF}`, "i");
const SCP_FORM = new RegExp(String.raw`^(?:[\w.-]+@([^:/]+)|([^:/@]+\.[^:/@]+)):\/?([^/]+)\/([^/@#]+?)${REF}`);
const HOST_FORM = new RegExp(String.raw`^([^/:@]+\.[^/:@]+)\/([^/]+)\/([^/@#]+?)${REF}`);
const SHORT_FORM = /^(?:(github|gitlab|bitbucket):)?([^/:@.]+)\/([^/@#]+?)(?:\.git)?(?:[@#].*)?$/; // hosted-git-info's shorthands; none is GitHub
const SHORT_HOST: Record<string, string> = { github: "github.com", gitlab: "gitlab.com", bitbucket: "bitbucket.org" };

/**
 * A package source as Pi reads it: a git repo, "other" (npm, or a local path: Pi takes a source with no `git:` and no URL scheme as a
 * path), or undefined for a git spelling crew does not read.
 */
export function gitRepoOf(source: string): GitRepo | "other" | undefined {
	const s = source.trim();
	if (s.startsWith("npm:")) return "other";
	const prefixed = s.startsWith("git:") && !s.startsWith("git://");
	if (!prefixed && !/^(https?|ssh|git):\/\//i.test(s)) return "other";
	const url = (prefixed ? s.slice(4) : s).trim().replace(/^git\+/, "");
	const host = (h: string) => h.toLowerCase().replace(/^www\./, "");
	const m = URL_FORM.exec(url) ?? (prefixed ? HOST_FORM.exec(url) : null);
	if (m) return { host: host(m[1]), path: `${m[2]}/${m[3]}` };
	const scp = prefixed ? SCP_FORM.exec(url) : null;
	if (scp) return { host: host(scp[1] ?? scp[2]), path: `${scp[3]}/${scp[4]}` };
	const short = prefixed ? SHORT_FORM.exec(url) : null;
	return short ? { host: SHORT_HOST[short[1] ?? "github"], path: `${short[2]}/${short[3]}` } : undefined;
}

/** The gate's own repo: host and owner in any case, as GitHub reads them. */
const isGate = (r: GitRepo) => r.host === "github.com" && r.path.split("/")[0].toLowerCase() === "northernaut-ai" && r.path.split("/")[1] === "northernaut-pi";
const mentionsGate = (source: string) => {
	try {
		return /northernaut-pi/i.test(decodeURIComponent(source));
	} catch {
		return true; // a source crew cannot decode could be it
	}
};

/**
 * One glob of Pi's (minimatch with its defaults: case-sensitive, a `*`, `?` or `**` never matches a name that starts with a dot) against
 * one path, for the syntax crew reads: `*`, `**`, `?`, plain text and a leading `../`. Undefined: other syntax (classes, braces, extglobs,
 * a backslash, a leading `!` or `#`, `//`, or a `..` that minimatch would fold away).
 */
export function piGlob(pattern: string, path: string): Maybe {
	const pat = pattern.split("/");
	if (/[[\]{}()\\]/.test(pattern) || /^[!#]/.test(pattern) || pattern.includes("//") || pat.some((p, i) => p === ".." && pat.slice(0, i).some((q) => q !== ".."))) return undefined;
	const segs = path.split("/");
	const one = (p: string, s: string) => {
		if (s === "." || s === "..") return p === s;
		if ((/^[*?]/.test(p) && s.startsWith(".")) || (s === "" && /^\*+$/.test(p))) return false;
		return new RegExp(`^${p.replace(/[.+^$|]/g, "\\$&").replace(/\*+/g, "[^/]*").replace(/\?/g, "[^/]")}$`).test(s);
	};
	const walk = (i: number, j: number): boolean => {
		if (i === pat.length) return j === segs.length;
		if (pat[i] !== "**") return j < segs.length && one(pat[i], segs[j]) && walk(i + 1, j + 1);
		const last = i === pat.length - 1; // a last `**` takes at least one name
		for (let k = j; k <= segs.length; k++) {
			if ((!last || k > j) && walk(i + 1, k)) return true;
			if (k < segs.length && segs[k].startsWith(".")) return false;
		}
		return false;
	};
	return walk(0, 0);
}

const posix = (p: string) => p.split(sep).join("/");
/** Pi's `normalizePath` of a pattern: `~` is the home folder. A `file:` URL is past what crew reads. */
const expand = (p: string): string | undefined => (p.startsWith("file:") ? undefined : p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);

/** Pi's `matchesAnyPattern` for one file: the glob against its path from `base`, its name, and its whole path. */
function matchesGlob(file: string, pattern: string, base: string): Maybe {
	const p = expand(pattern);
	if (p === undefined) return undefined;
	const found = [posix(relative(base, file)), basename(file), posix(file)].map((s) => piGlob(posix(p), s));
	return found.includes(true) ? true : found.includes(undefined) ? undefined : false;
}

/** Pi's `matchesAnyExactPattern`: the path (without a leading `./`) is the file's path from `base`, or its whole path. */
function matchesExact(file: string, pattern: string, base: string): Maybe {
	const p = expand(pattern.replace(/^\.[/\\]/, ""));
	return p === undefined ? undefined : posix(p) === posix(relative(base, file)) || posix(p) === posix(file);
}

const any = (xs: Maybe[]): Maybe => (xs.includes(true) ? true : xs.includes(undefined) ? undefined : false);

/** Whether `file` survives Pi's `applyPatterns`: plain globs select (none: all), then `!glob` drops, `+path` adds back, `-path` drops. */
function survives(file: string, patterns: string[], base: string): Maybe {
	const of = (mark: string) => patterns.filter((p) => p.startsWith(mark)).map((p) => p.slice(1));
	const includes = patterns.filter((p) => !/^[!+-]/.test(p));
	let on: Maybe = includes.length ? any(includes.map((p) => matchesGlob(file, p, base))) : true;
	const excluded = any(of("!").map((p) => matchesGlob(file, p, base)));
	if (excluded !== false) on = excluded ? false : on && undefined;
	const added = any(of("+").map((p) => matchesExact(file, p, base)));
	if (added !== false) on = added ? true : on || undefined;
	const removed = any(of("-").map((p) => matchesExact(file, p, base)));
	if (removed !== false) on = removed ? false : on && undefined;
	return on;
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((p) => typeof p === "string");
const rootOf = (piDir: string, r: GitRepo) => resolve(piDir, "git", r.host, ...r.path.split("/"));

/** Whether a package entry's `extensions` filter keeps the gate in the package at `root` (Pi's `applyPackageFilter`): absent all, `[]` none. */
export function filterKeepsGate(filter: unknown, root = resolve("/pi/git/github.com/Northernaut-AI/northernaut-pi")): boolean {
	if (filter === undefined) return true;
	return strings(filter) && filter.length > 0 && GATE_FILES.every((f) => survives(join(root, f), filter, root) === true);
}

/** An `autoload: false` entry (Pi's `applyAutoloadDisabledPatterns`): each glob or path that names the file turns it on or off, the last one counts. */
function deltaState(filter: unknown, root: string): Maybe | "unknown" {
	const patterns = filter ?? [];
	if (!strings(patterns)) return "unknown";
	const states = GATE_FILES.map((f) => {
		let state: Maybe | "unknown";
		for (const p of patterns) {
			const target = p.slice(/^[!+-]/.test(p) ? 1 : 0);
			const hit = /^[+-]/.test(p) ? matchesExact(join(root, f), target, root) : matchesGlob(join(root, f), target, root);
			if (hit === undefined) return "unknown";
			if (hit) state = !/^[!-]/.test(p);
		}
		return state;
	});
	return states.includes("unknown") ? "unknown" : states.includes(false) ? false : states.every((s) => s === true) ? true : undefined;
}

/** The entries of the gate's own source, or undefined when crew cannot read the list (a shape it does not know, a source it cannot parse that names northernaut-pi). */
function gateEntries(s: Settings): { entry: Entry; repo: GitRepo }[] | undefined {
	if (s.packages === undefined) return [];
	if (!Array.isArray(s.packages)) return undefined;
	const found: { entry: Entry; repo: GitRepo }[] = [];
	for (const p of s.packages) {
		const entry: Entry = typeof p === "string" ? { source: p } : p && typeof p === "object" && !Array.isArray(p) ? (p as Entry) : {};
		if (typeof entry.source !== "string") return undefined;
		const repo = gitRepoOf(entry.source);
		if (repo === undefined && mentionsGate(entry.source)) return undefined;
		if (repo && repo !== "other" && isGate(repo)) found.push({ entry, repo });
	}
	return found;
}

/** Whether top-level `extensions` (Pi's settings or the repo's) keep every gate file: no shape crew does not know, and every glob keeps it. */
function topLevelKeeps(s: Settings | undefined, base: string, files: string[]): boolean {
	if (s?.extensions === undefined) return true;
	if (!strings(s.extensions)) return false;
	const globs = s.extensions.filter((p) => /^[!+-]/.test(p) || /[*?]/.test(p)); // Pi's `isPattern`: the rest are paths it loads
	return files.every((f) => survives(f, globs, base) === true);
}

/** The proof for a run whose steps run in `repo` (the job's tree), or for no repo at all (the panel's defaults). */
export function gateProven(env: NodeJS.ProcessEnv = process.env, repo?: string): boolean {
	if (extensionArgs(env).length || !/^pi(\.cmd|\.exe)?$/i.test((env.CREW_PI ?? defaultPiCommand()).split(/[\\/]/).pop() ?? "")) return false;
	const piDir = resolve(defaultPiDir(env));
	const personal = read(join(piDir, "settings.json"));
	const project = repo === undefined ? undefined : read(join(repo, ".pi", "settings.json"));
	if (!personal || personal === "broken" || project === "broken") return false;
	const mine = gateEntries(personal);
	const theirs = project ? gateEntries(project) : [];
	if (!mine?.length || !theirs) return false;
	// Every personal entry of the gate keeps it: by its filter, or (autoload: false) by naming it on.
	if (!mine.every(({ entry, repo: r }) => (entry.autoload === false ? deltaState(entry.extensions, rootOf(piDir, r)) === true : filterKeepsGate(entry.extensions, rootOf(piDir, r))))) return false;
	// The repo's: only an `autoload: false` change of a personal entry (the same name), and one that does not turn the gate off.
	const changes = theirs.every(({ entry, repo: r }) => {
		const base = mine.find((m) => m.repo.host === r.host && m.repo.path === r.path);
		const state = base && entry.autoload === false ? deltaState(entry.extensions, rootOf(piDir, r)) : "unknown";
		return state !== false && state !== "unknown";
	});
	const files = mine.flatMap(({ repo: r }) => GATE_FILES.map((f) => join(rootOf(piDir, r), f)));
	if (!files.every((f) => existsSync(f))) return false; // configured but not installed (offline, a failed clone): Pi loads nothing (fix round 4)
	return changes && topLevelKeeps(personal, piDir, files) && topLevelKeeps(project, join(repo ?? "", ".pi"), files);
}
