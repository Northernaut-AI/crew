import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULTS } from "../src/config.ts";
import { type EnvReader, readsEnvAny } from "../src/decisions.ts";
import { Refusals } from "../src/engines/durable-gate.ts";
import { Crew } from "../src/flow.ts";
import { Store } from "../src/store.ts";
import type { StartOptions } from "../src/flow-new-job.ts";
import type { Actions, CommandAsk, Engine, StepRequest, StepResult } from "../src/types.ts";
import * as fixtureRules from "./fixtures/gate-rules.ts";
import { PLAN6 } from "./fake-crew.ts";

/**
 * Job j202611081954g293 (#221, crew-smoke, Claude Code 2.1.319 on Windows), as fake engines: "Add one line at the end of README.md". It
 * parked three times after its work was committed, each time on a check the gate could not read: these are its two checks.
 */
export const UNCHECKED = (command: string): CommandAsk => ({ command, reason: "Unchecked command" });
export const CHECK = 'cd "/c/Users/F K/crew-smoke" && git status --short && tail -c 20 README.md | od -c | tail -3';
export const CHECK2 = "git status && git diff -- README.md && tail -n 1 README.md && od -c README.md | tail -n 3 && git log --oneline -3";
export const DONE = "Added the line.\nFiles changed: README.md\nTask: done";
const OK = "Verdict: APPROVE";

export type Reply = string | ((req: StepRequest) => StepResult);
/**
 * What a worker step does: edit (crew commits it), the commands the gate refused (`asks`: as unchecked or by Jev; `other`: as outbound;
 * `tier2`: file changes refused as Tier 2; `unread`: file changes the gate could not check), and its report. The fake engine keeps them as the real engines do (`Refusals`).
 */
export interface Round { edit?: boolean; asks?: CommandAsk[]; other?: string[]; tier2?: string[]; unread?: string[]; text?: string }

/**
 * A job of a local repo with fake engines: the worker plays `rounds`, the other roles answer from `replies`. `files`: the job's diff
 * (the stop list reads it). `start`: the job's start options (default: no person approves the plan or the push).
 */
export function makeJob(o: { rounds: Round[]; replies?: Record<string, Reply[]>; settings?: object; files?: string[]; start?: StartOptions }) {
	const home = mkdtempSync(join(tmpdir(), "crew-fake-job-"));
	writeFileSync(join(home, "settings.json"), JSON.stringify(o.settings ?? {}));
	const calls: StepRequest[] = [];
	const files = o.files ?? ["README.md"];
	const a = {
		branch: "", sha: "base", dirty: false, commits: 0, history: ["base"], remote: undefined as string | undefined,
		async prepareBranch(_r: string, b: string) { a.branch = b; },
		async head() { return { branch: a.branch, sha: a.sha }; },
		async branchTips() { return { [a.branch]: a.sha }; },
		async isAncestor(_r: string, x: string, y: string) { return a.history.indexOf(x) >= 0 && a.history.indexOf(x) <= a.history.indexOf(y); },
		async uncommitted() { return a.dirty ? ["README.md"] : []; },
		async commitAll() {
			if (!a.dirty) return false;
			a.dirty = false;
			a.history.push((a.sha = `c${++a.commits}`));
			return true;
		},
		async changedFiles(_r: string, from: string, to: string) { return from === to ? [] : files; },
		async diffChanges(_r: string, from: string, to: string) { return from === to ? [] : files.map((path) => ({ path, status: "modified" as const, removed: 0 })); },
		async remoteSha() { return a.remote; },
		async push() { a.remote = a.sha; },
		async findPr() { return undefined; },
		async createPr() { return "https://github.com/x/crew-smoke/pull/1"; },
		async findIssue() { return undefined; },
		async createIssue() { return "https://github.com/x/crew-smoke/issues/1"; },
		async diffSummary() { return " README.md | 1 +"; },
	};
	const rounds = [...o.rounds];
	const engine: Engine = {
		async runStep(req: StepRequest): Promise<StepResult> {
			calls.push(req);
			if (req.role !== "worker") {
				const next = o.replies?.[req.role]?.shift() ?? (req.role === "reviewer" ? OK : PLAN6);
				return typeof next === "function" ? next(req) : { text: next, cost: 0.1 };
			}
			const r = rounds.shift() ?? { text: "nothing to do" };
			if (r.edit) a.dirty = true;
			const refusals = new Refusals();
			for (const x of r.asks ?? []) refusals.add("bash", `${x.reason} (blocked: no UI to confirm): ${x.command}`, x.command, false, x.jev);
			for (const c of r.other ?? []) refusals.add("bash", `crew worker may not send work outside (the crew pushes after a human approves): ${c}`, c);
			for (const f of r.tier2 ?? []) refusals.add("edit", `Tier 2 file (blocked: no UI to confirm): ${f}`);
			for (const f of r.unread ?? []) refusals.add("edit", `File change could not be checked (EACCES) (blocked: no UI to confirm): ${f}`);
			return { text: r.text ?? DONE, cost: 0.1, ...refusals.result() };
		},
	};
	const store = new Store(home);
	const crew = new Crew(store, engine, a as unknown as Actions, () => DEFAULTS, async () => ({ exitCode: 0, output: "" }));
	const run = async () => crew.start("Add one line at the end of README.md", "/repo", o.start ?? { autoApprove: true });
	return { crew, store, calls, a, home, run, workers: () => calls.filter((c) => c.role === "worker") };
}

/**
 * A northernaut-pi checkout for CREW_PI_REPO whose gate rules are tests/fixtures/gate-rules.ts (3edf66f): with no rules that load, the
 * judge and the precedents allow nothing (#217). `extraReader`: one more command the gate's `readsEnvironment` knows. `dir`: where
 * (Pi's install folder of the package, for a fake Pi home).
 */
export function fakePiRepo(extraReader?: string, dir = mkdtempSync(join(tmpdir(), "crew-pi-"))): string {
	mkdirSync(join(dir, "extensions", "lib"), { recursive: true });
	// A file URL, never a bare path: on Windows `C:\...` is no import specifier (Node reads `c:` as a URL scheme), and the rules would not load.
	const fixture = JSON.stringify(pathToFileURL(resolve(import.meta.dirname, "fixtures", "gate-rules.ts")).href);
	const extra = extraReader === undefined ? "" : `import { readsEnvironment as base } from ${fixture};\nexport function readsEnvironment(c: string): boolean { return c === ${JSON.stringify(extraReader)} || base(c); }\n`;
	writeFileSync(join(dir, "extensions", "lib", "gate-rules.ts"), `export * from ${fixture};\n${extra}`);
	writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "northernaut-pi" })); // the gate by identity (#221 final review I2)
	return dir;
}

/** The gate's environment readers of the fixture rules, in an empty folder: what `envReaderFor` gives with CREW_PI_REPO's rules. */
export const fixtureEnv: EnvReader = (c) => readsEnvAny(c, fixtureRules, tmpdir());

