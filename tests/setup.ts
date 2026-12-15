/** Every test file gets its own crew home unless it sets one: no test reads or writes your real ~/.crew. */
import { join } from "node:path";
import { failingPiFirst } from "./helpers/no-pi.ts";
import { tempDir } from "./helpers/temp.ts";

process.env.CREW_HOME ??= tempDir("crew-test-home-");
/** Nor your Pi folder and Jev key: the #69 warning asks for them (`hasJevKey`), and no test may depend on this machine's logins. A test that needs a key sets one. */
process.env.PI_CODING_AGENT_DIR = join(process.env.CREW_HOME, "pi-agent");
/**
 * Nor your northernaut-pi (#221): with no CREW_PI_REPO crew reads the gate package Pi installed, else ~/dev/northernaut-pi, and a test
 * would run against this machine's copy. A folder with no rules unless the run gives one (the real-gate runs, CI); a test that needs
 * rules sets its own (`fakePiRepo`) when CREW_TEST_NO_PI_REPO says the run gave none.
 */
if (!process.env.CREW_PI_REPO) {
	process.env.CREW_PI_REPO = join(process.env.CREW_HOME, "no-northernaut-pi");
	process.env.CREW_TEST_NO_PI_REPO = "1";
}
delete process.env.TYPESAFE_API_KEY;
/** Nor your model-orchestrator (ADR 0053): with CREW_MODEL_ORCHESTRATOR set, every pick would run python. A test that needs it sets it. */
delete process.env.CREW_MODEL_ORCHESTRATOR;
/** Nor the panel's run flag (#429, #401, #387): a reviewer in a job the panel started has CREW_PANEL_RUN=1, and `driveAutoMerge` then never waits. A test that needs it passes `wait` or sets it. */
delete process.env.CREW_PANEL_RUN;
/** Nor your `pi` (#205, #207): the engines' Jev lookup runs `$CREW_PI auth print-api-key`, `hasJevKey` `$CREW_PI auth check`. A test that needs Pi sets its own CREW_PI. */
// CREW_TEST_NO_PI_GUARD=1: tests/jev.test.ts proves with a logging pi on PATH that no engine test needs this guard.
if (process.env.CREW_TEST_NO_PI_GUARD === "1") delete process.env.CREW_PI;
else process.env.CREW_PI = join(process.env.CREW_HOME, "no-such-pi");

if (process.env.CREW_PI) failingPiFirst(join(process.env.CREW_HOME, "no-pi-bin"));
