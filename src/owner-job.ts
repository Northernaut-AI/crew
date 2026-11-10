import { readFileSync } from "node:fs";
import { join } from "node:path";
import { splitAllowed } from "./owner-rules.ts";
import { jobRepo } from "./decisions.ts";
import { ownerRulesOf, readSettings } from "./settings.ts";
import type { Job } from "./types.ts";

/**
 * The owner's allowed commands for a job's next step (#278, ADR 0029), read fresh from `<CREW_HOME>/settings.json` like the Tier 2 globs,
 * never from `.crew.json`: `exact` for the gate's exact grants, `prefix` for its allowed list. Never for a CI job (it has its own list) or
 * a fix job (it runs someone else's code); a list mode job leaves out what its `askOnly` patterns name. `home`: the crew home.
 */
export function ownerCommandsFor(job: Job, home: string): { exact: string[]; prefix: string[] } {
	if (job.ci || job.pushTo || job.plain) return { exact: [], prefix: [] };
	const fromRepo = (() => { try { return JSON.parse(readFileSync(join(job.repo, ".crew.json"), "utf8")).allowedCommands ?? []; } catch { return []; } })();
	return splitAllowed([...ownerRulesOf(readSettings(home), jobRepo(job)).allowedCommands, ...fromRepo], job.askOnly);
}
