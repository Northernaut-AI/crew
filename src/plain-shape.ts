/**
 * The judge's plain shape (#208, ADR 0023, #221), fail closed: a denylist that shell syntax gets past is no list, so the judge may grant
 * only a command of a plain shape (`notPlain`); `commandStop` in src/list-stops.ts then checks the stop words on every word. Moved here
 * from src/list-stops.ts for its file limit (fix round 4).
 *
 * Interpreters are an allowlist of forms (fix round 4, review I1): when any word of a command names an interpreter, the part it is in
 * must be one of `INTERPRETER_FORMS`, with the interpreter as its command word. Any other option, a wrapper in front, a pipe into it,
 * or anything crew cannot read is not plain.
 */

const SHELLS = ["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "pwsh", "powershell", "cmd"];
/** Shells and wrappers, as any word: never plain. */
const SHELL_WORDS = new Set([...SHELLS, "eval", "exec", "xargs", "env", "sudo", "doas", "nohup", "time", "timeout", "nice", "builtin"]);
/** Programs that run a shell string or as another user (`flock f -c`, `watch "x"`, `su -c`, `script -c`): never plain as a command word. */
const SHELL_RUNNERS = new Set(["flock", "watch", "script", "su", "runuser", "doas", "sudo"]);
/** Programs that run the text of an argument, or a module, as code (#221). */
const INTERPRETERS = new Set(["node", "nodejs", "deno", "bun", "python", "py", "pypy", "ruby", "irb", "perl", "php", "lua", "luajit", "osascript", "rscript", "r", "tclsh", "wish", "awk", "gawk", "mawk", "nawk", "sed", "julia", "elixir", "erl", "escript", "groovy", "jshell", "swift", "kotlin", "scala"]);
/** The Python tool modules `python -m` may run (fix round 4, review M1): no server, no archive tool, no file rewriter. */
const PY_MODULES = new Set(["pytest", "unittest", "mypy", "ruff", "black", "flake8", "pylint", "coverage", "tox", "nox"]);
const VERSION_FLAGS = new Set(["--version", "-V", "--help"]);

/** The repo's own script names (`bun run <name>`): those the repo-scripts rule grants (src/repo-scripts.ts), from a job's `repoCommands`. */
export type ScriptNames = readonly string[];
export const scriptNames = (repoCommands: readonly string[] = []): string[] => repoCommands.flatMap((c) => /^npm run ([\w:.-]+)$/.exec(c)?.[1] ?? (c === "npm test" ? ["test"] : []));

/** A word as a program name: lower case, no folder, no `.exe`, `.cmd`, `.bat` or `.com`; `version` also drops a version (`python3.12`). */
const programName = (word: string, version = false): string => {
	const name = word.toLowerCase().split(/[\\/]/).at(-1)!.replace(/\.(exe|cmd|bat|com)$/, "");
	return version ? name.replace(/[\d.]+$/, "") : name;
};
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
 * The parts of a command in both readings: the shell's (`shellParts`), and the words with every quote and backslash taken out, split on
 * the separators anywhere. A word must pass in both, so a quote that another shell reads otherwise (PowerShell keeps `\` literal) hides
 * no word. Or why the command is not of a plain shape.
 */
function readings(command: string): Part[] | string {
	if (/[^\x20-\x7e]/.test(command)) return "it has a character outside printable ASCII (a newline, a tab, another script)";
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
/** A plain argument after a script or a module: a project path, or a flag with no `=` value (fix round 4). */
const plainArg = (word: string) => (word.startsWith("-") ? !word.includes("=") && !word.includes(":") : projectPath(word));

/**
 * The forms an interpreter part may take (fix round 4, review I1), `args` after the interpreter word `name`; true: plain. Every other
 * option, a URL or `data:` operand, or a form not here is not plain.
 */
function interpreterForm(name: string, args: string[], scripts: ScriptNames): boolean {
	if (args.length === 1 && VERSION_FLAGS.has(args[0])) return true;
	const [first, ...rest] = args;
	switch (name) {
		case "node":
		case "nodejs":
			return first === "--test" ? rest.every(projectPath) : first !== undefined && projectScript(first) && rest.every(plainArg);
		case "python":
		case "py":
		case "pypy":
			return first === "-m" ? PY_MODULES.has(rest[0] ?? "") && rest.slice(1).every(plainArg) : first !== undefined && projectScript(first) && rest.every(plainArg);
		case "bun":
			if (first === "run") return rest.length === 1 && scripts.includes(rest[0]);
			return first === "test" && rest.every(projectPath);
		case "deno":
			return (first === "test" || first === "check") && rest.every(projectPath);
		default:
			return false;
	}
}

/**
 * Why a part is not plain because of an interpreter, or undefined. A part with an interpreter word anywhere (also behind a wrapper crew
 * does not list, `strace node`) is plain only in one of `interpreterForm`'s forms, with the interpreter as its command word and no pipe
 * into it. `scripts`: the repo's own script names, for `bun run`. A shell runner as the command word is never plain.
 */
function codeRunner(part: Part, scripts: ScriptNames): string | undefined {
	const [cmd] = part.words;
	if (SHELL_RUNNERS.has(programName(cmd))) return `it runs a shell string or as another user (${cmd})`;
	// A quoted argument that starts a command line with an interpreter (`nix-shell --run "node -e 1"`): a program string, not a message.
	const runs = part.words.slice(1).find((w) => w.includes(" ") && w.split(/[;&|]+/).some((seg) => INTERPRETERS.has(programName(seg.trim().split(/\s+/)[0] ?? "", true))));
	if (runs) return `a quoted argument runs a program (${runs.slice(0, 60)})`;
	const at = part.words.findIndex((w) => INTERPRETERS.has(programName(w, true)));
	if (at < 0) return undefined;
	const word = part.words[at];
	if (at > 0) return `${word} is run by another word (${cmd}): only an interpreter as the command word can be plain`;
	if (part.piped) return `${word} reads code from a pipe`;
	return interpreterForm(programName(word, true), part.words.slice(at + 1), scripts) ? undefined : `${word} runs no form crew can read: only --version or --help, a script file of the project, node --test, python -m with a test or lint tool, bun or deno test, deno check, or bun run with one of the repo's own scripts`;
}

/**
 * Why a command is not of a plain shape, or undefined: printable ASCII only; no single quote, backslash, `$`, backtick, bracket, brace,
 * redirect, glob, `!`, `#` or `~` outside double quotes, and a double-quoted argument of literal text only (`shellParts`, #221); no shell
 * or wrapper (SHELL_WORDS) as any word; the command word of each part names no path; and an interpreter word anywhere only in a form
 * crew reads (`codeRunner`). The bare reading's interpreter words count only when the command has a `\"` (the PowerShell reading).
 * Anything else parks.
 */
export function notPlain(command: string, scripts: ScriptNames = []): string | undefined {
	const parts = readings(command);
	if (typeof parts === "string") return parts;
	const wrapper = parts.flatMap((p) => p.words).find((w) => SHELL_WORDS.has(programName(w)));
	if (wrapper) return `it runs another shell or a wrapper (${wrapper})`;
	if (parts.some((p) => p.words[0].includes("/"))) return "its command word is a path";
	// Without `\"` the bare reading only cuts a quoted message (`git commit -m "use node"`), which names no program.
	for (const p of parts.filter((x) => !x.bare || command.includes('\\"'))) {
		const why = codeRunner(p, scripts);
		if (why) return why;
	}
	return undefined;
}
