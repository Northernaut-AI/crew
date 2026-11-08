import { spawn } from "node:child_process";
import type { ClassifierOptions } from "@earendil-works/pi-ai";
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

const runPi: RunPi = (command, args) => new Promise((resolve) => {
	const isCmd = command.toLowerCase().endsWith(".cmd");
	const line = [command, ...args].map((a) => `"${a}"`).join(" ");
	const child = spawn(isCmd ? "cmd.exe" : command, isCmd ? ["/d", "/s", "/c", `"${line}"`] : args, { windowsHide: true, windowsVerbatimArguments: isCmd, stdio: ["ignore", "pipe", "ignore"], timeout: 15_000 });
	let out = "";
	child.stdout.on("data", (d) => (out = (out + d).slice(0, 4096)));
	child.on("error", (e: NodeJS.ErrnoException) => resolve({ error: e.code ?? "it did not start" }));
	child.on("close", (code) => resolve({ code, out }));
});

/** One `pi auth print-api-key` per Pi command and job process (#205): in memory only. */
const piKeys = new Map<string, Promise<{ key: string } | { reason: string }>>();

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

/** The key for Jev: TYPESAFE_API_KEY in crew's environment, else Pi's login (CREW_PI, else `pi`, `pi.cmd` on Windows). */
export async function jevKey(env: NodeJS.ProcessEnv, run: RunPi = runPi): Promise<{ key: string; from: "TYPESAFE_API_KEY" | "Pi's login" } | { reason: string }> {
	if (env.TYPESAFE_API_KEY) return { key: env.TYPESAFE_API_KEY, from: "TYPESAFE_API_KEY" };
	const command = env.CREW_PI ?? (process.platform === "win32" ? "pi.cmd" : "pi");
	let found = piKeys.get(command);
	if (!found) piKeys.set(command, (found = piKey(command, run)));
	const k = await found;
	return "key" in k ? { key: k.key, from: "Pi's login" } : { reason: `no TYPESAFE_API_KEY, and ${k.reason}` };
}

/** Jev for a step: the classifier on the key `jevKey` finds, or why there is none. */
export async function jevAccess(env: NodeJS.ProcessEnv, run?: RunPi): Promise<JevAccess> {
	const k = await jevKey(env, run);
	return "key" in k ? { classify: jevClassifier(k.key), from: k.from } : { unavailable: k.reason };
}

/** The step's text with one line on why Jev was not there, when that is why a command was refused (#205). */
export function withJevNote(result: StepResult, steps: string, unavailable: string | undefined): StepResult {
	const unchecked = [...(result.asks ?? []), ...(result.ungrantable ?? [])].some((a) => a.reason === "Unchecked command");
	return unavailable && unchecked ? { ...result, text: `${result.text}\n\nJev is not available to ${steps} steps: ${unavailable}` } : result;
}
