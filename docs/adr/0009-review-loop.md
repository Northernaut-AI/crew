# 0009. Review loop: who gets the work back, and what can block

Date: 2026-11-05
Status: Accepted
Deciders: oecer

## Context
Job `j202611051044ffkm` ran 5 reviews and 2 worker steps. The worker got review feedback one time. Four reviews read the same code, because `crew approve` on `needs_human` always started a review, and each review found a different reason to block. The code was never committed and no test ran, because the permission gate blocked `git commit` and the test commands when Jev gave no answer (#69). An approval would have pushed the base commit, not the work (#71).

A local reviewer had no plan, no scope rule, and no memory of the last review. CI reviewers had the plan and the scope rule, because of an earlier fix (#16).

These are changes to the approval rules, so CONTRIBUTING asks for an ADR.

## Decision
- **Approve on `needs_human`:** crew commits uncommitted edits (not in a sandbox job). New code goes to the reviewer. No new code goes to the worker, with the last review. A review with no verdict runs again. It never goes straight to a push.
- **Commits:** crew commits what each local worker round leaves, with repo hooks off, as in CI and sandbox jobs.
- **Tests:** crew runs a local job's test command before the first worker step and on each new commit before a review. A failure that this job caused goes back to the worker, at most 2 times. A suite that already failed cannot block.
- **Round limit:** `maxReviewRounds` counts finished reviews. After the limit, each approve buys one worker step and one review.
- **What can block:** only a `[must]` item. Crew enforces this: REQUEST CHANGES with no `[must]` item counts as APPROVE, and a note says so. The prompt limits a `[must]` item to a defect this diff causes, a test it breaks, a required plan step not done, or a security problem in it. After the first review, only an open `[must]` item or a problem that the new changes caused can block.
- **Issue filing:** a local job files at each stop once a worker step ran, unless `--no-issues`. Update (#81): not when a person rejects it, and a board or fix job files only after its push, because other people wrote its issue or CI log; `crew issues <job> --file` still files on request. A CI job is unchanged: after its push, only with `--file-issues`. Within a job, one finding per title or per file and line.

## Options considered
- Give local jobs the CI allowed-command list, so the worker can commit and test: it opens the gate for commands that a model chooses. Crew's own commit and test run needs no gate change. Rejected.
- Refuse Approve when the code did not change: safe, but the person then has no way to send the review to the worker. Rejected.
- Add a new `testing` job status: clearer in the panel, but every status list must learn it, and the job status `reviewing` already covers the run. Rejected for now.
- File only after a person accepts the push: the old rule. A job that never pushes loses its findings. Rejected.

## Consequences
**Update (#76):** the host test run is opt-in now: `runTests` in settings, or `crew run --run-tests`. Off by default, never for board or fix jobs, and never for a sandbox job. The run sets `CI=1` and stops the whole process tree when it ends. The paragraph below is what the run exposes when it is on.

**Crew now runs code that a worker wrote on your machine, outside the permission gate, in a local job with a test command.** This is the same exposure as CI and `--run-hooks`. Removing variables that look like secrets is defence in depth, not a boundary: a test can still use a `gh` login and the checkout's git credentials. A job with a `sandbox` does not do this. Use a sandbox for a task that you do not trust.

Crew's commits skip repo hooks. A hook is repo code that a step could have edited. The test run replaces part of what a pre-commit hook checks.

Findings now reach GitHub with no person at the push. A board job's text comes from other people, so a bad report can file issues after a person approves its plan. The cleaning and the limit of 10 in one pass still apply.

A review with no `[must]` item passes even if its prose describes a real problem. The note and the PR body show that crew decided. The `[must]` match is loose on purpose, so a false hit only keeps the job in review.

The rules on later reviews are prompt text. A model can ignore them. Crew's own checks are the commit, the test run, and the `[must]` rule.

The test run takes time before the first worker step and before each review, and the panel shows the job as `working` or `reviewing` during it.
