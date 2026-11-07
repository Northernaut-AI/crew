import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { GitActions } from "../src/actions.ts";
import { gateTier2Globs, jobTier2Globs } from "../src/ci-checks.ts";
import { DEFAULTS } from "../src/config.ts";
import { Crew } from "../src/flow.ts";
import { addWorktreeMap, newJob } from "../src/flow-new-job.ts";
import { stepRequest } from "../src/flow-steps.ts";
import { Store } from "../src/store.ts";
import { ScriptEngine } from "./fake-crew.ts";
import { FakeDocker } from "./fake-docker.ts";

/** #159: crew's own Tier 2 checks and the permission gate use one risk map for the whole job, read from the main checkout at its start. */

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const fresh = (name: string) => mkdtempSync(join(tmpdir(), `crew-${name}-`));
const home = (settings?: object) => {
	const h = fresh("t2home");
	if (settings) writeFileSync(join(h, "settings.json"), JSON.stringify(settings));
	return h;
};
const folder = (map?: string) => {
	const r = fresh("t2repo");
	if (map !== undefined) writeFileSync(join(r, "risk-map.yml"), map);
	return r;
};
const ALWAYS = ["risk-map.yml", ".pi/**", "**/product-pack.yml"];

describe("a job's Tier 2 globs (#159)", () => {
	test("a local job saves its risk map at the start, and keeps it when the file changes later", () => {
		const repo = folder('tier2:\n  - "secret/**"\n');
		const h = home({ tier2Paths: ["g/**"] });
		const job = newJob("t", repo, DEFAULTS, {}, h);
		assert.deepEqual(job.riskMap, { globs: ["secret/**"] });
		writeFileSync(join(repo, "risk-map.yml"), 'tier2:\n  - "other/**"\n');
		assert.deepEqual(jobTier2Globs(job, h), [...ALWAYS, "secret/**", "g/**"], "the map from the start, then the settings, read fresh");
		assert.deepEqual(newJob("t", folder(), DEFAULTS, {}, h).riskMap, {}, "no file: the built-in list, saved as such");
		const old = { ...job, riskMap: undefined };
		assert.ok(jobTier2Globs(old, h).includes("other/**"), "a job saved before #159 reads the main checkout now, as before");
	});

	test("the gate gets the combined list: the job's map and the settings, once each", () => {
		const repo = folder('tier2:\n  - "secret/**"\n  - "g/**"\n');
		const h = home({ tier2Paths: ["g/**", "web/**"] });
		const job = newJob("t", repo, DEFAULTS, {}, h);
		const step = { role: "worker", round: 1, sessionId: "s", model: "m", status: "running", startedAt: "", cost: 0 } as const;
		assert.deepEqual(stepRequest(job, step, DEFAULTS, "p", false, h).tier2Globs, [...ALWAYS, "secret/**", "g/**", "web/**"]);
		const none = newJob("t", folder(), DEFAULTS, {}, home());
		assert.ok(stepRequest(none, step, DEFAULTS, "p", false, home()).tier2Globs?.includes("**/auth/**"), "no map: the built-in list, which the gate drops when the worktree has a map");
		const ci = { ...job, ci: { tier2Globs: ["a/**", "web/**"], tests: {} } };
		assert.deepEqual(gateTier2Globs(ci, h), ["a/**", "web/**", "g/**"], "a CI job: what it saved at its start, and the settings now");
	});

	test("over the gate's limits the job does not start: no entry is dropped silently", () => {
		const many = `tier2:\n${Array.from({ length: 95 }, (_, i) => `  - "d${i}/**"`).join("\n")}\n`;
		const repo = folder(many);
		const h = home({ tier2Paths: Array.from({ length: 5 }, (_, i) => `s${i}/**`) });
		assert.throws(() => newJob("t", repo, DEFAULTS, {}, h), /103 Tier 2 globs together, and the permission gate takes at most 100/);
		assert.equal(newJob("t", repo, DEFAULTS, {}, home()).riskMap?.globs?.length, 95, "98 with the always list: within the limit");
		assert.throws(() => newJob("t", folder(`tier2:\n  - "${"a".repeat(201)}"\n`), DEFAULTS, {}, home()), /over 200 characters/);
	});

	test("Crew.start refuses before any job file exists; a step past the limit fails with the reason", async () => {
		const h = home({ tier2Paths: Array.from({ length: 98 }, (_, i) => `s${i}/**`) });
		const store = new Store(h);
		const crew = new Crew(store, new ScriptEngine({}), new GitActions(), () => DEFAULTS, undefined, new FakeDocker());
		await assert.rejects(crew.start("t", folder('tier2:\n  - "x/**"\n')), /102 Tier 2 globs together/);
		assert.equal(store.list().length, 0);
		const job = newJob("t", folder('tier2:\n  - "x/**"\n'), DEFAULTS, {}, home());
		const step = { role: "worker", round: 1, sessionId: "s", model: "m", status: "running", startedAt: "", cost: 0 } as const;
		assert.throws(() => stepRequest(job, step, DEFAULTS, "p", false, h), /102 Tier 2 globs together/, "the settings grew after the start: the step fails, the gate gets no cut list");
	});

	test("an uncommitted change to the main checkout's map reaches crew's plan check and the gate, also in a worktree (#159)", async () => {
		const dir = fresh("t2git");
		const origin = join(dir, "origin.git");
		execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
		const repo = join(dir, "repo");
		execFileSync("git", ["init", "-q", "-b", "main", repo]);
		for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"]]) git(repo, "config", k, v);
		writeFileSync(join(repo, "risk-map.yml"), 'tier2:\n  - "web/**"\n');
		git(repo, "add", "-A");
		git(repo, "commit", "-q", "-m", "map");
		git(repo, "remote", "add", "origin", origin);
		git(repo, "push", "-q", "-u", "origin", "main");
		writeFileSync(join(repo, "risk-map.yml"), 'tier2:\n  - "web/**"\n  - "secret/**"\n'); // not committed
		const h = home();
		const saved = process.env.CREW_HOME;
		process.env.CREW_HOME = h; // the worktrees go under this home
		try {
			const engine = new ScriptEngine({ planner: ["Plan:\n| # | Step | Files | Test | Tier |\n|---|---|---|---|---|\n| 1 | Change it | secret/a.ts | unit | 1 |\n"] });
			const crew = new Crew(new Store(h), engine, new GitActions(), () => DEFAULTS, undefined, new FakeDocker());
			const job = await crew.start("change secret", repo, { worktree: true });
			assert.notEqual(job.repo, repo, "the job runs in its own worktree");
			assert.doesNotMatch(readFileSync(join(job.repo, "risk-map.yml"), "utf8"), /secret/, "whose map is the committed one");
			assert.equal(job.status, "awaiting_plan_approval");
			assert.match(job.note ?? "", /plan touches Tier 2 \(secret\/a\.ts\)/, "crew's check used the main checkout's map");
			assert.ok(engine.calls[0].tier2Globs?.includes("secret/**"), "and the gate got the same glob (CREW_TIER2_GLOBS)");
		} finally {
			process.env.CREW_HOME = saved;
		}
	});

	test("a step gets the settings' Tier 2 globs from the crew home, not from its jobs folder (#145, #159)", async () => {
		const h = home({ tier2Paths: ["web/**"] });
		const engine = new ScriptEngine({ planner: ["PLAN"] });
		const { TinyActions } = await import("./fake-crew.ts");
		const crew = new Crew(new Store(h), engine, new TinyActions(), () => DEFAULTS, undefined, new FakeDocker());
		await crew.start("t", folder());
		assert.ok(engine.calls[0].tier2Globs?.includes("web/**"), `got ${engine.calls[0].tier2Globs}`);
	});

	test("a worktree's own risk-map.yml adds to the main checkout's; a side with no file adds the built-in list; the limits still refuse", () => {
		const h = home();
		const job = newJob("t", folder('tier2:\n  - "main/**"\n'), DEFAULTS, { worktree: true }, h);
		addWorktreeMap(Object.assign(job, { repo: folder('tier2:\n  - "origin/**"\n  - "main/**"\n') }), h);
		assert.deepEqual(job.riskMap, { globs: ["main/**", "origin/**"] });
		assert.ok(jobTier2Globs(job, h).includes("origin/**"), "crew's checks use it");
		const none = newJob("t", folder(), DEFAULTS, { worktree: true }, h);
		addWorktreeMap(Object.assign(none, { repo: folder('tier2:\n  - "origin/**"\n') }), h);
		assert.ok(none.riskMap?.globs?.includes("**/auth/**") && none.riskMap.globs.includes("origin/**"), "no main map: the built-in list, with origin's");
		const neither = newJob("t", folder(), DEFAULTS, { worktree: true }, h);
		addWorktreeMap(Object.assign(neither, { repo: folder() }), h);
		assert.deepEqual(neither.riskMap, {});
		const big = newJob("t", folder(`tier2:\n${Array.from({ length: 60 }, (_, i) => `  - "m${i}/**"`).join("\n")}\n`), DEFAULTS, { worktree: true }, h);
		assert.throws(() => addWorktreeMap(Object.assign(big, { repo: folder(`tier2:\n${Array.from({ length: 60 }, (_, i) => `  - "o${i}/**"`).join("\n")}\n`) }), h), /123 Tier 2 globs together/);
	});
});

/** #163: a PR branch's risk-map.yml past the gate's limits refuses the job before `git worktree add`, so nothing is left on disk. */
describe("a worktree's own risk-map.yml past the gate's limits (#163)", () => {
	/** origin with a small map on main and `map` on feature/x (plus `big.yml` on main, for the setup test); a clone of main. */
	function prRepo(map: string) {
		const dir = fresh("t2pr");
		const origin = join(dir, "origin.git");
		execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
		const repo = join(dir, "repo");
		execFileSync("git", ["init", "-q", "-b", "main", repo]);
		for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"]]) git(repo, "config", k, v);
		writeFileSync(join(repo, "risk-map.yml"), 'tier2:\n  - "web/**"\n');
		writeFileSync(join(repo, "big.yml"), map);
		git(repo, "add", "-A");
		git(repo, "commit", "-q", "-m", "map");
		git(repo, "remote", "add", "origin", origin);
		git(repo, "push", "-q", "-u", "origin", "main");
		git(repo, "checkout", "-q", "-b", "feature/x");
		writeFileSync(join(repo, "risk-map.yml"), map);
		git(repo, "commit", "-q", "-am", "pr map");
		git(repo, "push", "-q", "origin", "feature/x");
		const sha = git(repo, "rev-parse", "HEAD");
		git(repo, "checkout", "-q", "main");
		git(repo, "branch", "-q", "-D", "feature/x");
		return { repo, sha };
	}
	const many = (n: number) => `tier2:\n${Array.from({ length: n }, (_, i) => `  - "p${i}/**"`).join("\n")}\n`;

	async function startFix(map: string, opts: { fix?: boolean; planner?: string[] } = {}) {
		const { repo, sha } = prRepo(map);
		const h = home();
		const saved = process.env.CREW_HOME;
		process.env.CREW_HOME = h;
		try {
			const engine = new ScriptEngine({ planner: opts.planner ?? ["PLAN"] });
			const crew = new Crew(new Store(h), engine, new GitActions(), () => DEFAULTS, undefined, new FakeDocker());
			const job = await crew.start("fix it", repo, opts.fix === false ? { worktree: true } : { worktree: true, fixBranch: "feature/x", fixSha: sha, fixPr: 7 });
			const left = { worktrees: existsSync(join(h, "worktrees")) ? readdirSync(join(h, "worktrees")) : "never made", branch: git(repo, "branch", "--list", "--format=%(refname:short)", job.branch), listed: git(repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length };
			return { job, engine, left };
		} finally {
			process.env.CREW_HOME = saved;
		}
	}

	test("over 100 globs in the PR branch's map: cancelled with the count, no worktree and no branch", async () => {
		const { job, engine, left } = await startFix(many(101));
		assert.equal(job.status, "cancelled");
		assert.match(job.note ?? "", /^worktree setup failed: the PR branch's \(feature\/x\) risk-map\.yml, with the main checkout's and the settings, breaks the permission gate's limit: risk-map\.yml and the settings have 105 Tier 2 globs together, and the permission gate takes at most 100/);
		assert.deepEqual(left, { worktrees: "never made", branch: "", listed: 1 }, "refused before the add: no worktree folder was ever made");
		assert.equal(job.repo, job.baseRepo, "never moved into a worktree");
		assert.equal(engine.calls.length, 0);
	});

	test("a glob over 200 characters in the PR branch's map: cancelled naming the glob, no worktree and no branch", async () => {
		const { job, left } = await startFix(`tier2:\n  - "${"a".repeat(201)}"\n`);
		assert.equal(job.status, "cancelled");
		assert.match(job.note ?? "", /the PR branch's \(feature\/x\) risk-map\.yml, .*a Tier 2 glob is over 200 characters \("a{40}"\.\.\.\)/);
		assert.deepEqual(left, { worktrees: "never made", branch: "", listed: 1 });
	});

	test("a normal map in the PR branch still works: the job runs in its worktree with both maps", async () => {
		const { job, engine, left } = await startFix('tier2:\n  - "pr/**"\n');
		assert.equal(job.status, "awaiting_plan_approval", job.note);
		assert.deepEqual(job.riskMap, { globs: ["web/**", "pr/**"] });
		assert.ok(engine.calls[0].tier2Globs?.includes("pr/**"));
		assert.equal(left.worktrees.length, 1);
		assert.equal(left.branch, job.branch);
	});

	test("a map that only goes over the limits after the add (the worktree setup changed it): crew removes its worktree and branch", async () => {
		const { repo } = prRepo(many(101));
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ worktreeSetup: ["git", "mv", "-f", "big.yml", "risk-map.yml"] }));
		const h = home();
		const saved = process.env.CREW_HOME;
		process.env.CREW_HOME = h;
		try {
			const crew = new Crew(new Store(h), new ScriptEngine({ planner: ["PLAN"] }), new GitActions(), () => DEFAULTS, undefined, new FakeDocker());
			const job = await crew.start("t", repo, { worktree: true });
			assert.equal(job.status, "cancelled");
			assert.match(job.note ?? "", /the base branch's risk-map\.yml, .*105 Tier 2 globs together/);
			assert.deepEqual(readdirSync(join(h, "worktrees")), [], "the worktree crew made is gone");
			assert.equal(git(repo, "branch", "--list", "--format=%(refname:short)", job.branch), "", "and its branch");
			assert.ok(existsSync(join(repo, "big.yml")), "the main checkout is untouched");
		} finally {
			process.env.CREW_HOME = saved;
		}
	});
});
