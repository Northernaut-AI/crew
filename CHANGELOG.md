# Changelog

## [Unreleased]
### Fixed
- Sandbox: `.git` was writable in the container, so a command could plant a hook or config (`core.hooksPath`, `core.fsmonitor`) that the next host `git` command ran. `.git` is now mounted read-only (a worktree's shared git folder read-only at `/repo.git`, with `GIT_DIR` and `GIT_WORK_TREE`), `safe.directory=*` is set in the container, and crew commits each worker round on the host with hooks off (`fix: worker round <N> (crew)`), as `--ci` does; sandbox workers are told not to commit. Improve commits sandboxed worker trials the same way. A round that leaves a git repository below the checkout (its config could run a command on the host once tracked) is not committed and stops as `needs_human` (an improve trial is not scored); crew's own git commands run with `core.fsmonitor=false`.
- Sandbox: the container is removed every time a job stops, also while it waits for approval, so a background command cannot change the checkout under review; the next step starts a new one. Improve gives each trial step a fresh container (the judge never shares the worker's). The container is also removed when `.crew.json` turns invalid mid-job.
- Sandbox: Docker's "No such container" and "removal ... already in progress" count as removed; a name conflict on start removes the old container and retries once. An improve run notes a failed final container removal instead of dropping it.
- Sandbox on Windows: `CREW_SANDBOX_ROOT` is the path as given (a child's cwd keeps junctions); links are resolved only on Linux and macOS.
- CI: an unrelated open bug blocked a low-risk fix. On the Telloop sandbox a Tier 0 typo fix ended as a proposal ("reviewer: needs human (Tier 2)") because the planner added a scenario about member prices and the reviewer escalated the still-open, unrelated discount bug. Scenarios now cover only behaviour the fix changes or protects; the reviewer reports a problem outside the change as a `[note]` (open its own ticket), never as a `[must]` item, REQUEST CHANGES or NEEDS HUMAN, and asks for a scenario test that depends on such a problem to be narrowed.
- CI: the reproduction-test guard was per file, so a fix that added the extra test the plan asked for, in the same file, stopped as `needs_human` ("the fix changed the reproduction test"), as on the second fix-sandbox run once the reviewer enforced the plan. The guard now reads `git diff -U0` (no external diff or textconv) from the reproducer's commit to the fix for the reproducer's files: added lines pass; any removed or changed line, an added `.skip`/`.only`/`.todo`/`xit`/`fit`, or a binary change still stops the job. The worker is told it may add tests in the same file.
- CI: the first real fix run ended `needs_human` ("the reproducer committed no failing test") because the northernaut-pi permission gate blocks `git add`/`git commit` headless (Jev is unreachable in the sandbox). Crew now commits the agents' work itself after the reproducer and after each worker round: `git add -A`, then a commit with a fixed message, the fixed identity `Northernaut fix team <fix-team@users.noreply.github.com>`, and `core.hooksPath` set to an empty temp folder so no repo hook runs (no shell). No changes: `needs_human` ("the reproducer made no changes") or "worker made no new commits". CI prompts tell the reproducer and worker not to commit and to leave no stray files. Interactive mode is unchanged.
### Added
- Opt-in Docker sandbox for local jobs (`crew run`, `crew board`, `crew improve` trials): `.crew.json` `"sandbox": { "image": "...", "network": "none" | "bridge" }` (absent: off; `network` defaults to `"none"`). Crew starts one container per job (`crew-<job>`; per trial worktree for improve) with the checkout at `/work`, no network, all capabilities dropped and `no-new-privileges`, and passes `CREW_SANDBOX` and `CREW_SANDBOX_ROOT` to Pi, so northernaut-pi's `sandbox-bash` runs the `bash` tool in it. Docker missing or stopped fails the job before any step; a leftover container is reused if running and replaced if stopped; the container is removed when the job ends. The job keeps the settings it started with, so a worker editing `.crew.json` cannot change them; the mount and `CREW_SANDBOX_ROOT` use the checkout's real path. `--ci` ignores it. Pi and `read`/`edit`/`write` stay on the host. See docs/adr/0002-local-sandbox.md.
- CI test scenarios a person repeats in staging. The planner adds a `| S<n> | Scenario | Steps in the app | Data | Expected |` table: the reported case plus nearby edge cases, at most 8 (crew reads up to 12; `S<n>`, not numbers, so the Tier 2 check never reads them as plan steps). No scenarios: `needs_human`. The reproducer writes one test per scenario with `scenario-<n>` in its name; before the after-fix run crew checks, on the added lines of the test files from the base, that every scenario has its test and nothing is skipped, focused or todo (`needs_human` otherwise), so a passing test run means every scenario passed. The reviewer checks that the scenarios cover the report and that each test checks what its scenario says. The PR gets a **Test in staging** checklist (one checkbox per scenario, with steps, data and expected result) in place of the reviewer's "How to test in dev", and "Every scenario above passed in staging" under **Before you merge**.
- CI draft PR body for the person who reviews it (evidence pack): the reviewer's plain-words **Summary** first (what was wrong, how it was reproduced, what changed, how to test in dev, plan check), then **Evidence** that crew measured itself (test failed before at the reproduction commit and passed on the reviewed commit, reproduction test untouched, no Tier 2 file, nothing uncommitted, reviewer and worker models, files changed, cost and cap), then a **Before you merge** checklist (cause matches the report, the test checks what the user saw, small change, plan followed, tried in dev, severity 4-5 needs a second person), with the plan and the review collapsed. The issue body is still never copied in. The CI reviewer gets the approved plan and must flag a required step skipped without a good reason as a `[must]` item. CI plans leave out `Waiting for "go"`.
- CI step summary on stderr at the end of every job: one line per step with role, round, status, cost, tool calls, and the shell commands the permission gate blocked (from Pi's `tool_execution_end` events: an error result with no `durationMs` and the gate's reason; one line, 120 chars, at most 20 per step, redacted). No model text, file contents, diffs or issue text.
- `crew run --ci (--issue <owner/repo#N> | "<task>") [--repo] [--result]`: headless jobs for CI. No approvals; a reproducer step adds a failing test; crew runs the repo's test command itself (must fail before, pass after); Tier 2 plans or changes end as a written proposal; fixes end as a draft PR (plain `git push`, never `git spush`). Exit codes 0/2/3/1 and a JSON result file.
- `reproducer` role (worker's tools without Arc, worker's model by default).
- Budget per job from `product-pack.yml` `budgets.per_ticket_usd` in CI (capped at $50).
- CI hand-off, so the agent job needs no GitHub token: `crew run --ci --task-file <issue.json>` reads the issue from a file; `--handoff <dir>` writes `fix.bundle` + `handoff.json` instead of pushing (status `ready`, exit 0); `crew publish --handoff <dir> --repo <path> [--result]` verifies the hand-off against its checkout, pushes exactly `headSha` to `crew/<job>` and opens the draft PR, updating the result file (keeps cost, tests, steps).
- CI operator settings, so whoever runs and pays for a job decides models and spend, not the repo: `CREW_MODELS` (JSON, the four CI roles) replaces `.crew.json` `models`, with the rule "reviewer's model differs from the worker's" (the vendor rule stays for `.crew.json` and defaults), and caps `maxReviewRounds` at the default 3; `--cost-cap <usd>` (at most $50) makes the job's cap the lowest of it, `budgets.per_ticket_usd` and `.crew.json` `costCapUsd`. Without them, CI behaves as before.
- CI passes the product's own commands (`product-pack.yml` `commands.*` that are not templates, plus the resolved test command) to Pi as `CREW_ALLOWED_COMMANDS` (JSON), read once at the start; the northernaut-pi permission gate allows exactly those headless. Interactive steps never get it, not even inherited from crew's environment.
### Security
- CI PR body: model text (plan, review, summary) is redacted and sanitized before it goes in: HTML comments and `<details>` tags removed, closing keywords (`fixes o/r#3`) and `@mentions` put in code spans so they close no other issue and ping nobody, and each part capped in length.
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
