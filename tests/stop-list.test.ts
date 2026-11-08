import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { localPlanStop, unattendedPushStop } from "../src/flow-stops.ts";
import { type FileChange, needsPerson } from "../src/list-stops.ts";
import { boardJobOptions } from "../src/board-cli.ts";
import { checkSettings, resolveRunOptions } from "../src/settings.ts";
import type { Actions, Job } from "../src/types.ts";

/** #188, ADR 0024: one exact stop list for every unattended change, and the skips on by default with a gate. */
const tmp = mkdtempSync(join(tmpdir(), "crew-stop-list-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const home = (settings?: object): string => {
	const d = join(tmp, `home${n++}`);
	mkdirSync(d);
	if (settings) writeFileSync(join(d, "settings.json"), JSON.stringify(settings));
	return d;
};
const job = (over: Partial<Job> = {}): Job => ({ id: "j202611080000abcd", task: "t", repo: join(tmp, "repo"), branch: "b", status: "reviewing", round: 1, steps: [{ role: "worker", round: 1, sessionId: "s", model: "m", status: "done", startedAt: "", cost: 0, headBefore: "a" }], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", riskMap: {}, ...over });
const f = (path: string, o: Partial<FileChange> = {}): FileChange => ({ path, status: "modified", removed: 0, ...o });
const push = (files: FileChange[], j = job(), h = home()) => unattendedPushStop({ diffChanges: async () => files } as unknown as Actions, j, "b".repeat(40), false, h);

describe("the stop list: each entry stops an unattended push, with its reason (#188)", () => {
	const cases: [string, FileChange[], RegExp][] = [
		["a Tier 2 path", [f("src/auth/login.ts")], /a Tier 2 path from crew's built-in list \(src\/auth\/login\.ts\)/],
		[".env", [f(".env")], /a \.env file/],
		[".env in a folder", [f("web/.env.local", { status: "added" })], /a \.env file/],
		["a private key", [f("deploy/id_rsa", { status: "added" })], /looks like a secret \(.*\) \(deploy\/id_rsa\)/],
		["a certificate", [f("certs/server.pem")], /looks like a secret/],
		["credentials", [f("config/credentials.json")], /looks like a secret/],
		["a service account", [f("gcp-service-account.json")], /looks like a secret/],
		["Terraform state", [f("infra/terraform.tfstate")], /looks like a secret/],
		["a deleted file", [f("src/old.ts", { status: "deleted", removed: 3 })], /a file deleted that the plan does not name.*\(src\/old\.ts\)/],
		["CI config", [f(".github/workflows/ci.yml")], /CI config, package\.json or a lockfile/],
		["a lockfile", [f("web/pnpm-lock.yaml")], /CI config, package\.json or a lockfile/],
		["a Cargo manifest", [f("Cargo.toml")], /CI config, package\.json or a lockfile \(Cargo\.toml\)/],
		["go.sum", [f("svc/go.sum")], /lockfile \(svc\/go\.sum\)/],
		["requirements", [f("requirements-dev.txt")], /lockfile \(requirements-dev\.txt\)/],
		["a Gemfile.lock", [f("Gemfile.lock")], /lockfile/],
		["a migration", [f("db/migrations/0042_add_users.sql", { status: "added" })], /a database migration \(db\/migrations\/0042_add_users\.sql\)/],
		["a Rails migration", [f("db/migrate/20261108_x.rb", { status: "added" })], /a database migration/],
		["an Alembic version", [f("alembic/versions/abc.py", { status: "added" })], /a database migration/],
		["a diff over the size limit", [f("src/big.ts", { added: 1990, removed: 11 })], /over the size limit \(maxChangedLines\) \(2001 lines changed, the limit is 2000\)/],
	];
	for (const [what, files, note] of cases) {
		test(what, async () => {
			const stop = await push(files);
			assert.match(stop ?? "", note);
			assert.match(stop ?? "", /^stop list: .*: a person decides$/, "a call at once (#182), named as the stop list");
		});
	}

	test("a clean change needs no person", async () => {
		assert.equal(await push([f("src/a.ts", { added: 40, removed: 10 }), f("docs/a.md", { status: "added", added: 20 })]), undefined);
	});

	test("the size limit is maxChangedLines in settings.json, by hand only", async () => {
		assert.equal(await push([f("src/big.ts", { added: 2500 })], job(), home({ maxChangedLines: 3000 })), undefined);
		assert.match((await push([f("src/a.ts", { added: 60 })], job(), home({ maxChangedLines: 50 }))) ?? "", /60 lines changed, the limit is 50/);
		assert.throws(() => checkSettings({ maxChangedLines: 0 }), /maxChangedLines must be a whole number from 1 to 100000/);
		assert.throws(() => checkSettings({ repos: { [join(tmp, "repo")]: { maxChangedLines: 9 } } }), /maxChangedLines cannot be set for one folder/);
	});

	test("a deletion the plan names stopped at the plan, so the push does not ask again; one it does not name stops", async () => {
		const plan = "| # | Step | Files | Test | Tier |\n|---|---|---|---|---|\n| 1 | Drop the old page | src/old.ts (deleted) | x | 1 |";
		const j = job({ skipPlanApproval: true, steps: [{ role: "planner", round: 1, sessionId: "p", model: "m", status: "done", startedAt: "", cost: 0, output: plan }, ...job().steps] });
		assert.match(localPlanStop(j, plan, home())?.note ?? "", /stop list: a file deleted that the plan does not name.*\(src\/old\.ts\)/, "the plan check of a job that skips its plan");
		assert.equal(needsPerson(j, [f("src/old.ts", { status: "deleted", removed: 5 })], home(), "push", plan), undefined);
		assert.match(needsPerson(j, [f("src/other.ts", { status: "deleted", removed: 5 })], home(), "push", plan) ?? "", /\(src\/other\.ts\)/);
	});

	test("a plan a person reads is not checked against the list: they read it", () => {
		const plan = "| # | Step | Files | Test | Tier |\n|---|---|---|---|---|\n| 1 | Bump | Cargo.toml | x | 1 |";
		assert.deepEqual(localPlanStop(job(), plan, home()), { status: "awaiting_plan_approval" });
		assert.match(localPlanStop(job({ skipPlanApproval: true }), plan, home())?.note ?? "", /stop list: CI config, package\.json or a lockfile \(Cargo\.toml\)/);
	});

	test("a list run's job keeps its own name for the stop", () => {
		assert.match(needsPerson(job({ listRun: "l202611080000abcd" }), [f(".env")], home(), "push") ?? "", /^list run stop: /);
	});

	test("the stop list cannot be loosened from .crew.json: it reads only settings.json", () => {
		const repo = join(tmp, "repo-crewjson");
		mkdirSync(repo);
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ maxChangedLines: 100000 }));
		assert.match(needsPerson(job({ repo }), [f("src/big.ts", { added: 2500 })], home(), "push") ?? "", /the limit is 2000/);
	});
});

describe("the skips are on by default for a local job with a gate (#188)", () => {
	test("New job skips both; no gate skips none; a board job takes none from the default", () => {
		assert.deepEqual(resolveRunOptions({}, {}), { skipPlanApproval: true, skipPushApproval: true });
		assert.deepEqual(resolveRunOptions({}, {}, true), {});
		assert.deepEqual(boardJobOptions({}, ["--issue", "7"], false), {});
		assert.deepEqual(boardJobOptions({}, ["--max", "2"], false), {});
	});
});
