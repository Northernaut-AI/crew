# CLI reference

Run `crew` with no command to see the short help.

## All commands

| Command | What it does |
| --- | --- |
| [`crew run`](#crew-run) | Starts a job. With the permission gate it skips both approvals by default and stops on the stop list. |
| [`crew run --ci`](#crew-run---ci) | Runs a job to its end with no human. |
| [`crew publish`](#crew-publish) | Pushes a verified CI hand-off and opens its draft PR. |
| [`crew status`](#crew-status) | Lists jobs, or shows one. |
| [`crew stats`](#crew-stats) | Shows step time and cost for each role, and how often crew needed a person. |
| [`crew approve`](#crew-approve) | Approves the plan, the push, or a human fix. |
| [`crew reject`](#crew-reject) | Cancels a job, or denies a parked job's commands. |
| [`crew precedents`](#crew-precedents) | Lists your earlier grants and rejects per repo, and removes one. |
| [`crew delete`](#crew-delete) | Removes a stopped job from the logbook. |
| [`crew resume`](#crew-resume) | Continues a job after a crash, an error or a cap stop. |
| [`crew log`](#crew-log) | Shows the outputs of steps. |
| [`crew issues`](#crew-issues) | Lists the bugs and ideas that a job's steps reported, and can file them. |
| [`crew improve`](#crew-improve) | Tests skill edits from a finished job. |
| [`crew chat`](#crew-chat) | Asks crew one read-only question about a job or a folder, and saves the answer in the chat. |
| [`crew retro`](#crew-retro) | Finds problems that repeat across past jobs, with plain rules and no model, and can file the ones you pick as GitHub issues. |
| [`crew bench`](#crew-bench) | Runs finished jobs again with today's skills, prompts, models and engine, and compares. |
| [`crew board`](#crew-board) | Starts jobs for ready GitHub issues, one issue you chose, or a list of issues you chose (a list run). |
| [`crew merge`](#crew-merge) | Merges a PR at the commit you looked at. |
| [`crew pr-ready`](#crew-pr-ready) | Takes a PR out of draft. |
| [`crew fix-pr`](#crew-fix-pr) | Starts a job that fixes the failing checks, with `--reviews` the review comments, or with `--conflicts` the merge conflicts, of an open PR. |
| [`crew panel`](#crew-panel) | Starts the web control panel. |

## Errors and exit codes

Each command prints `crew: <message>` to stderr and exits 1 on an error that it throws. An unknown command prints the help and exits 0.

Only `crew run --ci` and `crew publish` have more [exit codes](#ci-exit-codes).

`crew run`, `crew approve` and `crew resume` also exit 1 when a job ends as `failed`. A plain `crew resume` exits 1 if any job it continued failed. A job that stops to wait for a person (`awaiting_*`, `needs_human`, `over_budget`) exits 0.

## What a job summary looks like

`run`, `status`, `approve`, `reject`, `resume` and `board` print this summary:

```
j202611021906ab12  awaiting_plan_approval  round 1  $0.42/5  /path/to/repo
  task: Add a Quick start section to README.md
  note: <only if the job has a note>
  PR: <only if the job has a PR>
  issues: <only if a step reported issues>
  next: read the plan (crew log <job> planner), then: crew approve <job>
```

## crew run

```
crew run "<task>" [--repo <path>] [--base <branch>] [--engine <pi|claude>] [--approvals <ask|list>] [--cost-cap <usd or unlimited>]
               [--no-issues | --file-issues] [--run-tests | --no-run-tests]
               [--auto-approve | --no-auto-approve]
               [--skip-plan-approval | --no-skip-plan-approval] [--skip-push-approval | --no-skip-push-approval] [--skip-merge-approval]
               [--skip-plan | --no-skip-plan] [--skip-review | --no-skip-review] [--pick-skips | --no-pick-skips]
               [--triage | --no-triage] [--file-enhancements | --no-file-enhancements] [--model <role>=<model>]
               [--pick-mode <cost|moderate|best>]
```

Starts a job. The command returns when the job stops for a person or ends. With [Auto merge](configuration.md#auto-merge) on (the default), a `crew run` in a terminal then waits for the PR's checks, merges and watches the base (up to an hour), and prints `auto merge:` with the result; one the panel started ends at done, and the panel waits.

The job runs in your checkout when HEAD is on the base and has origin's latest commits. Otherwise (another branch, a detached HEAD, a base behind or diverged from origin) it runs in its own worktree from `origin/<base>` and never switches or resets your checkout. A failed fetch starts it from your local base: in your checkout when HEAD is on the base, else in a worktree. Its first note says where it started (#115). See [Branches](how-it-works.md#branches). An origin that is no GitHub host gets the push and no PR (#223).

| Flag | Default | Meaning |
| --- | --- | --- |
| `--repo <path>` | current folder | The repository to work in. |
| `--base <branch>` | origin's default branch | The branch the job starts from. The reviewer reviews against it, and the PR goes into it unless `crew approve --base` names another. Not with `--ci`, which starts from its checkout. |
| `--engine <pi\|claude>` | `CREW_ENGINE`, else `settings.json` `engine`, else `pi` | The agent engine for this job (#195): `pi` (northernaut-pi) or `claude` ([Claude Code engine](configuration.md#claude-code-engine) for `anthropic/*` steps, Pi for the rest). Saved on the job (`engine`), so every later step keeps it (`crew approve`, `crew resume`, a board or list run). Refused with `--ci` and with no permission gate (`claude`). |
| `--cost-cap <usd or unlimited>` | `.crew.json`, else `settings.json` `jobCostCapUsd`, else 5 | The cap of this job: above 0, at most 50, or the exact word `unlimited` (it needs `spendCapUsd`, #396). See [Budget](budget.md#no-job-cap-unlimited-396). |
| `--no-issues` | settings, else off | The push files no issues. `crew issues <job> --file` still can. |
| `--file-issues` | settings, else on | The job files what the steps reported when it stops, except when you reject it. Beats a global off. |
| `--auto-approve` | settings, else on with the gate (#188) | Both skips: no person approves the plan or an approving review. See [Run without approval](configuration.md#run-without-approval). Refused with no permission gate. |
| `--no-auto-approve` | | Beats a global on, for this job. |
| `--skip-plan-approval` | settings, else on with the gate | No person approves the plan. Beats `--auto-approve`. Refused with no permission gate. |
| `--no-skip-plan-approval` | | Beats a global on and the default, for this job: a person reads the plan. |
| `--skip-push-approval` | settings, else on with the gate | No person approves an approving review: crew pushes and opens a PR. Beats `--auto-approve`. Refused with no permission gate. |
| `--no-skip-push-approval` | | Beats a global on and the default, for this job: a person approves the push. |
| `--skip-plan` | settings, else off | Run no planner step (ADR 0045): the worker gets the task text, and there is no plan to approve. Not the same as `--skip-plan-approval`, which still plans. No effect on a CI job. |
| `--no-skip-plan` | | Beats a global on, for this job: the planner runs. |
| `--skip-review` | settings, else off | Run no reviewer step (ADR 0045): the job goes to the push with no verdict. Crew's own tests run first only with `runTests` on; with them off, nothing checks the code before the push. Refused with no permission gate. The push approval stays its own switch: without `--skip-push-approval` a person still approves the push. With it, nobody reads the code before the PR opens, and crew prints a warning. A job with no verdict never merges itself. |
| `--no-skip-review` | | Beats a global on, for this job: the reviewer runs. |
| `--pick-skips` | settings (`pickSkips`), else off | The model picker decides, at its first pick, whether this job skips the planner step and whether it skips the reviewer step (ADR 0046). It reads only the task. It only adds a skip: a phase that `--skip-plan`, `--skip-review` or the settings already skip is not asked. It never skips the reviewer when the push approval is skipped too. A job on someone else's issue, a fix job and a CI job skip nothing. It runs the picker even with no `modelChoices`. Refused with no permission gate, and with `--no-skip-plan` or `--no-skip-review`: they pin a phase. |
| `--no-pick-skips` | | Beats a global on, for this job. |
| `--skip-merge-approval` | off | Crew merges this job's PR through [Auto merge](configuration.md#auto-merge)'s checks with no person approving, even after you approved a step (#267, ADR 0028). Your own jobs only. Refused with no permission gate and with `--ci`. See [Skip merge approval](configuration.md#skip-merge-approval). |
| `--no-skip-merge-approval` | | The default: off. |
| `--approvals <ask\|list>` | settings (`approvals`), else `ask` | `list` (#273, ADR 0029 in `docs/adr/0029-owner-rules.md`): a person is asked only for the `askOnly` entries of `settings.json`; the plan, push and merge approvals the list leaves out are skipped as their switches skip them; a command the gate cannot check and that matches no `askOnly` command pattern is refused, not asked. Refused with no permission gate. `ask` beats a global `list`, for this job. See [Rules](configuration.md#owner-rules). |
| `--run-tests` | settings, else off | Crew runs the repo's test command on this machine before the planner step and on each new commit, outside the permission gate. The worker can change what that command runs, so this runs agent-written code with your login. A sandbox job runs them in its container, never on the host. See [Security](security.md). |
| `--no-run-tests` | | Beats a global on, for this job. |
| `--triage` | settings (`triageNewJobs`), else off | Check for a duplicate first (#114): before any branch exists, a triager reads the repo's issues and PRs. A match stops the job (`cancelled`) and names it. With none, crew opens an issue for the task, assigns it to you and runs the job for it. Not sure, or a failed gh call: the job waits at `needs_human`; `crew approve` opens the issue and starts. See [New job and its issue](issues.md#new-job-and-its-issue). Refused with no permission gate. |
| `--no-triage` | | Beats a global on, for this job. |
| `--file-enhancements` | settings (`fileEnhancements`), else off | File the ideas the steps report right after each step, labelled `enhancement` (#118), at most 20 in the job. Bugs wait for the stop. Not with `--no-issues`. See [When crew files](issues.md#when-crew-files). |
| `--no-file-enhancements` | | Beats a global on, for this job. |
| `--pick-mode <cost\|moderate\|best>` | settings (`pickMode`), then `best` | How the model picker weighs cost for this job (#381): `cost` (the cheapest entry that can do the task), `moderate` (the cheapest entry that will very likely do it right the first time) or `best`. The job keeps it for every pick. With no picker for the job (no lists, or `--model` on every listed role), the flag is ignored and the first stop says so. See [Let the AI pick models](configuration.md#let-the-ai-pick-models). |
| `--model <role>=<model>` | settings, then `.crew.json` | The model and reasoning of one role for this job, such as `worker=anthropic/claude-sonnet-5-5:high`. Roles: `planner`, `reproducer`, `worker`, `reviewer`, `triager`. Can repeat. |

All words that are not flags become the task. `--confirm-pr` and `--run-hooks` need `--ci`: without it, they are an error. Any other unknown flag is an error too, so a typo such as `--no-auto-aprove` cannot leave a skip on.

The checkout must be clean. If it is not clean, crew sets the job to `cancelled`, prints the error and exits 1.

## crew run --ci

```
crew run --ci (--issue <owner/repo#N> | --task-file <file> | "<task>")
              [--handoff <dir>] [--cost-cap <usd or unlimited>] [--confirm-pr] [--run-hooks] [--file-issues]
              [--model <role>=<model>]
              [--repo <path>] [--result <file>]
```

Runs a job to its end with no human, unless you add `--confirm-pr`. You must give exactly one task source.

| Flag | Meaning |
| --- | --- |
| `--ci` | Selects this mode. |
| `--issue <owner/repo#N>` | Reads the task from a GitHub issue. Needs `gh` access. The PR closes the issue. |
| `--task-file <file>` | Reads the task from a JSON file: `{"repo", "number", "title", "body"}`. Needs no token. The PR closes the issue. |
| `"<task>"` | The task as text. |
| `--handoff <dir>` | Writes `fix.bundle` and `handoff.json` to this folder, and does not push. |
| `--cost-cap <usd or unlimited>` | The operator's budget: above 0, at most 50, or `unlimited` (#396). The repo can only lower it. |
| `--confirm-pr` | Every check runs, then the job waits for `crew approve` before it pushes and opens the draft PR. |
| `--run-hooks` | Crew's commits run the repo's hooks. See [Who commits](ci-mode.md#who-commits). |
| `--file-issues` | The push files what the steps reported. It is off by default, because this is model text that can come from an outside report. It files nothing on the `--handoff` path. |
| `--model <role>=<model>` | The model and reasoning of one role for this job. Can repeat. `CREW_MODELS` does not replace it. |
| `--repo <path>` | The repository. The default is the current folder. |
| `--result <file>` | Writes the [result JSON](ci-mode.md#result-file) here. Crew writes it even after a usage error. |

Full guide: [CI mode](ci-mode.md).

### CI exit codes

| Code | Result status | Meaning |
| --- | --- | --- |
| 0 | `pr_opened` or `ready` | Draft PR opened, or hand-off written. |
| 2 | `needs_human` or `proposal` | A human must act. A job that waits at `--confirm-pr` also exits 2. |
| 3 | `over_budget` | The job went over its cap. |
| 1 | `failed` | An error stopped the job. |

## crew publish

```
crew publish --handoff <dir> --repo <path> [--result <file>]
```

Verifies a hand-off, pushes its exact commit and opens the draft PR. It runs no repo code and no agent code.

| Flag | Required | Meaning |
| --- | --- | --- |
| `--handoff <dir>` | yes | The folder with `fix.bundle` and `handoff.json`. |
| `--repo <path>` | yes | The checkout at the base commit, with push rights. |
| `--result <file>` | no | Reads the agent job's result and rewrites it. Keeps its cost, tests and steps. |

Exit 0 with status `pr_opened`, or exit 1 with status `failed`. See [Hand-off](ci-mode.md#hand-off).

## crew status

```
crew status [<job>]
```

With a job id, shows that job. With no id, shows all jobs, oldest first.

## crew stats

```
crew stats [--days <n>] [--folder <path>] [--json]
```

Shows step time (p50, p95; nearest-rank) and cost for each role, over all jobs. Crew counts steps that still run, but leaves them out of the times. Then the spending cap for all jobs, its window and the spend in it (`spend` in the JSON). See [The spending cap for all jobs](budget.md#the-spending-cap-for-all-jobs).

Then the outcomes (#177, `outcomes` in the JSON) of the jobs created in the last `--days` (default 30, at most 3650), for all folders and for each folder (a worktree job counts in its main checkout). `--folder` shows one folder.

| Line | What it counts |
| --- | --- |
| person touches | Your approve, reject or resume of a job that waited for you, by cause: `plan`, `push`, `park`, `tier2`, `tests`, `verdict`, `rounds`, `conflict`, `commit`, `branch`, `cap`, `failed`, `triage`, `revert` (the revert of crew's own merge, #189), `other`. Then the touches per job, and the done jobs with none. |
| park rate | The jobs that stopped on refused commands at least once. |
| rounds | Worker rounds, and the jobs that stopped at `maxReviewRounds`. |
| automatic answers, judge grants | What crew answered without you (ADR 0023) and whether it worked. A judge's grant failed when crew put the tree back to its checkpoint. |
| gate commands | The permission gate's shell commands by rule (northernaut-pi c189c06, ADR 0008 decision 7), read from each job's gate log: commands, allowed by a rule, judged by Jev (and how many of those it asked about), refused, and per rule the park rate (the share of that rule's commands that were refused or asked). `--json` has them per job (`jobs[].gate`) and in total (`gate`, with `gateKnown`). A job whose log is missing, cut off, within 4 KiB of the gate's 1 MiB limit, or that has a step (done, failed or running) that ran under an older gate, or whose line crew could not write on the durable or Claude Code engine, is unknown, never counted as 0; the line says how many jobs are unknown. |
| PRs | Pushed, merged by crew (#116), left open by auto merge (with how many of those change CI), and reverted (#189). Crew does not ask GitHub: a merge by a person is not known. Cost per merged PR. |

A job saved before crew recorded its stops (`events`, ADR 0025) has unknown touches: crew counts it as unknown, never as 0, and each line says how many jobs it knows. With `--json`, the output is JSON. No network.

## crew retro

```
crew retro [--since <date>] [--jobs <n>] [--repo <folder>] [--json]
crew retro --file <key,key> --repo <folder> [--yes]
```

Reads the job records in `<CREW_HOME>` (never changes them, and never creates the `jobs` folder: a missing one is an empty list) and lists the problems that repeat, worst first (#298). Plain rules, no model call, so no cost and no budget. A problem repeats when its normalised text is in at least 2 jobs. Normalised: secrets (`redact`, then `KEY=value`, `--password x`, `password: x`, `-u user:pw`, `-p<secret>` after a database client (`mysql`, `mariadb`, `psql`, `pg_*`, `mongo*`, `redis-cli`, `sqlcmd`), `x-api-key: x` and `authorization: ...` header forms, Basic and Bearer values and token-like strings of 20 or more characters; a URL is kept, and only a path piece that looks like a token goes), job ids, paths under the job's folder (kept as `<repo>/...`), other absolute, `../` and UNC paths, emails, host names other than github.com (a host is a name that ends in `com`, `net`, `org`, `io`, `dev`, `co`, `ai`, `app`, `cloud`, `edu`, `gov`, `mil`, `int`, `local`, `internal`, `corp`, `lan`, `intranet`, `home` or `private`; `a.ts` is a file, and a host under another ending stays), hashes and numbers are removed before jobs are grouped. A job file that is not a valid job record (not JSON, empty, `null`, a folder, no `steps`, an id that is not a crew job id, a `createdAt` that is not a date, over 5 MB) is skipped; the output says "skipped N unreadable job files".

| Signal | What counts | Kind |
| --- | --- | --- |
| `failure` | The same failed step error, or the same stop note of a failed or `needs_human` job. | `bug` |
| `rounds` | A role with 3 or more steps in a job. Grouped by role. | `enhancement` |
| `refusal` | The same command name (only the first word, never the arguments) the gate asked about or refused, the same Tier 2 path or crew state it refused. | `enhancement` |
| `cap` | A job that hit its cost cap (`over_budget`, or a stop for the cap). | `enhancement` |
| `finding` | The same title of a bug or idea that steps reported (`crew issues`), in any case. | as reported |
| `fallback` | A step that ran on a fallback model, for the same models and the same reason. | `enhancement` |

Rank is the number of jobs times a severity (`failure` and `cap` 3, `rounds`, `refusal` and `finding` 2, `fallback` 1). Each row starts with its key in brackets (`[a1b2c3d4]`, 8 hex characters of the signal and the normalised text: the same problem has the same key in every run). Each row has the kind, the evidence (the count, the job ids, the first and last date) and a next step. `--since <date>` reads jobs created on or after it, `--jobs <n>` the `n` newest of those by their creation time, `--repo <folder>` only the jobs of that folder (a worktree job counts in its main checkout). `--json` prints `{ jobs, findings }` for scripts. There is no panel tab yet.

`--file <key,key>` files the rows you pick by their key, never all of them, and refuses with no key. It needs `--repo <folder>` (it refuses without it): only the jobs of that repo are counted, so a problem seen in another repo's jobs is never filed here. Give the same `--since` and `--jobs` as the list. Without `--yes` it is a dry run: it takes keys or list numbers, prints the target `owner/repo`, then each issue's title, label and text, and the command with the keys that files them, and files nothing. With `--yes` it takes keys only: a list number is refused, because a job that finished since the dry run can move the rows; a key that is not in the list any more is refused too. For each pick crew first searches for a duplicate, as `crew issues --file` does (an issue with the same title in any state, then one whose text holds the row's `retro-<key>`), and files only when it finds none. The title is `Repeated <signal>: <text>`, with no job count, so the same problem filed later has the same title; the count is in the body. The issue goes to the origin of `--repo`. The label is the row's kind. `--file` does not go with `--json`.

An issue holds only the normalised text, the counts, the job ids and the dates, with every text run through `redact` and the same cleaning as other model text that crew posts. It never holds file contents, diffs, prompts, step output or paths outside the repo. The terminal list shows the same texts. Patterns only: a secret in a shape `redact` does not know, or a name in a command, can still get through; read the dry run first.

Not in this version: a stable failure code on each step would let crew group failures by cause, not by text. That is a follow-up.

## crew approve

```
crew approve <job> [--base <branch>] [--asks <hash>] [--result "text"] [--post] [--once]
```

| Job status | What approve does |
| --- | --- |
| `awaiting_plan_approval` | Starts the worker and the reviewer. The command waits until they stop. |
| `awaiting_push_approval` | Pushes and opens the PR. A CI job opens a draft PR. |
| `needs_human` | Adds one round and reviews your fix again. It never pushes directly. After a base-branch conflict, a worker round resolves it, unless you merged it yourself (then the review). With a merge still unresolved in the tree, it commits nothing and the job waits. |
| `needs_human`, parked | The note lists the commands the gate could not check. Approve adds one round and runs the same role again (worker or reviewer), with exactly these commands allowed for that one step, and keeps them as your answer for later jobs of this repo (precedents, #180) unless you pass `--once`. It first commits what you changed by hand. When none of them can be granted, approve runs no extra step: it goes on as from any `needs_human`, and a review keeps its verdict while the head is still the commit it reviewed. A commit you made during the park, or a `--result`, gets a new review. `crew status <job>` prints every pending command in full and the `asks` hash. See [Commands the gate could not check](how-it-works.md#commands-the-gate-could-not-check). |
| `proposal`, a board job | Accept proposal (#137). Without `--post`, it prints the comment it would post and the command that posts it, changes nothing, and exits 0. With `--post`, it posts the proposal (the plan) as a comment on the job's issue, in the repo the issue came from (upstream in a fork clone), under your gh login, then marks the job `done` and removes the assignment crew made. Model text: crew hides tokens, emails and home folders, breaks mentions and closing keywords, and drops HTML comments and link definitions, as in an issue it files; a hidden mark ends the comment, so a second approve after a crash does not post twice. The job then gives its issue back: Auto-pick does not start the issue again, but `crew board --issue <n>` (Start job) does. No other flag applies. |
| `proposal`, a CI or local job | Error: only a board job's proposal can be posted on its issue. Copy it by hand (`crew log <job> planner`; CI: `ci.proposal` in the job file). |
| any other | Error: `nothing to approve`. |

| Flag | Default | Meaning |
| --- | --- | --- |
| `--once` | off | A parked job only: allow the commands for this job alone. Without it, crew keeps them in `decisions.jsonl` and later jobs of the same repo may run them without asking (see [Before crew asks you](how-it-works.md#before-crew-asks-you)). |
| `--post` | off | A board job's proposal only: post the comment that approve without it showed (#137). On any other job it is an error. |
| `--asks <hash>` | none | The hash of the refused commands you saw, or `none` (the panel sends it for every `needs_human` job). Crew refuses when the job waits on other commands now, or on some when you saw none: look again. Without it, approve grants what the job waits on. The id of a `denied without you` answer (#221; `crew status` prints it) instead undoes that deny, at any status but done or cancelled and also while the job runs, and approves nothing. While another process runs the job, the note says the undo is sent: that process takes it before its next step. |
| `--result "text"` | none | From `needs_human` only: what you did or found (at most 1000 characters). The next worker or reviewer reads it, as data. For a parked job whose commands cannot be granted: run them yourself, then say what happened. |
| `--base <branch>` | `main`, or the branch saved on the job | The branch that the PR goes into. Only for `awaiting_push_approval`. A local job also syncs with it from then on: at the push, crew merges `origin/<branch>` into the job branch if it is not there yet, and the merged code is tested and reviewed again first. See [When the base branch moves](how-it-works.md#when-the-base-branch-moves). |

Crew checks `--base` before it changes anything. The branch must exist on origin, and it must not be the job's own branch. Crew saves the choice on the job, so a resume keeps it.

Each flag also takes the form `--flag=value`, for example `--base=dev`. An unknown option, such as a typo like `--bsae`, is an error: crew does not drop it and open the PR against the default branch (#151).

> The job branch starts from `main`. A PR into another branch can also show commits that crew did not review, or conflicts.

## crew reject

```
crew reject <job> [--asks <hash>] [--] ["reason"]
```

Sets the job to `cancelled`. The reason becomes the note. The default note is `rejected by human`.

A parked job (the note lists the commands the gate could not check) is not cancelled. Crew denies those commands. The reason goes in the note, and to later worker and reviewer prompts as data. The panel's **Reject** runs this same command, so on a parked job it denies too. If crew saw the job parked but it no longer waits on those commands when crew takes its lock, or `--asks <hash>` (the panel sends it) names commands the job no longer waits on, crew refuses and changes nothing: look again. `--asks none` (a page that showed no commands; the panel sends it for every Reject of a job it showed as not parked) cancels as before, unless the job is parked by now. `--asks` is read only right after the job, and `--` ends the flags, so a reason may hold any word. A bare `--asks` in the reason before any `--` (the old order, `crew reject <job> why --asks <hash>`) is refused, so the hash check is never lost. The job stays at `needs_human` and no step runs. Later steps are told not to run the commands. Then `crew approve` goes on without them, and a second `crew reject` cancels the job. A list run's **Cancel** always cancels the job.

- This works from any status, also from `done`.
- If another crew process runs the job (a terminal, the panel or a board pass), crew asks it to stop that job's step first and waits up to 20 seconds, then cancels the job. Crew never signals that process: it checks for the request twice a second. The stopped step's cost is not counted (#54).
- For a board job, this frees the issue.

## crew precedents

```
crew precedents [--repo <path>] [--remove <id>[,<id>...]]
```

Your earlier answers that crew uses before it asks you (#180, see [Before crew asks you](how-it-works.md#before-crew-asks-you)): one line each, with its id, `granted` or `rejected`, the command, when, the job, and the repo. `--repo` shows one repo (any path in it). `--remove <id>` removes one or more by id (comma-separated): crew asks you again next time. An unknown id removes nothing. A crew step cannot run this command.

`crew approve` of a parked job prints the line `kept for later jobs in <repo>: <n> command(s); undo: crew precedents --remove <id>` when it kept grants (not with `--once`, and never for a CI or fix job).

## crew delete

```
crew delete <job>
```

Deletes the job file. Crew allows this only for a stopped job: `done`, `cancelled`, `proposal`, `ready`, `failed` or `over_budget`. For any other status, reject the job first.

- A job that holds a board issue (`done`, `failed` or `over_budget` with an issue) is never deleted: reject it first. The job file is the only record that the issue is taken, so without it a board pass would start a second job and PR for it.
- The step logs go with the job file. **This cannot be undone.**
- Crew removes the job's worktree first, if it has one. The job branch stays.

## crew resume

```
crew resume [<job>] [--cost-cap <usd or unlimited>] [--pick-mode <cost|moderate|best>] [--cap-only]
```

Continues from the last saved point.

| Flag | Meaning |
| --- | --- |
| `<job>` | The job. With no job, crew resumes all jobs in `planning`, `reproducing`, `working`, `reviewing`, `pushing` or `failed`. |
| `--cost-cap <usd or unlimited>` | A new cap for the job, above 0 and at most $50, or `unlimited` (it needs `spendCapUsd`, #396). It needs a job id. |
| `--pick-mode <cost\|moderate\|best>` | A new pick mode for the job's next picks (#381). It needs a job id. Refused for a CI job, a job that is done, cancelled or failed for good, and a job with no model picker. With `--cost-cap` too, crew checks both first: a refused mode sends no cap. A running job takes it before its next pick (`<jobs>/<id>.pick`). |
| `--cap-only` | With `--cost-cap` or `--pick-mode`: only save the cap or the mode, never run the job. The process that runs the job takes it at its next check; with none, crew saves it under the job's lock. The panel's **Change cost cap** sends it, so a run that ends just then cannot make the panel's request run the job. |

`--cost-cap` works on a job in any status but `done`, `cancelled` and `failed` with no `resumeFrom`, and never on a CI job (#113). When another crew process runs the job, crew hands the cap to that process, which takes it at its next check; it starts no second run. A lower cap is allowed: below the money spent, the job stops as `over_budget` at its next check. For an `over_budget` job the cap must be above the money spent, and the job saved `resumeFrom`. A crew step cannot run it (`CREW_ROLE`). See [Change the cap of a job](budget.md#change-the-cap-of-a-job).

A job stuck in `planning` with no step, on another branch, is cancelled and runs nothing.

See [Budget and cost cap](budget.md).

## crew log

```
crew log <job> [<role>]
```

Prints the output of each step. With a role, prints only the steps of that role. The roles are `planner`, `reproducer`, `worker`, `reviewer` and `coach`. An unknown role prints nothing.

Each step starts with a header:

```
===== reviewer round 1 (openai/gpt-6-sol, done, $0.312) =====
```

## crew issues

```
crew issues <job> [--file]
```

Lists the bugs and ideas that the job's steps reported. Each line shows the issue URL or why it is not filed, the kind, the title and the place.

| Flag | Meaning |
| --- | --- |
| `--file` | Files what is left, at most 10 in one pass. Not allowed while the job is running. |

Full guide: [Issues a job finds](issues.md).

## crew improve

```
crew improve <job> [--pi <path>] [--base <commit>] [--compact <skill>]
```

Tests skill edits from a finished job. The coach also reads recent failed and many-round jobs. Winners go on a local branch. Nothing is pushed. Before it starts, it prints the runs for each arm (5 for an edit of at most 300 characters, else 3) and the cap.

| Flag | Default | Meaning |
| --- | --- | --- |
| `--pi <path>` | `CREW_PI_REPO`, else `~/dev/northernaut-pi` | The northernaut-pi checkout with the skills. The panel uses the same checkout. |
| `--base <commit>` | the first worker's `headBefore` | The start commit. Use it only for jobs from before crew 0.2. 7 to 40 hex characters. |
| `--compact <skill>` | off | Merge and cut: one shorter version of `skills/<skill>/SKILL.md`, with 5 runs per arm, kept when it is not worse in the trial and in the replay. `<job>` is then optional (default: the latest finished, approved job). See [Merge and cut](improve.md#merge-and-cut). |

Full guide: [crew improve](improve.md).

## crew chat

```
crew chat <job> [--] "<question>"
crew chat --repo <path> [--] "<question>"
```

One read-only answer (#265, ADR 0031). With a job, crew reads the job (task, plan, step summaries, answers, result) and its worktree, or the main folder when the worktree is gone; the question and the answer are saved in the job's `events`. With `--repo`, crew reads the folder, and the messages go to `<CREW_HOME>/chats/`. Words after `--` are the question, so one that starts with `-` is fine. The chat step runs as a reviewer step for the permission gate, with the reviewer's read tools at most (never `bash`): it cannot run a command, write a file, push or post. `--repo` takes only a folder crew knows: one with a job, or a `repos` entry of the settings. The answer is printed.

- It costs a few cents (`chatBudget` in [settings](configuration.md#settingsjson)), and the cost counts toward the spending cap. At the cap, or when less than `chatBudget` is left under it (what other steps reserved is counted), crew starts nothing and says so. While the chat runs, `chatBudget` is reserved against the cap as a step's budget is (#200), and released after the answer is saved.
- One chat answers at a time in the whole crew home, from the CLI or the panel (#303): a second one is refused with "a chat is already answering, try again in a minute". The lock is `<CREW_HOME>/chats/chat.lock`; one left by a crash is taken over when its holder stopped (about 30 s).
- It refuses a CI job, a job saved before `events` existed, a job whose chat holds 100 messages, a question over 2,000 characters, and `crew-plain` (`CREW_PI_NO_EXTENSIONS=1`): a chat with no gate would not be read-only.
- It is for a person: a step cannot run it.
- The panel runs it as the `chat` action. See [Chat with crew](panel.md#chat-with-crew).

## crew bench

```
crew bench [--jobs <id,...> | --last <n>] [--cost-cap <usd>] [--picker] [--yes] [--json]
```

Runs finished jobs again with today's skills, prompts, models and engine, to measure a change (a skill, a prompt, a model, a Pi upgrade, `CREW_ENGINE`) before it ships (#178, ADR 0025). Without `--yes` it prints the jobs, the estimate (what they cost when they ran) and the cap, and spends nothing. A crew step cannot start it (see [Security](security.md)).

Each job runs in a scratch worktree at its start commit, in `<CREW_HOME>/trials`: the planner, the worker, crew's commit, the job's tests, and the reviewer, up to `maxReviewRounds`. The steps get the job's allowed list and repo commands and your precedents for its repo, as a job does today. Crew prints, for each job, now and before: the verdict, the tests, the worker rounds, the person touches it would need and the cost, then the totals. The judge and crew's automatic first answers are not replayed, so every park and every stop counts: the touches are an upper bound. The totals compare touches only over the jobs whose own touches are known. A fix job (`fix-pr`) is not replayed.

- **Tests run as the job flow runs them.** Only for a job a person let run them (`runTests`, a local job that is not a board or fix job): in the sandbox container when the job ran in one, else **on this machine, outside the permission gate**, with your login and network. Today's worker can change what the command runs (package.json scripts, test files). `crew bench` prints a WARNING with those jobs before it asks for `--yes`.
- **Each job replays with its own sandbox decision** (#186): its steps and tests in a container with the image and network it ran with, or on the host when it ran there, whatever today's config says. A job that ran in the sandbox and cannot replay in one now (Docker is down, its engine has no sandbox, or crew cannot see Pi's sandbox-bash) is **not comparable: no sandbox**: it is not replayed and is left out of the totals, so host results are never compared with sandbox results.
- crew bench itself never pushes, never opens a PR, and never writes the job's file or `decisions.jsonl`. A test command on this machine runs with your login, so it could; the steps cannot (the gate).
- After every step it checks that your checkout is as it was; if not, the whole run stops.
- It removes each worktree and its `bench/` branch, also when a step fails. A run that was killed (Ctrl-C) cannot: the next `crew bench` removes the trials that such a run recorded in its file (each trial is recorded before its worktree exists), and marks that run failed. A branch goes only while its tip is the commit the run recorded; a branch with any other commit stays, and the note says so. Crew never removes a branch only because its name starts with `bench/`: your own `bench/...` branches are safe. A job whose folder is gone is that job's error; the others run.
- The cap is crew improve's (see [crew improve](improve.md#limits)): a step starts only with `STEP_RESERVE_USD` left, a failed step counts `FAILED_STEP_ESTIMATE_USD`. It does not start while the spending cap for all jobs is reached, and its spend is not counted in it.
- The run is saved in `<CREW_HOME>/bench/<id>.json`, so you can compare two runs. Steps cannot write there.
- **The model picker against fixed models** (#354): run the same jobs twice, `crew bench --jobs a,b,c --yes` and `crew bench --jobs a,b,c --picker --yes`, and compare the two `total now` lines. By ADR 0027's rule the picker wins only on approvals, rounds or touches, with no more than 25% extra cost (the picker's own cost included). In both runs the review moves off the model that wrote the code (#181), as in a job. With `--picker` the replay asks the picker as a job does (#373): first, then after the plan and before each worker round that came back. Each pick gets a line (`picks:`, `picks after the plan:`, `picks after round <n> came back:`), and `pickerCost` counts them all.

| Flag | Default | Meaning |
| --- | --- | --- |
| `--jobs <id,...>` | none | These jobs, in this order. Each must be done (or waiting at the push) with an APPROVE, local, with a plan and a start commit. |
| `--last <n>` | 5 | The newest `n` such jobs (1 to 50). Not with `--jobs`. |
| `--cost-cap <usd>` | $5 (`IMPROVE_CAP_USD`) | The cap of this run, at most `MAX_COST_CAP_USD`. |
| `--picker` | off | Ask the model picker first (#354, ADR 0037), as a job does: one `picker` step before the planner, where `modelChoices` gives the job lists (global or its folder's). Its picks run the roles; its cost is in the job's and shown as `picker $x`. The bench asks it once: a job also asks it again after the plan and after each round that comes back, and the bench does not yet. Refused with no lists in `settings.json`. |
| `--yes` | off | Spend: run the jobs. |
| `--json` | off | The run record as JSON. |

Exit 1 when the run did not finish (`over_budget` or `failed`).

## crew merge

```
crew merge --repo <path> --pr <n> --sha <commit> [--method squash|merge|rebase]
```

Merges a PR, and deletes its branch. A human starts this, from this command or from **Accept** on the panel's Board.

Before it merges, crew asks GitHub again. It refuses if the PR moved past `--sha`, is a draft, has conflicts, is blocked by branch protection, or any check did not pass. It never uses `gh pr merge --admin` or `--auto`. A PR with no checks can merge. The default method is the first the repo allows: squash, merge, rebase.

| Flag | Meaning |
|---|---|
| `--repo <path>` | The checkout. Required. Crew reads only its origin URL. |
| `--pr <n>` | The PR number. Required. |
| `--sha <commit>` | The full id (40 hex characters) of the commit you looked at. Required. A short id is refused. |
| `--method <m>` | `squash`, `merge` or `rebase`. |

## crew pr-ready

```
crew pr-ready --repo <path> --pr <n>
```

Takes a PR out of draft. Crew's CI PRs start as drafts, and a draft cannot merge.

## crew fix-pr

```
crew fix-pr --repo <path> --pr <n> [--sha <commit>] [--reviews | --conflicts]
```

Starts a job that fixes the failing checks of an open PR. The job works in its own worktree, started from the PR's branch on origin. Its task holds the failing checks and the end of their log. It always stops for plan approval and push approval, whatever your settings say: it pushes to a branch someone else may own, with commits shaped by CI log text that other code wrote. Crew refuses a PR from a fork, and a PR whose head is the default branch, `main` or `master`. It prints the PR's author before it starts. Crew does not run the repo's `worktreeSetup` or copy its `worktreeCopy` files for a fix job: the branch's install scripts and your `.env` files wait until a person has looked. The reviewer reviews only the commits the job made. The push goes to the PR's branch, so the PR updates and its checks run again. Crew opens no second PR, and it refuses to push once the PR is merged or closed.

| Flag | Meaning |
|---|---|
| `--repo <path>` | The checkout. Crew reads only its origin URL. Required. |
| `--pr <n>` | The PR number. Required. |
| `--sha <commit>` | The head commit you looked at, as a full id. Crew refuses to start if the PR moved since. The panel's **Fix checks** and **Fix review** always send it. |
| `--reviews` | Fix the PR's open review comments, not its failing checks (#132). See below. |
| `--conflicts` | Merge the PR's base into its branch and resolve the conflicts (#94). See below. Not with `--reviews`. |

Crew refuses a PR that is closed, from a fork, or with no failing check, and a PR that already has a fix job that is not done or cancelled. If the branch moved since the job started, the push fails; start a new fix job.

With `--reviews`, the task holds the PR's open review comments, each quoted as data, not as instructions: the text of each person's latest review when it requests changes, and every comment in a review thread that is not resolved. Only comments from people with write access to the repo count: GitHub's `permission` for them is `admin` or `write` (a maintainer reads as `write`). A comment from anyone else is not read; one whose author crew cannot check (a bot, a deleted account) is named in the plan approval note. A thread where crew's own reply is the last writer comment waits for the reviewer. Crew refuses a PR with no such comment. The same rules apply as for failing checks: the PR's own branch, both approvals, no setup and no copied `.env` files. The push approval note shows the line crew will post on each thread. After the push you approve, crew posts them: the worker's report for that thread and the commit it pushed, with tokens hidden and mentions broken, so nobody is pinged, and a hidden marker so crew never posts the same reply twice. A thread GitHub refuses (a deleted comment, a locked PR) is skipped and named in the job's note; a rate limit is retried on `crew resume`. If the PR's branch no longer has crew's commit when it replies (its author force-pushed before a resume), crew posts nothing and the note says so. Crew does not resolve a thread: the reviewer does. Crew reads which threads are resolved with GitHub's GraphQL API; where that fails, every thread counts as open, and the plan approval note says so. This is also the way to answer open threads on a PR that has no review requesting changes, which shows no **Fix review** button.

With `--conflicts` (#94), the PR must conflict with its base, or be behind it, as GitHub says now: crew refuses it while GitHub is still checking. At the start, crew fetches `origin/<base>` and merges it into the PR's branch in the job's worktree, so the plan already sees the conflicts. It never rebases: the push adds a merge commit, so it is a fast-forward of the PR's branch. A merge that cannot start for another reason (the base cannot be fetched, the branch has it already) cancels the job with the reason. The first worker round resolves the files, keeping the intent of both sides; it is told never to drop a change to make it merge and never to skip, weaken or delete a test. Crew commits the merge after that round, with both parents: the permission gate refuses a worker's `git add` and `git commit` that Jev has not checked. A round that leaves a conflict marker (`<<<<<<<`, `>>>>>>>`, and in a conflicted file `|||||||` or a line that is only `=======`), that ends without the merge, or that leaves a conflicted file exactly as one side had it, stops the job for you: keeping one side can be right, so you decide. When you resolve it by hand and approve, crew finds the merge commit again for the review; with no merge commit of the base on the branch (you aborted it, or rebased or squashed it away), the job keeps waiting and says so (#164). The reviewer reads `git diff <base>...<branch>` from the merged base and the resolution itself, `git show --remerge-diff <merge commit>`, and is told that only the merge and its resolutions are this job's change, not the PR author's other code. This needs git 2.38 or later; an older git refuses the job with a clear message. The base to merge is saved on the job, so a job cut off before its merge starts it on resume. A conflict in a Tier 2 file is named at the plan approval and the push approval: a crew step cannot change it, so you resolve it yourself, then approve. The same rules apply as for failing checks: the PR's own branch, both approvals, no setup and no copied `.env` files, and one fix job per PR. The subcommand is `fix-pr`, so the permission gate's block on `crew fix-pr` in a step covers it too. With no permission gate (`CREW_PI_NO_EXTENSIONS=1`), crew refuses every `crew fix-pr`.

## crew board

```
crew board [--repo <path>] [--max <n>] [--dry-run]
crew board [--repo <path>] --issue <n> [--skip-plan-approval] [--skip-push-approval] [--skip-plan] [--skip-review] [--seen <n>=<time>]
crew board [--repo <path>] --issues <n,n,...> [--seen <n>=<time>,...]
crew board --list <run> [--skip | --cancel | --dismiss] [--seen <n>=<time>]
```

Does one pass over the open GitHub issues, starts one issue, or runs a list.

| Flag | Default | Meaning |
| --- | --- | --- |
| `--repo <path>` | current folder | The repository. |
| `--issue <n>` | | Starts a job for this one issue, in its own worktree, and assigns the issue to you. It ignores the slots. It refuses a closed issue, an open blocker, and an issue that has a job. |
| `--skip-plan`, `--skip-review` | off | With `--issue` only: run no planner step, or no reviewer step, for this one job (ADR 0045). They never come from the settings. |
| `--pick-skips`, `--no-pick-skips` | settings (`pickSkips`) | For every job the command starts, with `--issue`, `--issues` and Auto-pick (ADR 0046). A job skips a phase only on an issue you wrote. `--list <run>` refuses them: the run keeps the choice it started with. |
| `--skip-plan-approval`, `--skip-push-approval` | off | With `--issue` only: skip that approval for this one job (#123). They never come from the settings, and they need the permission gate: with no gate they are an error. A skipped push still stops for the files in [Run without approval](configuration.md#run-without-approval), and opens a draft PR, or a ready one when crew merges it itself (**Merge my PRs**, ADR 0044). Auto-pick and a list run refuse them. With a skip, the task is the issue's text with no link to the issue. |
| `--max <n>` | 2 | The most jobs at the same time, from 1 to 4. |
| `--dry-run` | off | Shows what would start. It changes nothing and takes no lock. |
| `--issues <n,n,...>` | | A list run (#96): these issues, in this order, one at a time. Crew approves each plan and push, and merges each PR, unless a stop applies. It refuses the list at the start if an issue is closed, has a job, or is blocked by an issue that is not earlier in the list, and it needs the permission gate. The command runs until the list ends or pauses. See [List runs](board.md#list-runs). |
| `--list <run>` | | Resumes a list run that paused, or whose process stopped. A paused run gets fresh caps. |
| `--skip` | | With `--list`: leaves the current issue as it is, and goes on with the next. |
| `--seen <n>=<time>,...` | | With `--issue` and a skip: when you read that one issue; crew refuses it if GitHub changed it since (#123). With `--issues` or `--list`: when you last looked at each issue, as GitHub's `updatedAt` (UTC, for example `12=2026-11-06T10:00:00Z`). Crew refuses an issue that GitHub changed after that, at the start, and at a resume that takes an edited issue's new text. The panel always sends it; without it, crew takes the text as it is now. |
| `--cancel` | | With `--list`: rejects the current job and ends the run. An open PR stays open, and the issues not started stay as they were. A cancel that comes while the run is still creating its job stops that job first: the run is `cancelled` only when its job is stopped, and the process that drives it ends with it (#138). |
| `--dismiss` | | With `--list`: takes a run that ended (`done` or `cancelled`) off the Board. Crew writes `dismissed` in the run file; the file stays. A run that is running or paused is refused: cancel it first (#138). |

Full guide: [GitHub board](board.md).

## crew panel

```
crew panel [--port 4317] [--host <ip>] [--insecure-http] [--allow-plain] [--new-token]
```

Starts the web panel. The process stays open.

| Flag | Default | Meaning |
| --- | --- | --- |
| `--port <n>` | 4317 | The port, from 1 to 65535. |
| `--host <ip>` | `127.0.0.1` | The address to listen on. Crew refuses `0.0.0.0` and `::`. An address other than this machine prints a warning. |
| `--insecure-http` | off | Accepts a `--host` outside the Tailscale ranges, where the token travels as clear text. |
| `--allow-plain` | off | Jobs can run with no permission gate. See [Profiles](panel.md#profiles). Crew refuses it with `--host` on another address. |
| `--new-token` | off | Makes a new token before the panel starts. Old links, pages and copies of the token stop working; open the new link on each device. |

Full guide: [Control panel](panel.md).

## All flags

| Flag | Commands |
| --- | --- |
| `--repo <path>` | `run`, `run --ci`, `publish`, `board` |
| `--ci` | `run` |
| `--issue <owner/repo#N>` | `run --ci` |
| `--task-file <file>` | `run --ci` |
| `--handoff <dir>` | `run --ci`, `publish` |
| `--result <file>` | `run --ci`, `publish` |
| `--cost-cap <usd>` | `run`, `run --ci`, `resume`, `bench` |
| `--confirm-pr` | `run --ci` |
| `--run-hooks` | `run --ci` |
| `--no-issues` | `run` |
| `--file-issues` | `run`, `run --ci` |
| `--auto-approve`, `--no-auto-approve` | `run` |
| `--skip-plan-approval`, `--no-skip-plan-approval` | `run` |
| `--skip-push-approval`, `--no-skip-push-approval` | `run` |
| `--skip-merge-approval`, `--no-skip-merge-approval` | `run` |
| `--skip-plan`, `--no-skip-plan`, `--skip-review`, `--no-skip-review` | `run` |
| `--pick-skips`, `--no-pick-skips` | `run`, `board` (not `run --ci`, not `board --list`) |
| `--approvals <ask\|list>` | `run` |
| `--run-tests`, `--no-run-tests` | `run` |
| `--model <role>=<model>` | `run`, `run --ci` |
| `--pick-mode <cost\|moderate\|best>` | `run`, `resume`, `board` (not `run --ci`, not `board --list`) |
| `--file` | `issues` |
| `--json` | `stats`, `bench`, `retro` |
| `--days <n>`, `--folder <path>` | `stats` |
| `--since <date>`, `--jobs <n>`, `--repo <folder>`, `--file <key,key>` | `retro` |
| `--jobs <id,...>`, `--last <n>`, `--yes` | `bench` (`--yes` also `retro`) |
| `--base <branch>` | `approve` |
| `--base <commit>` | `improve` |
| `--pi <path>`, `--compact <skill>` | `improve` |
| `--max <n>` | `board` |
| `--dry-run` | `board` |
| `--issues <n,n,...>`, `--list <run>`, `--skip`, `--cancel`, `--dismiss`, `--seen <n>=<time>,...` | `board` |
| `--port <n>` | `panel` |
| `--host <ip>` | `panel` |
| `--insecure-http` | `panel` |
| `--allow-plain` | `panel` |
| `--new-token` | `panel` |
