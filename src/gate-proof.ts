/**
 * Proof that a run's steps get the northernaut-pi permission gate (#188, ADR 0024), before an approval is skipped by default or a PR is
 * merged. The gate only hooks tool calls and answers no question of its own, so crew has no handshake that needs no model; this reads
 * what Pi will load instead, and fails closed on anything it cannot read. Not crew-plain; plain `pi` (a command of your own in CREW_PI is
 * one crew cannot look into); the northernaut-pi package in Pi's settings, with its filter keeping `extensions/permission-gate.ts` (`pi
 * config` writes `-extensions/permission-gate.ts` there); no top-level `extensions` entry that takes the gate out; and in the repo's own
 * `.pi/settings.json`, which can replace the package entry once Pi trusts the project, the same rules. Unknown is no proof.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tier2Hits } from "./ci-checks.ts";
import { defaultPiCommand, defaultPiDir, extensionArgs } from "./engine.ts";

const GATE = "extensions/permission-gate.ts";
const NPI = /(?:^|[/\\:])northernaut-pi(?:\.git)?(?:@[^/\\]*)?[/\\]?$/;

type Settings = { packages?: unknown; extensions?: unknown };
type Entry = { source?: unknown; extensions?: unknown; autoload?: unknown };

/** A settings file: undefined when there is none, "broken" when it cannot be read as an object. */
function read(file: string): Settings | "broken" | undefined {
	if (!existsSync(file)) return undefined;
	try {
		const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
		return v && typeof v === "object" && !Array.isArray(v) ? (v as Settings) : "broken";
	} catch {
		return "broken";
	}
}

/** Whether a package's `extensions` filter keeps the gate, with Pi's rules: absent all, `[]` none, plain patterns select, then `!glob`, `+path`, `-path` in order. */
export function filterKeepsGate(filter: unknown): boolean {
	if (filter === undefined) return true;
	if (!Array.isArray(filter) || !filter.every((p) => typeof p === "string")) return false;
	const norm = (p: string) => p.replace(/^\.\//, "");
	const plain = filter.filter((p) => !/^[!+-]/.test(p));
	let on = filter.length > 0 && (!plain.length || plain.some((p) => tier2Hits([GATE], [norm(p)]).length > 0));
	for (const p of filter) {
		if (p.startsWith("!") && tier2Hits([GATE], [norm(p.slice(1))]).length) on = false;
		else if (p.startsWith("+") && norm(p.slice(1)) === GATE) on = true;
		else if (p.startsWith("-") && norm(p.slice(1)) === GATE) on = false;
	}
	return on;
}

const entries = (s: Settings): Entry[] | undefined => (Array.isArray(s.packages) ? s.packages.map((p) => (typeof p === "string" ? { source: p } : p && typeof p === "object" ? (p as Entry) : {})) : s.packages === undefined ? [] : undefined);
const gateEntry = (list: Entry[]) => list.find((e) => typeof e.source === "string" && NPI.test(e.source));
/** A top-level `extensions` entry that takes out or narrows away the gate: one that names it with `-` or `!`. */
const dropsGate = (s: Settings) => Array.isArray(s.extensions) && s.extensions.some((e) => typeof e !== "string" || (/^[!-]/.test(e) && /permission-gate|northernaut-pi/.test(e)));

/** The proof for a run in `repo` (its main checkout), or for no repo at all (the panel's defaults). */
export function gateProven(env: NodeJS.ProcessEnv = process.env, repo?: string): boolean {
	if (extensionArgs(env).length || !/^pi(\.cmd|\.exe)?$/i.test((env.CREW_PI ?? defaultPiCommand()).split(/[\\/]/).pop() ?? "")) return false;
	const personal = read(join(defaultPiDir(env), "settings.json"));
	if (!personal || personal === "broken" || dropsGate(personal)) return false;
	const mine = entries(personal);
	const own = mine && gateEntry(mine);
	if (!own || !filterKeepsGate(own.extensions)) return false;
	if (!repo) return true;
	const project = read(join(repo, ".pi", "settings.json"));
	if (project === undefined) return true;
	if (project === "broken" || dropsGate(project)) return false;
	const theirs = entries(project);
	if (!theirs) return false;
	const local = gateEntry(theirs);
	// A project entry replaces the personal one; with `autoload: false` it narrows it further.
	return !local || filterKeepsGate(local.extensions);
}
