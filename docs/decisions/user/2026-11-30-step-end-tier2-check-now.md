# Build the step-end Tier 2 check now (#273, option A)

## Context
#273 item 6: crew found a Tier 2 file that a command changed only at the push. The owner chose between building a step-end check now (A) or after jobs with `gateList` on had run (B).

## Decision
Option A: build it now (ADR 0050).

## Alternatives rejected
Option B: wait for data from jobs with `gateList` on.

## Why
In the 30-day baseline, Tier 2 stops were 41 of 76 person touches. An earlier stop saves the review of a change the person may reject.

## Consequences
Each Tier 2 stop of an unattended push comes one step earlier. The number of stops does not change.
