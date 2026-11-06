/** Every test file gets its own crew home unless it sets one: no test reads or writes your real ~/.crew. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CREW_HOME ??= mkdtempSync(join(tmpdir(), "crew-test-home-"));
