/**
 * The stop tables: what makes crew stop for a person in a job that approves its own plan, push or merge. A list run's table (#96,
 * ADR 0012), for @oecer's decisions: each row's `stops` says stop (true) or continue (false), and a row "to be decided" stops. A local
 * job's stop list (#188, ADR 0024, the owner's ruling): a Tier 2 path, a tracked file deleted outside the plan, a file that looks like a
 * secret; nothing else. `needsPerson` picks the table: on the paths a skipped plan names, on the diff before every unattended push
 * (`stopListPush`, from `unattendedPushStop`), and a list run on the PR's files and local diff before each merge (src/list-run.ts).
 * The #77 checks (`pushNeedsPerson`) keep their gate, URL, verdict and cost checks, and leave the files to the tables.
 */
import { jobTier2Sources, planFiles, type Tier2Origin, type Tier2Source, tier2Hits } from "./ci-checks.ts";
import type { Actions, Job } from "./types.ts";

/** One file of a change: what happened to it, the lines it lost, and whether it is a gitlink (a repo inside the repo). */
export interface FileChange {
	path: string;
	status: "added" | "deleted" | "modified";
	removed: number;
	gitlink?: boolean;
	/** A binary file: git counts no lines for it, so its removed lines say nothing. */
	binary?: boolean;
}

/** More lines removed than this, in all files together, stops the run. To be decided by @oecer (#96). */
export const MAX_REMOVED_LINES = 300;

const ENV = /(^|\/)\.env[^/]*$/i; // case-insensitive: Windows and macOS read .ENV as .env
const ENV_EXAMPLE = /(^|\/)\.env\.example$/i;
const anywhere = (names: string[]) => names.flatMap((name) => [name, `**/${name}`]);
/** CI config, package.json and lockfiles: the ci-deps row, which @oecer decides. */
const CI_DEPS_GLOBS = [
	".github/**", ".gitlab-ci.yml", ".gitlab/**", ".circleci/**", "azure-pipelines.yml", "bitbucket-pipelines.yml", ".buildkite/**", ".travis.yml", ".drone.yml", "Jenkinsfile",
	...anywhere(["package.json", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"]),
];
const CI_FOLDERS = [".github/workflows", ".github/actions", ".gitlab", ".circleci", ".azure-pipelines", ".buildkite", ".woodpecker", ".semaphore", ".tekton"];
/**
 * CI config (fix round 2): auto merge never merges a PR that changes it, whatever the risk map says, since its own checks then cannot be
 * trusted. A folder counts as its own path too, and `.github` itself (fix round 3): a symlink that replaces the folder changes CI.
 */
export const CI_GLOBS = [".github", ...CI_FOLDERS.flatMap((dir) => [dir, `${dir}/**`]), ".gitlab-ci.yml", "azure-pipelines.yml", "bitbucket-pipelines.yml", ".travis.yml", ".drone.yml", ".woodpecker.yml", "Jenkinsfile", "**/Jenkinsfile", "appveyor.yml", ".appveyor.yml", "cloudbuild.yaml", "cloudbuild.yml", "buildspec.yml"];
/** Crew's and the gate's own rules, Claude Code's config (#193), git hooks, and package manager config that runs code or points elsewhere: the rules row, which always stops. */
const RULES_GLOBS = ["risk-map.yml", ".crew.json", ".pi/**", ".claude/**", "**/.claude/**", ".gitmodules", ".githooks/**", ".husky/**", ".yarn/**", "pnpm-workspace.yaml", ...anywhere([".npmrc", ".yarnrc", ".yarnrc.yml", "bunfig.toml", ".pnpmfile.cjs", "product-pack.yml", ".mcp.json", "CLAUDE.md", "CLAUDE.local.md"])];
/**
 * Also always a stop in a local job (fix round 3): agent context files that Pi loads into every step's prompt with no project trust, hook
 * managers that read their config when a hook runs, and editor and dev-environment config that runs commands.
 */
export const TOOL_RUN_GLOBS = [
	...anywhere(["AGENTS.md", "AGENTS.override.md"]),
	"lefthook.yml", "lefthook.yaml", ".lefthook.yml", ".lefthook.yaml", "lefthook-local.yml", "lefthook-local.yaml", ".lefthook-local.yml", ".pre-commit-config.yaml", ".overcommit.yml", ".huskyrc*", ".lintstagedrc*", "lint-staged.config.*", "simple-git-hooks*", ".simple-git-hooks*",
	".vscode/tasks.json", ".vscode/launch.json", ".vscode/settings.json", ".devcontainer/**", ".devcontainer.json", ".tool-versions", ".envrc",
	// Pi's skills and agent files from .agents folders, and every config path mise reads (fix round 4)
	".agents/**", "**/.agents/**", "mise.toml", ".mise.toml", "mise.*.toml", ".mise.*.toml", "mise/**", ".mise/**", ".config/mise.toml", ".config/mise/**",
];

/** The #77 list: always a person's call before an unattended push outside a list run, whatever risk-map.yml says. The union of the two rows below. */
export const PUSH_GUARD_GLOBS = [...CI_DEPS_GLOBS, ...RULES_GLOBS];

const GIT_FILES = /(^|\/)\.gitmodules$/;

/** A Tier 2 glob with its source (`tier2Sources`), or a bare glob whose source crew does not know. */
export type Tier2Glob = string | Tier2Source;

export interface ListStopRow {
	id: string;
	/** What the row looks for, in the note a person reads. */
	rule: string;
	/** The rule for these matches, when it depends on them (the tier2 row names where its globs come from, #148). */
	ruleFor?(files: FileChange[], tier2: Tier2Glob[]): string;
	/** True: stop. False: continue. A row "to be decided" stops. */
	stops: boolean;
	/** The paths (or a short reason) that match. `tier2` is the main checkout's Tier 2 globs. */
	hits(files: FileChange[], tier2: Tier2Glob[]): string[];
}

const paths = (files: FileChange[]) => files.map((f) => f.path);
const globOf = (g: Tier2Glob) => (typeof g === "string" ? g : g.glob);
/** Where a Tier 2 glob comes from, in the note a person reads. */
const FROM: Record<Tier2Origin, string> = { always: "crew's always-Tier-2 list", "risk-map.yml": "risk-map.yml", folder: "settings", global: "settings", defaults: "crew's built-in list" };

/** The tier2 row's rule: the sources of the globs that match, or both places when a matching glob has no known source. */
function tier2Rule(files: FileChange[], tier2: Tier2Glob[]): string {
	const matching = tier2.filter((g) => tier2Hits(paths(files), [globOf(g)]).length);
	if (!matching.length || matching.some((g) => typeof g === "string")) return "a Tier 2 path (risk-map.yml or settings)";
	return `a Tier 2 path from ${[...new Set(matching.map((g) => FROM[(g as Tier2Source).source]))].join(" and ")}`;
}

export const LIST_STOPS: ListStopRow[] = [
	{ id: "env", rule: "a .env file changed or added, but not .env.example", stops: true, hits: (f) => paths(f).filter((p) => ENV.test(p) && !ENV_EXAMPLE.test(p)) },
	{
		id: "deleted", rule: `a file deleted, a binary file changed, or more than ${MAX_REMOVED_LINES} lines removed`, stops: true, // threshold to be decided
		hits: (f) => {
			const removed = f.reduce((n, c) => n + c.removed, 0);
			const binary = f.filter((c) => c.binary && c.status !== "added").map((c) => `${c.path} (binary)`); // its lines are not counted
			return [...paths(f.filter((c) => c.status === "deleted")), ...binary, ...(removed > MAX_REMOVED_LINES ? [`${removed} lines removed`] : [])];
		},
	},
	{ id: "tier2", rule: "a Tier 2 path (risk-map.yml or settings)", ruleFor: tier2Rule, stops: true, hits: (f, tier2) => tier2Hits(paths(f), tier2.map(globOf)) }, // to be decided, per path
	// package.json: any change, crew does not read which section moved. To be decided.
	{ id: "ci-deps", rule: "CI config, package.json or a lockfile", stops: true, hits: (f) => tier2Hits(paths(f), CI_DEPS_GLOBS) },
	// Not for a decision: a change here can turn off a check or run code. Always stops.
	{ id: "rules", rule: "crew's or the gate's rules, Claude Code config, git hooks or package manager config", stops: true, hits: (f) => tier2Hits(paths(f), RULES_GLOBS) },
	{ id: "git", rule: "a nested git repository or .gitmodules", stops: true, hits: (f) => paths(f.filter((c) => c.gitlink || GIT_FILES.test(c.path))) },
];

/** Files that look like secrets (#188): `.env*` (not `.env.example`), keys, certificates, keystores, vault and credential files, Terraform state. */
const SECRET = /(^|\/)(\.env(?!\.example$)[^/]*|id_(rsa|dsa|ecdsa|ed25519)|\.netrc|\.pgpass|\.htpasswd|(credentials|secrets?)(\.[\w.-]+)?|[^/]*service[-_]?account[^/]*\.json)$|\.(pem|key|crt|cer|der|p12|pfx|jks|keystore|ppk|asc|gpg|pgp|kdbx|age|vault|tfvars|tfstate(\.backup)?)$/i;

/** A local job's stop list (#188): `planned` is the deletions its plan names, which stopped at the plan, so a person saw them. */
export const localStops = (planned: string[], ignored: string[] = [], hooks: string[] = []): ListStopRow[] => [
	{ id: "tier2", rule: "a Tier 2 path (risk-map.yml or settings)", ruleFor: tier2Rule, stops: true, hits: (f, tier2) => tier2Hits(paths(f), tier2.map(globOf)) },
	// Crew always stops (fix round 2, main's rules and git rows): files that change how crew or your tools run, with or without a risk
	// map, and no setting or .crew.json takes them out. `hooks`: the folder the main checkout's core.hooksPath names, as a glob.
	{ id: "crew-always", rule: "a file that changes how crew or your tools run (crew's or the gate's rules, .crew.json, Claude Code config, AGENTS.md, git hooks and hook managers, package manager config, editor and dev-environment runners, a nested git repository or .gitmodules)", stops: true, hits: (f) => [...tier2Hits(paths(f), [...RULES_GLOBS, ...TOOL_RUN_GLOBS, ...hooks]), ...paths(f.filter((c) => c.gitlink || GIT_FILES.test(c.path)))] },
	{ id: "deleted", rule: "a tracked file deleted that the plan does not name", stops: true, hits: (f) => paths(f.filter((c) => c.status === "deleted" && !planned.includes(c.path))) },
	// `ignored`: added files the main checkout's ignore rules ignore, force-added (a local config, a file worktreeCopy copied in).
	{ id: "secrets", rule: "a file that looks like a secret (.env, a key, a certificate, a keystore, a vault or credentials file, a git-ignored file)", stops: true, hits: (f) => paths(f).filter((p) => SECRET.test(p) || ignored.includes(p)) },
];

/**
 * The job stops that pause a run: every status where a job waits for a person or ended without a PR. They come from the job
 * itself: a review other than APPROVE, tests that still fail, a cost over the cap, a git config change or a new nested repo
 * (src/git-guard.ts throws: `failed`), and the #77 push checks. The run never approves for the job: a person does.
 */
export const LIST_PAUSE_STATUSES: Job["status"][] = ["awaiting_plan_approval", "awaiting_push_approval", "needs_human", "failed", "over_budget", "proposal", "ready", "cancelled"];

const few = (xs: string[]) => `${xs.slice(0, 5).join(", ")}${xs.length > 5 ? `, and ${xs.length - 5} more` : ""}`;

/** Why the table (`rows`, a list run's by default) stops this change, or undefined: one part per row that stops and matches, with its files. */
export function listStopNote(files: FileChange[], tier2: Tier2Glob[], rows = LIST_STOPS, prefix = "list run stop"): string | undefined {
	const parts = rows.filter((r) => r.stops).flatMap((r) => {
		const hits = [...new Set(r.hits(files, tier2))]; // GitHub's list and the local diff name the same files
		return hits.length ? [`${r.ruleFor?.(files, tier2) ?? r.rule} (${few(hits)})`] : [];
	});
	return parts.length ? `${prefix}: ${parts.join("; ")}: a person decides` : undefined;
}

/**
 * The one check of whether an unattended change needs a person (#188, ADR 0024), on the job's Tier 2 globs. A list run's job: its table,
 * as it was. A local job: the stop list; on a plan's paths (no `plan`) a planned deletion stops, and on the real diff the deletions `plan`
 * names (the job's plan, which stopped for them) do not stop again. A big change alone never calls the person.
 */
export function needsPerson(job: Job, files: FileChange[], home: string, plan = "", ignored: string[] = [], hooks: string[] = []): string | undefined {
	if (job.listRun) return listStopNote(files, jobTier2Sources(job, home));
	return listStopNote(files, jobTier2Sources(job, home), localStops(planChanges(plan).filter((c) => c.status === "deleted").map((c) => c.path), ignored, hooks), "stop list");
}

/**
 * The paths a plan names in its table (the Files column, as `plannedTier2` reads it). A path is deleted only when the planner wrote
 * `(deleted)` after it (#139): words in the Step cell ("delete", "remove", "keep deleteX unchanged") are prose, not what the step does.
 * The push and merge checks read the real diff.
 */
export function planChanges(plan: string): FileChange[] {
	const out: FileChange[] = [];
	for (const line of plan.split(/\r?\n/)) {
		if (!line.trim().startsWith("|")) continue;
		const cells = line.split("|").slice(1, -1).map((c) => c.trim());
		if (cells.length < 5 || !/^\d+$/.test(cells[0])) continue;
		for (const { path, deleted } of planFiles(cells[2])) out.push({ path, status: deleted ? "deleted" : "modified", removed: 0 });
	}
	return out;
}

/** The table on the paths a plan names, when no person reads it: a list job's, or one that skips its plan (#188). */
export const listPlanStop = (job: Job, plan: string, home: string, skipped = !!job.listRun): string | undefined => (skipped ? needsPerson(job, planChanges(plan), home) : undefined);

/** The table on a job's diff before an unattended push, from where the worker started (`base`). A diff crew cannot read stops it. */
export async function stopListPush(actions: Pick<Actions, "diffChanges" | "ignoredPaths" | "hooksGlob">, job: Job, base: string | undefined, head: string, home: string, plan: string): Promise<string | undefined> {
	let files: FileChange[];
	let ignored: string[] = [];
	let hooks: string[] = [];
	try {
		if (!base || !actions.diffChanges) throw new Error("these actions cannot list a diff");
		files = await actions.diffChanges(job.repo, base, head);
		const added = files.filter((f) => f.status === "added").map((f) => f.path);
		if (!job.listRun && actions.ignoredPaths) ignored = await actions.ignoredPaths(job.baseRepo ?? job.repo, added); // the main checkout's rules
		if (!job.listRun && actions.hooksGlob) hooks = await actions.hooksGlob(job.baseRepo ?? job.repo);
	} catch (e) {
		return `${job.listRun ? "list run stop" : "stop list"}: crew could not list the change (${e instanceof Error ? e.message : e}): a person decides`;
	}
	return needsPerson(job, files, home, plan, ignored, hooks);
}

/** The job checks before crew merges the PR of a list job: the verdict, the cost, and that the PR's head is the commit crew reviewed and pushed. */
export function listMergeJobStop(job: Job, head: string): string | undefined {
	if (job.verdict !== "APPROVE") return `the review verdict is ${job.verdict ?? "missing"}, not APPROVE`;
	if (job.costTotal > job.costCap) return `cost $${job.costTotal.toFixed(2)} > cap $${job.costCap}`;
	if (job.pushedSha !== head) return `the PR's head ${head.slice(0, 7)} is not the commit crew reviewed and pushed (${job.pushedSha?.slice(0, 7) ?? "none"}): someone pushed to it`;
	return undefined;
}

/**
 * The judge's stop list (#208, ADR 0023), fail closed: a denylist that shell syntax gets past is no list, so the judge may grant only a
 * command of a plain shape (`notPlain`), and then the stop words are checked on every word of each part, options skipped, so an option
 * before a subcommand (`npm -D i x`, `yarn --cwd x add y`, `git -C x -c ...`) still hits.
 */
const SHELLS = ["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "pwsh", "powershell", "cmd"];
/** Shells and wrappers, as any word: never plain. */
const SHELL_WORDS = new Set([...SHELLS, "eval", "exec", "xargs", "env", "sudo", "doas", "nohup", "time", "timeout", "nice", "builtin"]);
/** Programs that run a shell string or as another user (`flock f -c`, `watch "x"`, `su -c`, `script -c`): never plain as the program a part runs. */
const SHELL_RUNNERS = new Set(["flock", "watch", "script", "su", "runuser", "doas", "sudo"]);
/** Run wrappers (fix round 3): what they run is a later word, which `programOf` finds. */
const RUN_WRAPPERS = new Set(["env", "command", "exec", "builtin", "nice", "ionice", "nohup", "setsid", "stdbuf", "timeout", "time", "chrt", "taskset", "npx", "pnpx", "pnpm", "yarn", "bunx", "uv", "uvx", "poetry", "pipenv", "rye", "pdm", "hatch", "conda", "dotnet", "mise", "asdf", "npm"]);
/** Programs that run the text of an argument as code (#221): plain only when they run a script file of the project (`codeRunner`). */
const INTERPRETERS = new Set(["node", "nodejs", "deno", "bun", "python", "py", "pypy", "ruby", "irb", "perl", "php", "lua", "luajit", "osascript", "rscript", "r", "tclsh", "wish", "awk", "gawk", "mawk", "nawk", "sed", "julia", "elixir", "erl", "escript", "groovy", "jshell", "swift", "kotlin", "scala"]);
/** The options that take inline code (fix round 2), for every interpreter whose options crew reads. */
const INLINE = ["-e", "--eval", "-p", "--print", "-c", "-r", "--require", "--import", "--loader"];
/** More per interpreter; one not here (awk, sed, tclsh, ...) takes code with no option, so crew cannot tell: never plain with a quote. */
const INLINE_MORE: Record<string, string[]> = { node: [], nodejs: [], deno: [], bun: [], python: [], py: [], pypy: [], ruby: ["-E", "-n"], perl: ["-E", "-n"], php: ["-R", "-B", "-E", "-F"], lua: ["-l"], luajit: ["-l", "-b"], osascript: [], rscript: [], r: [], julia: [], elixir: [], erl: ["-eval", "-s", "-run"], groovy: [] };

/** Whether the words after interpreter `name` hold an inline-code option: a long one by its name (`--eval=x`), a short cluster by each letter (`-pe`). */
function inlineCode(name: string, args: string[]): boolean {
	const more = INLINE_MORE[name];
	if (!more) return true; // crew cannot tell
	const set = new Set([...INLINE, ...more]);
	return args.some((w) => {
		if (!w.startsWith("-")) return false;
		const opt = w.split("=")[0];
		if (set.has(opt) || set.has(w)) return true;
		return !opt.startsWith("--") && [...opt.slice(1)].some((ch) => set.has(`-${ch}`));
	});
}
/** A word as a program name: lower case, no folder, no `.exe`, `.cmd`, `.bat` or `.com`; `version` also drops a version (`python3.12`). */
const programName = (word: string, version = false): string => {
	const name = word.toLowerCase().split(/[\\/]/).at(-1)!.replace(/\.(exe|cmd|bat|com)$/, "");
	return version ? name.replace(/[\d.]+$/, "") : name;
};
const SYNTAX = /['"\\$`(){}<>*?[!#~]/;

/** One part of a command: its words, whether a pipe feeds it (`a | b`: b), and whether it is the bare reading's (its words cut at spaces in quotes). */
type Part = { words: string[]; piped: boolean; bare?: true };
/** The parts of a plain command (split on `&&`, `||`, `;`, `|`, `&`), each as its words. */
const partsOf = (command: string): Part[] => {
	const bits = command.split(/(&&|\|\||;|\||&)/);
	return bits.flatMap((b, i) => (i % 2 ? [] : [{ words: b.trim().split(/\s+/).filter(Boolean), piped: bits[i - 1] === "|", bare: true as const }]));
};

/**
 * A command as the shell reads it (#221): its parts, each as its words with the double quotes taken off, or why crew cannot read it.
 * Outside quotes no SYNTAX character but `"`; inside, literal text only: no `$`, no backtick, and no backslash but `\"` and `\\`.
 */
function shellParts(command: string): Part[] | string {
	const parts: Part[] = [{ words: [], piped: false }];
	let word: string | undefined;
	let quoted = false;
	const end = () => { if (word !== undefined) parts.at(-1)!.words.push(word); word = undefined; }; // the word so far ends
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (quoted) {
			if (c === '"') quoted = false;
			else if (c === "\\" && (command[i + 1] === '"' || command[i + 1] === "\\")) word += command[++i];
			else if (c === "$" || c === "`" || c === "\\") return `it has shell syntax crew does not read (${c} in quotes)`;
			else word += c;
		} else if (c === '"') [quoted, word] = [true, word ?? ""];
		else if (c === " ") end();
		else if ("&|;".includes(c)) {
			end();
			const double = command[i + 1] === c && c !== ";";
			if (double) i++; // `&&`, `||`
			parts.push({ words: [], piped: c === "|" && !double });
		} else if (SYNTAX.test(c)) return `it has shell syntax crew does not read (${c})`;
		else word = (word ?? "") + c;
	}
	if (quoted) return "it has a quote that is not closed";
	end();
	return parts;
}

/**
 * The parts of a command in both readings: the shell's (`shellParts`), and the words with every quote and backslash taken out, split on
 * the separators anywhere. A word must pass in both, so a quote that another shell reads otherwise (PowerShell keeps `\` literal) hides
 * no word. Or why the command is not of a plain shape.
 */
function readings(command: string): Part[] | string {
	if (/[^\x20-\x7e]/.test(command)) return "it has a character outside printable ASCII (a newline, a tab, another script)";
	const shell = shellParts(command);
	if (typeof shell === "string") return shell;
	if (shell.some((p) => !p.words.length)) return "it has an empty part";
	return [...shell, ...partsOf(bare(command)).filter((p) => p.words.length)];
}

/**
 * The program a part runs (fix round 3): its command word after assignments (`X=1 node`); for a run wrapper (`command`, `stdbuf`,
 * `poetry run`, `yarn`, ...), its first later word that names an interpreter or a shell. Undefined: a wrapper that runs neither.
 */
function programOf(words: string[]): number | undefined {
	const at = words.findIndex((w) => !/^[A-Za-z_]\w*=/.test(w));
	if (at < 0) return undefined;
	if (INTERPRETERS.has(programName(words[at], true)) || !RUN_WRAPPERS.has(programName(words[at]))) return at;
	const k = words.findIndex((w, i) => i > at && (INTERPRETERS.has(programName(w, true)) || SHELLS.includes(programName(w))));
	return k < 0 ? undefined : k;
}
/** A path in the project: relative, no `..`, no root, home, drive or URL. A script file: also a `.` or a `/` in it. */
const projectPath = (word: string) => !/^([/\\~]|[A-Za-z]:)/.test(word) && !word.includes(":") && !word.split(/[\\/]/).includes("..");
const projectScript = (word: string) => /[./]/.test(word) && projectPath(word);

/**
 * Why a part that runs an interpreter (`programOf`) is not plain, or undefined (fix round 3, one rule): it is plain only when the
 * interpreter runs a script file of the project given as a path, with no inline-code option (quoted or not), no `-`, and no pipe into it.
 * Also plain, with no inline code and no stdin: `--version`, `-V` or `--help`; `python -m <plain module> [args]` (its words checked as a
 * command of its own); `bun test`, `bun run`, `deno test`, `deno check`, `deno run <project file>`; `node --test [project paths]`. An
 * interpreter whose options crew cannot read (`inlineCode`: awk, sed, ...) is never plain.
 */
function codeRunner(part: Part): string | undefined {
	const at = programOf(part.words);
	if (at !== undefined && SHELL_RUNNERS.has(programName(part.words[at]))) return `it runs a shell string or as another user (${part.words[at]})`;
	if (at === undefined || !INTERPRETERS.has(programName(part.words[at], true))) return undefined;
	const [word, args, name] = [part.words[at], part.words.slice(at + 1), programName(part.words[at], true)];
	if (part.piped) return `${word} reads code from a pipe`;
	if (inlineCode(name, args)) return `${word} runs inline code (an inline-code option, or crew cannot read its options)`; // the module's words too: fails closed
	if (args.includes("-")) return `${word} reads code from stdin (-)`;
	const m = PYTHONS.has(name) ? args.indexOf("-m") : -1;
	if (m >= 0) return /^[A-Za-z_][\w.]*$/.test(args[m + 1] ?? "") ? partStop(args.slice(m + 1)) : `${word} -m needs a plain module name`; // `-m pip install` stops as `pip install`
	if (args.length && args.every((w) => VERSION_FLAGS.has(w))) return undefined;
	if (part.bare) return undefined; // the script operand is checked whole, as the shell reads it
	const ops = args.filter((w) => !w.startsWith("-"));
	if ((name === "bun" && (ops[0] === "test" || ops[0] === "run")) || (name === "deno" && (ops[0] === "test" || ops[0] === "check"))) return undefined;
	if (name === "deno" && ops[0] === "run") return projectScript(ops[1] ?? "") ? undefined : `${word} run needs a script file of the project given as a path`;
	if ((name === "node" || name === "nodejs") && args.includes("--test")) return ops.every(projectPath) ? undefined : `${word} --test runs only test files of the project given as paths`;
	const script = ops[0];
	return script !== undefined && projectScript(script) ? undefined : `${word} runs no script file of the project given as a path`;
}
const [PYTHONS, VERSION_FLAGS] = [new Set(["python", "py", "pypy"]), new Set(["--version", "-V", "--help"])];
const bare = (command: string) => command.replace(/["\\]/g, "");

/**
 * Why a command is not of a plain shape, or undefined: printable ASCII only; no single quote, backslash, `$`, backtick, bracket, brace,
 * redirect, glob, `!`, `#` or `~` outside double quotes, and a double-quoted argument of literal text only (`shellParts`, #221); no shell
 * or wrapper (SHELL_WORDS) as any word; the command word of each part names no path; and an interpreter, also behind a run wrapper,
 * runs a script file of the project (`codeRunner`). Anything else parks.
 */
export function notPlain(command: string): string | undefined {
	const parts = readings(command);
	if (typeof parts === "string") return parts;
	const wrapper = parts.flatMap((p) => p.words).find((w) => SHELL_WORDS.has(programName(w)));
	if (wrapper) return `it runs another shell or a wrapper (${wrapper})`;
	if (parts.some((p) => p.words[0].includes("/"))) return "its command word is a path";
	for (const p of parts) {
		const why = codeRunner(p);
		if (why) return why;
	}
	return undefined;
}

const DELETE_WORDS = new Set(["rm", "rmdir", "unlink", "shred", "truncate"]);
const NPM_LIKE: Record<string, string[]> = {
	npm: ["i", "install", "add", "ci", "update", "upgrade", "up", "remove", "uninstall", "rm", "un", "dedupe", "audit", "x", "exec", "link"],
	pnpm: ["i", "install", "add", "update", "upgrade", "up", "remove", "rm", "un", "uninstall", "dedupe", "dlx", "exec", "link", "import"],
	bun: ["i", "install", "add", "a", "update", "remove", "rm", "x", "link", "pm"],
	yarn: ["install", "add", "remove", "upgrade", "up", "dedupe", "dlx", "exec", "link", "import"],
	cargo: ["add", "remove", "rm", "build", "b", "update", "generate-lockfile", "install", "fetch", "vendor"],
	go: ["get", "install", "mod", "work"],
	bundle: ["install", "update", "add", "lock", "exec"],
	pip: ["install", "uninstall", "download"], pip3: ["install", "uninstall", "download"], pipx: ["install", "uninstall", "run", "inject"],
	poetry: ["lock", "install", "add", "remove", "update", "sync"], uv: ["lock", "sync", "add", "remove", "pip", "run", "tool"],
	gem: ["install", "update", "uninstall"], composer: ["install", "update", "require", "remove"],
};
const NET_RUNNERS = new Set(["npx", "pnpx", "bunx", "uvx"]);
const GIT_WRITES = new Set(["rm", "clean", "restore", "update-ref", "symbolic-ref", "tag", "stash", "config", "worktree", "gc", "prune", "push", "remote", "reflog", "replace", "filter-branch", "notes", "submodule"]);
const MIGRATES = /migrat|db:(migrate|reset|seed|drop|push|rollback)|\b(alembic|flyway|liquibase|seed)\b|prisma\s+(migrate|db\s+push)/i;

/** Why one part of a plain command (its words) is on the stop list, or undefined. `ws`: its words with the options left out. */
function partStop(words: string[]): string | undefined {
	const ws = words.filter((w) => !w.startsWith("-"));
	const opts = words.filter((w) => w.startsWith("-"));
	const [cmd] = words;
	if (words.some((w) => DELETE_WORDS.has(w)) || opts.includes("-delete")) return "it can delete files";
	if (NET_RUNNERS.has(cmd)) return "it fetches and runs code from the network";
	if (cmd === "git") {
		const moves = (sub: string, flags: RegExp) => ws.includes(sub) && opts.some((o) => flags.test(o));
		if (ws.some((w) => GIT_WRITES.has(w)) || moves("branch", /^(-[dDfmMcC]|--delete|--force|--move|--copy)$/) || moves("checkout", /^(-B|--)$/) || moves("switch", /^(-C|--force-create|--discard-changes)$/) || moves("reset", /^--hard$/))
			return "it changes git state outside the job's tree (a branch, a ref, a tag, the stash, config, a worktree, a remote) or discards work";
		// `-c` anywhere: git's own option and a subcommand's (`commit -c`) look alike, so both park.
		if (opts.some((o) => /^-c|^--config-env|^--exec-path/.test(o))) return "it sets git config on the command line (git -c, --config-env)";
		return undefined;
	}
	const subs = NPM_LIKE[cmd];
	if (subs && (ws.slice(1).some((w) => subs.includes(w)) || ((cmd === "yarn" || cmd === "bundle") && ws.length === 1))) return "it can change dependencies or a lockfile, or run code from the network";
	return undefined;
}

/**
 * Why a command is on the stop list for the judge (#208, ADR 0023), or undefined: not of a plain shape (`notPlain`), a deletion, a
 * dependency or lockfile change, a network code runner, a git write outside the tree, a migration, or a path word on this table's stop
 * rows (a .env file, a Tier 2 path, CI config, a lockfile, crew's or the gate's rules, .gitmodules). The gate's own refusals (outbound,
 * dangerous, Tier 2, paths outside the project, crew's state) come first: the judge sees none of those.
 */
export function commandStop(command: string, tier2: Tier2Glob[]): string | undefined {
	const shape = notPlain(command);
	if (shape) return shape;
	const parts = (readings(command) as Part[]).map((p) => p.words);
	for (const words of parts) {
		const stop = partStop(words);
		if (stop) return stop;
	}
	if (MIGRATES.test(bare(command))) return "it can run a migration";
	// The words split further, and also whole as the shell reads them: a quoted path with a space is one path.
	const words = [...bare(command).split(/[\s;&|=,]+/), ...parts.flat()].filter((w) => /[./]/.test(w) && !w.startsWith("-") && !w.includes("://")).map((w) => w.replace(/^\.\//, ""));
	const note = listStopNote(words.map((path) => ({ path, status: "modified" as const, removed: 0 })), tier2);
	return note ? `it names a file on the stop list (${note.replace(/^list run stop: /, "").replace(/: a person decides$/, "")})` : undefined;
}
