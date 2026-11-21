# 0046. The picker decides the plan and review skips

Date: 2026-11-21
Status: Accepted
Deciders: the code owner

## Context
ADR 0045 added `skipPlan` and `skipReview`. A person sets them for one job, or for every job in Settings. A small job should skip both steps and a risky job should keep both, but the person does not want to decide this for each job. The model picker (ADR 0037) already reads the task and picks models once, before the job's first planner, worker or reviewer step. The owner asked that, with a new switch on, the picker also decide the two skips.

## Decision
A switch `pickSkips`: a global setting (default off), `--pick-skips` and `--no-pick-skips` on `crew run` and `crew board`, and switches in the panel. A job saves it at its start, never from a repo, and never for a CI job or a `crew-plain` job. With it on, the picker's first answer gets a `phases` entry: skip or keep the plan, skip or keep the review, each with a reason. Crew applies the answer to `job.skipPlan` and `job.skipReview`, so `maySkip` and the rest of ADR 0045 hold unchanged.

- The picker decides at its first pick, from the task text only (the owner's choice, `docs/decisions/user/2026-11-21-picker-decides-skips-at-first-pick.md`). It cannot see the plan's size or the Tier 2 files.
- The picker only adds a skip. A phase that a flag or the settings already skip is not asked. A skip is never turned off.
- The picker's review skip is dropped when the push approval is skipped too, and in headless mode (which goes on to the push with no person and no stop-list check). No reviewer and no person together stays the owner's own choice (ADR 0045).
- A job on someone else's issue is asked about no phase, also inside an active list run, unless the person picked the issue by hand (found by the final review: a list run lets its jobs skip, but the issue text is not the owner's).
- With the switch on, the first pick runs even when no model list has two entries. The prompt then asks for the phases only. The first pick runs before the flow reads `skipsPlanStep`, so a skipped plan never starts the planner.
- A picker step that fails or answers badly skips nothing. The job goes on, and `picks.problem` says why.
- `--pick-skips` with `--no-skip-plan` or `--no-skip-review` is refused: a person cannot pin a phase and hand it to the picker. The decision cannot change after the job starts.

## Options considered
- Decide at the first pick, from the task (chosen): one decision at one place, little code.
- Plan at the first pick, review at the later pick after the plan: the picker sees the plan size and Tier 2, but a skipped plan has no later pick, and it needs more code. Rejected by the owner.
- A rule in code on the task text: the picker already reads the task and weighs the risk. Rejected.

## Consequences
A cheap path that needs no decision from the person. The picker may skip a review on a change that is bigger than the task text shows. Crew limits this with the rules above, and the gate and the stop list before an unattended push still apply (ADR 0045). The picker step's line and the job card say what it decided and why, so the owner can watch the choices. Rollback: an older crew refuses a `settings.json` with `pickSkips` ("unknown setting"): remove the key first. An older crew ignores `Job.pickSkips` and `picks.phases`.

Design: `docs/superpowers/specs/2026-11-21-picker-decides-phase-skips-design.md`. Plan: `docs/superpowers/plans/2026-11-21-picker-decides-phase-skips.md`.
