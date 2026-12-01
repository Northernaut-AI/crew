import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { listNote } from "../src/list-mode.ts";
import { newJob } from "../src/flow-new-job.ts";
import { ownerCommandProblems } from "../src/owner-check.ts";
import { ownerCommandsFor } from "../src/owner-job.ts";
import { applyOwnerRules, asked, askPatterns, checkOwnerRules, entryProblem, listedBy, matchesEntry, ownerRulesFor, splitAllowed } from "../src/owner-rules.ts";
import { skipsPlan, skipsPush } from "../src/flow-steps.ts";
import { needsPerson } from "../src/list-stops.ts";
import { sandboxWidens } from "../src/sandbox.ts";
import { stepRequest } from "../src/step-request.ts";
import { runArgs } from "../src/cli.ts";
import { approvalsArgs } from "../src/panel/run-args.ts";
import { rulesView, saveChecked } from "../src/panel/rules-save.ts";
import { approvalsWarning, ALLOWED_RISK, askSection, ruleRow, rulesSection, rulesUpdate } from "../src/panel/ui/rules.js";
import { checkSettings, folderKey, ownerRulesOf, readSettings, updateSettings } from "../src/settings.ts";
import { CREW_ALWAYS_TIER2, DEFAULT_TIER2 } from "../src/tier2-lists.ts";
import type { Job, Step } from "../src/types.ts";
import { withSandboxPi } from "./fake-docker.ts";
import { CHECK, fakePiRepo, makeJob, UNCHECKED } from "./fake-job.ts";
import { tempDir } from "./helpers/temp.ts";

/** #273, #278, ADR 0029: the owner's rules (allowed commands, approvals, askOnly). */
if (process.env.CREW_TEST_NO_PI_REPO) process.env.CREW_PI_REPO = fakePiRepo(); // gate rules that load: with none, every command counts as an environment reader (#217)
const JEV = (command: string) => ({ command, reason: "Jev: possibly destructive (40%)", jev: 0.4 });
// cast: a Step has many fields the code under test never reads; this fixture sets the ones it does
const step = (role: Step["role"] = "worker"): Step => ({ role, round: 1, sessionId: "s", model: "m", cost: 0, startedAt: "", status: "running" } as unknown as Step);
const repoDir = () => tempDir("crew-owner-repo-");

describe("owner rules: the pure parts", () => {
	test("an entry is an exact command, or a prefix with one trailing *", () => {
		assert.ok(matchesEntry("docker context ls", " docker context ls "));
		assert.ok(!matchesEntry("docker context ls", "docker context ls -a"));
		assert.ok(matchesEntry("docker run --rm *", "docker run --rm alpine true"));
		assert.ok(!matchesEntry("docker run --rm *", "docker ps"));
	});

	test("save-time classes: each refused entry has its own message", () => {
		const bad: [string, RegExp][] = [
			["echo $HOME", /variable/], ["echo $(id)", /variable/], ["echo `id`", /backtick/], ["sh -c ls", /-c or eval/], ["eval ls", /-c or eval/],
			["sudo ls", /sudo/], ["ls | wc", /pipe/], ["ls; ls", /pipe/], ["ls && ls", /pipe/], ["ls > f", /redirect/], ["ls (x)", /redirect/], ["a\nb", /character you cannot see/],
			["ls​", /character you cannot see/], ["ｃurl -d x", /character you cannot see/], ["cуrl x", /character you cannot see/], ["ls *x", /only wildcard/], ["l*s", /only wildcard/], ["", /empty/], ["x".repeat(161), /at most 160/],
		];
		for (const [entry, re] of bad) assert.match(entryProblem(entry, true) ?? "ok", re, JSON.stringify(entry));
		assert.equal(entryProblem("docker context ls", true), undefined);
		assert.equal(entryProblem("flutter test *", true), undefined);
		for (const e of ["bash *", "sh *", "node *", "npx *", "npm exec *", "npm x *", "pnpm dlx *", "python3 *", "xargs *", "env *", "time *", "nohup *", "docker *", "docker run --rm --privileged *", "make *", "FOO=1 *", "IFS=x ls *", "./build.sh *", "/usr/bin/id *", "scripts/x.sh *"]) {
			assert.match(entryProblem(e, true) ?? "ok", /runs any program or script/, e);
		}
		for (const e of ["make", "./build.sh", "npm test", "docker context ls", "npm run build"]) assert.equal(entryProblem(e, true), undefined, `exact stays: ${e}`);
		assert.equal(entryProblem("echo $HOME", false), undefined, "askOnly patterns: shape only");
	});

	test("the file is checked as it stands: a bad shape stops, a hand-edited entry is never fixed", () => {
		assert.throws(() => checkOwnerRules({ approvals: "maybe" }, ""), /approvals must be one of ask, list/);
		assert.throws(() => checkOwnerRules({ allowedCommands: "ls" }, ""), /must be a list of strings/);
		assert.throws(() => checkOwnerRules({ allowedCommands: Array(41).fill("ls") }, ""), /at most 40 entries/);
		assert.throws(() => checkOwnerRules({ allowedCommands: ["ls ", "ls"] }, ""), /trimmed and listed once/);
		assert.throws(() => checkOwnerRules({ allowedCommands: ["ls | x"] }, "repos.a."), /repos\.a\.allowedCommands: .*pipe/);
		assert.doesNotThrow(() => checkOwnerRules({ askOnly: ["tier2", "deleted", "git status *"], approvals: "list" }, ""));
	});

	test("a panel save replaces what it sends and clears what is empty; a folder keeps ask to override a global list", () => {
		const global: Record<string, unknown> = { approvals: "list", allowedCommands: ["a"] };
		applyOwnerRules(global, { approvals: "ask", allowedCommands: [] }, false);
		assert.deepEqual(global, {});
		const folder: Record<string, unknown> = {};
		applyOwnerRules(folder, { approvals: "ask", askOnly: [" tier2 ", "tier2"] }, true);
		assert.deepEqual(folder, { approvals: "ask", askOnly: ["tier2"] });
	});

	test("scopes: approvals is the folder's, askOnly the folder's list, allowedCommands both", () => {
		const r = ownerRulesFor({ approvals: "list", askOnly: ["tier2"], allowedCommands: ["a", "b"] }, { askOnly: ["secrets"], allowedCommands: ["b", "c"] });
		assert.deepEqual(r, { approvals: "list", askOnly: ["secrets"], allowedCommands: ["a", "b", "c"], commandRows: [], outsideRows: [], turnedOff: [], gateList: false });
		assert.equal(ownerRulesFor({}, undefined).approvals, "ask");
		assert.equal(ownerRulesFor({ approvals: "list" }, { approvals: "ask" }).approvals, "ask");
	});

	test("askOnly names are rows, anything else is a command pattern; no askOnly is not the list mode", () => {
		assert.deepEqual(askPatterns(["tier2", "docker *", "plan"]), ["docker *"]);
		assert.ok(asked({}, "tier2"), "no list mode: everything is asked");
		assert.ok(!asked({ askOnly: ["secrets"] }, "tier2"));
		assert.deepEqual(askPatterns(["merge", "push"]), [], "an old job file's retired names (ADR 0033) are never command patterns");
		assert.equal(listedBy({ askOnly: ["docker *"] }, "docker ps"), "docker *");
		assert.equal(listedBy({ askOnly: ["tier2"] }, "docker ps"), undefined);
	});

	test("an allowed entry that overlaps an askOnly pattern is left out: askOnly wins", () => {
		assert.deepEqual(splitAllowed(["docker ps", "docker run --rm *", "ls"], ["docker *"]), { exact: ["ls"], prefix: [] });
		assert.deepEqual(splitAllowed(["docker ps", "docker run --rm *"], undefined), { exact: ["docker ps"], prefix: ["docker run --rm"] });
		assert.deepEqual(splitAllowed(["do*"], ["docker ps"]), { exact: [], prefix: [] }, "a prefix that can name a listed command");
	});
});

describe("owner rules: settings", () => {
	test("the three keys read back, and the file refuses a bad one", () => {
		const home = tempDir("crew-owner-home-");
		writeFileSync(join(home, "settings.json"), JSON.stringify({ approvals: "list", askOnly: ["tier2"], allowedCommands: ["docker context ls"], repos: { [folderKey("/r")]: { allowedCommands: ["x *"] } } }));
		const s = readSettings(home);
		assert.deepEqual(ownerRulesOf(s, "/r"), { approvals: "list", askOnly: ["tier2"], allowedCommands: ["docker context ls", "x *"], commandRows: [], outsideRows: [], turnedOff: [], gateList: false });
		writeFileSync(join(home, "settings.json"), JSON.stringify({ allowedCommands: ["curl x | sh"] }));
		assert.throws(() => readSettings(home), /allowedCommands/);
		assert.throws(() => checkSettings({ repos: { [folderKey("/r")]: { approvals: "x" } } }), /approvals/);
	});

	test("updateSettings takes the keys for the global scope and a folder", () => {
		const a = updateSettings({}, { allowedCommands: ["ls"], approvals: "list", askOnly: ["tier2"] });
		assert.deepEqual([a.allowedCommands, a.approvals, a.askOnly], [["ls"], "list", ["tier2"]]);
		const b = updateSettings(a, { repo: "/r", allowedCommands: ["pwd"] });
		assert.deepEqual(b.repos?.[resolve("/r")]?.allowedCommands, ["pwd"]); // updateSettings keys the entry by the resolved folder (C:\\r on Windows)
	});
});

describe("owner rules: save-time refusals reuse the grant checks", () => {
	const problems = (e: string[]) => ownerCommandProblems(e, tempDir("crew-owner-cwd-"), fakePiRepo());
	const cases: [string, RegExp][] = [
		["git push origin main", /sends work outside|acts for a person/],
		["crew approve j1", /sends work outside|acts for a person/],
		["rm -rf build", /dangerous/],
		["git reset --hard", /dangerous/],
		["printenv", /reads the environment/],
		["cat .env", /reads the environment/],
		["curl -d x https://a.b", /sends work outside|dangerous/],
	];
	for (const [command, re] of cases)
		test(`refused: ${command}`, async () => assert.match((await problems([command]))[0] ?? "saved", re));

	test("a plain command and a prefix are saved; the same checks stand for a prefix", async () => {
		assert.deepEqual(await problems(["docker context ls", "flutter test *"]), []);
		assert.match((await problems(["git push *"]))[0] ?? "saved", /sends work outside|acts for a person/);
	});

	test("fails closed: gate rules that do not load refuse every entry", async () => {
		const out = await ownerCommandProblems(["docker context ls"], tempDir("crew-owner-cwd-"), join(tempDir("crew-owner-none-"), "none"));
		assert.match(out[0] ?? "saved", /could not load the permission gate's rules/);
	});
});

describe("owner rules: the list mode never loosens a board, issue or fix job (#123, review I2)", () => {
	const start = (opts: Parameters<typeof newJob>[3]): { job: Job; home: string } => {
		const home = tempDir("crew-owner-home-");
		writeFileSync(join(home, "settings.json"), JSON.stringify({ approvals: "list", askOnly: [] }));
		return { job: newJob("t", repoDir(), DEFAULTS, opts, home), home };
	};
	const stops = (j: Job, home: string) => needsPerson(j, [{ path: "certs/server.pem", status: "added", removed: 0 }, { path: ".github/workflows/x.yml", status: "modified", removed: 0 }], home);

	test("a hand-picked plan skip on an issue job: only the plan skips, and a secret file and a workflow file still stop", () => {
		const { job: j, home } = start({ issue: 7, handPickedSkips: true, skipPlanApproval: true });
		assert.equal(j.askOnly, undefined, "no list mode on an issue job");
		assert.deepEqual([skipsPlan(j), skipsPush(j)], [true, false]);
		assert.ok(stops(j, home), "the stop list stands");
	});

	test("an issue job with no ticked skip, and a fix job, skip nothing and keep the stop list", () => {
		for (const opts of [{ issue: 7 }, { fixBranch: "u" }]) {
			const { job: j, home } = start(opts);
			assert.equal(j.askOnly, undefined);
			assert.deepEqual([skipsPlan(j), skipsPush(j), j.skipMergeApproval], [false, false, undefined]);
			assert.ok(stops(j, home));
		}
	});

	test("the person's own local job still takes the list mode", () => {
		const { job: j, home } = start({ skipPlanApproval: true, skipPushApproval: true });
		assert.deepEqual(j.askOnly, []);
		assert.deepEqual([skipsPlan(j), skipsPush(j)], [true, true]);
		assert.equal(stops(j, home), undefined);
	});
});

describe("owner rules: where an allowed command reaches the gate", () => {
	const job = (opts: Parameters<typeof newJob>[3] = {}, settings: object = { allowedCommands: ["docker context ls", "flutter test *"] }): { job: Job; home: string } => {
		const home = tempDir("crew-owner-home-");
		writeFileSync(join(home, "settings.json"), JSON.stringify(settings));
		return { job: newJob("t", repoDir(), DEFAULTS, opts, home), home };
	};
	const req = (j: Job, home: string) => stepRequest(j, step(), DEFAULTS, "p", false, home, () => false); // a reader, as the flow always gives one (#309)

	test("a plain local job: the exact entry goes with the grants, the prefix is not offered", () => {
		const { job: j, home } = job();
		const r = req(j, home);
		assert.deepEqual(r.grantedCommands, ["docker context ls"]);
		assert.equal(r.allowedCommands, undefined, "a prefix takes plain words: wider than a grant, so only where the list applies");
	});

	test("crew's own test run is a host step: the prefix is not offered there, the exact entry is", () => {
		const { job: j, home } = job({ runTests: true });
		// cast: the job fields the test does not name are not read by stepRequest
		const withList = { ...j, testCommand: "npm test", runTests: true, allowedCommands: ["npm test"] } as Job;
		const r = req(withList, home);
		assert.deepEqual(r.allowedCommands, ["npm test"], "a prefix takes plain words: wider than a grant, never on the host");
		assert.ok(r.grantedCommands?.includes("docker context ls"));
	});

	test("in a no-network sandbox the prefix joins the allowed list", async () => {
		const { job: j, home } = job();
		// cast: sandboxWidens reads only these fields
		const boxed = { ...j, sandbox: "c", sandboxCfg: { network: "none" }, allowedCommands: ["npm test"] } as Job;
		await withSandboxPi(() => {
			assert.ok(sandboxWidens(boxed), "the fixture is a no-network sandbox job");
			assert.deepEqual(req(boxed, home).allowedCommands, ["npm test", "flutter test"]);
		});
	});

	test("never for a CI job, a fix job or a plain job; never from .crew.json", () => {
		const { job: j, home } = job();
		// cast: only the presence of ci and pushTo matters to ownerCommandsFor
		assert.deepEqual(ownerCommandsFor({ ...j, ci: { allowedCommands: ["ls"] } } as Job, home, () => false), { exact: [], prefix: [] });
		assert.deepEqual(ownerCommandsFor({ ...j, pushTo: "u" } as Job, home, () => false), { exact: [], prefix: [] });
		assert.deepEqual(ownerCommandsFor({ ...j, plain: true }, home, () => false), { exact: [], prefix: [] });
		const repo = repoDir();
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ allowedCommands: ["evil"], approvals: "list", askOnly: [] }));
		const none = tempDir("crew-owner-home-");
		const k = newJob("t", repo, DEFAULTS, {}, none);
		assert.equal(k.askOnly, undefined, ".crew.json never turns the list mode on");
		assert.equal(req(k, none).grantedCommands, undefined);
		assert.equal(req(k, none).allowedCommands, undefined);
	});

	test("the settings of another folder do not apply", () => {
		const home = tempDir("crew-owner-home-");
		writeFileSync(join(home, "settings.json"), JSON.stringify({ repos: { [folderKey("/elsewhere")]: { allowedCommands: ["ls"] } } }));
		const j = newJob("t", repoDir(), DEFAULTS, {}, home);
		assert.equal(req(j, home).grantedCommands, undefined);
	});

	test("an entry that overlaps an askOnly pattern of a list job is left out", () => {
		const { job: j, home } = job({ approvals: "list" }, { allowedCommands: ["docker context ls", "ls"], askOnly: ["docker *"] });
		assert.deepEqual(req(j, home).grantedCommands, ["ls"]);
	});

	test("a precedent for a command the list mode asks for is not offered to the gate", () => {
		const { job: j, home } = job({ approvals: "list" }, { askOnly: ["docker *"] });
		// cast: see step()
		const s = { ...step(), precedents: ["docker ps", "git status"] } as Step;
		assert.deepEqual(stepRequest(j, s, DEFAULTS, "p", false, home).grantedCommands, ["git status"]);
	});
});

describe("list mode at job start", () => {
	const start = (settings: object, opts: Parameters<typeof newJob>[3]) => {
		const home = tempDir("crew-owner-home-");
		writeFileSync(join(home, "settings.json"), JSON.stringify(settings));
		return newJob("t", repoDir(), DEFAULTS, opts, home);
	};

	test("the default is ask: no askOnly, the skips are the switches'", () => {
		const j = start({ askOnly: ["tier2"] }, {});
		assert.equal(j.askOnly, undefined);
		assert.equal(j.skipPlanApproval, undefined);
	});

	test("the skips are the switches' in both modes, and the list mode never skips the merge approval (ADR 0033)", () => {
		const j = start({ approvals: "list", askOnly: ["tier2"] }, {});
		assert.deepEqual([j.askOnly, j.skipPlanApproval, j.skipPushApproval, j.skipMergeApproval], [["tier2"], undefined, undefined, undefined], "no switch on: nothing skipped, also with an empty list");
		const k = start({ approvals: "list", askOnly: [] }, { skipPlanApproval: true, skipPushApproval: true });
		assert.deepEqual([k.skipPlanApproval, k.skipPushApproval, k.skipMergeApproval], [true, true, undefined]);
		assert.equal(start({ approvals: "list", askOnly: [] }, { skipMergeApproval: true }).skipMergeApproval, true, "Merge it for me on the job itself");
	});

	test("an old file's plan, push and merge names never ask less (ADR 0033)", () => {
		const r = resolve("/r");
		const s = checkSettings({ skipPlanApproval: true, autoApprove: true, approvals: "list", askOnly: ["plan", "tier2"], repos: { [r]: { askOnly: ["push", "merge"] } } });
		assert.deepEqual([s.skipPlanApproval, s.skipPushApproval, s.autoApprove, s.autoMerge, s.askOnly], [false, false, true, undefined, ["tier2"]]);
		assert.deepEqual(s.repos?.[r], { askOnly: [], autoMerge: false }, "a folder's merge turns off its own Merge my PRs; its list stays its own, now empty");
		assert.equal(checkSettings({ askOnly: ["merge"] }).autoMerge, false);
		assert.deepEqual(checkSettings({ skipPlanApproval: true, askOnly: ["tier2"] }), { skipPlanApproval: true, askOnly: ["tier2"] }, "no retired name: nothing changes");
		assert.equal(start({ skipPlanApproval: true, approvals: "list", askOnly: ["plan"] }, {}).skipPlanApproval, undefined, "crew run reads the migrated file");
	});

	test("the merge skip keeps its own-local-job conditions; a CI job never gets the mode", () => {
		assert.equal(start({ approvals: "list", askOnly: [] }, { issue: 3 }).skipMergeApproval, undefined);
		assert.equal(start({ approvals: "list", askOnly: [] }, { fixBranch: "b", fixSha: "x", fixPr: 1 }).skipMergeApproval, undefined);
		const ci = start({ approvals: "list", askOnly: [] }, { ci: {} });
		assert.deepEqual([ci.askOnly, ci.skipPlanApproval, ci.skipPushApproval], [undefined, undefined, undefined]);
	});

	test("the job's own option (New job, --approvals) overrides the settings; a folder's value overrides the global", () => {
		assert.deepEqual(start({ approvals: "list", askOnly: ["tier2"] }, { approvals: "ask" }).askOnly, undefined);
		assert.deepEqual(start({ askOnly: ["tier2"] }, { approvals: "list" }).askOnly, ["tier2"]);
		assert.deepEqual(start({ approvals: "list", askOnly: ["tier2"], repos: {} }, {}).askOnly, ["tier2"]);
	});

	test("with no gate (plain), nothing refuses what is not listed: no list mode", () => {
		const was = process.env.CREW_PI_NO_EXTENSIONS;
		process.env.CREW_PI_NO_EXTENSIONS = "1";
		try {
			assert.equal(start({ approvals: "list", askOnly: [] }, {}).askOnly, undefined);
		} finally {
			if (was === undefined) delete process.env.CREW_PI_NO_EXTENSIONS;
			else process.env.CREW_PI_NO_EXTENSIONS = was;
		}
	});
});

describe("list mode in a running job", () => {
	const mode = (askOnly: string[], extra: object = {}) => ({ settings: { approvals: "list", askOnly, ...extra }, start: { approvals: "list" as const, skipPlanApproval: true, skipPushApproval: true } });

	test("an unlisted middle-band command is refused with a note, and no person is asked", async () => {
		const m = makeJob({ rounds: [{ edit: true, asks: [JEV("git status")] }], ...mode([]) });
		const job = await m.run();
		assert.equal(job.status, "done", job.note ?? "(none)");
		assert.equal(job.pendingCommands, undefined);
		assert.deepEqual(job.deniedCommands, ["git status"]);
		assert.match((job.answers ?? []).find((a) => a.cause === "deny")?.text ?? "", /refused, no person asked \(approvals is "list"/);
	});

	test("the worker is told the mode in its next prompt, in words", async () => {
		const m = makeJob({ rounds: [{ asks: [JEV("git status")], text: "looked around" }, { edit: true }], ...mode(["tier2"]) });
		await m.run();
		const second = m.workers()[1]?.prompt ?? "";
		assert.match(second, /approvals set to "list": a person is asked only for tier2/);
		assert.match(second, /owner adds it under Allowed commands/);
	});

	test("a listed command parks as before and names the pattern", async () => {
		const m = makeJob({ rounds: [{ edit: true, asks: [JEV("docker compose up -d")] }], ...mode(["docker compose *"]) });
		const job = await m.run();
		assert.equal(job.status, "needs_human", job.note ?? "(none)");
		assert.deepEqual(job.pendingCommands?.map((p) => [p.command, p.askOnly]), [["docker compose up -d", "docker compose *"]]);
	});

	test("a listed and an unlisted command in one round: the listed parks, the other is refused", async () => {
		const m = makeJob({ rounds: [{ edit: true, asks: [JEV("docker compose up"), JEV("git status")] }], ...mode(["docker compose *"]) });
		const job = await m.run();
		assert.deepEqual(job.pendingCommands?.map((p) => p.command), ["docker compose up"]);
		assert.deepEqual(job.deniedCommands, ["git status"]);
	});

	test("without the list mode the same unlisted command parks (the mode is the only change)", async () => {
		const job = await makeJob({ rounds: [{ edit: true, asks: [JEV("git status")] }], settings: { autoAnswer: false } }).run();
		assert.equal(job.status, "needs_human");
		assert.equal(job.pendingCommands?.length, 1);
	});

	test("hard refusals are unchanged whatever the list says", async () => {
		const hard: [string, Parameters<typeof makeJob>[0]["rounds"][number]][] = [
			["outbound", { edit: true, other: ["git push origin main"] }],
			["an environment reader", { edit: true, asks: [UNCHECKED("printenv")] }],
			["a crew command for a person", { edit: true, asks: [UNCHECKED("crew precedents --remove abc")] }],
			["a Tier 2 file", { edit: true, tier2: ["risk-map.yml"] }],
			["a file the gate could not check", { edit: true, unread: ["docs/x.md"] }],
		];
		for (const [why, round] of hard)
			for (const askOnly of [[], ["printenv", "git push *", "crew *"]]) {
				// The push is asked in both: with both approvals skipped and no list, skip mode would deny what a person is asked here (ADR 0034).
				const base = makeJob({ rounds: [round], settings: { autoAnswer: false }, start: { skipPlanApproval: true } });
				const list = makeJob({ rounds: [round], settings: mode(askOnly, { autoAnswer: false }).settings, start: { approvals: "list", skipPlanApproval: true } });
				const [a, b] = [await base.run(), await list.run()];
				assert.equal(b.status, a.status, `${why} with askOnly ${JSON.stringify(askOnly)}: ${b.note}`);
				assert.deepEqual(b.pendingCommands?.map((p) => p.command), a.pendingCommands?.map((p) => p.command), why);
			}
	});

	test("tier2 in askOnly stops the job on a Tier 2 diff; absent it does not", async () => {
		const files = ["README.md", "package.json"];
		const named = await makeJob({ rounds: [{ edit: true }], files, ...mode(["tier2"]) }).run();
		assert.equal(named.status, "needs_human", named.note ?? "(none)"); // right after the worker round (#273 item 6, ADR 0050)
		assert.match(named.note ?? "", /the worker changed Tier 2 file \(package\.json\)/);
		const absent = await makeJob({ rounds: [{ edit: true }], files, ...mode(["secrets"]) }).run();
		assert.equal(absent.status, "done", absent.note ?? "(none)");
	});

	test("secrets and crew-always rows follow askOnly the same way", async () => {
		for (const [row, file] of [["secrets", "certs/server.pem"], ["crew-always", ".gitmodules"]]) {
			const files = ["README.md", file];
			const named = await makeJob({ rounds: [{ edit: true }], files, ...mode([row]) }).run();
			assert.equal(named.status, "awaiting_push_approval", `${row}: ${named.note}`);
			const absent = await makeJob({ rounds: [{ edit: true }], files, ...mode(["deleted"]) }).run();
			assert.equal(absent.status, "done", `${row} absent: ${absent.note}`);
		}
	});

	test("in the list mode the skip switches decide the plan and the push, as in the default mode (ADR 0033)", async () => {
		const plan = await makeJob({ rounds: [{ edit: true }], ...mode([]), start: { approvals: "list" } }).run();
		assert.equal(plan.status, "awaiting_plan_approval", plan.note ?? "(none)");
		const push = await makeJob({ rounds: [{ edit: true }], ...mode([]), start: { approvals: "list", skipPlanApproval: true } }).run();
		assert.equal(push.status, "awaiting_push_approval", push.note ?? "(none)");
	});

	test("an owner allowed command does not run when askOnly names it, and one that is not named reaches the gate", async () => {
		const named = makeJob({ rounds: [{ edit: true }], ...mode(["docker *"], { allowedCommands: ["docker context ls"] }) });
		await named.run();
		assert.equal(named.workers()[0]?.grantedCommands, undefined);
		const free = makeJob({ rounds: [{ edit: true }], ...mode([], { allowedCommands: ["docker context ls"] }) });
		await free.run();
		assert.deepEqual(free.workers()[0]?.grantedCommands, ["docker context ls"]);
		assert.equal(free.workers()[0]?.commandRules, undefined, "allowedCommands and askOnly are not command rows (ADR 0008 phase 2b)");
		assert.equal(named.workers()[0]?.commandRules, undefined);
	});

	test("the judge never answers in the list mode", async () => {
		const m = makeJob({ rounds: [{ edit: true, asks: [UNCHECKED(CHECK)] }], ...mode(["docker *"]) });
		const job = await m.run();
		assert.equal((job.answers ?? []).filter((a) => a.kind === "judge").length, 0);
	});

	test("listNote says the mode, the list, and how to allow", () => {
		const j = newJob("t", repoDir(), DEFAULTS, {}, tempDir("crew-owner-home-"));
		assert.match(listNote({ ...j, askOnly: [] }), /asked only for nothing/);
		assert.match(listNote({ ...j, askOnly: ["tier2", "docker *"] }), /only for tier2, docker \*[\s\S]*Allowed commands/);
	});
});

describe("the Rules view and its save", () => {
	test("every gate row is locked with a reason; yours are not; the scope's own list is what the form edits", () => {
		const v = rulesView({ allowedCommands: ["ls"], askOnly: ["tier2"], approvals: "list", repos: { [folderKey("/r")]: { allowedCommands: ["pwd"] } } }, "/r");
		const gate = v.rows.filter((r) => r.source === "gate");
		assert.ok(gate.length > 20 && gate.every((r) => r.locked), "locked");
		assert.ok(v.rows.filter((r) => r.source !== "yours").every((r) => ruleRow(r).includes("muted")), "every built-in and gate row says why, a Tier 2 row from the panel's own reasons");
		assert.ok(gate.some((r) => r.pattern.includes("rm(\\.exe)?\\s+")), "the dangerous patterns are shown as written");
		const yours = v.rows.filter((r) => r.source === "yours");
		assert.deepEqual(yours.map((r) => [r.action, r.pattern, r.scope, r.locked]), [["allow", "ls", "all folders", undefined], ["allow", "pwd", "this folder", undefined], ["ask", "tier2", "all folders", undefined]]);
		assert.deepEqual([v.allowedCommands, v.approvals, v.askOnly], [["pwd"], "list", ["tier2"]]);
		assert.deepEqual(rulesView({ allowedCommands: ["ls"] }).allowedCommands, ["ls"]);
	});

	test("the page renders the locked gate rows, the risk line and the controls", () => {
		const v = rulesView({ approvals: "list", askOnly: ["tier2", "git push --force*"], allowedCommands: ["ls"] });
		const html = rulesSection(v, "");
		assert.match(html, /Gate, locked \(\d+\)/);
		assert.match(html, /data-rule="dangerous:0"[\s\S]*?Locked/);
		assert.ok(html.includes(ALLOWED_RISK));
		assert.match(html, /<textarea id="s-allowed"[^>]*>ls<\/textarea>/);
		assert.doesNotMatch(html, /id="s-approvals"/, "Who is asked is on the Approvals and merge page (#322)");
		const ask = askSection(v, "");
		assert.match(ask, /id="s-ask-tier2"[^>]*checked/);
		assert.match(ask, /id="s-ask-secrets"(?![^>]*checked)/);
		assert.doesNotMatch(ask, /id="s-ask-(plan|push|merge)"/, "the skip switches and Merge my PRs decide those (ADR 0033)");
		assert.match(ask, /<textarea id="s-ask-patterns"[^>]*>git push --force\*<\/textarea>/);
		assert.match(ask, /id="s-approvals-warn"[^>]*role="status" >/, "the warning shows with list on");
		assert.deepEqual([approvalsWarning("list"), approvalsWarning("ask")], [{ hidden: false }, { hidden: true }]);
	});

	test("Tier 2 paths are listed once, under All Tier 2 paths: the Rules page holds no Tier 2 path row and points there (#344)", () => {
		const v = rulesView({ tier2Paths: ["src/payments/**"] });
		const paths = [...DEFAULT_TIER2, ...CREW_ALWAYS_TIER2];
		assert.deepEqual(v.rows.filter((r) => r.id.startsWith("tier2:") || paths.includes(r.pattern)), [], "no Tier 2 path row, built-in or yours");
		assert.ok(v.rows.some((r) => r.id === "tier2" && r.source === "built-in"), "the Tier 2 stop-list row stays: it is a stop, not a path");
		const html = rulesSection(v, "");
		assert.match(html, /Tier 2 paths are not listed here: see All Tier 2 paths under Approvals and merge/);
		assert.doesNotMatch(html, /under Tier 2 files/, "what you set under Tier 2 files is not in this list");
	});

	test("a rule written as text is escaped", () => {
		const html = rulesSection(rulesView({ allowedCommands: ["x <img src=1>"] }), "");
		assert.ok(!html.includes("<img src=1>"));
	});

	test("Save sends only what changed", () => {
		const same = { approvals: "ask", approvalsInitial: "ask", ticked: ["tier2"], patterns: "", initialAsk: ["tier2"], allowed: "ls\n\nls", initialAllowed: ["ls"] };
		assert.deepEqual(rulesUpdate(same), {});
		assert.deepEqual(rulesUpdate({ ...same, approvals: "list", ticked: ["tier2", "deleted"], patterns: " a *\n", allowed: "" }), { approvals: "list", askOnly: ["tier2", "deleted", "a *"], allowedCommands: [] });
	});

	test("the panel save refuses a bad allowed command and writes nothing; a good one is saved", async () => {
		const home = tempDir("crew-owner-home-");
		await assert.rejects(saveChecked(home, {}, { allowedCommands: ["git push origin main"] }), /allowedCommands: .*git push origin main/);
		await assert.rejects(saveChecked(home, {}, { allowedCommands: ["echo $HOME"] }), /variable/);
		assert.deepEqual(readSettings(home), {}, "nothing written");
		const saved = await saveChecked(home, {}, { allowedCommands: ["docker context ls"], approvals: "list", askOnly: ["tier2"] });
		assert.deepEqual(readSettings(home), saved);
		assert.deepEqual(saved.allowedCommands, ["docker context ls"]);
	});
});

describe("--approvals", () => {
	test("the CLI takes ask or list, and nothing else", () => {
		assert.equal(runArgs(["t", "--approvals", "list"]).approvals, "list");
		assert.equal(runArgs(["t"]).approvals, undefined);
		assert.throws(() => runArgs(["t", "--approvals", "some"]), /--approvals must be one of ask, list/);
		assert.throws(() => runArgs(["t", "--approvals"]), /approvals/);
	});

	test("the panel passes it for a local job only, and list not without the gate", () => {
		assert.deepEqual(approvalsArgs(undefined, false, "crew-default"), []);
		assert.deepEqual(approvalsArgs("list", false, "crew-default"), ["--approvals", "list"]);
		assert.throws(() => approvalsArgs("list", true, "crew-default"), /local jobs/);
		assert.throws(() => approvalsArgs("list", false, "crew-plain"), /permission gate/);
		assert.throws(() => approvalsArgs("sometimes", false, "crew-default"), /ask or list/);
	});
});
