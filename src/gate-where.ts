import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { installedGateRoots } from "./gate-proof.ts";
import { PI_PIN } from "./rules-age.ts";

/**
 * The file a command name runs as (#339): the name itself when it holds a path, else the first `PATH` folder that has it, as spawn finds
 * it. On Windows the variable's name has any letter case (as in `defaultClaudeCommand`), and a name with no ending is also tried with
 * `.exe`, as spawn tries it. Undefined when no such file exists.
 */
export function onPath(command: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
	if (/[\\/]/.test(command)) return existsSync(command) ? command : undefined;
	const win = platform === "win32";
	const ends = win && !/\.[^.\\/]+$/.test(command) ? ["", ".exe"] : [""];
	const path = (win ? Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] : env.PATH) ?? "";
	for (const dir of path.split(win ? ";" : ":").filter(Boolean)) {
		for (const end of ends) {
			const file = join(dir, `${command}${end}`);
			if (existsSync(file)) return file;
		}
	}
	return undefined;
}

/**
 * A folder's git commit, short; undefined when the folder is not itself the top of a git checkout (git does not look above it:
 * `GIT_CEILING_DIRECTORIES`, so a home folder under git never answers for it) or git cannot say in 5 s. The caller says "commit unknown".
 * `core.fsmonitor` off, as crew's other git calls run it.
 */
export function shortCommit(dir: string): string | undefined {
	try {
		const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(resolve(dir)) };
		const out = execFileSync("git", ["-c", "core.fsmonitor=false", "-C", dir, "rev-parse", "--short", "HEAD"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true, env }).trim();
		return /^[0-9a-f]{4,40}$/.test(out) ? out : undefined;
	} catch {
		return undefined; // no git, or not a checkout: the text says the commit is unknown
	}
}

/**
 * What crew checked when the gate did not report a variable (#339): the Pi command and the file it runs as, the gate package Pi's
 * personal settings name (`installedGateRoots`, the one a step loads) with its commit, and crew's pin. A terminal and the panel can find
 * another `pi` on their own `PATH`: this names the one this step used, so the person updates that one.
 */
export function gateWhere(command: string, env: NodeJS.ProcessEnv = process.env, commitOf: (dir: string) => string | undefined = shortCommit): string {
	const file = onPath(command, env);
	const [root] = installedGateRoots(env);
	const commit = root === undefined ? undefined : commitOf(root);
	const gate = root === undefined ? "Pi's settings name no northernaut-pi package" : `gate ${root} (${commit ? `commit ${commit}` : "commit unknown"})`;
	return `Checked: Pi \`${command}\` (${file ?? "not found on PATH"}), ${gate}; crew's pin is northernaut-pi ${PI_PIN.slice(0, 7)}.`;
}
