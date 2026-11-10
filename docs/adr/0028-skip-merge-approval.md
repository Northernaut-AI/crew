# 0028. A per-job "skip PR approval" that reuses auto merge

Date: 2026-11-10
Status: Proposed
Deciders: Furkan, oecer

## Context
A person can skip the plan approval and the push approval for one job (`skipPlanApproval`, `skipPushApproval`, ADR 0008, ADR 0024). The PR approval, the merge, has no per-job skip. The only merge without a person is the global `autoMerge` (#116, ADR 0024). It is on for every job and it leaves out two kinds of job:

- a job that is not the person's own: a board or issue job, a CI job, a fix job and a list run's job (`ownJob` in `src/auto-merge.ts`);
- a job where a person approved a step (`personApproved`, or a push that a person approved).

#267 asks for a flag on one job that lets crew merge that job's PR with no person tapping Accept. #262 found that auto merge skips the first kind in silence: no reason on the job page, so "Merge my PRs" looked broken.

The risk is plain: with this flag, agent output reaches `main` with only the checks and an agent reviewer between. Any path that lets issue text, a PR body, `.crew.json` or a step set the flag is an injection route to `main`. This ADR changes the approval rules, so it comes first (house rule: ADR before code).

## Decision

### 1. Reasons (#262)
`beginAutoMerge` records a reason for every job it does not merge, in the same shape as the `personNeeded` branch (`crew does not merge PR #n itself: <why>`, a call in the summary, shown on the job page). One text for each class that is not the person's own: a CI job, a fix job, a list run's job, an issue or board job. A job with no GitHub PR (#223) and a folder with `autoMerge` off stay silent, as before: the person chose that. The Settings switch's on-text names the exclusions in one line.

### 2. The flag
`skipMergeApproval` is a field of the job, like `skipPlanApproval`. It is **one more way to enter the same auto merge path**, not a second merge path: `beginAutoMerge`, `mergeLook`, `notYet`, `mergePr` and the revert net run unchanged. The flag changes one thing only: `personNeeded` no longer refuses a job because a person approved a step (`personApproved`) or approved the push. The person asked for the merge on this job, so those approvals do not count against it.

Who can set it:

| Source | May set it |
| --- | --- |
| The New job form (a third box next to the two skips; the panel token rule is the same: every panel POST needs the token) | yes |
| `crew run --skip-merge-approval` (a person-only command: `CREW_ROLE` refuses it and the gate blocks it) | yes |
| `settings.json` | no: the flag is per job, so a global setting would make it the default for every job |
| `.crew.json`, issue text, a PR body, any step output or any other agent output | no, never |
| `crew board`, a list run, a CI job, `crew resume` | no |

`newJob` writes it only when the start options carry it, and only for a job that is the person's own. Nothing reads it back from the repo, and no step can write `job.json`.

### 3. Which jobs
The flag applies only to jobs auto merge would accept as crew's own (`ownJob`). **Never** to an issue or board job, a CI job, a fix job or a list run's job, whoever wrote the issue. These jobs are refused with their #262 reason. Reason: #90 shows why a stranger's issue text must not reach `main` unattended, and crew cannot tell a stranger's issue from the logged-in user's with enough certainty. A later ADR may widen this, for example for an issue the logged-in user wrote.

### 4. Conditions that stay (and where the flag goes on)
When a person's `crew approve` finishes a flagged job (status done), the same command goes on into auto merge (`mergeAfterApprove` calls `driveAutoMerge`, which calls `beginAutoMerge`): the approval was the job's last stop. A job without the flag is not started this way.

Every other auto merge condition holds unchanged. With the flag, crew still needs:

- proof of the permission gate for the run (`gateProven`);
- every required check passed (or every check on the head, or no CI plus crew's own passing test round);
- the reviewer approved the exact head commit: the head is the commit crew pushed, merged with `--match-head-commit`. Without the flag, a push that no person approved proves the review (`autoPushed` is set only on an APPROVE). With the flag a person may have approved the push, which is a decision to push, not to merge, so crew reads the review itself and requires all three: `verdict` is `APPROVE` from the reviewer, `reviewedSha` equals `pushedSha`, and crew did not rewrite the verdict (`verdictRewritten`, saved when a REQUEST CHANGES with no [must] item is counted as APPROVE). Otherwise it merges nothing and records why;
- no Tier 2 file in the PR (new at the merge look, for every job: the job's Tier 2 globs against GitHub's file list), and no CI config change;
- cost under the cap (`costTotal` not over `costCap`, checked again at the merge look);
- branch protection kept, never `--admin`, never `--auto`; no `crew:hold` label; no open review thread; no change request; the PR open, not a draft, on the base crew opened it into;
- `autoMerge` on for the folder. The switch stays the one kill switch: with it off, a job with the flag records "Merge my PRs is off" and merges nothing.

The PR body and the job page say "merged with no person approving" when crew merged it, or the recorded reason it did not.

## Options considered
- A second merge path for flagged jobs: rejected. Two paths drift apart, and the safety conditions are the hard part.
- A global `skipMergeApproval` in settings.json: rejected. The request is per job; a global value is `autoMerge`.
- Allow issue jobs when the logged-in user wrote the issue (#267 proposal): rejected for now (see 3); the flag can widen later.
- Let the flag ignore the `autoMerge` switch: rejected. It would remove the person's one kill switch.
- Do nothing: a person taps Accept on every PR, or leaves `autoMerge` on and loses every job where they approved a step.

## Consequences
Easier: a person can get one job merged with no tap, even after they approved its plan, and every refusal says why on the job page.
Harder: the flag is a new route to `main`. Tests pin the sources: the flag from `.crew.json`, issue text or a worker step is ignored, and each refusal (failing check, new head commit, Tier 2, cost over the cap, issue job) was broken once in a mutation run to prove its test fails.
Risk that remains: a reviewer model that approves bad code and checks that do not cover it. The flag is off by default and shows a red warning on the New job form. The code owner watches `src/auto-merge.ts` and `src/flow-new-job.ts` (Tier 2).
