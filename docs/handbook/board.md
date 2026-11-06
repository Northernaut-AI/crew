# GitHub board

`crew board` reads the open issues of a repo and starts a normal crew job for each issue that is ready. Each job always stops for plan approval and for push approval: other people write issues, so the skip settings do not apply to board jobs (see [Configuration](configuration.md)).

```
crew board --repo /path/to/repo --dry-run     # what would start now
crew board --repo /path/to/repo [--max 2]     # start it
```

A pass does its work and exits. Run it again when a job finishes or a PR merges.

To start one issue you chose, use `crew board --repo /path/to/repo --issue <n>`, or **Start job** on the panel's Board. It ignores the slots and the order. It refuses a closed issue, an open blocker and an issue that has a job. A short lock, `board-claim.lock` in crew's folder, makes sure that one issue never gets two jobs. Different issues do not wait for each other's plans.

Crew assigns each issue it starts to the logged-in `gh` user. A failed assign is a warning, and the job goes on. When a job is cancelled, crew removes the assignment, but only if crew made it. `crew run --ci --issue` assigns too. A hand-off job does not, because it has no token.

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

An issue is ready when both are true:

- Every issue that blocks it is closed.
- No job has it. A cancelled job does not count. A `done` job does count, because its PR is open until it merges.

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
| A reviewer asked for changes on a PR | Tap **Fix review** on its card, or run `crew fix-pr --repo <path> --pr <n> --reviews`. Crew makes the changes on the PR's branch, and after the push you approve, it replies on each thread. |
| A pass says "another crew board pass is running in this repo (or crashed)" | If no pass runs in that repo, delete the file the message names. A pass in another repo does not stop this one. |

## Limit: one shared database

All worktrees share one local database. A job that can share slots gets this instruction from the start, when `--max` is above 1: do not run `bun run db:reset` or the full DB suite, and run only the tests that the change touches. Tier 2 issues never overlap. Every migration should be Tier 2, and therefore serial.

## In the panel

The **Board** tab has the same actions: repo, jobs at once, **Dry run** and **Start**. A PR card also has **Fix checks** for failing checks and **Fix review** for changes requested (#132). Open review threads with no review that requests changes have no button: run `crew fix-pr --repo <path> --pr <n> --reviews`. See [Board tab](panel.md#board-tab).
