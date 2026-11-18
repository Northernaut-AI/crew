import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALLOWED_TOOLS } from "../config.ts";
import { type ClaudeSettings, checkClaudeSettings } from "../run-options.ts";
import { allowedSkills, claudeTools } from "./claude.ts";
import { copyAllowedSkills } from "./claude-skills.ts";

/**
 * The Claude Code tools every role that loads skills has: `claudeTools` of each role with tools, in common. A skill whose `allowed-tools`
 * names more refuses the steps of a role that lacks the tool (a coach has no `Bash`), so the allowlist is checked with these (#346).
 */
export const SKILL_TOOLS: string[] = Object.values(ALLOWED_TOOLS)
	.map((tools) => claudeTools(tools))
	.filter((tools) => tools.length > 0)
	.reduce((common, tools) => common.filter((t) => tools.includes(t)));

/**
 * Runs the checks a step runs on your allowlist, on the whole list at once: `checkClaudeSettings`, `allowedSkills` (the folders) and
 * `copyAllowedSkills` (a copy of each skill, with SKILL_TOOLS), into a folder deleted after. Returns the skill names; throws the first
 * problem. The save, each entry's status and the System check all call it, so they cannot disagree (ADR 0038). `tmp`: for a test.
 */
export function dryRunAllowlist(claude: ClaudeSettings | undefined, o: { home: string; userHome: string; tmp?: string }): string[] {
	const dir = mkdtempSync(join(o.tmp ?? tmpdir(), "crew-skills-check-"));
	try {
		const checked = claude === undefined ? undefined : checkClaudeSettings(claude, process.platform, o.userHome);
		const skills = allowedSkills(checked, { home: o.home, userHome: o.userHome });
		copyAllowedSkills(skills, dir, "crew-roles", SKILL_TOOLS, []);
		return skills.map((s) => s.name);
	} catch (e) {
		// The temp copy is gone when the reason is read: a path into it ("the skill x (/tmp/crew-skills-check-1/x/SKILL.md)") tells nothing.
		const inCopy = new RegExp(` \\(${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^)]*\\)`, "g");
		const why = (e instanceof Error ? e.message : String(e)).replace(inCopy, "");
		// A role-by-role reason: the step's own message names "this step's tools", which here is every role's.
		throw new Error(why.replace(/beyond this step's tools \(([^)]*)\); refusing the step/, `beyond the tools every role has (${SKILL_TOOLS.join(", ")}): not every role has $1`));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
