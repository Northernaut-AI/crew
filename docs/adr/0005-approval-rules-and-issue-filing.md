# 0005. Approval, cost cap and issue filing changes

Date: 2026-11-03
Status: Proposed
Deciders: Furkan, oecer

## Context
Crew's approval rules left people stuck in four ways. A job whose last review crossed the cost cap ended as `over_budget` with nothing pushed, and it could not continue. A PR could only go into `main`. A CI job could not wait for a human before it pushed. Crew's commits always skipped repo hooks, also in repos where a hook must run.

House rule 20 says to file the bugs that a step finds outside its task, but the permission gate blocks `gh issue create` in steps. So those findings were lost.

These are changes to the approval rules, so CONTRIBUTING asks for an ADR.

## Decision
- **Cost cap:** the cap no longer stops a push, because a push spends no model money. This also applies to CI: a run whose review crosses the cap opens its draft PR (or writes its hand-off) instead of exiting 3, and the PR shows the cost.
- **Raising the cap:** `crew resume <job> --cost-cap <usd>` continues an over-budget job from where it stopped, up to $50. The value comes from the human, never from `.crew.json`, because a worker can write that file. CI jobs are refused: whoever runs them sets the budget at the start.
- **PR base:** `crew approve <job> --base <branch>` picks the branch that the PR goes into. Crew checks the branch on origin before it pushes.
- **`--confirm-pr`:** a CI job runs every check, then waits for `crew approve` before it pushes. Off by default.
- **`--run-hooks`:** crew's commits in a CI job run the repo's hooks, with variables that look like secrets removed. Off by default.
- **Issue filing:** a step writes a `crew-issues` block. Crew's own process checks it, removes secrets and emails, searches for the same title and files it, at most 10 in one pass. This happens after the push, or when a human asks with `crew issues <job> --file`. `--no-issues` turns off filing on push.

## Options considered
- Let a step run `gh issue create`: simple, but it opens a way out through the gate for text that can come from an outside report. Rejected.
- Read a higher cap from `.crew.json` on resume: no new flag, but a worker could raise its own budget. Rejected.
- Keep stopping a push at the cap: strict, but it throws away a reviewed change to save nothing. Rejected.
- Do nothing: jobs stay stuck, and findings stay lost.

## Consequences
A CI run can now spend past its cap in one case: the last review crosses it and the push still happens. The push itself costs nothing, and the PR shows the cost.

`--run-hooks` runs repo code that a step can edit, outside the permission gate. Removing variables is defence in depth, not a boundary: on a machine with a `gh` login, a hook can still use that login. This is why it is off by default. The sandbox does not change this: `--run-hooks` needs `--ci`, and the sandbox is for local jobs only.

Crew now sends model text to GitHub as issues. The secret and email removal is patterns only, and only an exact title counts as a duplicate. The limit of 10 in one pass keeps a bad report from filing many issues. A failed filing never fails a pushed job.

A PR into a branch other than `main` can show commits that the review did not cover, because job branches start from `main`.
