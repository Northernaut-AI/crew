/**
 * Proof that a run's steps get the northernaut-pi permission gate (#188, ADR 0024), before an approval is skipped by default or a PR is
 * merged. The gate only hooks tool calls and answers no question of its own, so crew has no handshake that needs no model; this reads
 * what Pi will load instead, with Pi's own rules (dist/core/package-manager.js of Pi 1.4.0), and fails closed on anything it cannot read.
 *
 * Not crew-plain; plain `pi` (a command of your own in CREW_PI is one crew cannot look into); the gate's own package source in Pi's
 * settings (`gitRepoOf`: Northernaut-AI/northernaut-pi on GitHub, in any spelling Pi takes; a decoy that only ends in northernaut-pi is
 * another package); and every filter that applies keeps the gate's extension files (fix round 3): each entry of the real source, its
 * `extensions` filter (`pi config` writes `-extensions/permission-gate.ts` there), every local path entry that is the gate's folder (fix
 * round 4), and the top-level `extensions` of Pi's settings and of the `.pi/settings.json` where the steps run, for the files they load.
 * The gate's files must exist where Pi loads them. A real entry in the repo's settings that is not an `autoload: false` change of a
 * personal one loads the gate from inside the job's tree, which the repo controls: no proof. A glob past what crew can read (`piGlob`) is
 * no proof either.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultPiCommand, defaultPiDir, extensionArgs } from "./engine.ts";
import type { CrewConfig } from "./config.ts";
import type { Job } from "./types.ts";

/** The gate's own extension files in the package. */
const GATE_FILES = ["extensions/permission-gate.ts"];
/** The gate and sandbox-bash, the extension that runs Pi's `bash` tool in a job's container (#186 review C1). */
const SANDBOX_FILES = [...GATE_FILES, "extensions/sandbox-bash.ts"];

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

/**
 * The trusted gate repo on GitHub (#447): `CREW_GATE_REPO` as `owner/repo`, for a fork or a moved repo, else the official one. It comes from
 * crew's own environment, as `CREW_PI` and `CREW_PI_REPO` do, never from a job. Undefined for a value that is not `owner/repo`: then no
 * package is the gate, so the proof fails closed.
 */
export function trustedGateRepo(env: NodeJS.ProcessEnv = process.env): { owner: string; name: string } | undefined {
	const set = env.CREW_GATE_REPO;
	if (set === undefined || set === "") return { owner: "Northernaut-AI", name: "northernaut-pi" };
	const m = /^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(set);
	return m && m[2] !== "." && m[2] !== ".." ? { owner: m[1], name: m[2] } : undefined;
}
/** The gate's own repo: host and owner in any case, as GitHub reads them; the repo name exactly. */
const isGate = (r: GitRepo, env: NodeJS.ProcessEnv) => {
	const t = trustedGateRepo(env);
	const [owner, name] = r.path.split("/");
	return t !== undefined && r.host === "github.com" && owner.toLowerCase() === t.owner.toLowerCase() && name === t.name;
};
/** Whether a Pi package source is a git source of the trusted gate repo (#447 review: the engine's check before every step reads it too). */
export function trustedGateSource(source: string, env: NodeJS.ProcessEnv = process.env): boolean {
	const r = gitRepoOf(source);
	return !!r && r !== "other" && isGate(r, env);
}
const mentionsGate = (source: string, env: NodeJS.ProcessEnv) => {
	const names = ["northernaut-pi", trustedGateRepo(env)?.name ?? ""].filter(Boolean).map((n) => n.toLowerCase());
	try {
		const s = decodeURIComponent(source).toLowerCase();
		return names.some((n) => s.includes(n));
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
export function filterKeepsGate(filter: unknown, root = resolve("/pi/git/github.com/Northernaut-AI/northernaut-pi"), wanted = GATE_FILES): boolean {
	if (filter === undefined) return true;
	return strings(filter) && filter.length > 0 && wanted.every((f) => survives(join(root, f), filter, root) === true);
}

/** An `autoload: false` entry (Pi's `applyAutoloadDisabledPatterns`): each glob or path that names the file turns it on or off, the last one counts. */
function deltaState(filter: unknown, root: string, wanted: string[]): Maybe | "unknown" {
	const patterns = filter ?? [];
	if (!strings(patterns)) return "unknown";
	const states = wanted.map((f) => {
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

/** A scope's package entries, or undefined when crew cannot read the list (a shape it does not know, an entry with no source). */
function packageEntries(s: Settings | undefined): (Entry & { source: string })[] | undefined {
	if (s?.packages === undefined) return [];
	if (!Array.isArray(s.packages)) return undefined;
	const list = s.packages.map((p): Entry => (typeof p === "string" ? { source: p } : p && typeof p === "object" && !Array.isArray(p) ? (p as Entry) : {}));
	return list.every((e) => typeof e.source === "string") ? (list as (Entry & { source: string })[]) : undefined;
}

const canon = (path: string) => {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
};
/** Pi's `resolvePath`: trimmed, `~` and `file://` read, then from `base`. */
const piPath = (input: string, base: string) => {
	const t = input.trim();
	return resolve(base, /^file:\/\//.test(t) ? fileURLToPath(t) : t === "~" ? homedir() : t.startsWith("~/") ? join(homedir(), t.slice(2)) : t);
};
const packageName = (dir: string): unknown => {
	try {
		return (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: unknown }).name;
	} catch {
		return undefined; // no package.json, or one Pi cannot read either: not the gate's
	}
};
/** Pi's `isPattern` for top-level entries: the rest are paths it loads. */
const isPattern = (p: string) => /^[!+-]/.test(p) || /[*?]/.test(p);

/** Pi's `resolveExtensionEntries`: a folder's manifest entries that exist, else its index.ts or index.js. */
function extensionEntries(dir: string): string[] | undefined {
	const listed = readPiManifestExtensions(join(dir, "package.json")).map((e) => resolve(dir, e)).filter((e) => existsSync(e));
	if (listed.length) return listed;
	const index = ["index.ts", "index.js"].map((f) => join(dir, f)).find((f) => existsSync(f));
	return index ? [index] : undefined;
}
function readPiManifestExtensions(file: string): string[] {
	try {
		const ext = (JSON.parse(readFileSync(file, "utf8")) as { pi?: { extensions?: unknown } }).pi?.extensions;
		return strings(ext) ? ext : [];
	} catch {
		return [];
	}
}

/** The extension files Pi takes from a top-level path (Pi's `collectFilesFromPaths` with `collectAutoExtensionEntries`). Throws when it cannot read a folder. */
function filesAt(path: string): string[] {
	if (!existsSync(path)) return [];
	if (statSync(path).isFile()) return [path];
	const own = extensionEntries(path);
	if (own) return own;
	return readdirSync(path).flatMap((name) => {
		if (name.startsWith(".") || name === "node_modules") return [];
		const full = join(path, name);
		const st = statSync(full, { throwIfNoEntry: false });
		if (st?.isFile()) return /\.(ts|js)$/.test(name) ? [full] : [];
		return st?.isDirectory() ? (extensionEntries(full) ?? []) : [];
	}); // shortcut: Pi also skips what a .gitignore there names; crew checks those files too, which can only refuse a proof
}

/**
 * Whether top-level `extensions` keep every file Pi would load from them that is a gate file (`gates`: real paths). Pi applies the globs
 * only to the paths listed there and, `!`, `+` and `-` only, to the auto-discovered `extensions` folder, never to a package's files
 * (fix round 4). Such a file outranks the package's copy, so it must stay on.
 */
function topLevelKeeps(s: Settings | undefined, base: string, gates: Set<string>, packageFiles: string[]): boolean {
	const list = s?.extensions ?? [];
	if (!strings(list)) return false;
	try {
		// The package's own path was added first and keeps its state (Pi's `addResource`); another path to the same file outranks it.
		const isGateFile = (f: string) => gates.has(canon(f)) && !packageFiles.includes(f);
		const listed = list.filter((p) => !isPattern(p)).flatMap((p) => filesAt(piPath(p, base))).filter(isGateFile);
		const found = filesAt(join(base, "extensions")).filter(isGateFile);
		return listed.every((f) => survives(f, list.filter(isPattern), base) === true) && found.every((f) => survives(f, list.filter((p) => /^[!+-]/.test(p)), base) === true);
	} catch {
		return false; // a folder crew cannot read
	}
}

/** The gate's own package entries in a settings list (`gitRepoOf`, `isGate`), with their repos. */
const gateEntries = (list: (Entry & { source: string })[], env: NodeJS.ProcessEnv) => list.flatMap((entry) => {
	const r = gitRepoOf(entry.source);
	return r && r !== "other" && isGate(r, env) ? [{ entry, repo: r }] : [];
});

const hasRules = (dir: string) => existsSync(join(dir, "extensions", "lib", "gate-rules.ts"));
/** A gate source by identity (#221 final review I2): its package.json names the gate package, and it has the gate rules. */
const isGateRoot = (dir: string) => packageName(dir) === "northernaut-pi" && hasRules(dir);
/** Where a gate-rules folder comes from: `CREW_PI_REPO`, the package Pi installed (or a local path in Pi's settings), or `~/dev/northernaut-pi`. */
export type GateRulesFrom = "CREW_PI_REPO" | "package" | "dev";

/**
 * The gate packages Pi loads from its personal settings, in Pi's order (the first that adds the gate's files decides, as `gateProven`
 * reads it): a git entry where Pi installs it (`rootOf`), or a local path entry (Pi's `resolvePath` from its agent folder), each only
 * when it is the gate (`isGateRoot`: its package.json name and its gate rules). A project's `.pi/settings.json` is never read here.
 */
export function installedGateRoots(env: NodeJS.ProcessEnv = process.env): string[] {
	return personalGateRoots(env).filter(isGateRoot);
}

/** The folders Pi's personal settings name as the gate package (a git entry where Pi installs it, or a local path), before any check of what is in them. */
function personalGateRoots(env: NodeJS.ProcessEnv): string[] {
	const piDir = resolve(defaultPiDir(env));
	const personal = read(join(piDir, "settings.json"));
	const mine = personal && personal !== "broken" ? (packageEntries(personal) ?? []) : [];
	return mine.flatMap((entry) => {
		const r = gitRepoOf(entry.source);
		if (r && r !== "other") return isGate(r, env) ? [rootOf(piDir, r)] : [];
		return r === "other" && !entry.source.trim().startsWith("npm:") ? [piPath(entry.source, piDir)] : [];
	});
}

/**
 * Pi's arguments for a sandboxed step's extensions (ADR 0008 decision 6): `--no-extensions` and an explicit `-e` for exactly crew's two,
 * the permission gate and sandbox-bash of the package Pi's personal settings name, so Pi's settings, packages and the checkout load nothing
 * else. The folder must be the gate's own package (its `package.json` names `northernaut-pi`, #309): another package's files are never loaded as "the gate".
 * Undefined when no such folder holds both files. The load marker (src/pi-markers.ts) then confirms the set.
 */
export function sandboxExtensionArgs(env: NodeJS.ProcessEnv = process.env): string[] | undefined {
	const root = personalGateRoots(env).find((r) => packageName(r) === "northernaut-pi" && SANDBOX_FILES.every((f) => existsSync(join(r, f))));
	return root === undefined ? undefined : ["--no-extensions", ...SANDBOX_FILES.flatMap((f) => ["-e", join(root, f)])];
}

/**
 * The one resolver for every place crew loads gate rules (#221: the durable engine's gate, the Claude Code hook, the layers, the repo
 * scripts, the System tab), so crew's gate is the one Pi runs: `CREW_PI_REPO` when set; else the gate package Pi loads
 * (`installedGateRoots`, by identity); else `~/dev/northernaut-pi` (`dev`). Whether that source is older: `rulesAgeProblem`.
 */
export function gateRulesSource(env: NodeJS.ProcessEnv = process.env, dev = join(homedir(), "dev", "northernaut-pi")): { dir: string; from: GateRulesFrom } {
	if (env.CREW_PI_REPO) return { dir: resolve(env.CREW_PI_REPO), from: "CREW_PI_REPO" };
	const [installed] = installedGateRoots(env);
	return installed ? { dir: installed, from: "package" } : { dir: resolve(dev), from: "dev" };
}
export const gateRulesRepo = (env: NodeJS.ProcessEnv = process.env): string => gateRulesSource(env).dir;

/** The proof for a run whose steps run in `repo` (the job's tree), or for no repo at all (the panel's defaults). `wanted`: the package's files that must load. */
export function gateProven(env: NodeJS.ProcessEnv = process.env, repo?: string, wanted = GATE_FILES): boolean {
	if (extensionArgs(env).length || !/^pi(\.cmd|\.exe)?$/i.test((env.CREW_PI ?? defaultPiCommand()).split(/[\\/]/).pop() ?? "")) return false;
	const piDir = resolve(defaultPiDir(env));
	const personal = read(join(piDir, "settings.json"));
	const project = repo === undefined ? undefined : read(join(repo, ".pi", "settings.json"));
	if (!personal || personal === "broken" || project === "broken") return false;
	const mine = packageEntries(personal);
	const theirs = packageEntries(project);
	if (!mine || !theirs || [...mine, ...theirs].some((e) => gitRepoOf(e.source) === undefined && mentionsGate(e.source, env))) return false;
	const gates = gateEntries(mine, env);
	const roots = gates.map(({ repo: r }) => rootOf(piDir, r));
	const files = roots.flatMap((root) => wanted.map((f) => join(root, f)));
	// The gate's own entries in Pi's settings, with its files where Pi loads them (fix round 4), each keeping it: by its filter, or (autoload: false) by naming it on.
	if (!gates.length || !files.every((f) => existsSync(f))) return false;
	if (!gates.every(({ entry }, i) => (entry.autoload === false ? deltaState(entry.extensions, roots[i], wanted) === true : filterKeepsGate(entry.extensions, roots[i], wanted)))) return false;
	// The repo's: only an `autoload: false` change of a personal entry (the same name), and one that does not turn the gate off.
	const changes = gateEntries(theirs, env).every(({ entry, repo: r }) => {
		const base = gates.find((m) => m.repo.host === r.host && m.repo.path === r.path);
		const state = base && entry.autoload === false ? deltaState(entry.extensions, rootOf(piDir, r), wanted) : "unknown";
		return state !== false && state !== "unknown";
	});
	if (!changes) return false;
	// A local path entry of the gate (its install folder, or a folder whose package.json names it, fix round 4) must keep it too: Pi
	// resolves the repo's packages first, and the first entry that adds a file decides. A local path crew cannot resolve is no proof.
	const gateRoots = new Set(roots.map(canon));
	const projectBase = join(repo ?? "", ".pi");
	for (const [list, base] of [[mine, piDir], [theirs, projectBase]] as const) {
		for (const entry of list.filter((e) => gitRepoOf(e.source) === "other" && !e.source.trim().startsWith("npm:"))) {
			const path = piPath(entry.source, base);
			let st: ReturnType<typeof statSync>;
			try {
				st = statSync(path);
			} catch {
				return false; // missing, or crew cannot read it
			}
			if (!st.isDirectory() || !(gateRoots.has(canon(path)) || packageName(path) === "northernaut-pi")) continue;
			const state = entry.autoload === false ? deltaState(entry.extensions, path, wanted) : filterKeepsGate(entry.extensions, path, wanted);
			if (state === false || state === "unknown") return false;
		}
	}
	const gateFiles = new Set(files.map(canon));
	return topLevelKeeps(personal, piDir, gateFiles, files) && (repo === undefined || topLevelKeeps(project, projectBase, gateFiles, files));
}

/**
 * Proof that a sandboxed step's `bash` runs in its container (#186 review C1): `gateProven` with sandbox-bash among the files that must
 * load, so false for crew-plain, a CREW_PI of your own, a filter in Pi's settings or in `repo`'s `.pi/settings.json` that drops it, or a
 * source crew cannot read. Without it the allowed list would run on this machine.
 * shortcut: a static proof, so another package that registers its own `bash` after sandbox-bash is past it; upgrade when northernaut-pi gives a load marker crew can check.
 */
export const sandboxBashProven = (env: NodeJS.ProcessEnv = process.env, repo?: string): boolean => gateProven(env, repo, SANDBOX_FILES);

/** The models RouterEngine runs on Claude Code (src/engines/claude.ts `holdsBudget`); every other model of a `claude` job runs on Pi. */
export const runsOnClaudeCode = (model: string): boolean => model.startsWith("anthropic/");

/**
 * The refusals of a Claude Code step's live checks on its stream (src/engines/claude-json.ts): a tool the hook did not answer or log, a
 * call changed after the gate, a plugin, skill or hook that is not crew's, a line too long to read. Code may have run outside the gate.
 */
export const LIVE_CHECK_FAILED = /crew stopped the step|crew refuses (its|the step's) result|stream was larger than 5 MB/;

/** Every model a job's roles may run on: their own, their fallbacks (the judge's is one of these, src/flow-judge.ts) and every model the picker may pick (ADR 0037). */
export const configModels = (cfg: Pick<CrewConfig, "models" | "fallbacks" | "modelChoices">): string[] =>
	[...Object.values(cfg.models), ...Object.values(cfg.fallbacks ?? {}), ...Object.values(cfg.modelChoices ?? {}).flat()].filter((m): m is string => !!m);

/** Every model a job's steps ran on, their fallbacks' included. */
export const stepModels = (job: Pick<Job, "steps">): string[] => job.steps.flatMap((s) => [s.model, ...(s.fallbackFrom ? [s.fallbackFrom.model] : []), ...(s.fallbackFailed ?? []).map((f) => f.model)]);

/**
 * The proof of the gate for a job on its engine (ADR 0024, combined branch). Pi and the durable engine: Pi's gate package (`gateProven`).
 * Claude Code: crew's own PreToolUse hook is the gate, and each Claude Code step runs phase 1's live check (crew's hook answered every
 * call before it ran, and every call is in the gate log), or the step fails. So the proof holds unless a step of the job failed that
 * check (`gateUnseen`, kept through a resume; on any engine). A job with no saved engine is a Claude Code job under CREW_ENGINE=claude. `models`: what the job runs on (its config) or ran on (`stepModels`); a model that is not
 * `anthropic/*` runs on Pi there, which needs `gateProven` too.
 */
export function jobGateProven(job: Pick<Job, "engine" | "gateUnseen">, models: readonly string[], env: NodeJS.ProcessEnv = process.env, repo?: string): boolean {
	if (job.gateUnseen) return false; // on any engine: a Claude Code step of it failed its live check
	// A job saved before #194 has no engine and runs on CREW_ENGINE (`createEngine`), so with CREW_ENGINE=claude it is a Claude Code job.
	const engine = job.engine ?? (env.CREW_ENGINE === "claude" ? "claude" : "pi");
	if (engine !== "claude") return gateProven(env, repo);
	return models.every(runsOnClaudeCode) || gateProven(env, repo);
}
