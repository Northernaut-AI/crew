import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { Crew } from "../src/flow.ts";
import { newJob } from "../src/flow-new-job.ts";
import { fileEnhancementsNow, issuesLine, MAX_ENHANCEMENTS_PER_JOB } from "../src/issues.ts";
import { checkSettings, resolveRunOptions, updateSettings } from "../src/settings.ts";
import { Store } from "../src/store.ts";
import type { IssueRef, Job } from "../src/types.ts";
import { PLAN6, type Reply, ScriptEngine, TinyActions } from "./fake-crew.ts";
import { FakeDocker } from "./fake-docker.ts";

/** #118: with fileEnhancements, a step's ideas are filed right after the step, labelled enhancement; bugs wait for the stop. */

type Item = { kind: "bug" | "enhancement"; title: string; where: string };
const block = (items: Item[]) => `Report.\n\`\`\`crew-issues\n${JSON.stringify(items.map((i) => ({ ...i, impact: "what breaks", fix: "what to do" })))}\n\`\`\`\n`;
const idea = (n: number, where = `src/a${n}.ts:${n}`): Item => ({ kind: "enhancement", title: `Idea number ${n}`, where });

/** Records every issue crew files, in order, with its label; can fail, and can answer searches. */
class FilingActions extends TinyActions {
	filed: { title: string; label?: string }[] = [];
	titles = new Map<string, string>();
	open: IssueRef[] = [];
	fail?: string;
	override async findIssue(_repo?: string, title?: string) {
		return this.titles.get(title!);
	}
	override async createIssue(_repo?: string, title?: string, _body?: string, label?: string) {
		if (this.fail) throw new Error(`gh issue create --title=${title} -> 1: ${this.fail}`);
		this.filed.push({ title: title!, ...(label ? { label } : {}) });
		return `https://github.com/o/r/issues/${100 + this.filed.length}`;
	}
	async searchIssues(_repo: string, o: { kind: string; state: string; search?: string }) {
		return o.kind === "issue" && o.state === "open" ? this.open : []; // GitHub's search is loose: crew checks the place itself
	}
}

function crewWith(replies: Record<string, Reply[]>) {
	const home = mkdtempSync(join(tmpdir(), "crew-ideas-"));
	const engine = new ScriptEngine(replies);
	const actions = new FilingActions();
	engine.actions = actions;
	const store = new Store(home);
	return { store, engine, actions, crew: new Crew(store, engine, actions, () => DEFAULTS, undefined, new FakeDocker()) };
}

describe("ideas filed while the job runs (#118)", () => {
	test("an idea is filed right after its step, labelled enhancement; a bug waits for the stop", async () => {
		const c = crewWith({ planner: [block([idea(1), { kind: "bug", title: "A bug found early", where: "src/b.ts:3" }])], worker: ["done"], reviewer: ["Verdict: APPROVE"] });
		let job = await c.crew.start("t", "/repo", { fileEnhancements: true });
		assert.equal(job.status, "awaiting_plan_approval");
		assert.deepEqual(c.actions.filed, [{ title: "Idea number 1", label: "enhancement" }], "filed before any person approved the plan, the bug not yet");
		assert.equal(job.findings?.find((f) => f.kind === "bug")?.issueUrl, undefined);
		job = await c.crew.approve(job.id);
		assert.equal(job.status, "awaiting_push_approval", job.note);
		assert.deepEqual(c.actions.filed.map((f) => f.label), ["enhancement", "bug"], "the bug at the stop, and the idea not twice");
	});

	test("off by default: ideas wait for the stop, as before", async () => {
		const c = crewWith({ planner: [block([idea(1)])] });
		const job = await c.crew.start("t", "/repo");
		assert.equal(job.fileEnhancements, undefined);
		assert.deepEqual(c.actions.filed, []);
		assert.equal(resolveRunOptions({}, {}).fileEnhancements, undefined);
	});

	test("a rejected job keeps what was filed, and nothing is filed again", async () => {
		const c = crewWith({ planner: [block([idea(1), idea(2)])] });
		const job = await c.crew.start("t", "/repo", { fileEnhancements: true });
		const rejected = await c.crew.reject(job.id);
		assert.equal(rejected.status, "cancelled");
		assert.deepEqual(rejected.findings?.map((f) => f.issueUrl), ["https://github.com/o/r/issues/101", "https://github.com/o/r/issues/102"]);
		await c.crew.fileIssues(job.id);
		assert.equal(c.actions.filed.length, 2, "crew issues --file finds nothing left");
	});

	test("an open issue with the same title, or at the same place, is not filed again", async () => {
		const c = crewWith({ planner: [block([idea(1), idea(2, "src/x.ts:9"), idea(3)])] });
		c.actions.titles.set("Idea number 1", "https://github.com/o/r/issues/7");
		c.actions.open = [{ kind: "issue", number: 8, title: "Other words for idea two", url: "https://github.com/o/r/issues/8", state: "OPEN", body: "## Where\n\n- `src/x.ts:9`\n" }];
		const job = await c.crew.start("t", "/repo", { fileEnhancements: true });
		assert.deepEqual(c.actions.filed.map((f) => f.title), ["Idea number 3"]);
		assert.deepEqual(job.findings?.map((f) => [f.issueUrl, !!f.duplicate]), [["https://github.com/o/r/issues/7", true], ["https://github.com/o/r/issues/8", true], ["https://github.com/o/r/issues/101", false]]);
	});

	test("at most 10 in one pass and 20 in one job: a loop cannot flood the tracker", async () => {
		const many = (from: number, n: number) => block(Array.from({ length: n }, (_, i) => idea(from + i)));
		const c = crewWith({ planner: [`${PLAN6}\n${many(1, 12)}`], worker: [many(13, 6), many(19, 6)], reviewer: ["Verdict: REQUEST CHANGES\n[must] fix it", "Verdict: APPROVE"] });
		let job = await c.crew.start("t", "/repo", { fileEnhancements: true, noIssues: false });
		assert.equal(c.actions.filed.length, 10, "one pass");
		job = await c.crew.approve(job.id);
		assert.equal(MAX_ENHANCEMENTS_PER_JOB, 20);
		assert.equal(c.actions.filed.filter((f) => f.label === "enhancement").length, 20, "the cap for the job");
		assert.equal((job.findings ?? []).filter((f) => !f.issueUrl).length, 4, "also the stop's filing keeps to the cap: the rest wait for a person");
		await c.crew.fileIssues(job.id);
		assert.equal(c.actions.filed.length, 24, "a person's crew issues --file still files them");
	});

	test("never from a CI job unless ci.fileIssues, never with noIssues", async () => {
		const actions = new FilingActions();
		const base = { id: "j1", task: "t", repo: "/r", branch: "b", status: "working", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", fileEnhancements: true, findings: [{ kind: "enhancement", title: "Idea number 1", where: "a.ts:1", impact: "x", fix: "y" }] } as Job;
		await fileEnhancementsNow(actions, { ...base, ci: { tier2Globs: [], tests: {} } }, () => {});
		await fileEnhancementsNow(actions, { ...base, noIssues: true }, () => {});
		assert.deepEqual(actions.filed, []);
		await fileEnhancementsNow(actions, { ...base, ci: { tier2Globs: [], tests: {}, fileIssues: true } }, () => {});
		assert.equal(actions.filed.length, 1);
	});

	test("a failed gh issue create is shown on the job, and tried again after the next step", async () => {
		const c = crewWith({ planner: [block([idea(1)])], worker: ["done"], reviewer: ["Verdict: APPROVE"] });
		c.actions.fail = "could not add label: 'enhancement' not found";
		let job = await c.crew.start("t", "/repo", { fileEnhancements: true });
		const f = job.findings![0];
		assert.match(f.error ?? "", /gh exit 1: could not add label/);
		assert.match(issuesLine(job) ?? "", /1 not filed, first error: gh exit 1: could not add label/, "crew status and the job page keep it, after the stop's own note");
		delete c.actions.fail;
		job = await c.crew.approve(job.id);
		assert.equal(job.findings![0].issueUrl, "https://github.com/o/r/issues/101");
	});
});

describe("the fileEnhancements setting (#118)", () => {
	test("settings.json only, a boolean; the flag beats it; a job that files nothing files no idea", () => {
		assert.throws(() => checkSettings({ fileEnhancements: 1 }), /fileEnhancements must be true or false/);
		assert.equal(resolveRunOptions({ fileEnhancements: true }, {}).fileEnhancements, true);
		assert.equal(resolveRunOptions({ fileEnhancements: true }, { fileEnhancements: false }).fileEnhancements, undefined);
		assert.equal(resolveRunOptions({}, { fileEnhancements: true }).fileEnhancements, true);
		assert.equal(resolveRunOptions({ fileEnhancements: true }, { noIssues: true }).fileEnhancements, undefined);
		assert.equal(resolveRunOptions({ fileEnhancements: true, fileIssues: false }, {}).fileEnhancements, undefined);
		assert.deepEqual(updateSettings({}, { fileEnhancements: true }), { fileEnhancements: true });
	});
});

describe("review fixes for ideas filed right away (#118)", () => {
	const job = (o: Partial<Job> = {}) => ({ id: "j1", task: "t", repo: "/r", branch: "b", status: "working", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", fileEnhancements: true, ...o }) as Job;
	const open = (where: string): IssueRef => ({ kind: "issue", number: 8, title: "Other words", url: "https://github.com/o/r/issues/8", state: "OPEN", body: `## Where\n\n- \`${where}\`\n` });

	test("the same-place check is for automatic idea filing only: a bug at the stop files as before", async () => {
		const c = crewWith({ planner: [block([{ kind: "bug", title: "A bug at the same place", where: "src/x.ts:9" }])], worker: ["done"], reviewer: ["Verdict: APPROVE"] });
		c.actions.open = [open("src/x.ts:9")];
		const j = await c.crew.approve((await c.crew.start("t", "/repo", { fileEnhancements: true })).id);
		assert.equal(j.status, "awaiting_push_approval");
		assert.deepEqual(c.actions.filed, [{ title: "A bug at the same place", label: "bug" }]);
	});

	test("file:line matches on a boundary: src/a.ts:1 is not src/a.ts:12", async () => {
		const actions = new FilingActions();
		actions.open = [open("src/a.ts:12")];
		await fileEnhancementsNow(actions, job({ findings: [{ kind: "enhancement", title: "Idea at line one", where: "src/a.ts:1", impact: "x", fix: "y" }] }), () => {});
		assert.deepEqual(actions.filed.map((f) => f.title), ["Idea at line one"]);
		const same = new FilingActions();
		same.open = [open("src/a.ts:1")];
		const j = job({ findings: [{ kind: "enhancement", title: "Idea at line one", where: "src/a.ts:1", impact: "x", fix: "y" }] });
		await fileEnhancementsNow(same, j, () => {});
		assert.deepEqual(same.filed, []);
		assert.equal(j.findings![0].issueUrl, "https://github.com/o/r/issues/8");
	});

	test("a reject while the step ran files nothing more", async () => {
		const actions = new FilingActions();
		let saved = 0;
		await fileEnhancementsNow(actions, job({ findings: [{ kind: "enhancement", title: "Idea number 1", where: "a.ts:1", impact: "x", fix: "y" }] }), () => saved++, true);
		assert.deepEqual(actions.filed, []);
		assert.equal(saved, 1, "the job is still saved");
	});

	test("refused with no permission gate, as the duplicate check is", () => {
		assert.throws(() => resolveRunOptions({ fileEnhancements: true }, {}, true), /Turn off File ideas right away in the panel's Settings/);
		assert.throws(() => resolveRunOptions({}, { fileEnhancements: true }, true), /needs the permission gate/);
		assert.equal(resolveRunOptions({ fileEnhancements: true }, { noIssues: true }, true).fileEnhancements, undefined, "a job that files nothing needs no gate for it");
	});

	test("never saved on a CI job", () => {
		const dir = mkdtempSync(join(tmpdir(), "crew-ideas-ci-"));
		assert.equal(newJob("t", dir, DEFAULTS, { fileEnhancements: true, ci: {} }, dir).fileEnhancements, undefined);
		assert.equal(newJob("t", dir, DEFAULTS, { fileEnhancements: true }, dir).fileEnhancements, true);
	});
});

