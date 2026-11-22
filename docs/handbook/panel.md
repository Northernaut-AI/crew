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
  | Threads   Board   Settings     |   three sections
  +--------------------------------+
```

The navigation has three items on every screen: **Threads** (the job list, `#jobs`), **Board** and **Settings**. On a phone it is a tab bar at the bottom; from 960 px it is a bar in the header. **Settings** also holds the tools: **Logs**, **Improve**, **System** and **Docs** (#318). A tool opens inside Settings, so its screen marks **Settings**.

The layout changes with the width of the window:

| Width | Sections | Jobs tab |
| --- | --- | --- |
| Less than 768 px | Tab bar at the bottom | The thread list, with the composer at the bottom. A thread takes the whole screen (no header and no tab bar); its back arrow returns to the list. |
| 768 px to 959 px | Tab bar at the bottom | The thread list (26 rem, at most 46%) and the thread, side by side. The list scrolls by itself. **New job** at the top of the list opens the composer in the right pane. |
| 960 px or more | A bar in the header | The same; the list is 30 rem from 1280 px. A thread's text is at most 760 px wide. |

On a wide screen with no job chosen, the right pane opens the first job in **Needs you**. It stays there while that job exists, also when it no longer needs you, and the address does not change, so a phone turned back upright shows the list. A job you choose, or a link to one, always wins. With nothing that needs you, after **New job**, or while you type a new job, the right pane is **New job** ("What should crew do?"): a thread that comes to need you then shows in the list, but does not take the pane (#318). **Start**, or a move to another screen, gives the pane back to what needs you (#319).

```
  +------------------------------------------------------------+
  | crew       Threads 3   Board   Settings          [theme]   |
  +---------------------------+--------------------------------+
  | [+ New job]               | title, folder, branch, cost (i)|
  | search, status, folder    | stage bar                      |
  | Needs you                 | Waits for you: ...       Open  |
  |   thread rows             |--------------------------------|
  | Running                   |   your task           (bubble) |
  | Done today                | crew's steps, answers, yours   |
  | Earlier (folded)          |   decision card + buttons      |
  |                           |--------------------------------|
  |                           | note with your answer      (i) |
  +---------------------------+--------------------------------+
```

(i) opens the details drawer at the right.

The **Threads** tab and the page title show how many jobs wait for you. When that number changes, a screen reader says it once ("2 jobs need you."). **crew** in the header goes to the job list. On a phone on its side, the tab bar is lower, to leave room for the page.

The address names the screen: `#jobs`, `#board`, `#settings`, `#settings/<section>`, `#logs`, `#improve`, `#system` or `#job/<id>`. An old `#tools` or `#more` link opens Settings. The back button, a reload and a saved link all work.

Results and errors show in a message at the bottom. A result goes away after 6 seconds. An error stays until you tap **Dismiss**. The red `--allow-plain` banner stays on screen while you scroll.

A refresh does not disturb your work. If nothing changed, the page stays as it is. While you use a filter or a form field, only the results change.

## Profiles

Each job has one profile. It gets the profile when it starts, and keeps it for each later step.

| Profile | `CREW_PI` | Permission gate |
| --- | --- | --- |
| `crew` | Your `CREW_PI` if you set it, else `pi` | **On**, if Pi loads the northernaut-pi package |
| `crew-plain` | `pi` with `--no-extensions` | **Off**. Pi loads no package and no extension. The job shows a red "no gate" chip. |

On Windows, the names end in `.cmd`.

`crew-plain` is off by default. Start the panel with `--allow-plain` to turn it on. Then **Job options** shows **Skip permissions** and the page shows a red banner.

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

The Jobs tab is a list of threads, as in a messaging app: each job is one conversation. It answers three questions at a glance: does anything need you, what runs, and did anything go wrong.

| Section | Shows | Starts |
| --- | --- | --- |
| **Needs you (N)** | One row per job that waits for a person. "Nothing needs you." when it is empty. | Open |
| Summary row | **crew answered N things for you since HH:MM UTC · Show** (see below). | Folded |
| **Waits for the summary** | Push approvals held for the next summary. | Folded |
| **Running** | One row per running job. | Open |
| **Done today** | Jobs that finished today. | Open |
| **Earlier** | Jobs that finished before today. | Folded |

Each row has a status dot, the title, how long ago it changed, the thread's last message as a preview ("Allow 1 command? curl -sS ...", "Worker is working · 11m 0s", "PR opened · APPROVE · $2.10"), and the folder with the **Stuck?**, **no gate** and **Archived** chips. The dot's colour is never the only signal: a screen reader hears the status after the title. A row has no button: a tap anywhere opens the thread; with a keyboard, the title is the link. A folded section remembers your choice until the page reloads.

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

A failed job's row and thread say the error: the job's note, else the error of its last step (#228).

The [composer](#composer) to start a job is at the bottom of the list. It is in the page's flow, so it never covers a row.

When a System check fails, a red line above the list names the failed checks (up to three; with more, the first two and "and N more") and has **Open System** (#228). The page reads the checks from `GET /api/health` at most every five minutes, and does not wait for them: the line shows when the answer comes. Warnings do not show here, only on System. When the checks cannot be read, a muted line says so, with **Open System**. A broken `archived.json` (below) shows here as the failed check **Cleared jobs list**.

### Clear finished

Finished jobs (done, cancelled, proposal, hand-off ready: nothing left for a person) and failed or over-budget jobs stay in the list until you clear them (#228). A job that waits on your decision (a plan, a review, a parked command) is never cleared.

| Where | Button | Clears |
| --- | --- | --- |
| **By folder** | **Clear finished (N)** in each folder's heading | That folder's finished, failed and over-budget jobs |
| **By status** | **Clear finished (N)** under the list | Those jobs in the list (only the folder you picked, if you picked one) |

The button opens a confirm sheet. Nothing is deleted: the panel keeps a list of the hidden job ids in `<CREW_HOME>/panel/archived.json`, and never moves or changes a job file. `crew status`, Logs, `crew stats` and `crew bench` still see every job. **Show archived (N)** under the list shows them again, with an **Archived** chip; **Put all back** ends the archive. The sheet names the failed and over-budget jobs apart: they are hidden, not resumed or rejected, and they leave **Needs you** and the waiting count; **Show archived** lists them with the finished jobs. Ids of jobs deleted since leave the list at its next change. If `archived.json` is not a list of job ids, no job is hidden, every page still loads, and System and the Jobs line show the failed check **Cleared jobs list**: remove the file, or tap **Put all back**.

The search box, the status filter, **By status** or **By folder**, and the folder menu sit above the thread list from 768 px. On a phone they wait behind the **Filter** button at the right of the first heading, so only the setup-check line (when a check fails) comes above **Needs you**; the button shows how many filters are on. **By folder** gives each folder a section, with jobs that wait for you first. This device remembers your choice. A Board job runs in a worktree, but its row shows the checkout it came from, and the thread's details show both.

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

### Thread

`#job/<id>` shows the job as one conversation, oldest message first. It opens at the newest message, and while you read at the bottom, a new message comes into view by itself. The thread is built in the page from the job file (`task`, `steps`, `events`, `answers`, `pendingCommands`, `prUrl`, `findings`): the server sends nothing new.

The header stays at the top: the back arrow (phone), the title, the cost ("$1.60 of $5"), folder and branch, the **Job details** button, the **no gate** and skip chips, and the stage bar. When the job waits for you, one more line in the header says **Waits for you:** and what (for example "Allow 1 command? curl -sS ..."); a tap takes you to the card. It is part of the header, so it never covers a message.

| Message | From | Shows |
| --- | --- | --- |
| Task | You (right) | The first line in bold; the rest folded under **More**. |
| Step done | crew (left) | One line: "Planner wrote a plan: 4 steps · $0.42 · 3m 0s", "Worker finished round 2", "Reviewer: APPROVE", or "Worker failed: <the error's first line>". **Show plan**, **Show review** or **Show output** folds out the step's output. |
| Step running | crew | Three dots and "Worker is working · 11m 0s". Crew has no live output of a step, so this is the time so far only. With no process: "Worker stopped: no process runs this job". |
| Answered without you | crew (grey) | What crew answered for you: your earlier answer, the judge, or an automatic answer, and whether it worked (#208). |
| Your answer | You | "Approved the plan", "Answered the commands" (an Allow or a Go on: the job file does not tell them apart), "Denied the commands", "Resumed the job", "Rejected the job", ... from the job's `events` (#177). A job saved before `events` existed shows its steps only. |
| Decision card | crew (accent) | What waits now, with its buttons: **Plan ready** (the plan), **crew wants to run N commands** (each command in its own code block with the gate's reason, every character shown: a backslash as `\\`, newline, tab and carriage return as `\n`, `\t` and `\r`, anything else outside printable ASCII as `\u{hex}`; the folder; and under **What each answer does** the full rules), **Ready for a PR** (verdict, branch, cost, the review, the branch to open the PR into), or another stop (why, and what to do). |
| Failed, over budget | crew (red edge) | Why it stopped (a provider error, blocked commands, failing tests) and what to do, with **Resume** and **Reject**. |
| Result | crew (green edge) | "PR opened · APPROVE · $1.20 · 1 discovered issue", the PR link, **Merge** (see below), and **File issues (N)** when some are not filed. A plan or review that a card shows has no **Show plan** / **Show review** fold in its step line, so it is not on the page twice. Cancelled, hand-off ready and a local proposal end the same way. |

The #69 warning (every unchecked command will park the job) shows under the header.

**Merge from the thread (#268).** A finished job with a PR shows **Merge** in its result card, beside the PR link, with a menu of the merge methods the repo allows (squash, merge, rebase). The thread reads the PR as the Board does (`GET /api/board` for the job's folder, kept 30 seconds, no new endpoint). **Merge** opens the Board's merge sheet, and the sheet's **Merge** runs the same panel `merge` action as the Board's **Accept**: crew merges only the head commit the sheet shows (`--match-head-commit`), through `crew merge`, with the token like every panel action. When it cannot merge, the button is off and the reason is text under it ("Cannot merge now. ..."), one sentence for each: GitHub could not be read; the PR is not open (merged or closed); auto merge is already waiting on it; the `crew:hold` label is on it; the head moved since the review (the reviewed and the current commit, review it again); the repo needs an approving review; a check is failing or still running, a conflict, a draft or a branch that is behind (what the Board shows as the PR's blockers). Under it, what auto merge recorded for the job ("Auto merge: crew does not merge PR #12 itself: ..." or "merged PR #14 ...", #262). When the repo needs an approving review, a first step shows a link to the PR's review page on GitHub: crew has no review path of its own, so you approve there, and **Merge** comes on once GitHub says so.

**The note field.** While the job can be rejected, a field at the bottom takes a note. The note goes only with a button: it fills the reason of **Reject** or **Deny** (at most 500 characters; the sheet says when it cut it), or the "what you did" box of **Go on**, in the confirm sheet, where you can read and change it. Text alone never approves anything, and there is no send button. Any other answer (Approve plan, Create PR, Allow once, Allow for this repo, Resume, Accept proposal) carries no note: its sheet says "Your note is not sent with this answer. It stays in the thread." A note is cleared only after it went with an answer.

When the thread moves on (a step starts or ends, a card comes), a screen reader hears the new last message once, without the time so far.

**Job details** opens a drawer at the right (the whole screen on a phone): folder, worktree, branch, job id, engine, **Sandbox** (on, with the image and network, or off and why, #186; none for a CI job or a job saved before), the model of each role, the cost bar, the job's notes, every action of the job (also **Delete** and **Change cost cap**), the CLI command to copy (`crew approve <job>` while a push waits, else `crew status <job>`), discovered issues, **Answered without you** with the judge's checkpoints, auto merge, and every step with its model, cost, time, blocked commands and raw output, newest first. Esc or the close button closes it. While it is open, the thread behind it is inert (Tab skips it); the list and the navigation stay usable on a wide screen. Its buttons are refused like a card's when the job moved on, and a refresh redraws it. Every refusal shows the gate's rule id (northernaut-pi c189c06, ADR 0008): a parked command's note ends with `rule: <id>` (for example `jev`), a step's blocked count is followed by the rules (`3 blocked (rule: jev, outbound)`), and a Tier 2 stop names `rule: tier2` for each path. An older gate sends no rule, and then nothing is shown. The System page's Outcomes card has the gate's commands by rule, with a job that has no complete gate log counted as unknown.

### Chat with crew

A read-only chat with crew (#265, ADR 0031), in two places: under the messages of a thread (about that job), and at `#chat` (about the folder the New job box has; the **Ask about this folder** link under the folder chip opens it). Type a question and tap Send. Crew reads the repo (the job's worktree, else the folder) and the job, and answers once the step ends, with no streaming: "crew is answering" shows meanwhile. It runs no command and changes nothing: the step runs as a reviewer step under the permission gate, with the reviewer's read tools (never `bash`). One chat answers at a time in the whole crew home (the panel and `crew chat` share one lock, #303); a second question is refused with "a chat is already answering". A folder chat works only for a folder crew knows: one with a job, or one in the settings' `repos`, and only its top folder of a git repo; the chat box shows the reason when crew refuses the folder, before any run starts.

- **Cost.** An answer costs a few cents (`chatBudget`, default $0.05) and counts toward the [spending cap](configuration.md#settingsjson). At the cap crew refuses the question and the page shows why. The model is `models.chat` (the reviewer's by default).
- **History.** A thread's chat is saved in the job file and is there after a reload (up to 100 messages). A folder's chat is saved in `<CREW_HOME>/chats/`, cut at 256 KB with the oldest messages dropped; their cost stays in the spending count. A job saved before this feature, a CI job and a job with no gate (`crew-plain`) have no box in the thread; the folder's chat works for every folder.
- **Do this.** A button under an answer copies its text into the New job box. Nothing starts: you check the text, the options and the approvals, and tap Start as for any job.
- **Waiting job.** While a job runs, its box is disabled: the job's file belongs to its runner. Ask again when it waits.
- **Text.** The question and the answer are shown as text, never as markup. Send is a panel action, so it needs the token like every action.

### Buttons

The card's buttons, by job state (the details drawer has these and Change cost cap and Delete):

| Job state | Buttons |
| --- | --- |
| `awaiting_plan_approval` | Approve plan, Reject |
| `needs_human` | Approve, Reject |
| `needs_human`, parked on refused commands | **Allow once** (the sheet starts on **Only this job**), **Allow for this repo…** (the sheet starts on **This repo from now on**: later jobs in this folder may run them, #180). Both open the same sheet: it says **Allow**, lists the commands, says what else the gate allows, and asks the scope; it sends a hash of what it showed, so crew refuses if they changed. With only commands that cannot be granted: **Go on without them** (the sheet says **Go on**, runs no extra step, and has a text box for what you did or found, which the next step reads). **Deny** (the job is not cancelled; it sends the hash too, so crew refuses if the job moved on) |
| `awaiting_push_approval` | Create PR, Reject |
| `failed` | Reject, Resume |
| `over_budget`, over its own cap, can continue | **Continue with a new cap** (asks for the cap), Reject |
| `over_budget`, stopped by the spending cap for all jobs, can continue | Resume, Reject |
| `over_budget`, cannot continue | Reject |
| Running, a crew process holds the job | Change cost cap |
| Running, no live panel run, has steps ("Stuck?") | Reject, Resume |
| Running, no live panel run, no steps ("Stuck?") | Reject |
| `proposal`, a board job | Accept proposal (the sheet says it posts the proposal on the issue under your name), Reject |
| `done`, `cancelled`, `proposal` with no issue, `ready` | none |

Any state that is not running also has **File issues (N)** when reported issues are not filed yet. **Change cost cap** is in the details drawer.

**Pick mode (#381).** The details drawer shows **Pick for** when the model picker picks for the job, and has **Change pick mode** while the job runs or waits. Its sheet has a **Pick for** select (Cost effective, Moderate, The best); the job takes the new mode from its next pick. A picker step's output starts with its mode line. To set the mode for all jobs: Settings, **Models**, **Let the AI pick models**, **Pick for** (for all folders; disabled in a folder scope). For one new job: **Pick for** in the composer's Options sheet (not for a CI job), the Board's Start job, Run a list and Auto-pick sheets. **Default (Settings)** sends no mode. See [Let the AI pick models](configuration.md#let-the-ai-pick-models).

The main action is filled; on a phone it has its own row, and from 768 px it is the last of the row. If the job moved on since the card was drawn (another status, or other commands to grant), the page says **This job changed. Check it first.** and redraws instead of opening a sheet. Each button opens a confirm sheet that says what will happen. Esc or a tap outside the sheet closes it. Reject asks for an optional reason. After you confirm, a sheet shows the live output of the command.

Each confirm sheet starts the same CLI command that you could type:

| Button | Command |
| --- | --- |
| Approve | `crew approve <job>` |
| Create PR | `crew approve <job> --base <branch>` |
| Allow once | `crew approve <job> --asks <hash> --once` |
| Reject | `crew reject <job> ["reason"]` |
| Resume | `crew resume <job>` |
| Resume, over budget | `crew resume <job> --cost-cap <usd>` |
| Change cost cap | `crew resume <job> --cost-cap <usd>` |
| Change pick mode | `crew resume <job> --pick-mode <mode>` |
| File issues (N) | `crew issues <job> --file` |

### Create PR

A job in `awaiting_push_approval` shows the branches on origin, `main` first, on its card.

1. Choose the branch that the PR goes into.
2. Tap **Create PR**, and confirm.
3. Wait for the output. Crew then opens the PR.

While the push runs, the thread's running line has **Open the push output**. The same command is in the details drawer, to copy for a terminal.

If the branch list cannot be read or is empty, the button stays and uses `main`, or the branch saved on the job. Crew checks that branch on origin and stops without a push if it is missing.

> A job branch always starts from `main`. A PR into another branch can also show commits that crew did not review, or conflicts. The confirm sheet warns you.

A CI job that waits at **Ask me before the PR** shows the same button. It pushes with plain `git push` and opens a draft PR. Its branch started from the job's own base, so the warning names that branch.

### Discovered issues

This section lists the bugs and ideas that the steps reported outside their task. Each shows the kind, title, place, impact, fix and status: **Filed**, **Already exists** or **Not filed**. Items that crew could not use show as "Could not use".

**File issues (N)** files what is left. A model wrote this text, so read it first. See [Issues a job finds](issues.md).

### Over budget

When a job goes over its own cap, the thread asks you: an amber card, **Cost cap reached** (for example "$5.20 of $5.00 spent · continue with a new cap?"), pinned in the header, and the job shows under **Needs you**. Nothing is cancelled: the job keeps its place and its work. **Continue with a new cap** opens the sheet for the new cap; **Reject** ends the job. The same card shows when the Claude Code engine stopped a step at its own budget (the cap that was left, ADR 0039): the job is not failed, it waits for you. That step runs again from its start after you raise the cap. A job that crew's spending cap for all jobs stopped, or a CI job, keeps its old card.

**Resume** asks for a higher cap, at most $50, and the job continues where it stopped. CI jobs and older jobs cannot continue. A job that the spending cap for all jobs stopped says so: raise that cap in Settings, or wait for its next window, then Resume. See [Budget and cost cap](budget.md).

**Change cost cap** is on a local job that another crew process runs, or that waits for you; not a CI job and not during a push (#113). It asks for the new cap, at most $50, starting at the current one. A running job takes it at its next check, with no restart: the panel starts it even while a run drives the job, because crew only hands the cap to that run. For any other job, the panel keeps its busy checks: that resume would run the job. Below what the job spent, it stops as over budget at that check. See [Change the cap of a job](budget.md#change-the-cap-of-a-job).

### Stuck jobs

A job in a running status with no live panel run, and no crew process holding its lock, shows **Stuck?**.

A job that a terminal runs holds its lock (`<CREW_HOME>/jobs/<id>.lock`, kept fresh while it runs), so the panel shows it as running and offers **Reject**, which asks that process to stop the job's step first. Crew refuses to run a second copy of a job, from the panel or a terminal.

A job that stopped before its first step (a dirty checkout, for example) offers only Reject, because a resume would plan on whatever branch is checked out.

### Proposal jobs

The page shows the proposal and says what to do next. A board job (one with an issue) has **Accept proposal**: its sheet says that crew posts the proposal as a comment on the issue under your name (your gh login), with tokens and emails hidden and mentions broken, and it runs `crew approve <job> --post`; then the job is done. **Reject** drops it. Either way, Auto-pick does not start that issue again; **Start job** on its card does (#137). A job with no issue has nothing to post it on: copy the proposal by hand. A person makes the change.

### Composer

The composer at the bottom of the thread list starts a job (the old **New job** form). Type the task (at most 4000 characters) and tap the arrow (**Start job**). The folder chip shows the folder the job runs in: the last one you chose on this device (none at first). Tap it to open the [folder picker](#folder-picker), where you can also paste a path; with no folder, the chip is red and says **Choose a folder**. **Options** opens the **Job options** sheet; with a cost cap set, the chip says it ("Options · $5 cap"). Start sends the same request as New job did, and the run's output opens as for every action.

If crew refuses the start, the reason shows under the field, and the task and the options stay as you left them. The panel keeps the task text until you reload the page. After a start, the options go back to the defaults from Settings. A red line under the field says when an option removes a safety step.

**Job options** is for this job only; its defaults come from Settings. Each option is the CLI flag of the same name.

| Option | Default | Off | On |
| --- | --- | --- | --- |
| **Cost cap** | empty: crew's default | | An optional number, at most $50 (`--cost-cap`). Crew stops and asks when the job reaches it. The **No job cap (unlimited)** box under it turns the number off and sends `unlimited` (#396). It needs a cap for all jobs together (Settings). |
| **Ask me before the work starts** | from [Settings](#settings-tab) (off unless you turned plan approval back on, #188), hidden in CI mode | Work starts as soon as the plan is written (`--skip-plan-approval`). Refused with Skip permissions. | You approve the plan first. |
| **Ask me before the PR** | from Settings, hidden in CI mode | When the review says APPROVE, crew pushes and opens a PR (`--skip-push-approval`). The stop list still stops the job. It merges only with **Merge my PRs** on in Settings. | Crew stops for you after the review, before the push. |
| **Skip the planner** | from [Settings](#settings-tab), hidden in CI mode | No planner step runs: the worker gets the task text (`--skip-plan`, ADR 0045). Not the same as the approval switches above. |
| **Skip the reviewer** | from Settings, hidden in CI mode | No reviewer step runs: the job goes to the push with no verdict; crew's tests run first only when Settings runs them (`--skip-review`). With **Ask me before the PR** off too, nobody reads the code before the PR opens, and the note under the form turns red. The job never merges itself. |
| **Let the AI decide** | from Settings, hidden in CI mode | The model picker decides whether this job skips the planner and whether it skips the reviewer (`--pick-skips`, ADR 0046). While it is on, the two switches above are off limits and send nothing. On the Start job sheet and in **Run a list** it works for an issue you wrote. The picker step shows each decision and its reason. |
| **Merge it for me** | off, hidden in CI mode, never from Settings | crew merges this job's PR with no person approving (`--skip-merge-approval`, #267), through Merge my PRs' checks; a red note says what still stops it (Tier 2, CI change, cost, `crew:hold`). Never an issue job. | You merge the PR yourself, or Merge my PRs does when you approved nothing. |
| **Engine** | see below | | |

**More options** folds out the rest:

| Option | Default | Off | On |
| --- | --- | --- | --- |
| **Start from branch** | empty: origin's default branch | | The review and the PR go against this branch. Not for CI mode (`--base`). |
| **Run in CI mode** | off | Crew stops for your approval as the switches above say. | `crew run --ci`: plain `git push` and a draft PR. Your checkout changes branch, and it must have no uncommitted changes. |
| **File issues automatically** | from [Settings](#settings-tab), off in CI mode | Crew only lists them. You file them with **File issues**. A local job gets `--no-issues`. | When the job stops, crew files what its steps found. A CI job gets `--file-issues`. |
| **Skip permissions (no gate)** | off | Agents run on your Pi setup. | Only with `--allow-plain`. Agents run on plain `pi` with its extensions off. Nothing checks their commands, and they have no MCP tools. A repo with a sandbox refuses it. |

**Engine** is `pi` (northernaut-pi) or `claude` ([Claude Code engine](configuration.md#claude-code-engine) for `anthropic/*` steps, Pi for the rest), starting at **Default (Settings: <engine>)**, which sends no engine, so the job gets crew's `CREW_ENGINE`, else the one in [Settings](#settings-tab), else `pi` (#195). Hidden in CI mode, and refused (`claude`) with Skip permissions. It is `--engine`.

**Models for this job** opens a row for each role: a model, and a reasoning level. A blank row uses the settings. Each filled row is `--model`.

With CI mode on, **More options** shows three more:

| Option | Default | Off | On |
| --- | --- | --- | --- |
| **GitHub issue** | empty | Crew uses the task text. | `--issue <owner/repo#N>`, in place of the task text. |
| **Ask me before the PR** | on | Crew pushes and opens the draft PR without asking. | `--confirm-pr`: every check runs, then you accept. |
| **Run repo hooks on crew's commits** | off | Hooks do not run on these commits. | `--run-hooks`: hooks run outside the permission gate, and a step can edit a hook. |

The job keeps the Skip permissions choice: Approve and Resume run it the same way, so it covers every step. A red warning shows (in the sheet and under the composer) when CI mode, hooks, a skipped approval or Skip permissions is on.

> **Warning.** With the gate off or hooks on, agents and hooks can use your full GitHub login. With `--host`, anyone on that network who has the panel token can start such a job.

## Text in a thread

The first line of a job's task is its title. The rest is folded under **More** in your first message. The task, step output, proposals, logs and issues show as Markdown. An error from a step stays plain text.

## Folder picker

The composer, the Board and Settings use the same picker. It opens beside the folder you use now.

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
| Pull requests | All open PRs on the repo, by anyone, at most 100. A PR assigned to you has an **Assigned to you** chip; one assigned to others has an **Assigned to** chip with their logins. | **Accept**, **Mark ready** for a draft, **Fix checks** for a PR with a failing check, **Fix review** for a PR with changes requested, and **Fix conflicts** for a PR with conflicts or a branch behind its base. |

Tap an issue to read it. Tap a PR to see each check, with a link to its log.

**Start job** starts a normal job in its own worktree, and assigns the issue to you. It stops for plan approval and push approval, unless **Skip plan approval** or **Skip push approval** is on in its sheet (for your own issue it starts as in Settings), under **For this job only** (#123). For an issue you wrote, the switches start as Settings has them (ADR 0042); for an issue by someone else, both start off. They apply to that one job, and a skipped push opens a draft PR (a ready one when crew merges it itself with **Merge my PRs**, ADR 0044) and still stops for protected files, as for a local job. With a switch on, the sheet shows the issue's text: it is then the whole task, with no link to the issue, and crew refuses to start if GitHub changed the issue after the Board loaded it. The sheet opens with the focus on **Cancel**. See [GitHub board](board.md). The sheet warns you if the issue is `risk:tier2`, if other jobs are active in the folder, or if someone else has the issue, but you can go on. If you reject the job, crew removes the assignment, but only if crew made it.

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

## Tools

The tools are in **Settings**, under its sections (#318): on a phone, the rows under **Tools** on the Settings list; on a wide screen, the links under **Tools** in the side list. A tool opens inside Settings: on a wide screen the side list stays beside it and marks it, and on a phone **← Settings** goes back to the list.

| Row | Opens |
| --- | --- |
| **Logs** | The [Logs](#logs-tab) screen (`#logs`) |
| **Improve** | The [Improve](#improve-tab) screen (`#improve`) |
| **System** | The [System](#system-tab) screen (`#system`): the health checks |
| **Docs** | This handbook (`/docs`) |

**Auto-pick** opens from the [Board](#board-tab), for the folder on screen.

## Logs tab

Open it from **Logs** in Settings.

| Section | Content |
| --- | --- |
| Filters | Agent, text, job id, repo |
| Running now | Steps with status `running`, with the job's title and the elapsed time |
| Steps | Up to 300 newest steps. Tap one to show at most 4000 characters of it. A text search opens them all. Each row names its job by its title, as a link to the job, with the job id after it (#228). A deleted job shows its id. |
| Panel runs | The 15 newest panel actions. Tap one to read its output. |

## Improve tab

Open it from **Improve** in Settings. Choose a job that improve can learn from (done or waiting for push approval, with an approving review) and tap **Start improve**. The tab lists each run with its status, cost, arms, winners and branch. See [crew improve](improve.md).

## Settings tab

The tab changes `<CREW_HOME>/settings.json`. See [settings.json](configuration.md#settingsjson).

On a phone, **Settings** (`#settings`) is a list of rows. Each row has a title and the current value, and opens a short page (`#settings/<section>`). On a wide screen (960 px or more) the sections and the tools are a list down the left, with a dot on a section not saved, and the open one is beside it; `#settings` opens the first section (#318). Each control there has at most two lines of help; **Learn more** opens the part of this handbook with the rest.

| Row | Page | Value on the row |
| --- | --- | --- |
| **Approvals and merge** | `#settings/approvals` | The engine, what crew asks you, Merge my PRs on or off, and whether Tier 2 asks you |
| **Answers before asking** | `#settings/answers` | On or off, and the summary interval |
| **Issues crew finds** | `#settings/issues` | The three issue switches |
| **Models** | `#settings/models` | How many roles have a model set |
| **Spending** | `#settings/spend` | The default cap of a job, the cap for all jobs together and the spend in its window |
| **Rules** | `#settings/rules` | Whether crew asks for everything or only for your list, and how many commands you allow |
| **House rules** | `#settings/house-rules` | Whether you set rules, and for which scope |
| **Skills and plugins** | `#settings/skills` | How many of your Claude Code skills are allowed |
| **Your earlier answers** | `#settings/earlier` | How many answers crew keeps |
| **Logs**, **Improve**, **System**, **Docs** | `#logs`, `#improve`, `#system`, `/docs` | Under **Tools**: see [Tools](#tools) |

**Save changes** is on each page that has a field it saves, in a bar at the bottom of the screen (#318). It sends every switch, menu and model of all the pages as one change, as the single page did before: a page shows only its own controls, but all of them stay on the page. A switch that you did not change is not sent. Nothing is saved without a cue (fix round 1):

| While a change is not saved | The panel |
| --- | --- |
| On the list | The row of each section with a change has **Not saved**. |
| Next to Save changes | **Also saves:** names the other sections with a change, each a link. |
| A refresh from the server, or a move to another section | The page stays as it is, so the change stays on screen. After a save, the page is drawn again from the server. Changing **Applies to** draws the page again for that folder. |
| A save fails on a field | The reason shows under Save changes, and the panel opens the field's section and puts the focus on the field. |
| You leave Settings (the tab bar, a row, Back, a typed address) | A sheet asks: **Save**, **Discard** or **Stay** (#238). Your Tier 2 files count, as any other field. Going on takes the history entry the move made, so **Back** is one press (#264). |
| You reload or close the tab | The browser asks first (`beforeunload`), while something is not saved (#264). |
| **Applies to** changes | The unsaved values of the folder you left (the engine, the models, Merge my PRs, Answer before asking, your Tier 2 files) are not carried to the next one: the toast names them ("... not carried over: Merge my PRs, worker model."). The other changes stay. What you type while the page is read again is kept (#264). |

**Applies to** (all folders, or one folder; **Choose folder** adds a folder with no jobs yet) is on the pages with a control it scopes: Approvals and merge, Answers before asking, Models, Rules and House rules. With a folder chosen, the list says that Merge my PRs, Who is asked, your Tier 2 files, Answers, Models and Rules show that folder's values. A control that is for all folders (the engine, the two skips, Skip Tier 2 rules, Allow the repo's own scripts, the summary interval) is then disabled, and its line says "For all folders: choose All folders under Applies to to change it." (#322).

### Approvals and merge

| Control | Meaning |
| --- | --- |
| **Agent engine** | `engine` (#195): **northernaut-pi (Pi, default)** (`pi`): every step runs on Pi, with the gate of the northernaut-pi package. **Claude Code** (`claude`): steps whose model is `anthropic/*` run on Claude Code (`claude -p`), with crew's permission gate as a PreToolUse hook and your login in crew's config folder; other models still run on Pi; no sandbox. The default for new local and board jobs; a job keeps the engine it started with, and New job can choose for one job. It is on this page because its proof of the gate sets the skip switches under it: when you pick another engine, a line under the menu says what the skips are with that engine (plan approval and push approval, skipped or asked), and the switches follow, before you save. A Settings save of the engine alone writes no skip: the skips stay defaults that crew proves again for each job; only a switch you turn is saved as such. It is for all folders: with a folder under **Applies to** the menu is off. Saving `pi` removes the key from `settings.json`. See [Claude Code engine](configuration.md#claude-code-engine). |
| **Run without approval** | **Skip plan approval** and **Skip push approval**, one switch each, both on unless you turned them off (#188). The defaults for new local jobs. On only when the panel has proof of the gate. The line under the title says if crew has it, and **What proof crew needs** folds out the proof for the engine new jobs start on (on Pi: the northernaut-pi package in Pi's settings, its gate not filtered out, and no `.pi/settings.json` in the repo that drops it; on Claude Code: crew's own hook, checked live on every step). **Save changes** writes a skip only when you changed its switch. See [Run without approval](configuration.md#run-without-approval). |
| Board note | Under the switches: they are for New job. Board jobs, Auto-pick, Fix checks, Fix review and Fix conflicts still ask for both approvals, because other people write issues and pull requests. A New job that **Check for duplicates first** turned into an issue is a Board job too, so it asks as well. In the **Start job** sheet the switches start from these for an issue you wrote, and off for someone else's; you can change them there, and the change applies to that job only. A list run has its own rules. |
| Stop list | One line: crew still stops for Tier 2 files, crew and tool config, unplanned deletions and secrets; in list mode only for the ones you tick under **Who is asked**; nothing else stops it. In full: a Tier 2 file (the `risk-map.yml` list, or crew's built-in list), a file that changes how crew or your tools run (`.crew.json`, `risk-map.yml`, `.pi`, Claude Code config, git hooks, package manager config, `AGENTS.md`, hook managers, Pi's `.agents` folders, editor and dev-environment runners such as `.vscode/tasks.json`, `.devcontainer` and `.envrc`, `.gitmodules` or a nested git repository), a tracked file deleted that the plan does not name, and a file that looks like a secret. A lockfile, CI config or a big change alone does not stop a job. It also stops with no permission gate, when the reviewer says NEEDS HUMAN or gives no verdict, when crew rewrote the verdict, when origin's push URL changed, at the last review round, on a moved branch, and at the cost cap or the spending cap. See [The stop list](configuration.md#the-stop-list). |
| **Merge my PRs** | `autoMerge` (#116, #189), on by default, for the scope of **Applies to** (a folder shows the global value while it has none of its own). Its line says how to stop one merge (the label `crew:hold`). The **Skip push approval** line says that crew merges only with this switch on. A second line says what it leaves out: issue, CI, fix and list jobs, and a job where you approved a step (unless that job has **Merge it for me**). On: crew opens a PR it pushed with no person ready for review, waits up to 30 minutes for its checks (the required ones; with none, every check; with no CI, crew's own test round), reads the PR again and merges it (squash; never a PR that changes CI config, a revert, a PR a person approved, a Board job, a fix job or a CI job), then watches the base for 30 minutes and opens a revert PR when a check that passed before turns red after one re-run. Add the label `crew:hold` on GitHub to stop one merge. See [Auto merge](configuration.md#auto-merge). The thread's **Auto merge** section says what crew did, with the revert PR's link; a reverted job offers **Reject** only. The panel's own timer waits for the merges, so a job's run ends at done. |
| **Who is asked** | `approvals` and `askOnly` (#273, ADR 0029, ADR 0033), for the scope of **Applies to**: **Ask me as usual** (the default) or **Ask me only for the entries below**. The second shows a warning: with it, what your list leaves out runs with no person, or is refused when the gate cannot check it. **In list mode, stop for**: the stop-list rows (Tier 2 files, files that change how crew or your tools run, deleted files, secrets). **Commands you want to be asked for**: command patterns, one on each line. The plan, the push and the merge are not on this list: the two skip switches and **Merge my PRs** decide them in both modes. The **Answers before asking** page says that the judge does not answer in list mode. With both skip switches on and **Ask me as usual**, no command reaches you: what your earlier answers and the judge do not allow is refused, and the job goes on without it (ADR 0034). |
| **Tier 2 files** | Under **Who is asked** (ADR 0034). See [Tier 2 files](#tier-2-files). |

A job that skips an approval shows a chip on its page: **no approvals** when it skips both, **plan not approved** or **push not approved** when it skips one.

### Answers before asking

| Control | Meaning |
| --- | --- |
| **Answer before asking me** | `autoAnswer` (#208, #179), on by default, for the scope of **Applies to** (a folder shows the global value while it has none). **Save changes** writes it only when you changed it. On: before it stops for you, crew uses your earlier answers in the folder, asks the judge (a second model) about a command the gate could not check, tries one fixed answer per stop (one more worker round for a failing test or a missing commit, the reviewer again for a missing verdict, the job branch checked out again, the resolve round for a conflict), and denies the checks a finished worker round parked on (deny and continue, #221). The judge may allow only a command Jev rated below 70%, or with no rating one of the repo's own build, test or lint scripts; never a deletion, an install, a migration, a secret or a protected file. Each answer counts toward the caps, and the thread lists them. Off: it stops for you as before. See [Before crew asks you](how-it-works.md#before-crew-asks-you). |
| **Summary every (minutes)** | `summaryMinutes` (#182): 0 to 1440, default 60. Push approvals, finished jobs, filed ideas, the judge's grants and automatic answers that worked wait for one summary on the job list, and the waiting count leaves out a push approval until its summary is due. A Tier 2 stop, a refused command and every other stop show at once. 0: no summary, each one at once. |

### Issues crew finds

| Control | Meaning |
| --- | --- |
| **File issues automatically** | The default for new local and board jobs. On: when a job stops, once its plan passed, crew files what its steps found, with your login. |
| **File ideas right away** | `fileEnhancements` (#118). Off: ideas wait with the bugs until the job stops. On: after each step of a New job, crew files the ideas it found at once, labelled enhancement, at most 20 a job, and skips one an open issue already has. Bugs still wait. Ideas already filed stay filed if you reject the job. |
| **Check for duplicates first** | `triageNewJobs` (#114). Off: New job plans at once. On: a triager first reads the repo's issues and PRs; a match stops the job and names it, none makes crew open an issue for the task (public on GitHub, with your task's text and your login) and assign it to you, and a doubt asks you. Needs a GitHub remote and a gh login. See [New job and its issue](issues.md#new-job-and-its-issue). |

### Models

| Control | Meaning |
| --- | --- |
| A row for each role | What the role does, a model and a reasoning level, the suggestion beside the reasoning menu (a narrow screen breaks it after the provider) (**Use** fills the row), and under them **Fallback, if this model cannot run**, which folds out an optional **Fallback model** and **Fallback reasoning** (#117; open when one is set). A fallback needs a model in the same row. See [Fallback models](configuration.md#fallback-models). The model is a menu of the models `pi --list-models` gives, grouped by provider; a saved model Pi does not list stays in its menu, and **Use** adds a suggestion Pi does not list. When crew cannot read the list, the page says **Could not read models. Type a model name.** and each menu is a text field (#227). **Default** inherits the model it names. You still tap **Save changes**. The suggestions are a judgement from the role's job and its price, not measured results. |
| **Let the AI pick models** | **Pick models for each job** turns the picker on and off (`modelPicker`). Off folds the lists away and keeps them saved. On shows a card for the planner, the worker and the reviewer (#352): each model is a model menu, a reasoning menu and **Remove**, and **Add model** adds a row, up to 10. The card's tag says what the list does now: not used, one more model needed, or how many the AI picks from. For each job, the model picker picks each role's model from its list. A role with no models keeps the role's row. A list of one model is refused and names the list. For all folders: a folder scope shows them disabled. A folder scope shows the lists that apply to that folder: its own list of a role (`repos.<folder>.modelChoices`, set by hand), else the one for all folders, and each card says which (#362). See [Let the AI pick models](configuration.md#let-the-ai-pick-models). |
| **Let a review use the writer's model** | Off: a review runs on another model than the one that wrote the code (#181). On: a review may run on the writer's model (`allowSameModelReview`). The on line states the risk: such a review tends to agree, and it is the only check before an unattended push or merge. For all folders. |

A folder with no filled rows has no override. A save with an invalid model name, or a fallback equal to its own model, is refused with the reason. The page sets the coach too, which runs in `crew improve`. The later layer wins: all folders, the repo's `.crew.json`, this folder, then one job; a change reaches the next step of a running job. See [Which model a step uses](configuration.md#which-model-a-step-uses).

### Spending

**Default cost cap of one job** (blank: $5, at most $50) is the cap of a new job that has no cap of its own (`jobCostCapUsd`). A job's own cap (the **Options** sheet, `--cost-cap`) or a folder's `.crew.json` `costCapUsd` beats it. It applies to new jobs only, and for all folders. It is not the cap for all jobs together: clearing that cap does not change what one job may spend. Its **No job cap (unlimited)** box saves `"unlimited"` (#396). Crew refuses that save with no **Cap for all jobs together**, and refuses to clear that cap while the default is unlimited. **Resume** and **Change cost cap** on a job page have the same box.

**Cap for all jobs together** is the cap in dollars (blank: no cap), the window (each UTC day, each UTC month, all time), and the spend now in that window. It is one limit on what all jobs together spend, on top of each job's own cap: at the cap no new job or step starts, and a running job stops as over budget at its next check. **Save changes** saves it; it is for all folders, also when **Applies to** names one. A number the browser cannot read is an error, never a removed cap. See [The spending cap for all jobs](budget.md#the-spending-cap-for-all-jobs).

### Tier 2 files

On the **Approvals and merge** page, under **Who is asked** (ADR 0034). **Save changes** saves the switch and the box with the rest of the page. See [Tier 2 paths in the settings](configuration.md#tier-2-paths-in-the-settings).

The three tiers: **Tier 0**, low risk (for example docs, `**/*.md`): any reviewer may approve a pull request. **Tier 1**: one person approves the pull request (for example tests, `tests/**`). **Tier 2**, needs a person: crew asks you before a plan or a push that touches one (for example `.env` files with secrets). Only Tier 2 is set here, because crew acts on no other tier; Tier 0 and Tier 1 are notes in a repo's `risk-map.yml` for the people who review its pull requests.

| Part | Meaning |
| --- | --- |
| **Skip Tier 2 rules** | `skipTier2`, off by default, for all folders. Off: when a job touches a Tier 2 file, crew asks you once, at the plan or after the worker round the gate stopped. **Approve** lets crew change those files in that job: crew takes them out of its own checks and gives them to the gate as `CREW_TIER2_EXCLUDE` (or leaves them out of `CREW_TIER2_GLOBS`), and the job goes on. On: your own jobs (a New job, or an issue you wrote) change Tier 2 files and no one is asked. In both cases crew can never free secret files (`.env*`, `.npmrc`) by the switch, nor the gate's Always files (`risk-map.yml`, `.pi/**`, `product-pack.yml`), Claude Code's config, or a path in a repo's own `risk-map.yml`: for those the stop says "make that change yourself, then approve". |
| **Exceptions: still ask me for these** | `skipTier2Except`, for all folders. It shows under the switch only when **Skip Tier 2 rules** is on: with it off, every Tier 2 file asks anyway. Crew still asks you before a job changes one of these: crew keeps them Tier 2 in its own checks and for the gate. One on each line, written as below. Your approve at that stop lets the job change it. |
| **Your Tier 2 files and folders** | `tier2Paths` of the scope **Applies to** names. One on each line: a folder ends with `/` (`src/payments/`, saved as `src/payments/**`), a file is its path (`config/prod.yml`), and `*` and `**` work too. They add to the other lists; a folder's own lines add to the ones for all folders. An empty box clears the scope's list. A line crew cannot save stops the save, and the reason shows under **Save changes**. |
| **All Tier 2 paths** | Folded, with the count. One checkbox list of every path crew's checks use for the scope, each with its source: **Always** (every folder; only you change them), **risk-map.yml** (the repo's own file), **This folder** and **All folders** (yours), or **Built-in** (crew's starting list, only in a folder with no `risk-map.yml`), and a reason on a built-in one. It says if the built-in paths are in use for the scope. A checked box means a person must approve a change. Always, risk-map.yml and your own paths are checked and locked. Each other built-in path can be **unchecked** (#143). That opens a sheet: "A job can then change these files with no person approving. Only in folders with no risk-map.yml.", plus the extra risk of `.github/**`, `.env*` and `.npmrc`, with the focus on **Cancel**; **Remove** there saves at once (`tier2Exclude` of the scope). The row then shows **Removed** and an empty box; **check** it to put it back, which saves at once with no sheet. If a folder's own list held only half a pair, putting it back for all folders also takes that half out of the folder's list, and the notice names the folder. One save runs at a time. `.env*` with `**/.env*`, `package.json` with `**/package.json`, and `.npmrc` with `**/.npmrc` are one row. In a folder's scope, an entry removed for all folders shows **Removed for all folders**, with a locked box. See [Removing a built-in path](configuration.md#removing-a-built-in-path). |
| **Board jobs** | Folded. **When a Board plan touches Tier 2**: Ask me (stop for you; approve to let crew change those files in that job), Proposal only (end the job with the plan, no code), or Skip on Auto-pick (also leave `risk:tier2` issues to people). See [When a plan touches Tier 2](configuration.md#when-a-plan-touches-tier-2). |

### Rules

What crew and the permission gate ask you for, refuse or allow (#278, #273; `docs/adr/0029-owner-rules.md`). **Save changes** saves it. The page follows **Applies to**: a folder's own values, or all folders.

| Part | What it does |
| --- | --- |
| Rows | One row for each rule crew and the gate use: its **source** (`built-in`: crew's stop list; `gate`: the permission gate's dangerous and outbound commands, outside paths, secrets and crew's state; `yours`), the pattern as written, and one line on why. A `gate` row is locked: the gate enforces it whatever crew sends, and you cannot change it here. Tier 2 paths are not rows: **All Tier 2 paths** under Approvals and merge lists them once, and the page says so (#344). |
| Command rows | **Block or ask for a command** (`id \| block \| command \| note`, or `ask`) and **Places outside the project** (`id \| allow \| /Applications \| note`), one on each line. Saved only when the installed gate's own parser reads them. A block row says: "stops the command when it is typed; it does not stop code the worker writes and then runs". An ask row for a plainly read-only command shows **Never fires**. When the installed gate's schema is below 3, or its rules did not load, your rows show **Inactive** and a note says why: they are saved, not in force. An outside allow row that the gate ignores (its path leads into your home folder, crew's home or Pi's agent folder) shows **Inactive** too. In a folder, a row for all folders that a row of the folder replaces shows **Replaced**, the save's message names each replaced row, and a built-in row turned off for all folders shows **Turned off for all folders**, with no switch (change it under All folders). When the gate's rules did not load, saved turned-off rows have no switch, a note says "the installed gate's rules could not be read; turned-off rows kept as they are", and Save keeps them. |
| Built-in gate rows | The gate rows come from the installed gate (`GATE_ROWS`): **Can turn off** (a checkbox) only where the gate says `locked: false` and the row deletes no folder and no untracked file (`rm -rf`, `find -delete`, `xargs rm`, `rmdir /s`, `Remove-Item`, `git clean`: crew keeps them on). Every other row stays locked. Where a row has the checkbox the page says: "A built-in row you turn off no longer stops its command (for example git reset --hard): the command then runs when it is one of your allowed commands or Jev rates it safe." |
| **Allow the repo's own scripts** | `repoScriptCommands` (#176), on by default. On: where a job has an allowed list (CI, a sandbox with no network, Run tests on this machine), the gate runs a few of the repo's `package.json` scripts without a check, exactly as typed: `build`, `lint`, `format`, `fmt`, `check`, `typecheck`, `types` and `test`, alone or before a `:` (`lint:fix`, `test:unit`), as they were at the job's start, when every command in them is a known local tool (eslint, prettier, tsc, vitest, jest, mocha, ava, `node --test`, biome, stylelint, `vite build`, `next lint`, `next build`, svelte-check, vue-tsc, ruff, black, pytest, mypy, `go test`, `go vet`, `go build`, `cargo test`, `cargo build`, `cargo clippy`, `cargo fmt`) or another such script. The thread lists them under **Repo scripts**. The filter cuts parks for builds and linters. It is not a boundary against the author of the start commit, or against a worker that edits the files these tools read (tests, configs, plugins): that is the same trust as `npm test` under #69. Off: only `product-pack.yml`'s commands and the test command. |
| Allowed commands | One command or one prefix with a `*` at the end on each line, for all folders and for the folder. Under it: "Allowed commands run on this machine without asking." A line with a variable, `$(`, a backtick, `-c`, `eval`, `sudo`, a pipe, `;`, `&&`, an outbound or dangerous command, or an environment or credential reader is refused with the reason, and nothing is saved. So is a start with `*` on a program that runs repo code or other programs (a package manager or runner such as `npm`, `yarn`, `uv`, `go`, `cargo`, `gradle`; an interpreter or a shell; `git` before its subcommand): write such a command out in full. See [Owner rules](configuration.md#owner-rules). |
| Compound commands | The switch **Judge a compound command part by part (`gateList`)**, for all folders or for the folder (in a folder it shows the value that applies there). Above it: "Compound commands whose every part is read-only or on the gate's allow list run without asking. A part may also be one of your exact allowed commands, which then runs in each project folder a cd leads to (cd ./sub && make test)." When the installed gate does not read crew's command rules, a warning says that a step with allowed commands stops while the switch is on. On, a command joined with `&&`, `;` or `\|` runs when every part is plainly read-only, a `cd` into the project, a program on the gate's allow list or one of your exact allowed commands. Pi steps only. The job's **Details** say what a part may be in that step ("per part: read-only, listed R/T programs"), or why the gate does not act on it. Under **The rules in force**, the group **Allow list (with compound commands per part)** has one row for each program on the gate's list (`list:nl`, `list:docker-info`, ...) with the gate's reason and a **Can turn off** box: a row you turn off goes to Jev again. The group is absent when the installed gate has no allow list (before northernaut-pi e9a7596). See [Compound commands](configuration.md#compound-commands). |

A job started in the list mode shows **Approvals** in its details, and each park it makes says which entry caused it. The New job form has an **Approvals** choice for one job.

### House rules

Your own rules, added to every step after the repo's `AGENTS.md` (#272, ADR 0030; the setting is [`houseRules`](configuration.md#house-rules)). **Applies to** chooses the scope: **All folders**, or one folder, whose own set replaces the global one there.

| Part | What it does |
| --- | --- |
| Text box | The rules, with a count of characters and the limit (8,000). A longer text is not sent. A note next to it says the text goes to the model provider: put no key, token or password in it. |
| **Save for all folders** or **Save for this folder only** | Saves the box for the scope on screen, with its own button: **Save changes** never sends the rules. An empty box saved for a folder turns your rules off there; for all folders it removes them. |
| **Remove the override** | Only for a folder that has its own set: the folder uses the rules for all folders again. |
| **Import CLAUDE.md** | Copies the text of `~/.claude/CLAUDE.md` into the box, once. Crew reads that one file only when you tap the button, never a path from the page, with the same size limit, and refuses a link that leaves `~/.claude`. It saves nothing: review and trim the text, then save. |
| **Rules this folder's job will use** | A fold that shows what is saved, in the order crew gives it: the order note, your rules (all folders or the folder's own, with the source and size), and the repo's `AGENTS.md` (its path and size). The `AGENTS.md` is read only for a folder crew has a job or settings for, at most 64 KiB, never through a link that leaves the folder, and shown as plain text. |

### Skills and plugins

Your own Claude Code skills and plugins, for the Claude Code engine only (#346, ADR 0038; the setting is [`claude.skills`](configuration.md#claude-code-engine)). An allowed skill is offered to each step; the model decides when to use it. Crew does not force it. The page reads `~/.claude` only when you open it.

| Part | What it does |
| --- | --- |
| **Your allowlist** | The skills a step may use, each with a status (`ok`, `refused` with the reason, or `missing`) and **Remove**. |
| **Plugin updates** | A plugin that Claude Code updated after you added it shows "Newer version installed". Crew keeps loading the version you added until you press **Update**, which checks every skill of the new version first. |
| **Search skills** | Filters the list as you type, by name and description. It changes no setting. |
| The list | Every skill crew finds in `~/.claude/skills` and in the plugins `~/.claude/plugins/installed_plugins.json` names, with its source and description. **Add** and **Remove** save at once. A skill a step would refuse has no **Add** and says why, for example "not every role has Bash" for `allowed-tools: Bash`. |
| **Import all** | Opens a sheet with "Add N. Already added: M. Skipped: K" and each skipped name with its reason. **Confirm** adds the N. Crew checks the whole list again before it saves and skips any entry that would stop Claude Code steps. |

The browser sends names only. Crew maps each name to a folder from its own read-only discovery, so no folder you did not install can be added from the page. **Save changes** does not touch this section.

### Your earlier answers

Per folder, each command you allowed or refused for that folder from now on, when, and from which job, with **Remove** (crew asks again next time). A command you allowed runs again in the folder's later jobs, exactly as typed, after the permission gate's own checks; one you refused is refused without asking. An answer from a reverted job says crew does not use it. To keep none, choose **Only this job** on the park sheet.

## System tab

Open it from **System** in Settings. It shows names and yes or no, never a secret value. Results are cached for 30 seconds. Failed checks come first, then warnings, then the rest (#228). The only button is **Run benchmark** (below).

| Check | Good when | Otherwise |
| --- | --- | --- |
| Pi | `pi --version` works | fail |
| Permission gate | The northernaut-pi package is in Pi's `settings.json`, and the gate rules crew loads (`CREW_PI_REPO`, else that package, else `~/dev/northernaut-pi`) are northernaut-pi ab2a368 or later. The detail names the source and its commit, and says when another copy (a local-path package, the dev checkout) is at another commit, which crew does not use | fail, or warn if `CREW_PI` is set, because crew cannot see what that command loads. warn when the gate is older than ab2a368: a crew step could then read crew's state by a relative path, grants are ignored, and the settings' Tier 2 paths stop only crew's own checks. Crew finds the gate's `extensions/lib/gate-rules.ts` in a local package path, in the folder where Pi installs a git package (`<Pi's folder>/git/<host>/<owner>/northernaut-pi`), or else in `CREW_PI_REPO`, and checks it as the durable engine does. When it finds none (an npm package, say), the row stays ok and says crew could not check the version. The check never stops a step. |
| Answers before you | The gate rules Pi runs (`CREW_PI_REPO`, else Pi's installed package, else `~/dev/northernaut-pi`) load and are northernaut-pi 59840fb or later (#221) | warn, in plain words: "your northernaut-pi is older than crew needs; crew asks you for every command it cannot check; update it with `pi update` ..." (`crew status` prints the same line) |
| MCP servers | `mcp.json` names a server with `arc` | warn |
| GitHub CLI | `gh auth status` works | fail |
| Sandbox | New local jobs get the Docker sandbox (#186): "on (Docker 27.x)" when new jobs start on Pi, crew can see Pi load northernaut-pi's `sandbox-bash`, and Docker answers (a plain `docker info` when there is no version, as with podman), or "off: set in Settings" for `"sandbox": "off"` in `settings.json` (no Docker call). A repo's own `.pi/settings.json` can still turn `sandbox-bash` off for that repo | warn: "off: the Claude Code engine cannot use the sandbox", "off: crew cannot see northernaut-pi's sandbox-bash extension in Pi's settings", "off: Docker is not running" (or "is not installed", with how to install it): jobs run without the sandbox, each with a note; fail when `settings.json` says `"on"`: local jobs fail before their first step |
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

**Docs** in Settings, under **Tools**, opens this handbook at `/docs`. The page needs no token, and it reads only the files in `docs/handbook/`. It has no job data.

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
- **No live output of a step.** The panel shows a step when it ends; the step that runs shows only the time so far.
- **No "request changes" on a plan.** Reject ends the job; a note goes with it as the reason. Changing a plan needs a CLI feature.
- **No Undo in a thread.** An answer crew gave without you shows in the thread; its undo is the `crew approve <job> --asks <deny id>` command that `crew status <job>` prints.
- **The run output sheet follows a run for 15 minutes.** After that, it stops following. The run continues, and you can open it again.
- **Output files.** The panel shows only the last 200 KB of a run.
- **Old runs are removed.** When a run starts, finished runs beyond the newest 200, or older than 30 days, are deleted (#45).

For the API behind these screens, see [Panel HTTP API](panel-api.md).
