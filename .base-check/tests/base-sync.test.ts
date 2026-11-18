import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { CREW_COMMITTER, GitActions, gitIn } from "../src/actions.ts";
import { abortSyncMerge, afterSyncStop, beforeWorker, syncs } from "../src/base-sync.ts";
import { DEFAULTS } from "../src/config.ts";
import { gitTooOld } from "../src/git-base.ts";
import { Crew } from "../src/flow.ts";
import { pinConfig } from "../src/git-guard.ts";
import { jobMetrics } from "../src/metrics.ts";
import { Store } from "../src/store.ts";
import type { Engine, Job, StepRequest } from "../src/types.ts";
import { PLAN6 } from "./fake-crew.ts";
import { tempDir } from "./helpers/temp.ts";

/** Base sync against real git (#131): a bare origin, the job's checkout, and a second clone that moves origin's main. */
const tmp = () => tempDir("crew-sync-");
/** A crew home for the person's path: the layers before a person (#179: crew answers a conflict itself) are off, and have their own tests (tests/layers.test.ts). */
const personHome = () => {
	const h = tmp();
	writeFileSync(join(h, "settings.json"), JSON.stringify({ autoAnswer: false }));
	return h;
};
const gitAt = (cwd: string) => (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd, encoding: "utf8" }).trim();

function setup() {
	const bare = tmp();
	const dir = tmp();
	const other = tmp();
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
	const git = gitAt(dir);
	git("init", "-q", "-b", "main");
	writeFileSync(join(dir, "a.txt"), "one\ntwo\nthree\n");
	git("add", ".");
	git("commit", "-qm", "first");
	git("remote", "add", "origin", bare);
	git("push", "-q", "origin", "main");
	execFileSync("git", ["clone", "-q", "-b", "main", bare, other]);
	const og = gitAt(other);
	/** A commit on origin's main, from someone else. */
	const onMain = (file: string, text: string, subject: string) => {
		writeFileSync(join(other, file), text);
		og("add", ".");
		og("commit", "-qm", subject);
		og("push", "-q", "origin", "main");
		return og("rev-parse", "HEAD");
	};
	return { dir, git, onMain };
}

/** The job's branch with one commit of its own, as crew leaves it after a worker round. */
async function jobBranch(dir: string, git: (...a: string[]) => string, configure = () => {}) {
	git("switch", "-q", "-c", "crew/j1");
	writeFileSync(join(dir, "a.txt"), "one\ntwo\nTHREE (job)\n");
	git("commit", "-qam", "job work");
	configure();
	await pinConfig(gitIn, dir);
	return git("rev-parse", "HEAD");
}

describe("base sync git actions (#131)", () => {
	test("fetchBase: origin's main as it is now; a changed config is refused before the fetch", async () => {
		const { dir, git, onMain } = setup();
		await jobBranch(dir, git);
		const a = new GitActions();
		const moved = onMain("b.txt", "b\n", "add b");
		assert.deepEqual(await a.fetchBase(dir), { base: "main", sha: moved });
		assert.deepEqual(await a.fetchBase(dir, "main"), { base: "main", sha: moved });
		git("config", "core.sshCommand", "touch pwned; ssh"); // a step rewrote the tree's config
		await assert.rejects(a.fetchBase(dir), /git config of .* changed since the job started \(core\.sshcommand\)/);
		await assert.rejects(a.fetchBase(dir, "--upload-pack=x"), /refusing to fetch/);
	});

	test("no conflict: a merge commit as crew, with no repo hook; the branch only grows", async () => {
		const { dir, git, onMain } = setup();
		const hooks = join(dir, ".hooks");
		mkdirSync(hooks);
		for (const h of ["pre-merge-commit", "post-merge", "commit-msg"]) writeFileSync(join(hooks, h), `#!/bin/sh\ntouch "${join(dir, `ran-${h}`)}"\n`, { mode: 0o755 });
		const before = await jobBranch(dir, git, () => git("config", "core.hooksPath", hooks));
		const moved = onMain("b.txt", "b\n", "add b");
		const a = new GitActions();
		await a.fetchBase(dir);
		assert.deepEqual(await a.mergeConflicts(dir, moved), []);
		assert.equal(git("rev-parse", "HEAD"), before, "merge-tree touches nothing");
		await a.merge(dir, moved, "Merge origin/main into crew/j1 (crew)");
		assert.equal(git("rev-parse", "HEAD^1"), before);
		assert.equal(git("rev-parse", "HEAD^2"), moved);
		assert.equal(git("log", "-1", "--format=%an <%ae>|%cn|%s"), `${CREW_COMMITTER.name} <${CREW_COMMITTER.email}>|${CREW_COMMITTER.name}|Merge origin/main into crew/j1 (crew)`);
		assert.equal(git("show", "HEAD:b.txt"), "b");
		assert.ok(["pre-merge-commit", "post-merge", "commit-msg"].every((h) => !existsSync(join(dir, `ran-${h}`))), "no repo hook ran");
		assert.equal(await a.mergeBase(dir, "HEAD", moved), moved);
		await assert.rejects(a.merge(dir, "HEAD", "m"), /refusing to merge HEAD/);
	});

	test("a conflict: the files and main's commits that touched them; a merge left for the worker, which crew's commit concludes", async () => {
		const { dir, git, onMain } = setup();
		const before = await jobBranch(dir, git);
		const base = git("rev-parse", "main");
		onMain("c.txt", "c\n", "unrelated");
		const moved = onMain("a.txt", "one\ntwo\nthree (main)\n", "change a on main");
		const a = new GitActions();
		await a.fetchBase(dir);
		assert.deepEqual(await a.mergeConflicts(dir, moved), ["a.txt"]);
		assert.deepEqual(await a.commitsTouching(dir, base, moved, ["a.txt"]), [`${moved.slice(0, 7)} change a on main`]);
		await a.merge(dir, moved, "Merge origin/main into crew/j1 (crew)", true);
		assert.match(readFileSync(join(dir, "a.txt"), "utf8"), /^<<<<<<< HEAD$/m, "the conflict waits in the file");
		await a.merge(dir, moved, "Merge origin/main into crew/j1 (crew)", true); // a resume: no second merge
		assert.equal(git("rev-parse", "HEAD"), before, "nothing committed yet");
		writeFileSync(join(dir, "a.txt"), "one\ntwo\nTHREE (job and main)\n"); // what the worker does
		assert.equal(await a.commitAll(dir, "Merge origin/main into crew/j1 (crew)"), true);
		assert.equal(git("rev-parse", "HEAD^1"), before);
		assert.equal(git("rev-parse", "HEAD^2"), moved);
		assert.equal(await a.isAncestor(dir, moved, git("rev-parse", "HEAD")), true);
	});

	/** Runs `use` with GH_TOKEN set, as crew has it, then restores it. */
	const withToken = async (use: () => Promise<void>) => {
		const was = process.env.GH_TOKEN;
		process.env.GH_TOKEN = "secret-123";
		try {
			await use();
		} finally {
			if (was === undefined) delete process.env.GH_TOKEN;
			else process.env.GH_TOKEN = was;
		}
	};

	test("a fetch runs no repo hook: a step's .git/hooks/reference-transaction never runs, nor sees the token", async () => {
		const { dir, git, onMain } = setup();
		await jobBranch(dir, git);
		const proof = join(tmp(), "pwned");
		writeFileSync(join(dir, ".git", "hooks", "reference-transaction"), `#!/bin/sh\necho "GH_TOKEN=$GH_TOKEN" >> "${proof}"\n`);
		chmodSync(join(dir, ".git", "hooks", "reference-transaction"), 0o755); // a hook file, no config change: the pin does not see it
		const moved = onMain("b.txt", "b\n", "add b");
		await withToken(async () => assert.equal((await new GitActions().fetchBase(dir)).sha, moved));
		assert.equal(existsSync(proof), false, "the hook ran");
	});

	test("a merge runs the tree's pinned filters with the normal environment: a Git LFS smudge may need its credentials", async () => {
		const { dir, git, onMain } = setup();
		const seen = join(tmp(), "seen");
		await jobBranch(dir, git, () => {
			writeFileSync(join(dir, ".gitattributes"), "*.txt filter=rec\n");
			git("add", ".gitattributes");
			git("commit", "-qm", "attributes");
			git("config", "filter.rec.smudge", `sh -c 'echo "[$GH_TOKEN]" >> "${seen}"; cat'`);
			git("config", "filter.rec.clean", "cat");
		});
		const moved = onMain("b.txt", "b\n", "add b");
		const a = new GitActions();
		await a.fetchBase(dir);
		await withToken(() => a.merge(dir, moved, "Merge origin/main into crew/j1 (crew)"));
		assert.match(readFileSync(seen, "utf8"), /^\[secret-123\]$/m, "the filter ran, with the environment it needs");
	});

	test("a merge left for the worker: a stale one of another commit is never taken for it; abortMerge undoes only crew's own", async () => {
		const { dir, git, onMain } = setup();
		await jobBranch(dir, git);
		const s1 = onMain("a.txt", "one\ntwo\nthree (main)\n", "change a on main");
		const a = new GitActions();
		await a.fetchBase(dir);
		await a.merge(dir, s1, "Merge s1", true);
		assert.deepEqual(await a.unmergedFiles(dir), ["a.txt"]);
		const s2 = onMain("d.txt", "d\n", "add d");
		await a.fetchBase(dir);
		await assert.rejects(a.merge(dir, s2, "Merge s2", true), /-> 128/, "git refuses: a merge is in progress");
		assert.equal(await a.abortMerge(dir, s2), false, "not the merge in the tree");
		assert.equal(await a.abortMerge(dir, s1), true);
		assert.deepEqual(await a.unmergedFiles(dir), []);
		assert.equal(git("status", "--porcelain"), "", "the tree is as before the merge");
		assert.equal(await a.abortMerge(dir, s1), false, "nothing left to abort");
	});

	/** A job stopped on a conflict with origin's main (`moved`), approved: its next worker round resolves it. */
	const resolveJob = (dir: string, start: string, moved: string, files = ["a.txt"]): Job =>
		({ id: "j1", repo: dir, branch: "crew/j1", round: 2, status: "working", syncedSha: start, syncMerge: { base: "main", sha: moved, files, round: 2 }, steps: [{ role: "worker", round: 1, status: "done", headBefore: start }] }) as Partial<Job> as Job;

	test("a resume before the resolve round's worker step was saved finds crew's merge waiting, and goes on", async () => {
		const { dir, git, onMain } = setup();
		const start = git("rev-parse", "main");
		await jobBranch(dir, git);
		const moved = onMain("a.txt", "one\ntwo\nthree (main)\n", "change a on main");
		const a = new GitActions();
		await a.fetchBase(dir);
		const job = resolveJob(dir, start, moved);
		assert.equal(await beforeWorker(a, job, () => {}), false);
		assert.equal(await a.mergeInProgress(dir), moved);
		// The process died here (or the sandbox would not start): no worker step was saved. A resume runs beforeWorker again.
		assert.equal(await beforeWorker(a, job, () => {}), false);
		assert.deepEqual([job.status, job.note, job.syncMerges], ["working", undefined, 1], "no stop, and one merge counted");
		assert.equal(await a.mergeInProgress(dir), moved);
	});

	test("a reject aborts the merge crew started; a merge a person started, maybe resolved, is left, and the note says so", async () => {
		const { dir, git, onMain } = setup();
		const start = git("rev-parse", "main");
		await jobBranch(dir, git);
		const moved = onMain("a.txt", "one\ntwo\nthree (main)\n", "change a on main");
		const a = new GitActions();
		await a.fetchBase(dir);
		const crews = resolveJob(dir, start, moved);
		await beforeWorker(a, crews, () => {});
		await abortSyncMerge(a, crews, () => {});
		assert.equal(await a.mergeInProgress(dir), undefined, "crew's merge is gone");
		assert.equal(git("status", "--porcelain"), "");
		const theirs = { ...resolveJob(dir, start, moved), note: "rejected by human" };
		assert.throws(() => git("merge", "-q", "origin/main"), "the person's merge conflicts");
		writeFileSync(join(dir, "a.txt"), "one\ntwo\nTHREE (resolved by hand)\n");
		await abortSyncMerge(a, theirs, () => {});
		assert.equal(await a.mergeInProgress(dir), moved, "their merge stays");
		assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "one\ntwo\nTHREE (resolved by hand)\n");
		assert.match(theirs.note ?? "", /^rejected by human; the checkout .* is still in the middle of a merge, which crew left as it is/);
	});

	test("a hand merge with conflict markers in a file crew did not see conflict is refused too", async () => {
		const { dir, git, onMain } = setup();
		const start = git("rev-parse", "main");
		await jobBranch(dir, git, () => {
			writeFileSync(join(dir, "c.txt"), "c (job)\n");
			git("add", "c.txt");
			git("commit", "-qm", "c on the job");
		});
		onMain("c.txt", "c (main)\n", "c on main");
		const moved = onMain("a.txt", "one\ntwo\nthree (main)\n", "change a on main");
		git("fetch", "-q", "origin");
		assert.throws(() => git("merge", "-q", "origin/main"));
		writeFileSync(join(dir, "a.txt"), "one\ntwo\nTHREE (both)\n"); // a.txt resolved, c.txt committed with its markers
		git("commit", "-qam", "merge main");
		const job = { ...resolveJob(dir, start, moved), status: "needs_human" } as Job;
		delete job.syncMerge!.round;
		await assert.rejects(afterSyncStop(new GitActions(), job, "reviewing"), /the merge you made still has conflict markers in c\.txt:/);
	});

	test("git 2.38 or later", () => {
		for (const v of ["git version 2.38.0", "git version 2.43.0.windows.1", "git version 3.0.1", "git version 2.39.3 (Apple Git-146)"]) assert.equal(gitTooOld(v), false, v);
		for (const v of ["git version 2.37.9", "git version 1.9.0", "no version"]) assert.equal(gitTooOld(v), true, v);
	});

	test("only local jobs sync: never a PR fix job or a CI job", () => {
		const job = { ci: undefined, pushTo: undefined } as Partial<Job> as Job;
		assert.equal(syncs(job), true);
		assert.equal(syncs({ ...job, pushTo: "feature/x" }), false);
		assert.equal(syncs({ ...job, pushTo: "feature/x", fixPr: 7, reviewComments: [{ id: 10 }] }), false, "a review fix is a PR fix job (#132)");
		assert.equal(syncs({ ...job, ci: { tier2Globs: [], tests: {} } }), false);
	});
});

describe("a real job keeps up with main (#131)", () => {
	/** Planner, a worker that edits a.txt (crew commits it), a reviewer that approves; `onReview` runs at each review. */
	const engine = (dir: string, onReview: (n: number) => void, calls: StepRequest[]): Engine => {
		let reviews = 0;
		return {
			async runStep(req) {
				calls.push(req);
				if (req.role === "worker" && calls.filter((c) => c.role === "worker").length === 1) writeFileSync(join(req.cwd, "a.txt"), "one\ntwo\nTHREE (job)\n");
				if (req.role === "reviewer") onReview(++reviews);
				return { text: req.role === "reviewer" ? "Verdict: APPROVE" : req.role === "planner" ? PLAN6 : "PLAN", cost: 0 };
			},
		};
	};

	test("review I4: the worktree crew makes for an off-base job gets a board job's setup: worktreeSetup runs, worktreeCopy copies, nothing else", async () => {
		const { dir, git } = setup();
		writeFileSync(join(dir, ".gitignore"), ".env\n.env.local\n");
		writeFileSync(join(dir, ".crew.json"), JSON.stringify({ worktreeSetup: ["touch", "setup-ran"], worktreeCopy: [".env.local"] }));
		git("add", ".");
		git("commit", "-qm", "setup");
		git("push", "-q", "origin", "main");
		writeFileSync(join(dir, ".env"), "SECRET=F-1\n");
		writeFileSync(join(dir, ".env.local"), "LOCAL=1\n");
		git("switch", "-q", "-c", "feature");
		const job = await new Crew(new Store(personHome()), engine(dir, () => {}, []), new GitActions(), () => DEFAULTS).start("edit a", dir);
		assert.notEqual(job.repo, dir);
		assert.ok(existsSync(join(job.repo, "setup-ran")), "worktreeSetup ran in the worktree");
		assert.equal(readFileSync(join(job.repo, ".env.local"), "utf8"), "LOCAL=1\n", "worktreeCopy copied what the person named");
		assert.equal(existsSync(join(job.repo, ".env")), false, "never a .env the person did not name");
		assert.doesNotMatch(job.note ?? "", /\.crew\.json sets no/, "nothing missing to report");
	});

	test("review minor: no origin and no local base: the job is cancelled, and the note says why", async () => {
		const { dir, git } = setup();
		git("remote", "remove", "origin");
		const crew = new Crew(new Store(personHome()), engine(dir, () => {}, []), new GitActions(), () => DEFAULTS);
		await assert.rejects(crew.start("t", dir, { base: "nowhere" }), /could not fetch nowhere from origin, and there is no local nowhere to start from/);
		const [job] = crew.store.list();
		assert.equal(job.status, "cancelled");
		assert.match(job.note ?? "", /^branch setup failed: could not fetch nowhere from origin, and there is no local nowhere to start from/);
		assert.equal(git("branch", "--show-current"), "main", "your checkout stays");
	});

	test("a failed fetch: the job starts from your local main, and its first note says so (#115)", async () => {
		const { dir, git } = setup();
		const local = git("rev-parse", "main");
		git("remote", "set-url", "origin", join(tmp(), "gone.git"));
		const crew = new Crew(new Store(personHome()), engine(dir, () => {}, []), new GitActions(), () => DEFAULTS);
		const job = await crew.start("t", dir);
		assert.equal(job.status, "awaiting_plan_approval");
		assert.match(job.note ?? "", new RegExp(`^could not fetch main from origin \\(fatal: .*\\): the job starts from your local main \\(${local.slice(0, 7)}\\)$`));
		assert.equal(job.startNote, undefined, "said once");
		assert.equal(git("branch", "--show-current"), job.branch);
	});

	test("your checkout off main, or behind it: the job runs in a worktree from origin/main, says so at its first stop, and never moves your checkout (#115)", async () => {
		const { dir, git, onMain } = setup();
		const mine = git("rev-parse", "main");
		const moved = onMain("b.txt", "b\n", "add b");
		git("switch", "-q", "-c", "feature");
		writeFileSync(join(dir, "notes.txt"), "my notes\n"); // uncommitted: no reason to refuse, the job does not run here
		const calls: StepRequest[] = [];
		const crew = new Crew(new Store(personHome()), engine(dir, () => {}, calls), new GitActions(), () => DEFAULTS);
		const started = await crew.start("edit a", dir);
		assert.equal(started.status, "awaiting_plan_approval", started.note ?? "(none)");
		assert.equal(started.baseRepo, dir);
		assert.notEqual(started.repo, dir);
		assert.equal(gitAt(started.repo)("rev-parse", "HEAD"), moved, "origin's latest main");
		assert.equal(started.syncedSha, moved);
		assert.equal(calls[0].cwd, started.repo, "the planner ran in the worktree");
		assert.match(started.note ?? "", new RegExp(`^your checkout is on feature, not main: the job starts from origin/main \\(${moved.slice(0, 7)}\\) in its own worktree; your checkout is untouched; \\.crew\\.json sets no worktreeSetup, so no dependencies are installed there, and no worktreeCopy, so no git-ignored file such as \\.env is copied$`));
		const job = await crew.approve(started.id);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		assert.doesNotMatch(job.note ?? "", /your checkout/, "only the first stop says it");
		assert.deepEqual([git("branch", "--show-current"), git("rev-parse", "main"), readFileSync(join(dir, "notes.txt"), "utf8"), readFileSync(join(dir, "a.txt"), "utf8")], ["feature", mine, "my notes\n", "one\ntwo\nthree\n"], "your checkout as you left it");
		git("switch", "-q", "main");
		const behind = await new Crew(new Store(personHome()), engine(dir, () => {}, []), new GitActions(), () => DEFAULTS).start("edit a", dir);
		assert.match(behind.note ?? "", /^your local main does not have origin\/main's latest commits: /);
		assert.equal(git("rev-parse", "main"), mine, "no fast-forward of your main");
	});

	test("main moves during the review: crew merges it, a worker round checks it, the reviewer reads only the job's change", async () => {
		const { dir, git, onMain } = setup();
		let moved = "";
		const calls: StepRequest[] = [];
		const crew = new Crew(new Store(personHome()), engine(dir, (n) => n === 1 && (moved = onMain("b.txt", "b\n", "add b")), calls), new GitActions(), () => DEFAULTS);
		const started = await crew.start("edit a", dir);
		assert.equal(started.status, "awaiting_plan_approval", started.note ?? "(none)");
		const start = git("rev-parse", "main");
		assert.equal(started.syncedSha, start);
		const job = await crew.approve(started.id);
		assert.equal(job.status, "awaiting_push_approval", `${job.note}`);
		assert.equal(job.syncedSha, moved);
		assert.equal(git("log", "-1", "--format=%P|%s"), `${git("rev-parse", "HEAD^1")} ${moved}|Merge origin/main into ${job.branch} (crew)`, "the merge is the head: the check round changed nothing");
		assert.equal(job.reviewedSha, git("rev-parse", "HEAD"));
		const reviews = calls.filter((c) => c.role === "reviewer");
		assert.match(reviews[0].prompt, new RegExp(`Review git diff ${start}\\.\\.\\.${job.branch}`));
		assert.match(reviews[1].prompt, new RegExp(`Review git diff ${moved}\\.\\.\\.${job.branch}`));
		assert.deepEqual(git("diff", "--name-only", `${moved}...${job.branch}`).split("\n"), ["a.txt"], "that diff is the job's change only");
	});

	test("a hand merge: approve refuses unresolved conflicts and leftover markers, then reviews the finished merge", async () => {
		const { dir, git, onMain } = setup();
		let moved = "";
		const calls: StepRequest[] = [];
		const crew = new Crew(new Store(personHome()), engine(dir, (n) => n === 1 && (moved = onMain("a.txt", "one\ntwo\nthree (main)\n", "change a on main")), calls), new GitActions(), () => DEFAULTS);
		let job = await crew.approve((await crew.start("edit a", dir)).id);
		assert.equal(job.status, "needs_human");
		git("fetch", "-q", "origin");
		assert.throws(() => git("merge", "-q", "origin/main"), "a person starts the merge; it conflicts");
		const head = git("rev-parse", "HEAD");
		job = await crew.approve(job.id);
		assert.equal(job.status, "needs_human");
		assert.equal(job.note, "a merge in the tree still has conflicts in a.txt: finish it (resolve, git add, commit) or abort it (git merge --abort) first, then approve");
		assert.equal(git("rev-parse", "HEAD"), head, "nothing committed");
		git("add", "a.txt"); // markers and all
		git("commit", "-q", "--no-edit");
		await assert.rejects(crew.approve(job.id), /the merge you made still has conflict markers in a\.txt/);
		writeFileSync(join(dir, "a.txt"), "one\ntwo\nTHREE (job and main)\n");
		git("commit", "-qam", "resolve");
		const reviews = calls.filter((c) => c.role === "reviewer").length;
		job = await crew.approve(job.id);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		assert.equal(calls.filter((c) => c.role === "reviewer").length, reviews + 1, "straight to the review");
		assert.equal(calls.filter((c) => c.role === "worker").length, 1, "no worker round");
		assert.equal(job.syncedSha, moved);
	});

	test("a worktree job (crew board) syncs too: the merge lands in its worktree, your checkout is untouched", async () => {
		const { dir, git, onMain } = setup();
		let moved = "";
		const calls: StepRequest[] = [];
		const crew = new Crew(new Store(personHome()), engine(dir, (n) => n === 1 && (moved = onMain("b.txt", "b\n", "add b")), calls), new GitActions(), () => DEFAULTS);
		const started = await crew.start("edit a", dir, { worktree: true });
		assert.notEqual(started.repo, dir, started.note); // a failed worktree setup says why in the job's note (#257)
		const job = await crew.approve(started.id);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		const wt = gitAt(job.repo);
		assert.equal(wt("log", "-1", "--format=%s"), `Merge origin/main into ${job.branch} (crew)`);
		assert.equal(wt("rev-parse", "HEAD^2"), moved);
		assert.equal(job.syncedSha, moved);
		assert.equal(git("branch", "--show-current"), "main");
		assert.equal(git("status", "--porcelain"), "");
	});

	test("main conflicts: needs_human with the file; approve: crew starts the merge, the worker resolves it, crew commits it, the reviewer checks it", async () => {
		const { dir, git, onMain } = setup();
		let moved = "";
		const calls: StepRequest[] = [];
		const base = engine(dir, (n) => n === 1 && (moved = onMain("a.txt", "one\ntwo\nthree (main)\n", "change a on main")), calls);
		const resolving: Engine = {
			async runStep(req) {
				if (req.role === "worker" && /have conflicts: a\.txt/.test(req.prompt)) {
					assert.match(readFileSync(join(req.cwd, "a.txt"), "utf8"), /^<<<<<<< /m, "crew started the merge before the round");
					writeFileSync(join(req.cwd, "a.txt"), "one\ntwo\nTHREE (job and main)\n");
				}
				return base.runStep(req);
			},
		};
		const crew = new Crew(new Store(personHome()), resolving, new GitActions(), () => DEFAULTS);
		let job = await crew.approve((await crew.start("edit a", dir)).id);
		assert.equal(job.status, "needs_human");
		assert.match(job.note ?? "", new RegExp(`origin/main moved to ${moved.slice(0, 7)} and conflicts with this branch in a\\.txt\\. Commits on main that touched them: ${moved.slice(0, 7)} change a on main\\.`));
		job = await crew.approve(job.id);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		assert.equal(git("log", "-1", "--format=%s|%an"), `Merge origin/main into ${job.branch} (crew)|${CREW_COMMITTER.name}`);
		assert.equal(git("rev-parse", "HEAD^2"), moved);
		assert.equal(git("show", "HEAD:a.txt"), "one\ntwo\nTHREE (job and main)");
		assert.equal(job.syncedSha, moved);
		assert.match(calls.filter((c) => c.role === "reviewer").at(-1)!.prompt, /a\.txt had conflicts, resolved in the merge commit/);
		assert.deepEqual(jobMetrics(job).touches, { plan: 1, conflict: 1 }, "the hold records its own stop: the approve after it is a conflict touch (#177)");
	});
});
