# 0032. Crew's own Tier 2 list moves from risk-map.yml to the settings

Date: 2026-11-12
Status: Accepted
Deciders: oecer

## Context
Crew's repo had a committed `risk-map.yml` with 60 Tier 2 files. A repo map beats the settings: `tier2Paths` only adds to it and `tier2Exclude` is ignored while it exists (ADR 0013). So no setting could let a crew job change crew's own flow, settings or engine code without a person. Job j202611121647dhyj (#317) stopped six times, failed, and spent $50, because its task edits Tier 2 files that the gate refuses to every crew step.

## Decision
Delete `risk-map.yml` from crew's repo. With no map, crew uses its built-in list (`package.json`, `.github/**`, `.env*`, `.npmrc`, `migrations/**` and the like) and the gate's own rules, plus the code owner's `tier2Paths` and `tier2Exclude` from crew's settings (the panel: Settings, Files that need a person). The code owner fills that list as needed, with no commit.

## Options considered
- Empty the `tier2` list in the file: the map still exists, so there would be no built-in list at all, and `package.json`, workflows and secrets lose their guard.
- Delete the file (chosen): the built-in list stays, and every other path is the owner's call in the settings.
- Keep the file: nothing changes, and a Tier 2 task stays a hand job.

## Consequences
Crew jobs can now change crew's own flow, engine, sandbox and settings code with no person approving, unless the owner adds those paths as `tier2Paths`. A bad job could weaken the guard that checks it. The owner accepts this and can add paths back at any time. The settings file is per machine and is not reviewed in a PR, and a CI job (no settings) uses the built-in list. `tests/repo-hygiene.test.ts` now fails if a `risk-map.yml` comes back.
