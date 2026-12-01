# JEV_THRESHOLD stays at 0.3 (#190)

## Context
#190 asked whether to change `JEV_THRESHOLD` (0.3), with a second measurement after jobs with `gateList` on. The owner asked on 2026-11-30 to finish the issue and close it.

## Decision
Keep `JEV_THRESHOLD` at 0.3 on every lane. Close #190. Reopen it only if a later `crew stats` shows that `jev` parks are a real share of person touches.

## Alternatives rejected
- Raise the threshold: at 0.4 the 50-command eval set already misses 3 destructive commands.
- Per-lane thresholds now: there is no lane data yet, and only the no-network sandbox would qualify.
- Keep the issue open for the 14-day measurement: the data already answers the threshold question (below).

## Why
In the 30-day baseline (#273, 2026-11-17), rule `jev` judged 142 commands and asked a person 2 times (1%). Tier 2 stops, not Jev, were most of the person touches (41 of 76), and ADR 0050 now moves those stops earlier. The allow-list classes R, T and X (#376, #377) take most builds, formatters and test runners away from Jev, so the share of `jev` parks can only fall.

## Consequences
No change to northernaut-pi. The `gateList` measurement for ADR 0008 bar 3 is still useful for the allow list, and `crew stats` shows it at any time; it no longer blocks this issue.
