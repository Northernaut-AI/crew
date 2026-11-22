/**
 * The judge's plain shape (#208, ADR 0023, #221), fail closed: a denylist that shell syntax gets past is no list, so the judge may grant
 * only a command of a plain shape (`notPlain`); `commandStop` in src/list-stops.ts then checks the stop words on every word. Moved here
 * from src/list-stops.ts for its file limit (fix round 4).
 *
 * Programs are an allowlist (fix round 5): the command word of every part, in both readings, and of every segment of a quoted argument
 * that could be a command line, must be a program crew knows (`PROGRAMS`), in one of its plain forms. The interpreters on it keep their
 * allowlist of forms (fix round 4, review I1). Any other program, a wrapper in front, a pipe into an interpreter, or anything crew
 * cannot read is not plain.
 */

import { allowedScriptName } from "./repo-scripts.ts";

const SHELLS = ["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "pwsh", "powershell", "cmd"];
/** Shells and wrappers, as any word: never plain. */
const SHELL_WORDS = new Set([...SHELLS, "eval", "exec", "xargs", "env", "sudo", "doas", "nohup", "time", "timeout", "nice", "builtin"]);
/** The interpreters on the program list: code from a pipe into one is not plain. */
const INTERPRETERS = new Set(["node", "python", "python3", "deno", "bun"]);
/** The Python tool modules `python -m` may run (review M1, fix round 5): no server, no archive tool, no file rewriter, no runner of other code (coverage, tox, nox). */
const PY_MODULES = new Set(["pytest", "unittest", "mypy", "ruff", "black", "flake8", "pylint"]);
const VERSION_FLAGS = new Set(["--version", "-V", "--help"]);

/** The repo's own script names (`<pm> run <name>`): those the repo-scripts rule grants (src/repo-scripts.ts), from a job's `repoCommands`. */
export type ScriptNames = readonly string[];
export const scriptNames = (repoCommands: readonly string[] = []): string[] => repoCommands.flatMap((c) => /^npm run ([\w:.-]+)$/.exec(c)?.[1] ?? (c === "npm test" ? ["test"] : []));

/** A word as a program name: lower case, no folder, no `.exe`, `.cmd`, `.bat` or `.com` (`python3.12` stays itself: not on the list). */
const programName = (word: string): string => word.toLowerCase().split(/[\\/]/).at(-1)!.replace(/\.(exe|cmd|bat|com)$/, "");
const SYNTAX = /['"\\$`(){}<>*?[!#~]/;

/** One part of a command: its words, whether a pipe feeds it (`a | b`: b), and whether it is the bare reading's (its words cut at spaces in quotes). */
type Part = { words: string[]; piped: boolean; bare?: true };
/** The parts of a plain command (split on `&&`, `||`, `;`, `|`, `&`), each as its words. */
const partsOf = (command: string): Part[] => {
	const bits = command.split(/(&&|\|\||;|\||&)/);
	return bits.flatMap((b, i) => (i % 2 ? [] : [{ words: b.trim().split(/\s+/).filter(Boolean), piped: bits[i - 1] === "|", bare: true as const }]));
};

/**
 * A command as the shell reads it (#221): its parts, each as its words with the double quotes taken off, or why crew cannot read it.
 * Outside quotes no SYNTAX character but `"`; inside, literal text only: no `$`, no backtick, and no backslash but `\"` and `\\`.
 */
function shellParts(command: string): Part[] | string {
	const parts: Part[] = [{ words: [], piped: false }];
	let word: string | undefined;
	let quoted = false;
	const end = () => { if (word !== undefined) parts.at(-1)!.words.push(word); word = undefined; }; // the word so far ends
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (quoted) {
			if (c === '"') quoted = false;
			else if (c === "\\" && (command[i + 1] === '"' || command[i + 1] === "\\")) word += command[++i];
			else if (c === "$" || c === "`" || c === "\\") return `it has shell syntax crew does not read (${c} in quotes)`;
			else word += c;
		} else if (c === '"') [quoted, word] = [true, word ?? ""];
		else if (c === " ") end();
		else if ("&|;".includes(c)) {
			end();
			const double = command[i + 1] === c && c !== ";";
			if (double) i++; // `&&`, `||`
			parts.push({ words: [], piped: c === "|" && !double });
		} else if (SYNTAX.test(c)) return `it has shell syntax crew does not read (${c})`;
		else word = (word ?? "") + c;
	}
	if (quoted) return "it has a quote that is not closed";
	end();
	return parts;
}

/**
 * The redirects the gate reads as harmless (`HARMLESS_REDIRECT` in northernaut-pi extensions/lib/gate-rules.ts, #341): `2>&1`,
 * `2>/dev/null` and `>/dev/null`, each a word of its own after a space. They write to no file, so the judge reads the command without them.
 */
const HARMLESS_REDIRECT = /(?<= )(2>&1|2?> *\/dev\/null)(?=[ ;&|]|$)/g;
/**
 * `command` with each harmless redirect outside double quotes blanked (#341). Text in double quotes stays, with the quote rules of
 * `shellParts` (`\"` and `\\` are literal there): a file may be named `k 2>&1 x`.
 */
export function withoutHarmlessRedirects(command: string): string {
	let masked = "";
	let quoted = false;
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (quoted && c === "\\" && (command[i + 1] === '"' || command[i + 1] === "\\")) {
			masked += "__";
			i++;
		} else {
			if (c === '"') quoted = !quoted;
			masked += quoted || c === '"' ? "_" : c;
		}
	}
	let out = command;
	for (const m of masked.matchAll(HARMLESS_REDIRECT)) out = out.slice(0, m.index) + " ".repeat(m[0].length) + out.slice(m.index + m[0].length);
	return out;
}

/**
 * The parts of a command in both readings: the shell's (`shellParts`), and the words with every quote and backslash taken out, split on
 * the separators anywhere. A word must pass in both, so a quote that another shell reads otherwise (PowerShell keeps `\` literal) hides
 * no word. Or why the command is not of a plain shape.
 */
function readings(original: string): Part[] | string {
	if (/[^\x20-\x7e]/.test(original)) return "it has a character outside printable ASCII (a newline, a tab, another script)";
	const command = withoutHarmlessRedirects(original);
	const shell = shellParts(command);
	if (typeof shell === "string") return shell;
	if (shell.some((p) => !p.words.length)) return "it has an empty part";
	return [...shell, ...partsOf(bare(command)).filter((p) => p.words.length)];
}
export const bare = (command: string): string => command.replace(/["\\]/g, "");
/** The words of each part of a command `notPlain` passed, in both readings. */
export const plainWords = (command: string): string[][] => {
	const parts = readings(command);
	if (typeof parts === "string") throw new Error(`not a plain shape: ${parts}`);
	return parts.map((p) => p.words);
};

/** A path in the project: relative, no `..`, no root, home, drive, URL or `data:`. A script file: also a `.` or a `/` in it. */
const projectPath = (word: string) => !word.startsWith("-") && !/^([/\\~]|[A-Za-z]:)/.test(word) && !word.includes(":") && !word.split(/[\\/]/).includes("..");
const projectScript = (word: string) => /[./]/.test(word) && projectPath(word);
/** A plain argument: a project path, or a flag with no `=` value (fix round 4). */
const plainArg = (word: string) => (word.startsWith("-") ? !word.includes("=") && !word.includes(":") : projectPath(word));

/** A program's plain forms: its arguments (after the command word) and the repo's own script names; true: plain. */
type Form = (args: string[], scripts: ScriptNames) => boolean;
const anyArgs: Form = () => true;
const plainArgs: Form = (args) => args.every(plainArg);
/** `credential` or a `credential-<helper>` subcommand of git: it reads or writes a stored login. */
export const CREDENTIAL_SUB = /^credential(-|$)/i;
const without = (bad: RegExp): Form => (args) => !args.some((a) => bad.test(a));
const sub = (subs: string[], rest: Form = plainArgs): Form => ([first, ...args], scripts) => subs.includes(first ?? "") && rest(args, scripts);
const both = (a: Form, b: Form): Form => (args, scripts) => a(args, scripts) && b(args, scripts);
/** A script `<pm> run <name>` may run: one the repo-scripts rule grants by name (build, lint, test, ...), or one it granted this job. */
const grantedScript = (name: string | undefined, scripts: ScriptNames) => name !== undefined && (allowedScriptName(name) || scripts.includes(name));
/** npm, pnpm, yarn: `test`, or `run <granted script>` (pnpm and yarn also without `run`), with plain arguments. */
const packageManager = (shorthand: boolean): Form => ([first, ...args], scripts) => {
	if (first === "test") return args.every(plainArg);
	if (first === "run") return grantedScript(args[0], scripts) && args.slice(1).every(plainArg);
	return shorthand && grantedScript(first, scripts) && args.every(plainArg);
};
/**
 * git: the stop list (src/list-stops.ts `partStop`) refuses its writes outside the tree and `-c`; here, the options that run a program, and
 * `git credential` and every `git credential-*` helper (store, cache, osxkeychain, manager, libsecret, ...), which print a stored login (re-review I2).
 */
const git: Form = (args) => !args.some((a) => /^(-x|--exec(=|$)|-O|--open-files-in-pager|--upload-pack|--receive-pack|--extcmd|--tool|--ext-diff)/.test(a) || ["difftool", "mergetool", "bisect"].includes(a) || CREDENTIAL_SUB.test(a));
/** gh: its read forms only (`gh pr view`, `gh run list`, ...). Never `gh auth` in any form, nor an option that prints a token or secret (review I6). */
const gh: Form = (args) => {
	const [group, action] = args;
	if (group === "auth" || args.some((a) => /^--show-(token|secret)/.test(a))) return false;
	return group === "status" || (["pr", "issue", "run", "repo", "release", "workflow"].includes(group ?? "") && ["view", "list", "status", "diff", "checks"].includes(action ?? ""));
};

/**
 * The forms an interpreter may take (fix round 4, review I1), `args` after the interpreter word `name`; true: plain. Every other
 * option, a URL or `data:` operand, or a form not here is not plain.
 */
function interpreterForm(name: string, args: string[], scripts: ScriptNames): boolean {
	if (args.length === 1 && VERSION_FLAGS.has(args[0])) return true;
	const [first, ...rest] = args;
	switch (name) {
		case "node":
			return first === "--test" ? rest.every(projectPath) : first !== undefined && projectScript(first) && rest.every(plainArg);
		case "python":
		case "python3":
			return first === "-m" ? PY_MODULES.has(rest[0] ?? "") && rest.slice(1).every(plainArg) : first !== undefined && projectScript(first) && rest.every(plainArg);
		case "bun":
			if (first === "run") return rest.length === 1 && grantedScript(rest[0], scripts);
			return first === "test" && rest.every(projectPath);
		case "deno":
			return (first === "test" || first === "check") && rest.every(projectPath);
		default:
			return false;
	}
}
const interpreter = (name: string): Form => (args, scripts) => interpreterForm(name, args, scripts);

/**
 * The programs crew knows (#221 fix round 5): a command word not here is not plain, whatever its arguments. Each has the forms that
 * are plain; the stop list (`partStop`) still checks every word after.
 */
const PROGRAMS = new Map<string, Form>([
	...["ls", "cat", "head", "tail", "wc", "od", "hexdump", "xxd", "grep", "diff", "uniq", "cut", "tr", "echo", "printf", "pwd", "which", "test", "true", "false", "cd"].map((p) => [p, anyArgs] as const),
	["rg", without(/^--(pre|hostname-bin)/)], // the programs rg runs on each file
	["sort", without(/^--compress-program/)],
	["find", without(/^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/)],
	["git", git], ["gh", gh],
	["npm", packageManager(false)], ["pnpm", packageManager(true)], ["yarn", packageManager(true)],
	...["node", "python", "python3", "deno", "bun"].map((p) => [p, interpreter(p)] as const),
	...["tsc", "eslint", "prettier", "vitest", "jest", "ruff", "mypy"].map((p) => [p, plainArgs] as const),
	["pytest", both(plainArgs, without(/^-p$/))], // `-p <module>` loads a plugin by name
	["go", sub(["test", "vet", "build"], both(plainArgs, without(/^-{1,2}(exec|toolexec|vettool|overlay)$/)))],
	["cargo", sub(["test", "build", "clippy", "fmt"], both(plainArgs, without(/^(--config|-Z)$/)))],
]);

/**
 * Why one part (its words) is not plain, or undefined: its command word must be a program crew knows (`PROGRAMS`), not a path, in
 * one of its forms, with no pipe into an interpreter; and a quoted argument that could be a command line (`--run "X=1 node -e 1"`,
 * `"(node -e 1)"`) passes the same check on each of its segments. When crew cannot tell, not plain.
 */
function partWhy(words: string[], scripts: ScriptNames, piped: boolean): string | undefined {
	const [cmd, ...args] = words;
	if (/[\\/]/.test(cmd)) return "its command word is a path";
	const name = programName(cmd);
	const form = PROGRAMS.get(name);
	if (!form) return `${cmd} is not a program crew knows as plain (fix round 5: see PROGRAMS in src/plain-shape.ts)`;
	if (piped && INTERPRETERS.has(name)) return `${cmd} reads code from a pipe`;
	if (!form(args, scripts)) return `${cmd} runs in a form crew does not read as plain: only --version or --help, a script file of the project, node --test, python -m with a test or lint tool, bun or deno test, deno check, a repo script, and the read forms of git and gh`;
	for (const w of args) {
		const why = quotedCommandWhy(w, scripts);
		if (why) return why;
	}
	return undefined;
}
/** A quoted argument that could be a command line: each segment's first word passes `partWhy` (`X=1` and `(node` fail it). A path with a space is a path. */
function quotedCommandWhy(word: string, scripts: ScriptNames): string | undefined {
	if (!/[\s;&|]/.test(word) || (/^[^\s]*[\\/]/.test(word) && !/[;&|]/.test(word))) return undefined;
	for (const seg of word.split(/&&|\|\||[;&|]/)) {
		const ws = seg.trim().split(/\s+/).filter(Boolean);
		// A word with a `-` first (`--- diff:`) is no program; any other is read as one (`X=1`, `(node` too), since crew cannot tell.
		if (!ws.length || ws[0].startsWith("-")) continue;
		const why = partWhy(ws, scripts, false);
		if (why) return `a quoted argument could run a program (${word.slice(0, 60)}): ${why}`;
	}
	return undefined;
}

/**
 * Why a command is not of a plain shape, or undefined: printable ASCII only; no single quote, backslash, `$`, backtick, bracket, brace,
 * redirect (but the harmless ones, `withoutHarmlessRedirects`, #341), glob, `!`, `#` or `~` outside double quotes, and a double-quoted argument of literal text only (`shellParts`, #221); no shell
 * or wrapper (SHELL_WORDS) as any word; and each part, in both readings, a program crew knows in a plain form (`partWhy`, fix round 5).
 * Anything else parks.
 */
export function notPlain(command: string, scripts: ScriptNames = []): string | undefined {
	const parts = readings(command);
	if (typeof parts === "string") return parts;
	const wrapper = parts.flatMap((p) => p.words).find((w) => SHELL_WORDS.has(programName(w)));
	if (wrapper) return `it runs another shell or a wrapper (${wrapper})`;
	for (const p of parts) {
		const why = partWhy(p.words, scripts, p.piped);
		if (why) return why;
	}
	return undefined;
}
