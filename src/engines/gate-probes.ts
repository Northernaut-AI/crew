/**
 * Probes of a loaded northernaut-pi gate-rules module, for the durable and Claude Code gates (`src/engines/durable-gate.ts`): does it take
 * an argument newer rules read? An error or an unexpected answer is no (fails closed).
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GateRules } from "./durable-gate.ts";

/** A folder with no risk-map.yml in it. */
const NO_MAP = join(tmpdir(), "crew-no-such-folder", String(process.pid));

const bashProbe = new WeakMap<object, boolean>();
/**
 * Do these rules take the path scanners' `bash` argument (northernaut-pi 59840fb)? With it, `>/dev/null` names no path for bash and does
 * for PowerShell; older rules count it either way, and drop only `2>/dev/null`. An error or a third answer: no (fails closed: crew passes
 * false, so a redirect counts as a path and the command asks).
 */
export function takesBash(rules: Pick<GateRules, "outsidePathsInCommand" | "RealPaths" | "FS_BUDGET">): boolean {
	const known = bashProbe.get(rules);
	if (known !== undefined) return known;
	let takes = false;
	try {
		const scan = (bash: boolean) => rules.outsidePathsInCommand(NO_MAP, "ls >/dev/null", new rules.RealPaths(rules.FS_BUDGET), bash).length;
		takes = scan(true) === 0 && scan(false) > 0;
	} catch {
		takes = false;
	}
	bashProbe.set(rules, takes);
	return takes;
}

/**
 * Do these rules take `isReadOnly`'s `crew` (northernaut-pi 6438b4f, #48: a recursive read that reaches a credential file in the project
 * is not read-only for crew)? They do when they export `recursiveCredentialRead`, which came with it; older rules: no (fails closed).
 * shortcut: an export check, not a run of `isReadOnly` (that walks a folder, about a second in each Claude Code hook process); probe the
 * behaviour if a version ever ships one without the other.
 */
export const takesCrew = (rules: object): boolean => typeof (rules as { recursiveCredentialRead?: unknown }).recursiveCredentialRead === "function";
