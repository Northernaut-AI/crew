import type { TestContext } from "node:test";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type FauxReply = { text: string } | { tool: string; args: Record<string, unknown> };
/** Replies per CREW_ROLE, in order. */
export type FauxScript = Record<string, FauxReply[]>;

/** Path to a real Pi binary for end-to-end tests (CREW_E2E_PI), or undefined. */
export const piCommand = (): string | undefined => process.env.CREW_E2E_PI || undefined;

/** Skips the test; with CREW_E2E_REQUIRED=1 (CI) a missing Pi or Docker fails instead. */
export function skipOrFail(t: TestContext, reason: string): void {
	if (process.env.CREW_E2E_REQUIRED === "1") throw new Error(`required end-to-end test cannot run: ${reason}`);
	t.skip(reason);
}

/** An isolated Pi home (never ~/.pi) with the faux extension and the script; `env` is what Pi needs, offline. */
export function makePiHome(script: FauxScript): { agentDir: string; env: NodeJS.ProcessEnv } {
	const agentDir = mkdtempSync(join(tmpdir(), "crew-pi-"));
	mkdirSync(join(agentDir, "extensions"));
	copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "faux.ts"), join(agentDir, "extensions", "faux.ts"));
	const scriptFile = join(agentDir, "script.json");
	writeFileSync(scriptFile, JSON.stringify(script));
	return { agentDir, env: { PI_CODING_AGENT_DIR: agentDir, CREW_FAUX_SCRIPT: scriptFile, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" } };
}
