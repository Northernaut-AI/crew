import { join } from "node:path";
import { gateRulesRepo } from "./gate-proof.ts";
import { type GateRules, loadGateRules } from "./engines/durable-gate.ts";
import { run } from "./run.ts";

/**
 * A repo's own build, lint and test scripts as commands the gate runs without Jev (#176, ADR 0020): `npm run <name>` for each package.json
 * script on an allowlist of names whose body is an allowlist of local tool calls, and `npm test`, read from the job's start commit, never
 * from the tree a worker can change. The gate matches them exactly (CREW_GRANTED_COMMANDS). It cuts parks for builds and linters; it is not
 * a boundary against the start commit's author, or a worker that edits the files those tools read.
 */
export const MAX_REPO_COMMANDS = 100;
export const MAX_REPO_COMMAND_CHARS = 200;
/** Far past any real package.json; a bigger file is not read (fail closed). */
const MAX_FILE_BYTES = 256 * 1024;

const NAME = /^[A-Za-z0-9][A-Za-z0-9:_.-]*$/;
/** The script names crew collects, alone or before a `:` (`lint:fix`, `test:unit`). No deploy, release, publish, migrate, seed, reset or db. */
export const SCRIPT_NAMES: readonly string[] = ["build", "lint", "format", "fmt", "check", "typecheck", "types", "test"];
export const allowedScriptName = (name: string): boolean => NAME.test(name) && SCRIPT_NAMES.some((n) => name === n || name.startsWith(`${n}:`));

/** The local tools a body may call, as their first words: each command of the body (split on `&&`) starts with one of these. */
export const TOOL_HEADS: readonly string[] = [
	"eslint", "prettier", "tsc", "vitest", "jest", "mocha", "ava", "node --test", "biome", "stylelint", "vite build", "next lint", "next build",
	"svelte-check", "vue-tsc", "ruff", "black", "pytest", "mypy", "go test", "go vet", "go build", "cargo test", "cargo build", "cargo clippy", "cargo fmt",
];
/** Shell syntax that can hide or add a command: `$`, a backtick, a pipe, `;`, a redirect, a newline; a lone `&` is checked apart (`&&` is split on). */
const SHELL = /[$`|;<>\r\n]/;
/**
 * An interpreter, and the flags after it that run code given on the command line, also combined (`-pe`, `-xc`) and in `=` form
 * (`--eval=...`): node's `-e`, `-p` and `-c` in any short cluster, python's and a shell's `-c`, perl's and ruby's `-e`, PowerShell's
 * `-c`/`-e` (`-Command`, `-EncodedCommand`), cmd's `/c` and `/k`.
 */
const INTERPRETERS: readonly [RegExp, RegExp][] = [
	[/^(node|nodejs|deno|bun)(\.exe)?$/i, /^-[a-z]*[ecp]|^--(eval|print)(=|$)/i],
	[/^python[0-9.]*(\.exe)?$/i, /^-[a-z]*c|^--command(=|$)/i],
	[/^(sh|bash|zsh|dash|ksh)(\.exe)?$/i, /^-[a-z]*c|^--command(=|$)/i],
	[/^(perl|ruby)(\.exe)?$/i, /^-[a-z]*e/i],
	[/^(pwsh|powershell)(\.exe)?$/i, /^-[a-z]*[ce]/i],
	[/^cmd(\.exe)?$/i, /^\/[ck]$/i],
];
/** A word of `words` is an interpreter, and a later word is one of its code flags. */
const runsGivenCode = (words: string[]): boolean =>
	words.some((w, i) => {
		const flags = INTERPRETERS.find(([name]) => name.test(w.split(/[\\/]/).pop() ?? ""))?.[1];
		return !!flags && words.slice(i + 1).some((f) => flags.test(f));
	});

type Rules = Pick<GateRules, "isOutbound" | "isDangerous">;
/** One command of a body: a tool call, or the script it runs (`npm run x`, `npm test`). Undefined: not allowed. */
type Part = { tool: true } | { script: string };

function part(command: string): Part | undefined {
	const words = command.trim().split(/\s+/).filter(Boolean);
	if (!words.length || words.includes("npx")) return undefined;
	if (runsGivenCode(words)) return undefined;
	if (words.length === 2 && words[0] === "npm" && words[1] === "test") return { script: "test" };
	if (words.length === 3 && words[0] === "npm" && words[1] === "run") return allowedScriptName(words[2]) ? { script: words[2] } : undefined;
	const line = words.join(" ");
	return TOOL_HEADS.some((h) => line === h || line.startsWith(`${h} `)) ? { tool: true } : undefined;
}

/** The scripts a body runs, or undefined when any of its commands is not an allowed tool call or script run, or the gate flags it. */
export function bodyRuns(body: string, rules: Rules): string[] | undefined {
	try {
		if (SHELL.test(body) || body.replaceAll("&&", "").includes("&") || rules.isOutbound(body) || rules.isDangerous(body)) return undefined;
	} catch {
		return undefined; // fail closed: a rule that throws refuses the script
	}
	const parts = body.split("&&").map(part);
	if (parts.some((p) => !p)) return undefined;
	return parts.flatMap((p) => (p && "script" in p ? [p.script] : []));
}

/**
 * The commands for a package.json, in its order: `npm run <name>` for each accepted script, then `npm test` when `test` is accepted, at
 * most MAX_REPO_COMMANDS. A script is accepted when its name is allowed and its body, and npm's `pre<name>` and `post<name>` that
 * `npm run` also runs, pass `bodyRuns`; a script it runs must be accepted and run no script itself (one level deep).
 */
export function repoScriptCommands(packageJson: string | undefined, rules: Rules): string[] {
	let scripts: unknown;
	try {
		scripts = packageJson === undefined ? undefined : JSON.parse(packageJson)?.scripts;
	} catch {
		return []; // a package.json crew cannot parse gives no commands
	}
	if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return [];
	const raw = scripts as Record<string, unknown>;
	/** What the script and its pre/post scripts run, or undefined when one of them is refused. */
	const runs = (name: string): string[] | undefined => {
		if (!allowedScriptName(name) || typeof raw[name] !== "string") return undefined;
		const bodies = [raw[`pre${name}`], raw[name], raw[`post${name}`]].filter((b) => b !== undefined);
		const all = bodies.map((b) => (typeof b === "string" ? bodyRuns(b, rules) : undefined));
		return all.every((r) => r) ? all.flatMap((r) => r ?? []) : undefined;
	};
	const accepted = (name: string) => runs(name)?.every((inner) => runs(inner)?.length === 0) ?? false;
	const out = Object.keys(raw).filter(accepted).map((name) => `npm run ${name}`);
	if (accepted("test")) out.push("npm test");
	return out.filter((c) => c.length <= MAX_REPO_COMMAND_CHARS).slice(0, MAX_REPO_COMMANDS);
}

/** package.json in commit `sha`, or undefined when it is not there, is not a plain file, or is over MAX_FILE_BYTES. Reads the object store only. */
async function packageJsonAt(repo: string, sha: string): Promise<string | undefined> {
	const listed = await run("git", ["ls-tree", "-l", sha, "--", "package.json"], repo);
	const size = /^100(644|755) blob [0-9a-f]+ +(\d+)\t/.exec(listed)?.[2];
	if (size === undefined || Number(size) > MAX_FILE_BYTES) return undefined;
	return run("git", ["show", `${sha}:package.json`], repo);
}

/**
 * The repo's script commands at its start commit `sha` (a full SHA), judged also by the gate rules of the northernaut-pi checkout
 * Pi runs (`gateRulesRepo`, #221), as the engines load them. No rules, or a commit git cannot read: none (fail closed). `piRepo`: for tests.
 */
export async function repoCommandsAt(repo: string, sha: string, piRepo = gateRulesRepo()): Promise<string[]> {
	let rules: GateRules;
	try {
		rules = await loadGateRules(join(piRepo, "extensions", "lib", "gate-rules.ts"));
	} catch {
		return []; // no gate to judge the bodies with: allow none
	}
	try {
		return /^[0-9a-f]{40}$/.test(sha) ? repoScriptCommands(await packageJsonAt(repo, sha), rules) : [];
	} catch {
		return []; // git could not read the commit: allow none
	}
}

/**
 * npm's own default shell for scripts (`sh`; on Windows `ComSpec`, else `cmd.exe`), set as npm_config_script_shell for a Pi engine step with
 * repo commands: env beats a project and a user `.npmrc` `script-shell`.
 */
export const npmScriptShell = (platform: NodeJS.Platform = process.platform, comSpec?: string): string => (platform === "win32" ? comSpec || "cmd.exe" : "sh");
