# 0046. A step budget is at most the job cap limit

Date: 2026-11-21
Status: Accepted
Deciders: the code owner

## Context
ADR 0041 lets a job cost cap be `"unlimited"`, bounded only by crew's spending cap for all jobs (`spendCapUsd`). `remainingUsd` (`src/budget.ts`) gave such a job's step all that the spending cap had left. A Claude Code step reserves that amount while it runs (`reserveBudget`, #200). So one unlimited job blocked every other Claude Code step for up to `RESERVE_WAIT_MS` (10 min), and then those steps failed (#403). With no spending cap, `remainingUsd` could return `Infinity`, and `claudeArgs` reported it as "over budget" (#400). `budgetStop` stops that case first today, so it was a latent trap.

## Decision
`remainingUsd` never returns more than `MAX_COST_CAP_USD` ($50), the limit of a number job cap. A number cap is already at most that limit, so its jobs see no change. An unlimited job's step gets, and reserves, at most $50; its next step gets $50 again. The job as a whole is still bounded only by the spending cap.

## Options considered
- Clamp only in `reserveBudget`: fixes #403, but the step's `--max-budget-usd` and the judge's budget would still use the unclamped value, and #400 stays.
- A new setting for the step ceiling: one more value to explain; no one asked for it.
- Clamp in `remainingUsd` with `MAX_COST_CAP_USD` (chosen): one place, every caller gets a finite budget, and the ceiling already means "the most one job may spend at once".
- Do nothing: one unlimited job stops all parallel Claude Code jobs.

## Consequences
Two unlimited jobs under one spending cap now run their Claude Code steps at the same time. A single step of an unlimited job cannot spend more than $50; a step that needs more reaches Claude Code's `--max-budget-usd` and ends as any over-budget step does today. Rollback: remove the `Math.min` in `remainingUsd`.
