import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { riskMapGlobs } from "../src/ci-checks.ts";
import { ciAllowedCommands, resolveTestCommand } from "../src/ci-pack.ts";
import { DEFAULTS } from "../src/config.ts";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("repo hygiene", () => {
	test("README model table matches DEFAULTS", () => {
		const readme = read("README.md");
		for (const role of ["planner", "worker", "reviewer"] as const) {
			assert.ok(readme.includes(DEFAULTS.models[role]), `README misses ${role} model ${DEFAULTS.models[role]}`);
		}
	});

	test("README has no stale defaults or personal paths", () => {
		const readme = read("README.md");
		assert.doesNotMatch(readme, /Copilot/);
		assert.doesNotMatch(readme, /C:[\\/]Users|\/c\/Users/i);
	});

	test("README states the Pi version CI tests", () => {
		const ci = read(".github/workflows/ci.yml").match(/pi-coding-agent@(\d+\.\d+\.\d+)/)?.[1];
		assert.ok(ci, "CI installs an exact pi-coding-agent version");
		assert.ok(read("README.md").includes(`Pi ${ci}`), `README says Pi ${ci}`);
		assert.equal(read(".github/workflows/release.yml").match(/pi-coding-agent@(\d+\.\d+\.\d+)/)?.[1], ci, "Release tests the same Pi as CI");
	});

	test("every CODEOWNERS rule names @furkanemirsefa", () => {
		const rules = read(".github/CODEOWNERS").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
		assert.ok(rules.some((l) => l.startsWith("*")), "a rule for every file");
		for (const rule of rules) assert.ok(rule.split(/\s+/).slice(1).includes("@furkanemirsefa"), `got: ${rule}`);
	});

	test("risk-map.yml's tier2 list is the Tier 2 list in CONTRIBUTING.md and AGENTS.md (#191, #175)", () => {
		const map = riskMapGlobs(fileURLToPath(new URL("..", import.meta.url)));
		assert.ok(map?.length, "risk-map.yml has tier2 entries");
		for (const decides of ["src/gh-hosts.ts", "src/pr.ts"]) assert.ok(map.includes(decides), `${decides}: whether crew opens a PR (#223) is Tier 2`);
		assert.ok(map.includes("src/flow-stops.ts"), "src/flow-stops.ts decides the plan and push stops: Tier 2 (#231 review)");
		for (const doc of ["CONTRIBUTING.md", "AGENTS.md"]) {
			const line = /^- Tier 2 \(([^)]*)\)/m.exec(read(doc))?.[1];
			assert.ok(line, `${doc} has a \`- Tier 2 (...)\` line`);
			assert.deepEqual([...map].sort(), [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]).sort(), doc);
		}
	});

	test("crew's own product-pack.yml gives its jobs npm test and npm run typecheck (#175)", () => {
		const root = fileURLToPath(new URL("..", import.meta.url));
		assert.deepEqual(ciAllowedCommands(root, resolveTestCommand(root)), ["npm test", "npm run typecheck"]);
	});

	test("CI runs the panel's browser check as its own job, and there a missing Playwright fails it (#228)", () => {
		assert.equal(JSON.parse(read("package.json")).scripts["test:ui"], "node scripts/ui-check.mjs");
		const ui = read(".github/workflows/ci.yml").split(/^  ui:$/m)[1] ?? "";
		assert.match(ui, /^\s+- run: npm run test:ui$/m);
		assert.match(ui, /^\s+CREW_UI_REQUIRED: "1"$/m);
		assert.match(read("scripts/ui-check.mjs"), /CREW_UI_REQUIRED === "1"/);
	});

	test("no source file over 400 lines", () => {
		const big = (readdirSync(new URL("../src", import.meta.url), { recursive: true }) as string[])
			.filter((f) => f.endsWith(".ts") || /^panel[\\/]ui[\\/].*\.js$/.test(f))
			.map((f) => [f, read(`src/${f}`).split("\n").length - 1] as const)
			.filter(([, n]) => n > 400);
		assert.deepEqual(big, []);
	});

	test("no test makes its own temp folder: tempDir in tests/helpers/temp.ts removes it (#234)", () => {
		const own = (readdirSync(new URL("../tests", import.meta.url), { recursive: true }) as string[])
			.map((f) => f.replaceAll("\\", "/"))
			.filter((f) => f.endsWith(".ts") && f !== "helpers/temp.ts" && f !== "repo-hygiene.test.ts" && /\bmkdtemp(Sync)?\b/.test(read(`tests/${f}`)));
		assert.deepEqual(own, []);
	});
});
