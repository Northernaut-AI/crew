# crew improve

`crew improve` learns from a finished job. It proposes small edits to the shared skills, tests them, and keeps the winners on a local branch. It pushes nothing.

```
crew improve <job> [--pi <path>] [--base <commit>]
```

## Which jobs it accepts

The job status must be `done` or `awaiting_push_approval`, and the verdict must be `APPROVE`. The job must have a finished planner step and a worker step with `headBefore`. For jobs from before crew 0.2, pass `--base <commit>`.

## Flow

```
  coach (read-only) reads the job
     proposes: up to 3 skill edits, up to 5 objective checks
        |
        |  no usable edit --> status no_candidates
        v
  baseline arm for each kind of edit  (3 runs each)
        |
        v
  one arm for each edit  (3 runs each)
        |
        v
  score each edit against its baseline
        |
        v
  replay winners on up to 2 other finished jobs
        |  no winner left --> status no_winner
        v
  commit winners to a local branch: improve/<run>    --> status proposed
```

## How crew tests each edit

| Edit is in | Kind | What one run does |
| --- | --- | --- |
| `skills/planner/` | planner | Runs the planner, then the worker. |
| `skills/reviewer/` | reviewer | Reviews the job's known-bad commit and its known-good commit. |
| any other skill | worker | Runs the worker. |

Each worker or planner run gets its grade in two ways, in this order:

1. The objective checks.
2. One fixed judge: the reviewer model with unchanged skills.

A run that fails, leaves its trial branch, makes no commit or gets no verdict is not scored.

**Known-bad commit:** the result of the first worker round that the reviewer rejected. **Known-good commit:** the commit that the final review approved.

## How an edit wins

An edit wins only if it is clearly better on one measure and not worse on any other.

For a worker or planner edit:

| Rule | Limit |
| --- | --- |
| Valid runs | At least 2, and at least as many as the baseline |
| Failed runs | No more than the baseline |
| Mean checks passed | Not lower |
| Lowest checks passed in one run | Not lower |
| Judge approvals | Not fewer |
| Mean must-fix items | Not higher |
| Highest must-fix items in one run | At most 1 above the baseline |
| Mean cost | Not above 1.5 times the baseline (or baseline + $0.05, if that is higher) |

"Clearly better" means one of these:

- At least 1 more check passed, on average.
- At least 2 more judge approvals.
- At least 1 must-fix item fewer, on average.

For a reviewer edit, the edit must catch the known-bad commit at least 2 more times than the baseline, with no more false alarms on the known-good commit.

## Replay

Each winner must also not make up to 2 other finished jobs worse.

| Edit kind | What crew runs | Worse means |
| --- | --- | --- |
| worker, planner | 2 runs with the edit, 2 without | Fewer approvals, or 1 more must-fix item on average |
| reviewer | The known-bad and known-good commits, with and without the edit | Stops catching the bad commit, or stops approving the good commit |

A worse result or an inconclusive result drops the edit.

## Objective checks

The checks are written by a model, so they must not run repository code. A check is one plain command, with no shell.

| Allowed | Form |
| --- | --- |
| File test | `test -f <path>`, also `-d`, `-x`, `-s`, `-e` |
| Search | `grep [flags] <pattern> <path...>` |
| Syntax only | `sh -n <file>`, `bash -n <file>` |
| Read-only Git | `git diff`, `status`, `log`, `ls-files`, `show`, with a small flag list |

Pipes, redirection, variables, `&&` and paths with `..` are refused. Git checks run with external diff, textconv, fsmonitor and hooks turned off.

## What an edit can change

Only `skills/<name>/SKILL.md`. Never extensions, settings, rules or code. An edit must:

- Have `find` text that appears exactly once in the file.
- Be small: `replace` can be at most 600 characters longer than `find`.
- Not go through a symlink.

Crew lists each refused edit or check, with the reason, in the `rejected` field of the run.

## Run statuses

| Status | Meaning |
| --- | --- |
| `running` | The run is working, or it was cut off. A run does not resume. |
| `proposed` | Winners are on the branch. |
| `no_candidates` | The coach proposed no usable edit. |
| `no_winner` | No edit was clearly better. |
| `over_budget` | The run reached its cap. |
| `failed` | An error stopped the run, or a trial changed the real repo. |

## Limits

| Constant | Value |
| --- | --- |
| Edits for each run (`MAX_EDITS`) | 3 |
| Checks for each run (`MAX_CHECKS`) | 5 |
| Runs for each arm (`SAMPLES`) | 3 |
| Cap (`IMPROVE_CAP_USD`) | $5, see [Budget](budget.md#in-crew-improve) |
| Time for each trial step (`TRIAL_STEP_TIMEOUT_MS`) | 10 minutes |

## Guards

- Each trial runs in its own Git worktree.
- Each trial gets its own copy of the skills.
- After each trial, crew compares the real repo's HEAD and status with the saved fingerprint. A difference stops the whole run.
- The winning commit is made in a separate worktree from the local `main` of northernaut-pi. Your checkout does not change.

To measure a change on past jobs as a whole (planner, worker, tests and reviewer, with today's skills, prompts, models and engine), use [`crew bench`](cli.md#crew-bench). It shares the trial step and its cap with improve.

## What it leaves behind

| Item | Where |
| --- | --- |
| Run record | `~/.crew/improve/<run>.json` |
| Trial worktrees and skill copies | `~/.crew/trials/` |
| Trial branches | `improve-trial/*` in the job's repo |
| Winners | `improve/<run>` in northernaut-pi |

To publish the winners, review the commit, then run this from the northernaut-pi folder:

```
git push -u origin improve/<run> && gh pr create --fill
```

## In the panel

The **Improve** tab offers finished jobs and shows runs and winners. See [Improve tab](panel.md#improve-tab). It lists only `done` jobs, also those without an `APPROVE` verdict, which crew then refuses. It uses the default `~/dev/northernaut-pi` path.
