import { join } from "node:path";
import { piRepoDir } from "./config.ts";
import { type GateRules, loadGateRules } from "./engines/durable-gate.ts";
import { run } from "./run.ts";

/**
 * A repo's own scripts as product commands (#176): `npm run <name>` for each package.json script, `npm test` with a test script, and
 * `make <target>` for each simple Makefile target, read from the job's start commit, never from the tree a worker can change. A script
 * whose body the gate would class as outbound or dangerous, or that crew cannot read with confidence, is refused (`DOUBT`).
 */
export const MAX_REPO_COMMANDS = 100;
export const MAX_REPO_COMMAND_CHARS = 200;
const NAME = /^[A-Za-z0-9:_.-]+$/;
/** Far past any real package.json or Makefile; a bigger file is not read (fail closed). */
const MAX_FILE_BYTES = 256 * 1024;

/**
 * crew's own doubt list, checked with the gate's isOutbound and isDangerous, not a copy of them: what fetches code or talks to the network
 * (the gate lets a plain `curl` GET through), installs, runs code crew cannot see (`eval`, `npx`, command substitution), or runs other
 * scripts by pattern (`npm-run-all`, `turbo`), so crew cannot tell which.
 */
const DOUBT = /\b(curl|wget|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|docker|podman|kubectl|nc|ncat|netcat|telnet|ftp|scp|sftp|rsync|npx|bunx|pnpx|eval|base64|npm_execpath|npm-run-all|run-s|run-p|concurrently|turbo|nx|lerna|wireit)\b|\b(npm|pnpm|yarn|bun)\s+(install|i|ci|add|exec|dlx|x|publish|link|update|up|pack)\b|\bpip3?\s+install\b|\bgit\s+(clone|fetch|pull|submodule|remote|ls-remote)\b|`/i;
/** Command substitution: none in a script body; in a Makefile, `$(VAR)` and `${VAR}` are make's variables, anything else (`$(shell ...)`) is not. */
const NPM_SUBST = /\$\(/;
const MAKE_SUBST = /\$\((?![A-Za-z_][\w]*\))|\$\{(?![A-Za-z_][\w]*\})/;

type Rules = Pick<GateRules, "isOutbound" | "isDangerous">;
type Call = { kind: "npm" | "make"; name: string };
interface Script {
	body: string;
	/** Make prerequisites that are targets: they run first. */
	before: string[];
}

/** The body passes the gate's outbound and dangerous checks, line by line and whole, and crew's doubt list. A rule that throws refuses. */
function clean(rules: Rules, body: string, subst: RegExp): boolean {
	try {
		return !DOUBT.test(body) && !subst.test(body) && [body, ...body.split(/\r?\n/)].every((t) => !rules.isOutbound(t) && !rules.isDangerous(t));
	} catch {
		return false; // fail closed: a script crew could not check is not allowed
	}
}

const RUNNERS = new Set(["npm", "pnpm", "yarn", "bun", "make"]);
const NPM_RUNS = new Map([["test", "test"], ["t", "test"], ["start", "start"], ["stop", "stop"], ["restart", "restart"]]);

/** The scripts a body runs (`npm run x`, `npm test`, `yarn x`, `make a b`), or undefined when it runs one in a form crew cannot follow. `defaultTarget`: what a bare `make` runs. */
export function scriptCalls(body: string, defaultTarget?: string): Call[] | undefined {
	const calls: Call[] = [];
	// Quotes and backslashes out, as the gate's own fallback does: `sh -c 'npm run x'` still names x. Make's `$(MAKE)` is make.
	for (const segment of body.replace(/\$[({]MAKE[)}]/g, "make").replace(/["'\\]/g, " ").split(/[;&|()\r\n]+/)) {
		const words = segment.trim().split(/\s+/).filter(Boolean);
		for (let i = 0; i < words.length; i++) {
			// A recipe line's own prefixes (`@npm run x`), a path (`./node_modules/.bin/npm`) and a Windows shim name the same runner.
			const runner = words[i].replace(/^[@+-]+/, "").split(/[\\/]/).pop()!.replace(/\.(cmd|exe)$/i, "");
			if (!RUNNERS.has(runner)) continue;
			const rest = words.slice(i + 1);
			if (runner === "make") {
				if (rest.some((w) => w.startsWith("-") || w.includes("=") || !NAME.test(w))) return undefined;
				const targets = rest.length ? rest : defaultTarget ? [defaultTarget] : undefined;
				if (!targets) return undefined;
				calls.push(...targets.map((name) => ({ kind: "make" as const, name })));
			} else {
				const run = rest[0] === "run" || rest[0] === "run-script";
				const name = run ? rest[1] : runner === "npm" ? NPM_RUNS.get(rest[0] ?? "") : rest[0];
				if (!name || !NAME.test(name)) return undefined;
				calls.push({ kind: "npm", name });
			}
			break; // the rest of the segment is the call's own arguments
		}
	}
	return calls;
}

/** package.json `scripts`, each with npm's `pre<name>` and `post<name>`, which `npm run <name>` runs too. Undefined: no usable file. */
function npmScripts(text: string | undefined): Map<string, Script> | undefined {
	let scripts: unknown;
	try {
		scripts = text === undefined ? undefined : JSON.parse(text)?.scripts;
	} catch {
		return undefined; // a package.json crew cannot parse gives no commands
	}
	if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return undefined;
	const raw = new Map(Object.entries(scripts as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"));
	return new Map([...raw].map(([name, body]) => [name, { body: [raw.get(`pre${name}`), body, raw.get(`post${name}`)].filter((b) => b !== undefined).join("\n"), before: [] }]));
}

/**
 * Simple Makefile targets (`name:` at the start of a line, not a special `.TARGET`, not an assignment), each with its recipe and every
 * variable assignment in the file (a recipe's `$(CURL)` is checked as what it names). An `include` or `define` refuses the whole file,
 * and a target defined twice refuses that target: crew cannot see all that runs.
 */
function makeTargets(text: string | undefined): { targets: Map<string, Script>; first?: string } | undefined {
	if (text === undefined) return undefined;
	const lines = text.split(/\r?\n/);
	if (lines.some((l) => /^\s*(-?include|sinclude|define)\b/.test(l))) return undefined;
	const rules = new Map<string, { recipe: string[]; prereqs: string[] }>();
	const twice = new Set<string>();
	const vars: string[] = [];
	let current: string[] | undefined;
	let first: string | undefined;
	for (const line of lines) {
		if (line.startsWith("\t")) {
			(current ?? vars).push(current ? line.slice(1) : line); // outside a rule (a continued assignment): checked with every recipe
			continue;
		}
		const rule = /^([A-Za-z0-9_.-]+)\s*::?(?![:=])(.*)$/.exec(line);
		if (rule && !rule[2].includes("=")) {
			const [prereqs, inline] = rule[2].split(/;(.*)/);
			if (rules.has(rule[1])) twice.add(rule[1]);
			current = inline?.trim() ? [inline] : [];
			rules.set(rule[1], { recipe: current, prereqs: prereqs.trim().split(/\s+/).filter(Boolean) });
			if (!rule[1].startsWith(".")) first ??= rule[1];
			continue;
		}
		if (!line.trim() || line.trim().startsWith("#")) continue; // a blank line or a comment does not end a recipe
		vars.push(line); // an assignment, a continued line, a directive: checked with every recipe
		current = undefined;
	}
	const targets = new Map<string, Script>();
	for (const [name, r] of rules) {
		if (name.startsWith(".") || twice.has(name)) continue;
		targets.set(name, { body: [...vars, ...r.recipe].join("\n"), before: r.prereqs.filter((p) => rules.has(p)) });
	}
	return { targets, first };
}

/**
 * The accepted commands for these files, in order: package.json's, then the Makefile's, at most MAX_REPO_COMMANDS. A script that runs
 * other scripts is accepted only when each of them is accepted on its own and runs no script itself: one level deep, as `npm run`'s
 * `pre`/`post` and make's prerequisites count as runs.
 */
export function repoScriptCommands(files: { packageJson?: string; makefile?: string }, rules: Rules): string[] {
	const npm = npmScripts(files.packageJson);
	const make = makeTargets(files.makefile);
	const find = (c: Call) => (c.kind === "npm" ? npm?.get(c.name) : make?.targets.get(c.name));
	const subst = (c: Call) => (c.kind === "npm" ? NPM_SUBST : MAKE_SUBST);
	/** What the script runs, if its body is clean and crew can follow every call; else undefined. */
	const runs = (c: Call): Call[] | undefined => {
		const s = find(c);
		const calls = s && clean(rules, s.body, subst(c)) ? scriptCalls(s.body, make?.first) : undefined;
		return calls && [...calls, ...(s?.before ?? []).map((name) => ({ kind: "make" as const, name }))];
	};
	const accepted = (c: Call) => runs(c)?.every((inner) => runs(inner)?.length === 0) ?? false;
	const out: string[] = [];
	for (const name of npm?.keys() ?? []) if (NAME.test(name) && accepted({ kind: "npm", name })) out.push(`npm run ${name}`);
	if (npm?.has("test") && accepted({ kind: "npm", name: "test" })) out.push("npm test");
	for (const name of make?.targets.keys() ?? []) if (NAME.test(name) && accepted({ kind: "make", name })) out.push(`make ${name}`);
	return out.filter((c) => c.length <= MAX_REPO_COMMAND_CHARS).slice(0, MAX_REPO_COMMANDS);
}

/** A file in commit `sha`, or undefined when it is not there, is not a plain file, or is over MAX_FILE_BYTES. Reads the object store only. */
async function fileAt(repo: string, sha: string, file: string): Promise<string | undefined> {
	const listed = await run("git", ["ls-tree", "-l", sha, "--", file], repo);
	const size = /^100(644|755) blob [0-9a-f]+ +(\d+)\t/.exec(listed)?.[2];
	if (size === undefined || Number(size) > MAX_FILE_BYTES) return undefined;
	return run("git", ["show", `${sha}:${file}`], repo);
}

/**
 * The repo's script commands at its start commit `sha`, judged by the gate rules of the northernaut-pi checkout (CREW_PI_REPO), as the
 * durable engine loads them. No rules, no commit, or a git error: none (fail closed). `piRepo`: for tests.
 */
export async function repoCommandsAt(repo: string, sha: string, piRepo = piRepoDir()): Promise<string[]> {
	let rules: GateRules;
	try {
		rules = await loadGateRules(join(piRepo, "extensions", "lib", "gate-rules.ts"));
	} catch {
		return []; // no gate to judge the bodies with: allow none
	}
	try {
		if (!/^[0-9a-f]{40}$/.test(sha)) return [];
		return repoScriptCommands({ packageJson: await fileAt(repo, sha, "package.json"), makefile: await fileAt(repo, sha, "Makefile") }, rules);
	} catch {
		return []; // git could not read the commit: allow none
	}
}
