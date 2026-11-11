# Contributing

Same process as northernaut-pi: branch, tests first (`npm test`), push, PR, review by a different model, squash-merge. Tier 2 files in `risk-map.yml` need a human approval.

## Before a PR

Run `npm test` and `npm run typecheck`. Both must pass; CI runs both. The typecheck needs the dev dependencies: with `NODE_ENV=production` set, npm leaves them out and `tsc` is not found ("'tsc' is not recognized" on Windows), so run `npm ci --include=dev`, or unset `NODE_ENV`, first. The typecheck is `tsc --noEmit` with `tsconfig.json`: the options of Node's type stripping, and `strict`, for `src/` and `tests/` (ADR 0016). It does not check the panel's browser files (`src/panel/ui/*.js`) or `scripts/*.mjs`. Do not loosen `tsconfig.json`, and do not hide an error with `any`, `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck`; fix the type. `tests/fixtures/gate-rules.ts` is a verbatim copy of northernaut-pi, apart from its header (ADR 0016). The one exception is the line marked in `tests/fixtures/gate-rules-ab2a368.ts`, the older gate kept to test that crew fails safe with it (#143); it is never refreshed. There is no lint script and no linter. A change to the panel also runs `npm run test:ui`: every screen in Chromium at phone and PC size, light and dark, with no console error, error on screen or sideways scroll. CI runs it as its own job (#228); locally it skips when Playwright is not installed (install it outside the repo and set `NODE_PATH`).

The two tests in `tests/sandbox.integration.test.ts` need Docker. They pass on Linux and on macOS (checked on macOS 27.2.1, arm64, OrbStack (Docker Engine 29.8.2), not on Docker Desktop, with the container run as your own `uid:gid`, #60). The #60 failure was in the test (it mounted the temp path through the `/var` link), plus the worktree case, where crew now resolves the shared git folder as it resolves the job folder. If a test fails on another setup, its message shows the container's user and its mounts; add that to #60.

The real-gate test in `tests/e2e.test.ts` loads northernaut-pi's permission gate from `CREW_PI_REPO`. The tests never read this machine's northernaut-pi: with no `CREW_PI_REPO`, `tests/setup.ts` points it at an empty folder (and sets `CREW_TEST_NO_PI_REPO`), so set it to run the real-gate tests. CI checks out northernaut-pi at a pinned commit with the read-only `NORTHERNAUT_PI_TOKEN` secret, and with `CREW_E2E_REQUIRED=1` the test fails, not skips, when the gate is missing (#157). When the gate changes, move the pin in `.github/workflows/ci.yml` by hand, and refresh `tests/fixtures/gate-rules.ts` from the same commit. A PR from a fork gets no secret, so its CI cannot check out the gate.

## What CI runs when

The repo is private, so CI minutes are billed (macOS costs 10 times a Linux minute). `.github/workflows/ci.yml` runs on a pull request, by hand and once a week, never on a push to `main`: branch protection needs the PR up to date with `main`, so the PR run already tested what `main` becomes. A new push to a PR cancels the run before it.

| Job | Pull request | Run workflow (by hand) | Weekly (Monday) |
|---|---|---|---|
| `test` (Linux) | always | yes | no |
| `macos` | only if the PR changes a macOS path | yes | yes |
| `ui` (browser check) | only if the PR changes panel code | yes | no |

A `changes` job (no install, `git diff` against the base) decides `macos` and `ui`. A job it skips reports success to branch protection, so the required checks stay `test`, `macos` and `ui`. If `changes` itself fails, `macos` and `ui` run. The paths are in the `changes` job of `ci.yml`: `macos` for the sandbox, the engines and Jev, `run-options.ts`, every `src` file that reads a real path, a temp folder, a socket or the platform, `tests/helpers`, `package.json`, the lockfile, `.node-version` and the workflows; `ui` for `src/panel`, `scripts/ui-check.mjs`, `package.json`, the lockfile, `.node-version` and the workflows. `tests/ci-minutes.test.ts` pins these rules.

To run all three jobs on any branch (before a risky merge, or when a macOS path is missing from the list): Actions, CI, Run workflow. The weekly macOS run catches a macOS break outside the list. When a macOS-only bug shows up in a PR that did not run `macos`, add its file to the list.

## How we decide

The tier of the paths a PR touches sets who must approve it. The tiers are in `risk-map.yml`.

- Tier 0 (`**/*.md`): any reviewer model can approve.
- Tier 1 (`tests/**`, `src/prompts.ts`, `src/cli.ts`, `src/cli-args.ts`, `src/precedents-cli.ts`, `src/improve-cli.ts`): one human approval.
- Tier 2 (`src/flow.ts`, `src/flow-steps.ts`, `src/flow-asks.ts`, `src/flow-new-job.ts`, `src/flow-proposal.ts`, `src/flow-triage.ts`, `src/flow-repro.ts`, `src/budget.ts`, `src/lock-wait.ts`, `src/job-lock.ts`, `src/flow-fallback.ts`, `src/base-sync.ts`, `src/actions.ts`, `src/review-gh.ts`, `src/run.ts`, `src/git-base.ts`, `src/engine.ts`, `src/pi-json.ts`, `src/config.ts`, `src/settings.ts`, `src/sandbox.ts`, `src/repo-scripts.ts`, `src/tier2-lists.ts`, `src/list-stops.ts`, `src/owner-rules.ts`, `src/owner-job.ts`, `src/owner-check.ts`, `src/step-request.ts`, `src/list-mode.ts`, `src/plain-shape.ts`, `src/ci-checks.ts`, `src/run-options.ts`, `src/bench.ts`, `src/improve/trial.ts`, `src/improve/checks.ts`, `src/improve/test-check.ts`, `src/step-guard.ts`, `src/decisions.ts`, `src/flow-auto.ts`, `src/flow-judge.ts`, `src/review-model.ts`, `src/calls.ts`, `src/chat.ts`, `src/chat-store.ts`, `src/git-checkpoint.ts`, `src/flow-role-step.ts`, `src/flow-stops.ts`, `src/auto-merge.ts`, `src/merge-gh.ts`, `src/revert-net.ts`, `src/gate-proof.ts`, `src/ci-refs.ts`, `src/gh-hosts.ts`, `src/git-push.ts`, `src/pr.ts`, `src/engines/**`, `package.json`, `tsconfig.json`, `.github/**`, `risk-map.yml`, `product-pack.yml`): the code owner, Furkan (@furkanemirsefa), approves. Say `Tier 2: <files>` in the commit body.

Write an ADR first when a change adds a dependency, or changes the gate, the engine, the sandbox or the approval rules. Copy `docs/adr/template.md` to `docs/adr/NNNN-short-title.md` and fill in Context, Decision, Options considered, Consequences, Deciders, Date and Status. The PR that makes the change links the ADR.
