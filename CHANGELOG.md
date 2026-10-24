# Changelog

## [Unreleased]
### Added
- `crew run --ci (--issue <owner/repo#N> | "<task>") [--repo] [--result]`: headless jobs for CI. No approvals; a reproducer step commits a failing test; crew runs the repo's test command itself (must fail before, pass after); Tier 2 plans or changes end as a written proposal; fixes end as a draft PR (plain `git push`, never `git spush`). Exit codes 0/2/3/1 and a JSON result file.
- `reproducer` role (worker's tools without Arc, worker's model by default).
- Budget per job from `product-pack.yml` `budgets.per_ticket_usd` in CI (capped at $50).
- CI hand-off, so the agent job needs no GitHub token: `crew run --ci --task-file <issue.json>` reads the issue from a file; `--handoff <dir>` writes `fix.bundle` + `handoff.json` instead of pushing (status `ready`, exit 0); `crew publish --handoff <dir> --repo <path> [--result]` verifies the hand-off against its checkout, pushes exactly `headSha` to `crew/<job>` and opens the draft PR, updating the result file (keeps cost, tests, steps).
- CI operator settings, so whoever runs and pays for a job decides models and spend, not the repo: `CREW_MODELS` (JSON, the four CI roles) replaces `.crew.json` `models`, with the rule "reviewer's model differs from the worker's" (the vendor rule stays for `.crew.json` and defaults), and caps `maxReviewRounds` at the default 3; `--cost-cap <usd>` (at most $50) makes the job's cap the lowest of it, `budgets.per_ticket_usd` and `.crew.json` `costCapUsd`. Without them, CI behaves as before.
- CI passes the product's own commands (`product-pack.yml` `commands.*` that are not templates, plus the resolved test command) to Pi as `CREW_ALLOWED_COMMANDS` (JSON), read once at the start; the northernaut-pi permission gate allows exactly those headless. Interactive steps never get it, not even inherited from crew's environment.
### Security
- CI: test command, budget and Tier 2 globs are read before any agent step; the fix may not touch the reproduction test; uncommitted changes stop the job; Pi gets no GitHub token; the test command gets no secret-looking variables; tokens are redacted from the result.
- `crew publish` treats the hand-off as untrusted: only `crew/<job>` branches, base branch and commit must match its checkout, `git bundle verify`, the bundle's only head must be `headSha`, and `headSha` must descend from `baseSha`; anything else is refused before any push.

## [0.3.1] - 2026-10-23
### Fixed
- Worktree jobs push from the main checkout: Sphinx runs in WSL and cannot follow a worktree's Windows gitdir path (first real board push failed on this).
- Removing a worktree also deletes the folders git leaves behind on Windows (bun's node_modules links), then prunes; it refuses any folder not directly inside `~/.crew/worktrees`.

## [0.3.0] - 2026-10-22
### Added
- `crew board`: starts crew jobs for ready GitHub issues (all "blocked by" issues closed), `priority:high` first, then milestone and number; parallel-safe issues share up to `--max` slots, Tier 2 and other issues run alone; `--dry-run`.
- Jobs can run in their own git worktree (`~/.crew/worktrees/`), set up from `.crew.json` `worktreeCopy` and `worktreeSetup`; removed once pushed.
- Jobs record their issue; the PR body says `Closes #<issue>`; the project card moves to "In Progress" on start.
### Security
- `worktreeCopy` accepts only relative paths inside the repo; `worktreeSetup` runs without a shell and only with SAFE_ARG arguments.
- A failed worktree setup removes the half-made worktree and branch and cancels the job, so a resume can never fall back to running in your checkout.
- `worktreeCopy` refuses symlinks, anything resolving outside the checkout or the worktree, and any file that is tracked or not git-ignored.
- Worktrees of done and cancelled jobs are removed on the next pass.
- One board pass at a time (`~/.crew/board.lock`); issues and blockers are read across all pages.

## [0.2.0] - 2026-10-22
### Added
- Phase 5: `crew improve`: coach, objective checks, 3-run arms per edit, fixed judge, reviewer-edit scoring on known-bad/good commits, replay on other jobs, local branch only.
- Jobs record each worker round's resulting commit (`headAfter`).
### Fixed
- Pi output is read line by line (a long step could run out of memory).
- Trial steps have a 10-minute limit; timeouts stop the whole process tree.
### Security
- Improve: proposals in a separate worktree (your checkout is never touched), non-executing checks only, git helpers and hooks off, no symlink edits, real-repo fingerprint after every trial, --no-mcp for all crew steps, budget checked before every step.
- Known limitation documented: crew steps are not sandboxed.
- CLI argument parsing (`positional`).

## [0.1.0] - 2026-10-22
### Added
- Phase 4: crew CLI (run, status, approve, reject, resume, log), PiEngine, durable logbook, 3-round review loop, approvals, cost cap, per-project .crew.json.
