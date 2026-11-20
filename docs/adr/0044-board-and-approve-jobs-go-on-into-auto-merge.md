# 0044. Board and approve jobs go on into auto merge

Date: 2026-11-20
Status: Accepted
Deciders: the code owner

## Context
Auto merge (ADR 0024) starts only when a process calls `driveAutoMerge` after the job's last step. `crew run` and `crew resume` call it. Two other paths that end a job at done did not:

- `crew board --issue <n>`: the panel's Board, **Start job**. With **Skip push approval** on, the job pushes and opens a ready PR (`mergesItself` was true), and then nothing merges it. The panel's waiter (`watchAutoMerges`) only looks at jobs that already have a merge phase.
- `crew approve`: `mergeAfterApprove` went on into auto merge only for a job with `skipMergeApproval` (ADR 0028). In headless mode, or with the `mergeAfterPerson` row off (ADR 0036), a person's approve no longer keeps a job from the merge, but no process started the merge.

The owner saw it on 2026-11-20: jobs j202611201212th2t and j202611201718nxwl ended at done with open PRs (load-planner #174 and #184), with headless on. No job had an `autoMerge` state. The owner merged #174 by hand five hours later.

## Decision
- `boardMain` calls `driveAutoMerge` after `startIssue`, as `crew run` does. `beginAutoMerge` still decides if crew may merge, and saves the reason when it may not.
- `mergeAfterApprove` goes on into auto merge for a done job with `skipMergeApproval`, or when the `mergeAfterPerson` row is off. With the row on and no flag, it does nothing, as before.

This replaces the line of ADR 0028 "A job without the flag is not started this way" for the case where the row is off. The rest of ADR 0028 stands.

## Options considered
- Let `watchAutoMerges` begin a phase for every done job with no `autoMerge`: it also works when the panel was closed, but it scans old done jobs and would merge PRs from before the change.
- Call `driveAutoMerge` in the two paths (chosen): the same path as `crew run`, a small change, and the merge checks are unchanged.
- Do nothing: the person merges each PR by hand, also in headless mode.

## Consequences
A Board job with both skips, or one the person approved while `mergeAfterPerson` is off, now merges when its checks are green. A panel run (`CREW_PANEL_RUN=1`) only begins the phase; the panel's waiter does the looks. Jobs that ended at done before this change keep their open PRs. Auto-pick jobs ask for the plan and the push, so `mergeAfterPerson` still refuses them while the row is on.
