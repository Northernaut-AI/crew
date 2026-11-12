/**
 * The save-time refusals for the owner's allowed commands (#278, ADR 0029): what the panel checks before it writes `settings.json`. It
 * reuses the grant checks of #180 (`keepable`, `personOnly`, the environment readers and the gate's step 5) and the permission gate's own
 * outbound and dangerous rules, and adds nothing the gate does not already refuse for a grant. The gate still decides at run time.
 */
import { join } from "node:path";
import { beforeGrantsFor, envReaderFor, keepable, personOnly } from "./decisions.ts";
import { loadGateRules } from "./engines/durable-gate.ts";
import { gateRulesRepo } from "./gate-proof.ts";
import { entryProblem } from "./owner-rules.ts";

/**
 * Programs that run repo code or other programs (#299, the last Minor of the #294 review): package managers and runners, interpreters and shells. A start with `*` on one
 * of them is refused whatever follows the program word (`npm *`, `npm -s test *`, `go *`); the exact command is fine. One closed set, no list of subcommands.
 */
const RUNS_CODE = new Set("npm npx pnpm pnpx yarn bun bunx uv uvx pip pipx poetry go cargo make gmake gradle gradlew mvn mvnw dotnet deno node python python3 ruby perl php java javaw sh bash zsh fish powershell pwsh cmd busybox corepack volta nix py nodejs pypy ts-node tsx pytest just rake bundle mise asdf nvm fnm".split(" "));

/** A command's program word as the set names it: the basename, in lower case, without `.exe`, `.cmd`, `.bat` or `.ps1` and without a version suffix (`python3.12`, `pip3`, `NPM.CMD`). */
export const programWord = (word: string): string => (word.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "").replace(/[\d.-]+$/, "");

/** Whether a start runs repo code or another program: its program is in `RUNS_CODE`, or it is `git` alone or with a global option before the subcommand (`git -C sub`, `git --no-pager`: an option there can name a program or a folder). */
export function runsRepoCode(start: string): boolean {
	const [first = "", second] = start.trim().split(/\s+/);
	const program = programWord(first);
	return RUNS_CODE.has(program) || (program === "git" && (second === undefined || second.startsWith("-")));
}

/** One refusal per bad entry of `entries`, in words that say what to change; empty when every entry may be saved. Fails closed: gate rules that do not load refuse them all. */
export async function ownerCommandProblems(entries: readonly string[], cwd: string, piRepo = gateRulesRepo()): Promise<string[]> {
	const rules = await loadGateRules(join(piRepo, "extensions", "lib", "gate-rules.ts")).catch(() => undefined);
	const [reads, beforeGrants] = [await envReaderFor(cwd, piRepo), await beforeGrantsFor(cwd, piRepo)];
	return entries.flatMap((entry) => {
		const shown = JSON.stringify(entry.slice(0, 40));
		const own = entryProblem(entry, true);
		if (own) return [own];
		const command = entry.trim().replace(/\*$/, "").trim();
		const probes = entry.trim().endsWith("*") ? [command, `${command} `] : [command]; // a prefix runs with a space and more after it: the rule for -exec needs the space after it (#299 M4)
		const any = (test: (c: string) => boolean) => probes.some(test);
		if (probes.length > 1 && /["']/.test(command)) return [`${shown}: refused, a start with * holds a quote, which hides the program it runs: write the program name plain`];
		if (probes.length > 1 && runsRepoCode(command)) return [`${shown}: refused, a start with * on a program that runs repo code or other programs (a package manager or runner such as npm, yarn, uv, go, cargo, gradle; an interpreter or a shell; git before its subcommand): write each command out in full`];
		if (!rules) return [`${shown}: refused, crew could not load the permission gate's rules to check it (set CREW_PI_REPO, or install northernaut-pi in Pi)`];
		if (any(personOnly) || any(rules.isOutbound)) return [`${shown}: refused, it sends work outside or acts for a person (push, deploy, publish, ssh, curl that posts, crew approve): a person runs it by hand`];
		if (any(rules.isDangerous)) return [`${shown}: refused, the permission gate treats it as dangerous (rm -rf, git push --force, git reset --hard, sudo, publish): it is never allowed without a person`];
		if (any(reads) || any(beforeGrants)) return [`${shown}: refused, it reads the environment or a credential file: the gate refuses these before any allowed list`];
		return keepable(command) ? [] : [`${shown}: refused, it is too long, or has a character you cannot see, or looks like a secret`];
	});
}
