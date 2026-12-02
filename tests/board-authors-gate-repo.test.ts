import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, test } from "node:test";
import { type BoardIssue, GhBoard, readyIssues, startIssue } from "../src/board.ts";
import { labelAfterEdits, MAINTAINER_LABEL, strangerNote } from "../src/board-start.ts";
import type { Crew } from "../src/flow.ts";
import { missingGate } from "../src/engine.ts";
import { gateProven, trustedGateRepo } from "../src/gate-proof.ts";
import { readBoard } from "../src/panel/board-data.ts";
import type { Exec } from "../src/panel/health.ts";
import { Store } from "../src/store.ts";
import type { Job } from "../src/types.ts";
import { tempDir } from "./helpers/temp.ts";

const issue = (number: number, o: Partial<BoardIssue> = {}): BoardIssue => ({ number, title: `issue ${number}`, body: "", url: `https://github.com/o/r/issues/${number}`, labels: [], blockers: [], ...o });

describe("#446: crew starts a job only from an issue by someone with write access, or one a maintainer labelled", () => {
	test("the owner, members and collaborators; anyone else only with the maintainer label", () => {
		for (const a of ["OWNER", "MEMBER", "COLLABORATOR"]) assert.equal(strangerNote(issue(1, { authorAssociation: a })), undefined, a);
		for (const a of ["CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", "FIRST_TIMER", "NONE", "MANNEQUIN", undefined]) {
			assert.match(strangerNote(issue(1, { authorAssociation: a })) ?? "", /without write access.*crew:ready/, String(a));
			assert.equal(strangerNote(issue(1, { authorAssociation: a, labels: [MAINTAINER_LABEL], labelAfterEdits: true })), undefined, `${a} with the label`);
		}
	});
	test("a board pass leaves a stranger's issue", () => {
		const ready = readyIssues([issue(1, { authorAssociation: "NONE" }), issue(2, { authorAssociation: "OWNER" }), issue(3, { authorAssociation: "NONE", labels: [MAINTAINER_LABEL], labelAfterEdits: true })], []);
		assert.deepEqual(ready.map((i) => i.number), [2, 3]);
	});
	test("starting a stranger's issue by hand (or in a list run) is refused before it is assigned", async () => {
		const store = new Store(tempDir("crew-stranger-"));
		const calls: string[] = [];
		const crew = { start: () => (calls.push("start"), new Promise<Job>(() => {})) } as unknown as Crew;
		const github = {
			issue: async (_r: string, n: number) => issue(n, { authorAssociation: "NONE" }),
			assign: async () => (calls.push("assign"), true),
			setStatus: async () => void calls.push("status"),
			login: async () => "me",
		} as unknown as GhBoard;
		await assert.rejects(startIssue(crew, store, github, "/repo", 4), /#4 is from someone without write access/);
		assert.deepEqual(calls, []);
	});
});

/** Pi's folder with the gate package installed from `owner/name` on GitHub, as Pi lays it out. */
function piWithGate(owner: string, name: string): string {
	const pi = tempDir("crew-gate-repo-");
	const root = join(pi, "git", "github.com", owner, name);
	mkdirSync(join(root, "extensions"), { recursive: true });
	for (const f of ["permission-gate.ts", "sandbox-bash.ts"]) writeFileSync(join(root, "extensions", f), "");
	writeFileSync(join(root, "package.json"), JSON.stringify({ name: "northernaut-pi" }));
	writeFileSync(join(pi, "settings.json"), JSON.stringify({ packages: [`git:github.com/${owner}/${name}`] }));
	return pi;
}
const env = (pi: string, gateRepo?: string): NodeJS.ProcessEnv => ({ PI_CODING_AGENT_DIR: pi, CREW_PI: join(pi, "no-bin", "pi"), ...(gateRepo === undefined ? {} : { CREW_GATE_REPO: gateRepo }) });

describe("#447: CREW_GATE_REPO names the trusted gate repo, for a fork", () => {
	test("with no setting, only the official repo is the gate, as before", () => {
		assert.equal(gateProven(env(piWithGate("Northernaut-AI", "northernaut-pi"))), true);
		assert.equal(gateProven(env(piWithGate("alice", "northernaut-pi"))), false, "a fork is not trusted unless named");
	});
	test("a named fork passes; the official repo then does not", () => {
		assert.equal(gateProven(env(piWithGate("alice", "my-gate"), "alice/my-gate")), true);
		assert.equal(gateProven(env(piWithGate("Alice", "my-gate"), "alice/my-gate")), true, "the owner in any case, as GitHub reads it");
		assert.equal(gateProven(env(piWithGate("Northernaut-AI", "northernaut-pi"), "alice/my-gate")), false);
	});
	test("a decoy, another owner, or a value that is not owner/repo is no gate", () => {
		assert.equal(gateProven(env(piWithGate("alice", "my-gate-decoy"), "alice/my-gate")), false);
		assert.equal(gateProven(env(piWithGate("evil", "my-gate"), "alice/my-gate")), false);
		assert.equal(gateProven(env(piWithGate("alice", "My-Gate"), "alice/my-gate")), false, "the repo name exactly, as the official check reads it");
		for (const bad of ["alice", "alice/my-gate/x", "https://github.com/alice/my-gate", " ", "../x/y"]) assert.equal(gateProven(env(piWithGate("alice", "my-gate"), bad)), false, bad);
	});
});

describe("#447 review: the fork runs end to end", () => {
	test("the check before every step finds a fork with another name, once it is named", () => {
		assert.equal(missingGate("pi", env(piWithGate("alice", "my-gate"), "alice/my-gate")), undefined);
		assert.match(missingGate("pi", env(piWithGate("alice", "my-gate"))) ?? "", /no northernaut-pi package/);
	});
	test("a .git at the end of the setting is the same repo", () => assert.deepEqual(trustedGateRepo({ CREW_GATE_REPO: "alice/my-gate.git" }), { owner: "alice", name: "my-gate" }));
});

describe("#446: the panel's Board", () => {
	test("marks an issue that waits for a maintainer, and the card hides Start job for it", async () => {
		const node = (n: number, authorAssociation: string | undefined, labels: string[] = []) => ({ number: n, title: "t", body: "", url: `https://github.com/o/r/issues/${n}`, updatedAt: "2026-12-01T00:00:00Z", author: { login: "x" }, ...(authorAssociation ? { authorAssociation } : {}), lastEditedAt: null, timelineItems: { nodes: labels.map((name) => ({ __typename: "LabeledEvent", createdAt: "2026-12-01T10:00:00Z", actor: { login: "maint" }, label: { name } })) }, labels: { nodes: labels.map((name) => ({ name })) }, assignees: { nodes: [] }, blockedBy: { nodes: [] } });
		const exec: Exec = async (cmd, args) => {
			if (cmd === "git") return { code: 0, out: "https://github.com/o/r.git\n" };
			if (args[1] === "graphql") return { code: 0, out: JSON.stringify({ data: { viewer: { login: "me" }, repository: { issues: { totalCount: 4, nodes: [node(1, "OWNER"), node(2, "NONE"), node(3, "NONE", ["crew:ready"]), node(4, undefined)] } } } }) };
			if (args[0] === "pr") return { code: 0, out: "[]" };
			return { code: 0, out: JSON.stringify({ squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: false, viewerPermission: "WRITE" }) };
		};
		const board = await readBoard("/r/a", exec, "/tmp");
		assert.deepEqual(board.issues.map((i) => i.waitsForMaintainer), [undefined, true, undefined, true]);
		const card = readFileSync(new URL("../src/panel/ui/board.js", import.meta.url), "utf8");
		assert.match(card, /\.\.\.\(i\.waitsForMaintainer \? \["Waits for a maintainer/, "the card's blocked line, which also hides Start job");
	});
});

const labeled = (at: string, name = MAINTAINER_LABEL, actor = "maint") => ({ __typename: "LabeledEvent", createdAt: at, actor: { login: actor }, label: { name } });
const renamed = (at: string) => ({ __typename: "RenamedTitleEvent", createdAt: at });

describe("#449: the maintainer's label counts only when nothing in the issue changed after it", () => {
	test("labelAfterEdits: the last crew:ready label is newer than the last body edit and the last title change", () => {
		assert.equal(labelAfterEdits({ lastEditedAt: null, timelineItems: { nodes: [labeled("2026-12-01T10:00:00Z")] } }, "x"), true, "never edited");
		assert.equal(labelAfterEdits({ lastEditedAt: "2026-12-01T09:00:00Z", timelineItems: { nodes: [renamed("2026-12-01T09:30:00Z"), labeled("2026-12-01T10:00:00Z")] } }, "x"), true);
		assert.equal(labelAfterEdits({ lastEditedAt: "2026-12-01T11:00:00Z", timelineItems: { nodes: [labeled("2026-12-01T10:00:00Z")] } }, "x"), false, "body edited after");
		assert.equal(labelAfterEdits({ lastEditedAt: null, timelineItems: { nodes: [labeled("2026-12-01T10:00:00Z"), renamed("2026-12-01T10:00:01Z")] } }, "x"), false, "title changed after");
		assert.equal(labelAfterEdits({ lastEditedAt: "2026-12-01T10:00:00Z", timelineItems: { nodes: [labeled("2026-12-01T10:00:00Z")] } }, "x"), false, "the same second fails closed");
		assert.equal(labelAfterEdits({ lastEditedAt: "2026-12-01T11:00:00Z", timelineItems: { nodes: [labeled("2026-12-01T10:00:00Z"), labeled("2026-12-01T12:00:00Z")] } }, "x"), true, "labelled again after the edit");
		assert.equal(labelAfterEdits({ lastEditedAt: null, timelineItems: { nodes: [labeled("2026-12-01T10:00:00Z", "bug")] } }, "x"), false, "another label");
		assert.equal(labelAfterEdits({ lastEditedAt: null }, "x"), false, "no events read");
		assert.equal(labelAfterEdits(undefined, "x"), false);
		assert.equal(labelAfterEdits({ lastEditedAt: null, timelineItems: { nodes: [labeled("2026-12-01T10:00:00Z", MAINTAINER_LABEL, "X")] } }, "x"), false, "the author's own label (an issue form or a workflow for them)");
		assert.equal(labelAfterEdits({ lastEditedAt: null, timelineItems: { nodes: [labeled("2026-12-01T10:00:00Z")] } }, undefined), false, "an author crew did not read");
	});
	test("a stranger's labelled issue waits when the label is older than an edit, or crew could not tell", () => {
		for (const fresh of [false, undefined]) assert.match(strangerNote(issue(1, { authorAssociation: "NONE", labels: [MAINTAINER_LABEL], ...(fresh === undefined ? {} : { labelAfterEdits: fresh }) })) ?? "", /changed after the crew:ready label/);
		assert.equal(strangerNote(issue(1, { authorAssociation: "OWNER", labelAfterEdits: false })), undefined, "your own issue needs no label");
	});
	test("a job started through the label works from the copied text, with no link to the live issue and its comments", async () => {
		const store = new Store(tempDir("crew-label-"));
		const tasks: string[] = [];
		const crew = { start: (task: string) => (tasks.push(task), new Promise<Job>(() => {})) } as unknown as Crew;
		const issues = [issue(5, { authorAssociation: "NONE", labels: [MAINTAINER_LABEL], labelAfterEdits: true, body: "the text read" }), issue(6, { authorAssociation: "OWNER" })];
		const github = { issue: async (_r: string, n: number) => issues.find((i) => i.number === n), assign: async () => true, setStatus: async () => {}, login: async () => "me" } as unknown as GhBoard;
		for (const n of [5, 6]) {
			void startIssue(crew, store, github, "/repo", n);
			await new Promise((r) => setTimeout(r, 50));
		}
		assert.ok(tasks[0].includes("This text is the whole task") && !tasks[0].includes("https://github.com/o/r/issues/5"), tasks[0]);
		assert.ok(tasks[1].includes("GitHub issue https://github.com/o/r/issues/6"), "your own issue still links the live one");
	});
	test("GhBoard reads the label time and the edits for a stranger's labelled issue only", { skip: process.platform === "win32" }, async () => {
		const bin = tempDir("crew-gh-449-");
		const here = "https://api.github.com/repos/o/r";
		const one = (n: number, association: string, labels: string[]) => JSON.stringify({ number: n, state: "open", title: "t", body: "b", html_url: `https://github.com/o/r/issues/${n}`, labels: labels.map((name) => ({ name })), repository_url: here, author_association: association, user: { login: "x" } });
		const timeline = JSON.stringify({ data: { repository: { issue: { title: "t2", body: "read with the label", lastEditedAt: "2026-12-01T09:00:00Z", timelineItems: { nodes: [labeled("2026-12-01T10:00:00Z")] } } } } });
		writeFileSync(join(bin, "gh"), `#!/bin/sh
echo "$*" >> "${join(bin, "calls")}"
case "$2" in
  --paginate) echo '[[]]' ;;
  graphql) case "$*" in *number=7*) echo 'gh: Something went wrong' >&2; exit 1 ;; *) echo '${timeline}' ;; esac ;;
  'repos/{owner}/{repo}/issues/7') echo '${one(7, "NONE", [MAINTAINER_LABEL])}' ;;
  'repos/{owner}/{repo}') echo '${here}' ;;
  'repos/{owner}/{repo}/issues/5') echo '${one(5, "NONE", [MAINTAINER_LABEL])}' ;;
  'repos/{owner}/{repo}/issues/6') echo '${one(6, "OWNER", [MAINTAINER_LABEL])}' ;;
  *) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
esac
`, { mode: 0o755 });
		const path = process.env.PATH;
		process.env.PATH = `${bin}${delimiter}${path}`;
		try {
			const gh = new GhBoard();
			const five = await gh.issue(bin, 5);
			assert.equal(five?.labelAfterEdits, true);
			assert.deepEqual([five?.title, five?.body], ["t2", "read with the label"], "the text comes from the read that checked the label");
			assert.equal((await gh.issue(bin, 7))?.labelAfterEdits, false, "a GraphQL error: the issue waits");
			assert.equal((await gh.issue(bin, 6))?.labelAfterEdits, undefined, "your own issue needs no read");
			const graphql = readFileSync(join(bin, "calls"), "utf8").split("\n").filter((l) => l.startsWith("api graphql"));
			assert.equal(graphql.length, 2);
			assert.match(graphql[0], /-F owner=\{owner\} -F name=\{repo\} -F number=5/);
		} finally {
			process.env.PATH = path;
		}
	});
	test("the panel's Board reads them too, so its card agrees with the board", async () => {
		const node = (n: number, items: unknown[], lastEditedAt: string | null) => ({ number: n, title: "t", body: "", url: `https://github.com/o/r/issues/${n}`, updatedAt: "2026-12-01T00:00:00Z", author: { login: "x" }, authorAssociation: "NONE", lastEditedAt, timelineItems: { nodes: items }, labels: { nodes: [{ name: MAINTAINER_LABEL }] }, assignees: { nodes: [] }, blockedBy: { nodes: [] } });
		const exec: Exec = async (cmd, args) => {
			if (cmd === "git") return { code: 0, out: "https://github.com/o/r.git\n" };
			if (args[1] === "graphql") return { code: 0, out: JSON.stringify({ data: { viewer: { login: "me" }, repository: { issues: { totalCount: 2, nodes: [node(1, [labeled("2026-12-01T10:00:00Z")], null), node(2, [labeled("2026-12-01T10:00:00Z")], "2026-12-01T11:00:00Z")] } } } }) };
			if (args[0] === "pr") return { code: 0, out: "[]" };
			return { code: 0, out: JSON.stringify({ squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: false, viewerPermission: "WRITE" }) };
		};
		const board = await readBoard("/r/a", exec, "/tmp");
		assert.deepEqual(board.issues.map((i) => i.waitsForMaintainer), [undefined, true]);
	});
});
