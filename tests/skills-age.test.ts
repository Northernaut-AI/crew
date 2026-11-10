import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { skillsRulesNote } from "../src/skills-age.ts";
import { tempDir } from "./helpers/temp.ts";

/** #246: a northernaut-pi older than v0.4.0 has role skills with no "In a crew job" section. */
const tmp = tempDir("crew-skills-age-");
const skill = (pi: string, name: string, text: string) => {
	mkdirSync(join(pi, "skills", name), { recursive: true });
	writeFileSync(join(pi, "skills", name, "SKILL.md"), text);
};

describe("skillsRulesNote", () => {
	test("a role skill without the section: the note names the path", () => {
		const pi = join(tmp, "old");
		skill(pi, "planner", "# Planner\n\n## In a crew job\nrules\n");
		skill(pi, "reviewer", "# Reviewer\n\nno crew rules\n");
		assert.equal(skillsRulesNote(pi), `northernaut-pi at ${pi} is older than v0.4.0: its skills do not carry the crew-job rules; update it.`);
	});
	test("every role skill has the section: no note", () => {
		const pi = join(tmp, "new");
		for (const n of ["planner", "implementer", "fixer", "reviewer"]) skill(pi, n, `# ${n}\n\n## In a crew job\nrules\n`);
		assert.equal(skillsRulesNote(pi), undefined);
	});
	test("a SKILL.md that cannot be read (a folder) gives no note and never throws", () => {
		const pi = join(tmp, "odd");
		mkdirSync(join(pi, "skills", "planner", "SKILL.md"), { recursive: true });
		assert.equal(skillsRulesNote(pi), undefined);
	});
	test("the reproducer skill has no crew-job section and needs none", () => {
		const pi = join(tmp, "repro");
		for (const n of ["planner", "implementer", "fixer", "reviewer"]) skill(pi, n, `# ${n}\n\n## In a crew job\nrules\n`);
		skill(pi, "reproducer", "# reproducer\n");
		assert.equal(skillsRulesNote(pi), undefined);
	});
	test("no skills folder: crew cannot tell, no note", () => {
		assert.equal(skillsRulesNote(join(tmp, "none")), undefined);
	});
});
