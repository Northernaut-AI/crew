import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { APPROVALS_IGNORED, newJob, prepareTree } from "../src/flow-new-job.ts";
import { ownerCommandProblems, programWord, runsRepoCode } from "../src/owner-check.ts";
import { ownerCommandsFor } from "../src/owner-job.ts";
import { askedFor } from "../src/owner-rules.ts";
import { stepRequest } from "../src/step-request.ts";
import type { Actions, Job, Step } from "../src/types.ts";
import { fakePiRepo, makeJob } from "./fake-job.ts";
import { tempDir } from "./helpers/temp.ts";

/** The follow-ups of the security review of PR #294 (#299): crew-side items M1, M2, M4 and the silent `--approvals list`. */
// cast: a Step has many fields the code under test never reads; this fixture sets the ones it does
const step = (): Step => ({ role: "worker", round: 1, sessionId: "s", model: "m", cost: 0, startedAt: "", status: "running" } as unknown as Step);
const settingsHome = (settings: object) => {
	const home = tempDir("crew-followups-home-");
	writeFileSync(join(home, "settings.json"), JSON.stringify(settings));
	return home;
};

describe("#299 M1: the owner's exact entries are checked with the gate's environment readers at each step", () => {
	test("an exact entry the gate's rules read as an environment reader is not sent as a grant", () => {
		const home = settingsHome({ allowedCommands: ["docker context ls", "ls config"] });
		const job = newJob("t", tempDir("crew-followups-repo-"), DEFAULTS, {}, home);
		const reads = (c: string) => c === "ls config";
		assert.deepEqual(ownerCommandsFor(job, home, undefined), { exact: [], prefix: [] }, "no reader: no exact entry is sent, since none was checked (fails closed, #309)");
		assert.equal(stepRequest(job, step(), DEFAULTS, "p", false, home).grantedCommands, undefined, "a step request built with no reader sends none either");
		assert.deepEqual(ownerCommandsFor(job, home, () => false).exact, ["docker context ls", "ls config"]);
		assert.deepEqual(ownerCommandsFor(job, home, reads).exact, ["docker context ls"]);
		assert.deepEqual(stepRequest(job, step(), DEFAULTS, "p", false, home, reads).grantedCommands, ["docker context ls"]);
	});

	test("in a job: roleStep gives the step request the reader of the rules Pi runs (CREW_PI_REPO), so the worker gets no grant for it", async (t) => {
		const was = process.env.CREW_PI_REPO;
		process.env.CREW_PI_REPO = fakePiRepo("ls config");
		t.after(() => (was === undefined ? delete process.env.CREW_PI_REPO : (process.env.CREW_PI_REPO = was)));
		const m = makeJob({ rounds: [{ edit: true }], settings: { allowedCommands: ["ls config", "docker context ls"] }, start: { skipPlanApproval: true } });
		await m.run();
		assert.deepEqual(m.workers()[0].grantedCommands, ["docker context ls"]);
	});
});

describe("#299 M2: a listed command always asks", () => {
	// A local job with crew's own test run has the allowed list (`testsLocally`), and the repo's script commands go with it.
	const listJob = (over: Partial<Job>): Job => ({ ...newJob("t", tempDir("crew-followups-repo-"), DEFAULTS, {}, settingsHome({})), testCommand: "npm test", runTests: true, allowedCommands: ["docker ps", "npm test", "docker", "git status"], repoCommands: ["docker compose config", "npm run lint"], ...over });

	test("askedFor: an exact entry equals a pattern or sits under its *; an allowed-list entry is a start, so a pattern under it counts too", () => {
		assert.ok(askedFor(["docker *"], "docker ps", false));
		assert.ok(askedFor(["docker ps"], "docker ps", false));
		assert.ok(!askedFor(["docker ps"], "docker ps -a", false), "an exact entry is the whole command");
		assert.ok(askedFor(["npm test -- --watch"], "npm test", true), "the list would take `npm test -- --watch`: plain words after the start");
		assert.ok(!askedFor(["tier2", "push"], "docker ps", true), "names are no command patterns");
		assert.ok(!askedFor(undefined, "docker ps", true));
	});

	test("the job's allowed list and the repo's script commands leave out what an askOnly pattern names", () => {
		const req = stepRequest(listJob({ askOnly: ["docker *", "npm test -- --watch"] }), step(), DEFAULTS, "p", false, settingsHome({}));
		assert.deepEqual(req.allowedCommands, ["git status"], "docker * names `docker ps` and `docker`, and `npm test` is a start of the listed `npm test -- --watch`");
		assert.deepEqual(req.grantedCommands, ["npm run lint"], "the repo's `docker compose config` asks too");
	});

	test("without askOnly the lists are as they were", () => {
		const req = stepRequest(listJob({}), step(), DEFAULTS, "p", false, settingsHome({}));
		assert.deepEqual(req.allowedCommands, ["docker ps", "npm test", "docker", "git status"]);
		assert.deepEqual(req.grantedCommands, ["docker compose config", "npm run lint"]);
	});
});

describe("#299 M4: a prefix is checked with the space after it", () => {
	const problems = (e: string[]) => ownerCommandProblems(e, tempDir("crew-followups-cwd-"), fakePiRepo());

	test("`find . -exec *` is refused as dangerous; the rule needs -exec and a space", async () => {
		assert.match((await problems(["find . -exec *"]))[0] ?? "saved", /dangerous/);
		assert.match((await problems(["find . -exec*"]))[0] ?? "saved", /dangerous/, "no space typed: still a prefix of a command with one");
	});

	test("a prefix that is fine either way is still saved", async () => {
		assert.deepEqual(await problems(["flutter test *", "docker context ls"]), []);
	});

	test("#299, the last Minor of the #294 review: a start on a program that runs repo code or other programs is refused, whatever follows the program word; the exact command is saved", async () => {
		const old = ["npm run *", "pnpm run *", "yarn run *", "npm test *", "uv run *", "go run *", "cargo run *", "java *", "busybox sh *", "pwsh *", "git *"];
		const review = ["npm *", "pnpm *", "yarn *", "uv *", "go *", "cargo *", "npm t *", "npm run-script *", "npm -s test *", "npm --silent run *", "NPM run *", "npm.cmd run *", "pwsh.exe *", "powershell *", "javaw *", "git -C sub *", "git --no-pager *", "pnpm build *", "yarn build *", "npm start *"];
		const more = ["npm  run build *", "java -jar x.jar *", "cargo test *", "python3.12 x.py *", "pip3 install *", "Bun.EXE x *", "gradlew.bat build *", "build.ps1 *", "deno task *", "cmd /k *", "fish *", "mvnw verify *", "dotnet test *", "poetry run *"];
		for (const e of [...old, ...review, ...more.filter((m) => m !== "build.ps1 *")]) assert.match((await problems([e]))[0] ?? "saved", /refused, a start with \* on a program that runs/, e);
		assert.deepEqual(await problems(["npm test", "npm run build", "go run ./cmd/x", "java -version", "cargo test", "git -C sub status", "git log *", "git status", "gitk *", "javac *", "build.ps1 *", "flutter test *", "golangci-lint run *"]), [], "exact commands, and starts on a program that is not in the set (a longer word is another program)");
		for (const e of ["corepack *", "volta run *", "nix run *", "py -m x *", "nodejs *", "pypy3 *", "ts-node *", "tsx *", "pytest *", "just *", "rake *", "bundle exec *", "mise exec *", "asdf exec *", "nvm exec *", "fnm exec *"]) assert.match((await problems([e]))[0] ?? "saved", /refused, a start with \* on a program that runs/, e);
		for (const e of ['"npm" *', "'npm' *", 'n"p"m *', "'make' build *"]) assert.match((await problems([e]))[0] ?? "saved", /refused, a start with \* holds a quote/, e);
		assert.deepEqual(await problems(['echo "hi"']), [], "an exact command may hold quotes");
	});

	test("the program word is the basename in lower case, without .exe, .cmd, .bat or .ps1 and without a version suffix; git only before its subcommand", () => {
		assert.deepEqual(["NPM.CMD", "python3.12", "pip3", "C:/tools/Node.exe", "bin\\go1.22", "gradlew.bat", "pwsh.ps1", "javac", "git"].map(programWord), ["npm", "python", "pip", "node", "go", "gradlew", "pwsh", "javac", "git"]);
		assert.deepEqual(["git", "git -C sub", "git --no-pager log", "git log", "git  status -s", "npm", "yarn build", "flutter test"].map(runsRepoCode), [true, true, true, false, false, true, true, false]);
	});
});

describe("#299: approvals list on an issue or fix job says it is ignored", () => {
	const note = (opts: Parameters<typeof newJob>[3], settings: object = {}) => newJob("t", tempDir("crew-followups-repo-"), DEFAULTS, opts, settingsHome(settings)).startNote;

	test("asked for by the run or by the settings: a note on the job, which the first stop shows", () => {
		assert.equal(note({ approvals: "list", issue: 7 }), APPROVALS_IGNORED);
		assert.equal(note({ approvals: "list", fixBranch: "crew/x" }), APPROVALS_IGNORED);
		assert.equal(note({ issue: 7 }, { approvals: "list" }), APPROVALS_IGNORED, "the settings' own list mode is dropped the same way");
	});

	test("no note where the list mode applies or was not asked for", () => {
		assert.equal(note({ approvals: "list" }), undefined, "the person's own job: the mode applies");
		assert.equal(note({ issue: 7 }), undefined, "an issue job that never asked for it");
		assert.equal(note({ issue: 7, approvals: "ask" }, { approvals: "list" }), undefined);
	});

	test("the base-branch note joins it, never replaces it", async () => {
		const job = newJob("t", tempDir("crew-followups-repo-"), DEFAULTS, { approvals: "list", issue: 7 }, settingsHome({}));
		const actions = { prepareBranch: async () => ({ note: "started from origin/main" }) } as unknown as Actions;
		await prepareTree(actions, job, job.repo, {}, tempDir("crew-followups-home-"), () => undefined, () => undefined);
		assert.equal(job.startNote, `${APPROVALS_IGNORED}; started from origin/main`);
	});
});
