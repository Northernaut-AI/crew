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
		if (!rules) return [`${shown}: refused, crew could not load the permission gate's rules to check it (set CREW_PI_REPO, or install northernaut-pi in Pi)`];
		if (any(personOnly) || any(rules.isOutbound)) return [`${shown}: refused, it sends work outside or acts for a person (push, deploy, publish, ssh, curl that posts, crew approve): a person runs it by hand`];
		if (any(rules.isDangerous)) return [`${shown}: refused, the permission gate treats it as dangerous (rm -rf, git push --force, git reset --hard, sudo, publish): it is never allowed without a person`];
		if (any(reads) || any(beforeGrants)) return [`${shown}: refused, it reads the environment or a credential file: the gate refuses these before any allowed list`];
		return keepable(command) ? [] : [`${shown}: refused, it is too long, or has a character you cannot see, or looks like a secret`];
	});
}
