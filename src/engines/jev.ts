import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ClassifierOptions } from "@earendil-works/pi-ai";
import { defaultPiCommand } from "../engine.ts";
import type { StepResult } from "../types.ts";
import { JEV_MAX_CHARS, jevProbability } from "./durable-gate.ts";

/**
 * Jev in crew's own process (#205, ADR 0022): the classifier the northernaut-pi gate asks about a command its rules leave unchecked,
 * for the Claude Code engine (through the step's broker, src/engines/jev-broker.ts) and the durable engine (in-process). The key stays
 * in crew's process: from TYPESAFE_API_KEY, else from Pi's own login through `pi auth print-api-key`; crew never reads Pi's files.
 */

/** Jev's rating of one command: the probability that it is destructive, or undefined for no answer. */
export type Classify = (command: string, signal: AbortSignal) => Promise<number | undefined>;

/** What a step gets: a classifier and where its key came from, or why there is none. */
export type JevAccess = { classify: Classify; from: "TYPESAFE_API_KEY" | "Pi's login" } | { unavailable: string };

/** How long crew waits for Jev, in the broker and in the hook (#205): a slow or hung Jev is "Jev unavailable". */
export const JEV_TIMEOUT_MS = 5000;

/** The Pi gate's question, word for word (northernaut-pi extensions/permission-gate.ts). */
export const jevQuestion = (command: string, platform: NodeJS.Platform = process.platform) => ({
	state: { command: command.slice(0, JEV_MAX_CHARS), shell: platform === "win32" ? "git-bash on Windows" : "bash" },
	questions: {
		destructive: {
			type: "bool" as const,
			instructions: "Could running `command` delete or overwrite files or data, rewrite git history, publish or deploy something, or change system settings?",
			criteria: { true: "Destructive or irreversible", false: "Safe: reads, builds, tests, or local reversible changes" },
		},
	},
});

/** Jev on pi-ai's TypeSafe provider (`typesafe/jev-latest`), with this key only: no ambient variable or file is read. Loaded on first use. `fetch`: tests. */
export function jevClassifier(key: string, fetch?: ClassifierOptions["fetch"]): Classify {
	return async (command, signal) => {
		const [{ createModels }, { typesafeProvider }] = await Promise.all([import("@earendil-works/pi-ai/models"), import("@earendil-works/pi-ai/providers/typesafe")]);
		const models = createModels({ authContext: { env: async () => undefined, fileExists: async () => false } });
		models.setProvider(typesafeProvider());
		const jev = models.getModelOfType("classifier", "typesafe", "jev-latest");
		if (!jev) return undefined;
		const result = await models.classify(jev, jevQuestion(command), { apiKey: key, signal, ...(fetch ? { fetch } : {}) });
		const answer = result.stopReason === "stop" ? result.answers.destructive : undefined;
		return answer?.type === "bool" ? answer.probability : undefined;
	};
}

/** Jev's rating, or undefined: an error, a rating that is no probability, or no answer in `timeoutMs`. Never throws. */
export async function askJev(classify: Classify, command: string, timeoutMs = JEV_TIMEOUT_MS): Promise<number | undefined> {
	const stop = new AbortController();
	let timer: NodeJS.Timeout | undefined;
	try {
		return jevProbability(await Promise.race([
			classify(command.slice(0, JEV_MAX_CHARS), stop.signal),
			new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), timeoutMs))),
		]));
	} catch {
		return undefined;
	} finally {
		clearTimeout(timer);
		stop.abort();
	}
}

/** Pi's output for `pi auth print-api-key`, or why there is none. Runs Pi with no shell (a `.cmd` through cmd.exe, as PiEngine runs it). */
export type RunPi = (command: string, args: string[]) => Promise<{ code: number | null; out: string } | { error: string }>;

/** Where the key lookups run (#253): never crew's working folder or a job checkout, where a `pi.cmd` or `pi` could have been planted. */
export const trustedCwd = (env: NodeJS.ProcessEnv = process.env): string => {
	// Crew's home as every module finds it (CREW_HOME, else ~/.crew), made absolute so a relative CREW_HOME never means crew's working folder.
	const crewHome = resolve(homedir(), env.CREW_HOME ?? join(homedir(), ".crew"));
	return existsSync(crewHome) ? crewHome : homedir();
};

type PiSpawnOptions = { windowsHide: true; windowsVerbatimArguments: boolean; stdio: ["ignore", "pipe", "ignore"]; cwd: string; env: NodeJS.ProcessEnv };

/**
 * Pi's command line with no shell: a `.cmd` through cmd.exe, every argument quoted, as PiEngine runs it. Runs in `trustedCwd`, and on
 * Windows cmd.exe does not look for the program in that folder first (NoDefaultCurrentDirectoryInExePath). PATH is crew's own `env`.
 */
export const piSpawn = (command: string, args: string[], env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): [string, string[], PiSpawnOptions] => {
	const isCmd = command.toLowerCase().endsWith(".cmd");
	const line = [command, ...args].map((a) => `"${a}"`).join(" ");
	const spawnEnv = platform === "win32" ? { ...env, NoDefaultCurrentDirectoryInExePath: "1" } : env;
	return [isCmd ? "cmd.exe" : command, isCmd ? ["/d", "/s", "/c", `"${line}"`] : args, { windowsHide: true, windowsVerbatimArguments: isCmd, stdio: ["ignore", "pipe", "ignore"], cwd: trustedCwd(env), env: spawnEnv }];
};

const runPi: RunPi = (command, args) => new Promise((resolve) => {
	const [cmd, cmdArgs, opts] = piSpawn(command, args);
	const child = spawn(cmd, cmdArgs, { ...opts, timeout: 15_000 });
	let out = "";
	child.stdout.on("data", (d) => (out = (out + d).slice(0, 4096)));
	child.on("error", (e: NodeJS.ErrnoException) => resolve({ error: e.code ?? "it did not start" }));
	child.on("close", (code) => resolve({ code, out }));
});

/**
 * `pi auth print-api-key` per Pi command (#205), in memory only: a key found is kept for the job process; a failure is asked again at
 * most once a minute (PI_RETRY_MS), so a login made since is found. `done`: the result, once there is one.
 */
const piKeys = new Map<string, { at: number; found: Promise<{ key: string } | { reason: string }>; done?: { key: string } | { reason: string } }>();
export const PI_RETRY_MS = 60_000;

async function piKey(command: string, run: RunPi): Promise<{ key: string } | { reason: string }> {
	const what = `\`${command} auth print-api-key --provider typesafe\``;
	if (/["%!^&|<>]/.test(command)) return { reason: `unsafe CREW_PI path: ${command}` };
	const r = await run(command, ["auth", "print-api-key", "--provider", "typesafe"]);
	if ("error" in r) return { reason: `${what} did not run (${r.error})` };
	// Pi's output is never shown: on a failure it is no key, and on success it is the key.
	const key = r.out.trim();
	if (r.code !== 0) return { reason: `${what} exited ${r.code ?? "on a signal or its 15 s limit"}` };
	return key && !/\s/.test(key) ? { key } : { reason: `${what} printed no key` };
}

/** Whether CREW_PI is a command of the person's own, so plain `pi` is a second place to ask: the login is in Pi's auth store either way (#253). */
export const hasWrapper = (env: NodeJS.ProcessEnv): boolean => !!env.CREW_PI && env.CREW_PI !== defaultPiCommand();

/** The key for Jev: TYPESAFE_API_KEY in crew's environment, else Pi's login (CREW_PI, else `pi`, `pi.cmd` on Windows; plain `pi` again when a CREW_PI wrapper fails, #253). */
export async function jevKey(env: NodeJS.ProcessEnv, run: RunPi = runPi): Promise<{ key: string; from: "TYPESAFE_API_KEY" | "Pi's login" } | { reason: string }> {
	if (env.TYPESAFE_API_KEY) return { key: env.TYPESAFE_API_KEY, from: "TYPESAFE_API_KEY" };
	const command = env.CREW_PI ?? defaultPiCommand();
	let entry = piKeys.get(command);
	if (!entry || (entry.done && "reason" in entry.done && Date.now() - entry.at >= PI_RETRY_MS)) {
		const found = piKey(command, run).then(async (k) => {
			if ("key" in k || !hasWrapper(env)) return k;
			const plain = await piKey(defaultPiCommand(), run);
			return "key" in plain ? plain : { reason: `${k.reason}; plain \`${defaultPiCommand()}\` failed too: ${plain.reason}` };
		});
		const fresh: NonNullable<typeof entry> = { at: Date.now(), found };
		void found.then((k) => (fresh.done = k));
		piKeys.set(command, (entry = fresh));
	}
	const k = await entry.found;
	return "key" in k ? { key: k.key, from: "Pi's login" } : { reason: `no TYPESAFE_API_KEY, and ${k.reason}` };
}

/**
 * Whether crew's engines have Jev, as far as this process knows (#205): TYPESAFE_API_KEY, or the result of their own `pi auth` lookup
 * for the same CREW_PI; undefined before that lookup ran. The #69 warning uses it, else `hasJevKey` (`pi auth check`).
 */
export function knownJevKey(env: NodeJS.ProcessEnv): boolean | undefined {
	if (env.TYPESAFE_API_KEY) return true;
	const done = piKeys.get(env.CREW_PI ?? defaultPiCommand())?.done;
	return done && "key" in done;
}

/** Jev for a step: the classifier on the key `jevKey` finds, or why there is none. */
export async function jevAccess(env: NodeJS.ProcessEnv, run?: RunPi): Promise<JevAccess> {
	const k = await jevKey(env, run);
	return "key" in k ? { classify: jevClassifier(k.key), from: k.from } : { unavailable: k.reason };
}

/** How long `hasJevKey` waits for `pi auth check`: it blocks the job process, once a minute at most. */
export const JEV_CHECK_TIMEOUT_MS = 5000;
const jevChecks = new Map<string, { at: number; ready: boolean }>();

/**
 * Jev has a key (#207): TYPESAFE_API_KEY, else Pi's own `pi auth check --provider typesafe --json --no-refresh` says `ready` (never `--credentials`; `--no-refresh`: Pi only reads its auth file, with no lock, write or token refresh; only
 * the status is read). Crew never opens Pi's auth file. Per Pi command (CREW_PI, else `pi`) once per process; a "no" (not ready, no Pi, a
 * timeout) is asked again after PI_RETRY_MS. The #69 warning uses it when the engines' lookup has not run (`knownJevKey`).
 */
export function hasJevKey(env: NodeJS.ProcessEnv = process.env, timeoutMs = JEV_CHECK_TIMEOUT_MS): boolean {
	if (env.TYPESAFE_API_KEY) return true;
	const command = env.CREW_PI ?? defaultPiCommand();
	const seen = jevChecks.get(command);
	if (seen && (seen.ready || Date.now() - seen.at < PI_RETRY_MS)) return seen.ready;
	const ready = piReady(command, env, timeoutMs) || (hasWrapper(env) && piReady(defaultPiCommand(), env, timeoutMs));
	jevChecks.set(command, { at: Date.now(), ready });
	return ready;
}

/** One `pi auth check` through `command` for Jev's provider. */
const piReady = (command: string, env: NodeJS.ProcessEnv, timeoutMs: number): boolean => piAuthReady(command, env, ["--provider", "typesafe"], timeoutMs);

/**
 * One `pi auth check <check> --json --no-refresh` through `command`, in `env`: ready, or not (no Pi, cut off, an older Pi, no JSON). Never `--credentials`: only the status is read.
 * Also for a step's model (`--model <name>`, ADR 0040). An argument with a quote, a cmd.exe special character or a space is refused, as the step's own command line would be.
 */
export function piAuthReady(command: string, env: NodeJS.ProcessEnv, check: string[], timeoutMs = JEV_CHECK_TIMEOUT_MS): boolean {
	if ([command, ...check].some((a) => /["%!^&|<>]/.test(a)) || check.some((a) => /\s/.test(a))) return false;
	const [cmd, args, opts] = piSpawn(command, ["auth", "check", ...check, "--json", "--no-refresh"], env);
	const r = spawnSync(cmd, args, { ...opts, timeout: timeoutMs, encoding: "utf8", maxBuffer: 64 * 1024 });
	try {
		return r.status === 0 && JSON.parse(r.stdout).status === "ready";
	} catch {
		return false;
	}
}

/** The step's text with one line on why Jev was not there, when that is why a command was refused (#205), and `extra` (the broker's note). */
export function withJevNote(result: StepResult, steps: string, unavailable: string | undefined, extra?: string): StepResult {
	const unchecked = [...(result.asks ?? []), ...(result.ungrantable ?? [])].some((a) => a.reason === "Unchecked command");
	const lines = [...(unavailable && unchecked ? [`Jev is not available to ${steps} steps: ${unavailable}`] : []), ...(extra ? [extra] : [])];
	return lines.length ? { ...result, text: [result.text, ...lines].join("\n\n") } : result;
}
