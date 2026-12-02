import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, test } from "node:test";
import { type BoardIssue, GhBoard, heldNote, readyIssues, startIssue } from "../src/board.ts";
import { anyMerged, heldBranch, holdMarker, mergedPrArgs, safeBranch } from "../src/branch-hold.ts";
import type { Crew } from "../src/flow.ts";
import { readBoard } from "../src/panel/board-data.ts";
import type { Exec } from "../src/panel/health.ts";
import { Store } from "../src/store.ts";
import { tempDir } from "./helpers/temp.ts";

const issue = (number: number, o: Partial<BoardIssue> = {}): BoardIssue => ({ number, title: `issue ${number}`, body: "", url: `https://github.com/o/r/issues/${number}`, labels: [], blockers: [], authorAssociation: "OWNER", ...o });

describe("a finding held by its finder job's branch (#330)", () => {
	test("the marker: written only for a safe branch name, read back the same, and nothing else reads as a hold", () => {
		for (const b of ["crew/j202611131114sl9f", "feature/x.y_z-1"]) {
			assert.equal(safeBranch(b), true, b);
			assert.equal(heldBranch(`text\n\n${holdMarker(b)}\n`), b, b);
		}
		for (const b of ["", "-x", "a b", "a..b", "a-->b", "a`b", "a$b", "x".repeat(201)]) {
			assert.equal(holdMarker(b), undefined, JSON.stringify(b));
			assert.equal(heldBranch(`<!-- crew: held until a PR from branch ${b} is merged -->`), undefined, JSON.stringify(b));
		}
		assert.equal(heldBranch("held until a PR from branch crew/x is merged"), undefined, "the words alone, outside the comment");
		assert.equal(heldBranch(""), undefined);
	});

	test("gh's merged-PR answer: a PR merged after the issue was filed releases it; an older one, none, an error or text crew cannot read holds", () => {
		assert.deepEqual(mergedPrArgs("crew/x"), ["pr", "list", "--head", "crew/x", "--state", "merged", "--json", "number,mergedAt", "--limit", "20"]);
		assert.deepEqual(mergedPrArgs("crew/x", "o/r").slice(0, 4), ["pr", "list", "-R", "o/r"]);
		const filed = "2026-11-20T00:00:00Z";
		assert.equal(anyMerged('[{"number":4,"mergedAt":"2026-11-21T00:00:00Z"}]', filed), true);
		assert.equal(anyMerged('[{"number":3,"mergedAt":"2026-01-01T00:00:00Z"}]', filed), false, "a reused branch name's old PR is not the finder's work");
		assert.equal(anyMerged('[{"number":3,"mergedAt":"2026-01-01T00:00:00Z"}]'), true, "no creation time known: any merged PR");
		assert.equal(anyMerged('[{"number":4}]'), false, "no merge time: crew cannot tell");
		assert.equal(anyMerged("[]", filed), false);
		assert.equal(anyMerged("not json", filed), false);
		assert.equal(anyMerged('{"number":4}'), false);
		assert.equal(anyMerged(undefined), false, "a gh error");
	});

	test("Auto-pick skips a held issue, Start job refuses it with the branch, and a released one is ready again", async () => {
		const held = issue(3, { heldFor: "crew/j1" });
		assert.deepEqual(readyIssues([issue(2), held], []).map((i) => i.number), [2]);
		assert.equal(heldNote(held), "#3 waits for a PR from branch crew/j1 to merge (crew's hold in its text)");
		assert.equal(heldNote(issue(2)), undefined);
		const store = new Store(tempDir("crew-hold-"));
		const github = { issue: async () => held, issues: async () => [held] } as unknown as GhBoard;
		const crew = { start: () => assert.fail("no job for a held issue") } as unknown as Crew;
		await assert.rejects(startIssue(crew, store, github, "/repo", 3), /#3 waits for a PR from branch crew\/j1 to merge/);
	});

	// A shell-script gh: not on Windows.
	test("GhBoard reads the hold: a body with the marker and no merged PR from its branch is held; a merged one is not", { skip: process.platform === "win32" }, async () => {
		const bin = tempDir("crew-gh-hold-");
		const here = "https://api.github.com/repos/o/r";
		const one = (n: number, branch: string) => JSON.stringify({ number: n, state: "open", title: "t", body: `x\n\n${holdMarker(branch)}`, html_url: `https://github.com/o/r/issues/${n}`, labels: [], repository_url: here, created_at: "2026-11-20T00:00:00Z" });
		const list = (...ns: number[]) => `[[${ns.map((n) => one(n, n === 6 ? "crew/done" : n === 7 ? "crew/old" : n === 8 ? "crew/broken" : "crew/open")).join(",")}]]`;
		writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$1 $2" in
  "api --paginate") case "$4" in *dependencies*) echo '[[]]' ;; *) printf '%s\\n' '${list(5, 6, 7, 8, 9)}' ;; esac ;;
  "api repos/{owner}/{repo}") echo '${here}' ;;
  "api repos/{owner}/{repo}/issues/5") printf '%s\\n' '${one(5, "crew/open")}' ;;
  "api repos/{owner}/{repo}/issues/6") printf '%s\\n' '${one(6, "crew/done")}' ;;
  "pr list") echo "$4" >> "${join(bin, "asked")}"; case "$4" in
    crew/done) echo '[{"number":9,"mergedAt":"2026-11-21T00:00:00Z"}]' ;;
    crew/old) echo '[{"number":2,"mergedAt":"2026-01-01T00:00:00Z"}]' ;;
    crew/broken) echo 'gh: HTTP 502' >&2; exit 1 ;;
    *) echo '[]' ;; esac ;;
  *) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
esac
`, { mode: 0o755 });
		const path = process.env.PATH;
		process.env.PATH = `${bin}${delimiter}${path}`;
		try {
			const gh = new GhBoard();
			assert.equal((await gh.issue(bin, 5))?.heldFor, "crew/open");
			assert.equal((await gh.issue(bin, 6))?.heldFor, undefined, "a PR from the branch merged: released");
			writeFileSync(join(bin, "asked"), "");
			const all = await gh.issues(bin);
			assert.deepEqual(all.map((i) => [i.number, i.heldFor]), [[5, "crew/open"], [6, undefined], [7, "crew/old"], [8, "crew/broken"], [9, "crew/open"]], "an old PR of the same name, and a gh error, hold; the board still reads");
			assert.deepEqual(readFileSync(join(bin, "asked"), "utf8").trim().split("\n").sort(), ["crew/broken", "crew/done", "crew/old", "crew/open"], "one call for each branch");
		} finally {
			process.env.PATH = path;
		}
	});

	test("the panel's board reads the hold once for each branch; the card says what it waits for", async () => {
		const calls: string[][] = [];
		const node = (n: number, body: string) => ({ number: n, title: "t", body, url: `https://github.com/o/r/issues/${n}`, createdAt: "2026-11-22T00:00:00Z", updatedAt: "2026-11-22T00:00:00Z", author: { login: "me" }, labels: { nodes: [] }, assignees: { nodes: [] }, blockedBy: { nodes: [] } });
		const exec: Exec = async (cmd, args) => {
			calls.push([cmd, ...args]);
			if (cmd === "git") return { code: 0, out: "https://github.com/o/r.git\n" };
			if (args[1] === "graphql") return { code: 0, out: JSON.stringify({ data: { viewer: { login: "me" }, repository: { issues: { totalCount: 3, nodes: [node(1, `a ${holdMarker("crew/a")}`), node(2, `b ${holdMarker("crew/a")}`), node(3, `c ${holdMarker("crew/b")}`)] } } } }) };
			if (args[0] === "pr" && args.includes("--head")) return { code: 0, out: args.includes("crew/b") ? '[{"number":4,"mergedAt":"2026-11-23T00:00:00Z"}]' : "[]" };
			if (args[0] === "pr") return { code: 0, out: "[]" };
			return { code: 0, out: JSON.stringify({ squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: false, viewerPermission: "WRITE" }) };
		};
		const board = await readBoard("/r/a", exec, "/tmp");
		assert.deepEqual(board.issues.map((i) => i.heldFor), ["crew/a", "crew/a", undefined]);
		assert.equal(calls.filter((c) => c.includes("--head")).length, 2, "one call for each branch");
		assert.ok(calls.filter((c) => c.includes("--head")).every((c) => c.includes("-R") && c.includes("o/r")), "named repo: gh does not run in it");
		const card = readFileSync(new URL("../src/panel/ui/board.js", import.meta.url), "utf8");
		assert.match(card, /\.\.\.\(i\.heldFor \? \[`Waits for a PR from branch \$\{i\.heldFor\} to merge`\] : \[\]\)/, "the card's blocked line, which also hides Start job");
	});
});
