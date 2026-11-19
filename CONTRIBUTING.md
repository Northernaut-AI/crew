# Contributing

Same process as northernaut-pi: branch, tests first (`npm test`), push, PR, review by a different model, squash-merge. Tier 2 files (see How we decide) need a human approval, unless the owner turned that stop off in crew's settings (`headless`, `askFor`, ADR 0036).

## Before a PR

Run `npm test` and `npm run typecheck`. Both must pass; CI runs both. The typecheck needs the dev dependencies: with `NODE_ENV=production` set, npm leaves them out and `tsc` is not found ("'tsc' is not recognized" on Windows), so run `npm ci --include=dev`, or unset `NODE_ENV`, first. The typecheck is `tsc --noEmit` with `tsconfig.json`: the options of Node's type stripping, and `strict`, for `src/` and `tests/` (ADR 0016). It does not check the panel's browser files (`src/panel/ui/*.js`) or `scripts/*.mjs`. Do not loosen `tsconfig.json`, and do not hide an error with `any`, `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck`; fix the type. `tests/fixtures/gate-rules.ts` is a verbatim copy of northernaut-pi, apart from its header (ADR 0016). The one exception is the line marked in `tests/fixtures/gate-rules-ab2a368.ts`, the older gate kept to test that crew fails safe with it (#143); it is never refreshed. There is no lint script and no linter. A change to the panel also runs `npm run test:ui`: every screen in Chromium at phone and PC size, light and dark, with no console error, error on screen or sideways scroll. CI runs it as its own job (#228); locally it skips when Playwright is not installed (install it outside the repo and set `NODE_PATH`).

The two tests in `tests/sandbox.integration.test.ts` need Docker. They pass on Linux and on macOS (checked on macOS 27.2.1, arm64, OrbStack (Docker Engine 29.8.2), not on Docker Desktop, with the container run as your own `uid:gid`, #60). The #60 failure was in the test (it mounted the temp path through the `/var` link), plus the worktree case, where crew now resolves the shared git folder as it resolves the job folder. If a test fails on another setup, its message shows the container's user and its mounts; add that to #60.

The real-gate test in `tests/e2e.test.ts` loads northernaut-pi's permission gate from `CREW_PI_REPO`. The tests never read this machine's northernaut-pi: with no `CREW_PI_REPO`, `tests/setup.ts` points it at an empty folder (and sets `CREW_TEST_NO_PI_REPO`), so set it to run the real-gate tests. CI checks out northernaut-pi at a pinned commit with the read-only `NORTHERNAUT_PI_TOKEN` secret, and with `CREW_E2E_REQUIRED=1` the test fails, not skips, when the gate is missing (#157). When the gate changes, move the pin in `.github/workflows/ci.yml` by hand, and refresh `tests/fixtures/gate-rules.ts` from the same commit. A PR from a fork gets no secret, so its CI cannot check out the gate.

## What CI runs when

GitHub Actions does not run for this repo (#378): the organization's Actions minutes are used up, and the owner chose to keep every check local. `.github/workflows/ci.yml` stays for a manual run (Actions, CI, Run workflow) once Actions works again, but nothing depends on it: no run on a pull request, a push or a schedule. The upstream watch runs by hand only, too. Every run of the local gate below is on our own machines, macOS included.

## The local gate

A PR merges only after all of these passed on its exact head commit, up to date with `main`. GitHub does not check this (#379): the ruleset `protect-main` requires a PR and squash merges, and no status. The record is a comment on the PR, written before the merge, with the commit and the counts of each run (`Linux 2551/0 e2e, Windows 2443/0, ui ok`). Who can also posts them as the commit status `test` (`gh api repos/Northernaut-AI/crew/statuses/<sha> -f state=success -f context=test -f description="..."`); that status is optional.

| Run | Where | Command |
|---|---|---|
| Linux, end-to-end required | a clean checkout, `npm ci --ignore-scripts` | `npm run typecheck`; `npm test` with `CREW_E2E_REQUIRED=1`, `CREW_E2E_PI` (Pi as pinned in `ci.yml`), `CREW_CLAUDE` (Claude Code as pinned), `CREW_PI_REPO` (northernaut-pi at the pinned commit) |
| Windows | the owner's PC | `npm test` |
| Browser check, if `src/panel` or `scripts/ui-check.mjs` changed | Linux | `npm run test:ui` with `CREW_UI_REQUIRED=1` |
| macOS, if a macOS path changed (the `macos_paths` list in `ci.yml`) | the owner's Mac | `npm test` |

A failed or skipped required run means no merge. A test that fails on `main` too is no reason to merge around it: fix it in the PR, or file it and get the owner's go. To bring the PR run back when Actions works again, add `pull_request:` to `ci.yml`: its `changes` job then runs `macos` and `ui` only when their paths change.

## How we decide

The tier of the paths a PR touches sets who must approve it. Tiers 0 and 1 are listed here; Tier 2 is in crew's settings, not in the repo.

- Tier 0 (`**/*.md`): any reviewer model can approve.
- Tier 1 (`tests/**`, `src/prompts.ts`, `src/cli.ts`, `src/cli-args.ts`, `src/precedents-cli.ts`, `src/improve-cli.ts`): one human approval.
- Tier 2: crew's built-in list (`package.json`, `.github/**`, `.env*`, `.npmrc`, `migrations/**` and the like) and what the code owner adds as `tier2Paths` in crew's settings (ADR 0032): the code owner approves. This repo has no `risk-map.yml`.

Write an ADR first when a change adds a dependency, or changes the gate, the engine, the sandbox or the approval rules. Copy `docs/adr/template.md` to `docs/adr/NNNN-short-title.md` and fill in Context, Decision, Options considered, Consequences, Deciders, Date and Status. The PR that makes the change links the ADR.
