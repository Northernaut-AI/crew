/**
 * Merge the job's PR from its thread (#268). It reads the PR the board reads (`/api/board`: no new endpoint) and its Merge button opens
 * the Board's merge sheet, which runs the panel's `merge` action: one merge path, with the runner's checks of the commit and the method.
 * The reasons it cannot merge are visible text, not only a greyed button. No DOM access here: the tests import it. Every text goes through esc.
 */
import { esc, httpsUrl } from "./render.js";

const short = (sha) => String(sha ?? "").slice(0, 7);

/** The number in the job's PR link (`https://host/owner/repo/pull/12`), or 0 when it has none. */
export const prNumber = (job) => Number(/^https:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/(\d+)$/.exec(job.prUrl ?? "")?.[1]) || 0;

/** `/owner/repo/pull/12` of a PR link: owner, repo and number, so a PR of the same number in another repo is not this one. */
const prPath = (url) => /^https:\/\/[^/]+(\/[^/]+\/[^/]+\/pull\/\d+)$/.exec(url ?? "")?.[1];

/**
 * Why the PR cannot be merged from here, each as a sentence, and the PR when it is open. `board`: the `github` part of GET /api/board.
 * The block names: GitHub could not be read, the PR is not among the folder's open PRs (merged, closed or another repo), a review was never recorded, auto merge waits on it, `crew:hold`, a head that moved
 * since the review, a review the repo requires, and what the Board shows (`blockers`: a red or pending check, a conflict, a draft...).
 * @returns {{ reasons: string[], pr?: object }}
 */
export function mergeWhy(job, board) {
	if (board.error) return { reasons: [String(board.error)] };
	const path = prPath(job.prUrl);
	const pr = path && board.prs.find((p) => prPath(p.url) === path);
	if (!pr) return { reasons: ["PR not found in this folder's open PRs"] };
	const reasons = [
		...(job.autoMerge?.phase === "checks" ? ["Auto merge is already waiting on this PR."] : []),
		...(pr.hold ? ["The crew:hold label is on it."] : []),
		...(!job.reviewedSha ? ["no reviewed commit recorded for this job"] : pr.sha !== job.reviewedSha ? [`The head moved since the review (reviewed ${short(job.reviewedSha)}, now ${short(pr.sha)}). Review it again.`] : []),
		...(pr.review === "REVIEW_REQUIRED" ? ["The repo needs an approving review first."] : []),
		...pr.blockers.map((b) => `${b}.`),
	];
	return { reasons, pr };
}

/** Under the Merge button: what auto merge recorded for this job (#262), as the job's details show it. */
const autoLine = (job) => (job.autoMerge?.result ? `<p class="meta">Auto merge: ${esc(job.autoMerge.result)}</p>` : "");

/**
 * The Merge control beside the PR link. `live`: the cached read of the board, `{ board, methods }` once loaded. An approving review is
 * a step on GitHub (crew has no review path of its own): a link to the PR's review page, then Merge. `method`: the person's choice.
 */
export function mergeHtml(job, live, method = "") {
	const n = prNumber(job);
	if (!n) return "";
	if (!live?.board) return `<p class="meta">Reading the PR on GitHub...</p>${autoLine(job)}`;
	const { reasons, pr } = mergeWhy(job, live.board);
	const methods = live.board.methods ?? [];
	const review = pr?.review === "REVIEW_REQUIRED" && httpsUrl(pr.url) ? `<p class="pr-step"><b>First:</b> this repo needs an approving review. <a href="${esc(`${pr.url}/files`)}" target="_blank" rel="noopener noreferrer">Review PR #${n} on GitHub</a></p>` : "";
	return `<div class="pr-merge" role="group" aria-label="Merge the pull request">${review}
		<div class="row"><label class="sr" for="thread-merge-method">Merge method</label>
		<select id="thread-merge-method" class="field grow" ${reasons.length ? "disabled" : ""}>${methods.map((m) => `<option ${m === method ? "selected" : ""}>${esc(m)}</option>`).join("")}</select>
		<button class="btn primary" data-thread-merge="${n}" ${reasons.length ? `disabled aria-describedby="thread-merge-why"` : ""}>Merge</button></div>
		${reasons.length ? `<p class="bad-text" id="thread-merge-why">Cannot merge now. ${reasons.map(esc).join(" ")}</p>` : ""}${autoLine(job)}
	</div>`;
}
