import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

const made: string[] = [];
/**
 * One removal for the whole test file, at the end of its run (#234). Not an `after()` per call: inside a `before`/`beforeEach` hook
 * `after()` binds to the hook itself and would remove the folder before the first test uses it. Retries the removal because on Windows a
 * child process can still hold a file for a moment.
 */
after(() => {
	for (const dir of made.splice(0)) {
		// Cleanup is best effort: a folder still held after the retries must not fail the file or stop the rest from being removed.
		try {
			rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
		} catch (err) {
			console.warn(`tempDir: could not remove ${dir}: ${(err as Error).message}`);
		}
	}
});

/** A temp folder that goes away when this test file ends. The one place in tests/ that may call `mkdtempSync`. `parent`: a folder to make it in (default: the OS temp folder). */
export function tempDir(prefix: string, parent: string = tmpdir()): string {
	const dir = mkdtempSync(join(parent, prefix));
	made.push(dir);
	return dir;
}
