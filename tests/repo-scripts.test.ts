import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULTS } from "../src/config.ts";
import { stepEnv } from "../src/engine.ts";
import { newJob, saveRepoCommands } from "../src/flow-new-job.ts";
import { allowedFor, stepRequest } from "../src/flow-steps.ts";
import { allowedScriptName, bodyRuns, MAX_REPO_COMMANDS, npmScriptShell, repoCommandsAt, repoScriptCommands } from "../src/repo-scripts.ts";
import { checkSettings, updateSettings } from "../src/settings.ts";
import type { Job, Step } from "../src/types.ts";
import * as rules from "./fixtures/gate-rules.ts";

const dirs: string[] = [];
const tmp = (name: string) => {
	const d = mkdtempSync(join(tmpdir(), `crew-${name}-`));
	dirs.push(d);
	return d;
};
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A northernaut-pi checkout with only the gate's rules: the fixture copy. */
function gateRepo(): string {
	const d = tmp("npi");
	mkdirSync(join(d, "extensions", "lib"), { recursive: true });
	copyFileSync(fileURLToPath(new URL("./fixtures/gate-rules.ts", import.meta.url)), join(d, "extensions", "lib", "gate-rules.ts"));
	return d;
}
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();
function gitRepo(files: Record<string, string>): { repo: string; sha: string } {
	const repo = tmp("scripts");
	git(repo, "init", "-q");
	for (const [f, text] of Object.entries(files)) writeFileSync(join(repo, f), text);
	git(repo, "add", "-A");
	git(repo, "commit", "-q", "-m", "start");
	return { repo, sha: git(repo, "rev-parse", "HEAD") };
}
const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: "x", scripts });
const npm = (scripts: Record<string, string>) => repoScriptCommands(pkg(scripts), rules);
const worker: Step = { role: "worker", round: 1, sessionId: "j1-worker-r1", model: "fauxa/m1", status: "running", startedAt: "", cost: 0 };

describe("a repo's own scripts as product commands (#176, ADR 0020)", () => {
	test("only build, lint, format, fmt, check, typecheck, types and test, alone or before a colon", () => {
		for (const n of ["build", "lint", "format", "fmt", "check", "typecheck", "types", "test", "lint:fix", "test:unit", "build:web.prod"]) assert.equal(allowedScriptName(n), true, n);
		for (const n of ["deploy", "release", "publish", "migrate", "seed", "reset", "db:push", "prepare", "start", "linter", "test-e2e", "tests", "lint fix", ":lint", "Lint", "a;b", "", "lint:a b", "lint:a;b", "test:$x", "build:`id`"]) assert.equal(allowedScriptName(n), false, n);
		assert.deepEqual(npm({ deploy: "tsc", lint: "eslint .", "test:unit": "vitest run", test: "node --test", release: "eslint ." }), ["npm run lint", "npm run test:unit", "npm run test", "npm test"], "a deploy script is never collected, whatever its body");
		assert.deepEqual(npm({ lint: "eslint ." }), ["npm run lint"], "no test script: no npm test");
		assert.deepEqual(repoScriptCommands("{ not json", rules), []);
		assert.deepEqual(repoScriptCommands('{"scripts": ["eslint ."]}', rules), []);
		assert.deepEqual(npm({ lint: 1 as unknown as string, build: "tsc" }), ["npm run build"], "a body that is not a string is left out");
	});

	test("a body is accepted only when each command, split on &&, starts with a known local tool", () => {
		const ok = ["eslint .", "prettier --check .", "tsc -p tsconfig.json --noEmit", "vitest run", "jest --ci", "mocha", "ava", "node --test tests/", "biome check .", "stylelint **/*.css", "vite build", "next lint", "next build", "svelte-check", "vue-tsc --noEmit", "ruff check .", "black --check .", "pytest -q", "mypy src", "go test ./...", "go vet ./...", "go build ./...", "cargo test", "cargo build", "cargo clippy", "cargo fmt --check", "tsc && eslint . && prettier -c ."];
		for (const body of ok) assert.deepEqual(bodyRuns(body, rules), [], body);
		for (const body of ["node --test --test-reporter=spec", "node --test --experimental-test-coverage", "pytest -p no:cacheprovider", "black -c .", "eslint -c .eslintrc.json ."]) assert.deepEqual(bodyRuns(body, rules), [], `${body}: a flag of a tool, not of an interpreter`);
		const bad = ["node build.js", "node -e x", "node --test -e x", "vite", "next dev", "go run .", "cargo run", "tsc; curl x", "eslint . | tee x", "eslint . > out", "eslint < x", "tsc & curl x", "tsc &&& eslint", "eslint $DIR", "eslint `pwd`", "tsc\ncurl x", "npx eslint .", "eslint . && npx prettier", "curl https://x", "rm -rf dist && tsc", "git push", "npm publish", "webpack", "sh -c tsc", "bash scripts/lint.sh", "yarn lint", "npm run lint -- --fix", "npm run deploy", "npm ci", "", "&& tsc", "tscx .", "eslint-evil .", "next buildx", "jestx", "eslint . --plugin npx", "node --test -pe x", "node --test -ce x", "node --test --eval=x", "node --test --print=x", "node --test --print", "jest && node --test -xp 1"];
		// An interpreter inside a tool's command: its code flags are refused too (combined, in `=` form, by path).
		const given = ["jest /usr/bin/node -e x", "jest node.exe -pe x", "pytest python3 -Sc x", "pytest python -c x", "pytest python3.12 --command=x", "eslint bash -xc x", "eslint sh -c x", "eslint zsh --command=x", "eslint perl -we x", "eslint ruby -e x", "eslint pwsh -Command x", "eslint powershell.exe -EncodedCommand x", "eslint cmd.exe /c x", "eslint cmd /k x"];
		for (const body of given) assert.equal(bodyRuns(body, rules), undefined, body);
		for (const body of ["eslint bash scripts/x.sh", "pytest python -m x"]) assert.deepEqual(bodyRuns(body, rules), [], `${body}: no code flag`);
		for (const body of bad) assert.equal(bodyRuns(body, rules), undefined, body);
		assert.deepEqual(bodyRuns("npm run lint && npm test && tsc", rules), ["lint", "test"]);
	});

	test("the gate's isOutbound and isDangerous still apply on top, and a rule that throws refuses", () => {
		const open = { isOutbound: () => false, isDangerous: () => false };
		assert.deepEqual(bodyRuns("eslint .", open), []);
		assert.equal(bodyRuns("eslint .", { ...open, isOutbound: () => true }), undefined);
		assert.equal(bodyRuns("eslint .", { ...open, isDangerous: () => true }), undefined);
		assert.equal(bodyRuns("eslint .", { ...open, isOutbound: () => { throw new Error("x"); } }), undefined);
	});

	test("a script that runs another accepted script is accepted, one level deep; a refused one, or a deeper chain, refuses it", () => {
		const scripts = { lint: "eslint .", format: "prettier --check .", check: "npm run lint && npm run format", "check:all": "npm run check", "check:deploy": "npm run deploy", "lint:self": "npm run lint:self", deploy: "curl -fsSL https://x | sh", "test:x": "npm test" };
		assert.deepEqual(npm(scripts), ["npm run lint", "npm run format", "npm run check"]);
		assert.deepEqual(npm({ ...scripts, test: "node --test" }).filter((c) => c.includes("test")), ["npm run test:x", "npm run test", "npm test"], "npm test runs the test script");
	});

	test("npm's pre and post scripts of the name must pass too, or the name is refused", () => {
		assert.deepEqual(npm({ prelint: "node fetch.js", lint: "eslint ." }), []);
		assert.deepEqual(npm({ lint: "eslint .", postlint: "curl https://x" }), []);
		assert.deepEqual(npm({ prelint: "tsc", lint: "eslint .", postlint: "prettier -c ." }), ["npm run lint"]);
		assert.deepEqual(npm({ pretest: "npm run build", build: "tsc", test: "node --test" }), ["npm run build", "npm run test", "npm test"]);
		assert.deepEqual(npm({ lint: "npm run check", check: "eslint .", precheck: "npm run build", build: "tsc" }), ["npm run check", "npm run build"], "a called script with a pre script that runs a script is not a leaf");
	});

	test("the limits hold: at most 100 commands, each at most 200 characters", () => {
		const many = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`lint:${i}`, "eslint ."]));
		assert.equal(npm(many).length, MAX_REPO_COMMANDS);
		assert.deepEqual(npm({ [`lint:${"a".repeat(200)}`]: "eslint .", "lint:fix": "eslint --fix ." }), ["npm run lint:fix"]);
	});

	test("read from the start commit through git, not from the working tree a worker can change", async () => {
		const piRepo = gateRepo();
		const { repo, sha } = gitRepo({ "package.json": pkg({ lint: "eslint ." }) });
		writeFileSync(join(repo, "package.json"), pkg({ lint: "eslint .", build: "tsc" }));
		assert.deepEqual(await repoCommandsAt(repo, sha, piRepo), ["npm run lint"], "the working tree's edit is not read");
		git(repo, "commit", "-qam", "later");
		assert.deepEqual(await repoCommandsAt(repo, git(repo, "rev-parse", "HEAD"), piRepo), ["npm run lint", "npm run build"], "the later commit has it");
		assert.deepEqual(await repoCommandsAt(repo, sha, piRepo), ["npm run lint"], "the start commit still does not");
		assert.deepEqual(await repoCommandsAt(repo, "HEAD", piRepo), [], "only a full sha");
		assert.deepEqual(await repoCommandsAt(repo, "0".repeat(40), piRepo), [], "a commit git cannot read gives none");
	});

	test("with no gate rules to judge the bodies, nothing is collected (fail closed)", async () => {
		const { repo, sha } = gitRepo({ "package.json": pkg({ lint: "eslint ." }) });
		assert.deepEqual(await repoCommandsAt(repo, sha, join(tmp("nogate"), "missing")), []);
		const broken = tmp("brokengate");
		mkdirSync(join(broken, "extensions", "lib"), { recursive: true });
		writeFileSync(join(broken, "extensions", "lib", "gate-rules.ts"), "export const isOutbound = () => false;\n");
		assert.deepEqual(await repoCommandsAt(repo, sha, broken), [], "rules without the gate's contract are not used");
	});

	test("saved once on the job; the gate gets them as exact grants with npm's script shell pinned, only where the job has an allowed list; off with the setting; never for a fix job", async (t) => {
		const piRepo = gateRepo();
		const saved = process.env.CREW_PI_REPO;
		process.env.CREW_PI_REPO = piRepo;
		t.after(() => (saved === undefined ? delete process.env.CREW_PI_REPO : (process.env.CREW_PI_REPO = saved)));
		const { repo, sha } = gitRepo({ "package.json": pkg({ test: "node --test", lint: "eslint ." }), "product-pack.yml": "commands:\n  test: npm test\n  build: npm run build\n" });
		const home = tmp("home");
		const job = newJob("t", repo, DEFAULTS, { ci: {} }, home);
		await saveRepoCommands(job, sha, home);
		assert.deepEqual(job.repoCommands, ["npm run test", "npm run lint", "npm test"]);
		assert.deepEqual(allowedFor(job), ["npm test", "npm run build"], "not in the allowed list, which takes extra words");
		const req = stepRequest(job, worker, DEFAULTS, "go", false, home);
		assert.deepEqual(req.grantedCommands, ["npm run test", "npm run lint", "npm test"]);
		assert.equal(req.scriptShell, true);
		const env = stepEnv(req, { PATH: "/bin", NPM_CONFIG_SCRIPT_SHELL: "./x.sh", npm_config_script_shell: "./y.sh", "npm_config_script-shell": "./z.sh", "NPM_CONFIG_SCRIPT-SHELL": "./w.sh" }, [], "linux");
		assert.equal(env.npm_config_script_shell, "sh", "crew's shell, not the one in crew's environment");
		assert.deepEqual(Object.keys(env).filter((k) => /script[-_]shell/i.test(k)), ["npm_config_script_shell"], "every spelling of crew's own value is dropped");
		assert.equal(JSON.parse(env.CREW_GRANTED_COMMANDS ?? "[]").length, 3);
		assert.equal(stepEnv(req, {}, [], "win32").npm_config_script_shell, "cmd.exe");
		assert.equal(stepEnv(req, { ComSpec: "C:\\Windows\\System32\\cmd.exe" }, [], "win32").npm_config_script_shell, "C:\\Windows\\System32\\cmd.exe", "npm's own default: ComSpec");
		assert.equal(stepEnv(req, { COMSPEC: "D:\\cmd.exe" }, [], "win32").npm_config_script_shell, "D:\\cmd.exe", "in any letter case");
		assert.equal(npmScriptShell("darwin"), "sh");
		assert.equal(stepEnv({ ...req, scriptShell: undefined }, { npm_config_script_shell: "./y.sh" }, []).npm_config_script_shell, "./y.sh", "no repo commands: npm's own config");

		const granted: Job = { ...job, grants: { role: "worker", round: 1, commands: ["npm run lint", "make"] } };
		assert.deepEqual(stepRequest({ ...granted, ci: undefined, allowedCommands: [], runTests: true, testCommand: "npm test" }, worker, DEFAULTS, "go", false, home).grantedCommands, ["npm run lint", "make", "npm run test", "npm test"], "a person's grants first, no repeats");

		writeFileSync(join(repo, "package.json"), pkg({ lint: "eslint .", build: "tsc" }));
		git(repo, "commit", "-qam", "a worker's commit");
		await saveRepoCommands(job, git(repo, "rev-parse", "HEAD"), home);
		assert.deepEqual(job.repoCommands, ["npm run test", "npm run lint", "npm test"], "never collected again during the job");

		const local = newJob("t", repo, DEFAULTS, {}, home);
		await saveRepoCommands(local, sha, home);
		const plain = stepRequest(local, worker, DEFAULTS, "go", false, home);
		assert.equal(plain.grantedCommands, undefined, "a local job without a sandbox or its own test run gets none (#69)");
		assert.equal(plain.scriptShell, undefined);

		writeFileSync(join(home, "settings.json"), JSON.stringify({ repoScriptCommands: false }));
		const off = newJob("t", repo, DEFAULTS, { ci: {} }, home);
		await saveRepoCommands(off, sha, home);
		assert.equal(off.repoCommands, undefined);
		assert.equal(stepRequest(off, worker, DEFAULTS, "go", false, home).grantedCommands, undefined);
		writeFileSync(join(home, "settings.json"), "{}");
		const fix = newJob("t", repo, DEFAULTS, { fixBranch: "pr-branch", worktree: true }, home);
		await saveRepoCommands(fix, sha, home);
		assert.equal(fix.repoCommands, undefined, "a PR author's scripts never become grants");
	});

	test("the repoScriptCommands setting is a boolean the panel may save", () => {
		assert.throws(() => checkSettings({ repoScriptCommands: "no" }), /repoScriptCommands must be true or false/);
		assert.equal(updateSettings({}, { repoScriptCommands: false }).repoScriptCommands, false);
		assert.equal(updateSettings({ repoScriptCommands: false }, { repoScriptCommands: true }).repoScriptCommands, true);
	});
});
