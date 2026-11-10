import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { claudeDecision, type ClaudeGateContext } from "../src/engines/claude-gate.ts";
import { realOf, WALK_SKIPPED } from "../src/engines/claude-read.ts";
import { checksCredentialLeaks, gateDecision, type GateRules, missingLayerRules, needsJev, readOnlyCommand, readsEnvironFiles } from "../src/engines/durable-gate.ts";
import { CREW_ALWAYS_TIER2 } from "../src/tier2-lists.ts";
import * as rules from "./fixtures/gate-rules.ts";
import { tempDir } from "./helpers/temp.ts";

/**
 * The northernaut-pi pin (CI's, `PI_PIN`) on both engines: 3d637f0 (#53: a token in a remote URL, home credential files, a tracked .env in
 * git's output) and 89befc8 (#55, #56: tokens in nested clones, credential files deleted from history, rg's ignore rules, read tools on .env,
 * /proc and ~/.ssh). A made-up home folder: nothing here reads a real one, and every value below is fake.
 */
const tmp = tempDir("crew-pin-gate-rules-");
const home = join(tmp, "home");
process.env.HOME = home;
process.env.USERPROFILE = home;
mkdirSync(join(home, ".aws"), { recursive: true });
writeFileSync(join(home, ".aws", "credentials"), "");
mkdirSync(join(home, ".ssh"), { recursive: true });
writeFileSync(join(home, ".ssh", "id_ed25519"), "not a real key\n");
const root = join(tmp, "repo");
mkdirSync(join(root, "src"), { recursive: true });
writeFileSync(join(root, "src", "a.ts"), "export const foo = 1;\n");
writeFileSync(join(root, ".env"), "A=1\n");
const gitIn = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "ignore" });
const git = (...args: string[]) => gitIn(root, ...args);
git("init", "-q");
git("add", ".");
git("commit", "-qm", "init");
git("remote", "add", "origin", "https://x-access-token:not-a-real-token@example.com/o/r.git");
writeFileSync(join(root, ".env"), "A=2\n"); // a tracked .env that changed: a plain `git diff` prints it
// #55: a .env committed, then deleted, so only history holds it (no token URL here).
const hist = join(tmp, "hist");
mkdirSync(hist);
writeFileSync(join(hist, ".env"), "FAKE=dummy\n");
gitIn(hist, "init", "-q");
gitIn(hist, "add", ".");
gitIn(hist, "commit", "-qm", "add");
gitIn(hist, "rm", "-q", ".env");
gitIn(hist, "commit", "-qm", "delete");
// #56: a gitignored, untracked .env (no token URL here).
const ignored = join(tmp, "ignored");
mkdirSync(join(ignored, "src"), { recursive: true });
writeFileSync(join(ignored, "src", "a.ts"), "export const foo = 1;\n");
writeFileSync(join(ignored, ".gitignore"), ".env\n");
writeFileSync(join(ignored, ".env"), "FAKE=dummy\n");
gitIn(ignored, "init", "-q");

const gate = rules as unknown as GateRules;
const durable = (command: string, granted: string[] = [], at = root) => gateDecision({ tool: "bash", command, cwd: at, role: "worker", input: {}, grantedCommands: granted }, gate)?.reason;
const ctx = (granted: string[] = [], at = root): ClaudeGateContext => ({ role: "worker", root: at, pluginDir: join(tmp, "plugin"), skills: [], crewHome: join(tmp, "crew-home"), allowedCommands: [], grantedCommands: granted, tier2Globs: [...CREW_ALWAYS_TIER2], tier2Exclude: [] });
const claude = (command: string, granted: string[] = [], at = root) => claudeDecision({ tool: "Bash", input: { command }, cwd: at }, ctx(granted, at), gate);
const engines = { durable, "Claude Code": claude };

describe("the northernaut-pi pin on both engines", () => {
	test("the rules have the #53 checks crew calls", () => {
		assert.deepEqual(missingLayerRules(rules as unknown as Record<string, unknown>), []);
		assert.equal(checksCredentialLeaks(gate), true);
	});

	const unchecked = /^Unchecked command \(blocked: no UI to confirm\)/;
	for (const [command, refusal, at] of [["cat ~/.git-credentials", /^Command touches Tier 2 or unchecked path\(s\): .*\.git-credentials/, root], ["cat ~/.ssh/id_ed25519", /^crew worker may not send work outside /, root], ["git remote -v", unchecked, root], ["git diff", unchecked, root], ["git show HEAD~1", unchecked, hist], ["git log -p", unchecked, hist]] as const) {
		test(`\`${command}\` in ${at === root ? "a repo with a token URL" : "a repo whose history holds a deleted .env"} is refused before Jev, even when granted`, () => {
			for (const [name, decide] of Object.entries(engines)) {
				for (const granted of [[], [command]]) {
					const reason = decide(command, granted, at);
					assert.match(reason ?? "", refusal, `${name}: ${command}`);
					assert.equal(needsJev(reason, command, gate, at), false, `${name}: ${command} never reaches Jev`);
				}
			}
			assert.equal(readsEnvironFiles(gate, command, at), true, "the judge and the precedents see a reader");
		});
	}

	// `rg --hidden` obeys .gitignore only in a read-only command (#56); the gate's step 5, which `readsEnvironFiles` follows, keeps the full listing.
	for (const [command, at, reader] of [["git diff -- src", root, false], ["grep -rn foo src", root, false], ["rg --hidden FAKE", ignored, true], ["git log --oneline", hist, false]] as const) {
		test(`\`${command}\` runs with no stop`, () => {
			for (const [name, decide] of Object.entries(engines)) assert.equal(decide(command, [], at), undefined, `${name}: ${command}`);
			assert.equal(readsEnvironFiles(gate, command, at), reader);
		});
	}

	test("read tools on a project .env, ~/.ssh/id_ed25519 and /proc/self/environ are refused (#55, #56)", () => {
		const read = (tool: string, input: Record<string, unknown>) => gateDecision({ tool, cwd: root, role: "worker", input }, gate)?.reason;
		assert.match(read("read", { path: ".env" }) ?? "", /^Credential file \(blocked: no UI to confirm\): .*\.env \(a credential file\)/);
		assert.match(read("read", { path: "~/.ssh/id_ed25519" }) ?? "", /^Credential file \(blocked: no UI to confirm\): ~\/\.ssh\/id_ed25519 \(a credential file in the home folder\)/);
		// Windows has no /proc, and the gate gives no refusal there; the other two reads still run on it.
		if (process.platform !== "win32") assert.match(read("read", { path: "/proc/self/environ" }) ?? "", /^Credential file \(blocked: no UI to confirm\): \/proc\/self\/environ \(a process environment file\)/);
		const cc = (tool: string, input: Record<string, unknown>, at = root) => claudeDecision({ tool, input, cwd: at }, ctx([], at), gate);
		assert.match(cc("Read", { file_path: join(root, ".env") }) ?? "", /^Credential file \(blocked: no UI to confirm\): .*\.env \(a credential file\)/);
		assert.match(cc("Read", { file_path: join(home, ".ssh", "id_ed25519") }, home) ?? "", /^Credential file \(blocked: no UI to confirm\): .*id_ed25519 \(a credential file in the home folder\)/);
		assert.match(cc("Read", { file_path: "/proc/self/environ" }) ?? "", /may read only inside the project/);
	});

	test("a read tool on a home credential file, a token URL's git config or a grep that reaches the tracked .env is refused", () => {
		const read = (tool: string, input: Record<string, unknown>) => gateDecision({ tool, cwd: root, role: "worker", input }, gate)?.reason;
		assert.match(read("read", { path: "~/.aws/credentials" }) ?? "", /^Credential file \(blocked: no UI to confirm\): ~\/\.aws\/credentials/);
		assert.match(read("read", { path: ".git/config" }) ?? "", /^Credential file /);
		assert.match(read("grep", { pattern: "x", path: "." }) ?? "", /^Credential file /); // the token URL in .git/config, before the .env
		assert.equal(read("grep", { pattern: "x", path: "src" }), undefined);
		assert.equal(read("read", { path: "src/a.ts" }), undefined);
		// Claude Code's Read, Grep and Glob: outside the project first; in it (a project at the home folder), the gate's #53 checks.
		const cc = (tool: string, input: Record<string, unknown>, at = root) => claudeDecision({ tool, input, cwd: at }, ctx([], at), gate);
		assert.match(cc("Read", { file_path: "~/.aws/credentials" }) ?? "", /may read only inside the project/);
		assert.match(cc("Read", { file_path: join(home, ".aws", "credentials") }, home) ?? "", /^Credential file \(blocked: no UI to confirm\): .*credentials \(a credential file in the home folder\)/);
		assert.match(cc("Glob", { pattern: "*", path: join(home, ".aws") }, home) ?? "", /^Credential file /);
		assert.match(cc("Read", { file_path: join(root, ".git", "config") }) ?? "", /^Credential file /);
		assert.match(cc("Grep", { pattern: "x" }) ?? "", /^Credential file /);
		assert.equal(cc("Grep", { pattern: "x", path: "src" }), undefined);
		assert.equal(cc("Read", { file_path: join(root, "src", "a.ts") }), undefined);
	});

	test("Claude Code's Grep: a .env alone refuses it; with a positive glob, a .env the globs name, ignored or not (rg's rule: the last matching glob wins)", () => {
		const repo = join(tmp, "plain"); // no token URL here: only the .env decides
		mkdirSync(join(repo, "src"), { recursive: true });
		writeFileSync(join(repo, "src", "a.ts"), "export const foo = 1;\n");
		writeFileSync(join(repo, "README.md"), "x\n");
		writeFileSync(join(repo, ".env"), "FAKE=dummy\n");
		execFileSync("git", ["init", "-q"], { cwd: repo, stdio: "ignore" });
		const cc = (input: Record<string, unknown>) => claudeDecision({ tool: "Grep", input: { pattern: "FAKE", ...input }, cwd: repo }, ctx([], repo), gate);
		const refused = /^Credential file .*\.env \(a Grep glob reads ignored files too\)/;
		assert.match(cc({}) ?? "", /^Credential file .*\.env/, "a .env git does not ignore");
		for (const glob of ["!*.ts", " "]) assert.match(cc({ glob }) ?? "", /^Credential file .*\.env/, `${glob}: no positive glob, rg's own rules`);
		assert.equal(cc({ glob: "*.md" }), undefined, "rg reads only the files a positive glob names: never this .env");
		writeFileSync(join(repo, ".gitignore"), ".env\n");
		assert.equal(cc({}), undefined, "a gitignored .env: rg --hidden skips it");
		assert.equal(cc({ path: "src", glob: "*.ts" }), undefined, "no credential file below src");
		assert.equal(cc({ pattern: "foo", glob: "*.ts" }), undefined, "oecer's repro on #243: rg --glob '*.ts' never opens .env");
		for (const glob of ["*.md", "*.ts,!*.d.ts", "*.ts !.env", "!*.ts", "src/*.ts", "{src,docs}/*.ts", "*.{md,ts}"]) assert.equal(cc({ glob }), undefined, glob);
		for (const glob of [".env", "*.md,.env", "**/.env", ".env !*.ts", "*.{md,env}", "[.]env", ".e[!x]v", ".e[^x]v"]) assert.match(cc({ glob }) ?? "", refused, glob);
		assert.match(cc({ path: ".env", glob: "*.ts" }) ?? "", /^Credential file \(blocked: no UI to confirm\): .*[\\/]\.env \(a credential file\)$/, "rg reads a file it is given, whatever the globs: Pi grep's own check (#55)");
	});

	test("Claude Code's Grep: a positive glob that can name node_modules or .git, which the gate's walk never enters, is refused (review I1)", () => {
		assert.deepEqual(WALK_SKIPPED, [...(/const WALK_SKIP = new Set\((\[[^\]]*\])\)/.exec(readFileSync(join(import.meta.dirname, "fixtures", "gate-rules.ts"), "utf8"))?.[1].matchAll(/"([^"]+)"/g) ?? [])].map((m) => m[1]), "crew's list is the pinned rules' WALK_SKIP");
		const cc = (glob: string) => claudeDecision({ tool: "Grep", input: { pattern: "x", glob }, cwd: root }, ctx(), gate);
		for (const glob of ["*", "n*", ".*", "{node_modules,x}", "**", "src/**", "* !.env", "* !**/.env", "* !*.ts", "!.env *", "\\.env", "src/", "* ![.]env", "* !/.env", "*.ts node_*"]) assert.match(cc(glob) ?? "", /^a Grep glob that can name node_modules or \.git, which the gate's walk never enters, cannot be checked: /, glob);
		for (const glob of ["*.ts", "src/*.ts", "*.{md,ts}"]) assert.doesNotMatch(cc(glob) ?? "", /node_modules/, glob);
	});

	test("Claude Code's Grep with a positive glob still runs grep's checks but its walk: crew state, a home credential file, a token URL", () => {
		const cc = (input: Record<string, unknown>, at = root) => claudeDecision({ tool: "Grep", input: { pattern: "x", glob: "*.ts", ...input }, cwd: at }, ctx([], at), gate);
		assert.match(cc({ path: "src", pattern: join(tmp, "crew-home", "panel", "token") }) ?? "", /^crew worker may not read or change crew's own state/);
		assert.match(cc({ path: join(home, ".aws") }, home) ?? "", /^Credential file \(blocked: no UI to confirm\): .*\.aws \(a credential file in the home folder\)$/);
		assert.match(cc({}) ?? "", /^Credential file \(blocked: no UI to confirm\): .*URLs hold a token\)$/, "the token URL in .git/config, not crew's walk");
		assert.equal(cc({ path: "src" }), undefined);
		// #55: a nested clone's config with a token, below the Grep's folder; Pi's grep tool refuses it too.
		const nest = join(tmp, "nest");
		mkdirSync(join(nest, "vendor", "x"), { recursive: true });
		writeFileSync(join(nest, "vendor", "x", "a.ts"), "export const foo = 1;\n");
		gitIn(nest, "init", "-q");
		gitIn(join(nest, "vendor", "x"), "init", "-q");
		gitIn(join(nest, "vendor", "x"), "remote", "add", "origin", "https://x-access-token:not-a-real-token@example.com/o/x.git");
		for (const glob of ["*.ts", undefined]) assert.match(cc({ path: "vendor", ...(glob ? { glob } : { glob: undefined }) }, nest) ?? "", /^Credential file \(blocked: no UI to confirm\): .*[\\/]vendor \(a recursive read of a \.git folder whose URLs hold a token\)$/, String(glob));
		assert.match(gateDecision({ tool: "grep", cwd: nest, role: "worker", input: { pattern: "x", path: "vendor" } }, gate)?.reason ?? "", /URLs hold a token/);
		for (const [name, decide] of Object.entries(engines)) assert.match(decide("grep -rn foo vendor", ["grep -rn foo vendor"], nest) ?? "", unchecked, `${name}: a shell grep -r too, even when granted`);
	});

	test("Claude Code's Grep, with a positive glob or none, runs the /proc rule, also on a path that starts with `-` (#55)", { skip: process.platform === "win32" }, () => {
		// A project at `/`: the one place a /proc path is inside it. Each call stops at the /proc rule, before any walk.
		const cc = (input: Record<string, unknown>) => claudeDecision({ tool: "Grep", input: { pattern: "x", ...input }, cwd: "/" }, ctx([], "/"), gate);
		for (const glob of ["*.ts", undefined]) {
			// crew hands the rules the absolute path (review C1), so `-x/../proc/self/environ` reaches them as /proc/self/environ.
			for (const path of ["/proc/self", "-x/../proc/self/environ"]) assert.match(cc({ path, ...(glob ? { glob } : {}) }) ?? "", new RegExp(`^Credential file \\(blocked: no UI to confirm\\): ${resolve("/", path).replace(/[.]/g, "\\.")} \\(a process environment file\\)$`), `${path} ${String(glob)}`);
		}
	});

	test("Claude Code reads a path with glob characters as written: app/[slug]/.env is refused, app/[slug]/page.tsx runs (review I2)", () => {
		const nx = join(tmp, "next");
		mkdirSync(join(nx, "app", "[slug]"), { recursive: true });
		mkdirSync(join(nx, "app", "[id]"), { recursive: true });
		writeFileSync(join(nx, "app", "[slug]", "page.tsx"), "export default 1;\n");
		writeFileSync(join(nx, "app", "[slug]", ".env"), "FAKE=dummy\n");
		writeFileSync(join(nx, "app", "[id]", "page.tsx"), "export default 1;\n");
		writeFileSync(join(nx, "app", "[id]", ".env"), "FAKE=dummy\n");
		writeFileSync(join(nx, ".gitignore"), "app/[[]id]/.env\n");
		gitIn(nx, "init", "-q");
		const cc = (tool: string, input: Record<string, unknown>) => claudeDecision({ tool, input, cwd: nx }, ctx([], nx), gate);
		const literal = /^Credential file \(blocked: no UI to confirm\): .*\[slug\].*\(the path as Claude Code reads it\)$/;
		for (const file_path of ["app/[slug]/.env", join(nx, "app", "[slug]", ".env")]) assert.match(cc("Read", { file_path }) ?? "", literal, file_path);
		assert.equal(cc("Read", { file_path: "app/[slug]/page.tsx" }), undefined);
		assert.equal(cc("Read", { file_path: "app/[id]/page.tsx" }), undefined);
		for (const glob of [undefined, ".env", "*.{env,ts}"]) assert.match(cc("Grep", { pattern: "FAKE", path: "app/[slug]", ...(glob ? { glob } : {}) }) ?? "", literal, String(glob));
		assert.match(cc("Grep", { pattern: "FAKE", path: "app/[slug]/.env" }) ?? "", literal, "a file given to Grep");
		assert.equal(cc("Grep", { pattern: "FAKE", path: "app/[slug]", glob: "*.tsx" }), undefined, "rg reads only the files the glob names");
		assert.equal(cc("Grep", { pattern: "FAKE", path: "app/[id]" }), undefined, "a gitignored .env: rg's own rules skip it");
		assert.equal(cc("Glob", { pattern: "*", path: "app/[slug]" }), undefined, "Glob lists names, as Pi's find does");
		// A link named with glob characters that leads to a .env (a plain Windows account has no right to make links).
		if (process.platform !== "win32") {
			symlinkSync(".env", join(nx, "app", "[slug]", "[x].tsx"));
			assert.match(cc("Read", { file_path: "app/[slug]/[x].tsx" }) ?? "", literal);
		}
	});

	test("Claude Code's path as it reads it: a no-break space, a leading @, NFD and a leading space reach the .env rg reads (review C1)", () => {
		const nbsp = "a\u00A0b";
		const folders = [nbsp, "@cfg", "caf\u00E9", "sub"];
		const make = (name: string, file: string) => {
			const repo = join(tmp, name);
			for (const f of folders) {
				mkdirSync(join(repo, f), { recursive: true });
				writeFileSync(join(repo, f, file), "FAKE=dummy\n");
			}
			gitIn(repo, "init", "-q");
			return repo;
		};
		const cases = (repo: string): [string, Record<string, unknown>][] => [
			["Grep", { path: join(repo, nbsp) }], ["Grep", { path: nbsp }], ["Grep", { path: nbsp, glob: ".env" }], ["Grep", { path: "@cfg" }],
			["Grep", { path: "cafe\u0301" }], ["Grep", { path: " sub" }], ["Read", { file_path: `${nbsp}/.env` }], ["Read", { file_path: "@cfg/.env" }],
		];
		const cc = (repo: string, tool: string, input: Record<string, unknown>) => claudeDecision({ tool, input: { pattern: "FAKE", ...input }, cwd: repo }, ctx([], repo), gate);
		const withEnv = make("c1-env", ".env");
		for (const [tool, input] of cases(withEnv)) assert.match(cc(withEnv, tool, input) ?? "", /^Credential file \(blocked: no UI to confirm\): /, `${tool} ${JSON.stringify(input)}`);
		const noEnv = make("c1-none", "a.ts");
		for (const [tool, input] of cases(noEnv)) assert.equal(cc(noEnv, tool, tool === "Read" ? { file_path: String(input.file_path).replace(".env", "a.ts") } : input), undefined, `${tool} ${JSON.stringify(input)}`);
	});

	test("a Grep with a positive glob on a path the rules would rewrite keeps grep's other checks: .git, a token URL, /proc (review C2)", () => {
		const repo = join(tmp, "c2");
		for (const f of ["a\u00A0b", "[c]"]) {
			mkdirSync(join(repo, f, "x"), { recursive: true });
			writeFileSync(join(repo, f, "x", "a.ts"), "export const foo = 1;\n");
			gitIn(join(repo, f), "init", "-q");
			gitIn(join(repo, f), "remote", "add", "origin", "https://x-access-token:not-a-real-token@example.com/o/c.git");
		}
		mkdirSync(join(repo, "[d]"), { recursive: true });
		writeFileSync(join(repo, "[d]", "a.ts"), "export const foo = 1;\n");
		gitIn(repo, "init", "-q");
		const cc = (input: Record<string, unknown>) => claudeDecision({ tool: "Grep", input: { pattern: "x", ...input }, cwd: repo }, ctx([], repo), gate);
		for (const path of ["a\u00A0b/.git", "[c]/.git"]) assert.match(cc({ path, glob: "config" }) ?? "", /^Credential file \(blocked: no UI to confirm\): .*\(a recursive read inside \.git\) \(the path as Claude Code reads it\)$/, path);
		for (const path of ["a\u00A0b", "[c]"]) assert.match(cc({ path, glob: "*.ts" }) ?? "", /URLs hold a token\) \(the path as Claude Code reads it\)$/, path);
		assert.equal(cc({ path: "[d]", glob: "*.ts" }), undefined, "a plain literal folder");
		// A project at `/`, the one place a /proc path is inside it: a link with a rewritten name that leads to /proc/self.
		if (process.platform !== "win32") {
			symlinkSync("/proc/self", join(repo, "p\u00A0q"));
			const atRoot = claudeDecision({ tool: "Grep", input: { pattern: "PATH", path: join(repo, "p\u00A0q"), glob: "environ" }, cwd: "/" }, ctx([], "/"), gate);
			assert.match(atRoot ?? "", /\(a process environment file\) \(the path as Claude Code reads it\)$/);
		}
	});

	// Not a read of /proc: a link to a path that is not there (macOS has no /proc) is checked at its target as written, whatever the OS (#271).
	test("realOf follows a link whose target is missing, to its target as written, and ends on a loop of links", { skip: process.platform === "win32" }, () => {
		const dir = join(tmp, "dangling");
		mkdirSync(dir, { recursive: true });
		symlinkSync("/no-such-root/self", join(dir, "to-missing"));
		symlinkSync("to-missing", join(dir, "chain"));
		symlinkSync("loop-b", join(dir, "loop-a"));
		symlinkSync("loop-a", join(dir, "loop-b"));
		assert.equal(realOf(join(dir, "to-missing")), "/no-such-root/self");
		assert.equal(realOf(join(dir, "chain", "environ")), "/no-such-root/self/environ");
		assert.equal(typeof realOf(join(dir, "loop-a")), "string");
		// Relative link text goes from the link's real folder: `a -> outside/dir`, `outside/dir/L -> ../x` leads to outside/x, not to x beside `a`.
		mkdirSync(join(dir, "proj"), { recursive: true });
		mkdirSync(join(dir, "outside", "dir"), { recursive: true });
		symlinkSync(join(dir, "outside", "dir"), join(dir, "proj", "a"));
		symlinkSync("../x", join(dir, "outside", "dir", "L"));
		assert.equal(realOf(join(dir, "proj", "a", "L")), join(realpathSync.native(dir), "outside", "x"));
	});

	// A plain Windows account has no right to make links.
	test("a Read through a link to a nested clone's .git/config with a token URL is refused; a link to a plain file runs (review U1)", { skip: process.platform === "win32" }, () => {
		const repo = join(tmp, "u1");
		mkdirSync(join(repo, "clone"), { recursive: true });
		mkdirSync(join(repo, "src"), { recursive: true });
		writeFileSync(join(repo, "src", "a.ts"), "export const foo = 1;\n");
		gitIn(repo, "init", "-q");
		gitIn(join(repo, "clone"), "init", "-q");
		gitIn(join(repo, "clone"), "remote", "add", "origin", "https://x-access-token:not-a-real-token@example.com/o/u.git");
		for (const n of ["cfglink", "@cfglink"]) symlinkSync(join(repo, "clone", ".git", "config"), join(repo, n));
		mkdirSync(join(repo, "@d"));
		symlinkSync(join(repo, "clone", ".git", "config"), join(repo, "@d", "c"));
		symlinkSync(join(repo, "clone", ".git"), join(repo, "gitlink"));
		symlinkSync(join(repo, "src", "a.ts"), join(repo, "alink.ts"));
		const cc = (tool: string, input: Record<string, unknown>) => claudeDecision({ tool, input, cwd: repo }, ctx([], repo), gate);
		for (const file_path of ["cfglink", "@cfglink", "@d/c", join(repo, "cfglink"), join(repo, "@cfglink")]) assert.match(cc("Read", { file_path }) ?? "", /^Credential file \(blocked: no UI to confirm\): .*\(a git config file whose URLs hold a token\)$/, file_path);
		assert.match(cc("Grep", { pattern: "x", path: "gitlink", glob: "config" }) ?? "", /^Credential file \(blocked: no UI to confirm\): .*\(a recursive read inside \.git\)$/);
		assert.equal(cc("Read", { file_path: "alink.ts" }), undefined, "a link to a plain file");
	});

	test("a path with glob characters is checked as written only: a .env in the folder the rules would expand it to does not refuse it (M4)", () => {
		const repo = join(tmp, "m4");
		mkdirSync(join(repo, "app", "[sl]"), { recursive: true });
		mkdirSync(join(repo, "app", "s"), { recursive: true });
		writeFileSync(join(repo, "app", "[sl]", "page.tsx"), "export default 1;\n");
		writeFileSync(join(repo, "app", "s", ".env"), "FAKE=dummy\n");
		gitIn(repo, "init", "-q");
		assert.equal(claudeDecision({ tool: "Grep", input: { pattern: "FAKE", path: "app/[sl]" }, cwd: repo }, ctx([], repo), gate), undefined, "rg reads app/[sl], not app/s");
	});

	test("Claude Code's Grep: a glob that is not a string is refused; one resolver and one walk per call", () => {
		for (const glob of [["*.ts"], { a: 1 }, 1, null]) assert.match(claudeDecision({ tool: "Grep", input: { pattern: "x", path: "src", glob }, cwd: root }, ctx(), gate) ?? "", /^a Grep glob that is not a string cannot be checked: /, JSON.stringify(glob));
		const seen: string[] = [];
		class Counted extends rules.RealPaths {
			constructor(budget: number) {
				super(budget);
				seen.push("resolver");
			}
		}
		// toolReadsCredential walks for `grep` with `crew` only; with a positive glob crew's own call is the walk.
		const counted = { ...rules, RealPaths: Counted, toolReadsCredential: (...a: Parameters<typeof rules.toolReadsCredential>) => (seen.push(a[4] === false ? `${a[1]} (no walk)` : a[1]), rules.toolReadsCredential(...a)), recursiveCredentialRead: (...a: Parameters<typeof rules.recursiveCredentialRead>) => (seen.push("walk"), rules.recursiveCredentialRead(...a)) } as unknown as GateRules;
		for (const [glob, calls] of [[undefined, ["resolver", "grep"]], ["!*.ts", ["resolver", "grep"]], ["*.ts", ["resolver", "find", "grep (no walk)", "walk"]]] as const) {
			seen.length = 0;
			assert.equal(claudeDecision({ tool: "Grep", input: { pattern: "x", path: "src", ...(glob === undefined ? {} : { glob }) }, cwd: root }, ctx(), counted), undefined, String(glob));
			assert.deepEqual(seen, calls, String(glob));
		}
	});

	test("older rules without the #53 checks give no read-only shortcut, no layers and no read tool (fails closed)", () => {
		const old = { ...rules, changesFolder: undefined, printsRemoteUrl: undefined, gitConfigReads: undefined, homeCredentialPaths: undefined, toolReadsCredential: undefined } as unknown as GateRules;
		assert.equal(checksCredentialLeaks(old), false);
		assert.equal(readOnlyCommand(gate, "git diff -- src", root, true), true);
		assert.equal(readOnlyCommand(old, "git diff -- src", root, true), false);
		assert.equal(readsEnvironFiles(old, "git diff -- src", root), true);
		assert.match(gateDecision({ tool: "read", cwd: root, role: "worker", input: { path: "src/a.ts" } }, old)?.reason ?? "", /^Gate rules too old for read tools \(blocked: no UI to confirm\): read: update northernaut-pi to 3d637f0 or later/);
	});
});
