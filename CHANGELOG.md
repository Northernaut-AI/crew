# Changelog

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
