# #273: dart format as an owner row, and run 1 follows testsLocally

## Context

Issue #273 asks for "ask me for nothing, except these". Its case was `dart format lib test 2>&1 | tail -3; flutter test 2>&1`, parked by Jev at 35% and 36%. The handoff comment of 2026-11-12 left two questions for the owner. First: is "allow list + Jev + `dart format lib test` as an owner row" enough, or should `dart format` be handled another way? Second: should `run: 1` follow `testsLocally` only, or get its own switch?

## Decision

1. The owner adds `dart format lib test` as an exact allowed command row in crew's settings. `dart format` stays off the gate's allow-list classes.
2. `run: 1` follows `testsLocally` only (and a sandbox with no network), as ADR 0008 ruling 1 says. There is no separate switch.

## Alternatives rejected

- `dart format` as a gate class, or only as `--output=none --set-exit-if-changed` after an upstream fix: a planted `analysis_options.yaml` with `include:` makes `dart format` print a line of any file. No upstream fix exists yet.
- A separate switch for `run: 1`: one more setting for the same trust line that `testsLocally` already draws.

## Why

An exact owner row runs only that command, as the owner typed it. Class X runs repo code, so it belongs where crew already runs worker code with no person.

## Consequences

- With `flutter test` in class X and `dart format lib test` as an owner row, the #273 case needs no person once class X applies on the host (#273 item 3).
- The owner adds the row in the panel: Settings, Allowed commands. An agent cannot change `settings.json`.
