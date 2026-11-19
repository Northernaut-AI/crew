# Budget and cost cap

Each job has a **cost cap** in USD. The cap is a stop rule. It stops a job from starting another step when the job has already spent too much.

You can also set one **spending cap for all jobs** together. See [The spending cap for all jobs](#the-spending-cap-for-all-jobs).

| Fact | Value |
| --- | --- |
| Default cap | $5 (`jobCostCapUsd` in the settings replaces it) |
| Highest cap of any job | $50 (`MAX_COST_CAP_USD`) |
| No job cap | `unlimited`, only with a spending cap for all jobs (`spendCapUsd`) |
| Cap of a `crew improve` run | $5, fixed |
| Cap of a `crew bench` run | $5 by default (`--cost-cap`, at most $50) |

## How the cap works

Before each step, crew compares the money spent with the cap.

```
  next loop of the flow
        |
        v
  status is "pushing"? ---- yes ---> push (the cap does not apply)
        | no
        v
  costTotal > costCap? ---- yes ---> [over_budget], save resumeFrom
        | no
        v
  run the next step
        |
        v
  add the step's cost to costTotal
```

This has three results:

- **The cap is a check, not a hard limit.** A step that starts under the cap can finish over it. The last step can go over the cap by its full cost.
- **Exactly at the cap is not over.** The test is `costTotal > costCap`.
- **A push is never stopped.** A push costs no model money. Stopping there would throw away a reviewed change.

Crew checks the cap only at the top of its loop, and only before a model step (planning, reproducing, working, reviewing). When the planner finishes, the job goes straight to `awaiting_plan_approval`. When the reviewer approves, the job goes straight to `awaiting_push_approval`. No cap check happens at these two stops.

## Where the cap comes from

Crew sets the cap once, when the job starts, and saves it in the job file. A later change to `.crew.json` changes only new jobs. A person can change it later, also while the job runs: see [Change the cap of a job](#change-the-cap-of-a-job).

| Job type | Cap |
| --- | --- |
| Normal job | `crew run --cost-cap`, else `.crew.json` `costCapUsd`, else `settings.json` `jobCostCapUsd`, else $5 |
| Board job | `.crew.json` `costCapUsd`, else `jobCostCapUsd`, else $5 |
| CI job, no `--cost-cap` | `product-pack.yml` `budgets.per_ticket_usd` (at most $50), else `.crew.json` `costCapUsd`, else `jobCostCapUsd`, else $5 |
| CI job, with `--cost-cap` | The lowest of `--cost-cap`, `budgets.per_ticket_usd` and `.crew.json` `costCapUsd`, each if set |

`--cost-cap` must be above 0 and at most $50, or the word `unlimited`.

**`jobCostCapUsd` is the default of a job, not a limit for all jobs.** Set it in Settings, Spending, **Default cost cap of one job**, or in `settings.json` (above 0, at most $50, or `"unlimited"`). If you clear **Cap for all jobs together**, each new job still gets `jobCostCapUsd`, or $5 with none. It changes new jobs only; a job that exists keeps its cap (see [Change the cap of a job](#change-the-cap-of-a-job)).

### No job cap: unlimited (#396)

A job can have no cap of its own: its cap is the exact word `unlimited` (ADR 0041). `Unlimited` or ` unlimited` is an error. Set it with `crew run --cost-cap unlimited`, `crew resume <job> --cost-cap unlimited`, `.crew.json` `"costCapUsd": "unlimited"`, `settings.json` `"jobCostCapUsd": "unlimited"`, or the **No job cap (unlimited)** box next to a cost cap field in the panel.

| Rule | Why |
| --- | --- |
| It needs `spendCapUsd`. Without it, crew refuses the cap: a new job, a resume or cap change, and a settings save. | The spending cap for all jobs is then the only bound on a job that loops. A Claude Code step also needs a finite budget (`--max-budget-usd`). |
| A running or waiting job with an unlimited cap stops at its next check when someone removes `spendCapUsd`. The note names `spendCapUsd`. | The same bound, also after the start. Set a spending cap, or give the job a number cap, then resume it. |
| The spending cap for all jobs still stops it, as any job. | |
| A number cap keeps its limit: above 0 and at most $50. | A typo of a few zeros stays an error. |
| The built-in default stays $5. | Unlimited is never a default unless you set it. |
| `crew bench` and `crew improve` keep a number cap. | Their cap is on the run, not on a job. |

A worker can write `.crew.json`, so a job can set `costCapUsd: "unlimited"` for later jobs of the folder. The spending cap rule bounds this, and CI refuses it (see [In CI](#in-ci)).

The two uses of the flag differ. On a normal job, it replaces the value in `.crew.json`, also with a higher value. On a CI job, the repo can lower your budget, but it cannot raise it, and the $5 default does not apply.

## What counts as cost

The cost is the value that Pi reports: the sum of `usage.cost.total` on each final assistant message of the step. Crew does not calculate prices itself.

A step that fails, times out, or is stopped by a reject still adds what Pi reported until then (every assistant message that finished), so the cap sees it (#54). A resume adds only the resumed part. A step that ran again on its [fallback model](configuration.md#fallback-models) (#117) adds both attempts. Crew does not start the fallback when the first attempt took the job over its cap or crew's spending cap.

> **Gap.** A message cut off before it ended has no cost in Pi's events yet, and a step cut off by a crash of crew itself adds nothing. Real spend can be a little higher than `costTotal`. `crew improve` counts a fixed estimate for a failed trial step.

## When a job goes over

The job stops with status `over_budget` and this note:

```
cost $5.20 > cap $5
```

Crew saves the status it stopped at in `resumeFrom`. A step that the Claude Code engine stopped at its own budget (`--max-budget-usd`: what the cap leaves) ends the job the same way, with the note "over budget: Claude Code stopped at the step's budget" (ADR 0039). That step runs again from its start. You have two choices.

### Choice 1: continue with a higher cap

```
crew resume <job> --cost-cap 10
```

In the panel: open the job, tap **Resume**, type the new cap, and confirm.

For an over-budget job, crew accepts the new cap only if all of these are true:

| Condition | Message if it is false |
| --- | --- |
| It is not a CI job | `whoever runs it sets its budget when it starts` |
| It has `resumeFrom` | `went over budget before crew saved where to continue` |
| New cap > money spent, and at most $50 | `--cost-cap must be above the $... already spent and at most $50` |

Crew takes the higher cap only from a human command. It never reads a new cap from `.crew.json` during a resume, because a worker can write that file.

### Choice 2: stop

```
crew reject <job>
```

### Jobs that cannot continue

- **CI jobs.** Whoever runs the job sets its budget when it starts.
- **Older jobs** that went over budget before crew saved `resumeFrom`. Reject them and start a new job.

`crew resume <job>` with no `--cost-cap` changes nothing: the job stays `over_budget`. A job that [the spending cap for all jobs](#the-spending-cap-for-all-jobs) stopped is the exception: it is under its own cap, so a plain resume goes on once that cap allows it.

## Change the cap of a job

A person can change a job's cap after the job started, also while it runs or waits (#113). There is no new command: it is `crew resume <job> --cost-cap <usd>`, which the permission gate already blocks for a step.

```
crew resume <job> --cost-cap 12
```

In the panel: open the job, tap **Change cost cap**, type the cap, and tap **Set cap**. The panel sends `--cap-only`: crew only saves the cap, and never runs the job, also when its run ends just then. The button is there only when crew just hands the cap over: another crew process runs the job, or the job waits for you. A stuck job, an over-budget job or a failed job is resumed instead (Resume).

| The job | What happens |
| --- | --- |
| Runs in another crew process (it holds the job's lock) | Crew checks the cap and leaves it in `<jobs>/<id>.cap`. It starts no second run. The running process takes it at its next loop check, with no restart, and saves it. It also takes it when the job stops. If that process let go just then, crew takes the cap itself, under the job's lock, and runs nothing. A later resume takes a cap that was left behind. A cap that no longer fits when a job stops (for example below the spend of an over-budget job) is dropped with a warning: a stop or a reject never fails because of it. `crew delete` removes it. |
| Waits (`awaiting_plan_approval`, `awaiting_push_approval`, `needs_human`) | Crew saves the new cap. The job waits as before. |
| `over_budget`, `failed` with `resumeFrom` | Crew saves the cap and continues the job, as before. |
| `done`, `cancelled`, `failed` for good (no `resumeFrom`) | Refused: `its cost cap can no longer change`. |
| A CI job | Refused: whoever runs it sets its budget. |

The cap must be above 0 and at most $50. A lower cap is allowed. Below the money already spent, the job stops as `over_budget` at its next check, before it would start a step. An over-budget job still needs a cap above what it spent.

Why a separate file for a running job: the running process saves its own copy of the job after each step, so a change written straight into the job file would be lost.

**The pick mode goes the same way (#381).** `crew resume <job> --pick-mode <cost|moderate|best>` changes how the model picker weighs cost for the job's next picks. For a job another process runs, crew leaves the mode in `<jobs>/<id>.pick`, and that process takes it before its next pick. With `--cost-cap` too, crew checks both first: a refused mode sends no cap. Refused: a CI job, a job that is done, cancelled or failed for good, and a job the picker never picked for. A bad value in the file is dropped with a message; the job goes on. `crew delete` removes the file.

**Who can do this.** Only a person. A crew step has `CREW_ROLE` set, and crew refuses `crew resume` there; the permission gate blocks `crew resume` for a step too. The gate keeps steps out of `<CREW_HOME>/jobs/`, `jobs/<id>.cap` included, also by a relative path (northernaut-pi ab2a368 or later; see [Who can change it](#who-can-change-it)). A job's cap never lifts [the spending cap for all jobs](#the-spending-cap-for-all-jobs).

## Example

The cap is $5.

| Step | Cost | Total | What happens next |
| --- | --- | --- | --- |
| planner | $0.80 | $0.80 | Stops for plan approval. |
| worker round 1 | $3.00 | $3.80 | $3.80 is not over $5, so the reviewer runs. |
| reviewer round 1 | $1.40 | $5.20 | See below. |

The next action depends on the verdict:

| Verdict | Result |
| --- | --- |
| `APPROVE` | `awaiting_push_approval`. The approval pushes the job, although $5.20 is over the cap. |
| `REQUEST CHANGES` | The next round needs the worker, and $5.20 is over $5, so the job goes to `over_budget`, with `resumeFrom: working`. |

## In the panel

- The job page shows the cost and a bar. The bar stops at 100%, also when the job is over the cap.
- For an over-budget job, **Resume** asks for the new cap. The first value is the money spent, rounded up, plus $5, and at most $50. A job that the spending cap for all jobs stopped starts at its own cap.
- A local job that another crew process runs, or that waits for you, has **Change cost cap** (#113). The first value is the current cap.
- If the job cannot continue, the page offers only **Reject**, and it says so.
- New job has an optional **Cost cap** box. It is `--cost-cap` on `crew run`.
- Each cost cap field (Settings, New job, **Resume** and **Change cost cap**) has a **No job cap (unlimited)** box (#396). Checked, it turns the number field off and sends `unlimited`. Without a cap for all jobs together, crew refuses it and the page shows the error.
- A job with no cap shows "$3.00 of unlimited" and no bar.
- The API refuses a `costCap` on any action other than `run` and `resume`. A `costCap` is a number or the exact word `"unlimited"`.

## In CI

- The job ends with result status `over_budget` and exit code 3.
- A CI job with a review that crosses the cap still opens its draft PR, or writes its hand-off. The PR shows the cost.
- Set a maximum for your run with `--cost-cap`. See [Operator settings](ci-mode.md#operator-settings).
- A CI job is unlimited only with your `--cost-cap unlimited`. A product-pack budget or a number `costCapUsd` in `.crew.json` still lowers it. A `costCapUsd: "unlimited"` in `.crew.json` or the settings alone is an error: pass `--cost-cap`. The runner's `CREW_HOME` needs `spendCapUsd` too. The result's `costCap` is then `"unlimited"`, and the PR says "with no job cap (unlimited)".

## On the board

An over-budget job holds its slot until you continue it or reject it. See [Slots](board.md#slots).

## The spending cap for all jobs

One limit on what all jobs together may spend (#112). It is on top of each job's own cap. Ten jobs at $5 each can spend $50: this cap stops that.

| Fact | Value |
| --- | --- |
| Where | `settings.json` only: `spendCapUsd` and `spendWindow` |
| Cap | Above 0, at most $5000 (`MAX_SPEND_CAP_USD`) |
| Window | `day` (a UTC calendar day), `month` (a UTC calendar month, the default) or `total` (all time) |
| Not set | No cap, as before |

### What counts

The spend is the cost of every step of every job in the job store (`<CREW_HOME>/jobs/`), in the window. A step counts in the window where it ended (`endedAt`). A step with no end (it failed, it was cut off, or it still runs) counts where it started (`startedAt`). A step whose date does not parse counts in every window, so no cost is lost. Windows are UTC, also when your clock is in another time zone. A deleted job no longer counts. A job file that cannot be read (half written, or broken) is skipped, and crew prints how many it skipped. `crew improve` runs are not counted, but `crew improve` does not start while the cap is reached.

### When the cap is reached

The cap is reached when the spend is at the cap or above it. Crew checks it before each step, not during one.

### Steps that run at the same time (#200)

A Claude Code step (`CREW_ENGINE=claude`, an `anthropic/*` model) is held to a budget (`--max-budget-usd`). When it starts, crew reserves that budget in `<CREW_HOME>/spend-reservations.json` (job, step, amount, time, the crew process's pid), under a lock (`<CREW_HOME>/jobs/spend-reservations.lock`). Another crew process's lock is waited for while that process runs and keeps the lock fresh (#225), for at most 60 seconds; then the step fails with "crew waited 60 s for the lock of crew's spending reservations ...". A reject stops that wait. A lock left by a crashed process (no heartbeat for 30 seconds) is taken over. A reservation is not spend: it never stops or refuses a job. It only lowers the budget the next Claude Code step gets, so two steps that run at the same time cannot together pass the cap.

| Case | What happens |
| --- | --- |
| Money is left after the others' reservations | The step reserves what is left and runs with it as its budget. |
| Nothing is left after the others' reservations, but the real spend is under the cap | The step waits. It checks again every 30 seconds, for at most 10 minutes. A reject stops the wait. When the others release, it goes on. After 10 minutes it fails with "waited 10 min for other jobs' running Claude Code steps to release crew's spending cap ... Resume the job (crew resume <id>) when they finish." It spent nothing. |
| The real spend is at the cap | The job stops as `over_budget` at its loop check, as before. |

When a step ends, crew saves its real cost, then removes the reservation. When it cannot take the lock for that (60 seconds), it marks the reservation released in `<CREW_HOME>/spend-reservations.drop` instead: other steps see the money free at once, and the next step that takes the lock removes it from the file. A crew process that was paused (a sleep, Ctrl-Z) for more than 30 seconds while it held the lock may have lost it to another; it then writes nothing and the step fails with "crew lost the lock of crew's spending reservations ... while it was paused". It spent nothing. A reservation of a crew process that is no longer running is dropped at once (by its pid). A reservation older than one hour (the 45 minute step timeout and a margin) is dropped too, as a backstop. `crew stats` and the panel's Settings show the reservations next to the spend:

```
spending cap for all jobs: $10, $8.00 spent in total (and $2.00 reserved by Claude Code steps that run now)
```

Pi and durable engine steps reserve nothing: crew has no estimate of their cost before they run, so they are not held to a budget, and jobs that run them at the same time can each go over the cap by up to one step. A Claude Code reservation never stops them. Without a spending cap, crew writes no reservations. A reservations file crew cannot read stops the step with the file's path: delete it when no job runs.

| What | Result |
| --- | --- |
| A new job: `crew run`, `crew run --ci`, `crew board` (Auto-pick), `crew board --issue` (Start job), a list run and its fix jobs, `crew fix-pr`, `crew improve` | Refused before crew makes a job file, a branch or a worktree, and before it assigns or moves an issue (also `crew run --ci --issue`). The message starts with `no new job:`. A CI run fails with that reason. A list run pauses, before it counts a fix job. |
| A running job | It finishes the step that runs. At its next loop check it stops as `over_budget`, with a note that names the cap, the window and the spend. |
| A push | Never stopped: it costs no model money. |
| A waiting job | It waits as before. It stops when it goes on and would start a step. |

The note looks like this:

```
crew's spending cap for all jobs is reached: $12.40 spent this month (UTC, since 2026-11-01), cap $12 (spendCapUsd in settings.json)
```

### Continue after the cap

A job's own cap cannot lift this stop. `crew resume <job> --cost-cap <usd>` sets the job's cap, then the loop checks the spending cap again, and the job stays `over_budget`. Approve and resume are checked the same way.

A job can continue only when the spend is under the cap again:

1. Raise the cap (panel **Settings**, or `settings.json`), or remove it, or wait for the next window.
2. `crew resume <job>` (panel: **Resume**). A job under its own cap continues from where it stopped.

### Where you see it

- `crew stats` shows the cap, the window and the spend in the window. `crew stats --json` has them under `spend`.
- The panel's **Settings** tab has a **Spending cap for all jobs** section: the cap, the window, and the spend now. Blank removes the cap.

### Who can change it

Only `settings.json` holds it, never `.crew.json`: a worker can write `.crew.json`, and a cap that a worker can raise is not a cap. Anyone with the panel token can change it through the panel, as for the other settings.

> **The gate.** The permission gate keeps steps out of `settings.json`, `<CREW_HOME>/jobs/` (also `jobs/<id>.cap`), `spend-reservations.json` and the panel token, by resolved path. Crew needs northernaut-pi ab2a368 or later for that. Before ab2a368 the gate matched this state by path text only. A write by a relative path was already refused (a path outside the project asks, and a crew step has no UI), but a read was not: `cat ../../panel/token` from a board worktree in `<CREW_HOME>/worktrees/` could read the panel token, and with it a step could change this cap through the panel. Paths built at run time (in a script) are not caught by the gate: that relies on Jev and the sandbox. See [Security](security.md).

## In crew improve

`crew improve` has its own budget, separate from the job's budget.

| Constant | Value | Meaning |
| --- | --- | --- |
| `IMPROVE_CAP_USD` | $5 | The cap of the run. You cannot change it with a flag. |
| `STEP_RESERVE_USD` | $0.25 | A step starts only if the money spent plus this reserve is within the cap. |
| `FAILED_STEP_ESTIMATE_USD` | $0.10 | Added for a step that failed or timed out, because its real cost is unknown. |

The run ends with status `over_budget` when it reaches the cap. Its cost does not go on the job.

`crew bench` (#178) uses the same rules (`TrialRunner` in `src/improve/trial.ts`): the cap is `IMPROVE_CAP_USD` unless you pass `--cost-cap`, a step starts only with `STEP_RESERVE_USD` left, and a failed step counts `FAILED_STEP_ESTIMATE_USD`. Each trial step gets what is left of the cap as its budget, and never more than the spending cap for all jobs has left (less the running steps' reservations); with less than `STEP_RESERVE_USD` left there, the run stops over budget. Claude Code holds a step to its budget (`--max-budget-usd`), Pi does not, so on Pi one step can go past either cap. A trial step makes no reservation of its own (#200). A cap below `STEP_RESERVE_USD` stops the run before its first step. It prints the estimate (what the jobs cost when they ran) and the cap first, and spends only with `--yes`. Like `crew improve`, it does not start while the spending cap for all jobs is reached, and its spend is not counted in that cap.
