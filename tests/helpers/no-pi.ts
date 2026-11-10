import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

/**
 * A CREW_PI that fails makes crew ask plain `pi` too (#253): in a test that is a `pi` that always fails, first on PATH, never this
 * machine's Pi. Returns the function that puts PATH back.
 */
export function failingPiFirst(dir: string): () => void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "pi"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	writeFileSync(join(dir, "pi.cmd"), "@exit /b 1\r\n");
	const key = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
	const before = process.env[key];
	process.env[key] = `${dir}${delimiter}${before ?? ""}`;
	return () => {
		process.env[key] = before;
	};
}
