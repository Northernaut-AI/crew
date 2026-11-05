import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, test } from "node:test";
import { PiEngine } from "../src/engine.ts";
import { createEngine } from "../src/engines/select.ts";

const root = resolve(import.meta.dirname, "..");
const saved = process.env.CREW_ENGINE;
afterEach(() => {
	if (saved === undefined) delete process.env.CREW_ENGINE;
	else process.env.CREW_ENGINE = saved;
});

describe("createEngine", () => {
	test("default and CREW_ENGINE=pi give PiEngine", async () => {
		delete process.env.CREW_ENGINE;
		assert.ok((await createEngine({ ci: false })) instanceof PiEngine);
		process.env.CREW_ENGINE = "pi";
		assert.ok((await createEngine({ ci: true, dropEnv: ["X"] })) instanceof PiEngine);
	});

	test("unknown value throws", async () => {
		process.env.CREW_ENGINE = "nope";
		await assert.rejects(createEngine({ ci: false }), /unknown CREW_ENGINE: nope/);
	});

	test("durable with --ci throws", async () => {
		process.env.CREW_ENGINE = "durable";
		await assert.rejects(createEngine({ ci: true }), /CREW_ENGINE=durable is not allowed with --ci/);
	});

	test("durable loads the engine on demand", async (t) => {
		process.env.CREW_ENGINE = "durable";
		const e = await createEngine({ ci: false }).catch((err) => {
			if (process.env.CREW_E2E_REQUIRED === "1" || existsSync(join(root, "node_modules", "@earendil-works", "pi-durable"))) throw err;
			return undefined;
		});
		if (!e) return t.skip("Pi Durable packages not installed (npm ci)");
		assert.equal(e.constructor.name, "DurableEngine");
	});
});

/** True when TypeScript source loads an @earendil-works package at run time (type-only imports and comments do not count). */
function importsPiPackage(source: string): boolean {
	const code = source
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/(^|[^:"'`])\/\/.*$/gm, "$1")
		.split("\n")
		.filter((l) => !/^\s*(import|export)\s+type\b/.test(l))
		.join("\n");
	return /\b(from|import)\s*\(?\s*["'`]@earendil-works\//.test(code) || /\brequire\s*\(\s*["'`]@earendil-works\//.test(code);
}

describe("dependency fence", () => {
	test("the fence matcher sees every import form and ignores types and comments", () => {
		for (const s of [`import { x } from "@earendil-works/pi-ai";`, `import x from '@earendil-works/pi-ai';`, "const m = await import(`@earendil-works/pi-ai`);", `import "@earendil-works/pi-durable";`, `export { y } from "@earendil-works/pi-ai";`, `const r = require("@earendil-works/pi-ai");`]) {
			assert.ok(importsPiPackage(s), s);
		}
		for (const s of [`import type { Models } from "@earendil-works/pi-ai";`, `// import "@earendil-works/pi-ai";`, `/* import x from "@earendil-works/pi-ai"; */`, `const note = "see @earendil-works/pi-ai docs";`]) {
			assert.ok(!importsPiPackage(s), s);
		}
	});

	test("only src/engines/durable.ts imports @earendil-works packages", () => {
		const files = (readdirSync(join(root, "src"), { recursive: true }) as string[]).filter((f) => f.endsWith(".ts"));
		const bad = files.filter((f) => f.split(sep).join("/") !== "engines/durable.ts").filter((f) => importsPiPackage(readFileSync(join(root, "src", f), "utf8")));
		assert.deepEqual(bad, []);
	});

	test("CLI starts without node_modules; a bad CREW_ENGINE fails only commands that need the engine", (t) => {
		const tmp = mkdtempSync(join(tmpdir(), "crew-nomod-"));
		const home = mkdtempSync(join(tmpdir(), "crew-home-"));
		t.after(() => {
			rmSync(tmp, { recursive: true, force: true });
			rmSync(home, { recursive: true, force: true });
		});
		cpSync(join(root, "src"), join(tmp, "src"), { recursive: true });
		cpSync(join(root, "package.json"), join(tmp, "package.json"));
		const cli = (engine: string, ...args: string[]) =>
			spawnSync(process.execPath, [join(tmp, "src", "cli.ts"), ...args], { cwd: tmp, env: { ...process.env, CREW_HOME: home, CREW_ENGINE: engine, CREW_ROLE: "" }, encoding: "utf8" });
		const ok = cli("", "status");
		assert.equal(ok.status, 0, ok.stderr);
		const status = cli("bogus", "status");
		assert.equal(status.status, 0, status.stderr);
		const run = cli("bogus", "run", "x", "--repo", tmp);
		assert.notEqual(run.status, 0);
		assert.match(run.stderr, /unknown CREW_ENGINE: bogus/);
	});
});
