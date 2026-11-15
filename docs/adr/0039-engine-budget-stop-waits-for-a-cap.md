# 0039. A step the engine stops at its budget waits for a new cap

Date: 2026-11-15
Status: Accepted
Deciders: the code owner

## Context
The Claude Code engine holds each step to `--max-budget-usd` (ADR 0021): what the job's cap, or crew's spending cap for all jobs, leaves. When a step reaches it, the engine ends the step with an error. The flow's catch block turned every step error into `failed`. So the job showed as a failure ("Failed: over budget: Claude Code stopped at the step's budget"). It never asked for a new cap. The cap check at the top of the loop does ask (`over_budget`, `resumeFrom` kept), but a step stopped inside the loop did not reach it. A plain resume then started the same step again with almost no budget.

## Decision
A step error that carries `overBudget` (the engine's own marker, set for `error_max_budget_usd` and for a step with under $0.01 left) ends the job as `over_budget`, with `resumeFrom` kept, as the cap check does. The panel asks for a new cap (**Continue with a new cap**) when a job went over its own cap and can continue. A job that crew's spending cap for all jobs stopped keeps its own card.

## Options considered
- Option A: leave the step running past the cap. Rejected: the step budget is the only hard limit on a Claude Code step; removing it lets one step spend without bound.
- Option B (chosen): keep the limit, change only what the job becomes. The step's work so far is lost either way (the engine killed it); the job keeps its place and the person decides.
- Do nothing: the job fails, and a person must find out that the cause was the cap, not an error.

## Consequences
A job stopped by a step budget is `over_budget`, not `failed`, so it shows under **Needs you** and the metrics count it as a cap stop. A resume with a higher cap runs the step again from its start. Pi steps are unchanged: Pi does not hold a step to a budget, and the loop's check stops the job after the step. Anything that reads `failed` for this case (a script that looks for a failed job) now sees `over_budget`.
