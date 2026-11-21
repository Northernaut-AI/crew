# Skip review together with skip push approval is allowed

## Context
New switches `skipPlan` and `skipReview` skip the planner and reviewer steps. With `skipPushApproval` also on, no person and no model reads the code before the PR opens.

## Decision
Allow the pair. Show a red warning in the panel and CLI. Keep the unattended-push diff guard.

## Alternatives rejected
- Refuse the pair: skip review would then need the push approval.

## Why
The owner chose it (option A, 2026-11-20). The owner owns the risk and the warning makes it visible.

## Consequences
An unreviewed change can reach a PR with no person asked. This path opens a PR and never merges it.
