# A skipped review writes no verdict

## Context
`skipReview` removes the reviewer step. Downstream code reads `job.verdict` and `job.reviewedSha`: auto merge, the list mode, the push guard, the panel's push call. The job still needs a way on to the push.

## Decision
Leave `job.verdict` unset. Set `job.reviewedSha` to the commit crew's own tests checked. Put the way on in `src/flow-skip-review.ts`, with the same tail as the APPROVE path (uncommitted files, base sync, push approval or the unattended-push guard).

## Alternatives rejected
- Write `verdict = "APPROVE"` with a note: every consumer would treat an unread change as approved, auto merge included.
- Add a new status or a `skipped` verdict value: more states for every switch over `verdict`, for no gain.
- Add the branch inside `flow.ts`: it sits at the 400-line cap.

## Why
An unset verdict is the one value auto merge (`the reviewer's verdict was none, not APPROVE`) and the list mode already refuse. It makes the owner's choice (skip review with skip push) safe in one place: such a job opens a PR but never merges itself.

## Consequences
The panel's "push" call (`waitingCall`) does not wait for a summary on such a job, because it waits only for an APPROVE verdict: the person is told at once. The PR body says "Review skipped". `reviewedSha` is named for the review but holds the checked commit here. See ADR 0045.
