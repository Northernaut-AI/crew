import assert from "node:assert/strict";
import { test } from "node:test";
import { positional } from "../src/cli.ts";

test("positional: options and their values are skipped, first word kept (Phase 4/5 bugs)", () => {
	assert.deepEqual(positional(["j123"], ["--pi"]), ["j123"]);
	assert.deepEqual(positional(["j123", "--pi", "C:/x"], ["--pi"]), ["j123"]);
	assert.deepEqual(positional(["--pi", "C:/x", "j123"], ["--pi"]), ["j123"]);
	assert.deepEqual(positional(["Add", "a", "README", "--repo", "C:/r"], ["--repo"]), ["Add", "a", "README"]);
});
