# Control panel

The panel is a web page for your phone and your computer. You can install it with "Add to Home Screen". It starts, approves and watches jobs. It uses no framework and no new dependencies.

```
crew panel                      # http://127.0.0.1:4317, this machine only
crew panel --host 100.x.y.z     # reachable from your phone
```

## How it works

```
  browser
     |  HTTP + token
     v
  panel server (src/panel/server.ts)
     |                         |
     | read side               | write side
     v                         v
  ~/.crew/jobs, improve,    node src/cli.ts <command>
  worktrees, board locks    a separate process for each action,
  (it never writes there)   no shell, fixed list of commands
                               |
                               v
                            ~/.crew/panel/runs/<run>.log
```

- The panel can do nothing that the CLI cannot do.
- Jobs keep running if the panel stops.
- The page updates live. A file change in `jobs`, `improve` or `panel/runs` sends an event to the page. A slow poll (30 seconds) is the fallback.

## Sign in

The panel prints a link once at each start:

```
http://127.0.0.1:4317/#token=<token>
```

Open it once on each device. The token is in the `#` part, so the browser does not send it to the server. The page keeps it in `localStorage` and removes it from the address.

Without the link, the page asks you to paste the token. The token is in `~/.crew/panel/token`, mode 0600. To make a new one, for example after a token leaked, stop the panel and start it with `crew panel --new-token`. A panel that is running keeps the token it started with. A wrong token shows: `Token missing or wrong. Open the link printed by crew panel.`

## Phone setup

1. Install Tailscale on the computer and on the phone.
2. Run `crew panel --host <your Tailscale IP>`.
3. Open the printed link on the phone.
4. Use "Add to Home Screen".

> **Warning.** The panel speaks plain HTTP. `--host` takes a Tailscale address with no other flag, because Tailscale encrypts the traffic. Any other address needs `--insecure-http`, because the token then travels as clear text. Crew refuses `0.0.0.0` and `::`. Anyone with the token can approve jobs and start pushes.

## Screen layout

The three buttons at the right of the header set the theme: light, dark, or the same as the device. This device remembers your choice, and the handbook uses it too.

```
  +--------------------------------+
  | crew  Docs                     |   header: handbook link
  +--------------------------------+
  | banner (warnings)              |
  |                                |
  |  the current tab               |
  |                                |
  +--------------------------------+
  | Jobs Board Logs Settings More  |   five sections
  +--------------------------------+
```

The navigation has five items. **More** holds **Improve**, **System** and **Docs**, and it is marked while you are on Improve or System.

The layout changes with the width of the window:

| Width | Sections | Jobs tab |
| --- | --- | --- |
| Less than 768 px | Tab bar at the bottom | The inbox or one job. **+ New job** floats above the tab bar. |
| 768 px to 959 px | Tab bar at the bottom | The inbox and the job, side by side. The inbox scrolls by itself. **+ New job** is next to the filters. |
| 960 px or more | Rail at the left | The inbox and the job, side by side. |

On a wide screen with no job chosen, the right pane opens the first job in **Needs you**. It stays there while that job exists, also when it no longer needs you, and the address does not change, so a phone turned back upright shows the inbox. A job you choose, or a link to one, always wins.

```
  +------------------------------------------------------+
  | crew  Docs                                           |
  +--------+----------------+----------------------------+
  | Jobs 3 | filters        | the job that you selected  |
  | Board  | Needs you      |   stage bar                |
  | Logs   |   cards        |   the plan or the review   |
  |Settings| Running        |   + the decision box       |
  | More   | Finished       |                            |
  +--------+----------------+----------------------------+
```

The **Jobs** tab and the page title show how many jobs wait for you. When that number changes, a screen reader says it once ("2 jobs need you."). **crew** in the header goes to the job list. On a phone on its side, the tab bar is lower, to leave room for the page.

The address names the screen: `#jobs`, `#board`, `#logs`, `#settings`, `#more`, `#improve`, `#system` or `#job/<id>`. The back button, a reload and a saved link all work.

Results and errors show in a message at the bottom. A result goes away after 6 seconds. An error stays until you tap **Dismiss**. The red `--allow-plain` banner stays on screen while you scroll.

A refresh does not disturb your work. If nothing changed, the page stays as it is. While you use a filter or a form field, only the results change.

## Profiles

Each job has one profile. It gets the profile when it starts, and keeps it for each later step.

| Profile | `CREW_PI` | Permission gate |
| --- | --- | --- |
| `crew` | Your `CREW_PI` if you set it, else `pi` | **On**, if Pi loads the northernaut-pi package |
| `crew-plain` | `pi` with `--no-extensions` | **Off**. Pi loads no package and no extension. The job shows a red "no gate" chip. |

On Windows, the names end in `.cmd`.

`crew-plain` is off by default. Start the panel with `--allow-plain` to turn it on. Then New job shows **Skip permissions** and the page shows a red banner.

Crew refuses `crew-plain` in these cases:

- With `--host` on an address other than this machine. Crew checks only the address that it listens on: an ssh tunnel or `tailscale serve` can still reach the panel, and the token then still works.
- For the board, and for a GitHub issue. Other people write that text.
- For an action that starts agents on a `crew-plain` job, when the panel runs without `--allow-plain`. You can still reject that job.
- For a step on a repo whose `.crew.json` sets `sandbox`. The sandbox needs the `sandbox-bash` extension, so bash would run on the host. The job fails at its first step.

`--no-extensions` also removes Pi's MCP extension, so `crew-plain` steps have no Arc tools.

An action cannot change the profile of a job. A job that the panel did not start counts as `crew`.

With `CREW_ENGINE=durable`, crew does not use `CREW_PI` and starts no `pi` command, so `crew-plain` does not turn off the gate of `DurableEngine`.

The page always calls the `crew` profile gated, but only Pi knows what it loads. The [System tab](#system-tab) checks this.

## Jobs tab

The Jobs tab is an inbox. It answers three questions at a glance: does anything need you, what runs, and did anything go wrong.

| Group | Shows | Starts |
| --- | --- | --- |
| **Needs you (N)** | One card per job that waits for a person: the task, the folder, why it waits in one line, the stage bar, and its action as a button. "Nothing needs you." when it is empty. | Open |
| Summary row | **crew answered N things for you since HH:MM UTC · Show** (see below). | Folded |
| **Waits for the summary** | Push approvals held for the next summary. | Folded |
| **Running** | One compact row per running job, with its stage bar. | Open |
| **Finished today**, **Finished earlier** | Compact rows. | Folded |

The button on a card depends on the job:

| Job | Button |
| --- | --- |
| `awaiting_plan_approval` | **Approve plan** |
| `needs_human`, parked on a command that can be granted | **Grant for this repo** |
| `awaiting_push_approval` | **Approve push** (into the job's own base branch; to choose another, open the job) |
| any other | none: open the job |

The button opens the same confirm sheet as on the job page, so you read what it does before anything happens. If the job moved on since the card was drawn (another status, or other commands to grant), the page says **This job changed. Check it first.** and redraws the inbox instead. **Reject**, **Delete** and the other buttons are only on the job page. A tap anywhere else on a card opens the job; with a keyboard, the title is the link. A folded group remembers your choice until the page reloads.

Every job has a **stage bar**: Plan, Work, Review, Push. The stages before the job's stage are done (solid), and its own stage is marked: half filled while it runs, dashed when it needs you, striped when it stopped (failed, over budget, cancelled). The name of that stage is bold, and a screen reader hears each stage's state in words.

| Status | Stage | Mark |
| --- | --- | --- |
| `planning` | Plan | runs |
| `awaiting_plan_approval` | Plan | needs you |
| `reproducing`, `working` | Work | runs |
| `reviewing` | Review | runs |
| `awaiting_push_approval`, `ready` | Push | needs you |
| `pushing` | Push | runs |
| `needs_human` | the stage of the step that stopped (parked: of the role that asked) | needs you |
| `failed`, `over_budget`, `cancelled` | the stage of the last step | stopped |
| `done` | all four done | |

A running job that nothing drives ([stuck](#stuck-jobs)) is marked as needing you.

A failed job's card and job page say the error: the job's note, else the error of its newest step that has one (#228).

**New job** is a button above the list. It does not float, so it never covers a card's buttons.

When a System check fails, a red line above the list names the failed checks (up to three; with more, the first two and "and N more") and has **Open System** (#228). The page reads the checks from `GET /api/health` at most every five minutes, and does not wait for them: the line shows when the answer comes. Warnings do not show here, only on System. When the checks cannot be read, a muted line says so, with **Open System**. A broken `archived.json` (below) shows here as the failed check **Cleared jobs list**.

### Clear finished

Finished jobs (done, cancelled, proposal, hand-off ready: nothing left for a person) and failed or over-budget jobs stay in the list until you clear them (#228). A job that waits on your decision (a plan, a review, a parked command) is never cleared.

| Where | Button | Clears |
| --- | --- | --- |
| **By folder** | **Clear finished (N)** in each folder's heading | That folder's finished, failed and over-budget jobs |
| **By status** | **Clear finished (N)** under the list | Those jobs in the list (only the folder you picked, if you picked one) |

The button opens a confirm sheet. Nothing is deleted: the panel keeps a list of the hidden job ids in `<CREW_HOME>/panel/archived.json`, and never moves or changes a job file. `crew status`, Logs, `crew stats` and `crew bench` still see every job. **Show archived (N)** under the list shows them again, with an **Archived** chip; **Put all back** ends the archive. The sheet names the failed and over-budget jobs apart: they are hidden, not resumed or rejected, and they leave **Needs you** and the waiting count; **Show archived** lists them with the finished jobs. Ids of jobs deleted since leave the list at its next change. If `archived.json` is not a list of job ids, no job is hidden, every page still loads, and System and the Jobs line show the failed check **Cleared jobs list**: remove the file, or tap **Put all back**.

The search box, the status filter, **By status** or **By folder**, and the folder pills sit above the inbox from 768 px. On a phone they wait behind the **Filter** button at the right of the first heading, so only the setup-check line (when a check fails) and **+ New job** come above **Needs you**; the button shows how many filters are on. **By folder** gives each folder a section, with jobs that wait for you first. This device remembers your choice. A Board job runs in a worktree, but its card shows the checkout it came from, and the job page shows both.

With `summaryMinutes` above 0 (default 60), the row after **Needs you** says how many things crew answered for you in the newest summary that is due. **Show** folds it out: the push approvals, finished jobs, filed issues, judge's grants and automatic answers of that window, each linked to its job, and when the next summary is due (#182). With no summary due yet, the row says when the next one is. The waiting count on the tab and in the page title leaves out a push approval until its summary is due. Every other stop counts at once. Crew has no other channel to tell you: no mail or chat.

### Status chips

| Status | Chip |
| --- | --- |
| `awaiting_plan_approval` | Plan ready |
| `awaiting_push_approval` | Review ready |
| `needs_human` | Needs you |
| `failed` | Failed |
| `over_budget` | Over budget |
| `cancelled` | Cancelled |
| `done` | Done |
| `ready` | Hand-off ready |
| `proposal` | Proposal |
| others | The status in words |

### Job page

The job page shows the stage bar, the task, what happened and what to do (for a failed or needs-you job: a provider error, commands the permission gate blocked, failing tests; for a parked job, the exact commands the gate could not check, each in a code block of its own with the gate's reason under it (#228), with every character shown (a backslash as `\\`, newline, tab and carriage return as `\n`, `\t` and `\r`, anything else outside printable ASCII as `\u{hex}`), the ones that cannot be granted marked with why, and what Approve and Reject do with them; and the #69 warning when every unchecked command will park the job), next step, the issue and whether crew assigned it to you, repo, branch, id, note, PR link, cost bar, discovered issues, **Answered without you** (your earlier answers crew used, the judge's calls, automatic answers and whether they worked, and the judge's checkpoints with their commands, #208), proposal and all steps, newest first. A step also shows its model, cost, time and the number of blocked commands. Tap a step to show or hide its output. The newest step, and each step that did not finish, starts open.

The buttons (the decision box) sit next to what they decide on: after the plan for a plan approval, after the review for a push approval, and after the commands for a parked job. On a phone (below 640 px) the box sits in the page under that text, so it never covers it (#228); from 640 px it stays at the bottom of the screen while you scroll, and on a wide screen beside the plan or the review. That step's entry under Steps is one line, **Shown above, next to the buttons**, which takes you there. For any other job they are at the end of the page.

### Buttons

| Job state | Buttons |
| --- | --- |
| `awaiting_plan_approval` | Approve, Reject, Change cost cap |
| `needs_human` | Approve, Reject, Change cost cap |
| `needs_human`, parked on refused commands | Approve (the sheet says **Allow**, lists the commands, says what else the gate allows, and asks **This repo from now on** (the default: later jobs in this folder may run them, #180) or **Only this job**; it sends a hash of what it showed, so crew refuses if they changed; with only commands that cannot be granted it says **Go on**, runs no extra step, and has a text box for what you did or found, which the next step reads), Reject (the sheet says **Deny**: the job is not cancelled; it sends the hash too, so crew refuses if the job moved on) |
| `awaiting_push_approval` | Accept and create PR, Reject, Change cost cap |
| `failed` | Reject, Resume |
| `over_budget`, can continue | Reject, Resume (asks for a cap) |
| `over_budget`, cannot continue | Reject |
| Running, a crew process holds the job | Change cost cap |
| Running, no live panel run, has steps ("Stuck?") | Reject, Resume |
| Running, no live panel run, no steps ("Stuck?") | Reject |
| `proposal`, a board job | Accept proposal (the sheet says it posts the proposal on the issue under your name), Reject |
| `done`, `cancelled`, `proposal` with no issue, `ready` | none |

Any state that is not running also shows **File issues (N)** when reported issues are not filed yet.

The main action is first, and on a phone it has its own row. Each button opens a confirm sheet that says what will happen. Esc or a tap outside the sheet closes it. Reject asks for an optional reason. After you confirm, a sheet shows the live output of the command.

Each confirm sheet starts the same CLI command that you could type:

| Button | Command |
| --- | --- |
| Approve | `crew approve <job>` |
| Accept and create PR | `crew approve <job> --base <branch>` |
| Reject | `crew reject <job> ["reason"]` |
| Resume | `crew resume <job>` |
| Resume, over budget | `crew resume <job> --cost-cap <usd>` |
| Change cost cap | `crew resume <job> --cost-cap <usd>` |
| File issues (N) | `crew issues <job> --file` |

### Accept and create PR

A job in `awaiting_push_approval` shows the branches on origin, `main` first.

1. Choose the branch that the PR goes into.
2. Tap **Accept and create PR**, and confirm.
3. Wait for the output. Crew then opens the PR.

The push output stays available from the job page while the push runs. The same command is on screen, to copy for a terminal.

If the branch list cannot be read or is empty, the button stays and uses `main`, or the branch saved on the job. Crew checks that branch on origin and stops without a push if it is missing.

> A job branch always starts from `main`. A PR into another branch can also show commits that crew did not review, or conflicts. The confirm sheet warns you.

A CI job that waits at **Ask me before the PR** shows the same button. It pushes with plain `git push` and opens a draft PR. Its branch started from the job's own base, so the warning names that branch.

### Discovered issues

This section lists the bugs and ideas that the steps reported outside their task. Each shows the kind, title, place, impact, fix and status: **Filed**, **Already exists** or **Not filed**. Items that crew could not use show as "Could not use".

**File issues (N)** files what is left. A model wrote this text, so read it first. See [Issues a job finds](issues.md).

### Over budget

**Resume** asks for a higher cap, at most $50, and the job continues where it stopped. CI jobs and older jobs cannot continue. A job that the spending cap for all jobs stopped says so: raise that cap in Settings, or wait for its next window, then Resume. See [Budget and cost cap](budget.md).

**Change cost cap** is on a local job that another crew process runs, or that waits for you; not a CI job and not during a push (#113). It asks for the new cap, at most $50, starting at the current one. A running job takes it at its next check, with no restart: the panel starts it even while a run drives the job, because crew only hands the cap to that run. For any other job, the panel keeps its busy checks: that resume would run the job. Below what the job spent, it stops as over budget at that check. See [Change the cap of a job](budget.md#change-the-cap-of-a-job).

### Stuck jobs

A job in a running status with no live panel run, and no crew process holding its lock, shows **Stuck?**.

A job that a terminal runs holds its lock (`<CREW_HOME>/jobs/<id>.lock`, kept fresh while it runs), so the panel shows it as running and offers **Reject**, which asks that process to stop the job's step first. Crew refuses to run a second copy of a job, from the panel or a terminal.

A job that stopped before its first step (a dirty checkout, for example) offers only Reject, because a resume would plan on whatever branch is checked out.

### Proposal jobs

The page shows the proposal and says what to do next. A board job (one with an issue) has **Accept proposal**: its sheet says that crew posts the proposal as a comment on the issue under your name (your gh login), with tokens and emails hidden and mentions broken, and it runs `crew approve <job> --post`; then the job is done. **Reject** drops it. Either way, Auto-pick does not start that issue again; **Start job** on its card does (#137). A job with no issue has nothing to post it on: copy the proposal by hand. A person makes the change.

### New job

Tap **+ New job** above the list. The dialog asks for the task (at most 4000 characters) and the folder, and optionally the branch to start from (origin's default branch if empty; not for CI mode). Tap **Choose folder** to open the [folder picker](#folder-picker), or type an absolute path. The field starts with the last folder you chose on this device. Each option explains itself when it is off and when it is on, and the state that applies now is in stronger text. Each one is the CLI flag of the same name.

If crew refuses the start, the dialog stays open, shows the reason and keeps what you typed. If you close the dialog, the panel keeps the task text until you reload the page.

| Option | Default | Off | On |
| --- | --- | --- | --- |
| **Run in CI mode** | off | Crew stops for your approval after the plan and before the push. | `crew run --ci`: plain `git push` and a draft PR. Your checkout changes branch, and it must have no uncommitted changes. |
| **Run without approval** | from [Settings](#settings-tab) (both on unless you turned them off, #188), hidden in CI mode | A title over two boxes. Both off: crew stops for you after the plan and before the push. | **Skip plan approval**: no person approves the plan (`--skip-plan-approval`). **Skip push approval**: no person approves an approving review (`--skip-push-approval`). The stop list still stops the job. It merges only with **Merge my PRs** on in Settings. Refused with Skip permissions. |
| **File issues automatically** | from [Settings](#settings-tab), off in CI mode | Crew only lists them. You file them with **File issues**. A local job gets `--no-issues`. | When the job stops, crew files what its steps found. A CI job gets `--file-issues`. |
| **Skip permissions (no gate)** | off | Agents run on your Pi setup. | Only with `--allow-plain`. Agents run on plain `pi` with its extensions off. Nothing checks their commands, and they have no MCP tools. A repo with a sandbox refuses it. |

**Cost cap** is an optional number, at most $50. It is `--cost-cap`.

**Agent engine** is `pi` (northernaut-pi) or `claude` ([Claude Code engine](configuration.md#claude-code-engine) for `anthropic/*` steps, Pi for the rest), starting at **Default (Settings: <engine>)**, which sends no engine, so the job gets crew's `CREW_ENGINE`, else the one in [Settings](#settings-tab), else `pi` (#195). Hidden in CI mode, and refused (`claude`) with Skip permissions. It is `--engine`.

**Models for this job** opens a row for each role: a model, and a reasoning level. A blank row uses the settings. Each filled row is `--model`.

With CI mode on, the dialog shows three more options:

| Option | Default | Off | On |
| --- | --- | --- | --- |
| **GitHub issue** | empty | Crew uses the task text. | `--issue <owner/repo#N>`, in place of the task text. |
| **Ask me before the PR** | on | Crew pushes and opens the draft PR without asking. | `--confirm-pr`: every check runs, then you accept. |
| **Run repo hooks on crew's commits** | off | Hooks do not run on these commits. | `--run-hooks`: hooks run outside the permission gate, and a step can edit a hook. |

The job keeps the Skip permissions choice: Approve and Resume run it the same way, so it covers every step. A red warning shows when CI mode, hooks, Run without approval or Skip permissions is on.

> **Warning.** With the gate off or hooks on, agents and hooks can use your full GitHub login. With `--host`, anyone on that network who has the panel token can start such a job.

## Text on the job page

The first line of a job's task is its title. The rest is in **Task details**. The task, step output, proposals, logs and issues show as Markdown. An error from a step stays plain text.

## Folder picker

New job, the Board and Settings use the same picker. It opens beside the folder you use now.

| To do this | Do this |
|---|---|
| Use a recent folder | Tap it in **Recent**. |
| Use a repo in the list | Tap its row. A repo has a **GitHub** or **Git** tag. |
| Look inside a repo | Tap **›** at the end of its row. **Use** at the bottom then takes the open folder. |
| Open another folder | Tap its row. Tap a part of the path above the list to go back up. |
| Find a folder | Type in the box. It filters **Recent** and the open folder. Enter takes the first match. |
| Go to a path | Paste it in the box (`~/` works), then press Enter. |

The up and down arrows move through the rows. Esc closes the picker.

## Board tab

The repo name at the top, with the GitHub mark, is the title of the page. Tap it to open the [folder picker](#folder-picker). The arrow beside it opens the repo on GitHub. The Board shows that repo's work in four columns, live from GitHub. The page stays the size of the screen, and each column scrolls by itself. On a phone, swipe between the columns. **Refresh** asks GitHub again. Otherwise the page keeps GitHub's answer for 30 seconds.

| Column | Holds | Action |
|---|---|---|
| To do | Open issues with no job that are not assigned to you, from the newest 100. With more open, a note says how many are not shown. An issue for someone else has an **Assigned to** chip. | **Start job**. A blocked issue shows its blocker and has no button. |
| Assigned to me | Open issues assigned to your `gh` login with no job, from the newest 100, with the same note | **Start job**. A blocked issue shows its blocker and has no button. |
| In progress | This folder's jobs that are not done or cancelled. A job whose issue is assigned to you has an **Assigned to you** chip. A parked job names how many commands it waits on, and the first one. | Tap to open the job. |
| Pull requests | All open PRs on the repo, by anyone, at most 100 | **Accept**, **Mark ready** for a draft, **Fix checks** for a PR with a failing check, **Fix review** for a PR with changes requested, and **Fix conflicts** for a PR with conflicts or a branch behind its base. |

Tap an issue to read it. Tap a PR to see each check, with a link to its log.

**Start job** starts a normal job in its own worktree, and assigns the issue to you. It stops for plan approval and push approval, whatever Settings say, unless you turn on **Skip plan approval** or **Skip push approval** in its sheet, under **For this job only** (#123). Both are off each time the sheet opens. They apply to that one job, and a skipped push opens a draft PR and still stops for protected files, as for a local job. With a switch on, the sheet shows the issue's text: it is then the whole task, with no link to the issue, and crew refuses to start if GitHub changed the issue after the Board loaded it. The sheet opens with the focus on **Cancel**. See [GitHub board](board.md). The sheet warns you if the issue is `risk:tier2`, if other jobs are active in the folder, or if someone else has the issue, but you can go on. If you reject the job, crew removes the assignment, but only if crew made it.

**Fix checks** shows on a PR that has a failing check and does not come from a fork. It starts a job on the PR's own branch at the commit on the card (it refuses if the PR moved since), with no setup command and no copied `.env` files, and with the failing checks and the end of their log as the task. The job always stops for plan approval and push approval, as **Start job** does. Crew refuses a PR whose head is the default branch. When you approve the push, crew adds its commits to the PR, and GitHub runs the checks again. The card shows **Fixing** while that job is open. If the checks fail again, tap **Fix checks** again. See [`crew fix-pr`](cli.md#crew-fix-pr).

**Fix review** shows on a PR whose reviewers requested changes (GitHub's review decision, or someone's latest review, says so), when it does not come from a fork, next to **Fix checks** when both apply. It starts the same kind of job, with the open review comments from people with write access as the task, quoted as data. Its sheet names the PR's author. After you approve the push, crew replies on each review thread with what changed, or why it did not; the reviewer resolves the thread. One fix job per PR at a time: the card shows **Fixing** while either kind is open. Open review threads on a PR with no review that requests changes get no button: use [`crew fix-pr --reviews`](cli.md#crew-fix-pr). The button does not check who asked: it can show for a change request from someone without write access, and the job then refuses with "no open review comments from people with write access".

**Fix conflicts** (#94) shows on a PR that GitHub says has conflicts with its base or is behind it (the `conflicted` flag of the Board's data; not while GitHub is still checking), when it does not come from a fork. Its sheet says what crew will do: merge the base into the PR's branch, let a worker resolve the conflicts (crew tells it to keep both sides, and stops for you when a file keeps only one side), have the reviewer read the resolution, and ask you for the plan and the push. It names the PR's author. The push adds a merge commit to the PR, and its checks run again. It is the same kind of fix job as **Fix checks**, so the card shows **Fixing** while any of them is open. See [`crew fix-pr --conflicts`](cli.md#crew-fix-pr).

**Accept** merges the PR, and deletes its branch. The button is off, and the card says why, unless every one of these is true:

- The PR is not a draft, and has no conflicts.
- GitHub says it can merge, so branch protection is satisfied.
- Every check passed, not only the required ones.
- You have permission to merge.

The sheet asks for the merge method, from those the repo allows, and warns you about a PR with no checks and a PR from a fork. Crew asks GitHub again before it merges, and merges only the commit you saw. It never overrides branch protection.

A folder with no GitHub origin shows a message. So does `gh` when it is not logged in. To read a page, crew reads only the folder's origin URL, and runs `gh` from another folder, because a repo's own config can run commands.

**Run a list** opens a sheet with the open issues that have no job. Tick them in the order crew should solve them; the sheet numbers them. **Start the list** starts a list run (#96): crew solves the first issue, merges its PR when every condition holds, then starts the next, with no other input from you. The sheet says that crew merges code that no person has read, and when it stops. Each list run has a card above the columns: its status, each issue (merged, rejected, skipped, current or left), the current job and PR, and the note. A paused run has **Resume** and **Skip**; a running run whose process is gone has **Resume** too (the panel also resumes it when it starts); **Cancel** rejects the current job and ends the run. The newest run that ended (done or cancelled) keeps its card until you tap **Dismiss** (#138). See [List runs](board.md#list-runs).

**Auto-pick** opens a sheet with the older way to start: choose the number of jobs at once (1 to 4), then tap **Dry run** or **Start**. It also shows whether a pass runs in this folder, the last board output and the worktrees. See [GitHub board](board.md).

## Logs tab

| Section | Content |
| --- | --- |
| Filters | Agent, text, job id, repo |
| Running now | Steps with status `running`, with the job's title and the elapsed time |
| Steps | Up to 300 newest steps. Tap one to show at most 4000 characters of it. A text search opens them all. Each row names its job by its title, as a link to the job, with the job id after it (#228). A deleted job shows its id. |
| Panel runs | The 15 newest panel actions. Tap one to read its output. |

## Improve tab

Open it from **More**. Choose a job that improve can learn from (done or waiting for push approval, with an approving review) and tap **Start improve**. The tab lists each run with its status, cost, arms, winners and branch. See [crew improve](improve.md).

## Settings tab

The tab changes `<CREW_HOME>/settings.json`. **Save changes** sends the two switches and the models on the screen as one change. See [settings.json](configuration.md#settingsjson).

| Control | Meaning |
| --- | --- |
| **Run without approval** | A title over **Skip plan approval** and **Skip push approval**, one switch each, both on unless you turned them off (#188). The defaults for new local jobs. On only when the panel has proof of the gate (the text under them says which), and **Save changes** writes a skip only when you changed its switch. Under them, the [stop list](configuration.md#the-stop-list) in plain words: a Tier 2 file, a file that changes how crew or your tools run, a deletion the plan does not name, a file that looks like a secret. A note under them says that Board jobs, Auto-pick, Fix checks and Fix review still ask, and that the Start job sheet of one issue has its own switches for that job. See [Run without approval](configuration.md#run-without-approval). **What still stops a job** lists the rules. |
| **Merge my PRs** | `autoMerge` (#116, #189), on by default. It shows and saves the scope of **Applies to**, as **Answer before asking me** does. On: crew opens a PR it pushed with no person ready for review, waits up to 30 minutes for its checks (the required ones; with none, every check; with no CI, crew's own test round), reads the PR again and merges it (never a PR that changes CI config), then watches the base and opens a revert PR when a check that passed before turns red after one re-run. Add the label `crew:hold` on GitHub to stop one merge. See [Auto merge](configuration.md#auto-merge). The job page's **Auto merge** section says what crew did, with the revert PR's link; a reverted job offers **Reject** only. The panel's own timer waits for the merges, so a job's run ends at done. |
| **Answer before asking me** | `autoAnswer` (#208, #179), on by default. It shows and saves the scope of **Applies to**: all folders, or that folder's own value (it shows the global one while the folder has none). **Save changes** writes it only when you changed it. On: before it stops for you, crew uses your earlier answers in the folder, asks the judge about a command the gate could not check, tries one fixed answer per stop, and denies the checks a finished worker round parked on (deny and continue, #221). Off: it stops for you as before. See [Before crew asks you](how-it-works.md#before-crew-asks-you). |
| **Summary every (minutes)** | `summaryMinutes` (#182): 0 to 1440, default 60. 0: no summary. |
| **Your earlier answers** | Under **Save changes**: per folder, each command you allowed or refused for that folder, when, and from which job, with **Remove** (crew asks again next time). An answer from a reverted job says crew does not use it. |
| **File issues automatically** | The default for new local and board jobs. |
| **File ideas right away** | `fileEnhancements` (#118). Off: ideas wait with the bugs until the job stops. On: after each step of a New job, crew files the ideas it found at once, labelled enhancement, at most 20 a job, and skips one an open issue already has. Bugs still wait. |
| **Check for duplicates first** | `triageNewJobs` (#114). Off: New job plans at once. On: a triager first reads the repo's issues and PRs; a match stops the job and names it, none makes crew open an issue for the task and assign it to you, and a doubt asks you. See [New job and its issue](issues.md#new-job-and-its-issue). |
| **Allow the repo's own scripts** | `repoScriptCommands` (#176), on by default. On: where a job has an allowed list (CI, a sandbox with no network, Run tests on this machine), the gate runs a few of the repo's `package.json` scripts without a check, exactly as typed: `build`, `lint`, `format`, `fmt`, `check`, `typecheck`, `types` and `test`, alone or before a `:` (`lint:fix`, `test:unit`), as they were at the job's start, when every command in them is a known local tool (eslint, prettier, tsc, vitest, jest, mocha, ava, `node --test`, biome, stylelint, `vite build`, `next lint`, `next build`, svelte-check, vue-tsc, ruff, black, pytest, mypy, `go test`, `go vet`, `go build`, `cargo test`, `cargo build`, `cargo clippy`, `cargo fmt`) or another such script. The job page lists them under **Repo scripts**. The filter cuts parks for builds and linters. It is not a boundary against the author of the start commit, or against a worker that edits the files these tools read (tests, configs, plugins): that is the same trust as `npm test` under #69. Off: only `product-pack.yml`'s commands and the test command. See [settings.json](configuration.md#settingsjson). |
| **Spending cap for all jobs** | The cap in dollars (blank: no cap), the window (each UTC day, each UTC month, all time), and the spend now in that window. **Save changes** saves it; it is for all folders, also when **Applies to** names one. A number the browser cannot read is an error, never a removed cap. See [The spending cap for all jobs](budget.md#the-spending-cap-for-all-jobs). |
| **Agent engine** | `engine` (#195): **northernaut-pi (default)** (`pi`) or **Claude Code (anthropic/\* steps)** (`claude`). The default for new local and board jobs; a job keeps the engine it started with. Saving `pi` removes the key from `settings.json`. See [Claude Code engine](configuration.md#claude-code-engine). |
| **When a plan touches Tier 2** | Ask me (stop for you), Proposal only (end the job with the plan, no code), or Skip on Auto-pick (also leave `risk:tier2` issues to people). Under the menu, each choice has a short text: what the job does, and what happens to the issue on the Board. A line says what Tier 2 is, and **More about Tier 2** opens [When a plan touches Tier 2](configuration.md#when-a-plan-touches-tier-2) in the docs. |
| **Applies to** | **All folders**, or one folder. **Choose folder** adds a folder that has no jobs yet. |
| A row for each role | What the role does, a model and a reasoning level, and under them an optional **Fallback model** and **Fallback reasoning** for when the model cannot run (#117). A fallback needs a model in the same row. See [Fallback models](configuration.md#fallback-models). The list of models comes from `pi --list-models`, and you can type another name. A blank row inherits what it shows. **Use** fills the row with a suggestion. You still tap **Save changes**. The suggestions are a judgement from the role's job and its price, not measured results. |

A folder with no filled rows has no override. A save with an invalid model name, or a fallback equal to its own model, is refused with the reason. The tab sets the coach too, which runs in `crew improve`.

### Files that need a person

This section (the Risk map: Tier 2 paths) is under **Save changes**, and it has its own scope and its own button. **Save paths** sends only the paths, so a save of the models never clears them, and a save of the paths never changes the models. See [Tier 2 paths in the settings](configuration.md#tier-2-paths-in-the-settings).

| Part | Meaning |
| --- | --- |
| The three tiers | A short block: Tier 0, Tier 1 and Tier 2, with one example each. Only Tier 2 is set here, because crew acts on no other tier. |
| **Applies to** | **All folders** or **This folder**, one choice. **This folder** shows a folder list and **Choose folder**; with no folder yet, it opens the picker. A line says that the lists add up: a folder uses its `risk-map.yml` (or the built-in list, when it has none), the paths for all folders and its own paths together. Your paths never remove a path (#153). |
| **Paths that apply** | Every glob that crew's checks use for the scope. Each has a label for its source: **Always**, **risk-map.yml**, **This folder**, **All folders** or **Built-in**, and a built-in one has its reason (secrets, dependencies, database migrations ...). A legend under the list says what each label means. |
| The gate note | Right under the list: the permission gate uses your paths too. Crew gives them to the gate for each step (`CREW_TIER2_GLOBS`, #145), so the gate refuses a worker step's edit of such a file. It needs northernaut-pi ab2a368 or later; an older gate uses only the repo's `risk-map.yml`. |
| **The built-in list** | Always open, next to the paths that apply, each path with its reason. It says if the list is in use for the scope: in every folder with no `risk-map.yml`. A note above it says what **Remove** does. |
| **Remove**, **Put back** (#143) | Each built-in row but the Always ones has **Remove**. It opens a sheet: "A job can then change these files with no person approving. Only in folders with no risk-map.yml.", plus the extra risk of `.github/**`, `.env*` and `.npmrc`, with the focus on **Cancel**; **Remove** there saves at once (`tier2Exclude` of the scope). The row then shows **Removed** and **Put back**, which saves at once with no sheet. If a folder's own list held only half a pair, **Put back** for all folders also takes that half out of the folder's list, and the notice names the folder. One save runs at a time: a click on **Remove** or **Put back** during a save shows "A save is still running; try again in a moment". `.env*` with `**/.env*`, and `package.json` with `**/package.json`, are one row: the `**/` entry also matches the root file, so one alone frees nothing there. An Always row has no button and says why: the gate keeps it for every job. In a folder's scope, an entry removed for all folders shows **Removed for all folders**, with no button: put it back under **All folders**. See [Removing a built-in path](configuration.md#removing-a-built-in-path). |
| **Your paths** | One row per path, each with **Remove**. **Add a path** takes a path, with examples under it; **Add path** or Enter adds the row. Crew checks each path as you type, with the rule a save uses (`POST /api/globs`), and shows the reason under its row. **Save paths** waits until no row is refused, and replaces the list of the scope; no rows clear it. If the check cannot run (offline), **Save paths** sends the paths, and the server's own check answers. |

With no `risk-map.yml`, the paths you save add to the built-in list, and a path you add puts a removed entry back. Not built yet: a folder picker that suggests real files of the repo, and a count of the files a path matches.

A job that skips an approval shows a chip on its page: **no approvals** when it skips both, **plan not approved** or **push not approved** when it skips one.

## System tab

Open it from **More**. It shows names and yes or no, never a secret value. Results are cached for 30 seconds. Failed checks come first, then warnings, then the rest (#228). The only button is **Run benchmark** (below).

| Check | Good when | Otherwise |
| --- | --- | --- |
| Pi | `pi --version` works | fail |
| Permission gate | The northernaut-pi package is in Pi's `settings.json`, and the gate rules crew loads (`CREW_PI_REPO`, else that package, else `~/dev/northernaut-pi`) are northernaut-pi ab2a368 or later. The detail names the source and its commit, and says when another copy (a local-path package, the dev checkout) is at another commit, which crew does not use | fail, or warn if `CREW_PI` is set, because crew cannot see what that command loads. warn when the gate is older than ab2a368: a crew step could then read crew's state by a relative path, grants are ignored, and the settings' Tier 2 paths stop only crew's own checks. Crew finds the gate's `extensions/lib/gate-rules.ts` in a local package path, in the folder where Pi installs a git package (`<Pi's folder>/git/<host>/<owner>/northernaut-pi`), or else in `CREW_PI_REPO`, and checks it as the durable engine does. When it finds none (an npm package, say), the row stays ok and says crew could not check the version. The check never stops a step. |
| Answers before you | The gate rules Pi runs (`CREW_PI_REPO`, else Pi's installed package, else `~/dev/northernaut-pi`) load and are northernaut-pi 59840fb or later (#221) | warn, in plain words: "your northernaut-pi is older than crew needs; crew asks you for every command it cannot check; update it with `pi update` ..." (`crew status` prints the same line) |
| MCP servers | `mcp.json` names a server with `arc` | warn |
| GitHub CLI | `gh auth status` works | fail |
| Claude Code | Shown with `CREW_ENGINE=claude`, `engine: "claude"` or `claude.skills` in `settings.json`, or when `claude --version` (`CREW_CLAUDE`) works (#172, #195) | fail |
| Claude Code login | `<CREW_HOME>/claude` has `.credentials.json`, checked by its existence only, never read | fail, with how to log in there; warn on macOS, where the Keychain holds it |
| Claude Code gate rules | The gate rules crew loads (`CREW_PI_REPO`, else the package Pi runs, else `~/dev/northernaut-pi`), northernaut-pi ab2a368 or later: Claude Code steps copy them. It names the source and its commit, and each other copy whose commit differs | fail when missing, warn when older |
| Claude Code skills | Shown with the other Claude Code rows (#195). `crew-roles`, and your allowlisted `claude.skills` by name, after the same checks a step makes: the `claude.pluginDirs` and `claude.skillDirs` folders, and a copy of each skill (deleted after) | fail, with the reason, when a step would refuse to start |
| Claude Code Jev | Shown with the other Claude Code rows (#205). "Jev: from TYPESAFE_API_KEY", or "Jev: from Pi's login" when `pi auth check --provider typesafe --json --no-refresh` says `ready` (never with `--credentials`; its output is not shown) | warn: "Jev: not available (steps park on unchecked commands)" |
| Provider logins | Pi has a login for each provider of the models jobs run with (each role's model and fallback after the global models in `settings.json`, and after each folder's; a default every role replaces is not asked), by `pi auth check --provider <p> --json --no-refresh` saying `ready` (#212; never with `--credentials`; `--no-refresh`: Pi only reads its auth file, with no lock, write or token refresh). Names and ready only; Pi's output is not shown. With the Claude Code engine, `anthropic` is left out: the Claude Code login row covers it | warn: "not ready in Pi: <providers>", with how to log in |
| Jev key | "from TYPESAFE_API_KEY", or "from Pi's login" by the same `pi auth check` (#207). Crew never reads Pi's `auth.json` | warn: "missing" |
| `CREW_*` variables | Shows the names only. ok unless a variable crew gives a step (`CREW_ROLE`, `CREW_ALLOWED_COMMANDS`, ...) is set, even empty | warn: crew would take the panel for a crew step and refuse every action for you; start `crew panel` from a shell without it |
| Board lock | Free, or held for at most 1 hour | warn |
| Worktrees | Each belongs to a job | warn |

The tab also shows the northernaut-pi branch, the `improve/*` branches that wait for review, the skills, and the 20 newest Pi sessions (names only).

**Outcomes** (#177) shows how often crew needed you in the last 30 days, and how its jobs ended: person touches by cause (your approve, reject or resume of a job that waited for you), the done jobs with none, the park rate, rounds per job, the jobs that stopped at the round limit, automatic answers and judge grants that worked or failed, PRs pushed, merged by crew and reverted, and the cost per merged PR. One table for all folders, then one per folder in a section that opens with Enter or Space. A job from before crew counted touches shows as unknown, never 0. For another window or one folder: [`crew stats`](cli.md#crew-stats).

### Run benchmark

**Benchmark** on System replays your newest finished jobs (at most 5) with today's skills, prompts, models and engine, as [`crew bench`](cli.md#crew-bench) does (#178, #228). **Run benchmark** first reads what `crew bench` would replay (`GET /api/bench`) and opens a sheet:

| Sheet shows | From |
| --- | --- |
| The jobs, by id | `crew bench`'s own choice: finished, approved local jobs with a plan and a start commit |
| **Estimate** | What those jobs cost when they ran |
| **Cap** | The bench's cap ($5): the run stops there |
| A red line | The estimate is above the cap |
| A warning | Jobs whose tests run on this machine, outside the permission gate |
| The command | `crew bench --jobs <ids> --yes` |

Nothing is spent until you tap **Run benchmark** in the sheet. Then the panel runs exactly the jobs the sheet showed, and the sheet follows the output. One bench runs at a time, and never with `crew-plain`. Crew's spending cap still applies. With no job to replay, the sheet says **Nothing to replay yet**.

## Docs

**Docs** under **More**, and from 768 px the **Docs** link in the header, open this handbook at `/docs`. The page needs no token, and it reads only the files in `docs/handbook/`. It has no job data.

| Width | Chapters | On this page |
| --- | --- | --- |
| Less than 960 px | Dropdown in the header | Fold-out list at the top of the chapter |
| 960 px to 1279 px | List at the left | Fold-out list at the top of the chapter |
| 1280 px or more | List at the left | Column at the right |

## Offline

A service worker keeps the page's own files (HTML, scripts, styles), never an API answer. While online, the page always asks the network first. Offline, the page loads, but it has no data and actions fail.

## Pull to refresh

On a phone, pull down from the top of the page.

## After you update crew

Restart `crew panel` after you update crew, for example after a `git pull` or new commits in this checkout.

The server keeps the code that it started with, but it reads the UI files from disk for each request. After an update, the page can therefore be newer than the server.

An older server refuses a field that it does not know, and the dialog shows the reason. Restart the panel, then start the job again.

Jobs that run continue after a restart, because each one is its own process. The panel cannot stop a running action. To stop one, end its process on the computer.

## Limits

- **One process per job.** Each job has a lock that names the crew process running it, shared by the panel and the CLI. Its holder touches it every 5 seconds; a lock older than 30 seconds (a crash, Ctrl-C) is taken over. It works on one machine only.
- **No live output of a step.** The panel shows a step when it ends.
- **The run output sheet follows a run for 15 minutes.** After that, it stops following. The run continues, and you can open it again.
- **Output files.** The panel shows only the last 200 KB of a run.
- **Old runs are removed.** When a run starts, finished runs beyond the newest 200, or older than 30 days, are deleted (#45).

For the API behind these screens, see [Panel HTTP API](panel-api.md).
