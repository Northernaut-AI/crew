import type { TestContext } from "node:test";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "../helpers/temp.ts";

export type FauxReply = { text: string } | { tool: string; args: Record<string, unknown> } | { error: string };
/** Replies per CREW_ROLE, or per `<role>@<provider>` (fauxa, fauxb, fauxc), in order. `{ error }`: a provider error. */
export type FauxScript = Record<string, FauxReply[]>;

let wrapper: string | undefined;

/**
 * A command that runs the real Pi of the end-to-end tests (CREW_E2E_PI), or undefined. A wrapper of our own, not named pi:
 * these steps run with no permission gate on purpose (an isolated Pi home with only the faux extension), and crew starts
 * plain `pi` only when Pi's settings load the gate (#48).
 */
export function piCommand(): string | undefined {
	const pi = process.env.CREW_E2E_PI;
	if (!pi) return undefined;
	if (!wrapper) {
		const dir = tempDir("crew-e2e-pi-");
		wrapper = join(dir, process.platform === "win32" ? "pi-e2e.cmd" : "pi-e2e");
		writeFileSync(wrapper, process.platform === "win32" ? `@call "${pi}" %*\r\n` : `#!/bin/sh\nexec "${pi}" "$@"\n`, { mode: 0o755 });
	}
	return wrapper;
}

/**
 * Skips the test; in CI a missing requirement fails instead: Pi (and the gate) with CREW_E2E_REQUIRED=1, Docker with CREW_E2E_DOCKER_REQUIRED=1.
 * Separate, because the macOS runner has Pi but no Docker.
 */
export function skipOrFail(t: TestContext, reason: string, kind: "pi" | "docker" = "pi"): void {
	if (process.env[kind === "docker" ? "CREW_E2E_DOCKER_REQUIRED" : "CREW_E2E_REQUIRED"] === "1") throw new Error(`required end-to-end test cannot run: ${reason}`);
	t.skip(reason);
}

/** An isolated Pi home (never ~/.pi) with the faux extension and the script; `env` is what Pi needs, offline. */
export function makePiHome(script: FauxScript): { agentDir: string; env: NodeJS.ProcessEnv } {
	const agentDir = tempDir("crew-pi-");
	mkdirSync(join(agentDir, "extensions"));
	copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "faux.ts"), join(agentDir, "extensions", "faux.ts"));
	const scriptFile = join(agentDir, "script.json");
	writeFileSync(scriptFile, JSON.stringify(script));
	return { agentDir, env: { PI_CODING_AGENT_DIR: agentDir, CREW_FAUX_SCRIPT: scriptFile, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" } };
}
