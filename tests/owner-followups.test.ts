import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { APPROVALS_IGNORED, newJob, prepareTree } from "../src/flow-new-job.ts";
import { ownerCommandProblems } from "../src/owner-check.ts";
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

	test("#299, the last Minor of the #294 review: a start on a program that runs a repo script or a config-chosen program is refused; the exact command is saved", async () => {
		for (const e of ["npm run *", "pnpm run *", "yarn run *", "npm test *", "npm  run build *", "uv run *", "go run *", "cargo run *", "java *", "java -jar x.jar *", "busybox sh *", "pwsh *", "git *"]) {
			assert.match((await problems([e]))[0] ?? "saved", /refused, a start with \* on a program that runs a repo script or a program an option names/, e);
		}
		assert.deepEqual(await problems(["npm test", "npm run build", "go run ./cmd/x", "java -version", "git log *", "git status", "cargo test *", "gitk *", "javac *"]), [], "exact commands, and starts that name no such program (a longer word is another program)");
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
