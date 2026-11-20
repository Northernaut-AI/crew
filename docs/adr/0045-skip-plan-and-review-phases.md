# 0045. Skip the plan and review phases

Date: 2026-11-20
Status: Accepted
Deciders: the code owner

## Context
Crew always ran a planner step and a reviewer step. `skipPlanApproval` and `skipPushApproval` skip the person's approval of each, but the steps still run and cost money. A small job pays for both. The owner asked to skip the phases themselves, per job at start and as a global default in settings.

## Decision
Two switches, `skipPlan` and `skipReview`: a setting (default off), `--skip-plan` and `--skip-review` on `crew run` and `crew board --issue`, and switches in New job, Start job and Settings. A job saves them at its start, never from a repo. They go through the same `maySkip` rule as the approval skips: never a CI job, never a job on someone else's issue (unless the person picked it by hand), never a fix-PR job.

- **Skip plan:** `planning` goes straight to `working`. No planner step runs. The worker and the reviewer get the task text where the plan was. There is no plan to approve, so a skipped plan counts as a skipped plan approval (`skipsPlan`).
- **Skip review:** after each worker round crew runs its tests (only when `runTests` is on), then the job goes on to the push the way an approving review does (`src/flow-skip-review.ts`). No reviewer step runs. The verdict stays unset. `reviewedSha` is the commit crew checked, so the push still sends that commit and no other.
- The push approval stays its own switch. Skip review without skip push approval stops at `awaiting_push_approval`.
- **Owner's choice:** skip review plus skip push approval is allowed. A red warning shows it, and the unattended-push guard (the stop list on the diff, the push URL, the cost cap) still runs.

## Options considered
- Two booleans beside the two approval booleans (chosen): the same plumbing, the same rules.
- A list of skipped phases (`skip: ["plan", "review"]`): more general, a new shape next to four booleans. Rejected: nothing else needs it.
- A shorthand like `autoApprove`: hides what is skipped. Rejected.
- Write APPROVE for a skipped review: lets auto merge and the list mode treat an unread change as approved. Rejected: the verdict stays unset, so both refuse the job.
- Refuse skip review with skip push approval: safer, but the owner chose to allow it.

## Consequences
A cheap path exists for small jobs. A job with no reviewer can reach a PR with no person asked, if both skips are on: the owner owns that risk. Such a job never merges itself, because auto merge and the list mode need an APPROVE. Tier 2 is still enforced by the gate on every worker step and by the stop list before an unattended push; only the reviewer's NEEDS HUMAN verdict is gone. `--skip-plan` used to be a typo of `--skip-plan-approval` and is now a real flag: a person who types it for the approval skip skips the planner instead. The handbook says so in the flag's row.

With `runTests` off (the default), nothing checks the code before the push approval, and with the push approval skipped too only the stop list on the diff does. With no permission gate (`crew-plain`) a phase skip is refused, as an approval skip is: with no gate and no reviewer no Tier 2 check would be left. The panel says "Review skipped" on the push card and in the inbox, never "The review is ready".

Design: `docs/superpowers/specs/2026-11-20-skip-plan-and-review-phases-design.md`. Plan: `docs/superpowers/plans/2026-11-20-skip-plan-and-review-phases.md`. The owner's choice is in `docs/decisions/user/2026-11-20-skip-review-with-skip-push-allowed.md`; the verdict call is in `docs/decisions/claude/2026-11-20-skipped-review-writes-no-verdict.md`.
