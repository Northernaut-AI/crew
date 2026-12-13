import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { GhExec } from "./pr.ts";

/** The northernaut-pi commit crew is pinned to: CI and the release check out this one (tests/rules-age.test.ts keeps it equal to ci.yml). */
export const PI_PIN = "fba6f2fa73515488ff6218cab8904eb83805eb05";

const head = async (exec: GhExec, dir: string): Promise<string | undefined> => {
	const r = await exec("git", ["-C", dir, "rev-parse", "HEAD"]);
	const sha = r.out.trim().split(/\s+/)[0] ?? "";
	return r.code === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : undefined; // anything else: crew cannot tell
};
/** Whether commit `a` is an older ancestor of `b`, by git in `dir`; undefined: `dir` does not have both commits (or is no repo). */
async function olderThan(exec: GhExec, dir: string, a: string, b: string): Promise<boolean | undefined> {
	if (a === b) return false;
	const r = await exec("git", ["-C", dir, "merge-base", "--is-ancestor", a, b]);
	return r.code === 0 ? true : r.code === 1 ? false : undefined;
}

/**
 * Whether the gate rules crew and Pi run (`source`, from `gateRulesSource`) are older than `dev` (`~/dev/northernaut-pi`) or than crew's
 * pin (#221 final review I2), decided by git: older when its commit is an ancestor of the other. A pin that is in neither repo is said
 * too, since Pi's package is a full clone that would have it. Undefined: not older, or `source` is no git checkout (crew cannot tell).
 */
export async function rulesAgeProblem(exec: GhExec, source: string, dev = join(homedir(), "dev", "northernaut-pi"), pin = PI_PIN): Promise<string | undefined> {
	const mine = await head(exec, source);
	if (!mine) return undefined;
	const short = (c: string) => c.slice(0, 7);
	const found: string[] = [];
	const sameDir = resolve(dev) === resolve(source);
	const theirs = sameDir ? undefined : await head(exec, dev);
	if (theirs && (await olderThan(exec, dev, mine, theirs))) found.push(`older than your checkout ${dev} (commit ${short(theirs)})`);
	const vsPin = (await olderThan(exec, source, mine, pin)) ?? (sameDir ? undefined : await olderThan(exec, dev, mine, pin));
	if (vsPin) found.push(`older than crew's pin (commit ${short(pin)})`);
	else if (vsPin === undefined) found.push(`without crew's pin (commit ${short(pin)}) in its history`);
	return found.length ? `the gate rules crew's steps run (${source}, commit ${short(mine)}) are ${found.join(" and ")}: the step gate itself is older, not only the layers; update it (\`pi update\` for Pi's package, \`git pull\` for a checkout)` : undefined;
}
