import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ciAllowedCommands, resolveTestCommand } from "../src/ci-pack.ts";
import { DEFAULTS } from "../src/config.ts";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
/** The source file cap (ADR 0049). Lower it when a change splits the largest file. */
const MAX_SOURCE_BYTES = 30000;
/** UTF-8 bytes with LF line ends, so a Windows checkout (CRLF) measures the same as Linux. */
const sourceBytes = (text: string) => Buffer.byteLength(text.replaceAll("\r\n", "\n"), "utf8");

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

	test("crew's own Tier 2 list lives in the settings, not in a risk-map.yml (ADR 0032)", () => {
		assert.equal(existsSync(new URL("../risk-map.yml", import.meta.url)), false, "a risk-map.yml here would override the settings' Tier 2 paths for crew's own jobs");
		for (const doc of ["CONTRIBUTING.md", "AGENTS.md"]) assert.match(read(doc), /^- Tier 2\b.*ADR 0032/m, `${doc} says Tier 2 is in the settings`);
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

	test("setup.sh installs the dev dependencies before it runs the tests, and the Install steps say so (#382)", () => {
		const setup = read("scripts/setup.sh").split("\n");
		const install = setup.findIndex((l) => /^npm ci --include=dev --ignore-scripts\b/.test(l));
		assert.ok(install >= 0 && install < setup.findIndex((l) => /^npm test\b/.test(l)), "npm ci before npm test");
		assert.match(read("docs/handbook/getting-started.md"), /It sets the Git hooks folder, installs the dev dependencies \(`npm ci --include=dev --ignore-scripts`\) and runs the tests\./);
	});

	test("sourceBytes counts LF bytes, so CRLF and LF give the same size (#406)", () => {
		assert.equal(sourceBytes("a\r\nb\n"), 4);
		assert.equal(sourceBytes("é\n"), 3);
	});

	test(`no source file over ${MAX_SOURCE_BYTES} bytes (#406, ADR 0049)`, () => {
		const big = (readdirSync(new URL("../src", import.meta.url), { recursive: true }) as string[])
			.filter((f) => f.endsWith(".ts") || /^panel[\\/]ui[\\/].*\.js$/.test(f))
			.map((f) => [f, sourceBytes(read(`src/${f}`))] as const)
			.filter(([, n]) => n > MAX_SOURCE_BYTES);
		assert.deepEqual(big, []);
	});

	test("one copy of each shared limit and list in src/ (#347, #416)", () => {
		const ts = (readdirSync(new URL("../src", import.meta.url), { recursive: true }) as string[]).filter((f) => f.endsWith(".ts")).map((f) => f.replaceAll("\\", "/"));
		const where = (re: RegExp) => ts.filter((f) => re.test(read(`src/${f}`)));
		assert.deepEqual(where(/\bMAX_TEST_FIXES\s*=/), ["flow-steps.ts"], "the dispatcher and crew bench import one MAX_TEST_FIXES");
		assert.deepEqual(where(/off\W{1,4}minimal\W{1,4}low/), ["reasoning.ts"], "the reasoning levels are listed only in src/reasoning.ts (the panel's copy is checked in tests/reasoning.test.ts)");
	});

	test("no test makes its own temp folder: tempDir in tests/helpers/temp.ts removes it (#234)", () => {
		const own = (readdirSync(new URL("../tests", import.meta.url), { recursive: true }) as string[])
			.map((f) => f.replaceAll("\\", "/"))
			.filter((f) => f.endsWith(".ts") && f !== "helpers/temp.ts" && f !== "repo-hygiene.test.ts" && /\bmkdtemp(Sync)?\b/.test(read(`tests/${f}`)));
		assert.deepEqual(own, []);
	});
});
