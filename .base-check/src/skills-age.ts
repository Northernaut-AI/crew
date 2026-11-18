import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { piRepoDir } from "./config.ts";

/** The role skills that carry an "In a crew job" section from northernaut-pi v0.4.0 (#183); the reproducer skill has none. */
const ROLE_SKILLS = ["planner", "implementer", "fixer", "reviewer"];

/**
 * A note for the job's first stop when a role skill crew will load has no "In a crew job" section (#246), else undefined. Only a skill that
 * exists and can be read counts: no skills folder (or no checkout) is not this problem. A note, never a stop: crew's own prompts still hold.
 */
export function skillsRulesNote(piRepo = piRepoDir()): string | undefined {
	const old = ROLE_SKILLS.some((name) => {
		const file = join(piRepo, "skills", name, "SKILL.md");
		if (!existsSync(file)) return false;
		try {
			return !/^#+\s*In a crew job\b/im.test(readFileSync(file, "utf8"));
		} catch {
			return false; // a skill crew cannot read (a folder, no permission) is not this problem, and must never break a job's start
		}
	});
	return old ? `northernaut-pi at ${piRepo} is older than v0.4.0: its skills do not carry the crew-job rules; update it.` : undefined;
}
