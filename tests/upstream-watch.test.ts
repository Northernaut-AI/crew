import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { entriesBetween, newer, ourPins, PACKAGES, relevant, report } from "../scripts/upstream-watch.mjs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const CHANGELOG = `# Changelog

## [Unreleased]
- not released yet: session change

## [1.6.0] - 2026-11-20
### Breaking Changes
- Removed the old renderer
### Fixed
- \`--mode json\` emits tool_execution_end for blocked tools
  with the gate's reason
- Fixed a typo in the welcome screen

## [1.5.0] - 2026-11-02
### Added
- New \`tool_call\` field for extensions

## [1.4.0] - 2026-10-21
### Added
- Something we already have
`;

test("upstream watch: reads our pins from CI and package.json", () => {
	const pins: Record<string, string> = ourPins(read(".github/workflows/ci.yml"), read("package.json"));
	assert.match(pins["@earendil-works/pi-coding-agent"], /^\d+\.\d+\.\d+$/);
	assert.equal(pins["@earendil-works/pi-durable"], JSON.parse(read("package.json")).dependencies["@earendil-works/pi-durable"]);
	assert.throws(() => ourPins("run: npm install pi", read("package.json")), /no pi-coding-agent/);
	assert.throws(() => ourPins(read(".github/workflows/ci.yml"), '{"dependencies":{"@earendil-works/pi-durable":"^1.5.0"}}'), /not pinned exactly/);
});

test("upstream watch: newer compares x.y.z numerically", () => {
	assert.equal(newer("1.10.0", "1.9.9"), true);
	assert.equal(newer("1.5.0", "1.5.0"), false);
	assert.equal(newer("1.4.9", "1.5.0"), false);
	assert.equal(newer("2.0.0", "1.99.99"), true);
});

test("upstream watch: entries after our version up to latest, wrapped lines joined, Unreleased and older left out", () => {
	const e = entriesBetween(CHANGELOG, "1.4.0", "1.6.0");
	assert.deepEqual(
		e.map((x) => `${x.version}|${x.heading}|${x.text}`),
		[
			"1.6.0|Breaking Changes|Removed the old renderer",
			"1.6.0|Fixed|`--mode json` emits tool_execution_end for blocked tools with the gate's reason",
			"1.6.0|Fixed|Fixed a typo in the welcome screen",
			"1.5.0|Added|New `tool_call` field for extensions",
		],
	);
	assert.equal(entriesBetween(CHANGELOG, "1.5.0", "1.5.0").length, 0);
});

test("upstream watch: relevant keeps breaking changes and our words, drops the rest", () => {
	const cli = PACKAGES[0];
	const hits = relevant(entriesBetween(CHANGELOG, "1.4.0", "1.6.0"), cli.watch).map((h: { text: string }) => h.text);
	assert.deepEqual(hits, ["Removed the old renderer", "`--mode json` emits tool_execution_end for blocked tools with the gate's reason", "New `tool_call` field for extensions"]);
});

test("upstream watch: report opens on failing tests or relevant entries, closes when nothing matters", () => {
	const u = [{ name: "@earendil-works/pi-coding-agent", ours: "1.4.0", latest: "1.6.0" }];
	const ok = report(u, "pass", { "@earendil-works/pi-coding-agent": CHANGELOG });
	assert.equal(ok.title, "Upstream: pi-coding-agent 1.6.0");
	assert.equal(ok.open, true);
	assert.match(ok.body, /tests pass on the new versions/);
	assert.match(ok.body, /\*\*1\.6\.0, Breaking Changes:\*\* Removed the old renderer/);
	assert.doesNotMatch(ok.body, /welcome screen/);

	const quiet = "## [1.6.0] - 2026-11-20\n### Fixed\n- Fixed a typo in the welcome screen\n";
	const none = report(u, "pass", { "@earendil-works/pi-coding-agent": quiet });
	assert.equal(none.open, false);
	assert.match(none.body, /nothing in the CHANGELOG touches our code/);

	const broken = report(u, "fail", { "@earendil-works/pi-coding-agent": quiet });
	assert.equal(broken.open, true);
	assert.match(broken.body, /install or tests fail on the new versions/);

	const credited = report(u, "pass", { "@earendil-works/pi-coding-agent": "## [1.6.0] - 2026-11-20\n### Fixed\n- security fix by [@someone](https://x)\n" });
	assert.match(credited.body, /\[@\u200bsomeone\]/, "no ping from our issue");

	const missing = report(u, "pass", {});
	assert.equal(missing.open, true, "an unread CHANGELOG needs a person");
	assert.match(missing.body, /CHANGELOG not found/);
});
