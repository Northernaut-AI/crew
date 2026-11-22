import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "./run.ts";
import { MAX_GLOB_LENGTH, MAX_TIER2_GLOBS, readSettings, settingsTier2 } from "./settings.ts";
import { ALWAYS_TIER2, builtinTier2, CREW_ALWAYS_TIER2, DEFAULT_TIER2, dropCovered } from "./tier2-lists.ts";
import type { Job, Scenario } from "./types.ts";

/** An added line that would stop a test from running or failing (`.skip`, `.only`, `.todo`, `xit`, `fit`...). */
const WEAKENS_TESTS = /\.(only|skip|skipIf|todo|failing|fails)\b|\b(xit|xtest|xdescribe|fit|fdescribe)\s*\(/;

/**
 * What the fix did to the reproduction test files, from a `git diff -U0` (reproducer's commit to the fix).
 * Adding tests there is fine (a plan may ask for more cases in the same file); a removed or changed line,
 * an added skip/only/todo, or a binary change could weaken the reproduction test, so each is reported.
 */
export function reproTestEdits(diff: string): string[] {
	const out = new Set<string>();
	for (const { file, kind, text } of diffLines(diff)) {
		if (kind === "binary") out.add(`${file} (binary change)`);
		else if (kind === "-") out.add(`${file} (changed or removed lines)`);
		else if (WEAKENS_TESTS.test(text)) out.add(`${file} (adds a skip, only or todo)`);
	}
	return [...out];
}

/** The added and removed lines of a `git diff -U0`, with their file; header lines are never mistaken for content. */
function diffLines(diff: string): { file: string; kind: "+" | "-" | "binary"; text: string }[] {
	const out: { file: string; kind: "+" | "-" | "binary"; text: string }[] = [];
	let file = "";
	let header = false;
	for (const line of diff.split(/\r?\n/)) {
		if (line.startsWith("diff --git ")) {
			file = line.match(/^diff --git a\/(.*) b\//)?.[1] ?? line.slice(11);
			header = true;
		} else if (line.startsWith("@@")) header = false;
		else if (header) {
			if (line.startsWith("Binary files")) out.push({ file, kind: "binary", text: "" });
		} else if (line.startsWith("-") || line.startsWith("+")) out.push({ file, kind: line[0] as "+" | "-", text: line.slice(1) });
	}
	return out;
}

/** Test files, by the usual layouts; crew checks only these for scenario tests and skips. */
export const TEST_FILE = /(^|\/)(tests?|__tests__|specs?|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$|(^|\/)test_[^/]*\.py$/;
/** What a pass of the test command does not prove when the diff changed it: what it runs, its config, or deleted test files (#81). Also read by crew improve's test check (#187). */
export const TEST_SETUP = /(^|\/)(package\.json|(jest|vitest|playwright|karma|cypress|ava|wdio)\.config\.[a-z]+|\.mocharc[^/]*|pytest\.ini|tox\.ini|setup\.cfg|pyproject\.toml|conftest\.py|bunfig\.toml|deno\.jsonc?|Makefile)$/;

/**
 * The cells of a plan table row (#342), trimmed, without the outer pipes: a `|` ends a cell only when it is not written `\|` and not
 * inside a code span (a backtick run that a run of the same length closes later on the line). `\|` is a `|` in the cell. A backtick run
 * that nothing closes is plain text, so a lone backtick does not join the rest of the row. GitHub markdown still splits on a `|` in a
 * code span; crew reads the cell the planner meant for the plan's shape, and both ways for its checks (`planRowReadings`).
 */
export function planCells(line: string): string[] {
	const cells: string[] = [];
	let cell = "";
	for (let i = 0; i < line.length; ) {
		if (line.startsWith("\\|", i)) {
			cell += "|";
			i += 2;
		} else if (line[i] === "`") {
			const run = /^`+/.exec(line.slice(i))?.[0].length ?? 1;
			const close = closingRun(line, i + run, run);
			const end = close < 0 ? i + run : close + run;
			cell += line.slice(i, end).replace(/\\\|/g, "|");
			i = end;
		} else if (line[i] === "|") {
			cells.push(cell.trim());
			cell = "";
			i++;
		} else cell += line[i++];
	}
	cells.push(cell.trim());
	return cells.slice(1, -1);
}

/**
 * Both readings of a plan row (#342): `planCells`, and the row split on every `|` as crew read it before (and as the panel shows a row
 * whose `|` is in a code span, since GitHub markdown splits there too). Every plan check takes what either reading finds, so a code span
 * can never hide a Tier 2 path or a deletion: the plan can only make a job more cautious. One reading when both agree.
 */
export function planRowReadings(line: string): string[][] {
	const cells = planCells(line);
	const split = line.split("|").slice(1, -1).map((c) => c.trim());
	return cells.length === split.length && cells.every((c, i) => c === split[i]) ? [cells] : [cells, split];
}

/** Where a backtick run of exactly `n` starts at or after `from`, or -1. */
function closingRun(line: string, from: number, n: number): number {
	const re = /`+/g;
	re.lastIndex = from;
	for (let m = re.exec(line); m; m = re.exec(line)) if (m[0].length === n) return m.index;
	return -1;
}

/**
 * The plan's scenarios: rows of `| S<n> | Scenario | Steps in the app | Data | Expected |`, wherever they are.
 * `S<n>`, not a plain number, so plannedTier2 (numbered plan steps) never reads them, and they never hide a step. At most 12.
 */
export function planScenarios(plan: string): Scenario[] {
	const out = new Map<number, Scenario>();
	for (const line of plan.split(/\r?\n/)) {
		if (!line.trim().startsWith("|")) continue;
		const cells = planCells(line);
		const n = Number(cells[0]?.match(/^\**S(\d{1,2})\**$/i)?.[1]);
		if (!n || cells.length < 5 || out.has(n)) continue;
		out.set(n, { n, name: cells[1], steps: cells[2], data: cells[3], expected: cells[4] });
	}
	return [...out.values()].slice(0, 12);
}

/**
 * Scenario checks on the added lines of the test files (`git diff -U0`, base to the reviewed commit):
 * every scenario needs a test named `scenario-<n>`, and no added line may skip, focus or todo a test.
 */
export function scenarioProblems(diff: string, scenarios: Scenario[]): string[] {
	const added = diffLines(diff).filter((l) => l.kind === "+");
	const text = added.map((l) => l.text).join("\n");
	// `scenario-2` in a test title, or `test_scenario_2` / `TestScenario2`-style names; never matches scenario-12 for 1.
	const missing = scenarios.filter((s) => !new RegExp(`scenario[-_]?${s.n}(?!\\d)`, "i").test(text)).map((s) => `S${s.n}`);
	const skips = [...new Set(added.filter((l) => WEAKENS_TESTS.test(l.text)).map((l) => l.file))];
	return [...(missing.length ? [`no scenario-<n> test for ${missing.join(", ")}`] : []), ...(skips.length ? [`a test is skipped, focused or todo in ${skips.join(", ")}`] : [])];
}

/** The built-in Tier 2 lists (src/tier2-lists.ts), for the panel to show what applies when nothing else is set. */
export const tier2Builtins = (): { defaults: string[]; always: string[] } => ({ defaults: [...DEFAULT_TIER2], always: [...ALWAYS_TIER2] });

/** Where a Tier 2 glob comes from. */
export type Tier2Origin = "always" | "risk-map.yml" | "folder" | "global" | "defaults" | "exception";
export interface Tier2Source {
	glob: string;
	source: Tier2Origin;
}

/** Tier 2 globs from the repo's risk-map.yml (items under `tier2:`), or undefined with no file. Ported from northernaut-pi extensions/lib/gate-rules.ts. */
export function riskMapGlobs(repo: string): string[] | undefined {
	const file = join(repo, "risk-map.yml");
	return existsSync(file) ? riskMapItems(readFileSync(file, "utf8")) : undefined;
}

/**
 * `riskMapGlobs` of the risk-map.yml in commit `ref` (#163), before a worktree of it exists: undefined with no file there. `ref` is
 * a sha or `origin/<branch>` that crew checked; reads the object store only.
 */
export async function riskMapAt(repo: string, ref: string): Promise<string[] | undefined> {
	const listed = await run("git", ["ls-tree", "-l", ref, "--", "risk-map.yml"], repo); // mode, type, object, size: before any read
	if (!listed) return undefined;
	const size = /^\d+ blob [0-9a-f]+ +(\d+)\t/.exec(listed)?.[1];
	if (size === undefined) throw new Error(`risk-map.yml in ${ref} is not a file that git can read, so crew cannot read its Tier 2 globs`);
	if (Number(size) > MAX_RISK_MAP_BYTES) throw new Error(`risk-map.yml in ${ref} is ${size} bytes, over crew's limit of ${MAX_RISK_MAP_BYTES} (64 KB), so crew does not read it`);
	return riskMapItems(await run("git", ["show", `${ref}:risk-map.yml`], repo));
}

/** Far past what 100 globs of 200 characters need; a bigger file is refused, never read (fail closed). */
const MAX_RISK_MAP_BYTES = 64 * 1024;

function riskMapItems(text: string): string[] {
	const globs: string[] = [];
	let inTier2 = false;
	for (const line of text.split(/\r?\n/)) {
		if (/^\S/.test(line)) inTier2 = /^tier2\s*:/.test(line);
		const item = inTier2 ? line.match(/^\s*-\s*["']?([^"'#]+?)["']?\s*(#.*)?$/) : null;
		if (item) globs.push(item[1].trim());
	}
	return globs;
}

/**
 * Every Tier 2 glob that applies to this folder, once each, with where it comes from. In this order: the files that are always
 * Tier 2, the built-in defaults when the repo has no risk-map.yml, the repo's risk-map.yml, this folder's setting, the global
 * setting. The settings only add, as in the permission gate, which gets them as CREW_TIER2_GLOBS (#145, #153). A broken settings.json throws.
 */
export function tier2Sources(repo: string, home: string): Tier2Source[] {
	const { folder, global, exclude } = settingsTier2(readSettings(home), repo);
	return mergeTier2(riskMapGlobs(repo), folder, global, exclude);
}

/** The built-in entries the settings leave out for this folder (`tier2Exclude`, #143), for the gate's CREW_TIER2_EXCLUDE. A broken settings.json throws. */
export const settingsTier2Exclude = (repo: string, home: string): string[] => settingsTier2(readSettings(home), repo).exclude;

/**
 * The globs the settings add for this folder (its own, then the global ones, once each), for the gate's CREW_TIER2_GLOBS (#145).
 * At most MAX_TIER2_GLOBS, each at most MAX_GLOB_LENGTH characters: `checkSettings` refuses a file with more.
 */
export const settingsTier2Globs = (repo: string, home: string): string[] => {
	const { folder, global } = settingsTier2(readSettings(home), repo);
	return mergeTier2([], folder, global).filter((s) => s.source === "folder" || s.source === "global").map((s) => s.glob);
};

/**
 * `tier2Sources` from its lists: the repo file's (undefined: no file), the folder's, the global one, and the built-in entries the
 * settings leave out (#143). As in the gate: the excludes apply only with no file, never to the always list, and before the
 * settings' globs, so a glob in the settings puts an entry back. With no folder, the global scope.
 */
export function mergeTier2(file: string[] | undefined, folder: string[], global: string[], exclude: readonly string[] = [], exceptions: readonly string[] = []): Tier2Source[] {
	const out: Tier2Source[] = [];
	const add = (globs: readonly string[], source: Tier2Origin) => {
		for (const glob of globs.map((g) => g.trim())) if (glob && !out.some((o) => o.glob === glob)) out.push({ glob, source });
	};
	add(ALWAYS_TIER2, "always");
	add(CREW_ALWAYS_TIER2, "always"); // #193: Claude Code's config, also for a job with a risk-map.yml
	if (!file) add(builtinTier2(exclude), "defaults");
	add(file ?? [], "risk-map.yml");
	add(folder, "folder");
	add(global, "global");
	add(exceptions, "exception"); // ADR 0034: the exceptions to Skip Tier 2 rules, only for a job that skips
	return out;
}

export const tier2Globs = (repo: string, home: string): string[] => tier2Sources(repo, home).map((s) => s.glob);

/**
 * A job's Tier 2 globs, with their sources (#159). The repo map is the one crew read from the main checkout at the job's start
 * (`job.riskMap`), for the whole job: a worker cannot change that file, and an edit a person makes there later does not move the
 * rules under a running job. A job saved before has none, and reads the main checkout's file now, as before. The settings are
 * read fresh: their globs add, and their `tier2Exclude` (#143) leaves built-in entries out of a job with no map (`jobTier2Exclude`).
 */
export function jobTier2Sources(job: Pick<Job, "repo" | "baseRepo" | "riskMap" | "ci" | "tier2Lifted" | "skipTier2" | "tier2Off">, home: string): Tier2Source[] {
	const repo = job.baseRepo ?? job.repo;
	const { folder, global, except } = settingsTier2(readSettings(home), repo);
	const kept = job.skipTier2 && !job.ci ? except : [];
	return mergeTier2(job.riskMap ? job.riskMap.globs : riskMapGlobs(repo), folder, global, jobTier2Exclude(job, home), kept).filter((s) => !liftedFor(job, s, kept));
}

/** Secret files: Skip Tier 2 rules never frees them; only a person's yes at a stop that names them does (ADR 0034). */
export const SECRET_TIER2: readonly string[] = [".env*", "**/.env*", ".npmrc", "**/.npmrc"];

/**
 * Whether a person may free this Tier 2 source for one job (ADR 0034): the built-in list (only in a folder with no risk-map.yml, where
 * the gate takes CREW_TIER2_EXCLUDE) and your own paths. Never an Always entry or a repo's risk-map.yml entry: the gate keeps those.
 */
export const liftable = (s: Tier2Source): boolean => ["defaults", "folder", "global", "exception"].includes(s.source);

/**
 * Whether this job no longer counts `s` as Tier 2: a person's yes at a Tier 2 stop (`tier2Lifted`), or Skip Tier 2 rules (`skipTier2`),
 * which keeps secret files and the owner's exceptions (`kept`: `skipTier2Except`, ADR 0034). `tier2Off` (ADR 0036): every source.
 */
const liftedFor = (job: Pick<Job, "ci" | "tier2Lifted" | "skipTier2" | "tier2Off">, s: Tier2Source, kept: readonly string[]): boolean =>
	!job.ci && (!!job.tier2Off || (liftable(s) && (!!job.tier2Lifted?.includes(s.glob) || (!!job.skipTier2 && s.source !== "exception" && !SECRET_TIER2.includes(s.glob) && !kept.includes(s.glob)))));

/**
 * The settings' `tier2Exclude` for a job's steps (CREW_TIER2_EXCLUDE) and crew's checks, read fresh, or none (#143). Only for a job
 * that saw no risk-map.yml at its start on any side (`riskMap` `{}`): the gate picks its branch by whether the file exists at each
 * call, so a step that deletes a map would otherwise switch the gate onto the excludes. A job saved before #159 gets none. A CI
 * job: the excludes it saved at its start (`ci.tier2Exclude`).
 */
export function jobTier2Exclude(job: Pick<Job, "repo" | "baseRepo" | "riskMap" | "ci" | "tier2Lifted" | "skipTier2" | "tier2Off">, home: string): string[] {
	if (job.ci) return job.ci.tier2Exclude ?? [];
	if (!job.riskMap || job.riskMap.globs || job.tier2Off) return []; // tier2Off: CREW_TIER2_OFF says it all (ADR 0036)
	// The built-in entries this job may change (ADR 0034) go to the gate as excludes too, so it refuses no more than crew checks.
	const { exclude, except } = settingsTier2(readSettings(home), job.baseRepo ?? job.repo);
	const freed = builtinTier2().filter((glob) => liftedFor(job, { glob, source: "defaults" }, job.skipTier2 ? except : []));
	return [...new Set([...exclude, ...freed])];
}

export const jobTier2Globs = (job: Pick<Job, "repo" | "baseRepo" | "riskMap" | "ci" | "tier2Lifted" | "skipTier2" | "tier2Off">, home: string): string[] => jobTier2Sources(job, home).map((s) => s.glob);

/**
 * CREW_TIER2_GLOBS for a job's step (#145, #159): every glob crew's own checks use, so the gate never checks less than crew. The
 * gate reads risk-map.yml in the job's worktree, which can differ from the main checkout's; it only adds these. A CI job: the
 * globs it saved at its start, and the settings now. The gate drops a glob over MAX_GLOB_LENGTH characters and everything past
 * MAX_TIER2_GLOBS without a word, so crew refuses such a list instead (fail closed).
 */
/** `gateTier2Globs`' refusal: a list the permission gate would cut (#163 names whose map caused it). */
export class GateLimitError extends Error {}

export function gateTier2Globs(job: Pick<Job, "repo" | "baseRepo" | "riskMap" | "ci" | "tier2Lifted" | "skipTier2" | "tier2Off">, home: string): string[] {
	const globs = dropCovered(job.ci ? [...new Set([...job.ci.tier2Globs, ...settingsTier2Globs(job.baseRepo ?? job.repo, home)])] : jobTier2Globs(job, home));
	const long = globs.find((g) => g.length > MAX_GLOB_LENGTH);
	if (long) throw new GateLimitError(`a Tier 2 glob is over ${MAX_GLOB_LENGTH} characters (${JSON.stringify(long.slice(0, 40))}...), so the permission gate would drop it: shorten it in risk-map.yml or the settings`);
	if (globs.length > MAX_TIER2_GLOBS) throw new GateLimitError(`risk-map.yml and the settings have ${globs.length} Tier 2 globs together, and the permission gate takes at most ${MAX_TIER2_GLOBS}: it would drop the rest. Remove some from risk-map.yml or the settings (tier2Paths)`);
	return globs;
}

// A Tier 2 glob as the gate reads it (northernaut-pi 8f50549): a double star and a slash is zero or more whole folders, so the glob for .env files never matches process.env.
export function globToRegex(glob: string): RegExp {
	let re = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === "*" && glob[i + 1] === "*") {
			i++;
			if (glob[i + 1] === "/") {
				re += "(?:.*/)?";
				i++;
			} else re += ".*";
		} else if (c === "*") re += "[^/]*";
		else if (c === "?") re += "[^/]";
		else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`^${re}$`, "i");
}

/** Repo-relative paths that match a Tier 2 glob. */
export function tier2Hits(paths: string[], globs: string[]): string[] {
	const res = globs.map(globToRegex);
	return paths.filter((p) => {
		const rel = p.replace(/\\/g, "/").replace(/^\.\//, "");
		return res.some((r) => r.test(rel));
	});
}

/**
 * The paths in a plan row's Files cell (words with a `.` or a `/`), each with whether the planner wrote `(deleted)` right after it
 * (src/prompts.ts, #139). The marker never hides a path: `src/a.ts(deleted)` is still `src/a.ts` for the Tier 2 check.
 */
export function planFiles(cell: string): { path: string; deleted: boolean }[] {
	const words = cell.split(/[\s,`*]+/);
	return words.flatMap((w, i) => {
		const marked = /^(.*?)\(deleted\)$/i.exec(w);
		const path = marked ? marked[1] : w;
		return /[./]/.test(path) ? [{ path, deleted: !!marked || /^\(deleted\)$/i.test(words[i + 1] ?? "") }] : [];
	});
}

/**
 * Tier 2 in the planner's plan (planner skill template): a step marked TIER 2, a table row with tier 2,
 * or a Tier 2 path in a row's Files column. The plan can only make a job more cautious, never less.
 */
export function plannedTier2(plan: string, globs: string[]): string[] {
	const hits = new Set<string>();
	if (/TIER 2\s*-\s*needs human/i.test(plan)) hits.add("a step marked TIER 2");
	for (const line of plan.split(/\r?\n/)) {
		if (!line.trim().startsWith("|")) continue;
		for (const cells of planRowReadings(line)) {
			if (cells.length < 5 || !/^\d+$/.test(cells[0])) continue;
			if (/^2\b/.test(cells[4])) hits.add(`step ${cells[0]} (tier 2)`);
			for (const f of tier2Hits(planFiles(cells[2]).map((p) => p.path), globs)) hits.add(f);
		}
	}
	return [...hits];
}

const PLAN_COLUMNS = "| # | Step | Files | Test | Tier | Done when |";
export const PLAN_LINES: [name: string, line: RegExp][] = [["Out of scope:", /^\W*out of scope\W*:/im], ["Verify:", /^\W*verify\W*:/im]];

/**
 * Why crew cannot read a local job's plan as the planner skill's template (#231), or none: at least one numbered row of PLAN_COLUMNS,
 * 6 cells in each, a Tier of 0, 1 or 2 (the skill's tiers: #231 says 1 or 2, but a docs-only step is Tier 0), Files, Test and Done
 * when filled in, and the `Out of scope:` and `Verify:` lines.
 * `plannedTier2` and `planChanges` read the Files and Tier cells by position (`planCells`): a plan of another shape gives them nothing to read.
 */
export function planShapeErrors(plan: string): string[] {
	const errors: string[] = [];
	let rows = 0;
	for (const line of plan.split(/\r?\n/)) {
		if (!line.trim().startsWith("|")) continue;
		const cells = planCells(line); // a | in a code span or written \| stays in its cell (#342); the checks read both ways (planRowReadings)
		if (!/^\d+$/.test(cells[0] ?? "")) continue;
		rows++;
		const step = `step ${cells[0]}`;
		if (cells.length !== 6) {
			errors.push(`${step} has ${cells.length} cells, not the 6 of ${PLAN_COLUMNS}`);
			continue;
		}
		if (!/^[012]\b/.test(cells[4])) errors.push(`${step}: the Tier cell is not 0, 1 or 2`); // not its text: "Tier 2" in a note is a Tier 2 stop's cause (review M7)
		for (const [i, name] of [[2, "Files"], [3, "Test"], [5, "Done when"]] as const) if (!cells[i]) errors.push(`${step}: the ${name} cell is empty`);
	}
	if (!rows) errors.push(`no numbered step rows: the plan needs the table ${PLAN_COLUMNS} with rows numbered 1, 2, ...`);
	for (const [name, re] of PLAN_LINES) if (!re.test(plan)) errors.push(`no "${name}" line`);
	return errors;
}
