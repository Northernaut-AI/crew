/**
 * Objective checks the coach proposes are model-written commands, so they are held to a strict
 * allowlist and run without a shell, inside the trial worktree, with a timeout.
 */

const SHELL_SYNTAX = /[;|&<>`$(){}\r\n\\]/;

/** Splits a command into words, honouring simple quotes (no escapes, no expansion). */
export function splitArgs(command: string): string[] {
	const words: string[] = [];
	let cur = "";
	let quote: string | undefined;
	let inWord = false;
	for (const ch of command.trim()) {
		if (quote) {
			if (ch === quote) quote = undefined;
			else cur += ch;
		} else if (ch === "'" || ch === '"') {
			quote = ch;
			inWord = true;
		} else if (/\s/.test(ch)) {
			if (inWord) words.push(cur);
			cur = "";
			inWord = false;
		} else {
			cur += ch;
			inWord = true;
		}
	}
	if (inWord) words.push(cur);
	return words;
}

const ALLOWED: ((w: string[]) => boolean)[] = [
	(w) => w[0] === "test" && /^-[fdxse]$/.test(w[1] ?? "") && w.length === 3,
	(w) => w[0] === "grep",
	(w) => (w[0] === "sh" || w[0] === "bash") && ((w[1] === "-n" && w.length === 3) || (/^(\.\/)?scripts\/[\w.-]+\.sh$/.test(w[1] ?? "") && w.length === 2)),
	(w) => w[0] === "node" && w[1] === "--test",
	(w) => ["npm", "bun", "pnpm"].includes(w[0]) && (w[1] === "test" || (w[1] === "run" && /^(test|lint|typecheck|build)$/.test(w[2] ?? ""))),
	(w) => w[0] === "git" && /^(diff|status|log|ls-files|show)$/.test(w[1] ?? "") && !w.some((x) => /^--(output|ext-diff|textconv|exec)/.test(x)),
];

/** Undefined when the check may run; otherwise the reason it is refused. */
export function validateCheck(command: string): string | undefined {
	if (!command.trim()) return "empty check";
	if (SHELL_SYNTAX.test(command)) return `check uses shell syntax: ${command}`;
	const words = splitArgs(command);
	if (words.some((w) => /^(\/|[A-Za-z]:|\.\.)/.test(w) || w.includes("/../"))) return `check reaches outside the repo: ${command}`;
	if (!ALLOWED.some((ok) => ok(words))) return `check command not allowed: ${command}`;
	return undefined;
}
