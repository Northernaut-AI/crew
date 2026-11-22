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

- Tiers: Tier 0 (`**/*.md`) and Tier 1 (`tests/**`, `src/prompts.ts`, `src/cli.ts`, `src/cli-args.ts`, `src/precedents-cli.ts`, `src/improve-cli.ts`) are in `CONTRIBUTING.md`.
- Tier 2 has no list in this repo: no `risk-map.yml` (ADR 0032). With no map, crew uses its built-in list (`package.json`, `.github/**`, `.env*`, `.npmrc`, `migrations/**` and the like), the gate's own rules, and the `tier2Paths` the code owner sets in crew's settings (Settings, Files that need a person). The code owner approves those. Change that list in the settings, not in the repo.
- Write an ADR first when a change adds a dependency, or changes the gate, the engine, the sandbox or the approval rules. Write it in the same PR; do not wait for a person.
- Headless (ADR 0036): the owner decides in crew's settings (`headless`, `askFor`) where crew still asks a person. Where a stop row is off, no person approves it. Then an agent may change any file of this repo: the engine, the gate rules, the sandbox, the auth and approval code, Tier 2 files and these docs. A job must not stop and wait on its own for a rule in this file. The one closed area is crew's own state (the panel token, `settings.json`, `jobs/`): the permission gate refuses a step there. That is a refusal, not a stop row.
- No source file over 30000 bytes, counted with LF line ends (`tests/repo-hygiene.test.ts`, ADR 0049). Split a file by responsibility; do not pack lines.
- Every change gets a line under `## [Unreleased]` in `CHANGELOG.md`.
- Commits: say why. A commit that changes a Tier 2 file says `Tier 2: <files>` in its body. No attribution lines (no `Co-Authored-By`, no "Generated with"). Never `--no-verify`.
- No `any`, `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck`, and do not loosen `tsconfig.json`.

## northernaut-pi coupling

crew runs inside northernaut-pi's permission gate. A change on one side can need a change on the other.

- **CI pin.** `.github/workflows/ci.yml` checks out northernaut-pi at a full SHA for the real-gate tests; the upstream watch reads the same pin. Move it by hand.
- **Fixture.** `tests/fixtures/gate-rules.ts` is a verbatim copy of northernaut-pi `extensions/lib/gate-rules.ts` at that pin, apart from its header. Refresh it when the pin moves and the file changed.
- **Env contract.** crew passes the gate `CREW_ROLE`, `CREW_ALLOWED_COMMANDS`, `CREW_GRANTED_COMMANDS`, `CREW_TIER2_GLOBS` and `CREW_TIER2_EXCLUDE` (`stepEnv` in `src/engine.ts`). They come only from the job, never from your shell.
- **Plan table.** The planner writes `| # | Step | Files | Test | Tier | Done when |`. crew reads it by position: cell 0 (`#`), cell 2 (Files) and cell 4 (Tier). Keep that order; add columns only at the end.

## Issue areas

Each GitHub issue gets one or more `area:` labels from this list: `area: engine` (`src/engines/`, `src/engine.ts`), `area: flow` (`src/flow*.ts`), `area: picker` (the model picker, ADR 0037), `area: panel` (`src/panel/`), `area: gate` (the permission gate, Jev), `area: sandbox`, `area: cli`, `area: board`, `area: ci`, `area: settings`, `area: improve` (`src/improve/`), `area: docs`.
