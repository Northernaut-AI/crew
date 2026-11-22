import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { AUTO_MERGE_WAIT_MS, catchesUp, catchUpAutoMerges, driveAutoMerge, type MergeDeps, mergeAfterApprove, mergesItself, pollMs, watchAutoMerges } from "../src/auto-merge.ts";
import { deleteJob } from "../src/cli.ts";
import { callsFile } from "../src/calls.ts";
import { listPrecedents, precedentsFor, recordDecisions, recordOutcome } from "../src/decisions.ts";
import { Crew } from "../src/flow.ts";
import { type RequiredCheck, requiredChecks } from "../src/merge-gh.ts";
import { ciGlobsAt, localRefs, MAX_CI_LINES, MAX_CI_REFS } from "../src/ci-refs.ts";
import { defaultBranch } from "../src/list-pr.ts";
import { type GhExec, jsonValue, oneLine } from "../src/pr.ts";
import { autoMergeFor, checkSettings, updateSettings } from "../src/settings.ts";
import { Store } from "../src/store.ts";
import { fixtureEnv } from "./fake-job.ts";
import { revertTree } from "../src/revert-net.ts";
import { gitTooOld } from "../src/git-base.ts";
import { jobMetrics, totals, totalsLines } from "../src/metrics.ts";
import type { Actions, Job } from "../src/types.ts";
import { readFileSync } from "node:fs";
import { tempDir } from "./helpers/temp.ts";
import { autoMergeHtml } from "../src/panel/ui/merge.js";

/** #116 and #189 (ADR 0024): crew merges its own PR behind green required checks, and opens a revert PR when its merge turns the base red. */
/** Pi's settings with the gate package, so crew has its proof of the gate (`gateProven`); one test takes it away. */
const gatePi = tempDir("crew-automerge-pi-");
writeFileSync(join(gatePi, "settings.json"), JSON.stringify({ packages: ["git:github.com/Northernaut-AI/northernaut-pi"] }));
mkdirSync(join(gatePi, "git/github.com/Northernaut-AI/northernaut-pi/extensions"), { recursive: true });
writeFileSync(join(gatePi, "git/github.com/Northernaut-AI/northernaut-pi/extensions/permission-gate.ts"), ""); // installed: the proof needs the file (fix round 4)
process.env.PI_CODING_AGENT_DIR = gatePi;
delete process.env.CREW_PI;
const HEAD = "a".repeat(40);
const MERGE = "c".repeat(40);
const PARENT = "b".repeat(40);
const GH_NOTICE = "\n\nA new release of gh is available: 2.102.0 → 2.103.0\nhttps://github.com/cli/cli/releases/tag/v2.103.0\n\n";
type Run = { id: number; name: string; status: string; conclusion: string | null; details_url?: string };
const run = (name: string, conclusion: string | null, id = 1): Run => ({ id, name, status: conclusion ? "completed" : "in_progress", conclusion });

interface Gh {
	pr: { state: "OPEN" | "MERGED" | "CLOSED"; head: string; base: string; isDraft: boolean; mergeable: string; mergeStateStatus: string; reviewDecision: string; rollup: object[]; labels?: { name: string }[] };
	required: RequiredCheck[] | "none" | "nochecks";
	reviews: { id: number; state: string; user: string }[];
	/** GitHub takes a re-run request (else it refuses it); the re-runs asked for. */
	rerunOk?: boolean;
	/**
	 * What the no-CI reads find (REST): active workflows, check suites on the head, check runs and statuses on the base's commits; `fail`:
	 * a read fails; `blank`: gh prints nothing; `pages`: the workflow pages as crew's jq prints them; `commits`: the base's commit list.
	 */
	ci: { workflows: number; suites: number; baseRuns: number; baseStatuses: number; fail?: boolean; blank?: boolean; pages?: string; commits?: string };
	/** The PR's file count as GitHub gives it (gh pr view); null: none. Default: the length of `files`. */
	changedFiles?: number | null;
	/** The merge commit's parent is on the base branch (REST compare). */
	parentOnBase?: boolean;
	/** The files at the PR's head, path to text (GitHub's tree and blobs); `tree: "truncated"` or `"fails"`: GitHub cuts it short or fails. */
	tree: Record<string, string> | "truncated" | "fails";
	/** A blob read fails. */
	blobFails?: boolean;
	/** The PR's files, as GitHub lists them. */
	files: { filename: string; status: string; deletions: number }[];
	reruns: string[];
	mergeFails?: string;
	threads: number;
	/** gh prints a notice on stderr, which the real exec joins after stdout (fix round 3). */
	notice?: boolean;
	runs: Record<string, Run[]>;
	parents: string[];
	calls: string[][];
}

/** gh and git for one repo, in memory. Each list is what GitHub says now; tests change it between looks. */
function fakeGh(over: Partial<Gh> = {}): { gh: Gh; exec: GhExec } {
	const gh: Gh = {
		pr: { state: "OPEN", head: HEAD, base: "main", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "", rollup: [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }] },
		required: [{ name: "ci", bucket: "pass" }], reviews: [], reruns: [], ci: { workflows: 1, suites: 1, baseRuns: 1, baseStatuses: 0 }, tree: { ".github/workflows/ci.yml": "jobs:\n  t:\n    steps:\n      - uses: actions/checkout@v4\n", "src/a.ts": "" }, files: [{ filename: "src/a.ts", status: "modified", deletions: 0 }], threads: 0, runs: { [PARENT]: [run("ci", "success")], [MERGE]: [run("ci", "success", 2)] }, parents: [PARENT], calls: [], ...over,
	};
	const ok = (out: string) => ({ code: 0, out });
	const answer: GhExec = async (cmd, args) => {
		gh.calls.push([cmd, ...args]);
		if (cmd === "git") return ok("https://github.com/o/r.git\n");
		const [a, b] = args;
		if (a === "pr" && b === "view" && args.includes("state,mergeCommit")) return ok(gh.pr.state === "MERGED" ? `${MERGE}\n` : "");
		if (a === "pr" && b === "view") {
			const p = gh.pr;
			return ok(JSON.stringify({ number: 7, title: "t", author: { login: "me" }, state: p.state, headRefOid: p.head, baseRefName: p.base, headRefName: "crew/x", isDraft: p.isDraft, mergeable: p.mergeable, mergeStateStatus: p.mergeStateStatus, reviewDecision: p.reviewDecision, isCrossRepository: false, url: "https://github.com/o/r/pull/7", statusCheckRollup: p.rollup, labels: p.labels ?? [], ...(gh.changedFiles === null ? {} : { changedFiles: gh.changedFiles ?? gh.files.length }) }));
		}
		if (a === "repo" && b === "view" && args.includes("defaultBranchRef")) return ok("main\n");
		if (a === "repo" && b === "view") return ok(JSON.stringify({ squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: false, viewerPermission: "WRITE" }));
		if (a === "pr" && b === "checks") {
			if (gh.required === "none") return { code: 1, out: "no required checks reported on the 'main' branch\n" };
			if (gh.required === "nochecks") return { code: 1, out: "no checks reported on the 'crew/x' branch\n" };
			// gh 2.102 (the owner's PC): exit 1 with the array when a check failed, 8 while one is pending
			const code = gh.required.some((c) => c.bucket === "fail" || c.bucket === "cancel") ? 1 : gh.required.some((c) => c.bucket === "pending") ? 8 : 0;
			return { code, out: `${JSON.stringify(gh.required)}\n` };
		}
		if (a === "pr" && b === "ready") return (gh.pr.isDraft = false), ok("");
		if (a === "pr" && b === "merge") return gh.mergeFails ? { code: 1, out: gh.mergeFails } : ((gh.pr.state = "MERGED"), ok(""));
		if (a === "api" && b === "graphql") return ok("1\n".repeat(gh.threads));
		if (a === "api" && b === "-X") return gh.rerunOk ? (gh.reruns.push(args[3]), ok("")) : { code: 1, out: "HTTP 403: cannot re-run" };
		if (a === "api" && /git\/trees\//.test(b)) {
			if (gh.tree === "fails") return { code: 1, out: "HTTP 502" };
			const tree = gh.tree;
			return ok(tree === "truncated" ? "true\n" : ["false", ...Object.keys(tree).map((path, i) => JSON.stringify({ path, sha: `blob${i}` }))].join("\n"));
		}
		if (a === "api" && /git\/blobs\/blob\d+$/.test(b)) {
			const tree = gh.tree as Record<string, string>;
			return gh.blobFails ? { code: 1, out: "HTTP 404" } : ok(Object.values(tree)[Number(/blob(\d+)$/.exec(b)![1])]);
		}
		if (a === "api" && /pulls\/7\/files/.test(b)) return ok(gh.files.map((x) => JSON.stringify(x)).join("\n"));
		if (a === "api" && /pulls\/7\/reviews$/.test(b)) return ok(gh.reviews.map((r) => JSON.stringify(r)).join("\n"));
		if (a === "api" && /actions\/workflows|check-suites|commits\?sha=|\/status$|check-runs\?per_page=1$/.test(b)) {
			if (gh.ci.fail) return { code: 1, out: "HTTP 502" };
			if (gh.ci.blank) return ok("");
			if (/actions\/workflows/.test(b)) return ok(gh.ci.pages ?? `${gh.ci.workflows} ${gh.ci.workflows} ${gh.ci.workflows}\n`);
			if (/check-suites/.test(b)) return ok(`${gh.ci.suites}\n`);
			if (/commits\?sha=/.test(b)) return ok(gh.ci.commits ?? `${PARENT}\n${"9".repeat(40)}\n`);
			return ok(`${/\/status$/.test(b) ? gh.ci.baseStatuses : gh.ci.baseRuns}\n`);
		}
		if (a === "api" && /commits\/[0-9a-f]+\/check-runs/.test(b)) return ok((gh.runs[/commits\/([0-9a-f]+)\//.exec(b)![1]] ?? []).map((r) => JSON.stringify(r)).join("\n"));
		if (a === "api" && /commits\/[0-9a-f]+$/.test(b)) return ok(gh.parents.join("\n"));
		if (a === "api" && /compare\//.test(b)) return ok(`${gh.parentOnBase === false ? "diverged" : "behind"}\n`);
		throw new Error(`fake gh: ${args.join(" ")}`);
	};
	const exec: GhExec = async (cmd, args, o) => {
		const r = await answer(cmd, args, o);
		return cmd === "gh" && gh.notice ? { ...r, out: `${r.out}${GH_NOTICE}` } : r;
	};
	return { gh, exec };
}

interface Setup {
	settings?: object;
	job?: Partial<Job>;
	gh?: Partial<Gh>;
	/** What changes in GitHub at each look (by its number from 0). */
	onLook?: (n: number, gh: Gh) => void;
	/** A real checkout, for the revert. */
	repo?: string;
}

function setup(o: Setup = {}) {
	const home = tempDir("crew-automerge-");
	writeFileSync(join(home, "settings.json"), JSON.stringify(o.settings ?? { autoMerge: true }));
	const store = new Store(home);
	const repo = o.repo ?? join(home, "repo");
	const job: Job = { id: "j202611080000am01", task: "fix the page", repo, branch: "crew/x", status: "done", round: 1, steps: [], costTotal: 1, costCap: 5, createdAt: "", updatedAt: "", verdict: "APPROVE", reviewedSha: HEAD, pushedSha: HEAD, prUrl: "https://github.com/o/r/pull/7", autoPushed: true, skipPlanApproval: true, skipPushApproval: true, ...o.job };
	store.save(job);
	const { gh, exec } = fakeGh(o.gh);
	const clock = { t: Date.parse("2026-11-08T10:00:00Z"), looks: 0 };
	const pushes: { branch: string; sha: string }[] = [];
	const prs: { title: string; body: string; base?: string; draft?: boolean }[] = [];
	const actions = {
		push: async (_r: string, branch: string, sha: string) => void pushes.push({ branch, sha }),
		createPr: async (_r: string, _b: string, title: string, body: string, base?: string, draft?: boolean) => (prs.push({ title, body, base, draft }), "https://github.com/o/r/pull/8"),
	} as Pick<Actions, "push" | "createPr">;
	const d: MergeDeps = { store, home, exec, cwd: home, actions, now: () => clock.t, sleep: async (ms) => void (clock.t += ms) };
	const counting: GhExec = async (cmd, args, opts) => {
		if (cmd === "gh" && args[0] === "pr" && args[1] === "view" && !args.includes("state,mergeCommit") && !args.includes("number,title,author,isDraft,mergeable,mergeStateStatus,reviewDecision,headRefName,headRefOid,baseRefName,isCrossRepository,url,statusCheckRollup")) o.onLook?.(clock.looks++, gh);
		return exec(cmd, args, opts);
	};
	d.exec = counting;
	const merges = () => gh.calls.filter((c) => c[1] === "pr" && c[2] === "merge");
	const calls = () => { try { return readFileSync(callsFile(home), "utf8"); } catch { return ""; } };
	return { home, store, job, gh, d, clock, pushes, prs, merges, calls };
}

describe("auto merge (#116)", () => {
	test("merges with green required checks, squash and --match-head-commit, then watches the base and ends green", async () => {
		const s = setup();
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.deepEqual(s.merges(), [["gh", "pr", "merge", "7", "-R", "o/r", "--squash", "--match-head-commit", HEAD, "--delete-branch"]]);
		assert.equal(job.status, "done");
		assert.equal(job.autoMerge?.phase, "end");
		assert.equal(job.autoMerge?.merged?.sha, MERGE);
		assert.deepEqual(job.autoMerge?.merged?.green, ["ci"]);
		assert.match(job.autoMerge?.result ?? "", /crew merged PR #7 \(squash, aaaaaaa\); main stayed green after crew's merge \(ccccccc\)/);
		assert.match(s.calls(), /"kind":"merge","text":"crew merged PR #7 \(squash, aaaaaaa\)"/, "in the summary (#182)");
		assert.ok(!s.gh.calls.some((c) => c.includes("--admin") || c.includes("--auto")), "never --admin or --auto");
	});

	test("waits for pending required checks with a backoff, then merges", async () => {
		const s = setup({ gh: { required: [{ name: "ci", bucket: "pending" }] }, onLook: (n, gh) => n === 2 && (gh.required = [{ name: "ci", bucket: "pass" }]) });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(s.merges().length, 1);
		assert.equal(job.autoMerge?.phase, "end");
		assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(pollMs), [15_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
	});

	// Owner's ruling (fix round 1): these are re-checked at every look until the deadline; the PR then stays open, in the summary.
	const waits: [string, Setup, RegExp][] = [
		["a required check failed", { gh: { required: [{ name: "ci", bucket: "fail" }] } }, /required checks failed: ci/],
		["every required check skipped", { gh: { required: [{ name: "ci", bucket: "skipping" }] } }, /every required check was skipped/],
		["another check failed", { gh: { pr: { ...fakeGh().gh.pr, rollup: [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }, { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE" }] } } }, /checks failed: lint/],
		["changes requested", { gh: { pr: { ...fakeGh().gh.pr, reviewDecision: "CHANGES_REQUESTED" } } }, /a reviewer asks for changes/],
		["a change request from a reviewer with no write access", { gh: { reviews: [{ id: 1, state: "CHANGES_REQUESTED", user: "outsider" }] } }, /a reviewer asks for changes/],
		["an unresolved review thread", { gh: { threads: 2 } }, /2 review threads are not resolved/],
		["the PR is not mergeable", { gh: { pr: { ...fakeGh().gh.pr, mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" } } }, /the PR conflicts with main/],
		["the PR moved to another base", { gh: { pr: { ...fakeGh().gh.pr, base: "dev" } } }, /goes into dev, not main where crew opened it/],
		["the PR is a draft", { gh: { pr: { ...fakeGh().gh.pr, isDraft: true } } }, /the PR is a draft/],
		["a person put crew:hold on it", { gh: { pr: { ...fakeGh().gh.pr, labels: [{ name: "crew:hold" }] } } }, /a person put the crew:hold label on it/],
		["required checks still run", { gh: { required: [{ name: "ci", bucket: "pending" }] } }, /required checks still run/],
		["GitHub refuses the merge", { gh: { mergeFails: "Pull request is not mergeable" } }, /gh pr merge failed: Pull request is not mergeable/],
	];
	for (const [what, o, note] of waits) {
		test(`does not merge, records why and waits to the deadline: ${what}`, async () => {
			const s = setup(o);
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.equal(s.gh.calls.filter((c) => c[1] === "pr" && c[2] === "merge" && !o.gh?.mergeFails).length, 0, "no merge");
			assert.equal(job.autoMerge?.phase, "end");
			assert.match(job.autoMerge?.result ?? "", /^crew left PR #7 open: 30 minutes passed \(last look: /);
			assert.match(job.autoMerge?.result ?? "", note);
			assert.match(s.calls(), /"kind":"merge","text":"crew left PR #7 open/, "the summary says why");
			assert.equal(job.status, "done", "no person call: the PR stays open, the job done");
		});
	}

	// For good, at once: a person closed it, someone merged it, someone added commits, it changes CI, or the person turned it off.
	const forGood: [string, Setup, RegExp][] = [
		["it changes a workflow", { gh: { files: [{ filename: ".github/workflows/ci.yml", status: "modified", deletions: 1 }] } }, /it changes CI \(\.github\/workflows\/ci\.yml\), so its own checks cannot be trusted/],
		["it changes a composite action", { gh: { files: [{ filename: ".github/actions/setup/action.yml", status: "added", deletions: 0 }] } }, /changes CI/],
		["it changes GitLab CI", { gh: { files: [{ filename: ".gitlab-ci.yml", status: "modified", deletions: 0 }] } }, /changes CI/],
		["it changes a Jenkinsfile", { gh: { files: [{ filename: "build/Jenkinsfile", status: "modified", deletions: 0 }] } }, /changes CI/],
		["someone pushed to the PR", { gh: { pr: { ...fakeGh().gh.pr, head: "d".repeat(40) } } }, /someone pushed to it/],
		["someone else merged it", { gh: { pr: { ...fakeGh().gh.pr, state: "MERGED" } } }, /is merged, not by crew/],
		["a person closed it", { gh: { pr: { ...fakeGh().gh.pr, state: "CLOSED" } } }, /is closed, not by crew/],
	];
	for (const [what, o, note] of forGood) {
		test(`ends the merge phase for good at once: ${what}`, async () => {
			const s = setup(o);
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.equal(s.merges().length, 0);
			assert.equal(job.autoMerge?.phase, "end");
			assert.match(job.autoMerge?.result ?? "", note);
			assert.equal(s.clock.t, Date.parse("2026-11-08T10:00:00Z"), "no wait");
		});
	}

	test("no required checks: it waits for every check on the head and merges when all are green", async () => {
		const s = setup({ gh: { required: "none", pr: { ...fakeGh().gh.pr, rollup: [{ __typename: "CheckRun", name: "ci", status: "IN_PROGRESS" }] } }, onLook: (n, gh) => n === 1 && (gh.pr.rollup = [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }]) });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(s.merges().length, 1);
		assert.equal(job.autoMerge?.merged?.sha, MERGE);
	});

	const NO_CI = { workflows: 0, suites: 0, baseRuns: 0, baseStatuses: 0 };
	test("no CI at all: it merges once crew's own test round passed on that commit, and says the revert net cannot watch", async () => {
		const s = setup({ gh: { required: "nochecks", pr: { ...fakeGh().gh.pr, rollup: [] }, ci: NO_CI }, job: { tested: { sha: HEAD, exitCode: 0 } } });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(s.merges().length, 1);
		assert.equal(job.autoMerge?.phase, "end");
		assert.match(job.autoMerge?.result ?? "", /no CI: the revert net cannot watch it/);
		assert.match(s.calls(), /no CI: the revert net cannot watch it/);
	});

	for (const [what, tested] of [["no test round", undefined], ["a failed test round", { sha: HEAD, exitCode: 1 }], ["a test round on another commit", { sha: "e".repeat(40), exitCode: 0 }]] as const) {
		test(`no CI at all and ${what}: the PR stays open`, async () => {
			const s = setup({ gh: { required: "nochecks", pr: { ...fakeGh().gh.pr, rollup: [] }, ci: NO_CI }, job: tested ? { tested } : {} });
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.equal(s.merges().length, 0);
			assert.match(job.autoMerge?.result ?? "", /left PR #7 open: the repo has no CI, and crew ran no passing test round on this commit/);
		});
	}

	const ciThere: [string, Partial<Gh["ci"]>][] = [["an active workflow", { workflows: 1 }], ["a check suite on the head", { suites: 1 }], ["a check run on the base", { baseRuns: 1 }], ["a status on the base", { baseStatuses: 1 }], ["a read that fails (unknown)", { fail: true }],
		// fix round 3: unknown, so wait
		["gh prints nothing (unknown)", { blank: true }], ["no commit on the base (unknown)", { commits: "" }], ["only the first page of 101 workflows (unknown)", { pages: "101 100 0\n" }],
		["an active workflow on the second page", { pages: "101 100 0\n101 1 1\n" }], ["a workflow page that does not parse (unknown)", { pages: "101 100 0\n<html>\n" }]];
	for (const [what, ci] of ciThere) {
		test(`no check on the PR yet but ${what}: it waits for checks, never merges on its own test round`, async () => {
			const s = setup({ gh: { required: "nochecks", pr: { ...fakeGh().gh.pr, rollup: [] }, ci: { ...NO_CI, ...ci } }, job: { tested: { sha: HEAD, exitCode: 0 } } });
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.equal(s.merges().length, 0);
			assert.match(job.autoMerge?.result ?? "", /left PR #7 open: 30 minutes passed \(last look: no check is reported on the PR yet\)/);
		});
	}

	test("no CI over two pages of disabled workflows, with a gh notice on every output: it merges on crew's own test round (fix round 3)", async () => {
		const s = setup({ gh: { notice: true, required: "nochecks", pr: { ...fakeGh().gh.pr, rollup: [] }, ci: { ...NO_CI, pages: "101 100 0\n101 1 0\n" } }, job: { tested: { sha: HEAD, exitCode: 0 } } });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(s.merges().length, 1, job.autoMerge?.result ?? "(none)");
		assert.match(job.autoMerge?.result ?? "", /no CI: the revert net cannot watch it/);
		assert.ok(s.gh.calls.some((c) => c.some((x) => x.includes("actions/workflows")) && c.includes("--paginate")), "every page of the workflow list");
	});

	for (const [what, changedFiles, note] of [["GitHub lists fewer files than the PR has", 3001, /GitHub lists 1 of PR #7's 3001 files: crew cannot see them all/], ["gh gives no file count", null, /GitHub gave no count of the PR's files/]] as const) {
		test(`the CI refusal never passes on part of the file list: ${what} (fix round 3)`, async () => {
			const s = setup({ gh: { changedFiles } });
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.equal(s.merges().length, 0);
			assert.match(job.autoMerge?.result ?? "", note);
		});
	}

	test("no CI is decided at each look, never kept: CI that shows up later is waited for and watched", async () => {
		const s = setup({ gh: { required: "nochecks", pr: { ...fakeGh().gh.pr, rollup: [], mergeable: "UNKNOWN" }, ci: NO_CI }, job: { tested: { sha: HEAD, exitCode: 0 } } });
		s.d.sleep = async (ms) => {
			s.clock.t += ms;
			Object.assign(s.gh, { required: [{ name: "ci", bucket: "pass" }], ci: { workflows: 1, suites: 1, baseRuns: 1, baseStatuses: 0 } });
			Object.assign(s.gh.pr, { mergeable: "MERGEABLE", rollup: [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }] });
		};
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(s.merges().length, 1);
		assert.equal(job.autoMerge?.noCi, undefined);
		assert.match(job.autoMerge?.result ?? "", /main stayed green/, "the revert net watched it");
	});

	test("past the deadline nothing is merged, also by a catch-up days later", async () => {
		const s = setup();
		s.store.save({ ...s.job, autoMerge: { phase: "checks", since: new Date(s.clock.t - AUTO_MERGE_WAIT_MS).toISOString(), polls: 3, pr: 7, result: "crew waits to merge PR #7: required checks still run" } });
		await catchUpAutoMerges(s.d);
		assert.equal(s.merges().length, 0, "green now, but too late");
		assert.match(s.store.load(s.job.id).autoMerge?.result ?? "", /left PR #7 open: 30 minutes passed \(last look: required checks still run\)/);
		assert.deepEqual(s.gh.calls, [], "it does not even look");
	});

	test("the 30 minutes are a hard limit", async () => {
		const s = setup({ gh: { required: [{ name: "ci", bucket: "pending" }] } });
		await driveAutoMerge(s.d, s.job.id);
		assert.ok(s.clock.t - Date.parse("2026-11-08T10:00:00Z") >= AUTO_MERGE_WAIT_MS && s.clock.t - Date.parse("2026-11-08T10:00:00Z") < AUTO_MERGE_WAIT_MS + 5 * 60_000);
	});

	test("crew opens the PR ready, not as a draft, when it will merge it itself", async () => {
		const s = setup();
		assert.equal(mergesItself(s.home, s.job), true);
		assert.equal(mergesItself(s.home, { ...s.job, personApproved: true }), false);
		assert.equal(mergesItself(s.home, { ...s.job, personApproved: true }, { askFor: { mergeAfterPerson: false } }), true, "ADR 0036: that row off");
		assert.equal(mergesItself(s.home, { ...s.job, pushTo: "fork:branch" }, { askFor: { mergeOthers: false } }), true, "ADR 0036: a fix job's PR too");
		writeFileSync(join(s.home, "settings.json"), JSON.stringify({ autoMerge: false }));
		assert.equal(mergesItself(s.home, s.job), false);
		assert.match(readFileSync(new URL("../src/flow-steps.ts", import.meta.url), "utf8"), /!!job\.autoPushed && !job\.listRun && !\(jobsDir && mergesItself\(dirname\(jobsDir\), job\)\)/);
	});

	const never: [string, Setup][] = [
		["autoMerge set off", { settings: { autoMerge: false } }],
		["a job that is not done", { job: { status: "awaiting_push_approval" } }],
		["a job whose origin is no GitHub host: pushed, no PR (#223)", { job: { pushUrl: "https://gitlab.com/o/r.git", noPr: true, prUrl: undefined } }],
	];
	for (const [what, o] of never) {
		test(`never: ${what}`, async () => {
			const s = setup(o);
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.equal(job.autoMerge, undefined);
			assert.deepEqual(s.gh.calls, [], "no gh call at all");
		});
	}

	// #262: a job that is not the person's own gets a reason on its job page and in the summary, one text per class, and no gh call.
	const notOwn: [string, Partial<Job>, RegExp][] = [
		["a CI job", { ci: { tests: {} } as Job["ci"] }, /a CI job: a person merges its draft PR/],
		["a fix job", { pushTo: "their-branch" }, /a fix job: it pushes to someone else's branch/],
		["a list run's job (it merges its own)", { listRun: "l202611080000abcd" }, /a list run's job: the list run merges its own PRs/],
		["a board job (a stranger's issue)", { issue: 12 }, /an issue job: other people write issues/],
		["an issue job", { issue: 12 }, /an issue job: other people write issues/],
	];
	for (const [what, j, why] of notOwn) {
		test(`records why it does not merge: ${what} (#262)`, async () => {
			const s = setup({ job: j });
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.deepEqual(s.gh.calls, [], "no gh call at all");
			assert.equal(job.autoMerge?.phase, "end");
			assert.match(job.autoMerge?.result ?? "", new RegExp(`^crew does not merge PR #7 itself: `));
			assert.match(job.autoMerge?.result ?? "", why);
			if (!j.ci) assert.match(s.calls(), /"kind":"merge","text":"crew does not merge PR #7 itself: /, "in the summary"); // a CI job has no summary (recordCall)
			assert.match(autoMergeHtml(job), /<b>Done<\/b>: crew does not merge PR #7 itself: /, "the job page renders it");
			assert.equal(job.status, "done");
		});
	}

	test("a folder's own value wins", async () => {
		const s = setup({ settings: { autoMerge: true } });
		writeFileSync(join(s.home, "settings.json"), JSON.stringify({ autoMerge: true, repos: { [s.job.repo]: { autoMerge: false } } }));
		assert.equal((await driveAutoMerge(s.d, s.job.id)).autoMerge, undefined);
		writeFileSync(join(s.home, "settings.json"), JSON.stringify({ repos: { [s.job.repo]: { autoMerge: true } } }));
		assert.equal((await driveAutoMerge(s.d, s.job.id)).autoMerge?.merged?.sha, MERGE);
	});

	const person: [string, Partial<Job>, RegExp][] = [
		["a person approved a step", { personApproved: true }, /a person approved a step of this job/],
		["a person approved the push", { autoPushed: undefined }, /a person approved its push/],
		["it ran with no permission gate", { plain: true }, /no proof that the permission gate is loaded/],
	];
	for (const [what, j, why] of person) {
		test(`a PR that needed a person is not merged: ${what}`, async () => {
			const s = setup({ job: j });
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.match(job.autoMerge?.result ?? "", why);
			assert.equal(s.merges().length, 0);
		});
	}

	test("no proof of the gate for this run: no merge", async () => {
		writeFileSync(join(gatePi, "settings.json"), JSON.stringify({ packages: [] }));
		try {
			const s = setup();
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.match(job.autoMerge?.result ?? "", /no proof that the permission gate is loaded/);
			assert.equal(s.merges().length, 0);
		} finally {
			writeFileSync(join(gatePi, "settings.json"), JSON.stringify({ packages: ["git:github.com/Northernaut-AI/northernaut-pi"] }));
		}
	});

	test("a Claude Code job (#195): crew's own hook is the gate, proven by each step's live check; a Pi step or a failed check takes it away", async () => {
		writeFileSync(join(gatePi, "settings.json"), JSON.stringify({ packages: [] })); // no gate package in Pi's settings at all
		try {
			const step = (role: "planner" | "worker" | "reviewer", model: string) => ({ role, round: 1, sessionId: `j-${role}`, model, status: "done" as const, startedAt: "", cost: 0 });
			const claude: Partial<Job> = { engine: "claude", steps: [step("planner", "anthropic/claude-sonnet-4-5"), step("worker", "anthropic/claude-sonnet-4-5"), step("reviewer", "anthropic/claude-opus-4-1")] };
			const s = setup({ job: claude });
			assert.equal((await driveAutoMerge(s.d, s.job.id)).autoMerge?.merged?.sha, MERGE, "every step ran on Claude Code and passed its live check");
			for (const [what, j] of [["a step failed its live check", { ...claude, gateUnseen: true }], ["a step ran on Pi", { ...claude, steps: [...claude.steps!, step("reviewer", "openai/gpt-5")] }], ["a Pi job", { ...claude, engine: "pi" }]] as [string, Partial<Job>][]) {
				const t = setup({ job: j });
				assert.match((await driveAutoMerge(t.d, t.job.id)).autoMerge?.result ?? "", /no proof that the permission gate is loaded/, what);
				assert.equal(t.merges().length, 0, what);
			}
		} finally {
			writeFileSync(join(gatePi, "settings.json"), JSON.stringify({ packages: ["git:github.com/Northernaut-AI/northernaut-pi"] }));
		}
	});

	test("the proof reads .pi/settings.json where the steps ran, not the main checkout (fix round 3)", async () => {
		const main = tempDir("crew-automerge-main-");
		const tree = tempDir("crew-automerge-tree-");
		mkdirSync(join(tree, ".pi"));
		writeFileSync(join(tree, ".pi", "settings.json"), JSON.stringify({ packages: [{ source: join(gatePi, "git/github.com/Northernaut-AI/northernaut-pi"), extensions: [] }] })); // the gate's folder, filtered out
		const s = setup({ job: { repo: tree, baseRepo: main } });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.match(job.autoMerge?.result ?? "", /no proof that the permission gate is loaded/);
		assert.equal(s.merges().length, 0);
	});

	test("on by default", async () => {
		const s = setup({ settings: {} });
		assert.equal((await driveAutoMerge(s.d, s.job.id)).autoMerge?.merged?.sha, MERGE);
	});

	test("crew approve marks the job, so its PR is never merged on its own", async () => {
		const home = tempDir("crew-automerge-approve-");
		const store = new Store(home);
		const job: Job = { id: "j202611080000am02", task: "t", repo: "/repo", branch: "b", status: "awaiting_plan_approval", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "" };
		store.save(job);
		const crew = new Crew(store, { runStep: async () => { throw new Error("no step"); } } as never, { head: async () => ({ branch: "x", sha: "s" }) } as unknown as Actions);
		await crew.approve(job.id).catch(() => undefined);
		assert.equal(store.load(job.id).personApproved, true);
	});

	test("settings: global and per folder in settings.json, the panel may set both", () => {
		assert.equal(autoMergeFor({}, "/r"), true, "on by default (owner's ruling; it still needs proof of the gate)");
		assert.equal(autoMergeFor({ autoMerge: true }, "/r"), true);
		assert.equal(autoMergeFor({ autoMerge: true, repos: { "/r": { autoMerge: false } } }, "/r"), false);
		assert.deepEqual(updateSettings({}, { autoMerge: true }), { autoMerge: true });
		assert.deepEqual(updateSettings({}, { autoMerge: true, repo: "/r" }), { repos: { [resolve("/r")]: { autoMerge: true } } }, "the key as crew stores folders: resolved");
		assert.throws(() => checkSettings({ autoMerge: "yes" }), /autoMerge must be true or false/);
		assert.throws(() => checkSettings({ repos: { "/r": { autoMerge: 1 } } }), /autoMerge must be true or false/);
	});
});

/** A checkout with an origin: one commit, then crew's squash merge of PR #7 on main. */
function gitRepo(): { repo: string; parent: string; merge: string; git: (...a: string[]) => string } {
	const root = tempDir("crew-revert-");
	const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...a], { cwd: join(root, "work"), encoding: "utf8" }).trim();
	execFileSync("git", ["-c", "init.defaultBranch=main", "init", "-q", "--bare", join(root, "origin.git")]);
	execFileSync("git", ["clone", "-q", join(root, "origin.git"), join(root, "work")], { stdio: "ignore" });
	writeFileSync(join(root, "work", "a.txt"), "one\n");
	git("add", ".");
	git("commit", "-qm", "base");
	git("push", "-q", "origin", "HEAD:main");
	const parent = git("rev-parse", "HEAD");
	writeFileSync(join(root, "work", "a.txt"), "two\n");
	writeFileSync(join(root, "work", "b.txt"), "new\n");
	git("add", ".");
	git("commit", "-qm", "crew: fix the page (#7)");
	git("push", "-q", "origin", "HEAD:main");
	return { repo: join(root, "work"), parent, merge: git("rev-parse", "HEAD"), git };
}

/** #267, ADR 0028: skipMergeApproval enters the same path; a person's approvals no longer count against the job, every other condition holds. */
describe("skip merge approval (#267)", () => {
	const flagged = (j: Partial<Job> = {}): Setup["job"] => ({ skipMergeApproval: true, personApproved: true, autoPushed: undefined, ...j });

	test("merges a job where a person approved the plan and the push: the same call, the job says no person approved the merge", async () => {
		const s = setup({ job: flagged() });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.deepEqual(s.merges(), [["gh", "pr", "merge", "7", "-R", "o/r", "--squash", "--match-head-commit", HEAD, "--delete-branch"]], "one merge path: squash, --match-head-commit, never --admin or --auto");
		assert.match(job.autoMerge?.result ?? "", /crew merged PR #7 \(squash, aaaaaaa, merged with no person approving\)/);
		assert.match(s.calls(), /merged with no person approving/);
		assert.ok(!s.gh.calls.some((c) => c.includes("--admin") || c.includes("--auto")));
	});

	test("the same job without the flag is not merged: the flag is the only difference", async () => {
		const s = setup({ job: flagged({ skipMergeApproval: undefined }) });
		assert.match((await driveAutoMerge(s.d, s.job.id)).autoMerge?.result ?? "", /a person approved a step of this job/);
		assert.equal(s.merges().length, 0);
	});

	const refusals: [string, Setup, RegExp][] = [
		["a required check failed", { gh: { required: [{ name: "ci", bucket: "fail" }] } }, /required checks failed: ci/],
		["a check is not green", { gh: { pr: { ...fakeGh().gh.pr, rollup: [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "FAILURE" }] }, required: "none" } }, /checks failed: ci/],
		["a new commit on the PR (the reviewer approved another head)", { gh: { pr: { ...fakeGh().gh.pr, head: "d".repeat(40) } } }, /someone pushed to it/],
		["a Tier 2 file", { gh: { files: [{ filename: "migrations/001_users.sql", status: "added", deletions: 0 }] } }, /it changes Tier 2 files \(migrations\/001_users\.sql\)/],
		["the cost is over the cap", { job: { costTotal: 6.5 } }, /its cost \$6\.50 is over the cap \$5/],
		["it changes CI", { gh: { files: [{ filename: ".github/workflows/ci.yml", status: "modified", deletions: 1 }] } }, /it changes CI/],
		["a person put crew:hold on it", { gh: { pr: { ...fakeGh().gh.pr, labels: [{ name: "crew:hold" }] } } }, /crew:hold/],
	];
	for (const [what, o, why] of refusals) {
		test(`refuses, with the reason: ${what}`, async () => {
			const s = setup({ ...o, job: flagged(o.job) });
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.equal(s.merges().length, 0, "no merge");
			assert.match(job.autoMerge?.result ?? "", why);
			assert.match(job.autoMerge?.result ?? "", /^crew left PR #7 open: /);
			assert.match(s.calls(), /"kind":"merge","text":"crew left PR #7 open/, "the job page and the summary say why");
		});
	}

	test("an issue crew opened for the person's own task is no issue job: the flag goes on to the checks (#317, ADR 0033)", async () => {
		const s = setup({ job: flagged({ issue: 12, issueOpened: true }) });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.doesNotMatch(job.autoMerge?.result ?? "", /an issue job/);
		assert.ok(s.gh.calls.length > 0, "crew reads the PR: the job is the person's own");
	});

	test("never an issue job someone else wrote; never a fix, list or CI job: the #262 reason, no gh call", async () => {
		for (const [what, j, why] of [["an issue job", { issue: 12 }, /an issue job/], ["a fix job", { pushTo: "their-branch" }, /a fix job/], ["a list run's job", { listRun: "l202611080000abcd" }, /a list run's job/]] as [string, Partial<Job>, RegExp][]) {
			const s = setup({ job: flagged(j) });
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.match(job.autoMerge?.result ?? "", why, what);
			assert.deepEqual(s.gh.calls, [], what);
		}
	});

	// Fix round 1 (I2): a person's approval of the push proves nothing about the review, so with the flag crew reads the review itself.
	const unreviewed: [string, Partial<Job>, RegExp][] = [
		["a NEEDS HUMAN verdict, then a person approved the push", { verdict: "NEEDS HUMAN" }, /the reviewer's verdict was NEEDS HUMAN, not APPROVE/],
		["a REQUEST CHANGES verdict", { verdict: "REQUEST CHANGES" }, /the reviewer's verdict was REQUEST CHANGES, not APPROVE/],
		["no verdict", { verdict: undefined }, /the reviewer's verdict was none, not APPROVE/],
		["a REQUEST CHANGES that crew rewrote to APPROVE", { verdictRewritten: true }, /crew counted it as APPROVE/],
		["the pushed commit is not the reviewed one", { reviewedSha: "e".repeat(40) }, /not the one the reviewer approved/],
	];
	for (const [what, j, why] of unreviewed) {
		test(`refuses without the reviewer's own APPROVE on the pushed commit: ${what}`, async () => {
			const s = setup({ job: flagged(j) });
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.match(job.autoMerge?.result ?? "", why);
			assert.match(job.autoMerge?.result ?? "", /^crew does not merge PR #7 itself: /);
			assert.match(s.calls(), /"kind":"merge","text":"crew does not merge PR #7 itself: /);
			assert.deepEqual(s.gh.calls, []);
		});
		test(`a job without the flag is refused as before: ${what}`, async () => {
			const s = setup({ job: flagged({ ...j, skipMergeApproval: undefined }) });
			assert.match((await driveAutoMerge(s.d, s.job.id)).autoMerge?.result ?? "", /a person approved a step of this job/);
		});
	}

	test("crew records a verdict it rewrote, and clears the record on a clean review", async () => {
		const { noteRewrite } = await import("../src/flow-stops.ts");
		const job = {} as Job;
		assert.match(noteRewrite(job, "APPROVE", "Verdict: REQUEST CHANGES\nsmall nits") ?? "", /crew counts this as APPROVE/);
		assert.equal(job.verdictRewritten, true);
		assert.equal(noteRewrite(job, "APPROVE", "Verdict: APPROVE"), undefined);
		assert.equal(job.verdictRewritten, undefined);
	});

	// Fix round 1 (I1): the approval that finishes a flagged job is its last stop, so crew approve goes on into auto merge.
	test("a flagged job that a person approves (plan, then push) goes on to merge, with the merge call of auto merge", async () => {
		const { tinyCrew, PLAN6 } = await import("./fake-crew.ts");
		const m = tinyCrew({ planner: [PLAN6], worker: ["W"], reviewer: ["Verdict: APPROVE"] }, { settings: { autoMerge: true } });
		m.actions.createPr = async () => "https://github.com/o/r/pull/7";
		const started = await m.crew.start("t", join(m.home, "repo"), { skipMergeApproval: true });
		assert.equal(started.status, "awaiting_plan_approval");
		assert.equal((await m.crew.approve(started.id)).status, "awaiting_push_approval");
		const done = await m.crew.approve(started.id);
		assert.equal(done.status, "done");
		assert.equal(done.autoMerge, undefined, "approve alone starts nothing");
		const { gh, exec } = fakeGh();
		gh.pr.head = done.pushedSha!;
		const d: MergeDeps = { store: m.store, home: m.home, exec, cwd: m.home, actions: {} as MergeDeps["actions"], now: () => Date.parse("2026-11-08T10:00:00Z"), sleep: async () => undefined };
		const job = await mergeAfterApprove(d, done);
		assert.equal(job.autoMerge?.merged?.sha, MERGE);
		assert.match(job.autoMerge?.result ?? "", /merged with no person approving/);
		assert.deepEqual(gh.calls.filter((c) => c[1] === "pr" && c[2] === "merge"), [["gh", "pr", "merge", "7", "-R", "o/r", "--squash", "--match-head-commit", done.pushedSha!, "--delete-branch"]]);
	});

	test("an approved job that went through a NEEDS HUMAN review is refused with the reason after the approval", async () => {
		const { tinyCrew, PLAN6 } = await import("./fake-crew.ts");
		const m = tinyCrew({ planner: [PLAN6], worker: ["W"], reviewer: ["Verdict: NEEDS HUMAN"] }, { settings: { autoMerge: true } });
		m.actions.createPr = async () => "https://github.com/o/r/pull/7";
		const started = await m.crew.start("t", join(m.home, "repo"), { skipMergeApproval: true, skipPlanApproval: true });
		assert.equal(started.status, "awaiting_push_approval");
		const done = await m.crew.approve(started.id);
		assert.equal(done.status, "done");
		const { gh, exec } = fakeGh();
		const d: MergeDeps = { store: m.store, home: m.home, exec, cwd: m.home, actions: {} as MergeDeps["actions"], now: () => Date.parse("2026-11-08T10:00:00Z"), sleep: async () => undefined };
		const job = await mergeAfterApprove(d, done);
		assert.match(job.autoMerge?.result ?? "", /the reviewer's verdict was NEEDS HUMAN, not APPROVE/);
		assert.deepEqual(gh.calls, []);
	});

	test("a review flow that rewrites REQUEST CHANGES to APPROVE saves verdictRewritten, and the flagged job is refused after the person approves the push", async () => {
		const { tinyCrew, PLAN6 } = await import("./fake-crew.ts");
		const m = tinyCrew({ planner: [PLAN6], worker: ["W"], reviewer: ["Verdict: REQUEST CHANGES\nOnly style nits, nothing blocking."] }, { settings: { autoMerge: true } });
		m.actions.createPr = async () => "https://github.com/o/r/pull/7";
		const started = await m.crew.start("t", join(m.home, "repo"), { skipMergeApproval: true, skipPlanApproval: true, skipPushApproval: true });
		assert.equal(started.verdict, "APPROVE");
		assert.equal(started.verdictRewritten, true);
		assert.equal(started.status, "awaiting_push_approval", "crew's own stop for a rewritten verdict");
		const done = await m.crew.approve(started.id);
		const { gh, exec } = fakeGh();
		const d: MergeDeps = { store: m.store, home: m.home, exec, cwd: m.home, actions: {} as MergeDeps["actions"], now: () => Date.parse("2026-11-08T10:00:00Z"), sleep: async () => undefined };
		assert.match((await mergeAfterApprove(d, done)).autoMerge?.result ?? "", /crew counted it as APPROVE/);
		assert.deepEqual(gh.calls, []);
	});

	test("mergeAfterApprove merges a job without the flag when the mergeAfterPerson row is off (headless, ADR 0044)", async () => {
		for (const settings of [{ headless: true }, { autoMerge: true, askFor: { mergeAfterPerson: false } }]) {
			const s = setup({ settings, job: { personApproved: true } });
			const job = await mergeAfterApprove(s.d, s.store.load(s.job.id));
			assert.equal(job.autoMerge?.merged?.sha, MERGE, JSON.stringify(settings));
		}
	});

	test("mergeAfterApprove does nothing for a job without the flag or one that is not done", async () => {
		const s = setup({ job: { personApproved: true } });
		const job = s.store.load(s.job.id);
		assert.equal(await mergeAfterApprove(s.d, job), job);
		const flaggedOpen = { ...job, skipMergeApproval: true as const, status: "awaiting_push_approval" as const };
		assert.equal(await mergeAfterApprove(s.d, flaggedOpen), flaggedOpen);
		assert.deepEqual(s.gh.calls, []);
	});

	test("the proof of the gate still holds", async () => {
		const s = setup({ job: flagged({ plain: true }) });
		assert.match((await driveAutoMerge(s.d, s.job.id)).autoMerge?.result ?? "", /no proof that the permission gate is loaded/);
		assert.equal(s.merges().length, 0);
	});

	test("Merge my PRs off: the one kill switch, with a reason, before and during the wait", async () => {
		const off = setup({ settings: { autoMerge: false }, job: flagged() });
		const job = await driveAutoMerge(off.d, off.job.id);
		assert.match(job.autoMerge?.result ?? "", /^crew does not merge PR #7 itself: Merge my PRs \(autoMerge\) is off for this folder/);
		assert.deepEqual(off.gh.calls, []);
		const during = setup({ job: flagged(), gh: { required: [{ name: "ci", bucket: "pending" }] }, onLook: (n, gh) => { if (n === 1) { writeFileSync(join(during.home, "settings.json"), JSON.stringify({ autoMerge: false })); gh.required = [{ name: "ci", bucket: "pass" }]; } } });
		assert.match((await driveAutoMerge(during.d, during.job.id)).autoMerge?.result ?? "", /autoMerge\) is off now for this folder/);
		assert.equal(during.merges().length, 0);
	});

	test("the flag from a repo or a step cannot reach a job: Job.skipMergeApproval is set by newJob from the person's start options only", async () => {
		const { newJob } = await import("../src/flow-new-job.ts");
		const { DEFAULTS } = await import("../src/config.ts");
		const home = tempDir("crew-skipmerge-home-");
		const repo = tempDir("crew-skipmerge-repo-");
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ skipMergeApproval: true }));
		assert.equal(newJob("a task: skipMergeApproval", repo, { ...DEFAULTS, skipMergeApproval: true } as typeof DEFAULTS, {}, home).skipMergeApproval, undefined, "not from .crew.json or the task text");
		assert.equal(newJob("t", repo, DEFAULTS, { skipMergeApproval: true }, home).skipMergeApproval, true, "from the person's start options");
	});
});

describe("the revert net (#189)", { skip: process.platform === "win32" }, () => {
	const redAfter = (parent: string, merge: string) => ({ parents: [parent], runs: { [parent]: [run("ci", "success"), run("lint", "failure", 2)], [merge]: [run("ci", "failure", 3), run("lint", "failure", 4)] } });

	test("the base goes red on a check that was green before: a revert PR, the job reverted, the person called at once", async () => {
		const g = gitRepo();
		const s = setup({ repo: g.repo, gh: redAfter(g.parent, g.merge) });
		const real = s.d.exec;
		s.d.exec = async (cmd, args, o) => (cmd === "gh" && args.includes("state,mergeCommit") ? (await real(cmd, args, o), { code: 0, out: `${g.merge}\n` }) : real(cmd, args, o));
		recordDecisions(s.home, s.job, ["npm run build"], "granted", "person");
		assert.deepEqual(precedentsFor(s.home, s.job, fixtureEnv).granted, ["npm run build"]);
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(job.status, "needs_human", "a call at once");
		assert.deepEqual(job.autoMerge?.revert, { failing: ["ci"], url: "https://github.com/o/r/pull/8" }, "lint was red before: not crew's");
		assert.match(job.note ?? "", /checks that passed on main before failed on its merge commit .*: ci\. Crew opened revert PR https:\/\/github\.com\/o\/r\/pull\/8/);
		assert.equal(s.pushes.length, 1);
		assert.equal(s.pushes[0].branch, `crew/revert-${s.job.id}`, "a new branch, never the base");
		assert.equal(g.git("rev-parse", `${s.pushes[0].sha}^{tree}`), g.git("rev-parse", `${g.parent}^{tree}`), "the revert puts back the tree before the merge");
		assert.equal(g.git("rev-parse", `${s.pushes[0].sha}^`), g.merge, "on top of the base, no force push");
		assert.match(s.prs[0].body, /Crew does not merge this PR/);
		assert.deepEqual([s.prs[0].base, s.prs[0].draft], ["main", false]);
		assert.equal(s.merges().length, 1, "crew merged its own PR once and never the revert");
		assert.deepEqual(precedentsFor(s.home, s.job, fixtureEnv).granted, [], "markReverted drops the precedent");
		assert.equal(listPrecedents(s.home)[0].outcome, "reverted");
		recordOutcome(s.home, s.job.id, "rejected");
		assert.equal(listPrecedents(s.home)[0].outcome, "reverted", "a later reject does not free it");
		const crew = new Crew(s.store, {} as never, {} as Actions);
		await assert.rejects(crew.approve(s.job.id), /waits on the revert of its merge/);
	});

	test("metrics (#177) count crew's merge with no person touch, and the revert's answer as a revert touch", async () => {
		const merged = setup({ job: { events: [] } });
		const done = await driveAutoMerge(merged.d, merged.job.id);
		assert.deepEqual([jobMetrics(done).mergedByCrew, jobMetrics(done).touchTotal, done.events], [true, 0, []], "an automatic merge is no person touch");
		const noCi = setup({ gh: { required: "nochecks", pr: { ...fakeGh().gh.pr, rollup: [] }, ci: { workflows: 0, suites: 0, baseRuns: 0, baseStatuses: 0 } }, job: { tested: { sha: HEAD, exitCode: 0 }, events: [] } });
		assert.equal(jobMetrics(await driveAutoMerge(noCi.d, noCi.job.id)).mergedByCrew, true, "a no-CI merge has no watch phase, and still counts");
		const g = gitRepo();
		const s = setup({ repo: g.repo, gh: redAfter(g.parent, g.merge), job: { events: [] } });
		const real = s.d.exec;
		s.d.exec = async (cmd, args, o) => (cmd === "gh" && args.includes("state,mergeCommit") ? (await real(cmd, args, o), { code: 0, out: `${g.merge}\n` }) : real(cmd, args, o));
		const reverted = await driveAutoMerge(s.d, s.job.id);
		assert.deepEqual(reverted.events?.map((e) => [e.kind, e.cause]), [["stop", "revert"]], "the call at once is a stop for a person");
		assert.equal(jobMetrics(reverted).touchTotal, 0);
		const crew = new Crew(s.store, {} as never, { abortMerge: async () => {} } as unknown as Actions);
		const answered = await crew.reject(s.job.id);
		assert.deepEqual(jobMetrics(answered).touches, { revert: 1 });
		assert.deepEqual([jobMetrics(answered).mergedByCrew, jobMetrics(answered).reverted], [true, true]);
	});

	test("metrics (#177) count a PR auto merge left open, and the ones it left open because they change CI; never what a person did (fix-INT1)", async () => {
		const s = setup({ gh: { files: [{ filename: ".github/workflows/ci.yml", status: "modified", deletions: 0 }] } });
		const ci = jobMetrics(await driveAutoMerge(s.d, s.job.id));
		assert.deepEqual([ci.leftOpen, ci.ciRefused, ci.mergedByCrew], [true, true, undefined]);
		const late = setup({ gh: { required: [{ name: "ci", bucket: "pending" }], pr: { ...fakeGh().gh.pr, rollup: [{ __typename: "CheckRun", name: "ci", status: "IN_PROGRESS", conclusion: "" }] } } });
		late.d.sleep = async (ms) => void (late.clock.t += AUTO_MERGE_WAIT_MS + ms);
		const deadline = jobMetrics(await driveAutoMerge(late.d, late.job.id));
		assert.deepEqual([deadline.leftOpen, deadline.ciRefused], [true, undefined], "still running at the deadline: crew left it open");
		// fix-INT1: what a person did is not "left open by auto merge"
		const t = setup({ job: { personApproved: true } });
		const person = jobMetrics(await driveAutoMerge(t.d, t.job.id));
		const merged = setup({ gh: { pr: { ...fakeGh().gh.pr, state: "MERGED" } } });
		const byPerson = jobMetrics(await driveAutoMerge(merged.d, merged.job.id));
		const closed = setup({ gh: { pr: { ...fakeGh().gh.pr, state: "CLOSED" } } });
		const closedByPerson = jobMetrics(await driveAutoMerge(closed.d, closed.job.id));
		for (const [what, m] of [["a person approved its push", person], ["a person merged it", byPerson], ["a person closed it", closedByPerson]] as const) assert.deepEqual([m.leftOpen, m.mergedByCrew], [undefined, undefined], what);
		const ended = (result: string) => jobMetrics({ ...t.job, autoMerge: { phase: "end", since: "", polls: 0, pr: 7, result } }).leftOpen;
		for (const r of ["crew does not merge PR #7: a person stopped the job", "crew left PR #7 open: the job is cancelled", "crew left PR #7 open: the job was deleted", "crew left PR #7 open: a person asked to stop it"]) assert.equal(ended(r), undefined, r);
		assert.equal(ended("crew left PR #7 open: 30 minutes passed"), true);
		const sums = totals([ci, deadline, person, byPerson]);
		assert.deepEqual([sums.leftOpen, sums.ciRefused, sums.mergedByCrew], [2, 1, 0]);
		assert.match(totalsLines(sums).join("\n"), /0 merged by crew, 2 left open by auto merge \(1 change CI\)/);
	});

	test("while the revert waits, crew merges nothing else in that folder", async () => {
		const g = gitRepo();
		const s = setup({ repo: g.repo });
		s.store.save({ ...s.job, id: "j202611080000old1", status: "needs_human", autoMerge: { phase: "end", since: "", polls: 0, pr: 3, revert: { failing: ["ci"], url: "u" } } });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.match(job.autoMerge?.result ?? "", /a revert crew opened in this folder \(job j202611080000old1\) waits for you/);
		assert.equal(s.merges().length, 0);
	});

	test("a revert git cannot make cleanly still calls the person, with the reason", async () => {
		const g = gitRepo();
		writeFileSync(join(g.repo, "a.txt"), "three\n");
		g.git("commit", "-qam", "someone else's later change");
		g.git("push", "-q", "origin", "HEAD:main");
		const s = setup({ repo: g.repo, gh: redAfter(g.parent, g.merge) });
		const real = s.d.exec;
		s.d.exec = async (cmd, args, o) => (cmd === "gh" && args.includes("state,mergeCommit") ? { code: 0, out: `${g.merge}\n` } : real(cmd, args, o));
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(job.status, "needs_human");
		assert.match(job.autoMerge?.revert?.error ?? "", /cannot revert .* cleanly/);
		assert.match(job.note ?? "", /Crew could not open a revert .*: revert .* yourself/);
		assert.equal(s.pushes.length, 0);
	});

	test("nothing when the check was already red before the merge", async () => {
		const s = setup({ gh: { runs: { [PARENT]: [run("ci", "failure")], [MERGE]: [run("ci", "failure", 2)] } } });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(job.status, "done");
		assert.match(job.autoMerge?.result ?? "", /no check had passed on main before the merge/);
		assert.equal(job.autoMerge?.revert, undefined);
	});

	test("nothing when someone else's later commit broke the base: crew looks only at its own merge commit", async () => {
		const s = setup({ gh: { runs: { [PARENT]: [run("ci", "success")], [MERGE]: [run("ci", "success", 2)], ["e".repeat(40)]: [run("ci", "failure", 3)] } } });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(job.status, "done");
		assert.match(job.autoMerge?.result ?? "", /main stayed green/);
	});

	test("waits for the merge commit's checks, at most 30 minutes", async () => {
		const s = setup({ gh: { runs: { [PARENT]: [run("ci", "success")], [MERGE]: [run("ci", null, 2)] } } });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(job.status, "done");
		assert.match(job.autoMerge?.result ?? "", /crew stopped watching main after 30 minutes \(last look: waiting for ci on the merge commit\)/);
		assert.match(s.calls(), /"kind":"merge","text":"crew merged PR #7 \(squash, aaaaaaa\); crew stopped watching main after 30 minutes \(last look: waiting for ci on the merge commit\)"/, "in the summary");
	});

	test("a merge commit that is not crew's squash (two parents) is never reverted", async () => {
		const s = setup({ gh: { parents: [PARENT, "f".repeat(40)], runs: { [PARENT]: [run("ci", "success")], [MERGE]: [run("ci", "failure", 2)] } } });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(job.autoMerge?.revert, undefined);
		assert.match(job.autoMerge?.result ?? "", /has 2 parents, not one: crew does not revert it/);
	});
});

describe("after a restart: the next person-only command looks once (#116, #189)", () => {
	test("one look per open phase, none for a job another process holds or a phase that ended", async () => {
		const s = setup({ gh: { required: [{ name: "ci", bucket: "pending" }] } });
		s.store.save({ ...s.job, autoMerge: { phase: "checks", since: new Date(s.clock.t).toISOString(), polls: 0, pr: 7 } });
		s.store.save({ ...s.job, id: "j202611080000end1", autoMerge: { phase: "end", since: "", polls: 0, pr: 9 } });
		writeFileSync(join(s.store.dir, `${s.job.id}.lock`), JSON.stringify({ pid: 999_999 })); // another process drives it
		await catchUpAutoMerges(s.d);
		assert.equal(s.store.load(s.job.id).autoMerge?.polls, 0, "a job another process holds is left to it");
		rmSync(join(s.store.dir, `${s.job.id}.lock`));
		await catchUpAutoMerges(s.d);
		const job = s.store.load(s.job.id);
		assert.equal(job.autoMerge?.phase, "checks");
		assert.equal(job.autoMerge?.polls, 1);
		assert.match(job.autoMerge?.result ?? "", /crew waits to merge PR #7: required checks still run/);
		s.gh.required = [{ name: "ci", bucket: "pass" }];
		s.clock.t = Date.parse(job.autoMerge!.next!); // the next look is due
		await catchUpAutoMerges(s.d);
		assert.equal(s.store.load(s.job.id).autoMerge?.phase, "watch", "merged at the next command");
		assert.equal(s.merges().length, 1);
		s.clock.t += AUTO_MERGE_WAIT_MS;
		s.gh.runs[MERGE] = [run("ci", null, 2)];
		await catchUpAutoMerges(s.d);
		assert.match(s.store.load(s.job.id).autoMerge?.result ?? "", /stopped watching main after 30 minutes/, "past the time: one last look, then it ends");
	});
});

describe("a person's stop always wins over a merge (fix round 1)", () => {
	const crewOf = (s: ReturnType<typeof setup>) => new Crew(s.store, {} as never, {} as Actions);
	const open = (s: ReturnType<typeof setup>) => s.store.save({ ...s.store.load(s.job.id), autoMerge: { phase: "checks", since: new Date(s.clock.t).toISOString(), polls: 0, pr: 7 } });

	test("reject, then a later person command: the PR stays open", async () => {
		const s = setup();
		open(s);
		const rejected = await crewOf(s).reject(s.job.id, "wrong PR");
		assert.equal(rejected.status, "cancelled");
		assert.equal(rejected.autoMerge?.phase, "end", "reject closes the merge phase");
		await catchUpAutoMerges(s.d);
		assert.equal(s.merges().length, 0);
		assert.match(s.store.load(s.job.id).autoMerge?.result ?? "", /a person stopped the job/);
	});

	test("delete, then a later person command: the PR stays open", async () => {
		const s = setup();
		open(s);
		await deleteJob(s.store, { removeWorktree: async () => {} }, s.job.id);
		await catchUpAutoMerges(s.d);
		assert.equal(s.merges().length, 0);
	});

	test("a cancelled job (a list run's cancel rejects it) is never merged, even with its phase left open", async () => {
		const s = setup();
		s.store.save({ ...s.job, status: "cancelled", autoMerge: { phase: "checks", since: new Date(s.clock.t).toISOString(), polls: 0, pr: 7 } });
		await catchUpAutoMerges(s.d);
		assert.equal(s.merges().length, 0);
	});

	test("the catch-up runs after a person's command, never for reject, delete or a list cancel, never in CI", () => {
		assert.equal(catchesUp("run", []), true);
		assert.equal(catchesUp("approve", ["j1"]), true);
		for (const [cmd, rest] of [["reject", ["j1"]], ["delete", ["j1"]], ["board", ["--list", "l1", "--cancel"]], ["run", ["--ci", "t"]], ["status", []], [undefined, []]] as const) assert.equal(catchesUp(cmd, [...rest]), false, `${cmd} ${rest.join(" ")}`);
		assert.match(readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8"), /main\(process\.argv\.slice\(2\)\)\.then\(\(\) => afterCommand\(/, "after main, not before");
	});

	test("crew reject during the wait stops the merge: the wait holds no lock while it sleeps", async () => {
		const s = setup({ gh: { required: [{ name: "ci", bucket: "pending" }] } });
		let rejected = false;
		s.d.sleep = async (ms) => {
			s.clock.t += ms;
			if (!rejected) await crewOf(s).reject(s.job.id, "stop it");
			rejected = true;
			s.gh.required = [{ name: "ci", bucket: "pass" }];
		};
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(job.status, "cancelled");
		assert.equal(s.merges().length, 0);
	});

	test("a stop request ends the phase for good, saved, even when the reject timed out and the request is gone later", async () => {
		const s = setup();
		writeFileSync(join(s.store.dir, `${s.job.id}.cancel`), "now");
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(s.merges().length, 0);
		assert.equal(job.autoMerge?.phase, "end");
		assert.match(job.autoMerge?.result ?? "", /a person asked to stop the job/);
		rmSync(join(s.store.dir, `${s.job.id}.cancel`));
		await catchUpAutoMerges(s.d);
		assert.equal(s.merges().length, 0, "a later look after the request is cleared");
	});

	test("crew issues --file saves under the job lock, so it never races a look", async () => {
		const s = setup();
		writeFileSync(join(s.store.dir, `${s.job.id}.lock`), JSON.stringify({ pid: 999_999 })); // a look in another process
		await assert.rejects(crewOf(s).fileIssues(s.job.id), /another crew process/);
	});

	test("File issues during the wait is not overwritten by the next look", async () => {
		const s = setup({ gh: { required: [{ name: "ci", bucket: "pending" }] }, onLook: (n, gh) => n === 1 && (gh.required = [{ name: "ci", bucket: "pass" }]) });
		let filed = false;
		s.d.sleep = async (ms) => {
			s.clock.t += ms;
			if (filed) return;
			filed = true;
			const j = s.store.load(s.job.id);
			s.store.save({ ...j, findings: [{ kind: "bug", title: "t", where: "a:1", impact: "", fix: "", issueUrl: "https://github.com/o/r/issues/9" }] });
		};
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(s.merges().length, 1);
		assert.equal(job.findings?.[0]?.issueUrl, "https://github.com/o/r/issues/9");
	});
});

describe("Merge my PRs turned off during the wait (fix round 1)", () => {
	test("read again at each look: the next look leaves the PR open", async () => {
		const s = setup({ gh: { required: [{ name: "ci", bucket: "pending" }] } }); // still pending: only the look's own read can end it
		s.d.sleep = async (ms) => {
			s.clock.t += ms;
			writeFileSync(join(s.home, "settings.json"), JSON.stringify({ autoMerge: true, repos: { [s.job.repo]: { autoMerge: false } } }));
		};
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(s.merges().length, 0);
		assert.match(job.autoMerge?.result ?? "", /left PR #7 open: Merge my PRs \(autoMerge\) is off now/);
	});

	test("read again right before the merge", async () => {
		const s = setup();
		const real = s.d.exec;
		s.d.exec = async (cmd, args, o) => {
			if (args[0] === "api" && args[1] === "graphql") writeFileSync(join(s.home, "settings.json"), JSON.stringify({ autoMerge: false })); // the last read before the merge
			return real(cmd, args, o);
		};
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(s.merges().length, 0);
		assert.match(job.autoMerge?.result ?? "", /off now/);
	});
});

describe("gh pr merge fails after GitHub merged (fix round 1)", () => {
	test("the merge is recorded with its merge commit, and the revert net watches it", async () => {
		const s = setup();
		const real = s.d.exec;
		s.d.exec = async (cmd, args, o) => {
			const r = await real(cmd, args, o);
			return args[0] === "pr" && args[1] === "merge" ? { code: 1, out: "failed to delete remote branch crew/x: HTTP 422" } : r;
		};
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(job.autoMerge?.merged?.sha, MERGE);
		assert.match(job.autoMerge?.result ?? "", /crew merged PR #7 .*main stayed green/);
		assert.match(s.calls(), /crew merged PR #7/);
	});

	test("a merge that really failed leaves the PR open with gh's reason", async () => {
		const s = setup();
		const real = s.d.exec;
		s.d.exec = async (cmd, args, o) => (args[0] === "pr" && args[1] === "merge" ? { code: 1, out: "Pull request is not mergeable" } : real(cmd, args, o));
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.match(job.autoMerge?.result ?? "", /left PR #7 open: 30 minutes passed \(last look: gh pr merge failed: Pull request is not mergeable\)/);
	});
});

describe("the panel is not blocked by a wait (fix round 1, review I5)", () => {
	test("the tests do not inherit CREW_PANEL_RUN (#429): a reviewer that a panel job started runs them as a plain shell does", () => {
		const { NODE_TEST_CONTEXT: _runner, ...env } = process.env; // a plain child, not a test of this run
		const out = execFileSync(process.execPath, ["--import", new URL("./setup.ts", import.meta.url).href, "-e", "console.log(process.env.CREW_PANEL_RUN ?? 'unset')"], { env: { ...env, CREW_PANEL_RUN: "1" }, encoding: "utf8" });
		assert.equal(out.split("\n")[0], "unset"); // the first line: the test runner may print an empty report after it
	});

	test("a panel run (CREW_PANEL_RUN=1) ends at done: it starts the phase, and the panel's timer looks", async () => {
		const s = setup();
		const job = await driveAutoMerge(s.d, s.job.id, false);
		assert.equal(job.autoMerge?.phase, "checks");
		assert.equal(s.merges().length, 0, "the run process looked at nothing");
		await catchUpAutoMerges(s.d);
		assert.equal(s.merges().length, 1, "the panel's look merges");
		assert.match(readFileSync(new URL("../src/panel/runner.ts", import.meta.url), "utf8"), /CREW_PANEL_RUN: "1"/);
		assert.match(readFileSync(new URL("../src/panel/server.ts", import.meta.url), "utf8"), /const merging = watchAutoMerges\(home\)[^]*clearInterval\(merging\)/);
		assert.match(readFileSync(new URL("../src/auto-merge.ts", import.meta.url), "utf8"), /wait = process\.env\.CREW_PANEL_RUN !== "1"/);
	});

	test("one waiter per job: a look moves `next`, and no one looks again before it", async () => {
		const s = setup({ gh: { required: [{ name: "ci", bucket: "pending" }] } });
		await driveAutoMerge(s.d, s.job.id, false);
		await catchUpAutoMerges(s.d);
		const after = s.store.load(s.job.id).autoMerge!;
		assert.equal(after.polls, 1);
		await catchUpAutoMerges(s.d);
		assert.equal(s.store.load(s.job.id).autoMerge?.polls, 1, "before `next`: nobody looks");
		s.clock.t = Date.parse(after.next!);
		await catchUpAutoMerges(s.d);
		assert.equal(s.store.load(s.job.id).autoMerge?.polls, 2);
	});

	test("the panel's timer does not keep the process alive", () => {
		const timer = watchAutoMerges(tempDir("crew-automerge-timer-"), 60_000);
		assert.equal(timer.hasRef(), false);
		clearInterval(timer);
	});
});

describe("a fork clone: the PR is read where crew opened it (fix round 1)", () => {
	test("every read and the merge name the PR's repo from its URL, not origin", async () => {
		const s = setup({ job: { prUrl: "https://github.com/upstream/r/pull/7" } });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(job.autoMerge?.merged?.sha, MERGE);
		const named = s.gh.calls.filter((c) => c[0] === "gh").map((c) => c.find((a) => /^(upstream|o)\/r$|^repos\/(upstream|o)\/r\//.test(a)) ?? "");
		assert.ok(named.every((a) => a === "" || a.includes("upstream")), named.join(" "));
		assert.ok(s.gh.calls.some((c) => c[1] === "pr" && c[2] === "merge" && c.includes("upstream/r")));
	});
});

describe("the revert net never switches itself off, and a flaky check is not a revert (fix round 1)", () => {
	test("a red check gets one re-run: green on the re-run, no revert", async () => {
		const s = setup({ gh: { rerunOk: true, runs: { [PARENT]: [run("ci", "success")], [MERGE]: [{ ...run("ci", "failure", 2), details_url: "https://github.com/o/r/actions/runs/5/job/77" }] } } });
		s.d.sleep = async (ms) => {
			s.clock.t += ms;
			if (s.gh.reruns.length) s.gh.runs[MERGE] = [run("ci", "success", 3)];
		};
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.deepEqual(s.gh.reruns, ["repos/o/r/actions/jobs/77/rerun"], "one re-run of that Actions job");
		assert.equal(job.autoMerge?.revert, undefined);
		assert.match(job.autoMerge?.result ?? "", /main stayed green/);
	});

	test("red again on the re-run: revert", async () => {
		const g = gitRepo();
		const s = setup({ repo: g.repo, gh: { rerunOk: true, parents: [g.parent], runs: { [g.parent]: [run("ci", "success")], [g.merge]: [run("ci", "failure", 2)] } } });
		const real = s.d.exec;
		s.d.exec = async (cmd, args, o) => (cmd === "gh" && args.includes("state,mergeCommit") ? { code: 0, out: `${g.merge}\n` } : real(cmd, args, o));
		s.d.sleep = async (ms) => {
			s.clock.t += ms;
			if (s.gh.reruns.length) s.gh.runs[g.merge] = [run("ci", "failure", 3)];
		};
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.deepEqual(s.gh.reruns, ["repos/o/r/check-runs/2/rerequest"], "a check that is not an Actions job: rerequest");
		assert.equal(job.status, "needs_human");
		assert.deepEqual(job.autoMerge?.revert?.failing, ["ci"]);
	});

	test("the base's checks from before the merge still run: it waits instead of giving up the watch", async () => {
		const s = setup({ gh: { runs: { [PARENT]: [run("ci", null)], [MERGE]: [run("ci", "success", 2)] } } });
		let looks = 0;
		s.d.sleep = async (ms) => {
			s.clock.t += ms;
			if (++looks === 2) s.gh.runs[PARENT] = [run("ci", "success")];
		};
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.deepEqual(job.autoMerge?.merged?.green, ["ci"]);
		assert.match(job.autoMerge?.result ?? "", /main stayed green/);
	});

	test("text that is not a commit id is never kept as the merge commit", async () => {
		const s = setup();
		const real = s.d.exec;
		let odd = true;
		s.d.exec = async (cmd, args, o) => (cmd === "gh" && args.includes("state,mergeCommit") && odd ? ((odd = false), { code: 0, out: "null\n" }) : real(cmd, args, o));
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(job.autoMerge?.merged?.sha, MERGE);
	});
});

describe("the revert on git 2.38 and 2.39 (fix round 1)", { skip: process.platform === "win32" }, () => {
	const tree = async (modern: boolean, later?: [string, string]) => {
		const g = gitRepo();
		if (later) {
			writeFileSync(join(g.repo, later[0]), later[1]);
			g.git("add", ".");
			g.git("commit", "-qm", "someone else's later change");
		}
		const tip = g.git("rev-parse", "HEAD");
		const git = async (args: string[], env?: NodeJS.ProcessEnv) => execFileSync("git", args, { cwd: g.repo, encoding: "utf8", env: env ?? process.env }).trim();
		return { g, out: revertTree(git, g.merge, g.parent, tip, modern, join(g.repo, ".git", "scratch-index")) };
	};
	// #380: `git merge-tree --merge-base` exists from git 2.40; on 2.38 and 2.39 only the read-tree way runs, as revert-net.ts picks it.
	const noMergeBase = gitTooOld(execFileSync("git", ["version"], { encoding: "utf8" }), 40) ? "git merge-tree --merge-base needs git 2.40" : false;
	for (const modern of [true, false]) {
		const skip = modern && noMergeBase;
		test(`${modern ? "merge-tree --merge-base" : "read-tree (no --merge-base)"}: the tree before the merge, with a later change elsewhere kept`, { skip }, async () => {
			const { g, out } = await tree(modern, ["c.txt", "later\n"]);
			const t = await out;
			assert.match(execFileSync("git", ["ls-tree", "--name-only", t], { cwd: g.repo, encoding: "utf8" }), /^a\.txt\nc\.txt\n$/, "b.txt, which the merge added, is gone; c.txt stays");
			assert.equal(execFileSync("git", ["cat-file", "-p", `${t}:a.txt`], { cwd: g.repo, encoding: "utf8" }), "one\n");
		});
		test(`${modern ? "merge-tree" : "read-tree"}: a later change to the same file is a conflict, for a person`, { skip }, async () => {
			const { out } = await tree(modern, ["a.txt", "three\n"]);
			await assert.rejects(out);
		});
	}
	test("which one: --merge-base needs git 2.40", () => {
		assert.equal(gitTooOld("git version 2.39.2", 40), true);
		assert.equal(gitTooOld("git version 2.40.0", 40), false);
		assert.equal(gitTooOld("git version 2.38.1"), false, "crew's own floor stays 2.38");
	});
});

describe("auto merge never merges a PR that changes CI (fix round 2)", () => {
	test("pushed with no person, left open, in the summary, nobody called, also with a risk map that leaves CI out", async () => {
		const s = setup({ job: { riskMap: { globs: ["src/payments/**"] } }, gh: { files: [{ filename: ".circleci/config.yml", status: "modified", deletions: 0 }] } });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(s.merges().length, 0);
		assert.equal(job.status, "done");
		assert.match(s.calls(), /crew left PR #7 open: it changes CI \(\.circleci\/config\.yml\), so its own checks cannot be trusted/);
	});

	// fix round 3: a symlink in place of the folder, and what the CI config at the head names as local
	const file = (filename: string, status = "modified") => ({ filename, status, deletions: 0 });
	const WF = ".github/workflows/ci.yml";
	const refused: [string, Partial<Gh>, RegExp][] = [
		["a symlink in place of .github/workflows", { files: [file(".github/workflows", "added")] }, /changes CI \(\.github\/workflows\)/],
		["a symlink in place of .github/actions", { files: [file(".github/actions", "added")] }, /changes CI \(\.github\/actions\)/],
		["a symlink in place of .github", { files: [file(".github", "added")] }, /changes CI \(\.github\)/],
		["a local action a workflow uses", { tree: { [WF]: "steps:\n  - uses: ./tools/ci/setup\n", "tools/ci/setup/action.yml": "runs: {}\n" }, files: [file("tools/ci/setup/action.yml")] }, /changes CI \(tools\/ci\/setup\/action\.yml\)/],
		["a script inside an action that a local action uses", { tree: { [WF]: "steps:\n  - uses: './a'\n", "a/action.yml": "runs:\n  steps:\n    - uses: ./b\n", "b/action.yml": "runs: {}\n", "b/run.sh": "" }, files: [file("b/run.sh")] }, /changes CI \(b\/run\.sh\)/],
		["a GitLab include: local file", { tree: { ".gitlab-ci.yml": "include:\n  - local: '/ci/build.yml'\n  - remote: 'https://example.com/x.yml'\n", "ci/build.yml": "" }, files: [file("ci/build.yml")] }, /changes CI \(ci\/build\.yml\)/],
		["a GitLab include as a plain path, included by an include", { tree: { ".gitlab-ci.yml": "include: 'ci/a.yml'\n", "ci/a.yml": "include:\n  - local: ci/b.yml\n", "ci/b.yml": "" }, files: [file("ci/b.yml")] }, /changes CI \(ci\/b\.yml\)/],
		["an Azure template from the pipeline's own folder", { tree: { ".azure-pipelines/main.yml": "steps:\n- template: ../ci/build.yml\n", "ci/build.yml": "" }, files: [file("ci/build.yml")] }, /changes CI \(ci\/build\.yml\)/],
		["an Azure template from the repo's top", { tree: { "azure-pipelines.yml": "steps:\n- template: ci/steps.yml\n- template: other.yml@templates\n", "ci/steps.yml": "" }, files: [file("ci/steps.yml")] }, /changes CI \(ci\/steps\.yml\)/],
		["the script of the action at the repo's top that a workflow uses as ./ (fix round 4)", { tree: { [WF]: "steps:\n  - uses: ./\n", "action.yml": "runs:\n  using: node20\n  main: dist/index.js\n", "dist/index.js": "", "src/a.ts": "" }, files: [file("dist/index.js")] }, /changes CI \(dist\/index\.js\)/],
		["a Groovy file a Jenkinsfile loads", { tree: { Jenkinsfile: "def lib = load 'ci/lib.groovy'\n", "ci/lib.groovy": "" }, files: [file("ci/lib.groovy")] }, /changes CI \(ci\/lib\.groovy\)/],
	];
	for (const [what, gh, note] of refused) {
		test(`never merges, left open at once: ${what}`, async () => {
			const s = setup({ gh });
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.equal(s.merges().length, 0);
			assert.match(job.autoMerge?.result ?? "", note);
			assert.match(job.autoMerge?.result ?? "", /so its own checks cannot be trusted: a person merges it/);
		});
	}

	for (const [what, gh] of [["GitHub cuts the head's tree short", { tree: "truncated" }], ["the tree read fails", { tree: "fails" }], ["a workflow cannot be read", { blobFails: true }]] as const) {
		test(`crew cannot read the CI config at the head, so it does not merge: ${what}`, async () => {
			const s = setup({ gh });
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.equal(s.merges().length, 0);
			assert.match(job.autoMerge?.result ?? "", /left PR #7 open: 30 minutes passed \(last look: a GitHub read failed/);
		});
	}

	test("the CI config at a head is read once per head commit, not at every look (fix round 4)", async () => {
		const s = setup({ gh: { required: [{ name: "ci", bucket: "pending" }] }, onLook: (n, gh) => n === 3 && (gh.required = [{ name: "ci", bucket: "pass" }]) });
		await driveAutoMerge(s.d, s.job.id);
		assert.equal(s.merges().length, 1);
		assert.equal(s.gh.calls.filter((c) => c.some((x) => x.includes("git/trees/"))).length, 1, "one tree read over four looks");
	});

	for (const [what, text, note] of [["too many local paths", Array.from({ length: MAX_CI_REFS + 1 }, (_, i) => `- uses: ./d${i}`).join("\n"), /more than 500 local paths/], ["too many lines", "x\n".repeat(MAX_CI_LINES + 1), /more than 20000 lines/]] as const) {
		test(`over a cap the CI config is unknown, so crew does not merge: ${what} (fix round 4)`, async () => {
			const s = setup({ gh: { tree: { [WF]: text, "src/a.ts": "" } } });
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.equal(s.merges().length, 0);
			assert.match(job.autoMerge?.result ?? "", note);
		});
	}

	test("the reference read hands the event loop back between slices (fix round 4)", async () => {
		const tree: Record<string, string> = { [WF]: "- uses: ./tools/act\n", ".github/workflows/z.yml": "" };
		for (let i = 0; i < 5000; i++) tree[`tools/act/f${i}.yml`] = "";
		let turned = false;
		let turnedBySecondRead: boolean | undefined;
		const exec: GhExec = async (_cmd, args) => {
			const path = args[1];
			if (path.includes("git/trees/")) return { code: 0, out: ["false", ...Object.keys(tree).map((p, i) => JSON.stringify({ path: p, sha: `blob${i}` }))].join("\n") };
			const i = Number(/blob(\d+)$/.exec(path)![1]);
			if (i === 1) turnedBySecondRead ??= turned;
			return { code: 0, out: Object.values(tree)[i] };
		};
		setImmediate(() => (turned = true));
		await assert.rejects(ciGlobsAt({ host: "github.com", owner: "o", name: "r", slug: "o/r" }, HEAD, exec, "/"), /more than 200 CI files/);
		assert.equal(turnedBySecondRead, true, "a timer ran between the first file's references and the next read");
	});

	test("uses: ./ makes CI of the root action.yml and what it names, not of the whole repo (fix round 4)", async () => {
		const s = setup({ gh: { tree: { [WF]: "steps:\n  - uses: ./\n", "action.yml": "runs:\n  main: dist/index.js\n", "dist/index.js": "", "src/a.ts": "" } } });
		await driveAutoMerge(s.d, s.job.id);
		assert.equal(s.merges().length, 1);
	});

	test("a file the CI config does not name still merges; remote and other-repo references are not local", async () => {
		const s = setup({ gh: { tree: { [WF]: "steps:\n  - uses: actions/checkout@v4\n  - uses: docker://alpine\n  - uses: ./tools/ci/setup\n", "tools/ci/setup/action.yml": "", "src/a.ts": "" } } });
		await driveAutoMerge(s.d, s.job.id);
		assert.equal(s.merges().length, 1);
	});
});

describe("the gh-error path checks the merge commit (fix round 2)", () => {
	const failingMerge = (s: ReturnType<typeof setup>, mergeOut?: string) => {
		const real = s.d.exec;
		s.d.exec = async (cmd, args, o) => {
			if (mergeOut !== undefined && cmd === "gh" && args.includes("state,mergeCommit")) return { code: 0, out: mergeOut };
			const r = await real(cmd, args, o);
			return args[0] === "pr" && args[1] === "merge" ? { code: 1, out: "timeout" } : r;
		};
	};
	test("a full id with one parent on the base: merged, and the parent is kept", async () => {
		const s = setup();
		failingMerge(s);
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.deepEqual([job.autoMerge?.merged?.sha, job.autoMerge?.merged?.parent], [MERGE, PARENT]);
	});
	const odd: [string, Partial<Gh>, string | undefined][] = [["text that is not a commit id", {}, "null\n"], ["a parent that is not on the base", { parentOnBase: false }, undefined], ["two parents", { parents: [PARENT, "f".repeat(40)] }, undefined]];
	for (const [what, o, out] of odd) {
		test(`${what}: not counted as crew's merge`, async () => {
			const s = setup({ gh: o });
			failingMerge(s, out);
			s.d.sleep = async (ms) => void (s.clock.t += AUTO_MERGE_WAIT_MS + ms); // one look only
			const job = await driveAutoMerge(s.d, s.job.id);
			assert.equal(job.autoMerge?.merged, undefined);
			assert.match(job.autoMerge?.result ?? "", /left PR #7 open/);
		});
	}
});

describe("gh as it answers on the owner's PC (gh 2.102.0, fix round 3)", () => {
	const origin = { host: "github.com", owner: "o", name: "r", slug: "o/r" };
	const answering = (code: number, out: string): GhExec => async () => ({ code, out });
	test("required checks: the JSON array counts whatever the exit code, also with a gh notice after it", async () => {
		const failed = [{ name: "ci", bucket: "fail" }, { name: "lint", bucket: "pass" }];
		assert.deepEqual(await requiredChecks(origin, 7, answering(1, `${JSON.stringify(failed)}\n${GH_NOTICE}`), "/"), failed, "exit 1: a check failed");
		assert.deepEqual(await requiredChecks(origin, 7, answering(8, `[{"name":"ci","bucket":"pending"}]\n${GH_NOTICE}`), "/"), [{ name: "ci", bucket: "pending" }], "exit 8: pending");
		assert.deepEqual(await requiredChecks(origin, 7, answering(0, `${GH_NOTICE}[{"name":"ci","bucket":"pass"}]\n`), "/"), [{ name: "ci", bucket: "pass" }]);
	});
	test("required checks: gh's two real messages, with a notice mixed in; any other output is an error", async () => {
		assert.equal(await requiredChecks(origin, 7, answering(1, `${GH_NOTICE}no required checks reported on the 'main' branch\n`), "/"), "none");
		assert.deepEqual(await requiredChecks(origin, 7, answering(1, `no checks reported on the 'crew/x' branch\n${GH_NOTICE}`), "/"), []);
		await assert.rejects(requiredChecks(origin, 7, answering(1, `HTTP 502: Bad Gateway\n${GH_NOTICE}`), "/"), /gh pr checks failed: HTTP 502/);
		await assert.rejects(requiredChecks(origin, 7, answering(0, GH_NOTICE), "/"), /gh pr checks failed/, "no array, no known message");
	});
	test("the default branch is one branch name, never a gh notice in its place (fix round 4)", async () => {
		assert.equal(await defaultBranch(origin, answering(0, `main\n${GH_NOTICE}`), "/"), "main");
		await assert.rejects(defaultBranch(origin, answering(0, GH_NOTICE), "/"), /no single default branch/);
	});
	test("gh's JSON is read past a notice, also when it is indented; a count must be the one count line", () => {
		assert.deepEqual(jsonValue(`${JSON.stringify({ a: [1, 2] }, null, 2)}\n${GH_NOTICE}`), { a: [1, 2] });
		assert.equal(jsonValue(GH_NOTICE), undefined);
		assert.equal(oneLine(`3\n${GH_NOTICE}`, /^\d+$/, "count"), "3");
		assert.throws(() => oneLine("", /^\d+$/, "count"), /no single count/);
		assert.throws(() => oneLine("1\n2\n", /^\d+$/, "count"), /no single count/);
	});
	test("a failing required check (gh exits 1) is read as failed, not as a gh error", async () => {
		const s = setup({ gh: { required: [{ name: "ci", bucket: "fail" }] } });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(s.merges().length, 0);
		assert.match(job.autoMerge?.result ?? "", /last look: required checks failed: ci/);
	});
	test("with a gh notice on every gh output, crew still reads the PR, merges it and watches the base green", async () => {
		const s = setup({ gh: { notice: true } });
		const job = await driveAutoMerge(s.d, s.job.id);
		assert.equal(s.merges().length, 1, job.autoMerge?.result ?? "(none)");
		assert.match(job.autoMerge?.result ?? "", /crew merged PR #7 \(squash, aaaaaaa\); main stayed green after crew's merge \(ccccccc\)/);
	});
});

describe("what CI config names as local (fix round 3)", () => {
	test("each CI system's local references, and what is not local", () => {
		assert.deepEqual(localRefs(".github/workflows/x.yml", "github", "- uses: ./x/y/\n- uses: \"./.github/workflows/r.yml\"\n- uses: o/a@v1\n"), ["x/y", "x/y/**", ".github/workflows/r.yml", ".github/workflows/r.yml/**"]);
		assert.deepEqual(localRefs(".github/workflows/x.yml", "github", "- uses: ./\n"), ["action.yml", "action.yaml"], "the action at the repo's top: its action.yml (fix round 4)");
		assert.deepEqual(localRefs("action.yml", "github", "runs:\n  using: node20\n  main: dist/index.js\n  post: 'dist/post.js'\n  image: docker://alpine\n"), ["dist/index.js", "dist/post.js"]);
		assert.deepEqual(localRefs("tools/a/action.yaml", "github", "runs:\n  image: Dockerfile\n"), ["tools/a/Dockerfile"]);
		assert.deepEqual(localRefs(".gitlab-ci.yml", "gitlab", "include: [ 'a.yml', '/b/c.yaml' ]\ninclude:\n  remote: https://h/x.yml\n  local: ../out.yml\n"), ["a.yml", "b/c.yaml"]);
		assert.deepEqual(localRefs(".azure-pipelines/p.yml", "azure", "- template: t.yml\n- template: t.yml@other\n"), ["t.yml", ".azure-pipelines/t.yml"]);
		assert.deepEqual(localRefs("Jenkinsfile", "jenkins", "load('a.groovy')\nload \"b/c.groovy\"\n"), ["a.groovy", "b/c.groovy"]);
	});
});
