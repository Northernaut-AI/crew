// ADR 0034: an answer does what it says. Skip mode asks no one about a command, a yes at a Tier 2 stop lets the job go on, Skip Tier 2
// rules frees the built-in list and your paths but never secrets or the gate's own files, an issue you wrote is your own job, and
// crew's own commit subject is never cut mid-word.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { gateTier2Globs, jobTier2Exclude, jobTier2Sources } from "../src/ci-checks.ts";
import { prTitle } from "../src/flow-steps.ts";
import { localPlanStop } from "../src/flow-stops.ts";
import { fromOthersIssue } from "../src/store.ts";
import { freedPaths, planPaths, planSize, tier2Split } from "../src/tier2-lift.ts";
import type { Job } from "../src/types.ts";
import { PLAN6 } from "./fake-crew.ts";
import { makeJob } from "./fake-job.ts";
import { tempDir } from "./helpers/temp.ts";

const JEV = (command: string) => ({ command, reason: "Jev: possibly destructive (32%)", jev: 0.32 });
const job = (o: Partial<Job> = {}): Job => ({ id: "j1", task: "t", repo: tempDir("crew-0034-repo-"), branch: "b", status: "planning", round: 1, steps: [], events: [], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", riskMap: {}, ...o });
const homeWith = (settings: object) => {
	const home = tempDir("crew-0034-");
	writeFileSync(join(home, "settings.json"), JSON.stringify(settings));
	return home;
};

describe("skip mode asks no one about a command (ADR 0034)", () => {
	test("both approvals skipped: a command the judge did not allow is refused, logged, and the job goes on", async () => {
		const m = makeJob({ rounds: [{ edit: true, asks: [JEV("npm ci --include=dev 2>&1 | tail -3")] }], settings: { autoAnswer: false }, start: { skipPlanApproval: true, skipPushApproval: true } });
		const done = await m.run();
		assert.equal(done.status, "done", done.note ?? "(none)");
		assert.equal(done.pendingCommands, undefined);
		assert.deepEqual(done.deniedCommands, ["npm ci --include=dev 2>&1 | tail -3"]);
		assert.match(done.answers?.find((a) => a.cause === "deny")?.text ?? "", /refused, no person asked \(both approvals are skipped\)/);
	});

	test("a reviewer's refused command in skip mode: refused, and its verdict stands", async () => {
		const ask = { text: "Verdict: APPROVE", cost: 0.1, asks: [JEV("npm ci")] };
		const m = makeJob({ rounds: [{ edit: true }], replies: { reviewer: [() => ask] }, settings: { autoAnswer: false }, start: { skipPlanApproval: true, skipPushApproval: true } });
		const done = await m.run();
		assert.equal(done.status, "done", done.note ?? "(none)");
		assert.deepEqual(done.deniedCommands, ["npm ci"]);
	});

	test("a worker round with no commit: one more round, then a stop that says why, not a question", async () => {
		const m = makeJob({ rounds: [{ asks: [JEV("npm ci")] }, { asks: [JEV("npm i")] }], settings: { autoAnswer: true }, start: { skipPlanApproval: true, skipPushApproval: true } });
		const stopped = await m.run();
		assert.equal(stopped.status, "needs_human");
		assert.equal(stopped.pendingCommands, undefined);
		assert.match(stopped.note ?? "", /crew refused `npm ci`, `npm i` with no one asked, because both approvals are skipped: approve to allow them for one more worker round, or reject/);
		assert.equal(m.workers().length, 2);
	});

	test("a yes at that stop allows what crew refused, for the next worker round only (a job that needs a deletion no one may run)", async () => {
		const m = makeJob({ rounds: [{ asks: [JEV("rm scratch.mjs")] }, { asks: [JEV("rm scratch.mjs")] }, { edit: true }, { text: "later round" }], settings: { autoAnswer: true }, start: { skipPlanApproval: true, skipPushApproval: true } });
		const stopped = await m.run();
		assert.equal(stopped.status, "needs_human");
		assert.deepEqual(stopped.deniedCommands, ["rm scratch.mjs"]);
		const after = await m.crew.approve(stopped.id);
		assert.deepEqual(m.workers()[2].grantedCommands, ["rm scratch.mjs"], "the next worker round may run it");
		assert.equal(m.workers()[2].prompt.includes("A person allowed these exact commands"), true, "and its prompt says so, not that it is denied");
		assert.deepEqual(after.deniedCommands, [], "no longer denied");
		assert.equal(after.answers?.find((a) => a.cause === "deny")?.result, "failed", "that answer did not hold");
		assert.deepEqual(m.store.load(stopped.id).precedents?.granted ?? [], [], "your yes at a stop that names no question is no precedent for later jobs");
		assert.equal(m.workers().length, 3);
	});

	test("a yes at a stop with no crew deny changes no grant", async () => {
		const m = makeJob({ rounds: [{ text: "nothing to do" }, { text: "nothing to do" }, { edit: true }], settings: { autoAnswer: true }, start: { skipPlanApproval: true, skipPushApproval: true } });
		const stopped = await m.run();
		assert.equal(stopped.status, "needs_human");
		await m.crew.approve(stopped.id);
		assert.equal(m.workers()[2].grantedCommands, undefined);
	});

	test("headless: a worker that keeps making no commit at the same head stops for a person after 3 rounds, not at the cost cap (ADR 0043)", async () => {
		const idle = Array.from({ length: 10 }, () => ({ text: "I need the carrier's figures: Task: not done" }));
		const m = makeJob({ rounds: [...idle, { edit: true }], settings: { headless: true }, start: { skipPlanApproval: true, skipPushApproval: true } });
		const stopped = await m.run();
		assert.equal(stopped.status, "needs_human");
		assert.equal(m.workers().length, 3);
	});
	test("one approval asked: a command still comes to you", async () => {
		const m = makeJob({ rounds: [{ edit: true, asks: [JEV("npm ci")] }], settings: { autoAnswer: false }, start: { skipPlanApproval: true } });
		const parked = await m.run();
		assert.equal(parked.status, "needs_human");
		assert.deepEqual(parked.pendingCommands?.map((p) => p.command), ["npm ci"]);
	});
});

describe("Tier 2: a yes frees what crew can free; Skip Tier 2 rules (ADR 0034)", () => {
	const sources = (o: Partial<Job>, settings: object = {}) => jobTier2Sources(job(o), homeWith(settings));

	test("the built-in list and your paths can be freed; Always and a repo's risk-map.yml cannot", () => {
		const all = sources({}, { tier2Paths: ["src/engines/**"] });
		const split = tier2Split(["src/auth/a.ts", "src/engines/x.ts", ".pi/settings.json", "src/plain.ts"], all);
		assert.deepEqual(split, { free: ["src/auth/a.ts", "src/engines/x.ts"], kept: [".pi/settings.json"] });
		const mapped = jobTier2Sources(job({ riskMap: { globs: ["secret/**"] } }), homeWith({}));
		assert.deepEqual(tier2Split(["secret/a.ts"], mapped), { free: [], kept: ["secret/a.ts"] });
	});

	test("a freed glob leaves crew's checks and reaches the gate as an exclude, for that job only", () => {
		const home = homeWith({ tier2Paths: ["src/engines/**"] });
		const freed = job({ tier2Lifted: ["**/auth/**", "src/engines/**"] });
		assert.ok(!jobTier2Sources(freed, home).some((s) => s.glob === "**/auth/**" || s.glob === "src/engines/**"));
		assert.ok(jobTier2Exclude(freed, home).includes("**/auth/**"));
		assert.ok(!gateTier2Globs(freed, home).includes("src/engines/**"));
		assert.ok(gateTier2Globs(job(), home).includes("src/engines/**"), "another job still has it");
		assert.deepEqual(freedPaths(["src/auth/a.ts", "risk-map.yml"], freed, home), ["src/auth/a.ts"]);
	});

	test("Skip Tier 2 rules frees the built-in list and your paths, never secret files or the gate's own", () => {
		const home = homeWith({ tier2Paths: ["src/engines/**"] });
		const left = jobTier2Sources(job({ skipTier2: true }), home).map((s) => s.glob);
		for (const kept of ["risk-map.yml", ".pi/**", "**/product-pack.yml", ".env*", "**/.env*", ".npmrc", "**/.npmrc", ".claude/**"]) assert.ok(left.includes(kept), kept);
		for (const gone of ["package.json", ".github/**", "**/auth/**", "src/engines/**"]) assert.ok(!left.includes(gone), gone);
		assert.ok(jobTier2Exclude(job({ skipTier2: true }), home).includes(".github/**"));
	});

	test("exceptions to Skip Tier 2 rules still ask: kept in crew's checks and the gate's list, and a yes at their stop still frees them", () => {
		const home = homeWith({ skipTier2Except: ["src/payments/stripe.ts", "**/auth/**"] });
		const skip = job({ skipTier2: true });
		const sources = jobTier2Sources(skip, home);
		assert.deepEqual(sources.filter((s) => s.glob === "src/payments/stripe.ts" || s.glob === "**/auth/**").map((s) => [s.glob, s.source]), [["**/auth/**", "defaults"], ["src/payments/stripe.ts", "exception"]]);
		assert.ok(!sources.some((s) => s.glob === "**/payments/**"), "the rest of the built-in list is still freed");
		assert.ok(!jobTier2Exclude(skip, home).includes("**/auth/**"), "the gate keeps a built-in entry you listed");
		assert.ok(gateTier2Globs(skip, home).includes("src/payments/stripe.ts"), "the gate gets your exception");
		assert.deepEqual(tier2Split(["src/payments/stripe.ts", "src/payments/other.ts"], sources), { free: ["src/payments/stripe.ts"], kept: [] }, "asked, and a yes frees it");
		assert.ok(!jobTier2Sources(job(), home).some((s) => s.source === "exception"), "a job that does not skip has no exceptions: the whole list applies");
		assert.ok(!jobTier2Sources(job({ skipTier2: true, tier2Lifted: ["src/payments/stripe.ts"] }), home).some((s) => s.glob === "src/payments/stripe.ts"));
	});

	test("Skip Tier 2 rules is read at the start of your own jobs only", async () => {
		const own = makeJob({ rounds: [{ edit: true }], settings: { skipTier2: true } });
		assert.equal((await own.run()).skipTier2, true);
		const issue = makeJob({ rounds: [{ edit: true }], settings: { skipTier2: true }, start: { autoApprove: true, issue: 7 } });
		assert.equal((await issue.run()).skipTier2, undefined, "an issue someone else wrote");
		const mine = makeJob({ rounds: [{ edit: true }], settings: { skipTier2: true }, start: { autoApprove: true, issue: 7, issueByOwner: true } });
		const started = await mine.run();
		assert.deepEqual([started.skipTier2, started.issueByOwner], [true, true]);
	});

	test("the plan stop says what a yes does; a Tier cell of 2 with no Tier 2 file stops no job that skips the plan", () => {
		const home = homeWith({});
		const auth = PLAN6.replace("| fix | src/a.ts |", "| fix | src/auth/a.ts, .pi/x.json |");
		assert.deepEqual(planPaths(auth), ["tests/a.test.ts", "src/auth/a.ts", ".pi/x.json"]);
		const note = localPlanStop(job(), auth, home)?.note ?? "";
		assert.match(note, /plan touches Tier 2 file \(src\/auth\/a\.ts\): approve to let crew change it in this job, or reject/);
		assert.match(note, /plan touches file only a person may change \(\.pi\/x\.json: the permission gate or the repo's risk-map\.yml keeps it\): make that change yourself, then approve; or reject/);
		const guess = PLAN6.replace("| a passes | 1 |", "| a passes | 2 |");
		assert.equal(localPlanStop(job({ skipPlanApproval: true }), guess, home), undefined);
		assert.match(localPlanStop(job(), guess, home)?.note ?? "", /the plan marks Tier 2 \(step 2 \(tier 2\)\), but no Tier 2 path matches its files/);
	});
});

describe("your own issue, and crew's commit subject (ADR 0034)", () => {
	test("an issue you wrote is your own job, as one crew opened for your task", () => {
		assert.equal(fromOthersIssue({ issue: 3 }), true);
		assert.equal(fromOthersIssue({ issue: 3, issueByOwner: true }), false);
		assert.equal(fromOthersIssue({ issue: 3, issueOpened: true }), false);
	});

	test("the subject is the task's first line, cut at a word with ... when long", () => {
		const long = job({ task: "#320 Claude Code step fails when an Edit on a Tier 2 file fails Claude Code's own input check (String to replace not found)\n\nbody" });
		assert.equal(prTitle(long), "crew: #320 Claude Code step fails when an Edit on a Tier 2 file...");
		assert.equal(prTitle(job({ task: "Add a line\nmore" })), "crew: Add a line");
	});
});

describe("the size of a plan (#413)", () => {
	const rows = (files: string[]) => files.map((f, i) => `| ${i + 1} | s | ${f} | t | 1 | d |`).join("\n");
	test("distinct paths across rows, a deleted path counts, Tier 2 paths are counted by glob", () => {
		const plan = rows(["a.ts, b.ts", "a.ts", "old.ts (deleted)", "package.json"]);
		assert.deepEqual(planSize(plan, ["package.json"]), { files: 4, tier2: 1 });
	});
	test("a plan with no readable row has no size", () => {
		assert.equal(planSize("## Plan\nnothing here", []), undefined);
		assert.equal(planSize("", ["package.json"]), undefined);
	});
});
