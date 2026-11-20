# 0008. Machine settings and auto-approve

Date: 2026-11-05
Status: Proposed
Deciders: Furkan, oecer

## Context
Models and reasoning could only be set in a repo's `.crew.json`, which is a tracked file, or per CI run with `CREW_MODELS`. There was no way to set them once for all repos, for one folder without a commit, or for one job. Every local job also stopped twice for a person, and filing issues could only be turned off per job.

Removing the two stops changes the approval rules, so CONTRIBUTING asks for an ADR.

## Decision
- **Settings file:** `<CREW_HOME>/settings.json`, mode 0600, outside every checkout. It holds `skipPlanApproval`, `skipPushApproval` (and `autoApprove`, the old shorthand for both), `fileIssues`, `models` and `repos.<folder>.models`. A broken file stops the command, because a fallback could change who approves.
- **Model order:** defaults, then global settings, then the repo's `.crew.json`, then the folder's settings, then the job's `--model`. `CREW_MODELS` still replaces all layers but the job's. The vendor rule holds for each result.
- **Auto-approve:** a local job with `skipPlanApproval` passes the plan, and one with `skipPushApproval` goes on to push and open a PR on a review with verdict APPROVE. Each comes from its own flag, `--auto-approve` (both) or the global setting, once, when the job starts, and it is saved on the job. Crew never reads it from a repo.
- **What still stops such a job:** NEEDS HUMAN, no verdict, the last review round, a moved branch, the cost cap and every failure. It never merges. Its PR body says that no person approved it.
- **Update (#77): a skipped push stops when the change needs a person.** Before an unattended push, crew lists the files changed since the worker started. It stops at `awaiting_push_approval` if any is CI config (`.github/`, GitLab, CircleCI, Azure, Bitbucket, Buildkite, Travis, Drone, `Jenkinsfile`), `risk-map.yml`, `product-pack.yml`, `.crew.json`, `.pi/`, any `package.json`, package manager config (`.npmrc`, `.yarnrc*`, `.yarn/`, `bunfig.toml`, `.pnpmfile.cjs`, `pnpm-workspace.yaml`), lockfiles, `.gitmodules`, or a git hook folder, or a Tier 2 glob from the main checkout's `risk-map.yml`. It also stops if the files cannot be listed, if crew rewrote a REQUEST CHANGES with no `[must]` item to APPROVE, if the job is over its cost cap, or if the approving or resuming process has no permission gate (the plan skip checks the gate too). An unattended push opens a draft PR.
- **Not for three kinds of job:** board jobs, because other people write issues (except a list run, and one issue a person starts with its own switch: see the updates below). PR fix jobs, because they push to a branch someone else may own (ADR 0011). Jobs with no permission gate, because then nothing checks what the agents do.
- **Update (#96): list runs.** A list run is the per-run opt-in for board jobs that #90 asked for: it skips both approvals for the jobs it starts on a list a person chose by hand, and for the fix jobs on its own PRs, and then merges each PR itself. The skip settings above are not read for it. See ADR 0012.
- **Update (#123): one hand-picked board job.** A person who starts one board job by hand for one issue (`crew board --issue <n>`, the Board's **Start job**) may skip the plan approval, the push approval or both for that job, with a switch in the sheet (`--skip-plan-approval`, `--skip-push-approval`). The switches are off by default, apply to that one job, are never read from the settings, and need the permission gate (refused with none, as for `crew run`). The job saves `handPickedSkips`; a board job without it still never skips, also one saved with skips before this. Auto-pick, Fix checks and Fix review always ask, and Auto-pick refuses a skip. The #77 stops and the draft PR apply as for a local job. This does not undo #90: #90 keeps a setting from reaching issues that no person chose. Here a person chose this issue, read it, and turned the switch on for this job alone. With a skip, the job works from the text the person read, as a list run's job does (ADR 0012): the sheet shows the issue's text, the task is that text with no link to the live issue and says it is the whole task, and the panel sends `--seen` (GitHub's `updatedAt` when the Board loaded the issue), so crew refuses an issue that changed after that. Without a skip, nothing changes. The risk that remains: the person must read the text the sheet shows, and `crew board --issue` from a shell with no `--seen` takes the text as it is when the job starts.
- **Update (ADR 0042): the sheet's starting value.** The panel's **Start job** sheet starts its two switches from Settings for an issue the logged-in user wrote, and off for another's issue. The job still reads no setting. See ADR 0042.
- **Update (#101): park and ask.** A command the gate refused only because nobody could check it parks the job at `needs_human`; approve grants exactly that command once, reject denies it. A step still cannot approve itself: the gate blocks the panel token and the person-only commands, and the grant lives in the job file the gate keeps steps out of, in the Pi gate and in the durable engine alike. See ADR 0014.
- **Issue filing:** the global `fileIssues` is the default for local and board jobs. CI jobs keep `--file-issues` (ADR 0005).
- **Tier 2:** `src/settings.ts` and `src/flow-steps.ts` join Tier 2. The push code moved to `flow-steps.ts` to keep `flow.ts` under the file limit.

## Options considered
- Read `autoApprove` from `.crew.json`: no new file, but a worker can write that file and remove its own approvals. Rejected.
- Write the folder's models to its `.crew.json`: no new layer, but it changes a tracked file, and a worktree job does not see it until it is committed. Rejected.
- Allow auto-approve on board jobs: fully hands-off, but an issue's text from anyone could reach a pushed PR with no person reading the plan. Rejected for now. CI mode is the path for that, with its Tier 2 and test checks.
- Require a draft PR for auto-approved jobs: safer to read, but a person already marks each one ready or merges it. Not chosen: the PR body says what happened.

## Consequences
A local job with the push approval skipped has fewer checks than a CI job. Skipping the push approval alone already removes the only human look at the code before the push. Crew checks the changed paths, the verdict, the cap and the gate (see the #77 update above), but it does not run the tests itself unless `runTests` is on and the job has no `sandbox`. The checks are the reviewer's verdict, which is model text, and the permission gate. The gate is there only if Pi loads the northernaut-pi package, and crew cannot always see that when `CREW_PI` is set.

A step that gets past the gate can write `settings.json`, or call `POST /api/settings` with the panel token, and turn this on for later jobs. This is the same exposure as the panel token today (see the security chapter): such a step can already call approve. A job reads the setting once, when it starts, so changing it does not change a running job. But a step that gets past the gate can still edit its own job file or run `crew approve`, and so skip an approval for its own job. The only control there is the gate (#77).

The push goes out with the user's login, and the PR can be read by anyone who can read the repo. A person still merges it.

Model settings are read each time a command moves a job, like `.crew.json`, so a change reaches the next step of a running job. A job's own models do not change.

## Update (2026-11-08, #188)
ADR 0024: both skips are on by default for a local job with the permission gate, and one stop list (`needsPerson`) decides on the plan and the diff of every unattended change. With `autoMerge` on, crew also merges such a PR (no longer "It never merges").
