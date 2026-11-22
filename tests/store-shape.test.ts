import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readPickFacts } from "../src/model-picks.ts";
import { Store } from "../src/store.ts";
import type { Job } from "../src/types.ts";
import { tempDir } from "./helpers/temp.ts";

const job = (id: string): Job => ({ id, task: "t", repo: "r", branch: "b", status: "done", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });

describe("a job file of the wrong shape (#420)", () => {
	test("list() and load() name the file and the missing fields, not a TypeError in a caller", () => {
		const store = new Store(tempDir("crew-shape-"));
		store.save(job("j202601010000aaaa"));
		const { steps: _steps, createdAt: _createdAt, ...rest } = job("j202601010001bbbb");
		const file = join(store.dir, "j202601010001bbbb.json");
		writeFileSync(file, JSON.stringify(rest));
		const named = (e: unknown) => e instanceof Error && e.message.includes(file) && /\(no createdAt, steps\)/.test(e.message);
		assert.throws(() => store.list(), named);
		assert.throws(() => store.load("j202601010001bbbb"), named);
		assert.equal(store.load("j202601010000aaaa").id, "j202601010000aaaa", "a good file still loads");
	});

	test("a file that is not JSON, or not an object, is named too", () => {
		const store = new Store(tempDir("crew-shape-"));
		writeFileSync(join(store.dir, "j202601010002cccc.json"), "{ half");
		assert.throws(() => store.list(), /cannot read a job file .*j202601010002cccc\.json/);
		writeFileSync(join(store.dir, "j202601010002cccc.json"), "null");
		assert.throws(() => store.list(), /is not a crew job \(no id, status, createdAt, steps\)/);
		writeFileSync(join(store.dir, "j202601010002cccc.json"), JSON.stringify({ ...job("j202601010002cccc"), status: 5 }));
		assert.throws(() => store.list(), /is not a crew job \(no status\)/, "a field of the wrong type counts as missing");
	});

	test("the picker goes on with the unknown lines, and the line names the file", () => {
		const store = new Store(tempDir("crew-shape-"));
		writeFileSync(join(store.dir, "j202601010003dddd.json"), JSON.stringify({ id: "j202601010003dddd", status: "done", createdAt: "2026-01-01T00:00:00Z" }));
		const facts = readPickFacts(() => store.list(), { id: "j2", repo: "r", createdAt: "2026-02-01T00:00:00Z" }, { worker: ["a/m"] });
		assert.match(facts.past.join("\n"), /past results unknown: crew could not read its job files \(a job file is not a crew job \(no steps\)/);
		assert.deepEqual(facts.entries.worker, ["- a/m (cost unknown)"]);
	});
});
