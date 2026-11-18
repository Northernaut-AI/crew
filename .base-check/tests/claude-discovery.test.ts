import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { discoverClaudeSkills } from "../src/engines/claude-discovery.ts";
import { tempDir } from "./helpers/temp.ts";

/** A fake HOME with a ~/.claude. No test reads a real one. */
const fakeHome = () => {
	const userHome = tempDir("crew-disc-home-");
	mkdirSync(join(userHome, ".claude", "plugins"), { recursive: true });
	return userHome;
};
const skill = (dir: string, name: string, description = "does a thing") => {
	mkdirSync(join(dir, name), { recursive: true });
	writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\nbody\n`);
};
const plugin = (dir: string, name: string, skills: string[]) => {
	mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
	writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name }));
	for (const s of skills) skill(join(dir, "skills"), s, `the ${s} skill`);
	return dir;
};
const installed = (userHome: string, plugins: Record<string, string[]>) =>
	writeFileSync(join(userHome, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: Object.fromEntries(Object.entries(plugins).map(([k, paths]) => [k, paths.map((installPath) => ({ scope: "user", installPath, version: "1.0.0" }))])) }));

describe("discoverClaudeSkills (#346)", () => {
	test("user skills and plugin skills are found, with their descriptions", () => {
		const userHome = fakeHome();
		skill(join(userHome, ".claude", "skills"), "commit-style", "How I write commits");
		const dir = plugin(join(tempDir("crew-disc-cache-"), "review-kit", "1.0.0"), "review-kit", ["review"]);
		installed(userHome, { "review-kit@market": [dir] });
		const found = discoverClaudeSkills(userHome);
		assert.deepEqual(found.map((f) => f.name).sort(), ["review-kit:review", "user:commit-style"]);
		const mine = found.find((f) => f.name === "user:commit-style");
		assert.deepEqual([mine?.source, mine?.description, mine?.pluginDir], ["user", "How I write commits", undefined]);
		const theirs = found.find((f) => f.name === "review-kit:review");
		assert.deepEqual([theirs?.source, theirs?.description, theirs?.pluginDir, theirs?.problem], ["review-kit", "the review skill", dir, undefined]);
	});

	test("a plugin is found at the installPath that installed_plugins.json names, not an older version folder beside it", () => {
		const userHome = fakeHome();
		const cache = tempDir("crew-disc-cache-");
		const old = plugin(join(cache, "kit", "7.0.0"), "kit", ["old-only"]);
		const current = plugin(join(cache, "kit", "7.0.2"), "kit", ["fresh"]);
		installed(userHome, { "kit@market": [current] });
		const found = discoverClaudeSkills(userHome);
		assert.deepEqual(found.map((f) => f.name), ["kit:fresh"]);
		assert.equal(found[0].pluginDir, current);
		assert.notEqual(found[0].pluginDir, old);
	});

	test("no installed_plugins.json, no skills folder: an empty list, no throw", () => {
		assert.deepEqual(discoverClaudeSkills(fakeHome()), []);
		assert.deepEqual(discoverClaudeSkills(tempDir("crew-disc-bare-")), []);
	});

	test("a broken installed_plugins.json is one listed problem, never an add", () => {
		const userHome = fakeHome();
		writeFileSync(join(userHome, ".claude", "plugins", "installed_plugins.json"), "{ not json");
		const found = discoverClaudeSkills(userHome);
		assert.equal(found.length, 1);
		assert.equal(found[0].name, "plugins");
		assert.ok(found[0].problem);
	});

	test("a plugin whose name is unsafe is listed with a problem", () => {
		const userHome = fakeHome();
		const dir = plugin(join(tempDir("crew-disc-cache-"), "bad", "1.0.0"), "bad name!", ["x"]);
		installed(userHome, { "bad@market": [dir] });
		const found = discoverClaudeSkills(userHome);
		assert.equal(found.length, 1);
		assert.match(found[0].problem ?? "", /letters, digits/);
	});

	test("a SKILL.md over 1 MB is listed with a problem and its text is not read", () => {
		const userHome = fakeHome();
		const dir = join(userHome, ".claude", "skills", "huge");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "SKILL.md"), `---\ndescription: SECRET-DESCRIPTION\n---\n${"x".repeat(1_000_001)}`);
		const [one] = discoverClaudeSkills(userHome);
		assert.equal(one.name, "user:huge");
		assert.match(one.problem ?? "", /over 1 MB/);
		assert.equal(one.description, "");
	});

	test("discovery reads no other file in ~/.claude", () => {
		const userHome = fakeHome();
		for (const f of [".credentials.json", "settings.json"]) {
			writeFileSync(join(userHome, ".claude", f), "{}");
			chmodSync(join(userHome, ".claude", f), 0o000);
		}
		skill(join(userHome, ".claude", "skills"), "ok-skill");
		try {
			assert.deepEqual(discoverClaudeSkills(userHome).map((f) => f.name), ["user:ok-skill"]);
		} finally {
			for (const f of [".credentials.json", "settings.json"]) chmodSync(join(userHome, ".claude", f), 0o600);
		}
	});
});
