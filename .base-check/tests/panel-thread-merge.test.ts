import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { mergeHtml, mergeWhy, prNumber } from "../src/panel/ui/thread-merge.js";

/** Merge a job's PR from its thread (#268): the reasons it cannot, as text, from the board's read of the folder. */
const sha = (c: string) => c.repeat(40);
const pr = (extra: Record<string, unknown> = {}) => ({ number: 12, title: "t", url: "https://github.com/o/r/pull/12", sha: sha("a"), review: "", blockers: [], hold: false, ...extra });
const board = (prs: object[] = [pr()], extra: Record<string, unknown> = {}) => ({ prs, methods: ["squash", "merge", "rebase"], ...extra });
const job = (extra: Record<string, unknown> = {}) => ({ id: "j1", status: "done", prUrl: "https://github.com/o/r/pull/12", reviewedSha: sha("a"), ...extra });

describe("the thread's Merge control", () => {
	test("prNumber reads the job's PR link and nothing else", () => {
		assert.equal(prNumber({ prUrl: "https://github.com/o/r/pull/12" }), 12);
		assert.equal(prNumber({ prUrl: "https://ghe.example.com/o/r/pull/7" }), 7);
		for (const prUrl of [undefined, "", "http://github.com/o/r/pull/12", "https://github.com/o/r/issues/12", "https://github.com/o/r/pull/12/files", "javascript:alert(1)"]) assert.equal(prNumber({ prUrl }), 0, String(prUrl));
	});

	test("an open green PR at the reviewed commit has no reason", () => {
		assert.deepEqual(mergeWhy(job(), board()).reasons, []);
	});

	test("each reason is a sentence: red or pending checks and conflicts (the Board's blockers), hold, a moved head, a review the repo needs, auto merge waiting", () => {
		const why = (p: Record<string, unknown>, j: Record<string, unknown> = job()) => mergeWhy(j, board([pr(p)])).reasons;
		assert.deepEqual(why({ blockers: ["1 check failing"] }), ["1 check failing."]);
		assert.deepEqual(why({ blockers: ["2 checks running", "Conflicts"] }), ["2 checks running.", "Conflicts."]);
		assert.deepEqual(why({ hold: true }), ["The crew:hold label is on it."]);
		assert.deepEqual(why({ sha: sha("b") }), ["The head moved since the review (reviewed aaaaaaa, now bbbbbbb). Review it again."]);
		assert.deepEqual(why({}, job({ reviewedSha: undefined, autoMerge: { phase: "checks" } })), ["Auto merge is already waiting on this PR.", "no reviewed commit recorded for this job"]);
		assert.deepEqual(why({}, job({ reviewedSha: undefined })), ["no reviewed commit recorded for this job"], "Merge is off with no reviewed commit");
		assert.deepEqual(why({ review: "REVIEW_REQUIRED" }), ["The repo needs an approving review first."]);
		assert.deepEqual(why({ hold: true, sha: sha("b"), blockers: ["Draft"] }).length, 3, "all of them, not the first");
	});

	test("a PR that is not in the open list is merged or closed; an unreadable GitHub says why", () => {
		assert.deepEqual(mergeWhy(job(), board([pr({ number: 99, url: "https://github.com/o/r/pull/99" })])).reasons, ["PR not found in this folder's open PRs"]);
		assert.deepEqual(mergeWhy(job(), board([pr({ url: "https://github.com/other/r/pull/12" })])).reasons, ["PR not found in this folder's open PRs"], "the same number in another repo is not this PR");
		assert.deepEqual(mergeWhy(job(), { error: "Could not read GitHub: no login" }).reasons, ["Could not read GitHub: no login"]);
	});

	test("the control: Merge enabled with the methods when there is no reason; disabled with the reason in visible text otherwise", () => {
		const ok = mergeHtml(job(), { board: board() }, "rebase");
		assert.match(ok, /<option >squash<\/option><option >merge<\/option><option selected>rebase<\/option>/, "the method chosen before stays");
		assert.match(ok, /<button class="btn primary" data-thread-merge="12" >Merge<\/button>/);
		assert.doesNotMatch(ok, /disabled|thread-merge-why/);
		const red = mergeHtml(job(), { board: board([pr({ blockers: ["1 check failing"] })]) });
		assert.match(red, /<button class="btn primary" data-thread-merge="12" disabled aria-describedby="thread-merge-why">Merge<\/button>/);
		assert.match(red, /<p class="bad-text" id="thread-merge-why">Cannot merge now\. 1 check failing\.<\/p>/);
	});

	test("what auto merge recorded shows beside it, escaped; while the PR loads there is no button", () => {
		const j = job({ autoMerge: { phase: "end", result: "crew does not merge PR #12 itself: <b>x</b>" } });
		assert.match(mergeHtml(j, { board: board() }), /<p class="meta">Auto merge: crew does not merge PR #12 itself: &lt;b&gt;x&lt;\/b&gt;<\/p>/);
		const loading = mergeHtml(job(), undefined);
		assert.match(loading, /Reading the PR on GitHub/);
		assert.doesNotMatch(loading, /<button/);
		assert.equal(mergeHtml({ id: "j", status: "done" }, undefined), "", "a job with no PR link has no control");
	});

	test("a repo that needs your review: a link to the PR's review page comes first, crew builds no review path", () => {
		const html = mergeHtml(job(), { board: board([pr({ review: "REVIEW_REQUIRED" })]) });
		assert.match(html, /<p class="pr-step"><b>First:<\/b> this repo needs an approving review\. <a href="https:\/\/github\.com\/o\/r\/pull\/12\/files" target="_blank" rel="noopener noreferrer">Review PR #12 on GitHub<\/a><\/p>/);
		assert.match(html, /data-thread-merge="12" disabled/, "Merge waits for it, and says so");
		assert.doesNotMatch(mergeHtml(job(), { board: board([pr({ review: "REVIEW_REQUIRED", url: "javascript:alert(1)" })]) }), /pr-step/, "only an https link");
	});

	test("the thread shows it beside the PR link, asks the board for the job's folder, and the sheet sends the existing merge action with the head commit and the folder", () => {
		const read = (f: string) => readFileSync(new URL(`../src/panel/ui/${f}`, import.meta.url), "utf8");
		assert.match(read("thread-view.js"), /<a href="\$\{esc\(m\.prUrl\)\}" rel="noopener noreferrer">Open the pull request<\/a><\/p>\$\{merge\}/);
		assert.match(read("thread-view.js"), /api\(`\/api\/board\?\$\{query\}`\)/);
		assert.match(read("thread-view.js"), /repo: j\.baseRepo \?\? j\.repo/);
		assert.match(read("board.js"), /data-do-merge="\$\{p\.number\}" data-sha="\$\{esc\(p\.sha\)\}" data-repo="\$\{esc\(repo\)\}"/);
		assert.match(read("app.js"), /perform\(\{ action: "merge", profile: "crew", repo: d\.repo, pr: Number\(d\.doMerge\), sha: d\.sha, method \}\)/);
		assert.doesNotMatch(read("thread-merge.js"), /api\(|fetch\(/, "no endpoint of its own");
	});
});
