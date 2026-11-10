import { rmSync } from "node:fs";

/** Removes crew's own temp folder `dir` when this process exits (#248). */
export function removeOnExit(dir: string): string {
	process.once("exit", () => {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// best effort: a folder still held (Windows) must not change the exit; the OS temp cleanup gets it later
		}
	});
	return dir;
}
