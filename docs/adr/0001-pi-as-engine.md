# 0001. Pi as the crew engine, Pi Durable later

Date: 2026-10-22
Status: Accepted
Deciders: Furkan

## Context
We need agents (planner, worker, reviewer) to work together on any repo without a human passing
messages, survive crashes, and stop for human approval before anything leaves the machine.
Pi Durable 1.4.0 on npm ships only the low-level runtime; the coding agent built on it is not
published, and its API may still change.

## Decision
Use Pi itself as the engine: each role step is one `pi --mode json --session-id <job>-<role>-r<n>`
run, and the job state (the logbook) is saved to `~/.crew/jobs` before and after every step.
Keep the engine behind the `Engine` interface so Pi Durable can replace it later.

## Options considered
- Pi Durable raw: true task checkpoints, but logins, skills and the permission gate must be
  rebuilt by hand on an experimental API.
- Pi as the engine (chosen): reuses logins, skills, house rules, gate and router; step-level
  durability; a step cut off mid-run continues in its own saved Pi session.

## Consequences
Durability is per step, not per tool call: a resumed step continues its Pi session, so a tool
call that was running at the crash is not replayed automatically. Each step is a separate
process (a few seconds of start-up). Swapping engines touches only `src/engine.ts`.
