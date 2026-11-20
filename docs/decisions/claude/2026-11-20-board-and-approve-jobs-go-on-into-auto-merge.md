# Board and approve jobs go on into auto merge

## Context
With Skip push approval on (and headless on), Board jobs ended at done with an open PR. No process started auto merge for them: only `crew run` and `crew resume` call `driveAutoMerge`, and `crew approve` did so only for `skipMergeApproval` jobs.

## Decision
`crew board --issue` calls `driveAutoMerge` after the job ends. `mergeAfterApprove` also goes on when the `mergeAfterPerson` row is off. See ADR 0044.

## Alternatives rejected
- A panel timer that begins a merge phase for every done job: it would merge old PRs too, and it does not help when the panel is closed.

## Why
It is the same path as `crew run`, so the merge checks and the reasons stay in one place (`beginAutoMerge`).

## Consequences
PRs from these jobs merge with no person when their checks are green. PRs from before the change stay open.
