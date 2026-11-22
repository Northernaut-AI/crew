import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { GitActions, gitIn } from "../src/actions.ts";
import { pinConfig } from "../src/git-guard.ts";
import { STRAY_FILES, strayCopyNote, strayReason } from "../src/stray-copy.ts";
import type { Job, Step } from "../src/types.ts";
import { makeJob } from "./fake-job.ts";
import { tempDir } from "./helpers/temp.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();
const write = (root: string, path: string) => {
	mkdirSync(join(root, path, ".."), { recursive: true });
	writeFileSync(join(root, path), "x\n");
};

describe("a copy of a repo left in the job tree is not committed (#388)", () => {
	test("strayReason: its own package.json next to src/ or tests/, or more than STRAY_FILES files", () => {
		assert.equal(strayReason(".base-check", [".base-check/package.json", ".base-check/src/a.ts"]), "its own package.json and src/, 2 files");
		assert.equal(strayReason("copy", ["copy/package.json", "copy/tests/a.test.ts"]), "its own package.json and tests/, 2 files");
		assert.equal(strayReason("docs", ["docs/package.json", "docs/readme.md"]), undefined, "a package.json alone is no repo copy");
		assert.equal(strayReason("lib", ["lib/src/a.ts", "lib/tests/a.ts"]), undefined, "no package.json, few files");
		const many = Array.from({ length: STRAY_FILES + 1 }, (_, i) => `out/f${i}.txt`);
		assert.equal(strayReason("out", many), `${STRAY_FILES + 1} files`);
		assert.equal(strayReason("out", many.slice(1)), undefined, `${STRAY_FILES} files is still a change`);
		assert.equal(strayReason("tmp", ["tmp/base/package.json", "tmp/base/tests/a.ts"]), "its own base/package.json and base/tests/, 2 files", "a copy one folder down in a new folder");
		assert.equal(strayReason("tmp", ["tmp/base/package.json", "tmp/src/a.ts"]), undefined, "src/ next to another folder's package.json is no copy");
	});

	test("GitActions.untrackedFolders and the note: only new folders, not one the plan names", async () => {
		const root = tempDir("crew-stray-");
		const dir = join(root, "r");
		git(root, "init", "-q", "-b", "main", dir);
		write(dir, "src/a.ts");
		git(dir, "add", ".");
		git(dir, "commit", "-qm", "init");
		await pinConfig(gitIn, dir);
		write(dir, ".base-check/package.json");
		write(dir, ".base-check/src/a.ts");
		write(dir, ".base-check/tests/a.test.ts");
		write(dir, "src/new.ts"); // a new file in a tracked folder: no new folder
		write(dir, "notes/a.md");
		const a = new GitActions();
		const folders = await a.untrackedFolders(dir);
		assert.deepEqual(folders.map((f) => f.dir).sort(), [".base-check", "notes"]);
		assert.equal(folders.find((f) => f.dir === ".base-check")?.files.length, 3);
		const job = (plan = ""): Pick<Job, "repo" | "steps"> => ({ repo: dir, steps: plan ? [{ role: "planner", round: 1, sessionId: "s", model: "m", status: "done", startedAt: "", cost: 0, output: plan } as Step] : [] });
		const note = await strayCopyNote(a, job());
		assert.equal(note, "a step left what looks like a copy of a repo in the job tree, not named by the plan: .base-check/ (its own package.json and src/, 3 files). Crew did not commit it. Delete it, list it in .git/info/exclude if it is yours, or commit it yourself if the job needs it; then approve");
		const plan = "| # | Step | Files | Test | Tier | Done when |\n| --- | --- | --- | --- | --- | --- |\n| 1 | Add the package | .base-check/package.json | t | 1 | done |";
		assert.equal(await strayCopyNote(a, job(plan)), undefined, "a folder the plan names is the job's work");
		assert.equal(await strayCopyNote({}, job()), undefined, "actions with no untrackedFolders check nothing");
		const parent = "| # | Step | Files | Test | Tier | Done when |\n| --- | --- | --- | --- | --- | --- |\n| 1 | Add a package | packages/ | t | 1 | done |";
		const pkg = { async untrackedFolders() { return [{ dir: "packages/new", files: ["packages/new/package.json", "packages/new/src/a.ts"] }]; } };
		assert.equal(await strayCopyNote(pkg, job(parent)), undefined, "a folder the plan names holds it");
		assert.match((await strayCopyNote(pkg, job(), "resume the job")) ?? "", /; then resume the job$/);
	});

	test("the job stops before crew's job commit, with the folder in the note", async () => {
		const m = makeJob({ rounds: [{ edit: true }], start: { skipPlanApproval: true, skipPushApproval: true } });
		Object.assign(m.a, { async untrackedFolders() { return [{ dir: ".base-check", files: [".base-check/package.json", ".base-check/src/a.ts"] }]; } });
		const job = await m.run();
		assert.equal(job.status, "needs_human");
		assert.equal(job.stopCause, "branch");
		assert.match(job.note ?? "", /\.base-check\/ \(its own package\.json and src\/, 2 files\)\. Crew did not commit it/);
		assert.equal(m.a.commits, 0, "nothing committed");
		const again = await m.crew.approve(job.id);
		assert.equal(again.status, "needs_human", "an approve with the copy still there does not commit it");
		assert.match(again.note ?? "", /\.base-check\/ .*Crew did not commit it/);
		assert.equal(m.a.commits, 0);
		Object.assign(m.a, { async untrackedFolders() { return []; } }); // the person deleted it
		const done = await m.crew.approve(job.id);
		assert.notEqual(done.status, "needs_human");
		assert.equal(m.a.commits, 1, "now the worker's change is committed");
	});

	test("headless: crew does not go on into a commit of the copy; the job ends for a person to look at", async () => {
		const m = makeJob({ rounds: [{ edit: true }], settings: { headless: true }, start: { skipPlanApproval: true, skipPushApproval: true } });
		Object.assign(m.a, { async untrackedFolders() { return [{ dir: ".base-check", files: [".base-check/package.json", ".base-check/src/a.ts"] }]; } });
		const job = await m.run();
		assert.equal(m.a.commits, 0, "headless go-on committed nothing");
		assert.ok(["needs_human", "failed"].includes(job.status), job.status);
		assert.match(job.note ?? "", /\.base-check\//);
	});
});
