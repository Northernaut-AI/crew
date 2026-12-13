# GitHub board

`crew board` reads the open issues of a repo and starts a normal crew job for each issue that is ready. Each job always stops for plan approval and for push approval: other people write issues, so the skip settings do not apply to board jobs (see [Configuration](configuration.md)). There are two exceptions, both for issues you chose: one issue you start with its own skip switches (below), and a [list run](#list-runs).

```
crew board --repo /path/to/repo --dry-run     # what would start now
crew board --repo /path/to/repo [--max 2]     # start it
```

A pass does its work and exits. Run it again when a job finishes or a PR merges.

To start one issue you chose, use `crew board --repo /path/to/repo --issue <n>`, or **Start job** on the panel's Board. It ignores the slots and the order. It refuses a closed issue, an open blocker and an issue that has a job. Add `--skip-plan-approval`, `--skip-push-approval` or both (the **Start job** sheet's switches) to skip that approval for this one job (#123). In the panel they start as Settings has them for an issue you wrote, and off for someone else's (ADR 0042); on the command line they are off unless you pass them, and the job never reads them from the settings. They need the permission gate: with no gate, crew refuses them. A skipped push still stops for a person when the change needs one (CI config, package files, a Tier 2 path and the other rows in [Run without approval](configuration.md#run-without-approval)), and it opens a draft PR, unless crew merges the PR itself (**Merge my PRs**, ADR 0044): then the PR opens ready for review. With a skip, the task is the issue's text as you read it, with no link to the live issue, and the rule that this text is the whole task, as in a list run. `--seen <n>=<time>` (GitHub's `updatedAt` when you read it; the panel sends it) makes crew refuse an issue that changed after that. Without `--seen`, crew takes the text as it is when the job starts. `--seen` without a skip is an error. Without a skip, nothing changes: the task links the issue, and you read the plan. Auto-pick, **Fix checks** and **Fix review** always ask. A short lock, `board-claim.lock` in crew's folder, makes sure that one issue never gets two jobs. Different issues do not wait for each other's plans.

A New job with **Check for duplicates first** on (#114) becomes a board job too: crew opens an issue for its task, assigns it to you, and the job works on it, in your checkout as New job does. See [New job and its issue](issues.md#new-job-and-its-issue).

Crew assigns each issue it starts to the logged-in `gh` user. A failed assign is a warning, and the job goes on (a [list run](#list-runs) claims all its issues at the start and skips one it cannot assign). When a job is cancelled, crew removes the assignment, but only if crew made it. `crew run --ci --issue` assigns too. A hand-off job does not, because it has no token.

## What one pass does

```
  take this repo's board pass lock  (not for a dry run)
        |
        v
  remove the worktrees of done and cancelled jobs  (not for a dry run)
        |
        v
  read all open issues and their "blocked by" links
        |
        v
  find ready issues, pick what fits in the free slots
        |
        v
  for each pick:  card -> "In Progress"
                  start a job in a new worktree  (stops at plan approval)
                  if the job is cancelled: card -> "Todo"
        |
        v
  release the lock
```

The command prints a line like this, and then each job:

```
/path/to/repo: 3 ready, 1 active, 2 waiting (blocked or PR open); max 2 at once
```

## When an issue is ready

An issue is ready when all are true:

- Every issue that blocks it is closed.
- No job has it. A cancelled job does not count. A `done` job does count, because its PR is open until it merges.
- Its author has write access to the repo (GitHub's owner, member or collaborator), or a maintainer added the `crew:ready` label after the issue's last edit (#446, #449, ADR 0052).

On a public repo anyone can open an issue, and a job reads its text and spends your models' money. So crew does not start an issue from anyone else until a maintainer reads it and adds `crew:ready`. Only people with triage or write access can add labels. If the author edits the title or the body after the label, the issue waits until a maintainer adds the label again. A label that the author set themselves (an issue form or a workflow) does not count. A job started through the label works from the text crew read, not from the live issue and its comments. The board result counts the issues that wait, and the panel's Board card says "Waits for a maintainer". **Start job** and a list run refuse such an issue.

Crew reads the GitHub "blocked by" links, across all pages.

## Order

1. Label `priority:high` first.
2. Then milestone: the lowest number first. An issue with no milestone goes last.
3. Then issue number.

## Labels

| Label | Effect |
| --- | --- |
| `priority:high` | Goes to the front of the queue. |
| `risk:tier2` | Always runs alone. |
| `crew:ready` | Lets crew start an issue from someone without write access (see above). It counts only when it is newer than the issue's last edit. |

The `parallel-safe` label has no effect. Every issue without `risk:tier2` can run beside others, up to `--max`.

## Slots

A job holds a slot until its PR is open or it is cancelled.

```
  Is any active job risk:tier2?  --yes-->  start nothing
        | no
        v
  for each ready issue, in order:
        no free slot                   --> stop
        issue is not risk:tier2        --> start it, next issue
        issue is risk:tier2:
            nothing active and no pick --> start it alone, stop
            otherwise                  --> stop (later issues do not jump ahead)
```

`--max` is from 1 to 4. The default is 2.

A Tier 2 issue at the front of the queue waits. It does not let later issues pass.

## Worktrees

Each board job runs in its own worktree: `~/.crew/worktrees/crew-<job>`, from `origin/main`. Your checkout does not change.

| Setting in `.crew.json` | Meaning |
| --- | --- |
| `worktreeCopy` | Files to copy into the worktree, for example `.env.test`. They must be git-ignored and untracked, so local edits never reach a commit. |
| `worktreeSetup` | A command to run in the worktree, with no shell. Example: `["bun", "install", "--frozen-lockfile"]`. |

If the setup fails, crew removes the worktree and the branch and cancels the job. This frees the issue. A later pass tries again.

A resume never falls back to your checkout: a job that has `baseRepo` and no finished worktree is cancelled.

The next pass removes the worktrees of `done` and `cancelled` jobs.

## GitHub cards

| When | Card status | Who sets it |
| --- | --- | --- |
| Job starts | In Progress | crew |
| Job is cancelled at setup | Todo | crew |
| PR merges | Done | GitHub's default project workflow |

Crew moves the card on the first 10 projects of the issue, if the project has a matching `Status` option. A failure here is a warning. It does not stop the job.

The PR body says `Closes #<issue>`.

## Common situations

| Situation | What to do |
| --- | --- |
| You closed a PR without merging | Run `crew reject <job>`, so the issue can be picked again. |
| You want to stop a board job | Run `crew reject <job>`. This frees the issue and the slot. |
| A board job ended as a proposal (`tier2: proposal`) | Read the proposal. `crew approve <job>` (**Accept proposal**) posts it as a comment on the issue under your gh login and ends the job; `crew reject <job>` drops it. `crew approve <job>` first shows the comment; add `--post` to post it. Either way a pass does not pick the issue again, so it does not plan the same Tier 2 change in a loop: start it by hand (`crew board --issue <n>`, **Start job**, or a list run) when you want a new job (#137). Crew keeps these issues in `<CREW_HOME>/proposals.json` (`<folder>#<issue>`), so deleting the job does not change this; starting the issue by hand removes its entry. |
| A list run paused | The list run button in the Board's toolbar shows a yellow light. Open it and read the note. Approve the job, or fix or merge the PR yourself, then **Resume**; or **Skip** the issue, or **Cancel** the run. |
| A reviewer asked for changes on a PR | Tap **Fix review** on its card, or run `crew fix-pr --repo <path> --pr <n> --reviews`. Crew makes the changes on the PR's branch, and after the push you approve, it replies on each thread. |
| A PR has conflicts, or its branch is behind its base | Tap **Fix conflicts** on its card, or run `crew fix-pr --repo <path> --pr <n> --conflicts` (#94). Crew merges the base into the PR's branch, a worker resolves the conflicts, crew commits the merge, and the reviewer reads the resolution. After you approve the push, the PR gets the merge commit. |
| A pass says "another crew board pass is running in this repo (or crashed)" | If no pass runs in that repo, delete the file the message names. A pass in another repo does not stop this one. |

## List runs

A list run (#96, ADR 0012 in `docs/adr/0012-list-runs.md`) solves issues you chose, in the order you chose, one after another, with no other input from you:

```
crew board --repo /path/to/repo --issues 12,15,18
```

Or tap **Run a list** on the panel's Board, tick the issues in order, and tap **Start the list**.

**At the start.** The list is fixed: an issue opened later cannot join it. Crew keeps each issue's title and text as they were when you picked it, and the job's task is that text: it has no link to the issue, and it tells the agents that this text is the whole task, so they do not read later edits or comments. The panel sends when you saw each issue (GitHub's `updatedAt` on the page), and crew refuses an issue that changed on GitHub after that, also at a resume that takes new text: read it again. If an issue is edited before its job starts, the run pauses ("was edited since you picked it"): read it again, then **Resume** takes the new text, or **Skip** it. Crew refuses the whole list, with each reason, if an issue is closed, already has a job, or is blocked by an issue that is not earlier in the same list. The permission gate must be on: crew refuses a list run under `crew-plain`. One list run at a time in a folder: crew refuses a new run, or a resume, while another run there is running or paused.

**Claims (#275).** When the run is created, crew assigns every picked issue to your gh user, so nobody else takes one of them during the hours the run works on the earlier ones. An issue that another person is assigned to, at that moment or when its turn comes, is skipped with the note `#n is taken by @x: skipped`: crew never works next to someone. An issue crew cannot assign is skipped with the error as the note: no job starts without a claim. Crew removes your assignment only when crew made it (`assignedByCrew` on the run's entry; you were assigned already: it stays), and only for an issue the run gave up: skipped (by you or by crew), closed without a merge, or not merged when the run is cancelled. A paused run keeps its claims, and an issue whose PR merged stays assigned. When the removal fails, the note says the issue is still assigned to you.

**One issue at a time.** Each job starts from the latest base branch (#131), so it has the previous change in it. The next issue starts only when the previous PR is resolved:

| The PR | What crew does |
| --- | --- |
| Merged | Starts the next issue. |
| Closed without a merge | Notes it as rejected, not to be fixed, and starts the next issue. |
| Open, checks fail | Starts a **Fix checks** job on it, then waits again. |
| Open, a person with write access asks for changes (their latest review) | Starts a **Fix review** job on it, then waits until that person reviews again. |
| Open, checks run, a review or branch protection waits | Waits. Crew looks again every 2 minutes (`LIST_POLL_MS`). |
| Open, all conditions below are true | Crew merges it: `gh pr merge --squash --match-head-commit <head>`. |

Before it starts a fix job or merges, crew checks that the PR's head is the commit crew pushed: a commit someone else pushed pauses the run, because a fix job's review sees only its own change. Crew merges only when all of these are true: the reviewer's verdict on the PR's head is APPROVE; the head is the commit crew pushed; the cost is within the cap; every check on the head commit passed (none runs, none failed, at least one succeeded rather than being skipped or neutral, and each check seen on an earlier head of the PR passed again); the PR still goes into the branch crew opened it into, has no conflict, is not a draft, and is not behind its base; and no stop in the table below applies. Crew checks that the PR is up to date a few seconds before the merge; to close that gap, turn on branch protection's "require branches to be up to date before merging", so GitHub refuses a PR that fell behind. If branch protection needs a person's approval, crew cannot merge: it waits for that person, and the Board says so.

**Approvals.** Crew approves each plan and pushes each PR with no person, for the list's own jobs and for the fix jobs it starts on its own PRs. This comes from the run only, and only while it is running: the global skip settings stay as they are, other board jobs still ask, and a job of a paused, skipped or cancelled run asks a person for each approval (Skip and Cancel also remove its skips). A list run's PR opens ready for review, not as a draft, because crew merges it itself.

**Stops.** The run pauses, with a note that names the reason and the files, when a stop applies. Crew checks the table on the paths the plan names (the planner writes `(deleted)` after a path that a step deletes, and only that marker counts as a deletion: a word like "delete" in a step's text does not, #139), on the diff before each push, and before each merge on the PR's files from GitHub and the local diff (which also shows gitlinks and binary files). For a list job the table replaces the #77 file check, so one edit changes the plan, the push and the merge. The table is in `src/list-stops.ts` (`LIST_STOPS`), in one place, for @oecer's decisions on #96. The rows marked "to be decided" stop until then:

| The change | Now |
| --- | --- |
| A `.env*` file changed or added (not `.env.example`) | Stop |
| A file deleted, a binary file changed or deleted, or more than 300 lines removed in total (`MAX_REMOVED_LINES`) | Stop (threshold to be decided) |
| A Tier 2 path: from `risk-map.yml`, the settings (ADR 0013) or crew's own lists. The note names the source. | Stop (to be decided per path) |
| CI config (`.github/` and others), any `package.json`, a lockfile | Stop (to be decided) |
| Crew's or the gate's rules (`risk-map.yml`, `.crew.json`, `.pi/`, `product-pack.yml`), Claude Code's config (`.claude/`, `.mcp.json`, `CLAUDE.md`), git hooks, package manager config (`.npmrc`, `.yarn/` and others) | Stop, always (not for a decision) |
| A nested git repository (a gitlink) or `.gitmodules` | Stop |

Every job stop pauses the run too: a plan or push that waits for a person (also the #77 checks), `needs_human` (also a job parked on commands the gate could not check: the note names them, and the run never grants them; see [Commands the gate could not check](how-it-works.md#commands-the-gate-could-not-check)), `failed` (a changed git config or a new nested repo fails the job), `over_budget`, a proposal, or a rejected job. So do 2 fix jobs on one PR (`MAX_LIST_FIXES`), 24 hours of waiting on one PR (`LIST_MAX_WAIT_MS`), a conflict, a PR behind its base, and 3 gh errors in a row.

**After a pause.** Decide, then act: approve the job (its job page), merge or update the PR yourself, and then **Resume** (`crew board --list <run>`). A resumed run gets fresh caps. **Skip** (`--skip`) leaves the current issue as it is and goes on. **Cancel** (`--cancel`) rejects the current job and ends the run; an open PR stays open, and the issues not started stay as they were. A cancel that comes while crew is still creating the run's job stops that job first, so the run is `cancelled` only when its job is stopped, and the process that drives it ends with it; the issue's card goes back to Todo (#138). A run that ended keeps its card on the Board until you tap **Dismiss** (`crew board --list <run> --dismiss`); the run file stays. A run that ended does not block **Run a list** in the same folder.

**During the run.** An issue that closes, or gets a job outside the run, is skipped and named. An issue blocked by an issue that merged earlier in the run waits for GitHub to close the blocker; one blocked by anything else is skipped. A `risk:tier2` issue waits until no other job holds a slot.

**Restarts.** The run is saved in `<CREW_HOME>/lists/<id>.json` (the issues, the current one, its PR, the fix count, the status and notes). One process drives a run and holds `<CREW_HOME>/lists/<id>.lock`. After a crash or a reboot, the panel starts the run again when it starts, or you run `crew board --list <run>`. The run follows its own jobs (they carry `listRun`) and resumes one a crashed process left, so it never starts a second job for an issue. The board pass lock is held only while a job starts, never for the hours a run takes.

**Pick mode (#381).** `--pick-mode <cost|moderate|best>` goes with a pass, `--issue <n>` and `--issues`: each job it starts gets that mode for the model picker, over the `pickMode` in `settings.json` (see [Let the AI pick models](configuration.md#let-the-ai-pick-models)). A list run saves the mode in its file, so the jobs it starts after a restart keep it. `crew board --list <run>` refuses `--pick-mode`: a run keeps the mode it started with. With no flag, each job takes the Settings mode when it starts.

## Limit: one shared database

All worktrees share one local database. A job that can share slots gets this instruction from the start, when `--max` is above 1: do not run `bun run db:reset` or the full DB suite, and run only the tests that the change touches. Tier 2 issues never overlap. Every migration should be Tier 2, and therefore serial.

## In the panel

The **Board** tab has the same actions: repo, jobs at once, **Dry run** and **Start**, and **Run a list** for a list run. The Auto-pick, Start job and Run a list sheets each have a **Pick for** select (#381): **Default (Settings)** sends no mode, so each job takes the Settings mode. When a list run is shown, a button in the toolbar has a light: red when no crew process drives the run, yellow when it paused and waits for you, green while it runs or when it is done. The button opens the runs. An issue that the run has not worked yet has a **List · 2 of 5** chip, and the run's job has a **List run** chip on the Board and in its thread. A PR card also has **Fix checks** for failing checks, **Fix review** for changes requested (#132) and **Fix conflicts** for a PR with conflicts or a branch behind its base (#94). Open review threads with no review that requests changes have no button: run `crew fix-pr --repo <path> --pr <n> --reviews`. See [Board tab](panel.md#board-tab).
