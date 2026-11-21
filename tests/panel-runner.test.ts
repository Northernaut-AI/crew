import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { redact } from "../src/ci-pr-body.ts";
import { getJob, piCommand } from "../src/panel/data.ts";
import { buildCommand, JOB_ID, PanelRunner } from "../src/panel/runner.ts";
import { tempDir } from "./helpers/temp.ts";

const ID = "j202611021906ab12";
// The owner's CREW_PI is kept on purpose, so these checks must not see the one on this machine.
delete process.env.CREW_PI;
const repo = process.platform === "win32" ? "C:\\work\\app" : "/work/app";

async function waitFor(fn: () => boolean, ms = 5000) {
	const end = Date.now() + ms;
	while (!fn()) {
		if (Date.now() > end) throw new Error("timeout");
		await new Promise((r) => setTimeout(r, 20));
	}
}

describe("panel runner: argv", () => {
	test("job id pattern", () => {
		assert.match(ID, JOB_ID);
		assert.doesNotMatch("j1; rm -rf /", JOB_ID);
		assert.doesNotMatch("../x", JOB_ID);
	});

	test("#228: Run benchmark replays exactly the jobs its sheet showed, with --yes, and only with the permission gate", () => {
		assert.deepEqual(buildCommand({ action: "bench", profile: "crew", jobs: [ID, "j202611021907cd34"] }).args, ["bench", "--jobs", `${ID},j202611021907cd34`, "--yes"]);
		assert.throws(() => buildCommand({ action: "bench", profile: "crew" }), /jobs must be a list of 1 to 50 job ids/);
		assert.throws(() => buildCommand({ action: "bench", profile: "crew", jobs: [] }), /jobs must be a list/);
		assert.throws(() => buildCommand({ action: "bench", profile: "crew", jobs: ["j1,--last"] }), /invalid job id/);
		assert.throws(() => buildCommand({ action: "bench", profile: "crew-plain", jobs: [ID] }), /needs the permission gate/);
		assert.throws(() => buildCommand({ action: "resume", profile: "crew", jobId: ID, jobs: [ID] }), /jobs is only allowed for bench/);
	});

	test("allowed actions map to argv, no shell", () => {
		assert.deepEqual(buildCommand({ action: "approve", profile: "crew", jobId: ID }).args, ["approve", ID]);
		assert.deepEqual(buildCommand({ action: "approve", profile: "crew", jobId: ID, post: true }).args, ["approve", ID, "--post"], "Accept proposal (#137)");
		assert.throws(() => buildCommand({ action: "reject", profile: "crew", jobId: ID, post: true }), /post is only allowed for approve/);
		assert.throws(() => buildCommand({ action: "approve", profile: "crew", jobId: ID, post: "yes" as never }), /post must be true or false/);
		assert.deepEqual(buildCommand({ action: "resume", profile: "crew", jobId: ID }).args, ["resume", ID]);
		assert.deepEqual(buildCommand({ action: "reject", profile: "crew", jobId: ID, reason: "not needed" }).args, ["reject", ID, "--", "not needed"]); // `--`: a reason is never read as a flag (#101)
		assert.deepEqual(buildCommand({ action: "reject", profile: "crew", jobId: ID }).args, ["reject", ID]);
		assert.deepEqual(buildCommand({ action: "delete", profile: "crew", jobId: ID }).args, ["delete", ID]);
		assert.deepEqual(buildCommand({ action: "log", profile: "crew", jobId: ID, role: "worker" }).args, ["log", ID, "worker"]);
		assert.deepEqual(buildCommand({ action: "run", profile: "crew", task: "Add a README", repo }).args, ["run", "Add a README", "--repo", repo]);
		assert.deepEqual(buildCommand({ action: "board", profile: "crew", repo, max: 3, dryRun: true }).args, ["board", "--repo", repo, "--max", "3", "--dry-run"]);
		assert.deepEqual(buildCommand({ action: "board", profile: "crew", repo }).args, ["board", "--repo", repo, "--max", "2"]);
		assert.deepEqual(buildCommand({ action: "improve", profile: "crew", jobId: ID }).args, ["improve", ID]);
	});

	test("approve passes a checked PR base", () => {
		assert.deepEqual(buildCommand({ action: "approve", profile: "crew", jobId: ID, base: "release/1.2" }).args, ["approve", ID, "--base", "release/1.2"]);
		for (const base of ["--force", "a b", "x;rm -rf /", "a..b", "$(id)", "", "  ", "*", 5]) {
			assert.throws(() => buildCommand({ action: "approve", profile: "crew", jobId: ID, base } as never), /base/, `base ${base}`);
		}
	});

	test("profile sets CREW_PI; crew-plain is the plain pi", () => {
		assert.equal(buildCommand({ action: "approve", profile: "crew", jobId: ID }).env.CREW_PI, piCommand("pi"));
		assert.equal(buildCommand({ action: "approve", profile: "crew-plain", jobId: ID }).env.CREW_PI, piCommand("pi"));
	});

	test("run with ci adds --ci right after run", () => {
		assert.deepEqual(buildCommand({ action: "run", profile: "crew", task: "Add a README", repo, ci: true }).args, ["run", "--ci", "Add a README", "--repo", repo]);
		assert.deepEqual(buildCommand({ action: "run", profile: "crew", task: "Add a README", repo, ci: false }).args, ["run", "Add a README", "--repo", repo]);
		assert.deepEqual(buildCommand({ action: "run", profile: "crew", task: "Add a README", repo }).args, ["run", "Add a README", "--repo", repo]);
		assert.equal(buildCommand({ action: "run", profile: "crew-plain", task: "x", repo, ci: true }).env.CREW_PI, piCommand("pi"));
	});

	test("ci must be a boolean and only works on run", () => {
		for (const ci of ["yes", 1, "true", null, {}]) {
			assert.throws(() => buildCommand({ action: "run", profile: "crew", task: "x", repo, ci } as never), /ci/, `ci ${String(ci)}`);
		}
		assert.throws(() => buildCommand({ action: "approve", profile: "crew", jobId: ID, ci: true } as never), /ci/);
		assert.throws(() => buildCommand({ action: "board", profile: "crew", repo, ci: true } as never), /ci/);
	});

	test("bad input is refused", () => {
		const bad = (r: Record<string, unknown>) => assert.throws(() => buildCommand({ profile: "crew", ...r } as never));
		bad({ action: "approve", jobId: "j1; rm -rf /" });
		bad({ action: "approve" });
		bad({ action: "shell", jobId: ID });
		bad({ action: "approve", jobId: ID, profile: "root" });
		bad({ action: "log", jobId: ID, role: "--pi" });
		bad({ action: "run", task: "--ci", repo });
		bad({ action: "run", task: "", repo });
		bad({ action: "run", task: "x", repo: "relative/path" });
		bad({ action: "run", task: "x", repo: "/a/../etc" });
		bad({ action: "run", task: "x", repo: "--help" });
		bad({ action: "board", repo, max: 9 });
		bad({ action: "board", repo, max: "2; ls" });
		bad({ action: "reject", jobId: ID, reason: "--force" });
		bad({ action: "run", task: "a\0b", repo });
	});
});

describe("panel runner: process", () => {
	function setup() {
		const home = tempDir("panel-run-");
		const cli = join(home, "fake-cli.js");
		writeFileSync(cli, `
			const [, , cmd, ...rest] = process.argv;
			console.log("cmd=" + cmd + " pi=" + process.env.CREW_PI + " home=" + (process.env.CREW_HOME ? "set" : "unset"));
			console.log("token sk-abcdefghijklmnopqrstuvwx and GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789");
			if (cmd === "resume") setTimeout(() => process.exit(0), 600); else process.exit(cmd === "log" ? 3 : 0);
		`);
		mkdirSync(join(home, "jobs"), { recursive: true });
		return { home, runner: new PanelRunner(home, { cli, allowPlain: true }) };
	}

	test("runs the CLI detached, saves output and exit code, redacts secrets", async () => {
		const { home, runner } = setup();
		const rec = runner.start({ action: "approve", profile: "crew", jobId: ID });
		assert.ok(existsSync(join(home, "panel", "runs", `${rec.id}.json`)));
		await waitFor(() => runner.get(rec.id)?.exitCode === 0);
		const log = runner.readLog(rec.id);
		assert.match(log, new RegExp(`cmd=approve pi=${piCommand("pi")} home=set`));
		assert.doesNotMatch(log, /sk-abcdef/);
		assert.doesNotMatch(log, /ghp_abcdef/);
		assert.match(log, /\*\*\*/);
		assert.ok(runner.get(rec.id)?.endedAt);
		assert.equal(JSON.parse(readFileSync(join(home, "panel", "runs", `${rec.id}.json`), "utf8")).exitCode, 0);
	});

	test("a ci run with crew-plain passes --ci and the plain pi", async () => {
		const { home, runner } = setup();
		const rec = runner.start({ action: "run", profile: "crew-plain", task: "x", repo, ci: true });
		assert.deepEqual(rec.argv, ["run", "--ci", "x", "--repo", repo]);
		await waitFor(() => runner.get(rec.id)?.exitCode === 0);
		assert.match(runner.readLog(rec.id), /cmd=run pi=pi/);
		assert.ok(home);
	});

	test("saves a non-zero exit code", async () => {
		const { runner } = setup();
		const rec = runner.start({ action: "log", profile: "crew", jobId: ID });
		await waitFor(() => runner.get(rec.id)?.exitCode === 3);
	});

	test("resume may carry a new cost cap: a number in range, and only on resume", () => {
		assert.deepEqual(buildCommand({ action: "resume", profile: "crew", jobId: ID, costCap: 12.5 }).args, ["resume", ID, "--cost-cap", "12.5"]);
		for (const bad of [0, -1, 51, Number.NaN, Number.POSITIVE_INFINITY, "10", "10; rm -rf /", true]) {
			assert.throws(() => buildCommand({ action: "resume", profile: "crew", jobId: ID, costCap: bad as never }), /costCap/);
		}
		assert.throws(() => buildCommand({ action: "approve", profile: "crew", jobId: ID, costCap: 10 }), /costCap/);
		assert.deepEqual(buildCommand({ action: "resume", profile: "crew", jobId: ID, costCap: "unlimited" }).args, ["resume", ID, "--cost-cap", "unlimited"], "#396");
		for (const bad of ["Unlimited", " unlimited", "unlimited "]) assert.throws(() => buildCommand({ action: "resume", profile: "crew", jobId: ID, costCap: bad as never }), /costCap must be a number above 0 and at most 50, or "unlimited"/, bad);
	});

	test("a board pass is busy for its own folder only (#61)", async () => {
		const { runner } = setup();
		writeFileSync(join(runner.dir, "rboard0000000.json"), JSON.stringify({ id: "rboard0000000", action: "board", profile: "crew", repo, pid: process.pid, startedAt: new Date().toISOString() }));
		assert.throws(() => runner.start({ action: "board", profile: "crew", repo }), /busy/);
		const other = process.platform === "win32" ? "C:\\work\\other" : "/work/other";
		const r = runner.start({ action: "board", profile: "crew", repo: other });
		await waitFor(() => runner.get(r.id)?.exitCode === 0);
	});

	test("an action on a job that a live `crew run` may be driving is refused, and free once that run ends", async () => {
		const { home, runner } = setup();
		writeFileSync(join(home, "jobs", `${ID}.json`), JSON.stringify({ id: ID, task: "t", repo, branch: "b", status: "planning", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: new Date(Date.now() + 1000).toISOString(), updatedAt: "" }));
		const record = (extra: object) => writeFileSync(join(runner.dir, "rlive00000000.json"), JSON.stringify({ id: "rlive00000000", action: "run", profile: "crew", pid: process.pid, startedAt: new Date().toISOString(), ...extra }));
		record({ repo, task: "another task" });
		assert.ok(!getJob(home, ID)?.liveRun, "a live run for another task does not drive this job (#36)");
		record({ repo, task: "t" });
		assert.throws(() => runner.start({ action: "resume", profile: "crew", jobId: ID }), /busy/);
		assert.throws(() => runner.start({ action: "reject", profile: "crew", jobId: ID }), /busy/);
		assert.throws(() => runner.start({ action: "resume", profile: "crew", jobId: ID, costCap: 9 }), /busy/, "no process holds this job's lock: that resume would run it (#113)");
		writeFileSync(join(home, "jobs", `${ID}.lock`), JSON.stringify({ token: "t", pid: process.pid, startedAt: new Date().toISOString() }));
		const cap = runner.start({ action: "resume", profile: "crew", jobId: ID, costCap: 9 }); // a live process holds it: crew only hands the cap over
		assert.deepEqual(cap.argv, ["resume", ID, "--cost-cap", "9", "--cap-only"], "the CLI only saves it, whatever the lock does meanwhile");
		await waitFor(() => runner.get(cap.id)?.exitCode === 0);
		rmSync(join(home, "jobs", `${ID}.lock`));
		record({ repo, task: "t", endedAt: new Date(Date.now() + 60_000).toISOString() });
		const r = runner.start({ action: "resume", profile: "crew", jobId: ID });
		await waitFor(() => runner.get(r.id)?.exitCode === 0);
	});

	test("pickMode: checked, only for run, resume, board and list, never for a CI job (#381)", () => {
		assert.deepEqual(buildCommand({ action: "run", profile: "crew", task: "t", repo, pickMode: "cost" }).args.slice(-2), ["--pick-mode", "cost"]);
		assert.deepEqual(buildCommand({ action: "resume", profile: "crew", jobId: ID, pickMode: "best" }).args, ["resume", ID, "--pick-mode", "best"]);
		assert.deepEqual(buildCommand({ action: "board", profile: "crew", repo, pickMode: "moderate" }).args.slice(-2), ["--pick-mode", "moderate"]);
		assert.deepEqual(buildCommand({ action: "board", profile: "crew", repo, issueNumber: 3, pickMode: "cost" }).args.slice(-2), ["--pick-mode", "cost"]);
		assert.throws(() => buildCommand({ action: "run", profile: "crew", task: "t", repo, ci: true, pickMode: "cost" }), /pickMode is for local jobs: the model picker never runs in a CI job/);
		assert.throws(() => buildCommand({ action: "approve", profile: "crew", jobId: ID, pickMode: "cost" }), /pickMode is only allowed for run, resume, board and list/);
		assert.throws(() => buildCommand({ action: "run", profile: "crew", task: "t", repo, pickMode: "cheap" as never }), /pickMode must be one of cost, moderate, best/);
	});

	test("pickSkips: checked, only for run, board and list, never for a CI job or crew-plain (ADR 0046)", () => {
		assert.deepEqual(buildCommand({ action: "run", profile: "crew", task: "t", repo, pickSkips: true }).args.slice(-1), ["--pick-skips"]);
		assert.deepEqual(buildCommand({ action: "run", profile: "crew", task: "t", repo, pickSkips: false }).args.slice(-1), ["--no-pick-skips"]);
		assert.ok(!buildCommand({ action: "run", profile: "crew", task: "t", repo }).args.join(" ").includes("pick-skips"));
		assert.deepEqual(buildCommand({ action: "board", profile: "crew", repo, pickSkips: true }).args.slice(-1), ["--pick-skips"]);
		assert.throws(() => buildCommand({ action: "run", profile: "crew", task: "t", repo, ci: true, pickSkips: true }), /pickSkips is for local jobs/);
		assert.throws(() => buildCommand({ action: "run", profile: "crew-plain", task: "t", repo, pickSkips: true }), /needs the permission gate/);
		assert.throws(() => buildCommand({ action: "run", profile: "crew", task: "t", repo, pickSkips: "yes" as never }), /pickSkips must be true or false/);
		assert.throws(() => buildCommand({ action: "approve", profile: "crew", jobId: ID, pickSkips: true }), /pickSkips is only allowed for run, board and list/);
		assert.throws(() => buildCommand({ action: "resume", profile: "crew", jobId: ID, pickSkips: true }), /pickSkips is only allowed for run, board and list/);
	});

	test("a resume with pickMode on a waiting job only hands the mode over (#381)", async () => {
		const { home, runner } = setup();
		writeFileSync(join(home, "jobs", `${ID}.json`), JSON.stringify({ id: ID, task: "t", repo, branch: "b", status: "awaiting_plan_approval", round: 1, steps: [], costTotal: 0, costCap: 5, pickMode: "best", createdAt: "", updatedAt: "" }));
		const r = runner.start({ action: "resume", profile: "crew", jobId: ID, pickMode: "cost" });
		assert.deepEqual(r.argv, ["resume", ID, "--pick-mode", "cost", "--cap-only"]);
		await waitFor(() => runner.get(r.id)?.exitCode === 0);
	});

	test("a second action on a busy job is refused", async () => {
		const { runner } = setup();
		const a = runner.start({ action: "resume", profile: "crew", jobId: ID });
		assert.throws(() => runner.start({ action: "approve", profile: "crew", jobId: ID }), /busy/);
		await waitFor(() => runner.get(a.id)?.exitCode === 0);
		const b = runner.start({ action: "approve", profile: "crew", jobId: ID });
		await waitFor(() => runner.get(b.id)?.exitCode === 0);
	});

	test("redact hides tokens, keys and bearer values", () => {
		assert.equal(redact("Authorization: Bearer abc.def-123"), "Authorization: Bearer ***");
		assert.equal(redact("OPENAI_API_KEY=abc123"), "OPENAI_API_KEY=***");
		assert.equal(redact("plain text"), "plain text");
	});

	test("a run whose process died while the panel was down is listed as ended (#50)", () => {
		const { runner } = setup();
		writeFileSync(join(runner.dir, "rdead00000000.json"), JSON.stringify({ id: "rdead00000000", action: "resume", profile: "crew", pid: 2 ** 22 + 12345, startedAt: "2026-11-02T10:00:00Z" }));
		const [rec] = runner.list();
		assert.ok(rec.endedAt, "closed");
		assert.equal(rec.exitCode, null, "its exit code is lost");
		assert.ok(JSON.parse(readFileSync(join(runner.dir, "rdead00000000.json"), "utf8")).endedAt, "and saved");
	});

	test("old finished runs are pruned; a run still going stays; a log is read from its tail (#45)", () => {
		const { runner } = setup();
		const now = Date.parse("2026-11-05T12:00:00Z");
		const put = (id: string, startedAt: string, ended = true) => {
			writeFileSync(join(runner.dir, `${id}.json`), JSON.stringify({ id, action: "log", profile: "crew", pid: process.pid, startedAt, ...(ended ? { endedAt: startedAt, exitCode: 0 } : {}) }));
			writeFileSync(join(runner.dir, `${id}.log`), "x");
		};
		put("rold000000000", "2026-09-01T00:00:00Z");
		put("rlive00000000", "2026-09-01T00:00:00Z", false);
		for (let i = 0; i < 201; i++) put(`rnew${String(i).padStart(9, "0")}`, new Date(now - 1000 * (i + 1)).toISOString());
		runner.prune(now);
		const left = new Set(runner.list().map((r) => r.id));
		assert.equal(left.has("rold000000000"), false, "older than 30 days");
		assert.equal(existsSync(join(runner.dir, "rold000000000.log")), false, "its log too");
		assert.equal(left.has("rlive00000000"), true, "a run still going is never removed");
		assert.equal(left.has("rnew000000000"), true, "the newest stay");
		assert.equal(left.has("rnew000000200"), false, "beyond the newest 200");
		writeFileSync(join(runner.dir, "rtail00000000.log"), `${"a".repeat(500)}END sk-abcdefghijklmnopqrstuvwx`);
		assert.equal(runner.readLog("rtail00000000", 40), `${"a".repeat(33)}END ***`, "the last 40 characters, with secrets hidden");
		writeFileSync(join(runner.dir, "rtail00000001.log"), `token sk-abcdefghijklmnopqrstuvwxyz0123 then ${"b".repeat(10)}`);
		assert.doesNotMatch(runner.readLog("rtail00000001", 30), /mnopqrstuvwxyz/, "a secret cut by the window's start is still hidden");
		put("rbad000000000", "not a date");
		runner.prune(now);
		assert.ok(runner.list().some((r) => r.id === "rbad000000000"), "a date that does not parse is kept");
	});

	test("readLog refuses ids that are not run ids", () => {
		const { runner } = setup();
		assert.throws(() => runner.readLog("../../etc/passwd"));
	});
});

describe("panel board actions", () => {
	test("start one issue: the CLI form, in its own busy slot", () => {
		assert.deepEqual(buildCommand({ action: "board", profile: "crew", repo: "/r", issueNumber: 7 }).args, ["board", "--repo", "/r", "--issue", "7"]);
	});
	test("issueNumber must be a whole number above 0, and only for board without dry run", () => {
		for (const issueNumber of [0, -1, 1.5, "7", "--x"]) assert.throws(() => buildCommand({ action: "board", profile: "crew", repo: "/r", issueNumber } as never), /issueNumber/);
		assert.throws(() => buildCommand({ action: "run", profile: "crew", repo: "/r", task: "t", issueNumber: 7 }), /issueNumber/);
		assert.throws(() => buildCommand({ action: "board", profile: "crew", repo: "/r", issueNumber: 7, dryRun: true }), /dry/i);
	});
	test("an issue needs the permission gate", () => {
		assert.throws(() => buildCommand({ action: "board", profile: "crew-plain", repo: "/r", issueNumber: 7 }), /gate/);
		assert.throws(() => buildCommand({ action: "board", profile: "crew-plain", repo: "/r", issueNumber: 7, skipPlanApproval: true }), /gate/);
	});
	test("one issue takes the Start job switches for its job; Auto-pick never does (#123)", () => {
		const board = (o: object) => buildCommand({ action: "board", profile: "crew", repo: "/r", ...o } as never).args;
		const seen = { 7: "2026-11-06T10:00:00Z" };
		assert.deepEqual(board({ issueNumber: 7, skipPushApproval: true, seen }), ["board", "--repo", "/r", "--issue", "7", "--skip-push-approval", "--seen", "7=2026-11-06T10:00:00Z"]);
		assert.deepEqual(board({ issueNumber: 7, skipPlanApproval: true, skipPushApproval: true, seen }), ["board", "--repo", "/r", "--issue", "7", "--skip-plan-approval", "--skip-push-approval", "--seen", "7=2026-11-06T10:00:00Z"]);
		for (const missing of [{}, { seen: {} }, { seen: { 8: "2026-11-06T10:00:00Z" } }]) {
			assert.throws(() => board({ issueNumber: 7, skipPlanApproval: true, ...missing }), /a skip needs seen for issue 7/, JSON.stringify(missing));
		}
		assert.deepEqual(board({ issueNumber: 7, skipPlanApproval: false, skipPushApproval: false }), ["board", "--repo", "/r", "--issue", "7"], "off sends nothing: a board job asks by default");
		for (const k of ["skipPlanApproval", "skipPushApproval"]) {
			assert.throws(() => board({ max: 2, [k]: true }), new RegExp(`${k} is only allowed for run, and for board with issueNumber`));
			assert.throws(() => board({ issueNumber: 7, [k]: "yes" }), new RegExp(`${k} must be true or false`));
			assert.throws(() => buildCommand({ action: "fix-pr", profile: "crew", repo: "/r", pr: 3, [k]: true } as never), new RegExp(k), "Fix checks and Fix review always ask");
		}
		assert.throws(() => board({ issueNumber: 7, autoApprove: true }), /autoApprove is only allowed for run/);
		assert.deepEqual(board({ issueNumber: 7, skipPlan: true, skipReview: true, seen }), ["board", "--repo", "/r", "--issue", "7", "--skip-plan", "--skip-review", "--seen", "7=2026-11-06T10:00:00Z"], "ADR 0045: a phase skip also works from the text the person read");
		assert.throws(() => board({ issueNumber: 7, skipReview: true }), /a skip needs seen for issue 7/);
		for (const k of ["skipPlan", "skipReview"]) {
			assert.throws(() => board({ max: 2, [k]: true }), new RegExp(`${k} is only allowed for run, and for board with issueNumber`));
			assert.throws(() => board({ issueNumber: 7, [k]: "yes" }), new RegExp(`${k} must be true or false`));
		}
		assert.deepEqual(board({ issueNumber: 7, skipPlanApproval: true, seen: { 7: "2026-11-06T10:00:00Z" } }), ["board", "--repo", "/r", "--issue", "7", "--skip-plan-approval", "--seen", "7=2026-11-06T10:00:00Z"], "the text the person read");
		assert.throws(() => board({ max: 2, seen: { 7: "2026-11-06T10:00:00Z" } }), /seen is only allowed for list, and for board with issueNumber/);
		assert.throws(() => board({ issueNumber: 7, skipPlanApproval: true, seen: { 7: "--x" } }), /seen must map/);
	});
});

describe("panel PR actions", () => {
	const SHA = "abc1234000000000000000000000000000000000";
	test("merge: the CLI form, with the commit the human saw", () => {
		assert.deepEqual(buildCommand({ action: "merge", profile: "crew", repo: "/r", pr: 7, sha: SHA }).args, ["merge", "--repo", "/r", "--pr", "7", "--sha", SHA]);
		assert.deepEqual(buildCommand({ action: "merge", profile: "crew", repo: "/r", pr: 7, sha: SHA, method: "rebase" }).args, ["merge", "--repo", "/r", "--pr", "7", "--sha", SHA, "--method", "rebase"]);
	});
	test("merge refuses a bad number, a bad commit and a method crew does not know", () => {
		for (const pr of [0, 1.5, "7"]) assert.throws(() => buildCommand({ action: "merge", profile: "crew", repo: "/r", pr, sha: SHA } as never), /pr must/);
		for (const sha of ["", "--admin", "xyz", "abc1234", SHA.toUpperCase(), `${SHA}0`, undefined]) assert.throws(() => buildCommand({ action: "merge", profile: "crew", repo: "/r", pr: 7, sha } as never), /sha/);
		assert.throws(() => buildCommand({ action: "merge", profile: "crew", repo: "/r", pr: 7, sha: SHA, method: "--admin" }), /method/);
	});
	test("merge and mark ready refuse crew-plain", () => {
		assert.throws(() => buildCommand({ action: "merge", profile: "crew-plain", repo: "/r", pr: 7, sha: SHA }), /crew-plain|gate/);
		assert.throws(() => buildCommand({ action: "pr-ready", profile: "crew-plain", repo: "/r", pr: 7 }), /crew-plain|gate/);
	});
	test("mark ready: the CLI form", () => {
		assert.deepEqual(buildCommand({ action: "pr-ready", profile: "crew", repo: "/r", pr: 7 }).args, ["pr-ready", "--repo", "/r", "--pr", "7"]);
	});
	test("a local run may start from a chosen branch; base is only for approve and run (#41)", () => {
		assert.deepEqual(buildCommand({ action: "run", profile: "crew", repo: "/r", task: "t", base: "develop" }).args.slice(0, 6), ["run", "t", "--repo", "/r", "--base", "develop"]);
		assert.throws(() => buildCommand({ action: "run", profile: "crew", repo: "/r", task: "t", base: "a b" }), /base is not a valid branch/);
		assert.throws(() => buildCommand({ action: "run", profile: "crew", repo: "/r", task: "t", ci: true, base: "develop" }), /base is for local jobs/);
		assert.throws(() => buildCommand({ action: "board", profile: "crew", repo: "/r", base: "develop" }), /base is only allowed for approve and run/);
	});
	test("fix PR: the CLI form, and it starts an agent so it needs the gate", () => {
		assert.deepEqual(buildCommand({ action: "fix-pr", profile: "crew", repo: "/r", pr: 7 }).args, ["fix-pr", "--repo", "/r", "--pr", "7"]);
		assert.throws(() => buildCommand({ action: "fix-pr", profile: "crew-plain", repo: "/r", pr: 7 }), /gate/);
		for (const pr of [0, -1, 1.5, "7"]) assert.throws(() => buildCommand({ action: "fix-pr", profile: "crew", repo: "/r", pr } as never), /pr must/);
		// The commit on the card: the job starts there, or refuses if the PR moved (#90).
		assert.deepEqual(buildCommand({ action: "fix-pr", profile: "crew", repo: "/r", pr: 7, sha: SHA }).args, ["fix-pr", "--repo", "/r", "--pr", "7", "--sha", SHA]);
		for (const sha of ["abc1234", "--admin", ""]) assert.throws(() => buildCommand({ action: "fix-pr", profile: "crew", repo: "/r", pr: 7, sha }), /sha must/);
		assert.throws(() => buildCommand({ action: "fix-pr", profile: "crew", repo: "/r", pr: 7, method: "squash" }), /method is only/);
	});
	test("fix PR reviews: the --reviews option, a boolean, for fix-pr alone (#132)", () => {
		assert.deepEqual(buildCommand({ action: "fix-pr", profile: "crew", repo: "/r", pr: 7, sha: SHA, reviews: true }).args, ["fix-pr", "--repo", "/r", "--pr", "7", "--reviews", "--sha", SHA]);
		assert.deepEqual(buildCommand({ action: "fix-pr", profile: "crew", repo: "/r", pr: 7, reviews: false }).args, ["fix-pr", "--repo", "/r", "--pr", "7"]);
		for (const reviews of ["true", 1, "--admin"]) assert.throws(() => buildCommand({ action: "fix-pr", profile: "crew", repo: "/r", pr: 7, reviews } as never), /reviews must be true or false/);
		assert.throws(() => buildCommand({ action: "merge", profile: "crew", repo: "/r", pr: 7, sha: SHA, reviews: true }), /reviews is only allowed for fix-pr/);
		assert.throws(() => buildCommand({ action: "fix-pr", profile: "crew-plain", repo: "/r", pr: 7, reviews: true }), /gate/);
	});
	test("those fields belong to those actions", () => {
		assert.throws(() => buildCommand({ action: "board", profile: "crew", repo: "/r", pr: 7 }), /pr is only/);
		assert.throws(() => buildCommand({ action: "pr-ready", profile: "crew", repo: "/r", pr: 7, sha: SHA }), /sha is only/);
	});
});
