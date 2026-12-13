import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { releaseNotes } from "../scripts/release-notes.mjs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("release notes: extracts the [0.3.1] body from the real CHANGELOG", () => {
	const notes = releaseNotes(read("CHANGELOG.md"), "0.3.1");
	assert.match(notes, /Worktree jobs push from the main checkout/);
	assert.doesNotMatch(notes, /## \[/);
	assert.doesNotMatch(notes, /### Added/); // that heading belongs to [0.3.0]
});

test("release notes: throws for a version with no section", () => {
	assert.throws(() => releaseNotes(read("CHANGELOG.md"), "9.9.9"), /no CHANGELOG section for 9\.9\.9/);
});

test("release notes: throws when the section body is blank", () => {
	assert.throws(() => releaseNotes("## [1.0.0] - 2026-01-01\n\n  \n## [0.9.0] - 2025-12-01\n- x\n", "1.0.0"), /empty CHANGELOG section for 1\.0\.0/);
});

test("release notes: refuses a section that is still unreleased", () => {
	assert.throws(() => releaseNotes("## [1.0.0] - Unreleased\n- x\n", "1.0.0"), /CHANGELOG section for 1\.0\.0 is not dated/);
});

test("release notes: refuses a heading with no date", () => {
	assert.throws(() => releaseNotes("## [1.0.0]\n- x\n", "1.0.0"), /CHANGELOG section for 1\.0\.0 is not dated/);
	assert.throws(() => releaseNotes("## [1.0.0] - soon\n- x\n", "1.0.0"), /is not dated/);
	assert.equal(releaseNotes("## [1.0.0] - 2026-11-02\n- x\n", "1.0.0"), "- x");
});

test("notes over GitHub's release body limit are cut at a line and point to the CHANGELOG", () => {
	const long = `## [1.0.0] - 2026-12-13\n### Fixed\n${Array.from({ length: 3000 }, (_, i) => `- fix ${i} ${"x".repeat(60)}`).join("\n")}\n\n## [0.9.0] - 2026-01-01\n- old\n`;
	const notes = releaseNotes(long, "1.0.0");
	assert.ok(notes.length <= 125_000, `${notes.length} chars`);
	assert.match(notes, /- fix 0 x+\n/);
	assert.match(notes, /\n\nThe list goes on: see the 1\.0\.0 section of CHANGELOG\.md\.$/);
	assert.doesNotMatch(notes.split("\n\nThe list")[0], /\n- fix \d+ x{0,59}$/, "no line is cut in half");
	assert.equal(releaseNotes(long.replace(/^- fix [12]\d* .*\n/gm, ""), "1.0.0").includes("The list goes on"), false, "short notes stay whole");
});
