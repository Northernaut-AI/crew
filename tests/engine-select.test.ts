import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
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

	test("durable loads the engine on demand", async () => {
		process.env.CREW_ENGINE = "durable";
		const e = await createEngine({ ci: false });
		assert.equal(e.constructor.name, "DurableEngine");
	});
});

describe("dependency fence", () => {
	test("only src/engines/durable.ts names @earendil-works packages", () => {
		const files = (readdirSync(join(root, "src"), { recursive: true }) as string[]).filter((f) => f.endsWith(".ts"));
		const bad = files
			.filter((f) => f.split(sep).join("/") !== "engines/durable.ts")
			.filter((f) => /from "@earendil-works\/|import\("@earendil-works\//.test(readFileSync(join(root, "src", f), "utf8")));
		assert.deepEqual(bad, []);
	});

	test("CLI starts without node_modules", () => {
		const tmp = mkdtempSync(join(tmpdir(), "crew-nomod-"));
		cpSync(join(root, "src"), join(tmp, "src"), { recursive: true });
		cpSync(join(root, "package.json"), join(tmp, "package.json"));
		const r = spawnSync(process.execPath, [join(tmp, "src", "cli.ts"), "status"], {
			cwd: tmp,
			env: { ...process.env, CREW_HOME: mkdtempSync(join(tmpdir(), "crew-home-")), CREW_ENGINE: "" },
			encoding: "utf8",
		});
		assert.equal(r.status, 0, r.stderr);
	});
});
