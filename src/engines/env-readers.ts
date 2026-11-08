/**
 * Commands that read the process environment (#205), for both engines' gate (`needsJev` in durable-gate.ts): such a command never goes
 * to Jev. Imports nothing: the Claude Code step's gate snapshot copies this file next to durable-gate.ts (src/engines/claude.ts).
 */

/** Shells, and interpreters that run a here-string or here-document (`tclsh <<< ...`, `python3 <<EOF`). */
const SHELLS = /^(sh|bash|zsh|dash|ksh|fish|pwsh|powershell|cmd)$/;
const INTERPRETERS = /^(tclsh|wish|python\d*(\.\d+)?|node|perl|ruby|php|lua|rscript|deno|bun|awk|gawk)$/;
/** Programs that run the next word as a command (their options and a number, `timeout 5`, come first). */
const WRAPPERS = new Set(["sudo", "exec", "command", "nohup", "xargs", "time", "nice", "timeout", "stdbuf", "busybox", "builtin", "doas"]);
/** Shell words after which a command starts. */
const KEYWORDS = new Set(["{", "then", "do", "else", "elif", "if", "while", "until", "!"]);
/** Operators after which a command starts; `|` and `|&` also feed it on stdin. */
const STARTS = new Set(["|", "|&", ";", "&&", "||", "&", "(", "\n", "`", "$("]);

type Token = { op: string } | { word: string; raw: string };

/**
 * A command's words as the shell reads them, quotes and backslashes dropped (`e'nv'`, `pr\intenv`); `raw` keeps the backslashes, for a
 * Windows path (`C:\bin\env.exe`). Operators come as `{ op }`: the command separators, `(`, `)`, a backtick, `$(`, and the redirections.
 */
function lex(command: string): Token[] {
	const out: Token[] = [];
	let word = "";
	let raw = "";
	let open = false;
	const end = () => {
		if (open) out.push({ word, raw });
		word = raw = "";
		open = false;
	};
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		const two = command.slice(i, i + 2);
		const three = command.slice(i, i + 3);
		if (c === "'") {
			const j = command.indexOf("'", i + 1);
			const part = command.slice(i + 1, j < 0 ? undefined : j);
			word += part;
			raw += part;
			open = true;
			i = j < 0 ? command.length : j;
		} else if (c === '"') {
			let j = i + 1;
			for (; j < command.length && command[j] !== '"'; j++) {
				if (command[j] === "\\" && j + 1 < command.length) raw += command[j++];
				word += command[j];
				raw += command[j];
			}
			open = true;
			i = j;
		} else if (c === "\\") {
			if (command[i + 1] !== "\n") (word += command[i + 1] ?? ""), (raw += c + (command[i + 1] ?? ""));
			open = command[i + 1] !== "\n" || open;
			i++;
		} else if (c === " " || c === "\t" || c === "\r") end();
		else if (three === "<<<" || ["|&", "||", "&&", "<<", ">>", ">&", "&>", "$("].includes(two)) {
			end();
			out.push({ op: three === "<<<" ? three : two });
			i += three === "<<<" ? 2 : 1;
		} else if ("|&;()<>\n`".includes(c)) {
			end();
			out.push({ op: c });
		} else {
			word += c;
			raw += c;
			open = true;
		}
	}
	end();
	return out;
}

const REDIRECT = /^(<|>|<<|<<<|>>|>&|&>)$/;
/** A program's name: its last path part, in lower case, with no `.exe`, from the word and from the raw word. */
const programOf = (t: { word: string; raw: string }) => [t.word, t.raw].map((w) => w.replace(/^.*[\\/]/, "").toLowerCase().replace(/\.exe$/, ""));

/** Whether one command line, as tokens, starts a program that reads the environment (`readsEnv`'s word rules). */
function readsEnvWords(tokens: Token[]): boolean {
	let start = true; // a command may start at this word
	let piped = false; // the command that starts here reads a pipe
	let skipTarget = false;
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i];
		if ("op" in t) {
			if (STARTS.has(t.op)) (start = true), (piped = t.op === "|" || t.op === "|&");
			skipTarget = REDIRECT.test(t.op);
			continue;
		}
		if (skipTarget) {
			skipTarget = false;
			continue;
		}
		const names = programOf(t);
		const is = (re: RegExp | string) => names.some((n) => (typeof re === "string" ? n === re : re.test(n)));
		if (!start) {
			if (/^-(exec|execdir|ok)$/.test(t.word)) start = true; // find runs the next word
			continue;
		}
		if (KEYWORDS.has(t.word) || /^[A-Za-z_]\w*=/.test(t.word)) continue; // still a command position: `{ set; }`, `FOO=1 env`
		// The simple command from here: its words, up to the next separator (redirections and their targets left out).
		const args: string[] = [];
		const ops: string[] = [];
		for (let j = i + 1; j < tokens.length; j++) {
			const a = tokens[j];
			if ("op" in a) {
				if (STARTS.has(a.op) || a.op === ")") break;
				ops.push(a.op);
				if (REDIRECT.test(a.op)) j++;
			} else args.push(a.word);
		}
		const next = "word" in (tokens[i + 1] ?? {}) ? (tokens[i + 1] as { word: string }).word : undefined;
		if (is(/^(env|printenv|compgen)$/)) return true;
		if (is("set") && (!next || !/^[-+]/.test(next))) return true;
		if (is(/^(export|declare|typeset)$/) && !(next && /^[A-Za-z_]\w*(=|$)/.test(next))) return true;
		if (is("ps") && args.some((a) => /e/i.test(a))) return true;
		if (is("jq") && args.some((a) => /\benv\b|\$ENV\b/.test(a))) return true;
		if (is("cmake") && args.some((a) => a.toLowerCase() === "environment")) return true;
		if (is(/^(npm|pnpm|yarn)$/) && /^(run|run-script)? ?env$/.test(args.filter((a) => !a.startsWith("-")).slice(0, 2).join(" "))) return true;
		if (is(SHELLS)) {
			if (piped || args.includes("-s") || ops.some((o) => o === "<<" || o === "<<<")) return true;
			// `bash -c '<script>'`, `bash -lc ...`, `cmd /c ...`: the script is a command line of its own.
			const c = args.findIndex((a) => /^-[a-z]*c$/i.test(a) || /^\/[ck]$/i.test(a));
			if (c >= 0 && readsEnv(/^\//.test(args[c]) ? args.slice(c + 1).join(" ") : (args[c + 1] ?? ""))) return true;
		}
		if (is(INTERPRETERS) && (piped || ops.some((o) => o === "<<" || o === "<<<")) && !args.some((a) => !a.startsWith("-"))) return true;
		if (names.some((n) => WRAPPERS.has(n)) || is("env")) {
			// The wrapped program starts after the wrapper's options and a number (`sudo -E env`, `timeout 5 env`, `nice -n 5 set`).
			let j = i + 1;
			while (j < tokens.length && "word" in tokens[j] && (/^-/.test((tokens[j] as { word: string }).word) || /^\d+\w?$/.test((tokens[j] as { word: string }).word))) j++;
			i = j - 1;
			continue;
		}
		start = false;
		piped = false;
	}
	return false;
}

/**
 * Whether a command reads the process environment (#205): Jev's question is about damage only, so it rates printing a secret as safe.
 * A second net: since #205 a step's environment holds no secret (`withoutSecrets`), and a built name (`'e'+'nv'`) passes this check
 * (ADR 0022 says why only a sandbox closes that). The words are read as the shell reads them (`lex`), and count only where a command
 * starts: at the line's start, after `|`, `|&`, `;`, `&&`, `||`, `&`, `(`, `{`, `then`, `do`, `else`, a newline, a backtick or `$(`,
 * after a wrapper (`sudo`, `exec`, `command`, `nohup`, `xargs`, `time`, ...), after find's `-exec`, and inside a shell's `-c` script:
 * - `env`, `printenv`, `compgen`; `set` not followed by an option; `export`, `declare` and `typeset` not followed by a name;
 * - `ps` with any word that has an `e` or `E`; `jq` with `env` or `$ENV`; `cmake -E environment`; `npm run env`;
 * - a shell fed on stdin (`| sh`, `|& sudo bash`, `sh -s`, `<<<` or `<<`), and an interpreter with no script fed so;
 * - anywhere, in the command and with its quotes and backslashes dropped: PowerShell's `env:`; a `/proc/` path naming `env` or a glob;
 *   `process.env` (also `process["env"]`, `require("process").env`, `{ env } = process`), `environ` as a word (`os.environ`, awk's
 *   `ENVIRON`), `getenv`, `ENV` (Perl, Ruby, jq), `$_ENV`, `$_SERVER`, `Deno.env`.
 * So `git commit -m "Set the timeout"` and `cat README.md | grep -i set` still go to Jev. Wider than needed on purpose elsewhere: such a
 * command is refused, and a person may grant it.
 */
export function readsEnv(command: string): boolean {
	const plain = command.replace(/['"\\]/g, "");
	return readsEnvWords(lex(command)) || [command, plain].some((c) => /\benv:/i.test(c)
		|| /\/proc\/\S*(env|[*?[])/i.test(c)
		|| /process\s*(\.\s*env\b|\[\s*["'`]?env)|\)\s*\.\s*env\b|\{\s*env\s*[:},]|\benvironb?\b|getenv|\$_(ENV|SERVER)\b|Deno\s*\.\s*env/i.test(c)
		|| /\bENV\b/.test(c));
}
