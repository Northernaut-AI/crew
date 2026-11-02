import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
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

	test("README states the tested Pi version", () => {
		assert.ok(read("README.md").includes("Pi 1.4.0"));
	});

	test("CODEOWNERS names both approvers", () => {
		const rule = read(".github/CODEOWNERS").split("\n").find((l) => l.startsWith("*"));
		assert.ok(rule?.includes("@furkanemirsefa") && rule.includes("@oecer"), `got: ${rule}`);
	});

	test("no source file over 400 lines", () => {
		const big = (readdirSync(new URL("../src", import.meta.url), { recursive: true }) as string[])
			.filter((f) => f.endsWith(".ts"))
			.map((f) => [f, read(`src/${f}`).split("\n").length - 1] as const)
			.filter(([, n]) => n > 400);
		assert.deepEqual(big, []);
	});
});
