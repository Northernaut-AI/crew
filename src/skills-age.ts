import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { piRepoDir } from "./config.ts";

/** The role skills crew's prompts name; northernaut-pi v0.4.0 added an "In a crew job" section to each (#183). */
const ROLE_SKILLS = ["planner", "reproducer", "implementer", "fixer", "reviewer"];

/**
 * A note for the job's first stop when a role skill crew will load has no "In a crew job" section (#246), else undefined. Only a skill that
 * exists and can be read counts: no skills folder (or no checkout) is not this problem. A note, never a stop: crew's own prompts still hold.
 */
export function skillsRulesNote(piRepo = piRepoDir()): string | undefined {
	const old = ROLE_SKILLS.some((name) => {
		const file = join(piRepo, "skills", name, "SKILL.md");
		return existsSync(file) && !/^#+\s*In a crew job\b/im.test(readFileSync(file, "utf8"));
	});
	return old ? `northernaut-pi at ${piRepo} is older than v0.4.0: its skills do not carry the crew-job rules; update it.` : undefined;
}
