# 0027. Default reasoning levels: medium for every role, chosen by benchmark

Date: 2026-11-10
Status: Accepted
Deciders: Furkan

## Context
`DEFAULTS.models` sets no `:level`, so every role runs at Pi's default, `medium`. `.crew.json.example` suggested `:high` for the planner and the reviewer, but that was never measured (#185).

## Measurement
`crew bench` (ADR 0025) on the owner's Windows PC, 2026-11-10. It replayed the 4 local jobs that can be replayed (`j2026102313365jsr`, `j202610231628o957`, `j202610231810cczh`, `j202610232343vwp1`) at crew `1b7a42b` with northernaut-pi `89befc8`. Both runs used the same worker (`anthropic/claude-sonnet-5-5`), the same engine (Pi) and the same skills. Only the planner and reviewer levels differed. The `:high` run used a separate crew home with only these 4 jobs and a `settings.json` that set the two levels.

| Planner and reviewer | Approved | Worker rounds | Person touches (plan / push / commit) | Cost |
| --- | --- | --- | --- | --- |
| `medium` (`anthropic/claude-opus-5-5`, `openai/gpt-6-sol`) | 3 of 4 | 6 | 3 / 3 / 1 | $2.91 |
| `:high` (same models) | 3 of 4 | 4 | 3 / 3 / 1 | $2.79 |

**Per job:** the three comparable jobs are APPROVE in 1 round at both levels. Their cost is $2.34 at `medium` and $2.39 at `:high` (+2%).

**The fourth job:** `j202610231810cczh` ("Record a green E2E run against a reset database") needs a real database, so a replay cannot finish it. It stops at a commit at both levels. It ran 3 review rounds at `medium` and stopped before a review at `:high`, so its rounds and cost are not comparable. All of the round difference comes from this job.

## Decision
- The defaults stay at `medium` for every role.
- At this sample size, `:high` for the planner and the reviewer showed no gain in approvals, rounds or person touches, and it cost slightly more on the comparable jobs.
- `.crew.json.example` no longer suggests `:high` for the planner and the reviewer. The `:level` syntax stays in the handbook.

## Consequences
- The sample is small: 4 jobs, one run per level, and one job that is not comparable. A real difference of one approval or one round could go unseen.
- Run the bench again with `--last 10` or more once more local jobs exist. Change the default only when `:high` wins on approvals, rounds or touches without more than 25% extra cost (the bench plan's rule from #183).
- A person can still set any level per role in settings or `.crew.json`. The coach (`crew improve`) keeps its own level in the example, because no bench measures it.
