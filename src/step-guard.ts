import { readFileSync } from "node:fs";
import { PERSON_ONLY } from "./decisions.ts";

/**
 * A crew step may not run a command that acts for a person (`PERSON_ONLY`, #78, ADR 0025 update). Crew cannot fully tell a step from a
 * person: a step runs as the same user. So it looks for every sign it can, and none of them is a variable the step could clear to pass:
 *
 *  1. Any variable crew gives every step (`STEP_VARS`), even empty: `CREW_ROLE= crew bench` and `env -u CREW_ROLE crew bench` keep the others.
 *  2. On Linux, any process above this one whose start environment held CREW_ROLE (`/proc/<pid>/environ`): `env -i crew bench` runs under the
 *     step's shell, which has it. A process that left the step's tree (a daemon reparented to init) is not seen; nor on macOS or Windows.
 *  3. `crew bench --yes` spends money outside every job's cap, so it needs an interactive terminal: a crew step's shell has none (Pi and
 *     Claude Code run bash with no terminal on its input). A step that makes a terminal of its own (`script`) still gets past this one.
 *
 * The permission gate in northernaut-pi refuses these commands by their text too. This is the second line, not the only one.
 */

/** The variables crew sets on every step's environment (src/engine.ts `stepEnv`), and only there. */
export const STEP_VARS = ["CREW_ROLE", "CREW_ALLOWED_COMMANDS", "CREW_GRANTED_COMMANDS", "CREW_TIER2_GLOBS", "CREW_TIER2_EXCLUDE", "CREW_SANDBOX", "CREW_SANDBOX_ROOT", "CREW_JEV_CHANNEL", "CREW_JEV_TOKEN"];

/** What `refusedInStep` reads about the process it runs in. Swappable in tests. */
export interface StepProbe {
	/** A process above this one that a crew step started: its pid and role. */
	stepAncestor(): { pid: number; role: string } | undefined;
	/** stdin is an interactive terminal. */
	tty(): boolean;
}

/** Walks the parents of `pid` in `/proc` (Linux) up to init, for one whose start environment has CREW_ROLE. Unknown elsewhere. */
export function stepAncestor(pid = process.ppid, read: (path: string) => string = (p) => readFileSync(p, "latin1")): { pid: number; role: string } | undefined {
	for (let p = pid, n = 0; p > 1 && n < 64; n++) {
		try {
			const role = read(`/proc/${p}/environ`).split("\0").find((e) => e.startsWith("CREW_ROLE="));
			if (role !== undefined) return { pid: p, role: role.slice("CREW_ROLE=".length) };
			const stat = read(`/proc/${p}/stat`);
			p = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]); // fields after the command name: state, then ppid
		} catch {
			return undefined; // no /proc (macOS, Windows), or another user's process: crew cannot see further
		}
	}
	return undefined;
}

export const realProbe: StepProbe = { stepAncestor: () => stepAncestor(), tty: () => process.stdin.isTTY === true };

/** A person-only command (`issues --file` too) as the CLI gets it. */
const forPerson = (cmd: string, rest: string[]) => PERSON_ONLY.has(cmd) || (cmd === "issues" && rest.includes("--file"));

/** Why `crew <cmd>` may not run here, or undefined. */
export function refusedInStep(cmd: string | undefined, rest: string[], env: NodeJS.ProcessEnv = process.env, probe: StepProbe = realProbe): string | undefined {
	if (!cmd || !forPerson(cmd, rest)) return undefined;
	const set = STEP_VARS.find((k) => env[k] !== undefined);
	if (set) return `crew ${cmd} is for a person, and this runs inside a crew ${env.CREW_ROLE || ""}${env.CREW_ROLE ? " " : ""}step (${set} is set)`;
	const above = probe.stepAncestor();
	if (above) return `crew ${cmd} is for a person, and this runs inside a crew ${above.role ? `${above.role} ` : ""}step (process ${above.pid} above it has CREW_ROLE)`;
	if (cmd === "bench" && rest.includes("--yes") && !probe.tty()) return "crew bench --yes spends money outside every job's cap, and needs your terminal: crew cannot tell a crew step from you without one. Run it in a terminal";
	return undefined;
}
