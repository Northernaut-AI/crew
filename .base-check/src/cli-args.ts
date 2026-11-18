import { resolve } from "node:path";
import { optionValue } from "./ci.ts";
import { asksArgs, MAX_RESULT_CHARS } from "./flow-asks.ts";
import { FULL_SHA, type MergeMethod } from "./pr.ts";

/** Argument parsers of the commands that act on one job: moved here from src/cli.ts for its file limit. */

/** GitHub's text (a file name, a title) as a terminal may show it: no escape sequence, no other control character but tab and newline (#279). */
export function printable(text: string): string {
	return text
		.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, "") // an OSC sequence, to its end
		.replace(/\u001b\[[0-?]*[ -/]*[@-~]?/g, "") // a CSI sequence
		.replace(/\u001b[\s\S]?/g, "") // any other ESC and the byte after it
		.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}

/** Throws if the job id is missing. */
export function need(id: string | undefined): string {
	if (!id) throw new Error("job id required (see crew status)");
	return id;
}

/**
 * `crew approve` options, as `--flag value` or `--flag=value`. A missing --base value is an error, and so is an unknown option
 * (`--bsae`): either would silently open the PR against the default branch (#151).
 */
export function approveArgs(args: string[]): { id: string; base?: string; asks?: string; result?: string; post?: true; once?: true } {
	// One pass, left to right: a flag's value is taken once, so `--result "--base"` is a result, not a flag.
	const what: Record<string, [string, boolean]> = { "--base": ["a branch name", false], "--asks": ["the hash of the commands you saw (#101)", false], "--result": ["a short text: what you did or found", true] };
	const seen: Record<string, string> = {};
	const words: string[] = [];
	let post = false; // a proposal (#137): post the comment approve showed
	let once = false; // a parked job's grant for this job only: no precedent for later jobs (#180)
	for (let i = 0; i < args.length; i++) {
		if (args[i] === "--post" || args[i] === "--once") {
			if (args[i] === "--post") post = true;
			else once = true;
			continue;
		}
		const eq = args[i].startsWith("--") ? args[i].indexOf("=") : -1;
		const name = eq > 0 ? args[i].slice(0, eq) : args[i];
		const flag = what[name];
		if (!flag) {
			if (args[i].startsWith("--")) throw new Error(`unknown option ${name} (crew approve takes ${[...Object.keys(what), "--post", "--once"].join(", ")})`);
			words.push(args[i]);
			continue;
		}
		const v = eq > 0 ? args[i].slice(eq + 1) : args[++i];
		if (!v?.trim() || (!flag[1] && v.startsWith("-"))) throw new Error(`${name} needs ${flag[0]}`);
		seen[name] = v;
	}
	const id = need(words[0]);
	const { "--base": base, "--asks": asks, "--result": result } = seen;
	if (result && result.length > MAX_RESULT_CHARS) throw new Error(`--result is at most ${MAX_RESULT_CHARS} characters`);
	return { id, ...(base ? { base } : {}), ...(asks ? { asks: asksArgs(asks)[1] } : {}), ...(result ? { result } : {}), ...(post ? { post: true as const } : {}), ...(once ? { once: true as const } : {}) };
}

/** `crew reject` arguments: the job, an optional reason (the other words), and `--asks <hash>` (the panel: the refused commands it showed, #101). */
export function rejectArgs(args: string[]): { id: string; reason?: string; asks?: string } {
	const [id, ...rest] = args;
	need(id);
	// Flags only right after the job, and `--` ends them: a reason may then hold any word, `--asks` too.
	let i = 0;
	const asks = rest[0] === "--asks" ? ((i = 2), asksArgs(rest[1] ?? "")[1]) : undefined;
	const ended = rest[i] === "--";
	if (ended) i++;
	// The old order (`crew reject j1 why --asks h`) would turn the hash check into words of the reason: refuse it loudly.
	if (!ended && rest.slice(i).includes("--asks")) throw new Error("put --asks right after the job (crew reject <job> --asks <hash> [--] [reason]), or `--` before a reason that says --asks");
	const reason = rest.slice(i).join(" ");
	return { id, ...(reason ? { reason } : {}), ...(asks ? { asks } : {}) };
}

/** `crew merge` and `crew pr-ready`. The repo is never the current folder here: a merge names what it merges. */
export function prArgs(args: string[]): { repo: string; pr: number; sha?: string; method?: MergeMethod } {
	const value = (name: string) => optionValue(args, name);
	const repo = value("--repo");
	const pr = Number(value("--pr"));
	if (!repo || !(Number.isInteger(pr) && pr > 0)) throw new Error("usage: crew merge --repo <path> --pr <n> --sha <commit> [--method squash|merge|rebase]; crew pr-ready --repo <path> --pr <n>; crew fix-pr --repo <path> --pr <n> [--sha <commit>] [--reviews | --conflicts]");
	const sha = value("--sha");
	if (sha !== undefined && !FULL_SHA.test(sha)) throw new Error("--sha must be a full commit id (40 hex characters)");
	const method = value("--method");
	if (method !== undefined && !["squash", "merge", "rebase"].includes(method)) throw new Error("--method must be squash, merge or rebase");
	return { repo: resolve(repo), pr, ...(sha ? { sha } : {}), ...(method ? { method: method as MergeMethod } : {}) };
}

/** Arguments that are not options or option values (options listed take one value). */
export function positional(args: string[], valueOptions: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i++) {
		if (valueOptions.includes(args[i])) i++;
		else if (!args[i].startsWith("--")) out.push(args[i]);
	}
	return out;
}
