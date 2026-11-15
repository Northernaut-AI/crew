import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { dryRunAllowlist, SKILL_TOOLS } from "../src/engines/claude-allowlist.ts";
import { tempDir } from "./helpers/temp.ts";

/** A fake HOME with one user skill, and an empty crew home. No test reads a real ~/.claude. */
const fixture = (skillFile: string) => {
	const userHome = tempDir("crew-allow-user-");
	mkdirSync(join(userHome, ".claude", "skills", "mine"), { recursive: true });
	writeFileSync(join(userHome, ".claude", "skills", "mine", "SKILL.md"), skillFile);
	return { userHome, home: tempDir("crew-allow-home-"), tmp: tempDir("crew-allow-tmp-") };
};

describe("dryRunAllowlist (#346)", () => {
	test("SKILL_TOOLS is the tools every role with tools has", () => {
		assert.deepEqual([...SKILL_TOOLS].sort(), ["Glob", "Grep", "Read", "Skill"]);
	});

	test("a skill with allowed-tools: Bash is refused, and the message says not every role has Bash", () => {
		const f = fixture("---\nname: mine\ndescription: d\nallowed-tools: Bash\n---\n");
		assert.throws(() => dryRunAllowlist({ skills: ["user:mine"] }, f), /not every role has Bash/);
	});

	test("the reason names the skill, not the temp copy that was checked", () => {
		const f = fixture("---\nname: mine\ndescription: d\nallowed-tools: Bash\n---\n");
		assert.throws(() => dryRunAllowlist({ skills: ["user:mine"] }, f), (e: Error) => e.message.startsWith("the skill user:mine names `allowed-tools`") && !e.message.includes("crew-skills-check-"));
	});

	test("a skill with allowed-tools: Read passes: every role has Read", () => {
		const f = fixture("---\nname: mine\ndescription: d\nallowed-tools: Read, Grep\n---\n");
		assert.deepEqual(dryRunAllowlist({ skills: ["user:mine"] }, f), ["user:mine"]);
	});

	test("a good allowlist returns its names and leaves no temp folder", () => {
		const f = fixture("---\nname: mine\ndescription: d\n---\n");
		assert.deepEqual(dryRunAllowlist({ skills: ["user:mine"] }, f), ["user:mine"]);
		assert.deepEqual(readdirSync(f.tmp), []);
	});

	test("a refused allowlist leaves no temp folder either", () => {
		const f = fixture("---\nname: mine\ndescription: d\nhooks:\n  x: y\n---\n");
		assert.throws(() => dryRunAllowlist({ skills: ["user:mine"] }, f), /hooks/);
		assert.deepEqual(readdirSync(f.tmp), []);
	});

	test("no claude settings, or no skills: no names", () => {
		const f = fixture("---\nname: mine\ndescription: d\n---\n");
		assert.deepEqual(dryRunAllowlist(undefined, f), []);
		assert.deepEqual(dryRunAllowlist({}, f), []);
	});

	test("a settings shape checkClaudeSettings refuses is refused (a bare name)", () => {
		const f = fixture("---\nname: mine\ndescription: d\n---\n");
		assert.throws(() => dryRunAllowlist({ skills: ["mine"] }, f), /bare name/);
	});
});
