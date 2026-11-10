import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { redact } from "./ci-pr-body.ts";
import { checksCredentialLeaks, grantableAsk, type JevRules, loadGateRules, missingLayerRules, readsEnvironFiles, refusedBeforeGrants } from "./engines/durable-gate.ts";
import { gateRulesRepo } from "./gate-proof.ts";
import { readsEnv } from "./engines/env-readers.ts";
import type { Job } from "./types.ts";

/**
 * Layer 1 of the layers before a person (#208, #180, ADR 0023): what a person answered before, per repo. `<CREW_HOME>/decisions.jsonl`,
 * one JSON line each, only ever appended (one write per line): a decision, a job's outcome, or a person's Remove. A command a person
 * granted in a repo is granted again in a later job of that repo (by `precedent`, as an exact grant the gate checks after its own rules);
 * one they rejected is refused without asking. A judge's grant is kept for the record and is never a precedent. A precedent from a job
 * that was later reverted is not used. In crew's state, which the gate keeps steps out of.
 */

export type Decision = "granted" | "rejected";
export type DecidedBy = "person" | "judge" | "precedent";
export type Outcome = "merged" | "rejected" | "reverted";

export interface DecisionRow {
	/** The repo: the job's main checkout as `precedentRepo` keys it (git's top level, real path; a line written before is keyed the same way when read). */
	repo: string;
	/** Exact, trimmed: as the gate compares a grant. */
	command: string;
	decision: Decision;
	by: DecidedBy;
	job: string;
	time: string;
	/**
	 * Given in a job that ran in the sandbox (#186 review I4): replayed as a grant only in a step that runs in the sandbox with no network
	 * (`inSandboxNoNetwork`, fix round 2 N3); on the host or with a network the command goes through the gate's checks. Absent (every line written before): anywhere, as before.
	 */
	sandboxed?: true;
}

/** A precedent as the panel lists it: the person's last answer on a command in a repo, and how its job ended. */
export interface Precedent extends DecisionRow {
	outcome?: Outcome;
}

type Line = DecisionRow | { job: string; outcome: Outcome; time: string } | { repo: string; command: string; removed: true; time: string };

export const decisionsFile = (home: string): string => join(home, "decisions.jsonl");
/** At most this many granted precedents go to one step, and at most this many characters together (an environment variable has a limit). */
export const MAX_PRECEDENTS = 50;
const MAX_PRECEDENT_CHARS = 32_000;

/**
 * Commands that act for a person: approve, merge, push, start or spend. A crew step (CREW_ROLE set) gets none of them, so an
 * agent steered by issue text cannot merge a PR or approve its own job (#78). Not a boundary on its own: a step can unset the
 * variable, so the permission gate blocks these commands too. Here, so the CLI and the grant rules share one list.
 */
export const PERSON_ONLY = new Set(["run", "approve", "reject", "resume", "delete", "publish", "merge", "pr-ready", "board", "fix-pr", "improve", "bench", "panel", "precedents"]);

/** Words that run the command after them, and their options that take a value (`env -u X`, `xargs -I {}`, `time -o f`, `npx -p pkg`). */
const WRAPPERS = new Set(["env", "npx", "bunx", "pnpx", "time", "nohup", "command", "exec", "nice", "timeout", "sudo", "xargs", "setsid", "node", "deno", "bun", "tsx"]);
const VALUE_OPTIONS = new Set(["-u", "--unset", "-C", "--chdir", "-I", "-L", "-n", "-o", "-p", "--package", "-r", "--require", "--import", "-s", "-k", "--signal", "-P"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const word = (w: string) => w.replace(/["'`]/g, "").replace(/^\\/, ""); // quotes, and a leading backslash

/**
 * A crew command that acts for a person, at a command position, however the command spells it (`crew approve`, `X= crew bench`,
 * `env -u X crew bench`, `xargs -I {} crew bench`, `time -o f crew bench`, `npx crew bench`, `npm exec crew bench`, `node <path>/cli.ts
 * merge`, `sh -c 'crew bench'`, `env -S 'crew bench'`, `'crew' bench`, `crew -- bench`): never kept, and never the judge's to grant. Text
 * that only mentions one (`git commit -m "crew run fixes"`) is not one.
 */
export function personOnly(command: string): boolean {
	return command.split(/&&|\|\||[;|&\n()]/).some((part) => {
		const words = part.trim().split(/\s+/).map(word).filter(Boolean);
		let i = 0;
		while (i < words.length) {
			const w = words[i];
			const base = w.split(/[\\/]/).at(-1)!.toLowerCase();
			if (/^[A-Za-z_]\w*=/.test(w)) i++; // an assignment before the command (`CREW_ROLE= crew`)
			else if (SHELLS.has(base) && words[i + 1] === "-c") return personOnly(words.slice(i + 2).join(" "));
			else if ((base === "npm" || base === "pnpm" || base === "yarn") && (words[i + 1] === "exec" || words[i + 1] === "x" || words[i + 1] === "dlx")) i += 2;
			else if (WRAPPERS.has(base)) {
				i++;
				while (i < words.length && (words[i].startsWith("-") || /^\d+[smhd]?$/.test(words[i]) || /^[A-Za-z_]\w*=/.test(words[i]))) {
					if (words[i] === "-S" || words[i] === "--split-string") return personOnly(words.slice(i + 1).join(" "));
					i += VALUE_OPTIONS.has(words[i]) ? 2 : 1;
				}
			} else if (/^(crew(\.cmd|\.ps1)?|cli\.ts)$/.test(base)) {
				const next = words.slice(i + 1).find((x) => !x.startsWith("-")); // options before the command (`crew -- bench`)
				return next !== undefined && PERSON_ONLY.has(next);
			} else return false;
		}
		return false;
	});
}

/**
 * A command crew may keep as a decision: the grant rules (trimmed, at most MAX_ASK_CHARS, no character a person cannot see), never a
 * person-only crew command, and nothing that looks like a secret (`redact` would change it): crew never writes secrets here.
 */
export function keepable(command: string): boolean {
	const ask = grantableAsk(command, `Unchecked command (blocked: no UI to confirm): ${command}`);
	return !!ask && ask.command === command && !personOnly(command) && redact(command) === command;
}

/** Each line that parses; a broken line (a crash in the middle of a write) is skipped, never fatal. */
function readLines(home: string): Line[] {
	const file = decisionsFile(home);
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8").split("\n").flatMap((l) => {
		try {
			const v = JSON.parse(l) as Line;
			return v && typeof v === "object" ? [v] : [];
		} catch {
			return [];
		}
	});
}

const append = (home: string, lines: Line[]) => lines.length && appendFileSync(decisionsFile(home), lines.map((l) => `${JSON.stringify(l)}\n`).join(""), { mode: 0o600 });

/** The folder a job's decisions are kept under: its main checkout. */
export const jobRepo = (job: Pick<Job, "repo" | "baseRepo">): string => job.baseRepo ?? job.repo;

const repoKeys = new Map<string, string>();
/**
 * One key per repo, whatever path names it: git's top level of `dir` (a subfolder is its repo), its real path (a symlink is its target),
 * in lower case on Windows and macOS. A folder git cannot read keeps its resolved path. Kept for the process.
 */
export function precedentRepo(dir: string, platform: NodeJS.Platform = process.platform): string {
	const known = repoKeys.get(dir);
	if (known !== undefined) return known;
	let p = resolve(dir);
	try {
		p = execFileSync("git", ["-c", "core.fsmonitor=false", "rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim() || p;
	} catch {
		// not a repo, or gone: its resolved path
	}
	try {
		p = realpathSync.native(p);
	} catch {
		// a folder that is gone keeps its path
	}
	const key = platform === "win32" || platform === "darwin" ? p.toLowerCase() : p;
	repoKeys.set(dir, key);
	return key;
}

/** A precedent's short id, for `crew precedents --remove` (#180): from its repo and command. */
export const precedentId = (p: Pick<DecisionRow, "repo" | "command">): string => createHash("sha256").update(`${precedentRepo(p.repo)}\n${p.command}`).digest("hex").slice(0, 10);

/** The commands `crew approve` of this parked job keeps for later jobs of its repo: none with `once`, for a CI or fix job, or none grantable. */
export const keptOnApprove = (job: Pick<Job, "status" | "pendingCommands" | "ci" | "pushTo">, once: boolean): string[] =>
	once || job.ci || job.pushTo || job.status !== "needs_human" ? [] : [...new Set((job.pendingCommands ?? []).filter((p) => !p.why).map((p) => p.command))].filter(keepable);

/** The line `crew approve` prints when it kept grants: where, how many, and how to undo each. */
export const keptLine = (job: Pick<Job, "repo" | "baseRepo">, kept: string[]): string => {
	const repo = precedentRepo(jobRepo(job));
	return `kept for later jobs in ${repo}: ${kept.length} command${kept.length === 1 ? "" : "s"}; undo: crew precedents --remove ${kept.map((command) => precedentId({ repo, command })).join(",")}`;
};

/** Records `commands` as decided for `job`'s repo; a command that is not keepable is left out. Never a CI job (no person) or a fix job (someone else's PR). */
export function recordDecisions(home: string, job: Pick<Job, "id" | "repo" | "baseRepo" | "ci" | "pushTo" | "sandboxCfg">, commands: string[], decision: Decision, by: DecidedBy, now = new Date()): void {
	if (job.ci || job.pushTo) return;
	const where = job.sandboxCfg ? { sandboxed: true as const } : {}; // the job's steps ran in its container (a step without the proof never starts)
	append(home, [...new Set(commands)].filter(keepable).map((command) => ({ repo: precedentRepo(jobRepo(job)), command, decision, by, job: job.id, time: now.toISOString(), ...where })));
}

/** A job ended: its decisions get its outcome. Only for a job that has decisions. */
export function recordOutcome(home: string, jobId: string, outcome: Outcome, now = new Date()): void {
	if (readLines(home).some((l) => "decision" in l && l.job === jobId)) append(home, [{ job: jobId, outcome, time: now.toISOString() }]);
}

/** The person's precedents, newest answer per repo and command, with each job's last outcome. A removal drops what came before it. */
export function listPrecedents(home: string, repo?: string): Precedent[] {
	const outcomes = new Map<string, Outcome>();
	const rows = new Map<string, DecisionRow>();
	const key = (r: { repo: string; command: string }) => JSON.stringify([precedentRepo(r.repo), r.command]);
	for (const l of readLines(home)) {
		if ("outcome" in l) {
			if (outcomes.get(l.job) !== "reverted") outcomes.set(l.job, l.outcome); // a reverted job stays reverted (#189): a later reject does not free its precedents
		}
		else if ("removed" in l) rows.delete(key(l));
		else if (l.by === "person" && (l.decision === "granted" || l.decision === "rejected") && typeof l.command === "string" && typeof l.repo === "string") {
			rows.delete(key(l)); // a newer answer moves to the end: the newest are kept when the list is cut
			rows.set(key(l), { ...l, repo: precedentRepo(l.repo) });
		}
	}
	return [...rows.values()]
		.filter((r) => repo === undefined || r.repo === precedentRepo(repo))
		.map((r) => (outcomes.has(r.job) ? { ...r, outcome: outcomes.get(r.job) } : r));
}

/** Whether a command reads the environment, for a layer that may allow or deny it with no person (#217): true also when crew cannot read it. */
export type EnvReader = (command: string) => boolean;

/**
 * Crew's `readsEnv`, the gate's `readsEnvironment` and its step 6 on disk in `cwd` (`readsEnvironFiles`), as `needsJev` asks them: a
 * reader any one knows is one. No rules (none could load), or an error: true, so nothing is granted or replayed (fails closed, #217).
 */
export function readsEnvAny(command: string, rules: JevRules | undefined, cwd: string): boolean {
	if (!rules) return true;
	try {
		return readsEnv(command) || (typeof rules.readsEnvironment === "function" && rules.readsEnvironment(command)) || readsEnvironFiles(rules, command, cwd);
	} catch {
		return true;
	}
}

/** `readsEnvAny` with the gate rules Pi runs (`gateRulesRepo`: CREW_PI_REPO, else Pi's installed gate package), in the job's folder `cwd`. */
export async function envReaderFor(cwd: string, piRepo = gateRulesRepo()): Promise<EnvReader> {
	const rules = await loadGateRules(join(piRepo, "extensions", "lib", "gate-rules.ts")).catch(() => undefined);
	return (command) => readsEnvAny(command, rules, cwd);
}

/**
 * Whether a command reads the environment, to warn a person before a grant (review N4): only when loaded rules with what the layers need
 * (3d637f0, `missingLayerRules`) say so. No rules, older rules or an error mark nothing: nothing shows the command is a reader, and the
 * person keeps the plain Approve offer. Unlike `envReaderFor` (which fails closed, as it allows), this only adds a warning.
 */
export async function secretReaderFor(cwd: string, piRepo = gateRulesRepo()): Promise<EnvReader> {
	const rules = await loadGateRules(join(piRepo, "extensions", "lib", "gate-rules.ts")).catch(() => undefined);
	if (!rules || missingLayerRules(rules as unknown as Record<string, unknown>).length) return () => false;
	return (command) => {
		try {
			return readsEnv(command) || rules.readsEnvironment!(command) || readsEnvironFiles(rules, command, cwd);
		} catch {
			return false; // crew cannot read it: no warning it cannot back
		}
	};
}

/**
 * Why crew's layers and Jev allow nothing without you (review N2), in plain words, or undefined: the rules Pi runs (`gateRulesRepo`) do
 * not load, or are older than northernaut-pi 3d637f0. The behaviour stays fail-closed; this only says so (`crew status`, the panel's health).
 */
export async function layersRulesProblem(piRepo = gateRulesRepo()): Promise<string | undefined> {
	const file = join(piRepo, "extensions", "lib", "gate-rules.ts");
	const update = `update it with \`pi update\` (or \`git pull\` in ${piRepo}), or set CREW_PI_REPO to a newer checkout`;
	const rules = await loadGateRules(file).catch(() => undefined);
	if (!rules) return `crew found no northernaut-pi gate rules at ${file}; crew asks you for every command it cannot check; install northernaut-pi in Pi, or ${update}`;
	const missing = missingLayerRules(rules as unknown as Record<string, unknown>);
	const reads = checksCredentialLeaks(rules) ? "" : " and refuses every read, grep, find and ls tool call (Read, Grep and Glob on Claude Code)";
	return missing.length ? `your northernaut-pi (${piRepo}) is older than crew needs (3d637f0: no ${missing.join(", ")}); crew asks you for every command it cannot check${reads}; ${update}` : undefined;
}

/**
 * Whether the gate refuses a command before any grant (northernaut-pi 59840fb's step 5, `refusedBeforeGrants`), with the rules Pi runs,
 * in `cwd` as it is now. With no rules that load, or rules with no step 5: false, since a grant then still reaches the command.
 */
export async function beforeGrantsFor(cwd: string, piRepo = gateRulesRepo()): Promise<EnvReader> {
	const rules = await loadGateRules(join(piRepo, "extensions", "lib", "gate-rules.ts")).catch(() => undefined);
	return (command) => {
		if (!rules) return false;
		try {
			return refusedBeforeGrants(rules, command, cwd, new rules.RealPaths(rules.FS_BUDGET));
		} catch {
			return true; // crew cannot read it: no grant is offered
		}
	};
}

/**
 * What a new step of `job` may use: the commands the person granted in this repo (exact grants), and the ones they rejected (refused
 * without asking). Not from a reverted job, nor a command that is not keepable now. A granted command that reads the environment
 * (`readsEnvironment`, #217: also the gate's readers, `envReaderFor`) is never reused unattended (ADR 0022: Jev would rate printing a secret as safe),
 * and the granted list stays within MAX_PRECEDENTS. A grant given in the sandbox only when this step runs in one with no network (`inSandboxNoNetwork`, #186 review I4, N3).
 */
export function precedentsFor(home: string, job: Pick<Job, "repo" | "baseRepo">, readsEnvironment: EnvReader, inSandbox = false): { granted: string[]; rejected: string[] } {
	const usable = listPrecedents(home, jobRepo(job)).filter((p) => p.outcome !== "reverted" && keepable(p.command));
	const granted: string[] = [];
	let chars = 0;
	for (const p of usable.filter((r) => r.decision === "granted" && (inSandbox || !r.sandboxed)).reverse()) { // newest first; a sandbox-only grant only in the sandbox with no network (I4, N3)
		if (readsEnvironment(p.command) || granted.length >= MAX_PRECEDENTS || chars + p.command.length > MAX_PRECEDENT_CHARS) continue;
		granted.push(p.command);
		chars += p.command.length;
	}
	return { granted, rejected: usable.filter((r) => r.decision === "rejected").map((r) => r.command) };
}

/** A person's Remove (the panel's Settings): the precedent for `command` in `repo` is not used again. False when there was none. */
export function removePrecedent(home: string, repo: string, command: string, now = new Date()): boolean {
	const found = listPrecedents(home, repo).find((p) => p.command === command);
	if (found) append(home, [{ repo: found.repo, command, removed: true, time: now.toISOString() }]);
	return !!found;
}

/** A job marked reverted (#189's revert net, or a person): its precedents are not used again. */
export const markReverted = (home: string, jobId: string, now = new Date()): void => recordOutcome(home, jobId, "reverted", now);
