/**
 * Crew's checks for Claude Code's read tools, `Read`, `Glob` and `Grep` (#172, ADR 0021), for claudeDecision in claude-gate.ts: each must
 * read inside the project or crew's skills plugin, with globs crew can check, then the gate's checks for Pi's `read`, `find` and `grep`
 * tools. Imports only `node:` modules and ./durable-gate.ts (which imports ./refusals.ts; and a type from claude-gate.ts): ClaudeEngine copies it into the step's
 * gate snapshot with the hook (src/engines/claude.ts).
 */

import { lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { ClaudeGateContext } from "./claude-gate.ts";
import { gateDecision, type GateInput, type GateRules } from "./durable-gate.ts";

/** The Pi tool each reads as: Grep runs rg on hidden files too, as Pi's grep does; Glob lists names, as Pi's find does. */
export const PI_READ_TOOLS: Record<string, string> = { Read: "read", Grep: "grep", Glob: "find" };
/**
 * Any `..` in a Glob pattern or a Grep glob, not only a whole segment: brace expansion and other glob syntax can build a `..` segment
 * from parts a segment test cannot see (`{..,src}/*`, `{src,..}/*`). A file name with `..` in it is refused too; that fails closed.
 */
const DOTDOT = /\.\./;
/**
 * Whether a glob's brace groups are past what crew can check: allowed only when not nested, closed, and every alternative is non-empty,
 * has no `/` or `\`, and does not start with `.`, `~` or a drive (`src/*.{ts,js}` and `{src,tests}/**` pass). Anything else in braces
 * could build a `..` or a path outside the project from parts (`.{.,}/*`, `{.,a}{.,b}/*`, `{/etc,src}/*`), so it is refused.
 */
function badBraces(glob: string): boolean {
	let open = -1;
	for (let i = 0; i < glob.length; i++) {
		if (glob[i] === "{") {
			if (open >= 0) return true;
			open = i;
		} else if (glob[i] === "}" && open >= 0) {
			if (glob.slice(open + 1, i).split(",").some((a) => !a || /[\\/]/.test(a) || /^([.~]|[A-Za-z]:)/.test(a))) return true;
			open = -1;
		}
	}
	return open >= 0;
}
const GLOB_CHARS = /[*?[{]/;

/** A glob word as bash matches a name: `*`, `?` and `[...]` (`[!...]` too). A glob that does not compile counts as a match: fail closed. */
export function globMatches(glob: string, name: string): boolean {
	try {
		const re = glob.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".").replace(/\[!/g, "[^");
		return new RegExp(`^${re}$`, "i").test(name);
	} catch {
		return true;
	}
}

/**
 * Where the symlink at `p` leads, or undefined when `p` is not a link. Relative text goes from the link's real folder: the kernel resolves a
 * `..` in it from there, not from the folder as written.
 */
function linkTarget(p: string): string | undefined {
	try {
		return lstatSync(p).isSymbolicLink() ? resolve(realpathSync.native(dirname(p)), readlinkSync(p)) : undefined;
	} catch {
		return undefined;
	}
}

/** The most links `realOf` follows past a missing target: a loop of them ends there. */
const MAX_DANGLING_LINKS = 40;

/**
 * `p` through its symlinks: the real path of the deepest folder that exists, with the rest as given. A link whose target is missing leads
 * to its target as written: `link -> /proc/self` names a process folder on macOS, where there is no /proc, as it does on Linux (#271).
 */
export function realOf(p: string): string {
	const rest: string[] = [];
	let cur = p;
	for (let links = 0; ; ) {
		try {
			return join(realpathSync.native(cur), ...rest.reverse());
		} catch {
			const target = links < MAX_DANGLING_LINKS ? linkTarget(cur) : undefined;
			if (target !== undefined) {
				links++;
				cur = target;
				continue;
			}
			const up = dirname(cur);
			if (up === cur) return links ? join(cur, ...rest.reverse()) : p; // a followed link stays where it led (a root that does not resolve)
			rest.push(basename(cur));
			cur = up;
		}
	}
}

/** `child` is `parent` or inside it (path.relative compares as the platform does: on Windows in any case). */
const isUnder = (child: string, parent: string) => {
	const rel = relative(parent, child);
	return rel === "" || !(rel === ".." || /^\.\.[\\/]/.test(rel) || isAbsolute(rel));
};

/**
 * Where a read path lies: the project, crew's skills plugin, or neither. `~` is your home folder; `~user` cannot be checked. A path is in the
 * project when it is under the root as written, or under the root's real path (the real target of a link: a root behind a link, a junction,
 * an 8.3 short name or macOS `/var` has none under its own spelling, #255), and its own real path is under the root's real path.
 */
function placeOf(raw: string, ctx: ClaudeGateContext): "root" | "plugin" | undefined {
	if (/^~[^\\/]/.test(raw)) return undefined;
	const abs = resolve(ctx.root, raw.startsWith("~") ? join(homedir(), raw.slice(1)) : raw);
	const real = realOf(abs);
	const realRoot = realOf(ctx.root);
	if ((isUnder(abs, ctx.root) || isUnder(abs, realRoot)) && isUnder(real, realRoot)) return "root";
	if (isUnder(abs, ctx.pluginDir) && isUnder(real, realOf(ctx.pluginDir))) return "plugin";
	return undefined;
}

/** The folders a Read, Glob or Grep call reads, or why it cannot be checked. */
function readPaths(tool: string, input: Record<string, unknown>, ctx: ClaudeGateContext): string[] | string {
	const at = tool === "Read" ? input.file_path : (input.path ?? ctx.root);
	if (typeof at !== "string" || !at) return `${tool} call with no path`;
	if (tool !== "Glob") {
		if (tool === "Grep" && input.glob !== undefined && typeof input.glob !== "string") return `a Grep glob that is not a string cannot be checked: ${JSON.stringify(input.glob)}`;
		if (tool === "Grep" && typeof input.glob === "string" && (DOTDOT.test(input.glob) || badBraces(input.glob))) return `a Grep glob with .. or a brace group crew cannot check is refused: ${input.glob}`;
		return [at];
	}
	const pattern = input.pattern;
	if (typeof pattern !== "string" || !pattern) return "Glob call with no pattern";
	if (DOTDOT.test(pattern) || badBraces(pattern)) return `a Glob pattern with .. or a brace group crew cannot check is refused: ${pattern}`;
	if (pattern.startsWith("~")) return `a Glob pattern from ~ cannot be checked: ${pattern}`;
	if (!isAbsolute(pattern)) return [at];
	// An absolute pattern is its own folder: the part before its first wildcard.
	const segs = pattern.split(/[\\/]/);
	const first = segs.findIndex((s) => GLOB_CHARS.test(s));
	return [at, (first < 0 ? segs : segs.slice(0, first)).join("/") || "/"];
}

/** A glob with each flat brace group expanded (`*.{md,ts}` is `*.md` and `*.ts`): badBraces refused every other form. */
function expandFlatBraces(g: string): string[] {
	const m = /\{([^{}]*)\}/.exec(g);
	return m ? m[1].split(",").flatMap((a) => expandFlatBraces(g.slice(0, m.index) + a + g.slice(m.index + m[0].length))) : [g];
}

/**
 * A Grep `glob` as grep filters on base names, none with no positive part. Claude Code gives rg each part (split at spaces, and at commas
 * in a part with no braces) as a `--glob`; once one is positive, rg reads exactly the files whose last matching glob is positive, ignored
 * ones too. The gate's walk applies `--include`/`--exclude` by that rule; `--include=/` first leaves out files no glob names. Fails closed:
 * a glob with a `/` counts by its last segment when positive, never when negative; a part fnmatch may read otherwise than rg (a `\`, an
 * empty segment, an odd class) counts as `*` when positive and is dropped when negative, as is any negative class (`*` in it is a wildcard).
 */
function grepFilters(glob: string): string[] {
	const out: string[] = [];
	for (const part of glob.split(/\s+/).filter(Boolean).flatMap((g) => (g.includes("{") && g.includes("}") ? [g] : g.split(",").filter(Boolean)))) {
		const neg = part.startsWith("!");
		const body = (neg ? part.slice(1) : part).replace(/^(\*\*\/)+/, "");
		const seg = body.slice(body.lastIndexOf("/") + 1).replace(/\[\^/g, "[!"); // fnmatch reads `[!x]` as rg reads `[^x]`
		const sure = seg !== "" && !body.includes("\\") && !seg.replace(/\[!?[^\][\\][^\][\\]*\]/g, "").includes("[");
		if (!neg) out.push(...(sure ? expandFlatBraces(seg) : ["*"]).map((g) => `--include=${g}`));
		else if (sure && !body.includes("/") && !seg.includes("[")) out.push(...expandFlatBraces(seg).map((g) => `--exclude=${g}`));
	}
	return out.some((f) => f.startsWith("--include=")) ? ["--include=/", ...out] : [];
}

/**
 * The folders the pinned rules' walk never enters (northernaut-pi `WALK_SKIP`; tests/pin-gate-rules.test.ts keeps the two equal). A positive
 * rg glob that can name one lets rg in past .gitignore (Claude Code's own `--glob !.git` comes before yours, and the last match wins), where
 * the gate's walk cannot see a credential file (review I1 of #243). So a Grep with such a glob is refused as uncheckable.
 */
export const WALK_SKIPPED = ["node_modules", ".git"];

/** Whether `p` is a folder (through links); an error is no. */
function isFolder(p: string): boolean {
	try {
		return statSync(p).isDirectory();
	} catch {
		return false;
	}
}

/**
 * A path as Claude Code reads it (its own path step: trimmed, `~` and `~/` expanded, resolved from the project, NFC) and as written,
 * resolved, when the two differ: crew checks both, so it fails closed whichever one a Claude Code version reads (review C1 of #243). The
 * rules then get an absolute path, which `piPath` does not rewrite (no `@`, `~` or `file://` start). `~user` stays as given: placeOf refuses it.
 */
function claudePaths(raw: string, root: string): string[] {
	const one = (p: string) => (/^~[^\\/]/.test(p) ? p : resolve(root, p === "~" || /^~[\\/]/.test(p) ? join(homedir(), p.slice(1)) : p));
	return [...new Set([one(raw), one(raw.trim().normalize("NFC"))])];
}

/**
 * What the pinned rules rewrite in a tool path that Claude Code reads as written (89befc8): glob characters, which `globPaths` expands
 * (`{` too, to fail closed), the Unicode spaces `piPath` makes a plain space, and a leading `@`, which it drops: never on the absolute
 * paths crew hands it, but on the file name `literalPathHit` hands it as a word (`@x` would be checked as `x`). Its other rewrites (`~`,
 * `file://`, `/c/` on Windows) need a start that neither has.
 */
const PATH_REWRITES = /[*?[{\u00A0\u2000-\u200A\u202F\u205F\u3000]|^@/;

/**
 * Reviews I2 and C1 of #243 (northernaut-pi #67): the rules rewrite such a path (`app/[slug]/.env` was checked as `app/s/.env`), while
 * Claude Code reads it as written. So it is checked from its own real folder instead, where the word the rules see has nothing to rewrite:
 * a folder as Pi's tool on `.` (a Grep with a positive glob: its other checks, then crew's walk of `.` with its filters), a file as Pi's tool on its name, as given
 * and as its link's target. A file name the rules would rewrite counts when it may be a credential name (`.env*`, `.npmrc*`), which fails
 * closed. Throws when the rules lack a check.
 */
function literalPathHit(tool: string, abs: string, input: Record<string, unknown>, filters: string[], rules: GateRules, fsr: unknown): string | undefined {
	const check = (dir: string, word: string) => rules.toolReadsCredential!(dir, PI_READ_TOOLS[tool], { ...input, path: word, glob: undefined }, fsr, true);
	if (isFolder(abs)) {
		if (!filters.length) return check(realOf(abs), ".");
		// Every other grep check first (a token URL, `.git`, /proc): `crew` false leaves out only the rules' walk; crew's walk replaces it.
		const other = rules.toolReadsCredential!(realOf(abs), "grep", { ...input, path: ".", glob: undefined }, fsr, false);
		if (other !== undefined) return other;
		const hit = rules.recursiveCredentialRead!(realOf(abs), ["grep", "-r", ...filters, "-e", String(input.pattern ?? ""), "--", "."], fsr);
		return hit === undefined ? undefined : `${hit} (a Grep glob reads ignored files too)`;
	}
	for (const file of new Set([abs, realOf(abs)])) {
		const name = basename(file);
		const hit = !PATH_REWRITES.test(name) ? check(realOf(dirname(file)), name) : /^\.(env|npmrc)/i.test(name) ? `${name} (a credential name the gate rules would rewrite)` : undefined;
		if (hit !== undefined) return hit;
	}
	return undefined;
}

/** Why crew refuses a Read, Glob or Grep call, or undefined to allow it. `base`: the gate input claudeDecision built for the call. */
export function readToolDecision(tool: string, input: Record<string, unknown>, ctx: ClaudeGateContext, base: Omit<GateInput, "tool">, rules: GateRules): string | undefined {
	const given = readPaths(tool, input, ctx);
	if (typeof given === "string") return given;
	// And each path's real target when a link inside the project leads there: the rules do not follow a link to a git config with a token
	// URL (review U1 of #243, northernaut-pi #70). A link only in the project's own path adds nothing.
	const realRoot = realOf(ctx.root);
	const paths = [...new Set(given.flatMap((p) => claudePaths(p, ctx.root)).flatMap((p) => (p.startsWith("~") || realOf(p) === resolve(realRoot, relative(ctx.root, p)) ? [p] : [p, realOf(p)])))];
	const places = paths.map((p) => placeOf(p, ctx));
	const out = paths.find((_, i) => !places[i]);
	if (out !== undefined) return `crew ${ctx.role} may read only inside the project (${ctx.root}) and crew's skills: ${tool}: ${out}`;
	if (places.every((p) => p === "plugin")) return undefined; // crew's own copy of the skills: none of crew's state is there
	if (places.includes("plugin")) return `${tool} call reads the project and crew's skills at once: ${paths.join(", ")}`;
	// Pi's read, grep and find checks for each folder (#53, #55); a Grep with a positive glob as Pi's find, then grep's other checks and crew's walk.
	// With none, no `glob`: rg gets no positive one, but the rules (89befc8) would read the whole string as one and walk only what it names.
	const filters = tool === "Grep" && typeof input.glob === "string" ? grepFilters(input.glob) : [];
	const entersSkipped = filters.some((f) => f.startsWith("--include=") && f !== "--include=/" && WALK_SKIPPED.some((n) => globMatches(f.slice("--include=".length), n)));
	if (entersSkipped) return `a Grep glob that can name ${WALK_SKIPPED.join(" or ")}, which the gate's walk never enters, cannot be checked: ${String(input.glob)}`;
	const fsr = new rules.RealPaths(rules.FS_BUDGET);
	for (const path of paths) {
		// A path the rules would rewrite: crew's literal check replaces their read, grep and walk checks (on a path Claude Code never reads).
		const literal = PATH_REWRITES.test(path);
		let hit: string | undefined;
		try {
			hit = literal ? literalPathHit(tool, path, input, filters, rules, fsr) : undefined;
		} catch (e) {
			return `Path could not be checked (${e instanceof Error ? e.message : String(e)}) (blocked: no UI to confirm): ${tool}`;
		}
		if (hit !== undefined) return `Credential file (blocked: no UI to confirm): ${path}: ${hit} (the path as Claude Code reads it)`;
		const reason = gateDecision({ ...base, tool: literal || filters.length ? "find" : PI_READ_TOOLS[tool], input: { ...input, path, ...(filters.length ? {} : { glob: undefined }) } }, rules, fsr)?.reason;
		if (reason) return reason;
		if (literal || !filters.length) continue;
		// Pi's find has only the home rule (#55): grep's other checks, `crew` false to leave out only its walk; then the path's one walk. A throw refuses.
		try {
			const other = rules.toolReadsCredential!(ctx.root, "grep", { ...input, path }, fsr, false); // gateDecision refused rules without it
			hit = other ?? rules.recursiveCredentialRead!(ctx.root, ["grep", "-r", ...filters, "-e", String(input.pattern ?? ""), "--", path], fsr);
			if (hit !== undefined) return `Credential file (blocked: no UI to confirm): ${hit}${other ? "" : " (a Grep glob reads ignored files too)"}`;
		} catch (e) {
			return `Path could not be checked (${e instanceof Error ? e.message : String(e)}) (blocked: no UI to confirm): Grep`;
		}
	}
	return undefined;
}
