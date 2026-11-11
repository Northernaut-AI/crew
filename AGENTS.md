# AGENTS.md

crew runs durable planner, worker and reviewer jobs on Pi, with human approvals. See `README.md` and `docs/handbook/`.

## Commands

| What | Command |
| --- | --- |
| Unit tests | `npm test` |
| Typecheck | `npm run typecheck` (needs the dev dependencies: `npm ci --include=dev`) |
| End-to-end tests on real Pi | `CREW_E2E_PI=<path to pi> npm test` |
| Panel in a real browser (#228) | `npm run test:ui` (needs Playwright outside the repo: `NODE_PATH=<dir>/node_modules`; skips without it; CI runs it with `CREW_UI_REQUIRED=1`) |
| Real-gate tests | also `CREW_PI_REPO=<northernaut-pi checkout>`; `CREW_E2E_REQUIRED=1` fails a missing Pi or gate instead of skipping it; `CREW_E2E_DOCKER_REQUIRED=1` does the same for Docker (the macOS CI job has none) |
| Claude Code flag contract | `claude` on `PATH` (or `CREW_CLAUDE`): `tests/claude-engine.test.ts` checks every flag crew passes against `claude --help`. It never starts a model session. It skips when no `claude` is found, and fails instead when `CREW_CLAUDE` is set. CI installs the pinned Claude Code (`@anthropic-ai/claude-code@2.1.322` in `.github/workflows/ci.yml`, with `--ignore-scripts`) and sets `CREW_CLAUDE` to its native binary, so there the test is required (#202). The upstream watch reports a new Claude Code and runs the test on it. |

The two tests in `tests/sandbox.integration.test.ts` need Docker. There is no lint script.

## Layout

- `src/`: the code, no build step (Node's type stripping). `src/cli.ts` is the command line, `src/flow.ts` the dispatcher, `src/engines/` the durable engine, the Claude Code engine (`claude*.ts`, ADR 0021), their gate, and Jev in crew's process (`jev.ts`, `jev-broker.ts`, ADR 0022), `src/panel/` the control panel (`src/panel/ui/` is its browser code).
- `tests/*.test.ts`: `node:test`, one file for each area. `tests/e2e/` holds the real-Pi helpers, `tests/fixtures/` the gate copies.
- `docs/handbook/`: the handbook. `docs/handbook/code-reference.md` must name every export (`tests/docs.test.ts`).
- `docs/adr/`: decisions. Copy `template.md`.
- `scripts/`: setup, release notes, the upstream watch.

## Rules

- Tiers are in `risk-map.yml` and `CONTRIBUTING.md`; `tests/repo-hygiene.test.ts` keeps both, and this list, equal.
- Tier 2 (`src/flow.ts`, `src/flow-steps.ts`, `src/flow-asks.ts`, `src/flow-new-job.ts`, `src/flow-proposal.ts`, `src/flow-triage.ts`, `src/flow-repro.ts`, `src/budget.ts`, `src/lock-wait.ts`, `src/job-lock.ts`, `src/flow-fallback.ts`, `src/base-sync.ts`, `src/actions.ts`, `src/review-gh.ts`, `src/run.ts`, `src/git-base.ts`, `src/engine.ts`, `src/pi-json.ts`, `src/pi-markers.ts`, `src/config.ts`, `src/settings.ts`, `src/sandbox.ts`, `src/repo-scripts.ts`, `src/tier2-lists.ts`, `src/list-stops.ts`, `src/owner-rules.ts`, `src/owner-job.ts`, `src/owner-check.ts`, `src/owner-rows.ts`, `src/owner-row-keys.ts`, `src/gate-rows-api.ts`, `src/gate-view.ts`, `src/step-request.ts`, `src/list-mode.ts`, `src/plain-shape.ts`, `src/ci-checks.ts`, `src/run-options.ts`, `src/bench.ts`, `src/improve/trial.ts`, `src/improve/checks.ts`, `src/improve/test-check.ts`, `src/step-guard.ts`, `src/decisions.ts`, `src/flow-auto.ts`, `src/flow-judge.ts`, `src/review-model.ts`, `src/calls.ts`, `src/chat.ts`, `src/chat-store.ts`, `src/git-checkpoint.ts`, `src/flow-role-step.ts`, `src/flow-stops.ts`, `src/auto-merge.ts`, `src/merge-gh.ts`, `src/revert-net.ts`, `src/gate-proof.ts`, `src/gate-log.ts`, `src/ci-refs.ts`, `src/gh-hosts.ts`, `src/git-push.ts`, `src/pr.ts`, `src/engines/**`, `package.json`, `tsconfig.json`, `.github/**`, `risk-map.yml`, `product-pack.yml`): the code owner approves.
- Write an ADR first when a change adds a dependency, or changes the gate, the engine, the sandbox or the approval rules.
- No source file over 400 lines (`tests/repo-hygiene.test.ts`).
- Every change gets a line under `## [Unreleased]` in `CHANGELOG.md`.
- Commits: say why. A commit that changes a Tier 2 file says `Tier 2: <files>` in its body. No attribution lines (no `Co-Authored-By`, no "Generated with"). Never `--no-verify`.
- No `any`, `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck`, and do not loosen `tsconfig.json`.

## northernaut-pi coupling

crew runs inside northernaut-pi's permission gate. A change on one side can need a change on the other.

- **CI pin.** `.github/workflows/ci.yml` checks out northernaut-pi at a full SHA for the real-gate tests; the upstream watch reads the same pin. Move it by hand.
- **Fixture.** `tests/fixtures/gate-rules.ts` is a verbatim copy of northernaut-pi `extensions/lib/gate-rules.ts` at that pin, apart from its header. Refresh it when the pin moves and the file changed.
- **Env contract.** crew passes the gate `CREW_ROLE`, `CREW_ALLOWED_COMMANDS`, `CREW_GRANTED_COMMANDS`, `CREW_TIER2_GLOBS` and `CREW_TIER2_EXCLUDE` (`stepEnv` in `src/engine.ts`). They come only from the job, never from your shell.
- **Plan table.** The planner writes `| # | Step | Files | Test | Tier | Done when |`. crew reads it by position: cell 0 (`#`), cell 2 (Files) and cell 4 (Tier). Keep that order; add columns only at the end.
