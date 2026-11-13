import { readFileSync } from "node:fs";
import { PERSON_ONLY } from "./decisions.ts";

/**
 * A crew step may not run a command that acts for a person (`PERSON_ONLY`, #78, ADR 0025). The permission gate in northernaut-pi is the
 * main line: it refuses these commands by their text, wrapper options skipped (`env -i`, `env -u`, `xargs -I`, `time -o`, `env -S`). Crew's
 * CLI adds two checks, which a step running as the same user can still get past:
 *
 *  1. Every person-only command: any variable crew gives every step (`STEP_VARS`), even empty. `CREW_ROLE= crew bench` and
 *     `env -u CREW_ROLE crew bench` keep the others. `env -i`, cmd's `set X=` and PowerShell's `Remove-Item Env:` clear them all.
 *  2. Only `crew bench` (it spends money outside every job's cap) and `crew precedents --remove` (it changes what crew answers for you):
 *     on Linux, any process above this one whose start environment held CREW_ROLE (`/proc/<pid>/environ`), which catches `env -i`. A
 *     process that left the step's tree (`setsid`, a double fork, `tmux new -d`, `systemd-run`) is not seen, nor on macOS or Windows.
 *     Not for the other commands: crew's own tests start them as a person, and they must pass when a crew step runs them.
 */

/** The variables crew sets on every step's environment (src/engine.ts `stepEnv`), and only there. */
export const STEP_VARS = ["CREW_ROLE", "CREW_ALLOWED_COMMANDS", "CREW_GRANTED_COMMANDS", "CREW_TIER2_GLOBS", "CREW_TIER2_EXCLUDE", "CREW_TIER2_OFF", "CREW_SANDBOX", "CREW_SANDBOX_ROOT", "CREW_JEV_CHANNEL", "CREW_JEV_TOKEN", "CREW_GATE_LOG", "CREW_COMMAND_RULES"];

/** What `refusedInStep` reads about the process it runs in. Swappable in tests. */
export interface StepProbe {
	/** A process above this one that a crew step started: its pid and role. */
	stepAncestor(): { pid: number; role: string } | undefined;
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

export const realProbe: StepProbe = { stepAncestor: () => stepAncestor() };

/**
 * A person-only command (`issues --file` too) as the CLI gets it. `chat` (#265) is one too, here only: a chat step must not start chats of its own,
 * each of which spends. It is not in `PERSON_ONLY`, which is the permission gate's own list (a test keeps both equal).
 */
const forPerson = (cmd: string, rest: string[]) => PERSON_ONLY.has(cmd) || cmd === "chat" || (cmd === "issues" && rest.includes("--file"));

/** Why `crew <cmd>` may not run here, or undefined. */
export function refusedInStep(cmd: string | undefined, rest: string[], env: NodeJS.ProcessEnv = process.env, probe: StepProbe = realProbe): string | undefined {
	if (!cmd || !forPerson(cmd, rest)) return undefined;
	const set = STEP_VARS.find((k) => env[k] !== undefined);
	if (set) return `crew ${cmd} is for a person, and this runs inside a crew ${env.CREW_ROLE || ""}${env.CREW_ROLE ? " " : ""}step (${set} is set)`;
	if (!(cmd === "bench" || (cmd === "precedents" && rest.includes("--remove")))) return undefined;
	const above = probe.stepAncestor();
	if (above) return `crew ${cmd} is for a person, and this runs inside a crew ${above.role ? `${above.role} ` : ""}step (process ${above.pid} above it has CREW_ROLE)`;
	return undefined;
}
