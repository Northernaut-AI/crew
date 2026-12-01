# Reviewer browser: start now, reviewer only (#196, 1B and 2B)

## Context
#196 asked two questions: start now or after the gate work (#273, PRs #376 and #377), and give the browser to the worker and the reviewer or to the reviewer only.

## Decision
1B: start after the gate work. It merged on 2026-11-19, so the work starts now. 2B: the reviewer only, at first. ADR 0051 records the design.

## Alternatives rejected
1A (start while the gate work was open); 2A (the worker and the reviewer at once).

## Why
One change at a time to the engine and the sandbox keeps a test failure easy to trace. The reviewer does not edit code, so the first version has one role to secure and test.

## Consequences
The worker gets a browser only after the reviewer's runs show the limits hold, in its own ADR.
