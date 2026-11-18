/**
 * Objective checks are model-written, so only NON-EXECUTING checks are allowed: file tests, grep,
 * read-only git, and shell syntax checks (`bash -n`, which parses a script without running it).
 * Nothing that runs repository code (scripts, test runners, package managers) is accepted: such code
 * could write outside the trial or reach the network, and no sandbox here can stop it.
 * Checks run without a shell, inside the trial worktree, with a timeout.
 * One exception (#187): in a sandboxed trial, TEST_CHECK runs the repo's test command, in its own container, never on the host.
 */

/** The check "the repo's test command passes". Allowed only when the trial runs in a sandbox. */
export const TEST_CHECK = "crew-test-command";

const SHELL_SYNTAX = /[;|&<>`$(){}\r\n\\]/;
/** A repo-relative path: no absolute paths, drive letters, `..`, or option-looking words. */
const REL_PATH = /^(?!-)(?!\/)(?![A-Za-z]:)(?!.*(^|\/)\.\.(\/|$))[\w@%+=,.\/-]+$/;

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

const GREP_FLAGS = new Set(["-q", "-n", "-E", "-F", "-i", "-c", "-l", "-v", "-w", "-x", "-qE", "-qF", "-qi", "-nE", "-qiE"]);
const GIT_READ = new Set(["diff", "status", "log", "ls-files", "show"]);
const GIT_FLAGS = new Set(["--check", "--stat", "--name-only", "--name-status", "--oneline", "--porcelain", "--short", "-s", "--quiet", "--exit-code", "--"]);

const ALLOWED: ((w: string[]) => boolean)[] = [
	// test -f README.md
	(w) => w[0] === "test" && w.length === 3 && /^-[fdxse]$/.test(w[1]) && REL_PATH.test(w[2]),
	// grep [flags] PATTERN FILE...   (pattern is free text; every following word must be a repo path)
	(w) => {
		if (w[0] !== "grep") return false;
		let i = 1;
		while (i < w.length && w[i].startsWith("-")) {
			if (!GREP_FLAGS.has(w[i])) return false;
			i++;
		}
		const files = w.slice(i + 1);
		return i < w.length && files.length > 0 && files.every((f) => REL_PATH.test(f));
	},
	// bash -n FILE / sh -n FILE: parse only, never executes
	(w) => (w[0] === "sh" || w[0] === "bash") && w.length === 3 && w[1] === "-n" && REL_PATH.test(w[2]),
	// read-only git with a small flag set; revisions like HEAD~1 or main are allowed as words
	(w) => w[0] === "git" && GIT_READ.has(w[1] ?? "") && w.slice(2).every((x) => (x.startsWith("-") ? GIT_FLAGS.has(x) : /^[\w@~^.\/-]+$/.test(x) && !x.includes(".."))),
];

/** Undefined when the check may run; otherwise the reason it is refused. `sandbox`: the trial runs in a sandbox and the repo has a test command. */
export function validateCheck(command: string, sandbox = false): string | undefined {
	if (!command.trim()) return "empty check";
	if (command.trim() === TEST_CHECK) return sandbox ? undefined : `${TEST_CHECK} runs repository code: allowed only when the trial runs in a sandbox and the repo has a test command`;
	if (SHELL_SYNTAX.test(command)) return `check uses shell syntax: ${command}`;
	const words = splitArgs(command);
	if (!ALLOWED.some((ok) => ok(words))) return `check not allowed (only file tests, grep, read-only git, sh -n): ${command}`;
	return undefined;
}
