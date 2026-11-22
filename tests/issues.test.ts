import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, test } from "node:test";
import { GitActions } from "../src/actions.ts";
import { DEFAULTS } from "../src/config.ts";
import { Crew } from "../src/flow.ts";
import { heldBranch } from "../src/branch-hold.ts";
import { addFindings, fileFindings, findingBranch, findingDependency, issueBody, issuesLine, parseFindings, pendingFindings, withoutFindings } from "../src/issues.ts";
import { plannerPrompt, reproducerPrompt, reviewerPrompt, workerPrompt } from "../src/prompts.ts";
import { Store } from "../src/store.ts";
import type { Actions, Engine, Finding, Job, StepRequest, StepResult } from "../src/types.ts";
import { PLAN6 } from "./fake-crew.ts";
import { tempDir } from "./helpers/temp.ts";

const home = tempDir("crew-issues-");

const block = (items: unknown) => `\`\`\`crew-issues\n${JSON.stringify(items)}\n\`\`\``;
const good = { kind: "bug", title: "Totals round down", where: "src/cart.ts:12", impact: "Carts of 3 items show the wrong total.", fix: "Round after summing." };
const job = (findings: Finding[] = []) => ({ id: "j1", repo: "/repo", findings }) as Job;
const finding = (title: string, extra: Partial<Finding> = {}): Finding => ({ ...good, kind: "bug", title, ...extra });

describe("reading issue blocks", () => {
	test("a valid block becomes findings; text without a block has none", () => {
		const { findings, problems } = parseFindings(`Report.\n\n${block([good])}\n\nVerdict: APPROVE`);
		assert.deepEqual(findings, [good]);
		assert.deepEqual(problems, []);
		assert.deepEqual(parseFindings("Report only."), { findings: [], problems: [] });
	});

	test("a bad item is reported, never filed, and the good ones in the block survive", () => {
		const bad: [unknown, RegExp][] = [
			[{ ...good, kind: "question" }, /kind/],
			[{ ...good, title: "" }, /title/],
			[{ ...good, title: "x".repeat(121) }, /title/],
			[{ ...good, title: "two\nlines" }, /title/],
			[{ ...good, where: "src/cart.ts" }, /where/],
			[{ ...good, where: "somewhere in the cart" }, /where/],
			[{ ...good, impact: "  " }, /impact/],
			[{ ...good, fix: 7 }, /fix/],
			["not an object", /object/],
		];
		for (const [item, why] of bad) {
			const { findings, problems } = parseFindings(block([item, good]));
			assert.deepEqual(findings, [good], JSON.stringify(item));
			assert.equal(problems.length, 1, JSON.stringify(item));
			assert.match(problems[0], why);
		}
	});

	test("a block that is not a JSON array is reported", () => {
		assert.match(parseFindings("```crew-issues\n{nope\n```").problems[0], /JSON/);
		assert.match(parseFindings(block(good)).problems[0], /array/);
	});

	test("a block cut off with no closing fence is reported and removed", () => {
		const text = 'Report.\n\n```crew-issues\n[{"kind":"bug"';
		assert.match(parseFindings(text).problems[0], /JSON/);
		assert.equal(withoutFindings(text), "Report.");
	});

	test("where takes several file:line references and ranges", () => {
		assert.equal(parseFindings(block([{ ...good, where: "src/a.ts:1, src/b.ts:2-9" }])).findings.length, 1);
	});

	test("withoutFindings keeps the report around every block", () => {
		assert.equal(withoutFindings(`Before\n${block([good])}\nAfter\n${block([good])}\nEnd`), "Before\nAfter\nEnd");
		assert.equal(withoutFindings("No block\n"), "No block");
	});

	test("secrets and personal data never reach a finding", () => {
		const leaky = {
			...good,
			title: "Token ghp_abcdefghijklmnopqrstuvwxyz012345 leaks",
			where: "/Users/alex/app/src/a.ts:1",
			impact: "API_KEY=hunter2 and Bearer abc.def.ghi go to alex@example.com from /Users/alex/app. @someone saw it. Closes #4",
			fix: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\nRotate it. sk-abcdefghijklmnopqrstuvwxyz",
		};
		const [f] = parseFindings(block([leaky])).findings;
		const text = JSON.stringify(f);
		for (const leak of ["ghp_", "hunter2", "abc.def.ghi", "alex", "BEGIN PRIVATE", "sk-abc"]) assert.ok(!text.includes(leak), leak);
		assert.match(f.impact, /@\u200bsomeone/);
		assert.match(f.impact, /Closes `#4`/);
		assert.equal(f.where, "~/app/src/a.ts:1");
	});

	test("addFindings keeps one finding per title, across steps, and saves problems", () => {
		const j = job();
		addFindings(j, block([good]));
		addFindings(j, block([{ ...good, title: "  TOTALS round DOWN ", fix: "Other words." }, { ...good, title: "Another bug here", where: "src/other.ts:9" }]));
		addFindings(j, "```crew-issues\nnope\n```");
		assert.deepEqual(j.findings!.map((f) => f.title), ["Totals round down", "Another bug here"]);
		assert.equal(j.findings![0].fix, good.fix);
		assert.equal(j.findingProblems!.length, 1);
	});
});

describe("filing", () => {
	const fake = (o: { existing?: Record<string, string>; fail?: (title: string) => string | undefined } = {}) => {
		const created: { repo: string; title: string; body: string; label: string }[] = [];
		const order: string[] = [];
		return {
			created, order,
			findIssue: async (_repo: string, title: string) => {
				order.push(`find ${title}`);
				return o.existing?.[title];
			},
			createIssue: async (repo: string, title: string, body: string, label: string) => {
				order.push(`create ${title}`);
				const why = o.fail?.(title);
				if (why) throw new Error(why);
				created.push({ repo, title, body, label });
				return `https://github.com/o/r/issues/${created.length + 10}`;
			},
		};
	};

	test("the body has where, repro or impact, and the fix; no tool branding", () => {
		const body = issueBody(finding("A bug here", { where: "src/a.ts:1, src/b.ts:2" }), "j1");
		for (const part of ["`src/a.ts:1`", "`src/b.ts:2`", "## Repro / impact", good.impact, "## Suggested fix", good.fix, "`j1`"]) assert.ok(body.includes(part), part);
		assert.doesNotMatch(body, /claude|anthropic/i);
	});

	test("searches first, labels by kind, keeps the url and saves after each", async () => {
		const a = fake();
		const j = job([finding("Bug one"), finding("Idea two", { kind: "enhancement" })]);
		let saves = 0;
		assert.equal(await fileFindings(a, j, () => saves++), undefined);
		assert.deepEqual(a.order, ["find Bug one", "create Bug one", "find Idea two", "create Idea two"]);
		assert.deepEqual(a.created.map((c) => c.label), ["bug", "enhancement"]);
		assert.equal(j.findings![0].issueUrl, "https://github.com/o/r/issues/11");
		assert.equal(saves, 2);
	});

	test("#223: an origin that is no GitHub host files nothing and calls no gh; the note says why, and a GitHub origin still files", async () => {
		const hosts = async () => ["github.com", "ghe.example.com"];
		for (const pushUrl of ["https://gitlab.com/o/r.git", "git@bitbucket.org:o/r.git", "/srv/git/r.git"]) {
			const a = { ...fake(), githubHosts: hosts, sshHost: async (h: string) => h };
			const j = { ...job([finding("Bug one")]), pushUrl };
			const note = await fileFindings(a, j, () => {});
			assert.deepEqual(a.order, [], `${pushUrl}: no gh call`);
			assert.match(note ?? "", /^Issues not filed: 1 issue\(s\): origin is not a GitHub host, so file them by hand/);
			assert.doesNotMatch(note ?? "", /Retry/, "a retry could never work");
		}
		const lfs = { ...fake(), githubHosts: hosts, originUrls: async () => ["https://gitlab.example.com/o/r.git"] }; // a Git LFS job saves no push URL
		assert.match((await fileFindings(lfs, job([finding("Bug one")]), () => {})) ?? "", /origin is not a GitHub host/);
		const ghe = { ...fake(), githubHosts: hosts };
		assert.equal(await fileFindings(ghe, { ...job([finding("Bug one")]), pushUrl: "https://ghe.example.com/o/r.git" }, () => {}), undefined);
		const unknown = { ...fake(), githubHosts: async () => undefined };
		assert.equal(await fileFindings(unknown, { ...job([finding("Bug one")]), pushUrl: "https://gitlab.com/o/r.git" }, () => {}), undefined, "gh cannot list its hosts: gh decides, as before");
	});

	test("an existing issue with the same title is linked, not filed again", async () => {
		const a = fake({ existing: { "Bug one": "https://github.com/o/r/issues/3" } });
		const j = job([finding("Bug one")]);
		await fileFindings(a, j, () => {});
		assert.equal(a.created.length, 0);
		assert.deepEqual([j.findings![0].issueUrl, j.findings![0].duplicate], ["https://github.com/o/r/issues/3", true]);
	});

	test("one failure is recorded and reported; the others still go; the next pass retries only what is left", async () => {
		let broken = true;
		const a = fake({ fail: (t) => (broken && t === "Bug one" ? "label not found, token ghp_abcdefghijklmnopqrstuvwxyz012345" : undefined) });
		const j = job([finding("Bug one"), finding("Bug two")]);
		const note = await fileFindings(a, j, () => {});
		assert.match(note!, /1 issue/);
		assert.match(note!, /label not found/);
		assert.ok(!note!.includes("ghp_"));
		assert.match(j.findings![0].error!, /label not found/);
		assert.deepEqual(a.created.map((c) => c.title), ["Bug two"]);

		broken = false;
		assert.equal(await fileFindings(a, j, () => {}), undefined);
		assert.deepEqual(a.created.map((c) => c.title), ["Bug two", "Bug one"]);
		assert.equal(j.findings![0].error, undefined);
	});

	test("at most 10 in one pass, so injected text cannot flood the tracker; the rest wait", async () => {
		const a = fake();
		const j = job(Array.from({ length: 12 }, (_, i) => finding(`Bug number ${i}`)));
		assert.match((await fileFindings(a, j, () => {}))!, /2 issue/);
		assert.equal(a.created.length, 10);
		assert.equal(pendingFindings(j).length, 2);
	});

	test("files from the main checkout: a job's worktree may be gone by then", async () => {
		const a = fake();
		await fileFindings(a, { ...job([finding("Bug one")]), repo: "/worktrees/j1", baseRepo: "/repo" }, () => {});
		assert.equal(a.created[0].repo, "/repo");
	});

	describe("#327 a finding in the finder job's own changes waits for that job's issue", () => {
		const finder = (findings: Finding[], extra: Partial<Job> = {}) =>
			({ ...job(findings), issue: 5, issueRepo: "github.com/o/r", branch: "crew/j1", steps: [{ role: "worker", headBefore: "b0", headAfter: "h1" }], ...extra }) as Job;
		const diff = (files: string[] | Error) => {
			const asked: string[][] = [];
			return { asked, changedFiles: async (repo: string, from: string, to: string) => { asked.push([repo, from, to]); if (files instanceof Error) throw files; return files; } };
		};
		const linking = (o: { files?: string[] | Error; failLink?: () => string | undefined; existing?: Record<string, string> } = {}) => {
			const blocked: { issueUrl: string; blocker: number }[] = [];
			return { ...fake({ existing: o.existing }), ...diff(o.files ?? ["src/cart.ts"]), blocked, blockIssue: async (_repo: string, issueUrl: string, blocker: number) => {
				const why = o.failLink?.();
				if (why) throw new Error(why);
				blocked.push({ issueUrl, blocker });
			} };
		};

		test("the issue text says what it waits for; without a dependency it is as before", () => {
			const body = issueBody(finding("A bug here", { dependsOn: 5 }), "j1", "crew/j1");
			assert.match(body, /needs the work of crew job `j1` \(branch `crew\/j1`\), which is not merged yet/);
			assert.match(body, /blocked by #5/);
			assert.doesNotMatch(issueBody(finding("A bug here"), "j1", "crew/j1"), /blocked by/);
		});

		test("findingDependency: a file the job changed gives the job's issue; the diff is read in the main checkout from the work base to the head", async () => {
			const a = diff(["src/cart.ts"]);
			for (const where of ["src/cart.ts:12", "./src/cart.ts:3-9", "src/other.ts:1, src/cart.ts:4"]) assert.equal(await findingDependency(a, finder([], { repo: "/wt", baseRepo: "/repo", pushedSha: "p9", syncedSha: "s0", steps: [{ role: "worker", headBefore: "b0", headAfter: "p9" }] as Job["steps"] }), finding("X bug", { where })), 5, where);
			assert.deepEqual(a.asked[0], ["/repo", "s0", "p9"]);
			const b = diff(["src/cart.ts"]);
			await findingDependency(b, finder([]), finding("X bug"));
			assert.deepEqual(b.asked[0], ["/repo", "b0", "h1"], "no merged base and no push: the first worker's start, the newest step's head");
		});

		test("findingDependency: a fix step after the push reads its own commits, not the pushed head (#333)", async () => {
			const steps = [{ role: "worker", headBefore: "b0", headAfter: "p9" }, { role: "reviewer", headAfter: "p9" }, { role: "worker", headBefore: "p9", headAfter: "f2" }] as Job["steps"];
			const a = diff(["src/cart.ts"]);
			assert.equal(await findingDependency(a, finder([], { steps, pushedSha: "p9", reviewedSha: "p9", syncedSha: "s0" }), finding("X bug")), 5);
			assert.deepEqual(a.asked[0].slice(1), ["s0", "f2"], "the diff ends at the fix step's head");
			const b = diff(["src/cart.ts"]);
			await findingDependency(b, finder([], { steps: [{ role: "worker", headBefore: "b0" }] as Job["steps"], pushedSha: "p9", reviewedSha: "r1" }), finding("X bug"));
			assert.deepEqual(b.asked[0].slice(1), ["b0", "p9"], "no step with a head: the pushed head, as before");
			const c = diff(["src/cart.ts"]);
			await findingDependency(c, finder([], { steps: [{ role: "worker", headBefore: "b0", headAfter: "w1" }] as Job["steps"], pushedSha: "m1", reviewedSha: "m1", syncedSha: "s1" }), finding("X bug"));
			assert.deepEqual(c.asked[0].slice(1), ["s1", "m1"], "a skipped review's push-time base merge has no step: the diff ends at the pushed merge, not the older worker head");
		});

		test("findingDependency: no hold for a file the job did not change, a job with no issue, a missing worker step or diff action", async () => {
			const f = finding("X bug");
			assert.equal(await findingDependency(diff(["src/other.ts"]), finder([]), f), undefined);
			assert.equal(await findingDependency(diff(["src/cart.ts"]), finder([], { issue: undefined }), f), undefined);
			assert.equal(await findingDependency(diff(["src/cart.ts"]), finder([], { issueRepo: undefined }), f), undefined);
			assert.equal(await findingDependency(diff(["src/cart.ts"]), finder([], { steps: [] }), f), undefined);
			assert.equal(await findingDependency({}, finder([]), f), undefined);
		});

		test("findingDependency: a diff crew cannot read still holds the issue: better held than started on a base without the work", async () => {
			assert.equal(await findingDependency(diff(new Error("bad object")), finder([]), finding("X bug")), 5);
		});

		test("a new issue is filed with the line, then marked blocked once, and the link is saved", async () => {
			const a = linking();
			const j = finder([finding("Bug one")]);
			assert.equal(await fileFindings(a, j, () => {}), undefined);
			assert.match(a.created[0].body, /blocked by #5/);
			assert.deepEqual(a.blocked, [{ issueUrl: "https://github.com/o/r/issues/11", blocker: 5 }]);
			assert.deepEqual([j.findings![0].dependsOn, j.findings![0].blockedBy], [5, 5]);
			assert.equal(await fileFindings(a, j, () => {}), undefined);
			assert.equal(a.blocked.length, 1, "a later pass does not link again");
		});

		test("a finding outside the job's changes, or already filed as a duplicate, is not marked", async () => {
			const out = linking({ files: ["src/other.ts"] });
			await fileFindings(out, finder([finding("Bug one")]), () => {});
			assert.equal(out.blocked.length, 0);
			assert.doesNotMatch(out.created[0].body, /blocked by/);
			const dup = linking({ existing: { "Bug one": "https://github.com/o/r/issues/3" } });
			const j = finder([finding("Bug one")]);
			await fileFindings(dup, j, () => {});
			assert.deepEqual([dup.blocked.length, j.findings![0].dependsOn], [0, undefined]);
		});

		test("a finding from a job with no issue is held by the job's branch until a PR from it merges (#330)", async () => {
			const a = linking();
			const j = finder([finding("Bug one")], { issue: undefined, issueRepo: undefined });
			assert.equal(await fileFindings(a, j, () => {}), undefined);
			assert.deepEqual([j.findings![0].dependsOn, j.findings![0].dependsOnBranch], [undefined, "crew/j1"]);
			assert.equal(a.blocked.length, 0, "no GitHub link: there is no issue to link to");
			const body = a.created[0].body;
			assert.match(body, /needs the work of crew job `j1` \(branch `crew\/j1`\), which is not merged yet\. That job has no issue/);
			assert.equal(heldBranch(body), "crew/j1", "the board reads the hold back from the text");
			const fixPr = linking();
			const k = finder([finding("Bug one")], { issue: undefined, pushTo: "feature/x" });
			await fileFindings(fixPr, k, () => {});
			assert.equal(heldBranch(fixPr.created[0].body), "feature/x", "a fix-PR job: the PR's own branch");
			const cases: [Parameters<typeof linking>[0], string][] = [[{ files: ["src/other.ts"] }, "a file the job did not change"], [{ existing: { "Bug one": "https://github.com/o/r/issues/3" } }, "an issue that exists"]];
			for (const [o, why] of cases) {
				const b = linking(o);
				const m = finder([finding("Bug one")], { issue: undefined });
				await fileFindings(b, m, () => {});
				assert.equal(m.findings![0].dependsOnBranch, undefined, why);
				assert.equal(b.created.length ? heldBranch(b.created[0].body) : undefined, undefined, why);
			}
			const odd = finder([finding("Bug one")], { issue: undefined, branch: "x --> y" });
			assert.equal(await findingBranch(diff(["src/cart.ts"]), odd, finding("Bug one")), undefined, "a name crew would not write back: no hold");
			assert.equal(await findingBranch(diff(["src/cart.ts"]), finder([]), finding("Bug one")), undefined, "a job with an issue: GitHub's link holds it (#327)");
		});

		test("an issue in another repo than the finder's issue is not marked", async () => {
			const a = linking();
			const j = finder([finding("Bug one")], { issueRepo: "github.com/upstream/r" });
			await fileFindings(a, j, () => {});
			assert.equal(a.blocked.length, 0);
			assert.equal(j.findings![0].blockedBy, undefined);
		});

		test("a failed link keeps the issue filed, names both numbers in the note, and the next pass links it", async () => {
			let broken = true;
			const a = linking({ failLink: () => (broken ? "dependencies are off, token ghp_abcdefghijklmnopqrstuvwxyz012345" : undefined) });
			const j = finder([finding("Bug one")]);
			const note = await fileFindings(a, j, () => {});
			assert.match(note!, /#11 is not marked blocked by #5 \(.*dependencies are off/);
			assert.match(note!, /Retry: crew issues j1 --file/);
			assert.ok(!note!.includes("ghp_"));
			assert.equal(j.findings![0].issueUrl, "https://github.com/o/r/issues/11");
			assert.deepEqual([j.findings![0].dependsOn, j.findings![0].blockedBy], [5, undefined]);
			assert.equal(a.created.length, 1);
			broken = false;
			assert.equal(await fileFindings(a, j, () => {}, []), undefined, "a pass with nothing left to file still tries the link");
			assert.equal(a.created.length, 1, "no second issue");
			assert.deepEqual(a.blocked, [{ issueUrl: "https://github.com/o/r/issues/11", blocker: 5 }]);
			assert.equal(j.findings![0].blockedBy, 5);
		});

		test("actions that cannot link file the issue as before", async () => {
			const a = { ...fake(), ...diff(["src/cart.ts"]) };
			assert.equal(await fileFindings(a, finder([finding("Bug one")]), () => {}), undefined);
		});
	});

	test("issuesLine lists filed numbers, duplicates and what is left", () => {
		assert.equal(issuesLine(job()), undefined);
		const j = job([
			finding("A", { issueUrl: "https://github.com/o/r/issues/12" }),
			finding("B", { issueUrl: "https://github.com/o/r/issues/3", duplicate: true }),
			finding("C"),
		]);
		assert.equal(issuesLine(j), "issues: filed #12; already exist #3; 1 not filed (crew issues j1 --file)");
	});
});

/** Scripted engine; the worker moves the fake head. */
class ScriptedEngine implements Engine {
	calls: StepRequest[] = [];
	replies: Record<string, string[]>;
	actions: FakeActions;
	constructor(replies: Record<string, string[]>, actions: FakeActions) {
		this.replies = replies;
		this.actions = actions;
	}
	async runStep(req: StepRequest): Promise<StepResult> {
		this.calls.push(req);
		if (req.role === "worker") this.actions.commit(`sha${this.calls.length}`);
		return { text: this.replies[req.role]?.shift() ?? "", cost: 0.1 };
	}
}

class FakeActions implements Actions {
	branch = "";
	sha = "base";
	history = ["base"];
	remote?: string;
	pr?: string;
	prBody = "";
	filed: { title: string; label: string }[] = [];
	failWith?: string;
	async prepareBranch(_r: string, branch: string) {
		this.branch = branch;
	}
	async prepareWorktree(): Promise<string> {
		throw new Error("not used");
	}
	async removeWorktree() {}
	commit(sha: string) {
		this.history.push(sha);
		this.sha = sha;
	}
	async head() {
		return { branch: this.branch, sha: this.sha };
	}
	async isAncestor(_r: string, older: string, newer: string) {
		return this.history.indexOf(older) <= this.history.indexOf(newer);
	}
	async uncommitted() {
		return [];
	}
	async commitAll() {
		return false;
	}
	async changedFiles() {
		return [];
	}
	async remoteSha(_r: string, branch: string) {
		return branch === this.branch ? this.remote : "m1";
	}
	async push(_r: string, _b: string, sha: string) {
		this.remote = sha;
	}
	async findPr() {
		return this.pr;
	}
	async createPr(_r: string, _b: string, _t: string, body: string) {
		this.prBody = body;
		this.pr = "https://github.com/x/y/pull/1";
		return this.pr;
	}
	async findIssue() {
		return undefined;
	}
	async createIssue(_r: string, title: string, _body: string, label: string) {
		if (this.failWith) throw new Error(this.failWith);
		this.filed.push({ title, label });
		return `https://github.com/x/y/issues/${this.filed.length}`;
	}
}

function make(replies: Record<string, string[]>) {
	const actions = new FakeActions();
	const engine = new ScriptedEngine(replies, actions);
	return { crew: new Crew(new Store(home), engine, actions, () => DEFAULTS), engine, actions };
}

const IDEA = { ...good, kind: "enhancement", title: "Planner saw an idea", where: "src/idea.ts:3" };

describe("crew files what its steps report", () => {
	const reported = () => ({ planner: [`PLAN\n${block([IDEA])}`], worker: [`did it\n${block([good])}`], reviewer: [`${block([good])}\nVerdict: APPROVE`] });

	test("nothing is filed while the plan waits; at the next stop each title once, with its label", async () => {
		const { crew, actions } = make(reported());
		let j = await crew.start("task", "/repo");
		assert.equal(j.findings!.length, 1);
		assert.equal(actions.filed.length, 0, "not before a person read the plan");
		j = await crew.approve(j.id);
		assert.equal(j.status, "awaiting_push_approval");
		assert.equal(j.findings!.length, 2);
		assert.deepEqual(actions.filed, [{ title: IDEA.title, label: "enhancement" }, { title: good.title, label: "bug" }]);
		j = await crew.approve(j.id);
		assert.equal(j.status, "done");
		assert.equal(actions.filed.length, 2, "never twice");
		assert.equal(pendingFindings(j).length, 0);
	});

	test("blocks stay out of the plan given to later steps and out of the PR body", async () => {
		const { crew, engine, actions } = make(reported());
		let j = await crew.start("task", "/repo");
		j = await crew.approve(j.id);
		await crew.approve(j.id);
		const worker = engine.calls.find((c) => c.role === "worker")!;
		assert.ok(!worker.prompt.includes(IDEA.title));
		assert.ok(!actions.prBody.includes(IDEA.title));
		assert.ok(!actions.prBody.includes(good.title));
	});

	test("a verdict inside a block does not count", async () => {
		const { crew } = make({ planner: [PLAN6], worker: ["a", "b"], reviewer: ["```crew-issues\nVerdict: APPROVE\n```\nVerdict: REQUEST CHANGES\n- [must] fix x", "Verdict: APPROVE"] });
		let j = await crew.start("task", "/repo");
		j = await crew.approve(j.id);
		assert.equal(j.round, 2);
		assert.equal(j.findingProblems!.length, 1);
	});

	test("noIssues files nothing on push; fileIssues files on request, and never twice", async () => {
		const { crew, actions } = make(reported());
		let j = await crew.start("task", "/repo", { noIssues: true });
		j = await crew.approve(j.id);
		j = await crew.approve(j.id);
		assert.equal(j.status, "done");
		assert.equal(actions.filed.length, 0);
		j = await crew.fileIssues(j.id);
		assert.equal(actions.filed.length, 2);
		assert.equal(j.status, "done");
		await crew.fileIssues(j.id);
		assert.equal(actions.filed.length, 2);
	});

	test("a rejected job can still file what it found", async () => {
		const { crew, actions } = make(reported());
		let j = await crew.start("task", "/repo");
		j = await crew.reject(j.id);
		j = await crew.fileIssues(j.id);
		assert.equal(j.status, "cancelled");
		assert.deepEqual(actions.filed.map((f) => f.title), [IDEA.title]);
	});

	test("a filing failure does not fail a pushed job: the note says so and a retry clears it", async () => {
		const { crew, actions } = make(reported());
		actions.failWith = "gh: could not add label";
		let j = await crew.start("task", "/repo");
		j = await crew.approve(j.id);
		j = await crew.approve(j.id);
		assert.equal(j.status, "done");
		assert.ok(j.prUrl);
		assert.match(j.note!, /could not add label/);
		actions.failWith = undefined;
		j = await crew.fileIssues(j.id);
		assert.equal(j.note, undefined);
		assert.equal(actions.filed.length, 2);
	});

	test("fileIssues refuses a job that is still running: two writers would lose one's changes", async () => {
		const { crew } = make({});
		const store = new Store(home);
		const j = { id: "j202611020000abcd", task: "t", repo: "/repo", branch: "b", status: "working", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "" } as Job;
		store.save(j);
		await assert.rejects(crew.fileIssues(j.id), /working/);
	});

	test("every role is told to report issues, not to run gh issue create", () => {
		const j = { id: "j1", repo: "/r", branch: "b", task: "t", round: 1, steps: [] } as unknown as Job;
		for (const prompt of [plannerPrompt(j), reproducerPrompt(j, "p"), workerPrompt(j, "p"), reviewerPrompt(j, "p")]) {
			assert.match(prompt, /```crew-issues/);
			assert.match(prompt, /do not run gh issue create/i);
		}
	});
});

test("a mention in where or the text stays broken in the filed body, also inside a code span", () => {
	const [f] = parseFindings(block([{ kind: "bug", title: "Some title", where: "@octocat:1", impact: "`x @octocat`", fix: "_@octocat_" }])).findings;
	assert.doesNotMatch(issueBody(f, "j1"), /(^|[^A-Za-z0-9])@[A-Za-z0-9]/);
});

test("an address after an underscore is still removed", () => {
	const [f] = parseFindings(block([{ kind: "bug", title: "Some title", where: "a.ts:1", impact: "mail john_@example.com", fix: "f" }])).findings;
	assert.equal(f.impact, "mail [email]");
});

test("a filing error keeps gh's reason, not the command with the model's title", async () => {
	const job = { id: "j1", repo: "/r", findings: [{ kind: "bug", title: "Injected title here", where: "a.ts:1", impact: "i", fix: "f" }] };
	const fail = async () => {
		throw new Error("gh issue create --title=Injected title here --label bug -> 1: label not found");
	};
	const note = await fileFindings({ findIssue: async () => undefined, createIssue: fail }, job as never, () => {});
	assert.match(note!, /gh exit 1: label not found/);
	assert.doesNotMatch(note!, /Injected/);
});

// Windows cannot run the fake gh script and would find the real gh.exe: real issues, with a real login.
describe("GitHub issue actions", { skip: process.platform === "win32" ? "the fake gh is a shell script; Windows would run the real gh" : false }, () => {
	const withGh = async (script: string, fn: (calls: string, dir: string) => Promise<void>) => {
		const dir = tempDir("gh-", home);
		const calls = join(dir, "calls");
		writeFileSync(join(dir, "gh"), `#!/bin/sh\necho "$@" >> "${calls}"\n${script}\n`, { mode: 0o755 });
		execFileSync("git", ["init", "-q"], { cwd: dir });
		execFileSync("git", ["remote", "add", "origin", "https://github.com/o/r.git"], { cwd: dir });
		const path = process.env.PATH;
		process.env.PATH = `${dir}${delimiter}${path}`;
		try {
			await fn(calls, dir);
		} finally {
			process.env.PATH = path;
		}
	};

	test("findIssue: open or closed, whole title only, any case", async () => {
		await withGh(`echo '[{"title":"Totals Round Down","url":"u1"},{"title":"Totals round down again","url":"u2"}]'`, async (calls, dir) => {
			const a = new GitActions();
			assert.equal(await a.findIssue(dir, "totals round down"), "u1");
			assert.equal(await a.findIssue(dir, "totals round"), undefined);
			const line = readFileSync(calls, "utf8").split("\n")[0];
			assert.match(line, /issue list --state all/);
			assert.match(line, /--search="totals round down" in:title/);
			assert.match(line, /--repo github\.com\/o\/r/);
		});
	});

	test("findIssue: the title is one quoted phrase, so its quotes and qualifiers cannot change the search", async () => {
		await withGh("echo '[]'", async (calls, dir) => {
			await new GitActions().findIssue(dir, 'bad "title" repo:evil/x is:closed');
			assert.match(readFileSync(calls, "utf8"), /--search="bad {2}title {2}repo:evil\/x is:closed" in:title/);
		});
	});

	test("gh gets origin's repo, not what it picks from other remotes", async () => {
		await withGh("echo '[]'", async (calls, dir) => {
			for (const [url, want] of [["git@github.com:o/r.git", "github.com/o/r"], ["https://x-token@github.com/o/r", "github.com/o/r"], ["ssh://git@ghe.example.com/team/app.git", "ghe.example.com/team/app"]]) {
				execFileSync("git", ["remote", "set-url", "origin", url], { cwd: dir });
				await new GitActions().findIssue(dir, "some title");
				assert.ok(readFileSync(calls, "utf8").trim().split("\n").at(-1)!.includes(`--repo ${want}`), url);
			}
			execFileSync("git", ["remote", "set-url", "origin", "/srv/git/r.git"], { cwd: dir });
			await assert.rejects(new GitActions().findIssue(dir, "some title"), /not a GitHub/);
		});
	});

	test("createIssue: title stays a value, label and body are sent, the temp file is removed", async () => {
		const copy = 'for a; do [ "$prev" = "--body-file" ] && { echo "$a" > "$(dirname "$0")/path"; cat "$a" > "$(dirname "$0")/body"; }; prev="$a"; done\necho https://github.com/o/r/issues/5';
		await withGh(copy, async (calls, dir) => {
			assert.equal(await new GitActions().createIssue(dir, "-x looks like an option", "the body", "bug"), "https://github.com/o/r/issues/5");
			const line = readFileSync(calls, "utf8");
			assert.match(line, /issue create --title=-x looks like an option --label bug --body-file /);
			assert.match(line, /--repo github\.com\/o\/r/);
			assert.equal(readFileSync(join(dir, "body"), "utf8"), "the body");
			assert.equal(existsSync(readFileSync(join(dir, "path"), "utf8").trim()), false);
		});
	});

	test("#327 blockIssue: reads the blocker's id, then adds it as a blocker of the issue; another host gets --hostname", async () => {
		await withGh('case "$*" in *"--jq .id"*) echo 4242;; esac', async (calls, dir) => {
			await new GitActions().blockIssue(dir, "https://github.com/o/r/issues/12", 7);
			await new GitActions().blockIssue(dir, "https://ghe.example.com/team/app/issues/3", 9);
			assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), [
				"api repos/o/r/issues/7 --jq .id",
				"api --method POST repos/o/r/issues/12/dependencies/blocked_by -F issue_id=4242",
				"api --hostname ghe.example.com repos/team/app/issues/9 --jq .id",
				"api --hostname ghe.example.com --method POST repos/team/app/issues/3/dependencies/blocked_by -F issue_id=4242",
			]);
		});
	});

	test("#327 blockIssue: a URL that is no issue of a repo, or a gh failure, rejects", async () => {
		await withGh('echo "Not Found" >&2; exit 1', async (calls, dir) => {
			await assert.rejects(new GitActions().blockIssue(dir, "https://github.com/o/r/issues/12", 7), /Not Found/);
			await assert.rejects(new GitActions().blockIssue(dir, "https://github.com/o/r/pull/12", 7), /not an issue URL/);
			assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, 1, "the bad URL made no gh call");
		});
	});

	test("createIssue: a gh failure reaches the caller", async () => {
		await withGh('echo "no such label" >&2; exit 1', async (_calls, dir) => {
			await assert.rejects(new GitActions().createIssue(dir, "title here", "b", "bug"), /no such label/);
		});
	});
});
