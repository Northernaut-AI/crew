import { splitAllowed } from "./owner-rules.ts";
import { type EnvReader, jobRepo } from "./decisions.ts";
import { ownerRulesOf, readSettings } from "./settings.ts";
import type { Job } from "./types.ts";

/**
 * The owner's allowed commands for a job's next step (#278, ADR 0029), read fresh from `<CREW_HOME>/settings.json` like the Tier 2 globs,
 * never from `.crew.json`: `exact` for the gate's exact grants, `prefix` for its allowed list. Never for a CI job (it has its own list) or
 * a fix job (it runs someone else's code); a list mode job leaves out what its `askOnly` patterns name. `home`: the crew home.
 * `reads` (#299 M1): the gate's environment readers in the job's folder (`envReaderFor`), which a global entry was never checked against at save:
 * an exact entry that reads the environment there is left out. With no reader (undefined) every exact entry is left out: a caller that cannot check them does not send them (fails closed, #309).
 */
export function ownerCommandsFor(job: Job, home: string, reads: EnvReader | undefined): { exact: string[]; prefix: string[] } {
	if (job.ci || job.pushTo || job.plain) return { exact: [], prefix: [] };
	const own = splitAllowed(ownerRulesOf(readSettings(home), jobRepo(job)).allowedCommands, job.askOnly);
	return { exact: reads ? own.exact.filter((e) => !reads(e)) : [], prefix: own.prefix };
}
