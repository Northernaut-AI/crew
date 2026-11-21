# The picker decides the review skip at the first pick

Date: 2026-11-21

## Context
The owner wants the model picker to decide whether a job skips the plan and the review (ADR 0045), when a new switch is on. The picker runs once, before the first planner step, and sees only the task text. A later pick exists after the plan, but only when the plan ran.

## Decision
The picker decides both the plan skip and the review skip at its first pick, from the task text (approach A).

## Alternatives rejected
- Plan at the first pick, review at the later pick after the plan (approach B): the picker would see the plan size and Tier 2 files, but it needs more code, and with a skipped plan there is no later pick.
- A rule on the task text, with no model: the picker already reads the task.

## Why
One decision at one place is simple, and it reuses the pick that already exists. The owner chose it knowing the picker cannot see the plan's size or Tier 2 files.

## Consequences
The picker may skip a review on a change that is bigger than the task text shows. Crew limits this: the picker only adds skips, and its review skip is dropped when the push approval is skipped too. Tier 2 files stay enforced by the gate on every worker step and by the stop list before an unattended push.
