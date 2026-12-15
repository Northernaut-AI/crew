# Code reference

This chapter lists every module and every function. `npm test` fails if an exported name is missing here.

## Repository layout

```
src/
  cli.ts            command line
  cli-status.ts     crew status text: a job's summary and its next step
  cli-options.ts    the flags of crew run, crew panel and crew resume
  cli-args.ts       crew approve and crew reject arguments
  flow.ts           the dispatcher (class Crew)
  flow-steps.ts     helpers of the dispatcher
  flow-stops.ts     where a job stops, and its note
  flow-asks.ts      park and ask: refused commands a person grants or denies
  flow-new-job.ts   a new job's file
  flow-proposal.ts  Accept proposal: a board job's Tier 2 proposal posted on its issue
  flow-fallback.ts  a fallback model per role, when a step's model cannot serve it
  flow-auto.ts      the layers before a person: the switch, precedents for a step, one automatic answer per cause (#179)
  flow-judge.ts     the judge: one model call before a park, its checkpoint (#208)
  decisions.ts      <CREW_HOME>/decisions.jsonl: the person's precedents per repo (#180)
  git-checkpoint.ts the judge's checkpoint in git, a checkout back onto the job branch
  review-model.ts   the reviewer's model when it wrote the code too (#181)
  calls.ts          <CREW_HOME>/calls.jsonl: one summary of the calls that can wait (#182)
  layers-types.ts   the data of the layers before a person
  run-options.ts    the approvals and filing of a new local job (resolveRunOptions)
  flow-role-step.ts one role step (moved from Crew.step)
  flow-resume.ts    Crew.approve and Crew.resume (moved, #394)
  flow-rounds.ts    the working and reviewing cases of the loop (moved, #394)
  precedents-cli.ts crew precedents
  proposals-left.ts <CREW_HOME>/proposals.json: issues a board pass leaves after a proposal
  base-sync.ts      keeps a local job on the latest base branch
  store.ts          the logbook
  job-lock.ts       one process per job
  lock-wait.ts      waits for a lock while its holder beats (start lock, spending reservations)
  engine.ts         runs Pi
  pi-json.ts        reads Pi's JSON event stream (PiJsonCollector)
  pi-markers.ts     northernaut-pi's start-of-session markers and the refusals crew draws from them
  engines/          select.ts, durable.ts, durable-gate.ts, refusals.ts, claude*.ts, jev.ts, jev-broker.ts
  sandbox.ts        Docker sandbox for local jobs
  git-guard.ts      filter-driver pins for crew's own git commands
  stray-copy.ts     a copy of a repo a step left in the job tree, kept out of crew's job commit (#388)
  stats.ts          crew stats: step time and cost per role
  stats-cli.ts      crew stats and crew bench: their arguments and output
  retro.ts          crew retro: repeating problems across past jobs, by plain rules (#298)
  retro-read.ts     crew retro: reads job files one by one, skips what is not a job record
  retro-cli.ts      crew retro: its arguments, the issue text and the filing
  log-cli.ts        crew log: each step's output
  step-guard.ts     no person-only command inside a crew step
  gate-log.ts       the gate's rule ids and CREW_GATE_LOG: the suffix, the job's log path, reading it
  metrics.ts        the outcome metrics: person touches by cause, rounds, park rate, PRs (#177)
  job-events.ts     each stop for a person and each person's answer, on the job (#177)
  bench.ts          crew bench: past jobs again in scratch worktrees (#178)
  bench-format.ts   what `crew bench` prints, out of bench.ts for the file limit (#385)
  budget.ts         the spending cap for all jobs
  actions.ts        git and GitHub
  run.ts            runs a command with no shell
  git-base.ts       fetching the base branch, the git version check
  git-push.ts       where crew pushes, and the push itself (#80)
  gh-hosts.ts       whether origin is a GitHub host: no PR, no auto merge, no issue filing when it is not (#223)
  prompts.ts        role prompts
  prompts-picker.ts the model picker's prompt (#386)
  route-advisor.ts  optional route advice from model-orchestrator for the picker (ADR 0053)
  prompts-review.ts the reviewer prompt's notes: plan scope, tests, earlier reviews, merges
  config.ts         defaults and .crew.json
  settings.ts       your settings: settings.json
  settings-update.ts the settings after a save from the panel (#399)
  house-rules.ts    your house rules: the size limit, the folder override, the block every step gets (#272)
  tier2-lists.ts    the built-in Tier 2 lists, what tier2Exclude may remove, the Tier 2 glob checks
  types.ts          shared types
  ci-types.ts       the data of a CI job (CiState, Scenario, Handoff)
  actions-types.ts  the Actions interface: git and GitHub side effects, swappable in tests
  ci.ts             headless mode
  ci-checks.ts      CI: test and Tier 2 checks
  ci-pack.ts        CI: product-pack.yml
  ci-handoff.ts     CI: the hand-off bundle and publish (moved, #394)
  ci-test-runner.ts CI: the shell test runner (moved, #394)
  repo-scripts.ts   a repo's own build, lint and test scripts as exact grants (#176)
  ci-pr-body.ts     CI: safe text for a PR
  board.ts          GitHub board
  board-start.ts    the options a board job starts with (moved, #394)
  board-cli.ts      crew board: a pass, one issue, a list run
  list-run.ts       list runs (#96): the driver, the PR loop
  list-follow.ts    list runs: follow the PR, fix jobs, merge (moved, #394)
  list-claims.ts    list runs: assign each picked issue to the user, skip one another person took, release (#275)
  list-state.ts     list runs: the saved state
  list-pr.ts        list runs: what crew reads about the PR
  list-stops.ts     the stop list of every unattended change (#188), and a list run's table
  plain-shape.ts    the judge's plain shape of a command, and the interpreter forms it allows (#221)
  gate-proof.ts     proof that the permission gate loads (#188)
  rules-age.ts      whether the gate rules crew runs are older than ~/dev or crew's pin (#221)
  gate-where.ts     which Pi and gate package a step checked, for a gate warning (#339)
  auto-merge.ts     opt-in auto merge and the revert net (#116, #189)
  auto-merge-checks.ts why an auto merge waits: the checks, the PR's state (#116)
  merge-gh.ts       what auto merge and the revert net read on GitHub
  revert-net.ts     the revert PR of crew's own merge
  issues.ts         issues that steps report
  issue-block.ts    GitHub's "blocked by" link for a filed issue (#327)
  branch-hold.ts    the hold of a finding whose finder job had no issue, by its branch (#330)
  work-base.ts      where a job's own work starts (#327)
  improve/          crew improve
  panel/            control panel: server.ts, token.ts, risk-map.ts, runner.ts, command.ts, list-command.ts, bench-command.ts, archive.ts, data.ts, board-data.ts, health.ts, pi.ts
  panel/ui/         web page: index.html, app.js, core.js, screens.js, picker.js, settings.js, settings-sections.js, models.js, budget.js, riskmap.js, riskmap-edit.js, house-rules.js, house-rules-edit.js, claude-skills.js, claude-skills-edit.js, board.js, board-filter.js, board-labels.js, list.js, list-runs.js, asks.js, layers.js, merge.js, inbox.js, jobs.js, thread.js, thread-view.js, thread-merge.js, composer.js, bench.js, info.js, render.js, money.js, folders.js, board-columns.js, run-output.js, live.js, page-events.js, markdown.js, theme.js, docs.html, docs.js, app.css, board.css, settings.css, jobs.css, threads.css, design.css, docs.css, sw.js
docs/
  handbook/         this handbook
  adr/              architecture decisions
tests/              node:test files, one for each area
scripts/setup.sh    hooks, dev dependencies and tests
```

## Layers

```
  cli.ts                       panel/server.ts
    |                              |
    |                          panel/runner.ts  (starts cli.ts as a process)
    v
  flow.ts  ---->  Engine   (types.ts)  <--  engine.ts: PiEngine
    |                                        engines/durable.ts: DurableEngine
    |       ---->  Actions  (actions-types.ts)  <--  actions.ts: GitActions
    |                                        ci.ts: CiGitActions
    v
  store.ts
```

`Engine`, `Actions` and `TrialEnv` are interfaces, so tests can use fakes with no model and no Git remote.

## src/cli.ts

| Name | Purpose |
| --- | --- |
| `main` | Reads the command and calls the matching code. |
| `summary` | Formats a job for the terminal. A parked job also lists every pending command in full, and the `asks` hash for `crew approve --asks`. |
| `shownAnswers` | The answers `summary` prints: the last 5, and every deny without you that is not undone, so its undo id stays on screen (#221). |
| `runArgs` | Parses `crew run` flags, without `--ci`. A CI-only flag or an unknown flag is an error. |
| `partsFor` | Gives a CI job its CI rules in any process that approves or resumes it. |
| `deleteJob` | `crew delete`: under the job's lock, removes the job's worktree, then the job file. |
| `refusedInStep` | In `src/step-guard.ts`, re-exported here. |
| `ciConfig`, `crewFor` | Build the config and the `Crew` for a job. |
| `panelArgs` | Parses `crew panel` flags. |
| `approveArgs`, `rejectArgs` | Parse `crew approve` and `crew reject` flags. `approveArgs` reads them in one pass, left to right, so a flag's value is never read as a flag. A missing `--base`, `--asks` or `--result` value, a bad hash, or a result over 1000 characters is an error. `rejectArgs` reads `--asks` only right after the job, and `--` ends the flags; the other words are the reason, and a bare `--asks` among them before any `--` is an error. |
| `resumeArgs` | Parses `crew resume` flags. A bad `--cost-cap` is an error. |
| `boardIssueArg` | Reads `--issue <n>` for `crew board` (in `src/board-cli.ts`, exported here too). |
| `prArgs` | Reads the arguments of `crew merge`, `crew pr-ready` and `crew fix-pr`. |
| `positional` | Returns the arguments that are not flags or flag values. |
| `need` | Throws if the job id is missing. It, `approveArgs`, `rejectArgs`, `prArgs` and `positional` live in `src/cli-args.ts`, and `src/cli.ts` exports them too. |
| `printable` | GitHub's text (a file name in an auto merge result) as a terminal may show it: ESC sequences (CSI, OSC) and control characters removed, tab and newline kept (#279). `crew status` and `crew run` print the result through it. |
| `exitCodeFor` | 1 when one of the jobs ended `failed`, so `run`, `approve` and `resume` exit 1. |
| `HELP`, `NEXT`, `UNFINISHED` | Help text, next-step text for each status, statuses that a plain `crew resume` continues. |

## src/cli-status.ts

Out of `src/cli.ts` for the file limit (#399): `summary` and `shownAnswers` are described in the `src/cli.ts` section, which exports them too.

## src/cli-options.ts

Out of `src/cli.ts` for the file limit (#399): `runArgs`, `panelArgs` and `resumeArgs` are described in the `src/cli.ts` section, which exports them too.

## src/stray-copy.ts

Before crew's own job commit (a worker round, the CI reproducer) and before an approve commits hand edits, a new untracked folder that looks like a copy of a repo stops the job (#388).

| Name | Purpose |
| --- | --- |
| `STRAY_FILES` | 200: more new files than this in one untracked folder is no ordinary change. |
| `strayReason` | Why a folder's files look like a copy of a repo: a `package.json` at any depth in it next to a `src/` or `tests/` folder of the same place, or more than `STRAY_FILES` files. Undefined otherwise. |
| `strayCopyNote` | The stop note, or undefined: each new untracked folder (`Actions.untrackedFolders`, `git ls-files -o --directory`) that `strayReason` flags, in which the plan's Files names no file and that no folder the plan names holds (a broad plan folder such as `tests/` holds every copy under it). The worker round stops at `needs_human` with stop row `branch`; `fromHuman` keeps the job waiting with the note while the folder is there, so neither a person's approve nor headless mode commits it; the CI reproducer fails the job (Resume runs it again). Actions with no `untrackedFolders` check nothing. |

## src/flow-stops.ts

Where a job stops, and the note it leaves.

| Name | Purpose |
| --- | --- |
| `localPlanStop` | Where a local job stops after its plan, with a review fix's `reviewNote`. A plan whose files are Tier 2 always stops for a person, and the note says what a yes frees (ADR 0034); it ends as a proposal with `tier2: proposal`. A Tier cell of 2 with no Tier 2 file behind it stops no job that skips the plan. |
| `tier2BlockNote`, `liftTier2` | Re-exported from `src/tier2-lift.ts`. |
| `withPushUrlNote` | The push approval note names a changed push URL, and the line a review fix will post on each thread after the push. |
| `shapedPlanStop` | `localPlanStop` after the plan-shape check (#231): a plan `planShapeErrors` cannot read gets one automatic first answer (cause `plan`, `planFixPrompt` in the planner's session), then waits at `awaiting_plan_approval`. Before the answer it checks the caps (`over_budget`, `resumeFrom: planning`, the answer kept) and saves `planFix` (the message and the first plan's stop) on the planner step, set running, so a resume goes on with both. What the first plan stops for still stops the job; each part of the note once. |
| `measureTestsBefore` | The tests before the planner step (`testsBefore`, which the planner prompt states, #184); for a job saved before, before the first worker step. In a job crew moved into a worktree (#115, review I4) a failure there does not turn the gate off (`testsFail`), and the next note says the tests could not run before and why. |
| `noteRewrite` | The note for a verdict crew rewrote (REQUEST CHANGES with no [must] item counted as APPROVE), and the same fact saved as `verdictRewritten`: a `skipMergeApproval` job is never merged on it (#267). |
| `doneNote` | A done job whose origin is no GitHub host says ``pushed `crew/<job>` to origin; no PR: origin is not a GitHub host`` (#223). A done review fix names the threads GitHub refused its reply on. |
| `pushUrlChange`, `pinPushUrl` | `<CREW_HOME>/push-urls.json`: the push URL crew last pushed to from each folder. A job whose origin URL differs stops before an unattended push. |
| `noCommitsNote` | The note when a worker round left nothing to commit; names the commands the permission gate blocked, if any, each with its gate rule (`refusalRules`, #369), and in a sentence of its own what it refused for touching crew's own state. |
| `pushNeedsPerson`, `unattendedPushStop` | Why an approving review still waits for a person with the push skip on: no gate, a changed push URL, a verdict crew rewrote, over the cap; then the stop list on the diff (`stopListPush`, #188). Moved here from `src/flow-steps.ts` for its file limit. |

## src/tier2-lift.ts

A person's yes at a Tier 2 stop lets the job go on (ADR 0034).

| Name | Purpose |
| --- | --- |
| `planPaths` | The files in the Files cell of each numbered plan row, read by position. |
| `planSize` | The size of a plan (#413): `{ files, tier2 }`, the distinct paths of its numbered rows (a deleted path counts) and how many match the given Tier 2 globs. Undefined with no readable row. |
| `tier2Split` | The Tier 2 paths of a list: `free` (every glob that matches can be freed) and `kept` (an Always or `risk-map.yml` glob matches: a person changes it). |
| `liftTier2` | At a person's approve: adds the freeable globs of the paths the stop named to `job.tier2Lifted`. Never a CI job. |
| `freedPaths` | The refused paths this job now frees: a freed glob matches, and no glob still in force does. `fromHuman`'s #293 hold lets these through. |
| `tier2StopNote` | The note of a Tier 2 stop: what a yes frees, and what stays with a person. |
| `tier2BlockNote` | The note when the gate refused a worker's Tier 2 change: the round stops at once, with the same two parts. |
| `TIER2_CHANGED` | The words the step-end Tier 2 stop's note starts with (ADR 0050). `liftTier2` frees the round's `tier2Changed` files only while the job waits on a note with them. |

## src/tier2-step-end.ts

The step-end Tier 2 check (#273 item 6, ADR 0050).

| Name | Purpose |
| --- | --- |
| `stepEndTier2Note` | Right after a worker round of a local job whose push no person approves: the stop note when the push check (same diff from `workBase`, same rows) would stop only for Tier 2 files a yes can free, else undefined. Sets `step.tier2Changed` and `step.headAfter`. |

## src/flow-skip-review.ts

| Name | What it does |
| --- | --- |
| `skippedReview` | A job with `skipReview` (ADR 0045), after crew's tests passed, when they run: sets `reviewedSha`, leaves `verdict` unset, and takes the way on to the push an approving review takes (uncommitted files stop it, the base moves it back to the work, the push approval waits unless skipped, else the unattended-push guard). Returns a stop for the flow to apply, or undefined when the job's status changed. |
| `REVIEW_SKIPPED_NOTE` | The note of such a job: `review skipped: no reviewer read this diff`. |

## src/skip-mode.ts

Skip mode (ADR 0034): a job that skips both approvals asks no person about a command.

| Name | Purpose |
| --- | --- |
| `asksNoOne` | Both approvals are skipped, and the job is no CI or list mode job. |
| `skipModeGoOn` | After the judge: the step's pending commands are denied with no one asked and logged; a worker round with a commit goes to the review, one with none gets `workerAgain`; a reviewer's verdict stands. |
| `crewDenied` | The commands skip mode denied with no one asked that still stand for the job; one no grant could allow is left out (ADR 0035). |
| `allowCrewDenied` | A yes that sends the worker again (ADR 0035): the commands of `crewDenied` become the next worker round's grant, are no longer denied, and are no precedent. |
| `skipModeNote` | The stop note of a worker round after skip mode denied commands: the no-commit reason, the refused commands that still stand, and what a yes does (it allows them for one more worker round), not a question. |

## src/stops.ts

One list of the places where crew waits for a person (ADR 0036). The plan, push, merge and Tier 2 switches keep their own keys.

| Name | Purpose |
| --- | --- |
| `StopRow` | One row: its id, group, title and what crew does when it is off. |
| `STOPS` | Every row: the Tier 2 gate files, crew files, deletes, secrets, no gate, push URL, a rewritten verdict, over the cap, NEEDS HUMAN, the merge checks, crew's own retries, refused commands, review rounds, tests, the branch, a nested git repository, the base branch, triage, the plan's shape, list run pauses and any other stop. |
| `StopId` | The id of a row. |
| `AskFor` | The settings' `askFor`: rows turned off (`false`). |
| `STOP_IDS` | The ids of `STOPS`, in order. |
| `asks` | Whether crew asks a person at a row: never in headless mode, else unless the row is `false`. |
| `checkAskFor` | Refuses an `askFor` that is no object, names no row, or holds a value that is no boolean. |
| `mergeAskFor` | A panel save onto the rows: each row sent replaces its value; `true` is dropped as the default. |

## src/flow-go-on.ts

Waits that go on with no person (ADR 0036): crew does what `crew approve` does, as crew, while the stop's row is off or headless mode is on.

| Name | Purpose |
| --- | --- |
| `MAX_GO_ONS` | How many times crew goes on by itself in one job (25): the limit for a model whose steps report no cost. |
| `waitRow` | The row a waiting job is for: the one its stop named, else for `needs_human` the refused commands, the base branch, triage or any other stop. A plan or push wait with no row has none. |
| `goesOnBy` | The row that lets a waiting job go on now, `headless`, or undefined. Never a CI job or a job that waits on the revert of its merge. |
| `GoOnDeps` | What `goOnWhileOff` needs from the dispatcher: the actions, the home, save, its loop, the triage approve (no person touch), a stop as failed, and whether a person asked to stop the job. |
| `goOnWhileOff` | After the dispatcher stopped: goes on from each wait whose row is off and runs the loop again. The same wait again with no new step, or `MAX_GO_ONS` go-ons, ends the job `failed`. A NEEDS HUMAN verdict passes the checks of an unattended APPROVE first. |

## src/flow.ts

Class `Crew`: the dispatcher. Its constructor takes a store, an engine (or a function that makes each job's own engine from the job, `jobEngine`, #195), actions, a config reader, a test runner and a Docker client.

| Method | Purpose |
| --- | --- |
| `start` | Creates a job, sets up its branch or worktree, and advances it. |
| `approve` | Human approval of a plan, a push or a fix. On a parked job it grants the refused commands once and runs that step again (#101); `asks` refuses when they changed since the person looked. |
| `reject` | Cancels a job. `crew reject` of a parked job denies its refused commands instead, and runs no step (#101). |
| `fileIssues` | Files what the steps reported. Refused while the job runs. |
| `resume` | Continues a job. Applies a human's higher cap. |
| `advance` | The state machine. Loops over the statuses, and checks the cap before each one. |
| `pushOnce` | Pushes and opens the PR, each at most once. |
| `reviewedHead` | Returns the reviewed commit. Refuses anything else. |
| `handOff` | Writes the CI hand-off. |
| `step` | Runs one role step, or continues it if the logbook shows it was cut off. |
| `commitAll` | Commits what a step left. |
| `stop` | Sets the status and the note. |
| `ciChecks` | CI checks after an approving review. |
| `propose` | CI: the Tier 2 proposal. |
| `settle` | A stopped job gives up its sandbox container. |

## src/flow-fallback.ts

A fallback model per role (#117): when a step's model cannot serve it, the step runs once more, at once, on the role's fallback.

| Name | Purpose |
| --- | --- |
| `FALLBACK_PATTERNS` | The one list of "this model cannot serve me" errors, in order: quota, credit or billing, rate limit, model not found, auth. Matched against Pi's `errorMessage` when Pi's `stopReason` is `error`. A test per pattern. |
| `fallbackReason` | Which kind an error is, or undefined (then crew does not fall back): a gate block, a failed test, bad output, a cancel or a timeout never is. |
| `runWithFallback` | Runs the step (`runCounted`; for an engine that `holdsBudget`, with its budget reserved by `reserveBudget` while it runs and released after its cost is saved, #200), and once more on the fallback when `fallbackReason` says so: a new session with the whole prompt, `model` set to the fallback and `fallbackFrom` to the model and the reason (provider text redacted, one line). Not over the job's cap or crew's spending cap: the step fails with the reason. Both fail: one error that names both; the step goes back to its own model and session, with that fallback and the error in `fallbackFailed`. Each session switch saves `sessionCostFrom`. With `followUp` (#231) the request is a resume with `followUp` and `countedUsd`, what crew counted for the session, and the whole prompt plus the message as `startPrompt`. |
| `PROOF_SKIPS_DROPPED` | The note a failed live check adds when it drops the proof-only skips: a person now approves the job's plan and push. |
| `fallbackNotes` | One line per step that used its fallback, and one per fallback that failed, for `crew status`. |

## src/flow-steps.ts

Helpers of the dispatcher.

| Name | Purpose |
| --- | --- |
| `MAX_TEST_FIXES` | 2: how many worker rounds in a row may go to a failing test before a person decides. One limit for the dispatcher and `crew bench` (#347). |
| `releaseIssue` | A cancelled job takes back the assignment crew made, once: the flag is cleared after. If that fails, the job stays cancelled and its note says so. |
| `lastOutput` | The last finished output of a role, without its issue blocks. |
| `prTitle`, `prBody`, `ciPrBody` | The PR text. |
| `reviewCount` | Reviews that finished. `maxReviewRounds` counts these. |
| `stepRequest`, `recordStep` | The engine request for a step, and what a finished step adds to the step and the job (output, findings, tool counts, cost, the commands a person may grant). The request's allowed list is `allowedFor`; the step's one-time grant (#101) goes in `grantedCommands` (`CREW_GRANTED_COMMANDS`, exact only), and the settings' Tier 2 globs for the job's folder in `tier2Globs` (`CREW_TIER2_GLOBS`, #145). It reads the settings from the crew home it is given. |
| `allowedFor` | The commands the gate allows a job with no Jev and no person: CI's list, or a local job's list in a `network: none` sandbox its step really runs in (`sandboxWidens`, #186 review C1 and I1) or with `testsLocally` (#69). Where it gives a list, `stepRequest` adds the job's `repoCommands` (#176) to the exact grants, after a person's, and sets `scriptShell`. |
| `runCounted` | Runs a step (stopped on a reject) and records it. A failed step's cost so far still goes to the step and the job. A one-time grant ends with the step, success or not. |
| `testsLocally`, `testsFail` | Crew runs this job's tests itself. The tests fail, and they passed before the job, or the job runs in a worktree crew made for it (#115, review I4). |
| `isRunning` | Another process may be saving a job with this status. |
| `filesOnStop` | This job files its findings at this stop. |
| `afterHuman` | Where a job goes on from `needs_human`: the reviewer if the code changed, else the worker. |
| `commitHandEdits` | Commits what a person changed by hand while the job waited (not CI, not a sandbox). |
| `fewFiles` | A short file list for a job note: the first 10 and a count. |
| `runTestsTidy` | Runs the test command, then undoes only the files the run changed or created. |
| `testOnce` | Runs the test command once for a commit (tidy), and notes test setup files the diff changed. |
| `openFixPr` | A fix job's PR while it is open, by its saved number. |
| `ciChecks` | The CI checks after an approving review. |
| `skipsPlan`, `skipsPush` | Whether a job skips the plan approval, or the push approval. A job from before the two flags skips both when it has `autoApprove`. A board job (`issue`) or fix job (`pushTo`) never skips, whatever it saved, unless a list run started it (`listRun`, #96) and that run is running (`listRunActive`), or it is a board job a person started for one issue with its own switches (`handPickedSkips`, #123; never a fix job). |
| `skipsPlanStep`, `skipsReviewStep` | Whether a job skips the planner step, or the reviewer step (ADR 0045). Never a CI job; the same `maySkip` rule as the approvals. A skipped plan also counts as `skipsPlan`: there is no plan to approve. |
| `ciProposal` | CI: the text of the Tier 2 proposal. |
| `pushOnce` | Pushes the reviewed commit and opens the PR, each at most once. A job whose origin is no GitHub host (`notOnGitHub`, #223) pushes and makes no PR call: no PR lookup, no PR. It saves `noPr` on the job. A PR fix job pushes only while its PR is open, never pushes again once it pushed that commit, and never opens a PR; a review fix then replies on its threads. |
| `handOff` | CI: writes the reviewed commit and the PR text to the hand-off folder. |
| `checkedPrBase` | Checks the branch that a human chose for the PR. |
| `commitStep` | Crew commits what a step left on the host, with no repo hooks (CI: `runHooks`). Moved from `src/flow.ts`. |

## src/flow-asks.ts

Park and ask (#101). See [Commands the gate could not check](how-it-works.md#commands-the-gate-could-not-check) and `docs/adr/0014-park-and-ask.md`.

| Name | Purpose |
| --- | --- |
| `parkOn` | After a worker or reviewer step: the commands it asked for, grantable or not, become the job's `pendingCommands`, and the note (after a note the step already left). Never for a CI job, a command a person denied or went on without (`ranByPerson`), or one this very step was granted. |
| `markEnvReaders` | After a step: its asks that the gate refuses before any grant (`beforeGrantsFor`) become ungrantable, `environment reader`, so no approve offers them (northernaut-pi 59840fb); the others that still read the environment (`secretReaderFor`) are marked `secrets`, and the note and the panel say they may print secrets (review N4). |
| `secretReaderFor` | Whether a command reads the environment, for that warning: only when loaded rules with what the layers need (59840fb) say so; no rules, older rules or an error mark nothing, so the person keeps the Approve offer. It allows nothing. |
| `parkNote`, `fenced` | The note of a parked job: the exact commands, one per line in a fence that none of them can close, shown with `shownCommand` and never cut (only a too-long one is), and what approve and reject do. The ones no grant can allow come in their own list, each with its reason: run it yourself, then approve to go on without it. |
| `GRANT_RISK`, `OTHERS_RISK` | What a grant allows (only the exact command) and runs, and the line for a board or fix job. The panel says the same words. |
| `workerStop` | Why a worker round stops: a base-branch merge stop first, then a park, then no commits. A parked round that made commits keeps `headAfter`. |
| `asksHash`, `asksArgs`, `checkAsks`, `MAX_RESULT_CHARS` | The short hash of the commands a parked job waits on (`none` when it waits on none); the panel's `asks` as `--asks <hash>`; and the check before `crew approve` changes anything, which also refuses `none` once the job is parked.. `MAX_RESULT_CHARS`: the longest `--result` text. |
| `fromHuman` | `crew approve` from `needs_human`: a parked job with a grant commits hand edits, then runs the refused role again with it. With nothing grantable it goes on as `afterHuman` says, and a review keeps its verdict only when the head is still the commit it reviewed and no `--result` came with the approve: the same round goes on from it, with no new step. A hand commit made during the park, or a result text, gets a new review. A `--result` text goes to the next worker or reviewer prompt. Moved here from `src/flow.ts`. |
| `isParked`, `rejectParked`, `denyFirst` | A job that waits on refused commands at `needs_human`; and `crew reject` of one, under its lock: the commands are denied, the reason kept for later prompts, and the job stays at `needs_human`. A job no longer parked on the commands the person saw makes `crew reject` refuse and change nothing. `denyFirst` makes that choice for `Crew.reject`: deny, refuse, or let reject cancel. |
| `tidyAsks` | A job that leaves `needs_human` waits on nothing; a cancelled or done job keeps no grant and no `--result` text. |
| `grantedTo` | The grant of one step: its job's `grants`, for that role and round only. Never in CI. |
| `endGrant` | When a step finished: the grant is cleared (the step it was for keeps it in `granted`), and a worker or reviewer step clears the person's `--result` text. |
| `warnUnchecked` | #69, at each step start: sets `gateWarning` when every command the gate cannot check will park the job (no Jev key and no allowed list, or an engine with no Jev), and clears it otherwise. The key (`knownJevKey`, else `hasJevKey`, which can block up to 10 s with a `CREW_PI` wrapper, 5 s without) is looked up only for a Pi job with no allowed list, never for CI, crew-plain or an engine with no Jev (#212). |

## src/step-guard.ts

A crew step may not run a command that acts for a person (#78, ADR 0025). Tier 2: it decides permissions. Crew cannot fully tell a step from a person, so it looks for every sign it can.

| Name | Purpose |
| --- | --- |
| `STEP_VARS` | The variables crew sets on every step (`CREW_GATE_LOG` among them) (`stepEnv` uses the same list). Any of them, even empty, marks a step. |
| `StepProbe`, `realProbe` | What the check reads about its process: a step above it. Tests inject their own. |
| `stepAncestor` | Linux: walks `/proc` up to init, for a process whose start environment has `CREW_ROLE`. Unknown on macOS and Windows. |
| `refusedInStep` | Refuses `PERSON_ONLY` and `issues --file` when a step variable is set, even empty; and `crew bench` and `crew precedents --remove` also when a step is above (Linux). |

## src/decisions.ts

Layer 1 of the layers before a person (#180, #208, ADR 0023): `<CREW_HOME>/decisions.jsonl`, one JSON line each, only appended.

| Name | Purpose |
| --- | --- |
| `Decision`, `DecidedBy`, `Outcome`, `DecisionRow`, `Precedent` | A line: the repo (the job's main checkout), the exact command, `granted` or `rejected`, by `person`, `judge` or `precedent`, the job and the time, and `sandboxed` for one given in a job that ran in the sandbox (#186 review I4; absent on every line written before); a job's `outcome` (`merged`, `rejected`, `reverted`) is a line of its own. A precedent is the person's latest answer on a command in a repo, with its job's outcome. |
| `decisionsFile` | The file's path. |
| `PERSON_ONLY` | The crew commands that act for a person (`approve`, `merge`, `run`, ...): a step gets none (`refusedInStep`), and no decision keeps one. Moved here from `src/cli.ts`. |
| `personOnly` | A crew command that acts for a person at a command position (after `;`, `&&`, `\|`, assignments and wrappers such as `env -u X`, `xargs -I {}`, `time -o f`, `npx`, `npm exec`, `node <path>/cli.ts`, `sh -c`, `env -S`): never kept, never the judge's to grant. Text that only mentions one (`git commit -m "crew run fixes"`) is not one. |
| `keepable` | A command crew may keep: the grant rules (trimmed, at most 2000 characters, no hidden character), no person-only crew command, and nothing `redact` would change (a secret). |
| `jobRepo` | The folder a job's decisions are kept under: its main checkout. |
| `precedentRepo` | One key per repo: git's top level, its real path, lower case on Windows and macOS; a line written before is keyed the same way when read. |
| `precedentId` | A precedent's short id for `crew precedents --remove`. |
| `keptOnApprove`, `keptLine` | What `crew approve` of a parked job keeps for later jobs (none with `--once`, for a CI or fix job), and the line it prints with the undo command. |
| `recordDecisions` | Appends the keepable commands as decided for a job's repo, marked `sandboxed` when the job ran in the sandbox (`sandboxCfg`). Never for a CI or fix job. |
| `recordOutcome`, `markReverted` | A job ended (`stopped`: done is `merged`, cancelled `rejected`), or was reverted: a line, only for a job that has decisions. |
| `listPrecedents` | The person's precedents, per repo and command, the newest answer first; a Remove drops what came before it. Judge lines never count. The panel lists them. |
| `precedentsFor` | What a new step may use: the granted commands (not from a reverted job, not one that reads the environment by the reader it is given, crew's `readsEnv` by default, at most `MAX_PRECEDENTS` and 32 000 characters; a `sandboxed` grant only when this step runs in a container with no network, `inSandboxNoNetwork`, review I4 and fix round 2 N3) and the rejected ones. |
| `layersRulesProblem` | Why the layers and Jev allow nothing without you, in plain words (no rules at `gateRulesRepo`, or rules older than 3d637f0; without the #53 checks it also says every read, grep, find and ls tool call is refused), or nothing. `crew status` and the panel's health check show it; the behaviour stays fail-closed (review N2). |
| `beforeGrantsFor` | Whether the gate refuses a command before any grant (`refusedBeforeGrants`), with the rules Pi runs, in the job's folder now; false with no rules or rules with no step 5. |
| `EnvReader`, `readsEnvAny`, `envReaderFor` | Whether a command reads the environment, for a layer that allows or denies with no person (#217): crew's `readsEnv`, the gate's `readsEnvironment` and its step 6 on disk in the job's folder (`readsEnvironFiles`), as `needsJev` asks them; an error is a yes. `envReaderFor` loads the gate rules Pi runs (`gateRulesRepo`); with none that load, every command is a reader (fails closed). `precedentsFor` and `judgeRefusal` take the reader as an argument. The judge, the precedents of a step and deny and continue use it. |
| `MAX_PRECEDENTS` | 50 granted precedents to one step at most. |
| `removePrecedent` | A person's Remove: a removal line; false when there was none. |

## src/flow-auto.ts

The parts of the layers before a person that need no model (#208, #179, ADR 0023).

| Name | Purpose |
| --- | --- |
| `autoAnswerOn` | The layers apply: `autoAnswer` (the folder's value, else the global one, else on) and a permission gate. The automatic answers that grant no command need only this, also for a CI or fix job. |
| `precedentsApply`, `judgeApplies` | Precedents: never a CI job or a fix job (someone else's PR). The judge: also never a board or issue job (it would read a stranger's text). |
| `logAnswer` | One line in the job's `answers`; with `call`, also a call for the summary. |
| `usePrecedents` | At each worker or reviewer step start: the repo's precedents, read fresh (with `inSandboxNoNetwork` for the sandbox-only grants), on the job (`precedents`) and the step (the granted ones, which `stepRequest` passes as exact grants). |
| `tryAuto`, `personAnswered` | Whether crew answers a cause itself now: once per cause until a person approves from `needs_human`. A second stop for the same cause goes to the person, and the first answer is marked `failed`. |
| `answersWorked` | At a push approval or a job's end: the open automatic answers worked, and go into the summary; a deny without you is there already, once (#221). |
| `toReview` | The worker round goes to the review at its head, saved (`denyAndGo`, `workerAgain`, skip mode). |
| `workerStuck` | The last three worker rounds all started at the head the job is at now, so another round changes nothing (ADR 0043). `workerAgain` and headless go-on (`goOnWhileOff`) stop there for a person, whatever the `retries` row says. |
| `workerAgain`, `reviewAgain`, `onJobBranch`, `baseAgain` | The automatic first answers: one more worker round for no commit (or the review, when the worker says `Task: done` and the branch has the job's work not yet reviewed at this commit, outside a test-fix round, #221), the reviewer again for no verdict (a new round, so a fresh session), the job branch checked out again, and for a base-branch hold what a person's approve would do (the resolve round, or one more merge). A conflict in a stop-list file stops at once. |
| `workerSaysDone` | The worker's own word (#221): the last non-empty line of its report (without its crew-issues block) when it is `Task: done` or `Task: not done` (markdown around it is fine), or nothing. A `Task:` line anywhere else is no word. |
| `denyAndGo` | Deny and continue (#221, layer 2): a worker round parked only on commands refused as unchecked (no `otherRefusals`: every refusal is an ask by its whole command; no Tier 2, crew-state or ungrantable refusal, fewer than `MAX_ASKS` asks, no Jev rating, no environment reader, no person-only command, not denied without you before), the worker not saying not done, a commit in the round (or done and work on the branch), and the stop list quiet on the diff. Only where `judgeApplies`. The commands join `deniedCommands` (no precedent), each gets an `auto` answer `denied without you` with its `command` and a summary call, and the review is next. |
| `denyId`, `undoDeny`, `undoDenyOf`, `takeUndos` | The undo (#221): a deny's id (12 hex characters, as an asks hash); `undoDeny` takes the command out of `deniedCommands` and marks its answer failed; `undoDenyOf` is `crew approve <job> --asks <id>`, now under the lock when no process runs the job, else sent (`sendUndeny`) to the one that does, which takes it at the top of its loop (`takeUndos`); then the job comes back with a note that says the undo is sent, not done yet. |
| `stopped` | A job stopped: its decisions get the outcome, and a stop that can wait is a call for the summary. |
| `filedCall` | Re-exported from `src/calls.ts`. |

## src/flow-judge.ts

Layer 2 (#208, ADR 0023): the judge, one model call with no tools before a park.

| Name | Purpose |
| --- | --- |
| `judgeGrant` | For a parked worker or reviewer step: checks what the judge may grant, the budget and the checkpoint action, makes the call (`tools: []`, `JUDGE_TIMEOUT_MS`, the cost on the parked step; on an engine that holds a step to its budget, reserved against the spending cap while it runs, #200), and on `grant` saves a checkpoint, runs the tests there when crew runs them, records the grant (by `judge`), and sets the same role in the next round with the grant. False: the job parks as before. At most `MAX_JUDGE_CALLS` per job. |
| `judgeRefusal` | Why the judge may not grant a command: no grant can allow it, it reads the environment (crew's and the gate's readers, `envReaderFor`, #217), it is on the stop list (`commandStop`), Jev rated it at or above `JUDGE_MAX_JEV`, or with no rating it is not one of the repo's own commands (`repoCommands`, `allowedCommands`). |
| `judgePrompt` | The judge's prompt, data only and fenced: the task, the plan, the diff, the commands with Jev's rating, and up to 20 of the person's earlier answers; a grant given in the sandbox only for a step in a sandbox with no network (`inSandboxNoNetwork`, fix round 2 N2). |
| `judgeModel` | The reviewer's model when it differs from the worker's, else the reviewer's fallback, else the worker's at a higher level (`higherLevel`); with why. With the job's model picks laid on (ADR 0037). |
| `judgeAnswer` | The answer, only as exactly `{ "decision": "grant" \| "ask", "reason": "..." }` (a fence around it is fine). |
| `checkJudged` | After the granted step: when crew runs the tests and they passed at the checkpoint, it runs them again; a failure restores the checkpoint and parks on the same commands, with both facts in the note. |
| `LayerCtx` | What the judge needs from the dispatcher. |
| `dropCheckpoints` | A job that ended (done or cancelled) deletes its checkpoint refs; a failure goes in the note. |
| `JUDGE_MAX_JEV`, `MAX_JUDGE_CALLS`, `JUDGE_TIMEOUT_MS` | 0.7, 3 calls, 2 minutes. |

## src/flow-pick.ts

| Name | Purpose |
| --- | --- |
| `pickModels` | The model picker's steps (ADR 0037), before a new planner, worker or reviewer step. The first pick, before the job's first such step, from the task. A later pick, before a new worker step only (`laterPick`): after the plan, and after each round that came back, with the plan and what came back as data. After a round that came back it also gets crew's facts (#414): the kind (the tests with the command and exit code, or the review with its `[must]` count), how many rounds in a row the last worker entry ran, the review text of the round before, the last worker step's gate lines (`envLines`) and the ladder of each tried entry (`ladderLines`); the worker's answer may name its `move`, which `parsePicks` checks against the last worker step's entry and the job keeps as `picks.move`. Every pick also gets each entry's past results in this folder and its cost rank (`readPickFacts`, from the job files the `pastJobs` reader gives; a read error becomes a "past results unknown" line, and the pick goes on). A pick after the plan also gets crew's count of the plan's files and of its Tier 2 files (#413, `planSize`; the Tier 2 count ignores `tier2Lifted`), so it needs the crew `home`. With `CREW_MODEL_ORCHESTRATOR` set, each pick first takes route advice (`routeAdvice`, ADR 0053): an exhausted provider's entries leave that pick's list, and the advice lines go to the picker as data. Nothing when no pick is due; else the step, and its picks merged on the job. A failed step or a bad answer records `problem`, keeps the models the roles had, and never stops the job. True when a step ran. |
| `nextPicks` | The job's picks after one more picker answer: the roles asked so far, each role's newest pick (a role the answer missed keeps its model), the first pick's lists, and when the pick ran (`after`, `round`). `pickModels` and `crew bench --picker` both use it (#373). |
| `cameBack`, `factsFor` | Whether the last round came back to the worker (its tests failed, or its review asked for changes), and what a later pick knows besides the task: the plan, and what came back with crew's facts (#414). Exported for `crew bench --picker` (#373). |

## src/pick-mode.ts

The model picker's pick mode (#381, ADR 0037). Pure, no imports but the type.

| Name | Purpose |
| --- | --- |
| `PICK_MODES`, `PICK_MODE_LABELS` | The three modes, the cheapest first (`cost`, `moderate`, `best`), and their names in the panel (`Cost effective`, `Moderate`, `The best`). |
| `checkPickMode` | A value as a mode, or the error "`<where>` must be one of cost, moderate, best". `where` is the settings key or the flag. |
| `pickModeArg` | The mode after `--pick-mode` on a command line; undefined with no flag. A missing or wrong value throws. |
| `pickRule` | The picker prompt's three-line rule for a mode. No mode is `best`: the rule of ADR 0037's update of 2026-11-16, word for word. `cost`: the cheapest entry that can do the task. `moderate`: the cheapest entry that will very likely do it right the first time, stronger for Tier 2 files, a plan that changes 6 files or more (#413; before the plan exists, judge the size from the task). A round that came back has its own rule (#414, `backRule`). `cost` and `moderate` also say that no past jobs is no evidence and not a reason to skip an entry (#411). |
| `pickModeWhy` | The picker step's `modelWhy`: `mode: <label> (ADR 0037)`. |

## src/pick-phases.ts

The picker's plan and review skips (ADR 0046). The rules of what it is asked, how its answer is read and which safety rules crew keeps. No I/O.

| Name | Purpose |
| --- | --- |
| `Phase`, `PickedPhases` | `plan` or `review`, and the picker's answer for each: `{ skip, why }`. |
| `phasesToAsk` | The phases still open for a job at its first pick: none unless the job saved `pickSkips` and may skip (`maySkip`, not CI, not `crew-plain`). A phase already skipped is not asked: the picker only adds skips. |
| `parsePhases` | The `phases` value of the picker's `crew-picks` object. A phase counts only when asked, with a boolean `skip` and a `why`; every other case adds to `problems`, never throws. |
| `applyPhases` | Sets `skipPlan` and `skipReview` from the answer. Never turns a skip off. A review skip is dropped, with a note, when the push approval is skipped too. |
| `phasePromptLines`, `phaseExample` | The picker prompt's lines for the phases asked, and the `phases` object of its example answer. |
| `pickSkipsArg`, `PINNED_PHASE` | `--pick-skips` or `--no-pick-skips` on a command line (true, false or undefined); both, or `--pick-skips` with `--no-skip-plan` or `--no-skip-review`, throws. `PINNED_PHASE` is that refusal, also used by `resolveRunOptions`. |

## src/model-picks.ts

The model picker's picks (ADR 0037), and each entry's past results (#374). Pure: `src/flow-pick.ts` runs the step and reads the job files.

| Name | Purpose |
| --- | --- |
| `routableChoices` | The `modelChoices` lists still to pick for a job: none in CI, once it has picks, once a work step ran (`ranWork`: lists added later never move a running job), or for a role its `--model` names. A `claude` job drops entries Claude Code would run at `:off` or `:minimal`; a list left with fewer than two is no choice. |
| `laterPick` | The later pick due before a new worker step, from the first pick's saved lists only (the gate proof saw them): for the worker and the reviewer once the plan exists, then for both each round that came back (the tests failed or the review asked for changes). None for a round that came back with no worker list, or for a job from before the lists were saved. |
| `parsePicks` | The picker's answer: exactly one `crew-picks` block of `{ role: { model, why } }`. A role is picked only for an exact list entry with a why; everything else adds to `problem`. Never throws. With a third argument, the worker entry that ran the round that came back (#414), the worker's optional `move` is checked against its pick (`checkMove`): a wrong move adds to `problem` and the pick stays; a right one is returned as `move`. |
| `pickedWhy` | A new step's `modelWhy` from the picks: who chose its model, or why the picker did not. A picker step's names the job's pick mode (`pickModeWhy`, #381). |
| `pastResults`, `PAST_PICK_JOBS`, `readPastResults` | One line per list entry for the picker's prompt (#374): of the last `PAST_PICK_JOBS` (20) done jobs of the job's folder (`jobRepo`, so a worktree job counts) created before the job, those with a done step of that role on exactly that entry (a fallback step counts for the model it ran on). For the worker and the reviewer: was the first review from that round an approve (`reviewVerdict` on `withoutFindings`; a person's approve does not count), the review rounds, and the role's cost on the entry, as means; the mean cost leaves out a job with a step of cost 0, a spend the engine did not measure, and says how many (#419), or is "cost unknown" when every job has one. A worker line also gives how many of its first reviews the same reviewers would approve at their usual rate in those jobs ("expected from those reviewers", #423), so a strict reviewer does not make a worker look weak. The planner gets the job count and the mean cost only (#412). "no past jobs" when none. `readPastResults` takes a reader for the job files: when it throws, one "past results unknown" line says why, so neither a job's pick nor `crew bench --picker` stops for a broken job file. |
| `costRanks`, `costLines`, `readPickFacts`, `CostRank` | Each entry's relative cost for the picker's prompt (#410). `costRanks` gives, for each role's list, a map from entry to `CostRank` (`rank`, `of`, and `median` or `above`/`below`), or `undefined` for an entry with no rank. The median is of the done steps of that role on exactly that entry, over every folder and job status, with a cost above 0 (#419: 0 is a spend the engine did not measure); an even count takes the mean of the two middle values. An entry with no step is placed just above the dearest lower level, or else just below the cheapest higher level, of the same model (`sameModel`); with none, or with no level, it has no rank. Equal medians share a rank. `costLines` turns that into the prompt lines: "cost rank 2 of 5, median $0.61 per step", "no steps yet: it costs more than X, the same model at a lower level", or "cost unknown". `readPickFacts` gives `past` (`readPastResults`), `entries` (`costLines`) and `ranks` (the `costRanks` map, for the ladder of #414; none when the job files are unusable) from one read of the job files, never counts the job's own steps, and on a read error gives the "past results unknown" line and "cost unknown" on every entry. A job file of the wrong shape is a read error too (`readJob`, #420), and the pick goes on. |

## src/route-advisor.ts

Optional route advice from [kogolar/model-orchestrator](https://github.com/kogolar/model-orchestrator) for the model picker (ADR 0053). `src/flow-pick.ts` calls it before each pick.

| Name | Purpose |
| --- | --- |
| `routeAdvice` | With `script` (the path in `CREW_MODEL_ORCHESTRATOR`), runs its `route` for each role in a pick that has an entry of a provider it knows: planner `architecture_refactor` and worker `coding` together, then reviewer `review` with `--author-provider` (the provider of the worker suggestion, from a provider that is not exhausted, else of `workerModel`; with no known author the reviewer is not asked), each with `--allow-provider` for the list's providers. Quota is per provider: an entry whose provider reports `exhausted` in any answer leaves every list of the pick, never a list's last entry. The first route candidate that is one of crew's entries (at the candidate's effort when that level is listed) becomes a suggestion line. Returns the lists and the lines for the picker. Unset `script`: the lists as they are, no lines. A failed run, unreadable JSON or a wrong shape: the list stays, and one line says why. Each line is cleaned (`cleanModelText`), then one line of at most 300 characters. |
| `modelFamily` | A crew entry's bare model id (no `provider/` prefix, no `:level`) and model-orchestrator's provider for it: `anthropic` is `claude`; `openai` and `openai-codex` are `codex`; `google` and `google-gemini-cli` are `gemini`; any other prefix has none. |
| `RouteRun`, `defaultRun` | How `routeAdvice` runs the script: the arguments (the script first) to stdout. `defaultRun` runs `python3` (`python` on Windows) without a shell, with a 30-second timeout, and also reads stdout from an exit 1 that printed JSON (`route` exits 1 when it selects nothing). |

## src/pick-back.ts

A round that came back picks the smallest move that fixes the cause (#414, ADR 0037). Pure: it imports `sameModel`, `levelOf` and types only. `src/flow-pick.ts` reads the job, `src/prompts.ts` places the lines.

| Name | Purpose |
| --- | --- |
| `PICK_MOVES` | The four moves of a later pick for the worker: `same`, `level`, `model`, `env`. |
| `ladder`, `ladderLines` | The two ways up from an entry on its role's list. Level up: the same model at the lowest listed level above. Model up: another model at its lowest level on the list; the nearest one that costs more when `costRanks` has a rank for the entry, else the first other model in list order. An entry at its top level has no level up. `ladderLines` writes one prompt line for each tried entry. |
| `envLines` | The last worker step's gate facts: commands and paths blocked or refused with the rule id, asks, refusals that cannot be granted, other refusals, and no new commit. At most three of each kind. One line that says so when there is none. |
| `backRule` | The decision rule of a round that came back: five rows (environment, small slip, reasoning gap, capability gap, same problem twice), the one-move line and the `move` instruction. The mode adds one `Bias:` line: `cost` prefers rows 1 to 3, `moderate` is the table as written, `best` may jump in row 4. No mode is `best`. |
| `SentBack` | What the prompt knows about a round that came back: the feedback, the entries tried, the review's model, crew's `facts`, the `env` lines, the `ladder` lines, and `previous` (the review text of the round before, null when it came back from the tests, undefined when no earlier round came back). |
| `backLines`, `backData` | The came-back lines before the lists (lead, facts, ladder, rule, the review's entry) and the data after the plan (gate lines, the round before, what came back), each fenced as data. |
| `checkMove` | The problem text when the worker's `move` does not fit its pick, else undefined. `level`: the same model at a higher level. `same` and `env`: the same entry. `model`: another model. A value outside `PICK_MOVES` is a problem too. |

## src/review-model.ts

| Name | Purpose |
| --- | --- |
| `stepModel` | A new step's model (#181): a reviewer on the model of a worker step of the job runs on the reviewer's fallback, else the planner's model or fallback, else the worker's fallback, with why (`modelWhy`); with none, on the same model at a higher level, and the job's PR body says so (`sameModelReview`). With `allowSameModelReview` (ADR 0037) it keeps the writer's model and the PR body says #181 is off. |
| `higherLevel` | `:high`, or one level above the model's own. |

## src/calls.ts

One summary instead of many calls (#182, ADR 0023). Crew has no channel beyond the panel and `crew status`.

| Name | Purpose |
| --- | --- |
| `CallKind`, `Call`, `callsFile`, `recordCall` | A call that can wait (a push approval, a finished job, filed ideas, a judge's grant, an automatic answer that worked), appended to `<CREW_HOME>/calls.jsonl` (the newest 1000 lines are kept). Never for a CI job. |
| `waitingCall`, `stopCallText` | Whether a stop can wait: a push approval of an `APPROVE` with no Tier 2, protected-file or push URL note, and a done job. Every other stop is a call at once. |
| `filedCall` | Records the issues one filing made as a call. |
| `Summary`, `SummaryReport`, `summaryReport`, `DEFAULT_SUMMARY_MINUTES` | Calls in fixed windows of `summaryMinutes` (60): the summaries that are due, when the next is, and the push approvals held for it. 0: none. |
| `summaryLines` | The `crew status` section. |

## src/git-checkpoint.ts

| Name | Purpose |
| --- | --- |
| `saveCheckpoint`, `CHECKPOINT_REF` | The tree (tracked changes and untracked files, not ignored ones), each file's bytes as they are (no `core.autocrlf` conversion, so a restore keeps line endings on Windows), as a commit on `refs/crew/checkpoints/<job>/<n>`, through a copy of the index: the branch, the index and the stash stay as they are. |
| `restoreCheckpoint` | The branch back to the checkpoint's parent and every file to the checkpoint; in a job worktree also removes untracked files it does not hold. |
| `checkoutBranch` | Back on the job branch (#179). |
| `branchTips` | Every local branch and its tip, at a worker or reviewer step's start: a left branch is put back only when the step moved nothing. |
| `dropRefs` | Deletes checkpoint refs; any other ref is refused. |
| `diffSummary` | The judge's diff: `git diff --stat` and the diff, cut. |

## src/flow-resume.ts

Moved from `Crew.approve` and `Crew.resume` (#394): `src/flow.ts` keeps the methods and their signatures.

| Name | Purpose |
| --- | --- |
| `ResumeDeps` | What the two functions need from the dispatcher: the store, the actions, the triage approve and `advance`. |
| `approveJob`, `resumeJob` | The bodies of `Crew.approve` and `Crew.resume`. |

## src/flow-rounds.ts

Moved from `Crew`'s loop (#394): the working and reviewing cases.

| Name | Purpose |
| --- | --- |
| `RoundDeps` | What a round needs from the dispatcher: the actions, the store, the test runner and Docker client, a role step, a stop, a proposal and the judge's context. |
| `workingRound`, `reviewingRound` | One pass of the working or reviewing case: the job to stop the loop with, or undefined to go round again. |

## src/flow-role-step.ts

| Name | Purpose |
| --- | --- |
| `pickFirst` | The model picker's steps before a new planner, worker or reviewer step (ADR 0037). The flow also calls it before it reads `skipsPlanStep`, so a job with `pickSkips` knows its skips first (ADR 0046). |
| `roleStep`, `RoleStepDeps` | Runs one role step, or continues it (moved from `Crew.step` for the file limit): its model (`stepModel`), the precedents and the branch tips at a worker or reviewer step's start, the fallback, and the ideas filed after it. A running step with a `planFix` goes on in its session with that message (`followUp` on the request: Pi continues the session, the durable engine submits it and counts only the spend above `countedUsd`, Claude Code `--resume`s), as the plan-shape answer does (#231). The model picker's steps run first (`pickModels`), and each step lays the job's current picks on a config with none, so a picked role always falls back to its own model; a later picker step (`pick`) has a session of its own (ADR 0037). |

## src/improve-cli.ts

| Name | Purpose |
| --- | --- |
| `improveMain` | `crew improve`: the job (with `--compact`, the latest replayable one by default), the run counts and the cap before it starts, then the result. Moved out of `src/cli.ts` for the file limit (#187). |

## src/precedents-cli.ts

| Name | Purpose |
| --- | --- |
| `precedentsMain` | `crew precedents`: the list, or `--remove <id>`. |

## src/flow-triage.ts

New job's duplicate check (#114, ADR 0018), with `triageNewJobs` or `crew run --triage`. It runs before any branch exists.

| Name | Purpose |
| --- | --- |
| `triageCandidates` | Origin's newest issues (50) and PRs (30), open or closed, and those GitHub's search finds for the longest words of the task's first line, once each. Crew reads them with gh itself (`searchIssues`): the step gets no gh. A failed call throws. |
| `parseTriage`, `TriageVerdict` | The triager's answer, checked as `parseFindings` checks issue blocks: exactly one `crew-triage` block, exactly `{ "duplicateOf", "reason" }`, and `duplicateOf` null or `#<n>` of an issue or PR crew listed from this repo. Anything else is a `problem`. The reason is cleaned (`cleanModelText`). |
| `triageStop`, `asks` | A duplicate: `cancelled`, with a note that names it; crew closes and links nothing. No usable answer: `needs_human` with `triage: "asks"`, so approve files the issue and starts. |
| `taskIssue`, `fileTaskIssue` | The task's issue (first line as title, the task as body, both cleaned), created with no label in the repo the PR will go to (`issueRepo`, from `prRepo`: gh's default repo, as `gh pr create`), then assigned to you there (`assignIssue`, `GhBoard.assign`). Each once: a retry does what is left. A failed call returns the `needs_human` stop that names it. |
| `runTriage`, `TriageRun` | The whole check, with the dispatcher's step (the job's cap, crew's spending cap and the fallback model rules apply) and stop. It resolves `issueRepo` first. A reject during the step returns before any issue or branch. Any failure asks a person. |

## src/flow-repro.ts

| Name | Purpose |
| --- | --- |
| `afterReproducer` | CI: after the reproducer's step, crew commits its test, which must be a new commit with nothing loose, and runs the tests, which must fail. Why the job stops, or nothing. Moved from `src/flow.ts` for its file limit. |

## src/flow-new-job.ts

| Name | Purpose |
| --- | --- |
| `StartSetup`, `addWorktreeMap` | The start options a triaged New job keeps until its setup runs (#114). A worktree job adds the worktree's own `risk-map.yml` to its saved globs, as a union, each side's built-in list when it has none (#159); the worktree side's globs are passed in, and undefined means no file there, so the built-in list. Past the gate's limits it throws, naming the PR branch's or the base branch's map (or its worktree setup), and the job is cancelled; any other error passes through as it is. `prepareWorktree` calls it before `git worktree add` with the map of the commit it will check out, so a refused map leaves no worktree and no branch, and again on the new tree, where a refusal removes both (#163). |
| `APPROVALS_IGNORED` | The note an issue or fix job gets when it was asked to run with approvals `list` (by the run or the settings): the mode never loosens a job that acts on other people's text and code. Shown at its first stop. |
| `StartOptions`, `newJob` | The options of `Crew.start`, and a new job's file before any setup, read from the main checkout; a CI job's Tier 2 globs also read the settings in crew's home (`tier2Globs`, ADR 0013). Moved here from `src/flow.ts` for its file limit. When the model picker will pick for the job (`routableChoices`, the first pick's own rule), it saves `pickMode`: `StartOptions.pickMode`, else `settings.json`, else `best` (#381). |
| `PICK_MODE_IGNORED` | The note a job started with `--pick-mode` gets when the picker has nothing to pick for it (off, no lists, or `--model` on every listed role), shown at its first stop with any other start note (#381). |
| `saveRepoCommands` | #176: the repo's script commands of the job's start commit (`repoCommandsAt`) go on the job as `repoCommands`, once. Not with `repoScriptCommands: false` in `settings.json`, and never for a fix job (`pushTo`): its start commit is the PR author's. |
| `prepareTree` | The job's branch, or its worktree (`worktree`), moved out of `Crew.setUp` for its file limit. A job asked for in your checkout gets a worktree too when `prepareBranch` returns a `StartAt` with a commit (#115): `baseRepo` is saved first, and the note becomes `startNote`, with what the worktree lacks when `.crew.json` sets no `worktreeSetup` or `worktreeCopy` (review I4). A worktree that cannot be made returns the note the job is cancelled with; a branch that cannot be made cancels the job, then throws. |
| `dropProofSkips` | Drops the skips that only the proof of the gate turned on (`skipsByProof`): in `afterBranch` when the proof fails in the job's tree, and in `runWithFallback` when a Claude Code step fails its live check (`gateUnseen`). A skip the person chose stays. |
| `afterBranch` | The end of `Crew.setUp`, once the branch or worktree exists, moved out of `src/flow.ts` for its file limit: the default skips that only the proof of the gate turned on are dropped when the proof on the job's engine (`jobGateProven`, with the models it runs on) fails in the job's tree, `saveRepoCommands` from the start commit, a conflict fix's `startSync` (#94), and a CI job's PR base and `baseSha`. Returns the note of a CI job with no test command. |

## src/flow-proposal.ts

Accept proposal (#137): `crew approve` of a board job that ended as `proposal`.

| Name | Purpose |
| --- | --- |
| `acceptProposal` | Under the job's lock: refuses a job that is not a board proposal (CI and local proposals are copied by hand) and `--base`, `--asks` or `--result`. Without `post`, it throws with the comment it would post and changes nothing. With `post`, it posts the plan on the issue, in the issue's repo (`issueRepo`), with the person's gh login (`commentIssueOnce`), marks the job `done` with `proposalUrl`, and removes the assignment crew made. |
| `proposalComment` | The comment: crew's line, the plan made safe as a filed issue is (`cleanModelText`: tokens, emails and home folders hidden, mentions and closing keywords broken, HTML comments dropped, at most 60,000 characters) then without link definition lines (also in a quote or a list item, read after the cleaning), which render as nothing, then the mark. |
| `proposalPreview`, `checkedComment` | `crew approve <job>` without `--post`: the comment it would post and the `--post` command, changing nothing (exit 0); undefined for a job that is no proposal. `checkedComment` does the checks both share. |
| `markProposed` | For `Crew.stop` and an accept: a job that becomes or was a `proposal` gets `proposed`, and a board job's issue goes into `<CREW_HOME>/proposals.json`. A record that cannot be written is said in the note. |
| `proposalMark` | The hidden mark that ends the comment, with the job id, so a second approve after a crash finds the comment and posts nothing. |

## src/proposals-left.ts

`<CREW_HOME>/proposals.json` (#137): `<folder>#<issue>` for each board issue whose newest job ended as a proposal. It outlives the job file. Written as `push-urls.json` is. The gate keeps steps out of it, as out of the rest of the crew home (northernaut-pi ab2a368).

| Name | Purpose |
| --- | --- |
| `leaveToPeople` | Records an issue: a board pass leaves it. |
| `leftToPeople` | The recorded issues of a folder. A file crew cannot read throws, naming it. |
| `takeBack` | A start of the issue (by hand, or a list run) removes its entry. A file it cannot read or write gives a warning, never a refused start. |

## src/base-sync.ts

A local job keeps up with its base branch (#131). See [When the base branch moves](how-it-works.md#when-the-base-branch-moves).

| Name | Purpose |
| --- | --- |
| `syncs` | Only local jobs sync: never a PR fix job or a CI job. |
| `MAX_SYNC_MERGES` | After this many merges in one job, a person decides on each more. |
| `unfinishedMerge` | Before `crew approve` commits your work: a merge with unresolved conflicts keeps the job waiting. |
| `abortSyncMerge` | `crew reject` aborts the merge crew started for a resolve round; a merge you started stays, and the note says so. |
| `startSync` | At the start: saves the commit the branch starts from as `syncedSha`. A conflict fix (`job.mergeBase`, #94, started from the loop's first planning step, also after a crash): fetches the base, starts the merge (conflicts left in the files, or a merge commit when it merges cleanly), saves it as worker round 1's resolve round and the merged base as `syncedSha`, and names Tier 2 files in the conflict in `reviewNote`. Returns why the job cannot start; the job is then cancelled. |
| `syncBase` | A sync point: fetches the base; merges it when it moved, or stops the job at `needs_human` on a conflict. |
| `beforeWorker` | Top of a worker round: starts the merge for the round that resolves a conflict, else a sync point after the first round. |
| `mergeRoundMessage` | The commit message that concludes a merge. |
| `workerRoundStop` | After a worker round: why it stops (no commits, an unfinished merge, conflict markers left: also a diff3 base marker, seven `\|`, and a lone `=======` in a conflicted file), or nothing. A conflict fix (#94) also saves its merge commit for the reviewer, and stops when a conflicted file ends up exactly as one side had it. |
| `afterSyncStop` | `crew approve` of a conflict stop: a worker round resolves it, or the review of a merge you made by hand. |
| `conflictFixMerge` | `crew approve` of a conflict fix (#164), after crew commits your hand edits and before it takes a parked step's grant: finds its merge commit again (`firstMerge`) and saves it for the reviewer's `git show --remerge-diff`, also after a round that stopped and you resolved by hand. With no merge commit (aborted, not committed, or rebased or squashed away), the job stays at `needs_human` with a note. |

## src/gate-log.ts

The permission gate's rule ids and log (northernaut-pi c189c06, ADR 0008 phase 2a and decision 7). Imports nothing of crew's own but types. `splitRule` (the ` [rule <id>]` suffix) is in `src/engines/refusals.ts`.

| Name | Purpose |
| --- | --- |
| `gateLogPath` | `<crew home>/jobs/<job id>/gate.log`, the job's `CREW_GATE_LOG`. |
| `prepareGateLog` | Creates the folder and an empty file before a Pi step (mode 0600), so a missing log afterwards is unknown and an empty one is a step with no shell command. Opens with `O_NOFOLLOW` (Windows: a link is skipped). False when it cannot: the step then runs without the variable and the step does not claim the log. |
| `appendGateLine` | One line of crew's own gate (the durable and Claude Code engines, #311), in the Pi gate's shape: the tool, the decision (`allow`, `refuse`, `judge-allow`, `judge-ask`), the rule of crew's own decision and the command cut to 120 characters. It writes only into the file `prepareGateLog` made: not through a linked job folder or file, never past `GATE_LOG_CAP`, and never a rule that is no rule id. False makes the step's counts unknown. |
| `GATE_LOG_CAP` | 1 MiB, where the gate stops writing. A log within 4 KiB of it may have lost lines, so its counts are unknown. |
| `RuleCounts`, `GateCounts`, `ruleCommands`, `ruleParkRate`, `addCounts` | Per rule: `allow`, `judgeAllow`, `judgeAsk`, `refuse`; a job's `commands` and `byRule`; the commands of a rule, the share of them refused or asked, and the sum of two counts. |
| `readGateLog` | A log's counts, or undefined (unknown, never zero; never throws): no file, a size near the cap, a cut-off or broken line, a line that is JSON but no object, a decision or rule id the gate does not write. An empty file is 0 commands. |
| `jobGateCounts` | A job's counts, unknown too when any step (done, failed or running) has no `gateLog` (its gate marker did not say schema 3 or later, or another engine ran it) or the job id is no job id. |

## src/engines/refusals.ts

Moved from `src/engines/durable-gate.ts`, which re-exports every name here. Imports only types, because the Claude Code hook's copy of `durable-gate.ts` imports it: `GATE_FILES` copies it into the step's folder.

| Name | Purpose |
| --- | --- |
| `splitRule` | A gate refusal note without its ` [rule <id>]` suffix, and the rule id. Only the end of the note counts, so a command that holds the text in the middle names no rule. No suffix (an older gate, crew's own copy of the rules): no rule, the note as it was. |
| `tier2Refused` | The path in the gate's Tier 2 refusal, so crew can stop the round (#99). It reads the note without the rule suffix. |
| `Refusals` | What the gate refused in one step, for both engines: the blocked commands (one line, 120 characters), the Tier 2 paths, the grantable and the ungrantable Jev asks (#101), what touched crew's own state, and `refusalRules`: the gate's rule id of each kept line, path and ask (at most 60), from the ` [rule <id>]` suffix. `add` takes `own` (`OwnRule`) for a refusal of crew's own gate. |
| `jevAsk`, `grantableAsk`, `MAX_ASKS`, `MAX_ASK_CHARS` | A refused Jev ask (#101), with the gate's `rule` when the note carried one; an ask can be granted when it is the gate's Jev reason and no `why` applies. With `own` (`OwnRule`) the rule is the one given and the text is not read for one. |
| `OwnRule` | A refusal crew's own gate made (the durable and Claude Code engines, #311): its text ends with the worker's command, so no rule is read from it (a command that ends with ` [rule x]` names none); `rule` is the one of crew's own decision. Without it the text is the Pi gate's note, whose own suffix is the last thing in it. |
| `shownCommand` | A command as a person reads it: a backslash as `\\`, newline, tab and carriage return as `\n`, `\t` and `\r`, anything else outside printable ASCII as `\u{hex}`. |

## src/store.ts

| Name | Purpose |
| --- | --- |
| `Store` | The logbook. `save` writes atomically, `load` reads one job, `list` reads all jobs, oldest first, `remove` deletes a finished job and its gate log folder (`jobs/<id>/`). `load` and `list` read each file with `readJob`. |
| `readJob` | One job file, checked (#420): it must parse, and have `id`, `status` and `createdAt` strings and a `steps` list. Else it throws one error that names the file and the missing fields. A bad file is not skipped: the job file is the only record that a board issue is taken (#79), so a job left out could start a second job for its issue. The picker reads such an error as "past results unknown" and "cost unknown" (`readPickFacts`). |
| `DELETABLE` | The statuses that `Store.remove` accepts. |
| `fromOthersIssue` | Other people wrote the job's issue: a board or issue job, not an issue crew opened for your own New job task (`issueOpened`, #317). Every trust check reads it: the skips, auto merge, the judge, `runTests`, the sandbox list, filing and the coach. |
| `holdsIssue` | A job that still holds a board or CI issue (it did not give it back): never deleted, so the issue is not started twice. |
| `givesBack` | A job gives its issue back when it is `cancelled`, or when a person accepted its proposal (`proposalUrl`, #137). `src/panel/ui/render.js` has the same rule. |
| `newJobId` | Makes a job id. |

## src/job-change.ts

A person's change to a job's pick mode (#381), with the cost cap's handover (#113): `crew resume <job> --pick-mode` and the panel's Change pick mode.

| Name | Purpose |
| --- | --- |
| `checkPickModeChange` | The new mode, checked before anything changes. Refused: a CI job (the picker never runs for it), a job that is done, cancelled or failed with no `resumeFrom`, and a job with no `pickMode` and no saved lists (no picker). |
| `takePickMode` | Takes a mode sent to this process (`takeSentPickMode`), checked again. True when it changed. Never throws: a refused value or a broken file is dropped with a message. `roleStep` calls it before each pick. |
| `takeSentChanges` | The cap (`takeCostCap` in drop mode) and the mode sent to a run, both taken. True when one changed. `Crew.stop` calls it. |
| `handOverResume` | `Crew.resume` with a cap or a mode, and `--cap-only` or a live run: both are checked before either is sent (a refused mode sends no cap), then `askCostCap` and the mode's own handover (send the file; with no lock holder, take it under the lock and save). The job as it will be, with both notes. |
| `takeResumeChanges` | `Crew.resume` in this process: what was sent to a run that ended first, then the new cap and mode, saved. The mode is checked before the cap is saved. |

## src/job-lock.ts

One process at a time moves a job: `<jobs>/<id>.lock`, which its holder touches every 5 seconds. A lock not touched for 30 seconds is stale. Crew never signals another process: a reject leaves `<jobs>/<id>.cancel` for the holder, and a new cost cap leaves `<jobs>/<id>.cap` (#113).

| Name | Purpose |
| --- | --- |
| `withJobLock` | Runs work holding the job's lock and keeping it fresh. The lock is written whole to a temporary file of its own and linked into place, which fails if a lock is there, so no process sees it half written (#239); on a file system without hard links it is created with `wx` as before. Removing the temporary file is best effort (a file Windows keeps open never turns a lock taken into an error, nor hides a held one), and a take removes that lock's temporary files a crash left more than a minute ago. A stale lock is taken over one process at a time, under `<id>.lock.takeover` (created exclusively; it looks at the lock again and removes it only if it is still there and still stale, never when it found no lock, as a lock another process created since would go (#239); a marker older than 1 s, left by a crash, is removed) (review: two takers never both hold it); a fresh one is an error. A lock file that does not parse is held for 2 s (a `wx` taker still writing it), then stale. It is released only if it is still ours. Known limits (`shortcut:` comments): a holder paused 30 s or more that comes back between the stale look and the remove loses its lock (the spending path's `stillHeld` fence catches it); with the `wx` fallback, a clock more than 2 s off on a network share, or a write that stalls past 2 s, makes a lock still being written stale; every link error but EEXIST falls back to `wx`. Nested calls in one process share it. |
| `stillHeld` | This process's token is still in a lock it holds: the fence a holder checks just before it commits a write; false once another process took over a lock that went stale while this one was paused. |
| `lockHolder` | The pid in a fresh lock another process holds (-1 when it cannot be read, or does not parse yet and is younger than 2 s), or nothing. The panel uses it to tell a running job from a stuck one. |
| `requestStop` | For `crew reject`: leaves the cancel request and waits until the holder lets go. |
| `cancelRequested`, `clearCancel` | Whether someone asked to stop the job, and clearing that request. |
| `askToStop` | Asks this process's own run of a job to stop (#138): `requestStop` leaves a job this process holds alone. A list run's driver uses it for the job it is still starting when a cancel comes. |
| `watchCancel`, `runWatched` | An AbortSignal for a step that fires on a cancel request, and a step run with it: the engine stops that step's process group. |
| `dropSentCap` | Removes a sent cap and a sent pick mode (#381); `crew delete` calls it. |
| `sendUndeny`, `takeUndenies`, `dropUndenies` | A person's undo of a deny without them for a job another process runs (#221): `<jobs>/<id>.undeny`, one deny id a line, one append each (two senders lose none). Taken once by the lock holder: the file is moved aside to `.taken` first, and a `.taken` a crash left is read too; a line that is no deny id is dropped with a message. `crew delete` removes both. |
| `sendCostCap`, `takeSentCap` | A person's new cost cap for a job another process runs (#113): `<jobs>/<id>.cap`, as the cancel request. The runner takes it once, at its next check. Writing the job file instead would be lost, because the runner saves its own copy after each step. |
| `sendPickMode`, `takeSentPickMode` | The same for a new pick mode (#381): `<jobs>/<id>.pick`, taken once, before the runner's next pick. A file that does not parse throws; `takePickMode` drops it. |

## src/lock-wait.ts

The one wait for a lock that another crew process may hold (#225): the checkout start lock and the spending reservations.

| Name | Purpose |
| --- | --- |
| `withWaitedLock`, `pause` | Runs work under `<dir>/<id>.lock`, the job lock's file lock, for the checkout start lock and the spending reservations. Waits while another crew process holds the lock and its heartbeat is fresh, however long, up to an optional `maxWaitMs`, then throws "crew waited <n> s for <lock> (<file>): another crew process (pid <pid>) holds it and keeps it fresh ..."; a stale lock (30 s) is taken over. A take that keeps failing for 2 s with no live holder (not a wait: a folder it cannot write, say) throws "crew could not take <lock> (<file>): ..."; a shorter failure (a holder that let go meanwhile, a create Windows refuses while the old file is being deleted) is retried. An error of the work itself is never retried. `signal` (a job's reject) ends the wait at once; the limits use `performance.now()`, so a clock set back does not stretch them; with no live holder the limit's error says so. `pause`: a wait a signal ends. |

## src/engine.ts

| Name | Purpose |
| --- | --- |
| `piArgs` | Builds Pi's arguments. Refuses MCP tools outside the Arc list, and a model name Pi would read as a flag (#82). |
| `isClosedPipe` | A write to a Pi that already exited (EPIPE, EOF or ECONNRESET on Windows, #82, and ENOTCONN on macOS): the exit code reports the failure, so the write error is ignored. |
| `PiEngine` | Runs one step as a Pi process, in `runStep`. Its constructor takes the command, the timeout and the variables to drop. A step with a sandbox gets `--no-approve` (#186 fix round 2 N1): Pi loads none of the checkout's `.pi` settings, extensions, skills, prompts or `mcp.json`, which a command in the container can write. |
| `killTree` | Stops a process and everything that it started. |
| `killOrphans` | Stops what an exited process left running. On Windows it rebuilds the tree from parent process ids, started after a given time. |
| `stepEnv` | The environment of one step, for every engine. It drops every `isLoginAccess` name (#209: the ssh agent, askpass and credential helpers) and `RIPGREP_CONFIG_PATH` (an rg config with `--no-ignore` would make Claude Code's Grep, in system-rg mode, read ignored files the gate counts as skipped), and sets `NO_GIT_LOGIN` for every step (#211: `GIT_CONFIG_PARAMETERS='credential.helper=' 'core.askPass=' 'http.extraHeader='` (review I3), `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`); crew's own push runs in crew's process and keeps them. `CREW_ALLOWED_COMMANDS`, `CREW_GRANTED_COMMANDS`, `CREW_TIER2_GLOBS`, `CREW_TIER2_EXCLUDE` (#143), `CREW_SANDBOX` and `CREW_SANDBOX_ROOT` come only from the request, never from crew's own environment; on Windows a name in another letter case counts as the same, for these and `dropEnv` (#82). With `scriptShell` (repo commands, #176) it sets `npm_config_script_shell` to `npmScriptShell` (with the base's `ComSpec` on Windows) and drops crew's own value in any letter case, spelled with `_` or `-`. Pi engine only: DurableEngine does not set it. |
| `NO_GIT_LOGIN`, `NO_GITHUB_LOGIN` | No git credential helper, askpass, `http.extraHeader` or prompt (every step), and no ssh key or agent for git (a step that drops tokens). The gate keeps copies for its class X check (northernaut-pi ADR 0008 decision 4.5): `tests/gate-env-parity.test.ts` keeps them equal. |
| `withoutGitLogin` | An environment with no `isLoginAccess` name (the ssh agent, `GIT_ASKPASS`, `SSH_ASKPASS`, git's config from the environment) and with `NO_GIT_LOGIN`: for the host test run (review I5), which runs worker code outside the gate. |
| `extensionArgs` | `--no-extensions` when `CREW_PI_NO_EXTENSIONS` is `1`. |
| `StepError`, `withCost` | A step's error that carries what the step cost before it failed (a timeout, a reject, a non-zero exit), from Pi's own events. `gateLog`: the failed step ran under a gate that wrote its log. `markerRefused`: crew refused the step for its start-of-session markers (#309). |
| `defaultPiCommand` | Pi's command when `CREW_PI` is not set: `pi`, `pi.cmd` on Windows. `PiEngine`, Jev's key lookup and the panel (`piCommand`) use it. |
| `defaultPiDir`, `gatePackageInstalled`, `gatePackageSources` | Pi's agent folder (`PI_CODING_AGENT_DIR`, else `~/.pi/agent`), whether its `settings.json` lists the northernaut-pi package, and those package sources. |
| `missingGate` | Why a step must not start: plain `pi` with no northernaut-pi package in Pi's settings. Not for `crew-plain` on purpose or a `CREW_PI` command of your own. |
| `SANDBOX_UNPROVEN` | Why `PiEngine` refuses a step that has a sandbox when `sandboxBashProven` fails in the step's folder (#186 review C1), for an explicit or a default sandbox: the step never falls back to the host, where bash would run with the allowed list. `prepareSandbox` throws it too, before Docker is asked (fix round 2 N4). | A sandboxed step also starts with `--no-extensions` and an explicit `-e` for the gate and sandbox-bash of the installed package (`sandboxExtensionArgs`), and is stopped, its process group killed, when the markers do not show that setup (`PiJsonCollector.refused`); the job fails with the reason and `crew resume` runs it again once fixed.

## src/pi-json.ts

Reads Pi's JSON event stream (moved from `src/engine.ts`, which re-exports `PiJsonCollector` and `parsePiJson`).

| Name | Purpose |
| --- | --- |
| `PiJsonCollector` | Reads Pi's event stream line by line (with a `MarkerExpect` it also reads northernaut-pi's markers: `markerProblem`, `refused`, `gateMarked`; ADR 0008). `push` takes output, `line` and `tool` read one event, and `result` returns the step's result. It keeps the cost, the last message, the tool calls, the blocked commands (120 characters) and the full ones a person may grant (`asks`). |
| `markerError` | A refusal for the step's markers as an error with `markerRefused: true`: `PiEngine` and `PiJsonCollector.result` throw it, and `runWithFallback` then sets the job's `gateUnseen` and drops the skips that only the proof of the gate turned on, as for a failed live check of a Claude Code step (#309). The mark counts, never the words. |
| `parsePiJson` | Reads a whole stream at once. |
| `textOf` | The text of a message's content. |
| `GATE_BLOCK` | How crew recognizes a gate refusal, tested on the note without its ` [rule <id>]` suffix. What it keeps of one is `Refusals` in `src/engines/refusals.ts`. `PiJsonCollector.gateLogs` and the result's `gateLog`: the one gate marker says schema 3 or later, so the gate wrote this step's commands to the job's gate log. |

## src/pi-markers.ts

The two start-of-session markers of northernaut-pi (ADR 0008 decision 6, #250). Pi puts each in the JSON stream as one `message_end` with role `custom`; crew reads only that event's type, role and `details`, never assistant text or a tool result.

| Name | Purpose |
| --- | --- |
| `SANDBOX_MARKER`, `GATE_MARKER` | The custom types `northernaut.sandbox-bash` and `northernaut.gate`. |
| `RESTRICTING_VARS`, `ADVISORY_VARS` | `RESTRICTING_VARS`: the variables crew sends whose silent loss would loosen a step, which the gate must echo with the count crew sent or the step is refused. Empty until phase 2 sends `CREW_COMMAND_RULES`. `ADVISORY_VARS` (`CREW_TIER2_EXCLUDE`): a gate that drops them only asks more, so a missing or silent gate marker is warned about once and the step runs (`PiJsonCollector.gateAdvice`, `warnOnce`). |
| `MarkerExpect`, `restrictingSent` | What a step needs from the markers (a sandbox marker; the restricting variables and their counts), and the counts read from the step's environment. |
| `GATE_LOG_SCHEMA` | 3: the first `GATE_RULES_SCHEMA` whose gate writes `CREW_GATE_LOG` and ends refusals with a rule id (northernaut-pi c189c06). The marker's new fields (`list`, `run`, `listLive`, `exposes`, `runsCode`, `rows`, `outside`, `off`) are not read: crew sends no `CREW_COMMAND_RULES` until 2b. |
| `Markers` | The markers of one run. `gateWritesLog`: exactly one marker, not failed, with a numeric `schema` of `GATE_LOG_SCHEMA` or more. `problem` gives the reason a run is refused, or undefined: for a sandboxed step exactly one sandbox marker with `active: true` before the first assistant `message_start` or tool call (`Markers.checkpoint`; none, two, `active: false` with its reason, or one that comes after the first tool each refuse); for a sandboxed step whose `--tools` has no `bash` (`MarkerExpect.noBash`) exactly one marker with `reason: "no-bash-tool"` and not `active: true` instead, since bash cannot run at all; for each restricting variable crew sent, one gate marker without `error` that echoes it (`set`, `sent` and `accepted` equal to the count) or "the installed gate does not report <field>". |
| `COMMAND_RULES_VAR`, `COMMAND_RULES_SCHEMA` | `CREW_COMMAND_RULES` is in `RESTRICTING_VARS`: it counts only when it holds block, ask, allow or outside rows (an `off` or `list`/`run` that an older gate drops only asks more). Schema 3 is the first gate that reads it (northernaut-pi c189c06). |
| `RulesSent`, `commandRulesSent` | What crew sent in `CREW_COMMAND_RULES`, counted from its own value (rows by `do`, outside, `off`, `list`, `run`). `Markers.problem` parks the step when the marker is missing or failed, says `rules` other than `ok`, has a schema below 3, or does not echo each count crew sent (`off`: accepted plus `offIgnored`); the text is "the installed gate does not report CREW_COMMAND_RULES". `outsideAllow`: the ids of the outside allow rows crew sent; `outside` is echoed when the marker's count plus its `rowsIgnored` is the count crew sent (northernaut-pi 8db78da). |
| `ignoredRows` | The marker's `rowsIgnored` (northernaut-pi 8db78da): the outside rows that are dead at the gate (an allow row that leads into a protected folder). Only an allow row crew sent may be there, each once; anything else is undefined and the step is refused, since ignoring an ask or block row would loosen it. A gate without the field ignores none. |
| `listRunNote` | A `list` or `run` the gate did not echo as sent: a warning (`PiJsonCollector.rulesNote`), the step runs, since that only asks more. With `list: 1` sent it also warns when the marker's `listLive` is not true, with the marker's `path` as the reason (a gate before 8db78da has no `listLive`; no marker read nothing). The Pi engine puts the text in `StepResult.gateNote`. |
| `listLiveNote` | With `list: 1` sent and the marker's `listLive` true: the line for the job page that says what a part may be: read-only, the marker's `listClasses` (northernaut-pi e9a7596, schema 4 or later; each of R, T, X once, any other letter dropped) as "listed R/T programs" ("rows you turned off excluded" when the step turned list rows off; none named when `BuiltRules.listLeft` is 0, every row off), and "your exact allowed commands" when the step sent allow rows. A marker with no classes or a schema below 4 gives the line that says to update. No warning: `PiJsonCollector.liveNote`, and the Pi engine puts it in `StepResult.gateNote` when `listRunNote` has nothing to say. |
| `NO_CLASS_X` | Added to the `listLiveNote` line when crew sent `run: 1` and a gate of schema 5 or later names no class X: the gate checks the step's environment, Pi's shell settings and sandbox-bash itself (northernaut-pi ADR 0008 decision 4.5) and does not say which check failed. |
| `isListId` | Whether a `turnedOff` id is an allow-list row of the gate (`list:<name>`). `commandRulesFor` ignores such ids when `gateList` is off, so they alone do not make an own job load the gate's rules; `commandRulesSent` counts them as `RulesSent.listOff`. |
| `warnNoGateMarker`, `warnOnce` | `warnOnce`: one line on stderr, once for the process for each key (by default the text); `more` adds text built only when the line is written (#339). `warnNoGateMarker(job, where)`: an older gate sent no gate marker; said once for each job (#309), and the step runs. `where` (`gateWhere`, #339) names the Pi and gate package the step checked. |

## src/engines/select.ts

| Name | Purpose |
| --- | --- |
| `createEngine` | Picks the engine: for a job, the one it saved (`job.engine`, #194; one this crew does not know is refused; a job saved before #194 follows `CREW_ENGINE`, never `settings.json`), else `opts.engine` (`--engine`), else `CREW_ENGINE`, else `settings.json` `engine` (#195, when not `--ci` or `improve`). Refuses `durable` and `claude` with `--ci`, and `claude` with crew-plain (`CREW_PI_NO_EXTENSIONS=1`) and for `crew improve`. `claude` is a `RouterEngine` over `ClaudeEngine` and `PiEngine`. |
| `jobEngine` | The engine function the CLI gives a `Crew` that runs many jobs (#195): each job's own engine, made by `createEngine` from its saved `engine`, with `ci` from the job and the variables `dropEnvFor` drops (`partsFor`, as `crewFor`), once per job for that Crew. |
| `engineKind`, `EngineKind` | The engine `CREW_ENGINE` names for a new job (unset: the `fallback` argument, else `pi`), which `newJob` saves as `engine`; any unknown value throws. |

## src/engines/claude-skills.ts

Skill and plugin folder checks for `ClaudeEngine` (#172, #195), moved out of `src/engines/claude.ts` for its file limit and re-exported there.

| Name | Purpose |
| --- | --- |
| `skillNames`, `describeSkill` | The skill folders in northernaut-pi's `skills/` (each with a `SKILL.md`, without `release`), and the one-line description from a `SKILL.md`'s front matter. |
| `checkSkills`, `unreadYaml` | The skill checks before a step: no skills folder inside the project (on the source, before anything is written), and, on the copy in the step's plugin (after the copy, before the spawn), for each file named `SKILL.md` in any letter case, the front matter found by Claude Code 2.1.319's own rule (a BOM stripped, `^---\s*\n([\s\S]*?)---`), which crew's line-by-line reading must find the same, or the step is refused (an unclosed one too). In the block, YAML syntax crew does not read line by line refuses the step (`unreadYaml`: an escape, a flow mapping or sequence, an explicit key, a tag, an anchor or alias, a merge key, a document marker), and so does the word `hooks` or `allowed-tools` (`allowed_tools`, `allowedtools`) anywhere, quotes removed. |
| `pluginFolderName` | A plugin folder's name (#195): `.claude-plugin/plugin.json` `name`, else the folder's basename. Throws when the manifest cannot be read or the name is not `^[A-Za-z0-9_-]+$`. |
| `allowedSkills`, `AllowedSkill` | Where each `claude.skills` entry comes from (#195), checked before a step writes anything: every `claude.pluginDirs` and `claude.skillDirs` folder must be a safe absolute local path that exists, not inside or around the step's project (when given) or `<CREW_HOME>`, not `~/.claude` (`userHome`) nor holding it, with no login or key file in it. `<plugin>:<skill>` is `skills/<skill>` of the plugin of that name (not `crew-roles` or `user`, no two alike); `user:<skill>` is in exactly one of `skillDirs` and `~/.claude/skills`. Each gets its copy's folder name, `<plugin>__<skill>`. |
| `copyAllowedSkills`, `copySkill`, `SKILL_COPY_LIMITS`, `FRONT_MATTER_KEYS` | Copies each allowed skill into crew's plugin (`copySkill`: each folder checked again, real path and inode, after its listing and after each file opens), sets the copy's front-matter `name` to its folder name, and checks the copy: regular files and folders only, each file read through a handle opened without following links, the same file `lstat` saw, one hard link, not executable (not checked on Windows); no `hooks`, `bin`, `.claude-plugin`, `plugin.json`, `hooks.json`, `.mcp.json`, `.lsp.json`, `node_modules` or login file; at most 200 entries and 1 MB. Then each `SKILL.md` of the copy through the skill check, whose front matter may hold only `FRONT_MATTER_KEYS`. Refuses a copy name another skill has. Returns the names `crew-roles:<copy>` and their `system.md` lines. |

## src/engines/claude-discovery.ts

Finds your own Claude Code skills, read-only (#346, ADR 0038). It reads `~/.claude/plugins/installed_plugins.json`, each `.claude-plugin/plugin.json` and each `skills/<skill>/SKILL.md`, and no other file in `~/.claude`.

| Name | Purpose |
| --- | --- |
| `discoverClaudeSkills`, `FoundSkill` | The skills in `~/.claude/skills` (`user:<skill>`) and in each plugin at the `installPath` that `installed_plugins.json` names (`<plugin>:<skill>`; an older version folder beside it is not read), each with its source, its one-line description and, for a plugin skill, its `pluginDir`. What it cannot read or must not offer (a broken `installed_plugins.json`, a plugin name that is not safe, a `SKILL.md` over 1 MB, which is not read) is an entry with a `problem`: listed, never added. It never throws. |

## src/engines/claude-allowlist.ts

The one check of your Claude Code skills allowlist (#346, ADR 0038). The panel's save, each skill's status in Settings and the System tab's `Claude Code skills` row all call it, so they cannot disagree.

| Name | Purpose |
| --- | --- |
| `dryRunAllowlist` | Runs what a step runs on the whole allowlist: `checkClaudeSettings`, `allowedSkills` (the folders) and `copyAllowedSkills` (a copy of each skill) into a temp folder it deletes, with `SKILL_TOOLS`. Returns the skill names; throws the first problem. A skill whose `allowed-tools` names a tool not every role has is refused with "not every role has <tool>". |
| `SKILL_TOOLS` | The Claude Code tools every role with tools has, in common (`Read`, `Glob`, `Grep`, `Skill`). |

## src/engines/claude.ts

The Claude Code engine (#172, #195, ADR 0021), opt-in with `engine: "claude"`, `--engine claude` or `CREW_ENGINE=claude`, local jobs only.

| Name | Purpose |
| --- | --- |
| `defaultClaudeCommand` | The Claude Code command when `CREW_CLAUDE` is not set: `claude`; on Windows the first `claude.exe` (native installer) or `claude.cmd` (npm's shim) on `PATH`, since spawn does not try `PATHEXT`; neither found: `claude.exe`. |
| `UNCHECKED` | What a Claude Code step cut off after its session started says (a timeout, a kill, Claude Code exiting with no result, or an attempt crew never saw end, marked by `attempt-open` in the step's folder: refused as `crashedAttempt`, and `runWithFallback` runs the step again at once, with a call in the summary): the words of `LIVE_CHECK_FAILED`, so the job keeps no proof of the gate (fix-INT1). |
| `ClaudeEngine` | Runs one `anthropic/*` step as a `claude -p` process (`CREW_CLAUDE`, else `defaultClaudeCommand`; a `.cmd` through `cmd.exe /d /s /c`), the prompt on stdin. Refuses a sandbox step, a step with no budget or none left, skills that could run code past the gate, your allowlisted skills' folders that `allowedSkills` refuses, a step with no login where it can see one (`hasClaudeLogin`; `ANTHROPIC_API_KEY` counts). At each attempt it writes the step's folder, `<CREW_HOME>/claude-steps/<session>/`, fresh: the gate's snapshot in `gate/` (the hook, `claude-gate.ts`, `claude-read.ts`, `durable-gate.ts`, `env-readers.ts`, `gate-probes.ts`, `refusals.ts` and northernaut-pi's `gate-rules.ts`, checked with `loadGateRules`, and a `package.json` that makes them modules), `settings.json`, `mcp.json` (no servers), the skills plugin `crew-roles-plugin/` (northernaut-pi's `skills/` without `release`, or the step's `skillsDir`, and the copies of your allowlisted skills, `copyAllowedSkills`; the folder is deleted when the step ends), `system.md` and an empty `gate-log.jsonl`. The `session` marker is written when the stream's `init` event arrives. A resume with no marker (the cut-off attempt never reached `init`) starts again with `--session-id` and the step's whole prompt (`startPrompt`); if Claude Code says that session is already in use, it runs once more as `--resume`. A timeout, a reject or a stop of the collector kills the process tree (`killTree`). A step with no result has an unknown spend: it counts its whole budget (`budgetUsd`, the cap Claude Code was held to), so repeated resumes cannot spend more than is left. One that ended before the stream's `init` event (an exit, an abort, the in-use refusal), or a `claude` that does not start, reached no model and counts nothing. `configDir` is `<CREW_HOME>/claude`. Before the spawn it starts the step's Jev broker (`stepBroker`, #205) and gives the hook `CREW_JEV_CHANNEL` and `CREW_JEV_TOKEN`; it stops the broker after the step. With no Jev it adds `withJevNote`'s line. `jev`: tests give a fake. |
| `RouterEngine` | `CREW_ENGINE=claude`: `anthropic/*` steps to `ClaudeEngine`, every other model to `PiEngine`. `holdsBudget` is true for `anthropic/*` (#200). No sandbox (`sandbox` false). Both engines ask Jev (#205). |
| `claudeArgs` | The arguments: `-p --verbose --output-format stream-json --include-hook-events`, `--model` and `--effort`, `--restricted --permission-mode dontAsk --permission-prompts none --no-chrome --strict-mcp-config --mcp-config`, `--tools`, `--settings`, `--plugin-dir` (crew's plugin only; no `--add-dir`, #195), `--append-system-prompt-file`, `--exclude-dynamic-system-prompt-sections`, `--max-budget-usd` (rounded down to the cent; under $0.01 or no number refuses), and `--session-id` or `--resume`. Path values pass `SAFE_PATH`, the rest `SAFE_ARG`. |
| `claudeModel`, `claudeTools`, `CLAUDE_TOOLS` | `anthropic/<model>[:<level>]` as `--model` and `--effort` (`:off` and `:minimal` are refused), and crew's tools as Claude Code's (`read` is `Read,Glob,Grep`; `grep` `Grep`; `find` and `ls` `Glob`; `bash`, `edit`, `write`), plus `Skill`; a role with no tools (the picker, the judge) gets none, not even `Skill` (#356). Arc's MCP tools are left out; any other name is refused. |
| `claudeSessionId` | A stable UUID for crew's session id: SHA-1 based, laid out as version 5. |
| `claudeSettings` | The settings file: the PreToolUse hook on every tool (matcher `""`, exec form with Node and the snapshot's hook, `timeout` 30, `onFailure: "block"`), `disableBundledSkills`, `disableSkillShellExecution` (a skill's inline shell would run with no tool call), and Claude Code's built-in plugins a step does not need turned off. |
| `claudeEnv` | The step's environment: `stepEnv`, less every `CLAUDE_*` (but `CLAUDE_CODE_GIT_BASH_PATH`), `ANTHROPIC_*` (but `ANTHROPIC_API_KEY`), `CLAUDECODE` and `CREW_CLAUDE_*` of crew's own, and every secret but `ANTHROPIC_API_KEY` (`withoutSecrets`, #205), plus the setup reductions and what the hook reads. Throws when `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX` or `CLAUDE_CODE_USE_FOUNDRY` is set. |
| `checkSkills`, `unreadYaml`, `allowedSkills` | Re-exported from `src/engines/claude-skills.ts`. |
| `claudeLoginHint`, `hasClaudeLogin` | The instruction for a login in crew's folder (`CLAUDE_CONFIG_DIR=<CREW_HOME>/claude claude`, then `/login`), and whether the folder has `.credentials.json`, by its existence only (on macOS undefined: the Keychain holds it). |

## src/engines/claude-gate.ts

Crew's gate for one Claude Code tool call. It imports only `node:` modules, `claude-read.ts` (the `Read`, `Glob` and `Grep` checks: `readToolDecision`, with `realOf` and `globMatches`) and `durable-gate.ts` (which imports `env-readers.ts`, `gate-probes.ts` and `refusals.ts`), so the step's snapshot runs from the crew home (a fence test checks it).

| Name | Purpose |
| --- | --- |
| `claudeDecision` | Why crew refuses a tool call, or undefined. A working folder other than the project is refused. `Bash` goes to `gateDecision` as `bash`, after `startsAgent`; `Edit`, `Write` and `NotebookEdit` as `edit`/`write` with `file_path`/`notebook_path`; `Read`, `Glob` and `Grep` must read inside the project or crew's skills plugin (through symlinks; `~` is the home folder; any `..` in a pattern or glob is refused, and a brace group only passes when it is not nested and every alternative is non-empty, has no `/` or `\`, and does not start with `.`, `~` or a drive), and get the crew-state check unless they read the plugin only, then go to `gateDecision` as Pi's `read`, `grep` and `find` for each folder they read (northernaut-pi 3d637f0: a home credential file, a git config file with a token URL, a grep that reaches a credential file in the project; 89befc8: also a project credential file read, a process environment file, tokens in nested clones); a `glob` that is not a string is refused; a `Grep` whose `glob` has a positive part goes as Pi's `find` (crew state and the home rule: from northernaut-pi #55 Pi's `find` gets only the home rule), then to `toolReadsCredential` as Pi's `grep` with `crew` false (the grep's other checks: a git config file with a token URL at or below the path, a process environment file, the path itself a credential file; `crew` false leaves out only its walk), and its one walk is crew's, with the call's resolver: once a glob is positive, rg reads exactly the files whose last matching glob is positive, ignored and hidden ones too, so a credential file counts when the globs name it, by base name (`grepFilters`: each part split as Claude Code splits it, at spaces and at commas in a part with no braces, braces expanded, as grep `--include`/`--exclude` filters where the last match wins; a glob with a `/` counts by its last segment when positive and never when negative; a part fnmatch may read otherwise than rg counts as `*` when positive and is dropped when negative; fails closed); a glob with no positive part leaves rg's own rules, the gate's grep walk, with no `glob` in its input (the rules, northernaut-pi 89befc8, would read the whole string as one positive glob and walk only what it names); `Skill` loads only crew's skills, by full name. Every other tool: "tool not allowed in a crew step". |
| `claudeVerdict` | `claudeDecision` with the rule that decided (#311): `gateVerdict`'s for a command or a file change, `credential` for a refused read, `nested-agent` (the command names an agent), `unchecked-expansion` (shell syntax crew does not read for an agent, #337), `skill` and `tool` for this gate's own refusals, `unchecked` for a call it cannot check, `none` for an allowed call no rule names. The hook writes it to its log line (`rule`; `jev` when Jev rated the command). |
| `stepAllows` | The `allows` check of `ClaudeJsonCollector`, built in crew's process from the step's environment and gate rules: true when `claudeDecision` would allow the call from the project folder. A broken environment or rule is false (fails closed). |
| `startsAgent` | Why a Bash command may start a nested agent, or undefined: it names `claude` or `pi` as a word, also behind `!`, `:`, `+`, `,`, `@` or `=` (a git alias `!claude`, `vim -c ':!claude'`, `less +!claude`), as a glob that matches one (a word is a glob only with `*`, `?` or a `[` with a `]` after it), or Claude Code's package ("names a nested agent (claude or pi)"); or it uses shell syntax crew cannot follow, named in the refusal ("uses a backtick, an extglob, a $ expansion, a brace group or a bracket expression (`[^`, `[[`, `[]`), which crew cannot check for a nested agent"). Never allowed, also not by a grant. A plainly read-only command is not refused; with the project root (`claudeDecision` passes it), also a read-only compound one (`readOnlyCommand`). |
| `contextFromEnv`, `ClaudeGateContext` | The hook's lists from the step's environment, parsed as the Pi gate parses them (`CREW_ROLE`, `CREW_ALLOWED_COMMANDS`, `CREW_GRANTED_COMMANDS`, `CREW_TIER2_GLOBS`, `CREW_TIER2_EXCLUDE`, `CREW_HOME`), and `CREW_CLAUDE_ROOT`, `CREW_CLAUDE_PLUGIN` and `CREW_CLAUDE_SKILLS`. A missing value throws, so the hook denies. |
| `gateMark`, `markedId` | The mark the hook puts at the end of its answer's reason (` (crew gate: <tool_use id>)`), and the id a hook answer's stdout carries in it: how `ClaudeJsonCollector` sees, in the stream's `hook_response` events, that the hook answered a call before it ran. |
| `gateLogLine`, `GateLogLine` | One line of the gate log: the tool_use id, the tool, allow or deny, the reason, and a Bash command trimmed and cut to `MAX_ASK_CHARS` + 1 with `tooLong`. `jev`: Jev's rating (`logRating`), or `"unavailable"`, for a command Jev was asked about (#205). `input`: `inputDigest` of the input the gate decided on (#195). `rule`: the rule of crew's own decision (`loggedDecision`), never read from `reason`, which ends with the command (#311). |
| `inputDigest` | A tool call's input as the SHA-256 of each top-level value's JSON with sorted keys (`""` for an input that is not an object), without the path keys `file_path`, `notebook_path` and `path`: 2.1.319 rewrites file paths before its hooks, and the gate decides on the resolved path. |
| `logRating` | A rating to 3 decimals for the gate log, never rounded across `JEV_THRESHOLD` (0.2996 is 0.299). |
| `JEV_HOOK_TIMEOUT_MS` | 12 s: how long the hook waits for the broker (a turn in its queue and Jev's 5 s), inside Claude Code's 30 s hook limit. |
| `jevMac` | HMAC-SHA256 under the step's token of `nonce`, the command and the answer: the broker signs each answer, the hook checks it. |
| `jevChannelFromEnv` | The step's Jev broker from `CREW_JEV_CHANNEL` and `CREW_JEV_TOKEN`, or undefined (#205). |
| `askJevBroker` | Jev's rating from the broker over `node:net`: one command (cut to `JEV_MAX_CHARS`), the token and a random nonce on one line, one reply. Undefined for no channel, a refusal, an error, a reply that is no probability, a missing or wrong MAC (`jevMac`), or no reply in 5 s. |
| `withJev` | The Pi gate's last rule in the hook: a `Bash` command `claudeDecision` refused as unchecked (`needsJev`) goes to the broker, and `jevDecision` gives the answer. Every other refusal, and a step with no broker, stays as it is. The hook passes its gate rules, so `needsJev` asks their `readsEnvironment` too. |

## src/engines/claude-read.ts

Crew's checks for Claude Code's `Read`, `Glob` and `Grep`, moved out of `claude-gate.ts` (it stays under 400 lines). It imports only `node:` modules and `durable-gate.ts`, and is part of the step's gate snapshot.

| Name | Purpose |
| --- | --- |
| `readToolDecision` | The `Read`, `Glob` and `Grep` part of `claudeDecision` (see its row): inside the project or crew's skills plugin, globs crew can check, then the gate's checks for Pi's `read`, `find` and `grep`, and crew's glob walk for a `Grep` with a positive glob (`grepFilters`). Each path is first taken as Claude Code reads it (`claudePaths`: trimmed, `~` and `~/` expanded, resolved from the project, NFC) and as written, when the two differ; both are checked, and the rules get the absolute path, which `piPath` does not rewrite (review C1 of #243). When a link inside the project leads elsewhere, the link's real target is checked too: the rules do not follow a link to a git config with a token URL (review U1, northernaut-pi #70). Then a path the rules would rewrite (`PATH_REWRITES`: `*`, `?`, `[`, `{`, the Unicode spaces `piPath` makes a plain space, a leading `@`) is checked as written instead of by the rules' read, grep and walk checks (`literalPathHit`, review I2 of #243, northernaut-pi #67: the rules read a tool path as a glob, so `app/[slug]/.env` was checked as `app/s/.env`): a folder as Pi's tool on `.` from its real path (a `Grep` with a positive glob: grep's other checks with `crew` false, then crew's walk of `.` with its filters), a file as Pi's tool on its name in its real folder, as given and as its link's target; a file name with a glob character counts when it may be a credential name (`.env*`, `.npmrc*`). So `Read app/[slug]/.env` and `Grep` of `app/[slug]` with a `.env` there are refused, and `app/[slug]/page.tsx` runs. |
| `placeOf` (internal) | Where a read path lies: under the project root as written or under the root's real path (`realOf(ctx.root)`), and its own real path under the root's real path (#255). A root reached through a link, a junction, an 8.3 name or macOS `/var` so lets a link's real target count as inside; a target outside the root's real path is still refused. The check that a link adds nothing compares the two paths as written; on Windows a difference in letter case only adds the real path to the checks, and the folder compare (`path.relative`) ignores case there (#260). |
| `PI_READ_TOOLS` | The Pi tool each reads as: `Read` is `read`, `Grep` is `grep`, `Glob` is `find`. `claudeDecision` sends these three tools here. |
| `realOf` | A path through its symlinks: the real path of the deepest folder that exists, with the rest as given. `claudeDecision` compares the hook's working folder with it. |
| `WALK_SKIPPED` | The folders the pinned rules' walk never enters (`node_modules`, `.git`; a test keeps it equal to northernaut-pi's `WALK_SKIP`). A `Grep` whose positive glob part can name one (`*`, `n*`, `.*`, `src/**`) is refused as uncheckable: rg's positive glob lets rg in past .gitignore, and Claude Code's own `!.git` comes before your globs (review I1 of #243). `*.ts` and `src/*.ts` still run. |
| `globMatches` | A glob word as bash matches a name (`*`, `?`, `[...]`, `[!...]`), case-insensitive; a glob that does not compile counts as a match (fails closed). `startsAgent` uses it. |

## src/engines/claude-gate-hook.ts

The PreToolUse hook as a program: the call on stdin, the decision on stdout. It loads the gate rules next to itself, so only the snapshot runs (in `src/` it denies). It writes the log line before an allow; an allow that cannot be logged is a deny. An allow exits 0; a deny or any error prints the deny, its reason also on stderr, and exits 2. No exports.

## src/engines/claude-json.ts

| Name | Purpose |
| --- | --- |
| `ClaudeJsonCollector` | Takes crew's plugin folder, its skills and an optional `allows(tool, input)` (`expect`). Reads Claude Code's NDJSON stream line by line: `sessionStarted` (the `init` event), every `tool_use` id (a subagent's too), crew's hook answers (`hook_response` events of `PreToolUse` with the hook's mark, `--include-hook-events`), and the `result` event. While the step runs it calls `onStop` (ClaudeEngine kills the step) at the first `tool_result` whose call the hook did not answer before it (the message names the tool; for an `is_error` result it also carries the text on one line, cut to 200 characters, and for any other result no text, since that may be file contents), unless the call never ran (#266, #287, #320): an `is_error` result whose whole content is one `<tool_use_error>` wrapper with no inner tag, for a call the stream showed, with no hook answer. That holds for every tool, except `Edit`, `Write`, `NotebookEdit`, `Read`, `Glob` and `Grep`, whose refusals read the host file system before the hook: those are exempt only when `allows` returns true (missing, false or a throw stops the step). One more case (#320, #325): an `Edit` whose message starts with "String to replace not found in file" or "Found <n> matches of the string to replace, but replace_all is false." is also exempt when `allows("Read", { file_path })` returns true, since that message shows only text the step may read (a Tier 2 file that Edit may not change); a path outside the project, crew's state and credential files stay stops. An answered call, an unmarked answer and a hook that started and never answered stay stops. It also stops the step at any other block type ending in `tool_use` (`server_tool_use`, `mcp_tool_use`). It also stops the step at an `init` event that lists another plugin than crew's (at its folder) and the kept built-ins, or a skill crew did not put in its plugin (2.1.319's `doctor` is expected), at any hook event but `PreToolUse`, and at a `PreToolUse` answer with no crew mark; `result` refuses a started `PreToolUse` hook crew never answered (#195). A line over 5 MB fails the step. `result` checks the gate log: a `tool_use` with no line fails the step ("the permission gate did not see N tool calls"), and so does an allowed call whose input in the stream, through `parsedInput`, is not the one the gate logged (`inputDigest`, #195); `error_max_budget_usd` is over budget, never a fallback; "Not logged in" is the login instruction; any other error is a `StepError` with `stopReason` "error" and `modelError`; no `result` event means the spend is unknown. The refusals come from the log's denies, through `Refusals`, never from tool result text. |
| `parsedInput` | The model's input as 2.1.319 parses it before its hooks: its boolean fields (`"true"`/`"false"`) and number fields (numeric strings) for Edit, Bash, Read and Grep, and Edit's `replace_all: false` default. |
| `parseGateLog` | The gate log's lines; one that does not parse counts for nothing. A `rule` that is no rule id is dropped. |
| `copyGateLines` | After a Claude Code step (also a failed one), the step's `Bash` lines go from the hook's log into the job's gate log (`appendGateLine`): `judge-allow` or `judge-ask` with Jev's rating, else `allow` or `refuse`, each with the hook's own rule. True when every line is there: `ClaudeEngine` then marks the step with the gate log evidence (`gateLog`), so the job's counts are known (#311). |

## src/engines/durable.ts

| Name | Purpose |
| --- | --- |
| `durableStepEnv` | A durable step's command environment (#206): `stepEnv` with no secret (`withoutSecrets`). Every command runs in it alone, never inheriting crew's process environment. |
| `DurableEngine` | Experimental engine on Pi Durable, for local jobs. See `docs/adr/0003-durable-engine.md`. It refuses to start a step when the northernaut-pi gate rules are older than ab2a368 (any name in `GATE_RULE_NAMES`, or `FS_BUDGET`, missing), or not found. A command the rules leave unchecked goes to Jev in-process (`askJev`, `jevDecision`, #205). |

## src/engines/durable-gate.ts

| Name | Purpose |
| --- | --- |
| `GateRules`, `GateInput` | Types: the rules of the permission gate (northernaut-pi ab2a368 or later), and one tool call, with its grants and the settings' Tier 2 globs. From GATE_RULES_SCHEMA 6 (northernaut-pi ADR 0010, crew ADR 0048) also `nestedRepoCommand` (rule `nested-repo`, #335) and `worktreeDelete` (rule `worktree-delete`, #389), which `gateVerdict` calls when the rules have them. |
| `GATE_RULE_NAMES` | The functions and the class of the gate rules that `DurableEngine` and `ClaudeEngine` need before they start a step (`shellWords` for the Claude Code gate's nested-agent check, #172). |
| `Tier2Extra` | Crew's changes to the gate's Tier 2 list, as the gate's `Tier2Extra` (a plain list adds; `{ add, exclude }` also leaves built-in entries out, northernaut-pi ADR 0004). |
| `readOnlyCommand` | `isReadOnly` as the Pi gate calls it, `isReadOnly(command, cwd, bash, platform, fsr, true)` with this call's resolver and `crew` (`bash` true for the bash tool, false for PowerShell; a read-only compound command, ADR 0007; `crew`: a recursive read that reaches a credential file in the project is not read-only, northernaut-pi 6438b4f). Rules with no resolver check (`takesResolver`), no `crew` (`takesCrew`) or no #53 checks (`checksCredentialLeaks`, 3d637f0) give no read-only shortcut: the command goes on to the Tier 2, allowed and Jev checks (fails closed). So Claude Code's `cd "<project>" && cat package.json` is a read, not a Tier 2 refusal. |
| `LAYER_RULE_NAMES`, `missingLayerRules` | What the layers and Jev need of the rules beyond the gate contract (northernaut-pi 6438b4f: `recursiveCredentialRead`; 3d637f0: `CREDENTIAL_RULE_NAMES` too), and what a module lacks of it. |
| `missingGateRules` | What a loaded gate-rules module lacks of the ab2a368 contract (`GATE_RULE_NAMES` and `FS_BUDGET`). `DurableEngine` and the panel's health check use it. |
| `loadGateRules` | Imports a northernaut-pi `extensions/lib/gate-rules.ts` and checks it with `missingGateRules`; throws when the file is missing or lacks a rule. `DurableEngine` and `repoCommandsAt` (#176) use it. Moved here from `src/engines/durable.ts`. |
| `gateDecision` | Runs the rules on one tool call (with the caller's resolver `fsr` when it passes one, else a new one), in the Pi gate's order for a crew role: crew's state by resolved path (`crewStateHit`) for every tool; then outbound, dangerous, read-only, outside and Tier 2 paths (`outsidePathsInCommand`, with the added globs), an exact grant and the allowed list (a home credential file, `homeCredentialPaths`, joins the Tier 2 refusal, 3d637f0); for `read`, `grep`, `find` and `ls` the gate's `toolReadsCredential` with `crew` (`Credential file`; rules without it refuse these tools as `Gate rules too old for read tools`, fails closed); then a file change's Tier 2 path. Returns the reason if the gate blocks it. An error in the rules blocks the call. It is `gateVerdict` as a block, with the verdict's `rule`. |
| `gateVerdict`, `GateVerdict`, `loggedDecision` | Crew's own decision with the rule that made it (#311): `crew-state`, `outbound`, `danger`, `readonly`, `outside`, `tier2`, `environment`, `grant`, `allowed`, `credential`, `unchecked`, `jev` (a command the rules leave to Jev) and `none` (a tool no rule names); `reason` is set for a refusal. `loggedDecision` is what the job's gate log says of a shell command: `judge-allow` or `judge-ask` with rule `jev` when Jev rated it, else crew's verdict, where a command left for Jev that nobody asked is a refusal of `unchecked`. `DurableEngine` writes the line with `appendGateLine` and gives the rule to `Refusals`. |
| `JEV_THRESHOLD`, `JEV_MAX_CHARS` | The Pi gate's Jev threshold (0.3) and how much of a command Jev gets (4000 characters), #205. |
| `tier2Refused`, `Refusals`, `jevAsk`, `grantableAsk`, `MAX_ASKS`, `MAX_ASK_CHARS`, `shownCommand` | Moved to `src/engines/refusals.ts`; this file re-exports them. |
| `needsJev` | Whether a refusal is the gate's `Unchecked command` for that same command: the one case the Pi gate asks Jev about, after every other rule. Never for a command that `readsEnv`, or that the loaded rules' `readsEnvironment` (northernaut-pi bfd6f12, crew's reader ported) calls a reader: either one refuses. Older rules without the gate's step 6 send nothing to Jev (fails closed). Also refused before Jev: what the gate's step 6 finds in the step's folder (`readsEnvironFiles`). |
| `refusedBeforeGrants` | The gate's step 5 (59840fb): a link to an environment file, a reader's file operand that is a link crew cannot clear, a recursive read from `/` or `/proc`, or `printsEnvironment`; from 6438b4f also a recursive read that reaches a credential file in the project (`recursiveCredentialRead`); from 3d637f0 git output that may print a tracked one (after a `cd`, `changesFolder`: no pathspec counts), and a remote URL listing or git config read whose URL holds a token (`printsRemoteUrl`, `gitConfigReads`). `gateDecision` refuses these before the exact grants, as the gate does; with rules that have no step 5, false. `gateDecision` also adds `readerLinkHits` (a reader's credential file, or a link out of the project or to Tier 2) to the Tier 2 refusal. |
| `readsEnvironFiles`, `JevRules` | Also `printsEnvironment` and a reader's `readerLinkHits` from 59840fb, `recursiveCredentialRead` from 6438b4f, and the step 5 checks of 3d637f0 with `homeCredentialPaths`; rules without them: true. The Pi gate's step 6 with the file system in view (northernaut-pi 3edf66f): a word that leads to an environment file through a link (a dangling link and a `..` after a link too, `environFileLink`), or a recursive read from `/`, `/proc` or below (`recursiveEnvironReader`), in the step's folder with one resolver. Rules without these functions, or a check that throws: refused before Jev (fails closed). `JevRules`: the rules `needsJev` reads. |
| `jevProbability` | Jev's answer as a number from 0 to 1, else undefined (NaN too): no answer. |
| `jevDecision` | The Pi gate's answer from Jev's rating: below `JEV_THRESHOLD` none; at or above `Jev: possibly destructive (N%)`; with no rating `Unchecked command (Jev unavailable)`. |

## src/engines/gate-probes.ts

| Name | Purpose |
| --- | --- |
| `takesBash` | Whether the rules take the path scanners' `bash` argument (northernaut-pi 59840fb: for bash, `2>/dev/null` and `>/dev/null` name no path); probed once per rules object, an error is no (crew passes false: fails closed). |
| `takesCrew` | Whether the rules take `isReadOnly`'s sixth argument, `crew` (northernaut-pi 6438b4f, #48): true when they export `recursiveCredentialRead`, which came with it (a run of `isReadOnly` would walk a folder in every Claude Code hook process). Without it `readOnlyCommand` gives no read-only shortcut (fails closed). |
| `takesTier2Exclude` | Whether the loaded rules take `{ add, exclude }` (c07c3f6 or later). Older rules would read it as no added globs, so they get the plain list and the excludes do nothing (#143). |
| `takesResolver` | Whether the loaded rules check a read through the gate's resolver (northernaut-pi 3edf66f, #43: a word that leads to an environment file through a symlink, a recursive read from `/` or `/proc`), by a probe that sees whether they used the resolver it passed. |
| `CREDENTIAL_RULE_NAMES`, `checksCredentialLeaks` | northernaut-pi 3d637f0's checks (#53): `changesFolder`, `printsRemoteUrl`, `gitConfigReads`, `homeCredentialPaths`, `toolReadsCredential`, and whether the rules export them all. Without them no read-only shortcut, the layers allow nothing and a read tool is refused (fails closed). `durable-gate.ts` re-exports the probes. |

## src/engines/jev.ts

Jev in crew's own process (#205, ADR 0022). It loads `@earendil-works/pi-ai` only on first use.

| Name | Purpose |
| --- | --- |
| `Classify`, `JevAccess` | Types: Jev's rating of one command (a probability, or undefined), and what a step gets: a classifier and where its key came from, or why there is none. |
| `JEV_TIMEOUT_MS` | 5000: how long the broker and the hook wait for Jev. |
| `jevQuestion` | The Pi gate's question, word for word: the command cut to 4000 characters, the shell (`bash`, or `git-bash on Windows`), and the `destructive` bool question. A test compares it with northernaut-pi's `permission-gate.ts` when `CREW_PI_REPO` has a checkout. |
| `jevClassifier` | `typesafe/jev-latest` on pi-ai's TypeSafe provider with the given key only: no ambient variable or file. |
| `askJev` | Jev's rating, or undefined for an error, a rating that is no probability, or no answer in time (the request is aborted). Never throws. |
| `RunPi`, `jevKey` | The key: `TYPESAFE_API_KEY`, else `pi auth print-api-key --provider typesafe` (`CREW_PI`, else `defaultPiCommand`), in memory only: a key found is kept for the process, a failure is asked again after `PI_RETRY_MS`. A reason never holds Pi's output. |
| `jevAccess` | `jevKey` and `jevClassifier` for a step, or why there is no Jev. The engines' default. |
| `hasJevKey`, `JEV_CHECK_TIMEOUT_MS` | Whether Jev has a key (#207): `TYPESAFE_API_KEY`, else Pi's own `pi auth check --provider typesafe --json --no-refresh` (`CREW_PI`, else `pi`; never `--credentials`; `--no-refresh`: Pi only reads, with no lock, write or token refresh) says `ready`. Crew never opens Pi's `auth.json`. Run with no shell, at most `JEV_CHECK_TIMEOUT_MS` (5 s) per call, so 10 s when a `CREW_PI` wrapper fails and plain `pi` is asked too (#253), once per Pi command per process; a no (not ready, no Pi, a timeout) is asked again after `PI_RETRY_MS`. The #69 warning uses it when `knownJevKey` has no answer. |
| `piAuthReady` | One `pi auth check <check> --json --no-refresh` in a given environment: ready or not. Never `--credentials`. `hasJevKey` asks it for Typesafe, `hostClassXBase` for the step's model and Typesafe. An argument with a quote, a cmd.exe special character or a space is refused with no Pi run. |
| `trustedCwd`, `piSpawn` | `piSpawn`: the no-shell command line and spawn options for a `pi auth` lookup. `trustedCwd`: the folder the `pi auth` lookups run in (#253): `CREW_HOME` if it exists, else the home folder; never crew's working folder or a job checkout. On Windows the spawn also sets `NoDefaultCurrentDirectoryInExePath=1`, so cmd.exe does not pick a `pi.cmd` from the current folder. PATH is crew's own. |
| `hasWrapper` | Whether `CREW_PI` is a command of your own that differs from plain `pi` (#253). `jevKey` and `hasJevKey` then ask plain `pi` once more, with the same fixed `auth` arguments, when the `CREW_PI` lookup fails; the #69 warning says so when both fail. |
| `PI_RETRY_MS`, `knownJevKey` | A failed `pi auth` lookup is asked again after a minute. `knownJevKey`: whether the engines have Jev, as far as this process knows (`TYPESAFE_API_KEY`, or their lookup's result for the same `CREW_PI`; undefined before it ran). The #69 warning uses it, else `hasJevKey`. |
| `withJevNote` | The line "Jev is not available to <engine> steps: <reason>" at the end of a step's text, once, when there was no Jev and a command was refused for it. |

## src/engines/jev-broker.ts

The Claude Code step's Jev broker in crew's process (#205, ADR 0022). Only `node:` modules and crew's files.

| Name | Purpose |
| --- | --- |
| `jevChannelPath` | The channel: on Windows a named pipe `\\.\pipe\crew-jev-<random>`; elsewhere a Unix socket `jev-<random>.sock` in the step's folder, or in the temp folder when that path is over 100 bytes. Never a TCP port. A socket in the temp folder or `/tmp` is put by `startJevBroker` into a private `crew-jev-*` folder (mode 0700, removed on close, #279). |
| `MAX_JEV_REQUEST` | 32 KiB: a request over this is refused. |
| `JevBroker`, `startJevBroker` | Starts a broker: a random 32-byte token, one command per connection, `{ probability }` or `{ error }` back with a `mac` (`jevMac`), never the key. A wrong or missing token, a bad line, a missing nonce, an oversized request or a command over 4000 characters is refused, and Jev is not asked. A connection must send its request within `JEV_ACCEPT_MS` of its accept; Jev then gets its whole 5 s from when the request reaches it, after a wait for a free slot. `requests()`: the requests with the token so far. Rejects when the channel is in use. |
| `JEV_CONNECTIONS`, `JEV_IN_FLIGHT`, `JEV_MAX_REQUESTS`, `JEV_ACCEPT_MS`, `JEV_CONNECTION_MS` | Per step: 16 open connections, 4 Jev calls at a time (the rest wait their turn, so parallel tool calls do not park for nothing), 200 requests rated (then `{ error: "limit" }`), 5 s to send a request, 30 s at most for a connection. |
| `brokerNote` | A line for the step's text when the broker got more requests than the gate log shows, or hit its limit. `since`: the requests before this attempt (the in-use retry starts a new gate log). |

## src/engines/env-readers.ts

Imports nothing, so the Claude Code step's gate snapshot holds it next to `durable-gate.ts`.

| Name | Purpose |
| --- | --- |
| `readsEnv`, `MAX_READ_CHARS` | Whether a command reads the process environment, so it never goes to Jev (#205): Jev's question is about damage only. The words are read as the shell reads them (quotes and backslashes dropped) and count only where a command starts: at the start, after `\|`, `\|&`, `;`, `&&`, `\|\|`, `&`, `(`, `{`, `then`, `do`, `else`, a newline, a backtick or `$(`, after a leading redirection (`2>&1 env`), every word after a wrapper (`sudo`, `exec`, `timeout`, `nohup`, `xargs`, `chrt`, `eval`, `su`, ...), after find's `-exec`, and inside a shell's `-c` script (its first word that is no option). `$'...'` is read as `'...'`. A command over `MAX_READ_CHARS` (20 000) is refused unread. Readers there: `env`, `printenv`, `compgen`, `set` with no option, `export`/`declare`/`typeset` with no name, `ps` with an `e` option, `jq` with `env`, `cmake -E environment`, `npm run env`, a shell fed on stdin (`\| sh`, `\|& sudo bash`, `-s`, `<<`, `<<<`). Anywhere, in the command and with its quotes dropped: PowerShell's `env:`, a `/proc/` path naming `env`, `process.env`, `os.environ`, `getenv`, `ENV`, `$_ENV`, `Deno.env`. So `git commit -m "Set the timeout"` still goes to Jev. A second net: a step's environment holds no secret (`withoutSecrets`), and a built name passes it (ADR 0022). |

## src/engines/secrets.ts

| Name | Purpose |
| --- | --- |
| `isSecret`, `withoutSecrets` | A secret a step's commands never get (#205, #206): a name with `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `CREDENTIAL` or `PRIVATE` in any letter case (`AWS_BEARER_TOKEN_BEDROCK` and `GOOGLE_APPLICATION_CREDENTIALS` among them), or a value with a URL that holds a password (`postgres://user:pass@host`), but never `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` or `NO_PROXY` (any case): Claude Code and git need them to connect. `withoutSecrets` keeps the names a step needs anyway (`ANTHROPIC_API_KEY` for Claude Code's login). Both engines use it. |
| `LOGIN_ACCESS` | The pattern behind `isLoginAccess`; the gate keeps a copy, which `tests/gate-env-parity.test.ts` keeps equal. |
| `isLoginAccess` | A way to log in as you that is no secret by name (#209): `SSH_AUTH_SOCK`, `GIT_SSH_COMMAND`, any name with `ASKPASS` (`GIT_ASKPASS`, `SSH_ASKPASS`, VS Code's `VSCODE_GIT_ASKPASS_*`), `GCM_*`, `VSCODE_GIT_IPC_HANDLE`, `VSCODE_IPC_HOOK_CLI`, and git's configuration from the environment as a whole (`GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>`, `GIT_CONFIG_VALUE_<n>`, `GIT_CONFIG_PARAMETERS`: an `http.extraheader` credential, a helper, or a change to what git does), in any letter case. `stepEnv` drops them for every engine; a step that drops tokens then gets crew's own `GIT_CONFIG_PARAMETERS='credential.helper='`. |
| `stepBroker` | The step's broker when Jev has a key, or why the step has none (no key, or a channel crew could not open). |

## src/sandbox.ts

The Docker sandbox for local jobs. See `docs/adr/0002-local-sandbox.md`.

| Name | Purpose |
| --- | --- |
| `ranWork` | A step other than the triager's or the picker's ran (neither has bash): the job's sandbox was decided and its setup finished (ADR 0037). |
| `DockerCli`, `dockerCli` | The Docker commands crew uses: the type, and the real one. |
| `GitMount`, `gitMount` | How the read-only `.git` is mounted: the type, and the check that finds it. |
| `sandboxRunArgs` | The arguments of `docker run`. |
| `isGitDirName`, `nestedGitDirs` | Find a git repository below the checkout, in any spelling that opens as `.git`. |
| `hostUser` | Your user id for the container. |
| `assertSandboxEngine`, `assertDocker` | Refuse a sandbox job if the engine or Docker cannot run it; the engine's refusal names where the sandbox was set (`sandboxSetBy`). |
| `dockerProblem` | Why Docker cannot run a sandbox, from `docker info`'s exit code and error ("Docker is not installed" for ENOENT, else "Docker is not running"), or nothing. The System tab's Sandbox row uses it too. |
| `probeDocker`, `DockerProbe` | Docker's server version, or `dockerProblem`: `docker info --format {{.ServerVersion}}` within 5 seconds, asked once per process for each `DockerCli` (#186). With no version there (podman as `docker`, or an empty answer), a plain `docker info` decides ("version unknown" when it exits 0). A `docker` that could not be asked at all is not kept: the next job asks again (review M3). |
| `sandboxRoot` | The host folder of the sandbox. |
| `ensureSandbox`, `removeSandbox`, `releaseSandbox` | Start a container, remove it, and give up the container of a stopped job. |
| `prepareSandbox` | Sets up the sandbox of a job before a step. With no `.crew.json` sandbox, the default one (#186), decided once at the job's first step (a triager step does not count; a job decided off, or past its first step on the host, never adopts a sandbox from `.crew.json` later, review I2): `DEFAULT_SANDBOX` when `sandboxDefault` is `auto`, the engine can use it, the profile is not `crew-plain`, crew can prove Pi loads sandbox-bash (`sandboxBashProven`, #186 review C1), Docker answers (`probeDocker`), its container starts (with a note on stderr first when Docker must pull the image, review M7), and one write probe through the container in `/work` succeeds (review I3: rootless Docker or podman, or a Mac's file sharing, #60); else the container is removed and the job runs on the host with the reason in `sandboxOff` and in `startNote` (none for settings `off`). A job saved before (it has steps) and a config with no `sandboxDefault` never get one. A fix job (`pushTo`) takes `DEFAULT_SANDBOX`, or the settings' sandbox with `sandboxFrom: "settings"`, never the PR head's image or network (fix round 3 N5). A job with a sandbox (explicit, or one decided earlier) throws `SANDBOX_UNPROVEN` before Docker is asked when `sandboxBashProven` fails (fix round 2 N4), so no image is pulled for a step `PiEngine` would refuse. |
| `trialSandbox` | The container of one `crew improve` trial. |
| `sandboxCfgOf` | The sandbox a job's steps run in: its recorded `sandboxCfg`, except that a fix job (`pushTo`) with a `sandboxFrom` other than `settings` gets `DEFAULT_SANDBOX`, never the PR head's image or network (fix round 3 N5, review N7). `prepareSandbox` and `crew improve` (#251) both use it. |
| `whyNoSandbox` | Why a job that ran in the sandbox cannot run in one now (its engine, `sandboxBashProven` in the job's folder, Docker), or undefined. `crew bench` and `crew improve` (#251). |
| `testRunnerFor` | Where crew runs a job's test command: in the job's container for a sandbox job (`docker exec`, `CI=1`), else on the host. The sandbox is `sandboxCfgOf(job)`, so a fix job's container is crew's default (#260). `timeoutMs`: `TEST_TIMEOUT_MS` by default; crew improve's test check passes `TRIAL_STEP_TIMEOUT_MS`. |
| `inSandbox` | Whether the job's next step really runs in a container (#186 review C1): one was started for it (`job.sandbox`) and `sandboxBashProven` holds in the job's folder. The allowed list (`allowedFor`) keys on it, never on `sandboxCfg` alone. |
| `inSandboxNoNetwork` | `inSandbox` with `network: "none"` (fix round 2 N3): where a grant given in the sandbox replays with no Jev, and what the judge's prompt lists it for (N2); `sandboxWidens` builds on it. |
| `sandboxWidens` | Whether the sandbox widens the gate's list for this step: `inSandboxNoNetwork`. A sandbox crew chose (`sandboxFrom`: the default, or settings `on`) widens it for `crew run` jobs only; a board job gets the list only when its repo's `.crew.json` chose the sandbox, as before #186 (review I1). A fix job (`pushTo`) reads `.crew.json` from the PR's head, so only settings `on` widens it (fix round 2 O1); a `sandbox` there still runs it in a container. |

## src/budget.ts

The spending cap for all jobs (#112): `spendCapUsd` and `spendWindow` in `settings.json`, read each time crew checks it.

| Name | Purpose |
| --- | --- |
| `windowStart` | The start of the window that holds a moment: midnight UTC, or the 1st of the month UTC. None for `total`. |
| `spentSince` | What the jobs' steps spent since a moment: a step counts at its end, or at its start with no end. A date that does not parse counts. |
| `SpendReport`, `spendReport` | The cap, its window, the window's start and the spend in it, for `crew stats` and the panel. `spentUsd` is real spend only; with `reservedUsd` (#200) the report also has the open reservations apart (`crew stats`, the panel), and the line says "(and $X reserved by Claude Code steps that run now)", as `spendNow` in the panel does. |
| `spendLine` | The `crew stats` line. |
| `spendingLeftUsd` | What the spending cap for all jobs has left, less the running steps' reservations (Infinity with no cap): the most a trial step of `crew improve` or `crew bench` gets. |
| `capReached` | The stop note when the spend is at the cap or above it, else undefined. |
| `unlimitedCapRefusal` | Why an unlimited job cap cannot be used now (#396, ADR 0041): there is no `spendCapUsd`. Undefined for a number cap, or with a spending cap. `newJob`, `checkCostCap`, `budgetStop` and the CI start use it. |
| `refuseNewJob` | Throws `no new job: ...` while the cap is reached. `Crew.start`, `crew run --ci` (before it assigns the issue), a board pass, a one-issue or list start, and `crew improve` call it first. |
| `storeCapReached` | The cap's note for a store's home, or undefined. It reads the job files itself and skips one that cannot be read, with a count on stderr, so one bad file never stops every job. A list run checks it before a fix job. |
| `capHandedOver` | Whether `crew resume --cost-cap` only hands the cap over (a crew process holds the job, or it waits for a person) and runs nothing. The panel runner lets only such a resume past its busy checks. Same rule as `canChangeCap` in the page. |
| `remainingUsd` | What a job's next step may still spend: its cap less its spend, at most `MAX_COST_CAP_USD` for one step (ADR 0047: an unlimited cap reserves no more, and is never Infinity), or the spending cap less the window's spend and what other jobs' running steps reserved (#200), whichever is less. `runWithFallback` puts it on the step's request (`budgetUsd`), for Claude Code's `--max-budget-usd` (#172). With `reserved` false: real spend only (`reserveBudget` uses it to decide whether to wait). `storeCapReached`, and so `budgetStop` and `refuseNewJob`, count real spend only: a reservation never stops or refuses a job. |
| `reserveChat`, `CHAT_RESERVATION` | A chat's `chatBudget` reserved under the reservations' lock as key `chat` (#303): it must fit in what other reservations left, else nothing is reserved; `release` removes it once the answer's cost is saved. No spending cap: none. |
| `Reservation`, `RESERVATION_MAX_AGE_MS`, `reservationsFile`, `openReservations`, `reservedUsd` | The spending reservations of running Claude Code steps (#200): `<CREW_HOME>/spend-reservations.json`, a list of `{ job, step, usd, at, pid }`, at most one per job. One whose pid no longer runs is dropped at once; one older than `RESERVATION_MAX_AGE_MS` (1 hour: the engines' 45 min step timeout and a margin) too, as a backstop. No file: none. A file that does not parse, or an entry with no `job`, number `usd` or `at`, or a `pid` that is no positive integer, throws with the file's path and "Delete the file when no job runs". `reservedUsd`: what they hold, but one job's. |
| `reserveBudget`, `RESERVE_POLL_MS`, `RESERVE_WAIT_MS`, `RESERVATIONS_LOCK_WAIT_MS` | Reserves what a step may spend (`remainingUsd`, read under the lock `spend-reservations` in the jobs folder, the job lock's file lock, by `withWaitedLock` (#225): another process's lock is waited for while its heartbeat is fresh, up to `RESERVATIONS_LOCK_WAIT_MS` (60 s, `lockWaitMs` in tests), then a clear error; a stale one is taken over; a reject stops this wait too). Just before it writes, the lock must still be its own (`stillHeld`), else nothing is written and it fails with "crew lost the lock ... while it was paused"; a rename Windows refuses for a moment (EPERM, EACCES, EBUSY) is tried 10 times, 20 ms apart. A `release` that cannot take the lock appends the reservation to `dropFile` (`<CREW_HOME>/spend-reservations.drop`, `job<TAB>step`) and logs why: every reader leaves it out at once (`openReservations`), and the next lock holder writes the file without it and removes the marks, and returns it with `release`. A job's older reservation is replaced. Under $0.01 left after the others' reservations while real spend is under the cap: it checks again every `RESERVE_POLL_MS` (30 s), for at most `RESERVE_WAIT_MS` (10 min), stops on the job's reject, then throws a resumable error that names the waiting. Under $0.01 by real spend: returns it (the step refuses to start, the loop stops the job as over budget). No spending cap: no file and no lock. |
| `budgetStop` | Why a job stops before its next model step: a cap a person sent is taken first (#113), then its own cap, then the spending cap. Undefined at pushing and for a waiting job. |
| `checkCostCap` | Checks a person's new cap for one job (#113) before anything changes: not a CI job, not done, cancelled or failed for good; above 0 and at most $50; for an over-budget job, above what it spent. |
| `askCostCap` | `crew resume --cost-cap` on a job another process runs: checks the cap, hands it to that process (`sendCostCap`) and starts no second runner. If that process let go meanwhile, it takes the cap itself under the job's lock. Returns the job as it will be, with a note. |
| `setCostCap` | The new cap on a job this process holds, saved. A cap sent earlier is dropped first, so it cannot undo this one. |
| `takeCostCap` | The running loop takes a sent cap at each check, checked again; a file that is not a number fails the job. A stop and a resume take it in drop mode: a cap that no longer fits is dropped with a warning, never thrown. |
| `withChatSpend` | The jobs plus one job-shaped record per folder chat file (`chatSpend`), so the spending cap counts a repo-level chat as it counts a job's (#265). Used by `readableJobs`, `crew stats` and the panel's summary. |

## src/retro.ts

| Name | Purpose |
| --- | --- |
| `Signal`, `RetroFinding`, `RetroOptions` | Types. A finding has an `id`, its key shown as `[id]` in the list (8 hex characters of its signal and text), the kind, the normalised text, the count, severity and score, the job ids, the first and last date, and a next step. |
| `REPEAT`, `MANY_ROUNDS` | A problem needs `REPEAT` (2) jobs; a role with `MANY_ROUNDS` (3) steps in a job counts as many rounds. |
| `normalise` | Removes secrets (also `password: x`, `-p<secret>` after a database client, `x-api-key` and `authorization` headers), job ids, paths, hosts, hashes and numbers from a text; a URL is kept except a token-like path piece, so two jobs with the same problem give the same text. The only job text that can leave the machine. |
| `commandName` | The first word of a command (after env assignments and wrappers), so a gate signal never holds arguments. |
| `retro` | The repeating problems of these jobs, ranked by jobs times severity. No model, no file or network access. |
| `formatRetro` | The list `crew retro` prints. |

## src/retro-read.ts

| Name | Purpose |
| --- | --- |
| `readJobs` | The jobs `--since`, `--jobs` and `--repo` select (`--jobs`: the newest by `createdAt`), oldest first, read newest file first one at a time, and the count of skipped files (not JSON, empty, `null`, a folder, no `steps`, an id that is no job id, a `createdAt` that is no date, over `MAX_JOB_FILE`). A missing folder is an empty list. `Store` is not used: it would create the folder. |

## src/retro-cli.ts

| Name | Purpose |
| --- | --- |
| `issueTitle`, `issueText` | The title and body of the GitHub issue for a finding: the normalised text, counts, job ids and dates only, cleaned with `cleanModelText`. |
| `retroMain` | `crew retro` (takes the jobs folder, read only): the list or `--json`; with `--file <key,key> --repo <folder>` the dry run (target first; keys or list numbers), or with `--yes` (keys only) the duplicate search and the filing of the picked rows. |

## src/log-cli.ts

| Name | Purpose |
| --- | --- |
| `logMain` | `crew log <job> [role]`: each step's role, round, model, status, cost and output (or error). |

## src/stats.ts

| Name | Purpose |
| --- | --- |
| `RoleStats`, `Stats` | Types. |
| `jobStats` | Step time and cost for each role, from all jobs. |
| `formatStats` | The table that `crew stats` prints. |

## src/stats-cli.ts

| Name | Purpose |
| --- | --- |
| `statsMain` | `crew stats [--days N] [--folder X] [--json]`: the step table, the spending cap and the outcome metrics; `--json` has them under `outcomes`. |
| `benchPlan` | What `crew bench` would replay and may cost: the job ids, the estimate (their own cost), the cap, and the jobs whose tests run on this machine. `benchMain` prints it; the panel's Run benchmark sheet shows it (#228). |
| `benchMain` | `crew bench`: picks the jobs, prints the estimate and the cap, and runs only with `--yes` (and not while crew's spending cap is reached). Returns the exit code: 1 when the run did not finish. |
| `realBench` | The bench `--yes` runs: CREW_ENGINE's engine, `GitTrialEnv`, the settings' config, the host test runner. |

## src/job-events.ts

The one fact the metrics need that a job file did not keep (#177, ADR 0025). A job saved before has no `events`: its touches are unknown.

| Name | Purpose |
| --- | --- |
| `TouchCause`, `TOUCH_CAUSES`, `JobEvent` | The causes of a person touch, and one entry: a stop (`kind: "stop"`) or a person's answer (`kind: "person"`, `act`: approve, reject or resume). |
| `stopCause` | Why a job waits now, from its status, `pendingCommands`, `syncMerge`, `verdict`, `triage` and note. |
| `stopEvent` | `Crew.stop`: a status that waits for a person is a stop. At most 200 entries a job: the oldest stops go first, never a touch. |
| `undoEvent` | A person's undo of a deny without them (#221) while the job waits: a touch of its own cause, `undo`; it answers no stop. |
| `personEvent` | Approve, reject, and the resume of a `failed` or `over_budget` job that runs again: a person touch, with the cause of the stop it answers (the last stop no approve answered yet: a park keeps its cause through a deny), else `stopCause`. A reject of a running job is none. Every base-branch hold (`hold` in `src/base-sync.ts`) records its stop too. |
| `ChatEvent`, `MAX_CHAT_EVENTS`, `chatEvent` | A message of the thread chat (#265, ADR 0031) as an entry of kind `chat`: `from` (person or crew), `text`, and for crew's answer its `model` and `cost`, which `spentSince` counts. `chatEvent` adds one to a job under its lock; it refuses (false) a job with no `events` and a job with `MAX_CHAT_EVENTS` (100) chat messages, and keeps one place free for crew's answer. The trim of the 200 entries never drops a chat message. |

## src/chat.ts

The thread chat (#265, ADR 0031, Tier 2): one read-only answer to one question about a job or a folder. The engine request says `role: "reviewer"`, so the permission gate, the Claude Code hook and the durable gate treat the step as a reviewer step.

| Name | Purpose |
| --- | --- |
| `MAX_MESSAGE_CHARS`, `MAX_ANSWER_CHARS`, `CHAT_TIMEOUT_MS` | A question holds at most 2,000 characters; a saved answer is cut at 20,000; a step has 5 minutes. |
| `ChatDeps` | What a chat needs: the engine (a job's own), the logbook and the settings' config. |
| `chatRequest` | The step request: `role: "reviewer"`, the model of `models.chat`, the tools of `tools.chat` cut to `tools.reviewer` and never `bash`, no allowed commands, grants, precedents or sandbox, `budgetUsd` and the time limit. Never wider than a reviewer step. |
| `chatPrompt` | The rule first (read-only, no command, a change is answered with "tap Do this"), then the job's task, plan, step summaries, answers, result and note (the note is left out when the job has pending or denied commands), the last 10 messages and the question, each as data in a fence. Everything goes through `redact`. Never the gate log, the environment or a refused command. |
| `messageProblem` | Why a question cannot be sent (empty, too long, a NUL), or undefined. |
| `askChat` | One question, one answer, the only chat of the crew home (`withChatLock`: a second is refused with "a chat is already answering"), with `chatBudget` reserved (`reserveChat`) while it runs. Refused before anything is saved when the spending cap is reached or has less left than `chatBudget` (`no chat: ...`), the folder is not one crew knows (a `repos` entry or a job's folder), the job is a CI job, the job has no `events` or its chat is full. Saves the person's message, runs the step with `chatBudget`, and saves the answer, or `crew could not answer: ...`, with its cost. When the job's lock is held and the answer cannot be saved, its cost goes to the folder's chat file as a `spent` line, and the printed answer says so. A job's messages go in its `events`, a folder's in `chats/`. |

## src/chat-store.ts

The repo-level chat (#265): `<CREW_HOME>/chats/<hash of folderKey>.jsonl`, append-only, owner-only.

| Name | Purpose |
| --- | --- |
| `MAX_BYTES` | The file is cut when it passes 256 KB, to 75% of that, newest messages kept. |
| `chatsDir`, `chatFile` | The folder and the file of a project folder; the name is the first 32 hex digits of the SHA-256 of `folderKey`. |
| `withChatLock`, `CHAT_BUSY` | Runs one chat as the only one of the crew home (#303): the job lock's file lock on `chats/chat.lock` (taken over after a crash), shared by the CLI and the panel. A second chat gets `CHAT_BUSY`. |
| `appendSpent` | Under the chat lock, as `appendChat`, through the same write path (so a cut cannot lose it). Writes a cost with no message as a `spent` line of today, for an answer that could not be saved in its job (the job's lock was held); the spending cap counts it. |
| `readChat` | The messages of a folder, oldest first; a line that does not parse is skipped. |
| `appendChat` | Adds a message. On a cut, the cost of each dropped message goes first into a `spent` line of its UTC day, so the spending cap never loses money. |
| `chatSpend` | Every chat file as a job-shaped record for `spentSince` (a `spent` line is one event at the start of its day). |

## src/chat-cli.ts

| Name | Purpose |
| --- | --- |
| `chatArgs` | `crew chat <job> [--] "<question>"` or `crew chat --repo <path> [--] "<question>"`: the target and the question; the words after `--` are the question whatever they say. |
| `chatMain` | Runs one chat with the job's own engine and prints the answer. Refuses `CREW_PI_NO_EXTENSIONS=1`: a chat with no gate would not be read-only. |

## src/panel/chat-api.ts and src/panel/chat-command.ts

| Name | Purpose |
| --- | --- |
| `chatChecked` | `POST /api/actions` with `chat` and a `repo`: refuses a folder crew would refuse (`folderRefusal` in src/chat.ts) with a 400 before the run starts (#303). |
| `chatApi` | `GET /api/chat?repo=<folder>`: a folder's chat, after the panel's token check; the folder must be an absolute local path. |
| `chatCommand` | The panel's `chat` action as `crew chat` arguments: a `jobId` or a `repo`, not both, never `crew-plain`; the question goes after `--`. |

## src/panel/ui/chat.js

The chat in the page. Every text goes through `esc` or `agentMarkdown`. "Do this" copies an answer into the New job box and starts nothing.

| Name | Purpose |
| --- | --- |
| `chatKey` | The key of a chat: a job's id or a folder's path. |
| `chatRunState` | From the panel's run records: whether an answer is on its way, or the reason the newest question was refused (the spending cap, a full chat). |
| `chatMessageHtml`, `chatBarHtml`, `threadChatBar` | One message, the question box (with the reasons it may be missing: a job saved before the chat, a job with no gate), and the box of a job's thread. |
| `chatScreen` | The folder's chat page at `#chat`. |

## src/metrics.ts

Outcome metrics (#177, ADR 0025), from the job files and `decisions.jsonl` only; no network.

| Name | Purpose |
| --- | --- |
| `DEFAULT_METRICS_DAYS`, `MAX_METRICS_DAYS` | The window: 30 days by default, at most 3650. |
| `Tally`, `JobMetrics`, `MetricsTotals`, `Metrics` | Types. A field that is absent is unknown, never 0. |
| `revertedJobs` | Jobs with a `reverted` outcome in `decisions.jsonl`. A broken line is skipped. |
| `gateLines` | The gate lines of `crew stats` for one total: commands, allowed, judged, asked, refused and each rule's park rate; unknown jobs are counted as unknown. |
| `jobMetrics` | One job (with its gate counts when known, `gate`): touches by cause, park, round limit, rounds, automatic answers and judge grants (worked, failed, open), pushed, merged by crew, left open by auto merge (and of those, the PRs that change CI), and reverted (`job.autoMerge`, #116, #189), cost. |
| `totals` | The totals of some jobs (the sum of the known gate counts, `gate`, and how many jobs know them, `gateKnown`), with touches per known job, park rate, rounds per job and cost per merged PR. |
| `outcomeMetrics` | The jobs created in the last `days`, of all folders or one (its main checkout, by its real path and `folderKey`), with a total per folder. |
| `totalsLines`, `formatMetrics` | What `crew stats` prints. |

## src/bench.ts

`crew bench` (#178, ADR 0025). Tier 2: it spends money.

| Name | Purpose |
| --- | --- |
| `BENCH_LAST` | How many finished jobs it replays when you name none: 5. |
| `BenchEnv` | The trial work it needs: `TrialEnv`'s, and `removeWorktree`. |
| `BenchTrial` | A job's trial as its run records it before the worktree exists: repo, name, branch and the tip the run last saw. Only these are ever removed. |
| `BenchSide`, `BenchJob`, `BenchTotals`, `BenchRun`, `BenchPick` | The record, saved in `<CREW_HOME>/bench/<id>.json`. With `--picker`, `BenchJob.pickLog` holds each pick as it came (`BenchPick`: when it ran, its models, why, problem and cost, #373). A job that ran in the sandbox and cannot replay in one now has `notComparable` ("not comparable: no sandbox (why)"), no replay and no part in the totals (#186 review I5). |
| `startCommit` | The commit a job started from (its first worker step's `headBefore`). |
| `pickBenchJobs` | The jobs you named, each a finished local job (not a fix job) with a plan and a start commit, or the newest of them. |
| `benchTotals` | The totals of one side; the touches only over the jobs known on both sides; `pickerCost`, the model picker's share of the cost (#354). |
| `testsWhere` | Where a replay runs the job's tests, as the job ran them: `sandbox` (`sandboxCfgOf` gives it a sandbox), `host`, or no tests. |
| `Bench` | The run. Each job replays with its own sandbox decision: in a container with its saved `sandboxCfg` (checked first by `noSandbox`: the engine, `sandboxBashProven`, `probeDocker`), else on the host, whatever today's config says (#186 review I5). Each step's allowed list, repo scripts and sandbox grants are built with `allowedFor` and `inSandboxNoNetwork` on the replay's own state (#245), so a host replay gets no allowed list (a host job that opted in to crew's test run keeps it), and `scriptShell` goes with the repo's script commands, as in the job flow (#260). Methods: `run`, `replay`, `noSandbox`, `sweep` (before a run: the trials that a run whose process is gone recorded in its file, never a branch found by name), `removeTrial`, `load`, `save`. Each job: a worktree at its start commit, planner, worker, crew's commit, its tests when it ran them, reviewer, up to `maxReviewRounds`; the checkout is checked after each step; the worktree and branch are removed in `finally`. |
| `formatBench` | What `crew bench` prints: each job now and before, and the totals; with `--picker`, each job's picks and the picker's cost (#354). |

## src/bench-format.ts

Out of `src/bench.ts` for the file limit (#385); `src/bench.ts` re-exports `formatBench`.

| Name | Purpose |
| --- | --- |
| `formatBench` | What `crew bench` prints: each job now and before, and the totals; with `--picker`, a line for each pick of each job (the first, after the plan, after a round that came back, #373; the merged picks for a run saved before) and the picker's cost. |

## src/git-guard.ts

Crew's own `git status`, `add`, `commit` and `checkout` in a job tree run the filter drivers in the tree's git config. A step could write one, so crew pins them when a job starts (#80).

| Name | Purpose |
| --- | --- |
| `Git` | Runs git in a folder. |
| `ownConfig` | A repo's own config (local and worktree scope, include files too), without `branch.*`. Reading runs nothing. |
| `pinConfig` | Pins the config of a checkout and of each repo inside it, when a job starts. One file per folder in `<CREW_HOME>/git-pins/`. |
| `removeHint` | How a person removes a nested repo a step left in the job tree (#336), for the note of `assertConfig`: a linked worktree whose `.git` file points at a worktree record of the job tree's own common dir with `git -C "<job tree>" worktree remove --force "<dir>"`; any other repo by deleting the folder (`rm -rf`, or `Remove-Item -Recurse -Force` on Windows); or commit it. A path with a quote, `$` or a backtick gets no command. Reads the `.git` file only. |
| `assertConfig` | Throws when the checkout has no pin, when its config or a nested repo's changed since the pin, or when a repo inside it has no pin. |

## src/run.ts

The process runner. `src/actions.ts` exports these too.

| Name | Purpose |
| --- | --- |
| `run` | Runs a command with no shell. Every git command gets `core.fsmonitor=false` and `diff.ignoreSubmodules=dirty`. With `timeoutMs`, it is stopped after that long and fails with "timed out after N s". |
| `scrubbedEnv` | The environment without variables that look like secrets. For the test command and for hooks. |
| `SECRET_ENV` | The names `scrubbedEnv` drops; the gate keeps a copy for its class X check, which `tests/gate-env-parity.test.ts` keeps equal. |
| `noFsmonitorEnv` | An environment with `core.fsmonitor=false`, for tools that run git themselves. |
| `RunError` | The error `run` throws: it carries the exit code and stdout, since some exit codes are answers. |
| `noHooks` | An empty folder for `core.hooksPath`, so no repo hook runs in crew's own git commands. |
| `withBodyFile` | Writes a PR or issue body to a new private file for `gh --body-file`, and deletes it afterwards. Moved here from `src/actions.ts` (which still exports it), so `src/review-gh.ts` can use it. |

## src/git-push.ts

Where crew pushes and the push itself (#80), moved from `src/actions.ts` for its file limit; `GitActions` keeps them as methods. Tier 2.

| Name | Purpose |
| --- | --- |
| `pushUrl` | origin's push URL as the checkout's config says at the job's start, saved on the job; a relative folder (`../origin.git`) as a full path, since the push runs from a temp relay (review minor). None for a Git LFS repo, or a URL with a space or one that starts with `-`. |
| `remoteSha` | The commit of `refs/heads/<branch>` on origin; with the saved URL, read from no repository. |
| `push` | The exact reviewed commit; with the saved URL, from a new bare repo that borrows the checkout's objects, so the checkout's config and hooks take no part. |

## src/gh-hosts.ts

Whether a job's origin is a GitHub host (#223). Tier 2: it decides that crew opens no PR.

| Name | Purpose |
| --- | --- |
| `notOnGitHub` | The job's origin is no GitHub host: one of its URLs (the push URL saved at the start, and origin's push and fetch URLs now, since gh reads the fetch URL and a Git LFS job saves none) is a local path (`localPath`), or an https or ssh URL whose host (for ssh, the real host `sshHost` resolves) is not `github.com` and not in `githubHosts`. Not known (no URL, a URL crew cannot read, no host list): false, so gh decides, as before. Crew then pushes and opens no PR (`pushOnce`), does no auto merge, and files no issue (`fileFindings`). |
| `sshHost` | The real host behind an ssh host or alias (`Host github-work` in `~/.ssh/config`), as gh resolves it (review I2): `ssh -G <host>`, which only prints the config, 5 seconds at most. Undefined when ssh fails or is not installed: gh decides. |
| `localPath` | A local path origin (review I1): absolute, a Windows drive or UNC path, `file://`, or a relative path that exists, with spaces or without. |
| `readGithubHosts`, `githubHosts` | The hosts gh is logged in to, by name only: `gh auth status --json hosts --jq '.hosts \| keys \| .[]'` from a neutral folder, so no token is in the output. Undefined when gh fails. `githubHosts` reuses a list for `HOSTS_TTL_MS` (1 minute) and never keeps a failure. |
| `originUrls` | origin's push and fetch URLs as git reads them now (`insteadOf` applied), raw, so a path with a space stays whole. `GitActions.pushUrl` saves the first, unless it has a space or the repo uses Git LFS. |

## src/git-base.ts

The base branch (#131), for `src/actions.ts`.

| Name | Purpose |
| --- | --- |
| `hooksGlob` | The folder the checkout's `core.hooksPath` names inside the repo, as a glob, also when it is an absolute or `~/` path into the repo; a change there stops an unattended push. |
| `ignoredPaths` | Which paths the checkout's ignore rules ignore (`git check-ignore --no-index`): a force-added git-ignored file stops an unattended push (#188). A name git quotes stops it too. |
| `fetchOrigin` | Fetches a branch into `origin/<branch>` with no repo hooks, one more try on a ref lock, and returns its commit. A failure throws, and so does a fetch that takes longer than `FETCH_TIMEOUT_MS` (5 minutes), so a hung network or ssh prompt falls back as a failed fetch does. |
| `FETCH_TIMEOUT_MS`, `LS_REMOTE_TIMEOUT_MS` | How long crew's own fetch (5 minutes) and `ls-remote` (1 minute: the default branch, `remoteSha`) may take. |
| `startAt`, `StartAt` | Where a local job asked for in your checkout starts (#115), read without changing the checkout: in it when HEAD is on the base with every commit of `origin/<base>`; else a worktree from `origin/<base>`'s commit, with the note for the job's first stop, which counts your local commits on a diverged base that the job leaves out. A failed fetch: your local base, and the note says so with git's first line (redacted). `prepareBranch` returns it; `prepareTree` makes the worktree. |
| `withCheckoutLock`, `checkoutLock` | One crew process at a time starts a job in one checkout (`<CREW_HOME>/checkout-locks/checkout-<hash>.lock`), by `withWaitedLock` with no limit (src/lock-wait.ts). The holder's lock has a heartbeat (every 5 s): crew waits as long as it beats, however long, and takes over a lock whose beat stopped (30 s); a lock it cannot take is reported as "crew could not take the start lock of <checkout>"; `prepareBranch` reads HEAD again under it and takes a worktree when another job switched the checkout (review minor). |
| `SAFE_BRANCH` | The branch name pattern (no option, glob, shell character or `..`); `src/actions.ts` re-exports it. |
| `gitTooOld`, `assertGitVersion` | Git 2.38 or later (`git merge-tree --write-tree`), checked at the start of a local job. |
| `mergeHead` | The commit a merge in progress waits to conclude. |
| `usesLfs` | A commit's tree routes a path through Git LFS (`filter=lfs` in a `.gitattributes`). Reads the tree, runs no filter. Moved from `src/actions.ts` for its file limit. |
| `diffChanges` | Each file changed between two commits: added, deleted or modified, the lines it lost, and whether it is a gitlink or a binary file. Tree to tree, with no renames, textconv or external diff. For a list run's stops (#96). |

## src/actions.ts

| Name | Purpose |
| --- | --- |
| `gitIn` | `git` in a folder, for `src/git-guard.ts`. |
| `SAFE_BRANCH` | The branch name pattern. |
| `CREW_COMMITTER` | The identity of CI commits. |
| `worktreesRoot` | The worktrees folder. |
| `insideRoot` | Returns a real path inside a root. Refuses symlinks and escapes. |
| `GitActions` | Real Git and GitHub work, see below. |

`GitActions` methods: `checkpoint`, `restoreCheckpoint`, `checkout`, `diffSummary`, `branchTips`, `dropRefs` (in `src/git-checkpoint.ts`, #208), `prepareBranch`, `prepareWorktree`, `removeWorktree`, `head`, `isAncestor`, `uncommitted`, `commitAll`, `changedFiles`, `diffChanges`, `diff`, `remoteSha`, `push`, `findPr`, `createPr`, `findIssue`, `createIssue`, `blockIssue`, `openPr`, `replyToReview`, `threadReplies`, `branchHas`, `resolveReviewThread`, `commentIssueOnce`, `statusEntries`, `discardNew`, and for the base sync (#131) `fetchBase`, `mergeConflicts`, `merge`, `mergeBase`, `commitsTouching`, `abortMerge`, `unmergedFiles`, `mergeInProgress`.

## src/prompts.ts

| Name | Purpose |
| --- | --- |
| `MUST_ITEM` | The test for one `[must]` item of a review (#414 exports it: `src/flow-pick.ts` counts them for the picker). A REQUEST CHANGES with none counts as an approve (`reviewVerdict`). |
| `plannerPrompt`, `reproducerPrompt`, `workerPrompt`, `reviewerPrompt` | The text for each role. The planner gets the tests' result from before the change with `runTests`; the reviewer the plan's `Out of scope:` and `Verify:` lines, fenced as data (#184). |
| `planFixPrompt` | The message that goes on in the planner's session with the plan-shape errors (#231). |
| `triagerPrompt` | The triager's text (#114): the task, and every issue and PR crew listed (number, kind, state, title, the start of the body) as data, and the one `crew-triage` block it answers with. |
| `MAX_PICK_TASK`, `MAX_PICK_FACTS`, `PickFacts`, `pickerPrompt` | The model picker's text (ADR 0037): one line per asked role with its list, the rule of the job's pick mode (`pickRule`, #381; no mode is the best-entry rule, where cost only breaks a tie), the reviewer kept off the worker's model unless `allowSameModelReview`, the one `crew-picks` block, and the first 4000 characters of the task as data. `PickFacts.past`, under the lists: each entry's past results in this folder (`pastResults`), as data, with the note that a small count is weak evidence (#374) and what a worker's "expected from those reviewers" means (#423). A later pick adds to `PickFacts`: the plan, and after a round that came back, what came back and the worker entries tried (each at most 6000 characters, as data), with the decision rule of `backRule` (`src/pick-back.ts`, #414): the smallest move that fixes the cause, with the pick mode's bias, and crew's facts for the round. |
| `reviewBase` | Where the reviewed diff starts: the CI base, else the merged base (`syncedSha`), else where the worker started. |
| `RESUME_PROMPT` | The text for a step that continues. |
| `parseVerdict` | Reads the verdict from a report. |
| `reviewVerdict` | The verdict under crew's rule: only a `[must]` item can send work back. |
| `CI_SCENARIOS`, `CI_NOTE`, `CI_COMMIT_NOTE`, `CI_REVIEW` | Text that CI adds to the prompts. |
| `REVIEW_RULES`, `testsNote`, `laterReviewNote` | What crew adds to the reviewer skill's rules on what may block (#183), what crew measured, and what earlier reviews said. Every reviewer gets these. |
| `ISSUES_NOTE` | Tells each step how to report an issue. |

## src/prompts-picker.ts

The model picker's prompt, out of `src/prompts.ts` for the file limit (#386); `src/prompts.ts` re-exports `MAX_PICK_TASK`, `MAX_PICK_FACTS`, `PickFacts` and `pickerPrompt`, which stay described in the `src/prompts.ts` section.

## src/prompts-review.ts

The notes the reviewer's prompt adds, out of `src/prompts.ts` for the file limit (#386).

| Name | Purpose |
| --- | --- |
| `planScopeNote` | The approved plan's `Out of scope:` and `Verify:` lines, as data for the reviewer. |
| `testsNote` | What crew measured on this commit when the job runs its tests locally. |
| `laterReviewNote` | Everything before this review: the findings already filed and the last review. |
| `mergedNote`, `conflictFixNote` | A base merged in since the last review (#131); and a conflict fix job's merge and its resolutions (#94). |

## src/host-class-x.ts

A scrubbed host step for class X (ADR 0040, #273).

| Name | Purpose |
| --- | --- |
| `hostClassXBase` | For a Pi step that sends the `gateList` value with `run: 1` and has no sandbox: crew's environment scrubbed as its test run is (`scrubbedEnv`, `withoutGitLogin`), when `piAuthReady` says Pi has the step's model and Jev in it; else `why`, and the step starts from crew's own environment. `PiEngine` uses it and warns once with `why`. |

## src/house-rules.ts

The user's house rules (#272, ADR 0030). Prompt text only: they cannot widen the gate.

| Name | Purpose |
| --- | --- |
| `MAX_HOUSE_RULES` | The most characters of one set: 8,000. |
| `ORDER_SENTENCE` | The one sentence in every block: if two rules conflict, the gate and Tier 2 rules win, then the repo's `AGENTS.md`, then the house rules. |
| `checkHouseRules` | The text as saved, or a refusal that says how many characters to cut. |
| `resolveHouseRules` | A folder's own text (an empty one too) over the global text. |
| `houseRulesBlock` | The block a step gets: a heading, the order sentence and the rules, or undefined with no rules. The Pi engine writes it to a file for `--append-system-prompt`, the durable engine to a section, the Claude Code engine to `system.md`. Never for the judge (`noContext`). |
| `applyHouseRules` | One scope's new value from a save: an empty global text removes the key, an empty folder text stays (no rules there), `null` removes a folder's override. |

## src/settings-models.ts

The model keys of crew's settings, out of `src/settings.ts` for its file limit.

| Name | Purpose |
| --- | --- |
| `MAX_MODEL_CHOICES` | The most entries one `modelChoices` list may have (10). |
| `isPlainObject` | An object that is not an array or null. |
| `checkModels` | `models` as written: an object of role to a model setting (`checkModelSetting`), for a known role. |
| `checkModelChoices` | `modelChoices` as written (ADR 0037): for `planner`, `worker` or `reviewer`, 2 to `MAX_MODEL_CHOICES` distinct safe model names. One name is refused: that is `models.<role>`. `prefix` (`repos: <folder>: `) goes before each message for a folder's lists (#353). |
| `applyModelChoices` | A panel save of `modelChoices`, `allowSameModelReview` and `pickMode` (#352, #381): always for all folders, also with `repo`. An empty object clears the lists; `false` removes the switch; `best` removes `pickMode`. |


## src/settings-spend.ts

The money keys of crew's settings, out of `src/settings.ts` for its file limit.

| Name | Purpose |
| --- | --- |
| `SPEND_WINDOWS`, `SpendWindow` | The windows of the spending cap: `day` and `month` (UTC calendar), `total`. `src/settings.ts` exports them too. |
| `checkSpend` | Refuses a `spendCapUsd` that is not a number above 0 and at most `MAX_SPEND_CAP_USD`, a bad `spendWindow`, a window with no cap, and a bad `jobCostCapUsd`. |
| `checkJobCostCap` | A job's default cost cap (`jobCostCapUsd`): a number above 0 and at most `MAX_COST_CAP_USD`, or `"unlimited"` (#396), or an error. Returns it. `checkSpend` refuses `"unlimited"` with no `spendCapUsd`. |

## src/settings.ts

| Name | Purpose |
| --- | --- |
| `CrewSettings`, `SettingsUpdate`, `RepoSettings` | The file's type, what the panel may send, and one folder's entry under `repos`. |
| `settingsFile` | The file's path. |
| `ownerRulesOf` | The owner's rules for one folder (`ownerRulesFor` on the folder's entry). |
| `checkSettings` | Refuses anything outside the file's shape. Returns the `repos` keys resolved, and refuses two keys for one folder (#82). |
| `readSettings`, `saveSettings` | Reads and writes the file. A broken file is an error. |
| `updateSettings` | The settings after a save from the panel, refused if no job could run with them: a global models save is checked with every folder's override and `.crew.json` (#82). A folder's entry is merged: a save of its models keeps its Tier 2 paths, and the other way round. |
| `folderKey`, `repoKey`, `repoEntry` | How `repos` keys match a folder (#82): resolved, no trailing separator, and on Windows `/` as `\` in any letter case. `repoKey` is the key as written, `repoEntry` its entry. Every lookup of a folder's override uses them. |
| `settingsTier2` | The Tier 2 lists that apply to a folder: its own and the global globs (`checkSettings` keeps them at most `MAX_SETTINGS_TIER2_GLOBS` together), and the built-in entries both scopes leave out (`exclude`, #143). |
| `isLocalPath` | An absolute local path without `..`. |
| `settingsConfigFor` | The config for a step, with the settings under and over `.crew.json`. It also sets `houseRules` on the config, from the settings alone (#272), and passes `jobCostCapUsd` as the default cost cap that a folder's `.crew.json` `costCapUsd` beats. |
| `houseRulesFor` | The house rules for a folder: its own text (even an empty one), else the global text, else none. |
| `resolveRunOptions` | The skipped approvals, the filing and the Tier 2 mode of a new job: its own flags, else the settings. With no gate, it refuses a skipped approval. |
| `SPEND_WINDOWS`, `SpendWindow` | The windows of the spending cap, from `src/settings-spend.ts`. |
| `TIER2_MODES`, `Tier2Mode` | What a job does with a Tier 2 plan: `ask`, `proposal` or `skip` (board passes leave `risk:tier2` issues). |
| `proofOnlySkips` | The skips of a new job that only the proof of the gate turned on. The job saves them (`skipsByProof`) and drops them after its branch or worktree exists when the proof fails in that tree. |
| `cleanGlobs`, `globProblem`, `MAX_TIER2_GLOBS`, `MAX_GLOB_LENGTH`, `MAX_SETTINGS_TIER2_GLOBS` | The Tier 2 glob checks, in `src/tier2-lists.ts` for the file limit and re-exported here. |
| `RunFlags` | The flags of one `crew run` that `resolveRunOptions` reads. Both are in `src/run-options.ts` for the file limit; `src/settings.ts` re-exports them. |
| `PhaseSkips` | `skipPlan`, `skipReview` (ADR 0045) and `pickSkips` (ADR 0046), in `src/phase-skips.ts`: the settings and `RunFlags` share them. |
| `phaseSkipNotes` | The lines a start prints for the phases it skips, and a warning when review and push approval are both skipped (the owner's choice, ADR 0045). |
| `SETTINGS_ENGINES`, `SettingsEngine`, `ClaudeSettings`, `checkEngine`, `checkClaudeSettings` | The agent engines in `settings.json` (`pi`, `claude`), your skills allowlist `claude.skills` (`<plugin>:<skill>` or `user:<skill>`, `SKILL_PART`; a bare name is refused) with `claude.pluginDirs` and `claude.skillDirs` (none that is or holds `~/.claude`) (#195), and their checks. In `src/run-options.ts`, re-exported here. |
| `autoAnswerFor`, `MAX_SUMMARY_MINUTES` | `autoAnswer` for a folder: its own value, else the global one, else on (#208). The largest `summaryMinutes`: 1440. |
| `autoMergeFor` | `autoMerge` for a folder: its own value, else the global one, else on (#116; auto merge also needs proof of the gate). |

## src/settings-update.ts

Out of `src/settings.ts` for the file limit (#399): `updateSettings` is described in the `src/settings.ts` section, which re-exports it. It reads `BOOLEANS`, `checkTier2`, `checkSettings` and `repoKey` from there.

| Name | Purpose |
| --- | --- |
| `BOOLEANS` | The settings keys that hold a true or false. |
| `checkTier2` | Refuses a `tier2` that is not one of `ask`, `proposal` and `skip`. |

## src/owner-rules.ts

The owner's rules (#273, #278, `docs/adr/0029-owner-rules.md`): `allowedCommands`, `approvals` and `askOnly`. Pure; the checks that need the gate's rules are in `src/owner-check.ts`.

| Name | Purpose |
| --- | --- |
| `APPROVALS`, `Approvals` | `ask` (the default) and `list`. |
| `ASK_ONLY_NAMES` | The names an `askOnly` list may hold besides command patterns: the stop-list rows `tier2`, `crew-always`, `deleted`, `secrets`. |
| `RETIRED_ASK_NAMES`, `retireAskNames` | `plan`, `push` and `merge`, which `askOnly` named before ADR 0033, and the read of an old settings file that never asks less: `plan` or `push` turns that skip off, `merge` turns Merge my PRs off in its scope. |
| `MAX_OWNER_ENTRIES`, `MAX_OWNER_ENTRY_CHARS` | 40 entries of at most 160 characters per list. |
| `OwnerRules`, `OWNER_KEYS` | The keys in the file and in a folder's entry: `allowedCommands`, `approvals`, `askOnly`, and the rows `commandRows`, `outsideRows`, `turnedOff` (`src/owner-row-keys.ts`). And `gateList` (true or false; a folder's own value wins; ADR 0008 phase 3). |
| `matchesEntry` | An entry is an exact command, or a prefix with one trailing `*`, matched against the whole trimmed command. |
| `askedFor` | Whether a command-list entry (an exact command, or for the gate's allowed list a start) is one a list job's `askOnly` patterns name, so the job's allowed list and the repo's script commands leave it out: a listed command always asks (#299). |
| `isAskName`, `askPatterns`, `asked`, `listedBy` | Which entries are names and which patterns; whether a job's mode still asks for a row; the pattern that makes a command park. |
| `entryProblem` | Why one entry cannot be saved (a variable, a backtick, `-c`, `eval`, `sudo`, a pipe, `;`, `&`, a redirect, a bracket, a hidden character, a wildcard that is not the last character, a length over the cap). |
| `checkOwnerRules` | The file's own check: a bad shape stops the command. |
| `applyOwnerRules` | A panel save onto the global settings or one folder's entry. |
| `ownerRulesFor` | What applies to a folder: its `approvals`, its `askOnly` list in place of the global one, and both scopes' `allowedCommands`. `gateList`: the folder's, else the global one, else false. |
| `splitAllowed` | The owner's entries for a step: exact ones (they go with the grants) and prefixes (the allowed list), less any that overlap an `askOnly` pattern. |

## src/owner-row-keys.ts

The owner's command rows in `settings.json` (ADR 0008 decision 4 of northernaut-pi, `docs/adr/0029-owner-rules.md`): only their shape. The limits the gate also checks are checked by the gate's own parser (`src/owner-rows.ts`), so crew and the gate never disagree.

| Name | Purpose |
| --- | --- |
| `CommandRow`, `OutsideRow` | A block or ask row (`id`, `do`, `cmd`, `note`), and an outside-path row (`id`, `do`: `allow`, `ask` or `block`, `path`, `note`). |
| `FOLDER_DELETERS`, `deleterProblem`, `DELETER_LOCK` | The built-in rows that delete a folder or untracked files (`danger:rm-rf`, `danger:find-delete`, `danger:xargs-rm`, `danger:rmdir-s`, `danger:remove-item`, and since #313 `danger:git-clean`: `git clean -f` removes an untracked Tier 2 file, and only this row refuses it): `turnedOff` refuses them with `DELETER_LOCK`, "crew keeps it on, it cannot be turned off". |
| `RESERVED_PREFIX` | `crew.`: ids crew gives to the rows it builds from `allowedCommands` and `askOnly`; an owner's row may not start with it. |
| `checkRowKeys`, `applyRowKeys` | The file's check (an unknown field or a bad `do` is an error), and a panel save (each key sent replaces the old value, empty clears it). |
| `mergeRows` | Both scopes' rows: a folder's row with the same id replaces the global one. |

## src/owner-rows.ts

`CREW_COMMAND_RULES` v1 for one step (northernaut-pi ADR 0008 phase 2b), built from the settings and read by the installed gate's own `parseCommandRules` before it is sent.

| Name | Purpose |
| --- | --- |
| `commandRulesFor` | The value for a job's next step, or undefined when none of the three new keys applies (no variable, and the gate's rules are not even loaded: the step is main's). `commandRows` become `rows`; `outsideRows` become `outside`; `turnedOff` becomes `off`, only ids the gate marks `locked: false` and never a folder deleter; an id of a `GATE_ROWS` row of kind `list` (the allow list) goes only in the `list: 1` value, where it applies, and there for a CI or fix job too (it only asks more). `allowedCommands` (exact and prefix) and `askOnly` are not mapped: they keep the grants, `CREW_ALLOWED_COMMANDS` and crew's own list mode on every engine. `list` is 0 (phase 3); `exposes` and `runsCode` are never sent (northernaut-pi #101). A CI, fix or plain job gets block and ask rows only. A value the parser calls unreadable, or gate rules that do not load, throw: the step does not start. |
| `runsWorkerCode`, `BuiltRules`, `unreadable` | `run: 1` only where crew already accepts running worker code with no person (a sandbox with no network, or `testsLocally`): the rule `allowedFor` uses. The value; the park text. `BuiltRules.json` is the owner's rows for every engine (absent with none); `BuiltRules.list` is the Pi value with `gateList` on: `list: 1`, and the owner's exact allowed commands (`ownerCommandsFor`, so only with a reader) as `allow` rows `crew.allow.<n>` after the owner's rows, as many as the gate's parser reads and its 60 rows hold (a dropped one is said on stderr; the command still runs alone, as a grant). Never for a crew-plain job. |
| `rowsProblem` | The save-time check: the gate's parser reads the scope's rows, and a `turnedOff` id must be a row the installed gate lets an owner turn off. A row command with a `\` is named first, in crew's own words (`backslashProblem`). |
| `backslashProblem` | A row command that holds a `\`: the gate's parser reads none (northernaut-pi 8db78da) and names several causes at once, so crew says which row and to write the path with `/`. `rowsProblem` returns it at save; `commandRulesFor` throws it before a step. |

## src/gate-rows-api.ts

The parts of the installed gate's `gate-rows` module that command rows need, loaded the way DurableEngine loads the gate's rules. `RowsApi` (`parseCommandRules`, `GATE_ROWS`, `GATE_RULES_SCHEMA`, `isReadOnly`), `GateRowInfo` (`id`, `kind`, `reason`, `locked`), `CommandRulesParse` and `loadRowsApi(piRepo)`, which names a gate that is too old.

## src/gate-view.ts

What the Rules view reads from the installed gate. `GateView` (its `schema`, its `rows`, `readOnly`, `dead` (the outside rows the gate ignores, from its `deadOutsideRows`, northernaut-pi 8db78da; absent with an older gate), and a `problem` when its rules did not load), `gateView` (never throws) and `readsRows` (schema 3 or later and no problem: only then are the owner's rows in force).

## src/owner-check.ts

| Name | Purpose |
| --- | --- |
| `ownerCommandProblems` | The save-time refusals of the allowed commands: the grant checks of #180 and the gate's own `isOutbound` and `isDangerous`. Gate rules that do not load refuse every entry. | A prefix entry is also checked with the space after it, so `find . -exec *` meets the `-exec` rule (#299). A prefix on a program that runs repo code or other programs is refused too, whatever follows the program word (#299): `runsRepoCode` reads the program with `programWord` (basename, lower case, no `.exe`/`.cmd`/`.bat`/`.ps1`, no version suffix) and looks it up in the closed set `RUNS_CODE` (package managers and runners, interpreters and shells); `git` alone or with an option before its subcommand counts too. The exact command is saved.
| `programWord`, `runsRepoCode` | A command's program word as the closed set names it (basename, lower case, no `.exe`, `.cmd`, `.bat` or `.ps1`, no version suffix), and whether a start runs repo code or another program: the program is in the set, or it is `git` alone or with an option before its subcommand (#299). |

## src/owner-job.ts

| Name | Purpose |
| --- | --- |
| `ownerCommandsFor` | The owner's allowed commands for a job's next step, read fresh from `settings.json` (never `.crew.json`): empty for a CI job, a fix job and a plain job. | With the gate's environment readers for the job's folder (`reads`, `envReaderFor`, passed at each step by `roleStep`) an exact entry that reads the environment is left out (#299). `reads` is required: with no reader every exact entry is left out (fails closed, #309).

## src/list-mode.ts

| Name | Purpose |
| --- | --- |
| `refuseUnlisted` | In a list mode job, a command the gate could not check parks only when an `askOnly` pattern matches (the park names it). Every other one is refused for the rest of the job and logged. A command that cannot be granted (an environment reader, a crew command for a person) parks as before. |
| `listNote` | What the worker is told in its next prompt: the mode, what a person is asked for, and how the owner allows a command. |

## src/gate-rows.ts

The permission gate's rules as the panel shows them, a pinned copy with a reason for each (`tests/ci.test.ts` compares the patterns with `tests/fixtures/gate-rules.ts`).

| Name | Purpose |
| --- | --- |
| `GateRow` | One row: the pattern as written, and a reason. Shown only when the installed gate's own rows (`GATE_ROWS`, `src/gate-view.ts`) did not load. |
| `GATE_DANGEROUS`, `GATE_OUTBOUND` | The gate's dangerous and outbound command patterns. |
| `GATE_OTHER` | The gate's rules that are not one pattern: outside paths, secrets and environment readers, crew's state, Tier 2, person-only commands. |

## src/rules-view.ts

| Name | Purpose |
| --- | --- |
| `RuleRow` | One row of the Rules view: source (`built-in`, `gate`, `yours`), action, pattern, reason, whether it is locked, and for the new rows its `kind`, `inactive` (the installed gate does not read command rows), `neverFires`, `canTurnOff`, `off` and `note`. |
| `BLOCK_NOTE` | "stops the command when it is typed; it does not stop code the worker writes and then runs", under every block row. |
| `DEAD_ROW` | Why an outside row is shown inactive: the gate ignores it, since its path leads into your home folder, crew's home or Pi's agent folder (the gate marker's `rowsIgnored`). |
| `rulesView` | The rows and the owner's settings for one scope. With the installed gate's view (`GateView`) the built-in gate rows are `GATE_ROWS` (locked unless `locked: false` and no folder is deleted); without it, the pinned copy, all locked. A gate row of kind `list` (`LIST_KIND`, the allow list of northernaut-pi e9a7596) has the action `allow` and can be turned off. |

## src/panel/rules-save.ts

| Name | Purpose |
| --- | --- |
| `saveChecked` | The panel's settings save: `updateSettings`, then `ownerCommandProblems` for the allowed commands, then the file. Nothing is written when an entry is refused. Rows are checked for every scope the save changes, as a step gets them (#313): a folder's save its merged set, an All folders save the global set and every folder's merged set, so the gate's 60-row limit counts both scopes. |
| `replacedNotes` | What a save's rows replace, in words, for the answer of `POST /api/settings` (`rowNotes`): a folder's row with the id of an All folders row takes its place in that folder (#313). The panel shows it after "Changes saved.". |

## src/panel/run-args.ts

| Name | Purpose |
| --- | --- |
| `pickSkipsArgs` | The panel's `pickSkips` as `--pick-skips` or `--no-pick-skips` (ADR 0046), or the error: not a boolean, a CI job, or `crew-plain` with it on. Undefined gives none. |
| `pickModeArgs` | The panel's `pickMode` as `--pick-mode <mode>` (#381), or the error: a bad mode, or any mode for a CI job. Undefined gives none. |
| `costCapArgs`, `approvalsArgs` | The panel's `costCap` and `approvals` as `crew run` arguments, or the error. `approvals` is for a local job only. Moved here from `src/panel/runner.ts` for its file limit. |
| `modelArgs` | The panel's `models` as `--model role=model` arguments, or the error. Moved here from `runner.ts` (400-line limit). |

## src/tier2-lists.ts

| Name | Purpose |
| --- | --- |
| `DEFAULT_TIER2`, `ALWAYS_TIER2` | Crew's built-in Tier 2 list and the gate's own rules, equal to the gate's (a test compares them with `tests/fixtures/gate-rules.ts`). |
| `CREW_ALWAYS_TIER2` | Claude Code's config files (`.claude/**`, `**/.claude/**`, `.mcp.json`, `**/.mcp.json`, `CLAUDE.md`, `**/CLAUDE.md`, `CLAUDE.local.md`, `**/CLAUDE.local.md`, #193): always Tier 2 in crew's checks after `ALWAYS_TIER2`, whatever `risk-map.yml` says, and sent to the gate in `CREW_TIER2_GLOBS`, for every engine. |
| `builtinTier2` | The built-in list less the entries an exclude names exactly, never less than `ALWAYS_TIER2` (#143). |
| `excludeProblem`, `cleanExclude` | Why an entry cannot be in `tier2Exclude` (not an exact built-in entry, or one of the gate's own rules), and the checked list. |
| `TIER2_PAIRS`, `pairProblem` | The entries that only free a file together (`.env*` with `**/.env*`, `package.json` with `**/package.json`, `.npmrc` with `**/.npmrc`), and why a list that applies holds half of one. `checkSettings` refuses that, for the global list and for each folder's with it. |
| `orphanHalves`, `dropOrphans` | The entries of a folder's list that are half a pair once the global list applies with it, and the `repos` with those taken out (an entry left empty goes). A save that only puts protection back uses them (#167). |
| `cleanGlobs`, `checkGlobs`, `MAX_TIER2_GLOBS`, `MAX_GLOB_LENGTH` | Trims and checks a list of Tier 2 globs (`checkGlobs`: the file's own list must already be trimmed and listed once). A glob that could never match a repo path is an error. |
| `MAX_SETTINGS_TIER2_GLOBS` | The settings' share of the gate's `MAX_TIER2_GLOBS` (83): a list, and a folder's list with the global one, hold at most this, since a job with no `risk-map.yml` sends the gate the built-in list (`DEFAULT_TIER2`, with `ALWAYS_TIER2` in it) and `CREW_ALWAYS_TIER2` in `CREW_TIER2_GLOBS` too, 17 globs once `dropCovered` leaves out each entry whose `**/` form is also there (#193). A new built-in entry must not lower it. A settings file near the limit gets this error, not the gate's limit at a job's start. |
| `globProblem` | Why one Tier 2 glob cannot be saved, or undefined. `cleanGlobs` uses it, and so does the panel's `POST /api/globs`, so the rule is in one place (#149). |

## src/config.ts

| Name | Purpose |
| --- | --- |
| `CrewConfig` | The settings type. |
| `SandboxConfig` | The type of the `sandbox` key. |
| `DEFAULT_SANDBOX` | The default sandbox (#186): `node:24-bookworm-slim`, no network. `CrewConfig.sandboxDefault` (`auto` or `off`) and `CrewConfig.sandboxFrom` (`settings`: settings `on` set the sandbox) come only from crew's settings, never `.crew.json`. |
| `sandboxSetBy` | How to turn a sandbox off where it was set (#186 review M1): settings `on`, crew's default, or the repo's `.crew.json`. Every refusal of an engine that cannot use the sandbox says it. |
| `RoleModels` | A model for each role that it names. |
| `ModelSetting`, `ModelSettings` | A role's model in the settings or `.crew.json`: a name, or `{ model, fallback }` (#117). |
| `checkModelSetting` | One role's model setting as written: a safe name, or exactly `{ model, fallback }` with two safe names that are not the same model (the reasoning level does not count). |
| `layerModels` | Each role's model and fallback from model settings in order: a later layer that names a role replaces both, so a fallback never outlives its model. |
| `ARC_TOOLS` | The Arc tools, by exact name. |
| `ALLOWED_TOOLS` | The most each role can have. |
| `DEFAULTS` | The default settings. |
| `MAX_COST_CAP_USD` | The highest cap: 50. |
| `UNLIMITED`, `CostCap` | A job cost cap of no amount: the exact word `"unlimited"` (#396, ADR 0041). `CostCap` is a number or that word. |
| `checkCostCapValue` | A job cost cap from any source: `UNLIMITED`, or a finite number above 0 and at most `MAX_COST_CAP_USD`. Else an error that names the word. |
| `overCap`, `capLeftUsd`, `capText` | A cap's rules: over it (never for unlimited), what it leaves (Infinity for unlimited), and its text (`$5` or `unlimited`). |
| `MAX_SPEND_CAP_USD` | The highest spending cap for all jobs: 5000. |
| `TEST_TIMEOUT_MS` | 30 minutes: how long crew's own test run may take, on the host or in a sandbox container. |
| `SAFE_ARG`, `SAFE_PATH` | Patterns for values passed to Pi. |
| `validateConfig` | Checks settings, tools, model names, fallbacks and limits. |
| `repoConfig` | Reads `.crew.json`, with no checks. |
| `loadConfig` | Returns the defaults, merged with the settings, `.crew.json` and the operator's models. `layers.sandbox` (settings `sandbox`, #186): `on` sets `DEFAULT_SANDBOX` (with `sandboxFrom: "settings"`) where `.crew.json` has no `sandbox`; `auto` or `off` goes to `sandboxDefault`; `sandboxDefault` and `sandboxFrom` keys in `.crew.json` are dropped. |
| `withJobModels` | Puts a job's own models over a config, and checks the result. A role it names has no fallback. |
| `jobConfig` | A job's config for its steps: `withJobModels`, then a Claude Code job's models and fallbacks as saved at its start (`startModels`), so a worker's edit of `.crew.json` cannot move a step to Pi or change the proof (fix-INT1); then the model picker's picks (`applyPicks`). |
| `applyPicks` | The model picker's picks over the role models, never over `--model` (ADR 0037). A picked role falls back to its own model; a pick of its own model at another level keeps its fallback. Idempotent. |
| `validModelName` | Is this a model name that crew can pass to Pi? |
| `sameModel` | The same model, whatever its reasoning level (fallbacks, #181, the judge). |
| `parseModelArgs` | Reads every `--model <role>=<model>`. |
| `CI_ROLES` | The four roles of a CI job. |
| `JOB_ROLES` | The roles one job's `--model` can name: the CI roles and the triager (#114). |
| `PICK_ROLES` | The roles the model picker may pick a model for: planner, worker, reviewer (ADR 0037). |
| `operatorModels` | Parses `CREW_MODELS`. |
| `piRepoDir` | The northernaut-pi checkout: `--pi`, then `CREW_PI_REPO`, then `~/dev/northernaut-pi`. The CLI, the panel and the durable engine all use it. |
| `DEFAULT_CHAT_BUDGET_USD`, `MAX_CHAT_BUDGET_USD` | What one chat answer may spend by default ($0.05) and at most ($5): the bounds of `chatBudget` in settings (#265). |

## src/types.ts

| Name | Purpose |
| --- | --- |
| `PrBaseMismatch` | `findPr` found an open PR into another branch than the job's base: the push waits for a person (#40). |
| `Role`, `JobStatus`, `StepStatus` | Word lists. |
| `PickMode` | How the model picker weighs cost (#381): `cost`, `moderate` or `best`. `Job.pickMode` is set at the start, only when the picker picks for the job; absent means `best`. |
| `PickMove` | The move a later pick names for the worker after a round that came back (#414): `same`, `level`, `model` or `env`. `Job.picks.move` keeps the one crew checked. |
| `Step`, `Job` | The job file. See [The job file](how-it-works.md#the-job-file). |
| `AutoCause`, `Answer`, `JudgeCall`, `Checkpoint` | The data of the layers before a person, in `src/layers-types.ts`: a cause with an automatic answer, a line of what crew answered without a person, the judge's call on a step, and a checkpoint (#208, #179). |
| `AutoMergeState` | A job's auto merge and revert net (#116, #189), in `src/layers-types.ts`: the phase (`checks`, `watch`, `end`), when it began, the looks so far, the PR and its base, the merge commit with its parent and the checks that passed there, the revert PR, and the result. |
| `CommandAsk`, `PendingCommand`, `NotGrantable` | A command the gate could not check, with its reason, Jev's rating (`jev`) and `why` no grant can allow it; one that waits for a person, with the role and round that asked; and the reasons a grant is not possible (#101). |
| `Finding` | One issue that a step reported. `dependsOn` (#327) is the finder job's issue that the finding waits for; `blockedBy` is set once GitHub holds the link. `dependsOnBranch` (#330): the finder job had no issue, so the finding waits for a PR from this branch to merge (the issue text holds the marker). |
| `IssueRef`, `StartSetup` | An issue or PR as crew's duplicate checks read it (`searchIssues`, #114, #118), in `src/issues.ts`; a triaged job's start options, in `src/flow-new-job.ts`. Re-exported here. |
| `ReviewComment` | A review thread a review fix answers, and whether crew replied on it or GitHub refused the reply (#132). In `src/fix-review.ts` since #176, for the file limit of `src/types.ts`; `src/types.ts` re-exports it. |
| `Scenario`, `CiState`, `Handoff` | CI data, in `src/ci-types.ts` (moved for the file limit; `src/types.ts` still exports them). |
| `TestRunner` | Runs the test command. |
| `StepRequest`, `StepResult`, `Engine` | The engine interface, in `src/engine-types.ts` (moved for the file limit; `src/types.ts` still exports them). `StepRequest.budgetUsd` is what the step may still spend, and `startPrompt` the whole prompt on a resume (#172). `Engine.holdsBudget(model)`: the engine holds that step to `budgetUsd`, so crew reserves it against the spending cap (#200). `StepError.gateLog` (a failed step's evidence, kept by `runCounted`). `StepRequest.gateLog`: the job's gate log path (`CREW_GATE_LOG`; `stepEnv` sets it). `StepResult.refusalRules` and `gateLog`: the rule id of each refusal by its text, and the gate marker's schema 3 or later; `recordStep` keeps them on the step (`Step.refusalRules`, `Step.gateLog`), and a `CommandAsk` has its own `rule`. `StepRequest.listRules`: the `gateList` value a Pi step sends in place of `commandRules` (`PiEngine.runStep` alone swaps it in; `stepEnv`, which the other engines use too, never carries it); `StepResult.gateNote`: a warning about the gate setup that changed no decision, kept on the step (`Step.gateNote`, `recordStep`; an attempt with no warning removes it) and shown in the job's details. `LIST_PI_ONLY`: the note of a durable or Claude Code step that had `listRules` (`RouterEngine`, `DurableEngine`). |
| `Actions` | The Git and GitHub interface. `commentIssueOnce` posts the comment of an accepted proposal on an issue, once (#137). `searchIssues` lists the issues or PRs of origin or a given repo (`gh issue list` / `gh pr list`, search text as one value), `assignIssue` assigns one to you, `prRepo` gives the repo `gh pr create` targets (#114). `createIssue` takes no label or one, and a repo. `blockIssue` (#327) marks an issue as blocked by another issue of the same repo. `firstMerge` finds the merge of a commit (#94). |

## src/board.ts

| Name | Purpose |
| --- | --- |
| `BoardIssue`, `BoardResult` | Types. |
| `runsAlone` | True for `risk:tier2`. Every other issue may share slots. |
| `holdsSlot` | True if a job holds a slot. |
| `endedAsProposal` | `proposed`, or a job at `proposal` (also one saved before `proposed`). |
| `proposalIssues` | Issues whose newest job ended as a proposal, accepted, rejected or not decided (`proposed`): `readyIssues` leaves them, so a pass never plans the same Tier 2 change in a loop. A person starts one by hand (#137). |
| `urgent` | Sorts `priority:high` first. |
| `readyIssues` | Finds and orders the ready issues: not taken by a job that holds its issue (`givesBack`), not left to people after a proposal (`proposalIssues`, and `left` from `<CREW_HOME>/proposals.json`), every blocker closed, and not held for a branch (`heldFor`, #330). |
| `heldNote` | #330: why an issue that `GhBoard` read as held (`heldFor`: its text's marker names a branch with no merged PR) may not start: Start job and a list run refuse with it. |
| `pickIssues` | Chooses what to start now. |
| `issueTask` | Turns an issue into a task. With `copiedText` (a list run's job, or one issue started with a skip, #123), the task has no link to the issue, and says that its text is the whole task. |
| `Seen`, `changedSince` | When the person last looked at each issue, and why an issue is newer than that. Shared by list runs and a Start job with a skip (#123). |
| `gh` | Runs the GitHub CLI. |
| `GhBoard`, `allPages`, `withBlockers` | `issues` reads open issues and blockers, `issue` only one issue. `setStatus` moves the project card. |
| `withClaim` | A short lock on starting a job for an issue or a PR fix, so one issue or PR gets one job. |
| `boardLockFile` | The board pass lock of one repo. |
| `runBoard` | One pass, with that repo's lock. Refuses a skip: Auto-pick picks issues no person chose. |
| `startIssue` | Starts a job for one issue the human chose. Refuses a closed issue, an open blocker and a second job. Passes a skip only when the caller set it for this issue, with `handPickedSkips` (#123). |
| `startListIssue` | A list run's next issue (#96): as `startIssue`, with the run's id and its two skips and the issue's text from when the person picked it, under the repo's board pass lock only while it claims. Comes back when the job is saved; its `job` ends when the job stops. |
| `claimChecked`, `claimIssue`, `giveBack` | The checks and the claim both starts share, and giving the issue back when the job was cancelled at the start. A list run's cancel during a start calls `giveBack` too (#138). |
| `issueJob` | The job that holds an issue of a repo: one that gave it back (`givesBack`: cancelled, or an accepted proposal) does not. |
| `withBoardLock` | Runs work with a repo's board pass lock; refuses at once when another holds it. |
| `boardPass` | The work of one pass. |

## src/board-cli.ts

`crew board`, moved out of `src/cli.ts` for its file limit.

| Name | Purpose |
| --- | --- |
| `boardMain` | An Auto-pick pass, one issue (`--issue`), or a list run (`--issues`, `--list`). Board jobs never follow the global skips. |
| `boardJobOptions` | What a board job follows: filing and the Tier 2 mode from the settings, and the skips only from `--issue`'s own `--skip-plan-approval` and `--skip-push-approval` (#123). Refuses those flags without `--issue`, or with no permission gate (through `resolveRunOptions`). |
| `listArgs`, `seenArg` | Reads `--issues 12,15,18`, or `--list <run>` with `--skip`, `--cancel` or `--dismiss`, and `--seen <n>=<time>,...`. Refuses a mix with `--issue`, `--max`, `--dry-run`, and `--repo` with `--list`. |
| `listSummary` | A list run for the terminal: each issue's outcome, the current one, the PR, the note. |

## src/board-start.ts

Moved from `src/board.ts` (#394), and still exported from it where noted: the options a board job starts with.

| Name | Purpose |
| --- | --- |
| `BoardJobOptions` | What a board job follows: issue filing and the Tier 2 mode from the settings, and for `startIssue` alone the two skips the person turned on for that one issue (#123). The global skips never reach it. |
| `byStranger`, `labelAfterEdits`, `LABEL_FIELDS`, `LabelNode` | (#449, ADR 0052) A maintainer's `crew:ready` label counts only when it is newer than the issue's last body edit (`lastEditedAt`) and its last title change (`RenamedTitleEvent`), read with `LABEL_FIELDS` in GraphQL (`GhBoard` for a stranger's labelled issue, and the panel's Board query); the same second, or events crew did not read, is no. A label the author set themselves (an issue form's `labels:`, or a workflow acting for them) does not count. `GhBoard` takes the title and body from the same read as the label time, so the job gets the text the check passed. `byStranger`: the author has no write access, so a job started through the label works from the copied text, with no link to the live issue and its comments. |
| `MAINTAINER_LABEL`, `strangerNote` | (#446, ADR 0052) Who may start a board job: an issue whose author has write access to the repo (GitHub's `author_association` OWNER, MEMBER or COLLABORATOR), or one with the `crew:ready` label, which only people with triage or write access can set. `strangerNote` says why an issue waits, else undefined; an association crew did not read counts as no write access. A board pass leaves such an issue, and Start job and a list run refuse it before it is assigned; the Board card says it waits for a maintainer. |
| `issueRepoOf` | `host/owner/name` of the repo an issue lives in, from its URL; saved on the job (`issueRepo`), because in a fork clone it is upstream, not origin (#137). |
| `anySkip`, `handPicked` | Whether any phase skip is on, and the skips saved with `handPickedSkips` for the one issue a person started. |
| `claimStartOptions` | The `StartOptions` that `claimIssue` hands to `crew.start` for a claimed issue. |

## src/list-follow.ts

Moved from `src/list-run.ts` (#394): the PR half of a list run, with the limits it uses. `src/list-run.ts` exports the two limits too.

| Name | Purpose |
| --- | --- |
| `MAX_LIST_FIXES` | Fix checks and review fix jobs a run starts on one PR, together: 2. Then it pauses. |
| `LIST_MAX_WAIT_MS` | How long a run waits on one PR, or for its issue to start: 24 hours. Then it pauses. |
| `now`, `pause`, `waited` | The run's clock, a pause with a note, and a wait with a note that pauses past `LIST_MAX_WAIT_MS`. |
| `PrNow`, `openPr`, `checkPr` | The PR as read this tick, the entry's PR while it is open, and the checks, fix jobs and merge conditions for it. |

## src/list-run.ts

A list run (#96, ADR 0012): issues you picked, in your order, one at a time. State in `<CREW_HOME>/lists/<id>.json`.

| Name | Purpose |
| --- | --- |
| `ListDeps` | What a run needs: a `Crew`, the store, GitHub, gh for PR reads, and the local diff of the PR (`diff`). |
| `localDiff` | The PR's change in the main checkout: the base fetched from origin, to the head crew pushed. |
| `LIST_POLL_MS` | How often a run looks at its PR while it waits: 2 minutes. |
| `createList` | Checks and saves a new run. Refuses with every reason at once: no permission gate, a list that is empty, longer than 20 or repeats an issue, another running or paused list in the folder, an issue that is closed, already has a job, or is blocked by an issue not earlier in the list. |
| `currentJob` | The run's newest job for an issue: its issue job, or a fix job on its PR. A cancelled job a person resumed past does not count. |
| `driveList` | Drives a run until it ends or pauses, holding the run's lock. Refuses while another run in the folder is running or paused. `skip` leaves the current issue. A paused run resumes with fresh caps. |
| `cancelList` | Rejects the current job, then ends the run; asks the driving process to stop when there is one. |
| `tick`, `followJob`, `startNext`, `checkPr`, `startFix` | One step of the run: follow the current job (resume one a crashed process left; pause on a stop), start the next issue (skip a closed, taken or blocked one; pause on one edited since the pick), read the PR (merged, closed, failing checks, changes requested, waiting) and merge it, start a fix job. |
| `seeChecks` | Keeps the check names seen on each head of the PR, so a check of an earlier head must pass on the new one. |
| `otherRun`, `dropSkips` | Another running or paused run in the folder (one at a time), and removing the run's skips from a job left behind by Skip or Cancel. At a Cancel, a job another process still holds is left as it is: the cancelled run's job skips nothing anyway. |
| `takeText` | A resume after an edit: the issue's text now becomes the run's copy, unless GitHub changed it after the person looked (`seen`). |
| `Seen`, `changedSince` | When the person last looked at each issue (GitHub's `updatedAt`), and why an issue is newer than that. |
| `finishCancel` | Ends a cancelled run: rejects its current job, then marks the run cancelled. Only the process that holds the run's lock runs it: the driver, or `cancelList` once the driver let go. `cancelList`'s wait is the guard (#138). |
| `cancelAsked` | A cancel request, or a run file another process marked cancelled, read again from disk. `startNext` checks it just before the start (then no job starts) and right after; a cancel that came while it created the job makes the driver ask that job to stop (`askToStop`, then cleared), wait for it to settle, end the run, and give the issue back (card to Todo, `giveBack`) (#138). A start that threw does all of this too, and its error goes in the issue's note. |
| `nap`, `pause`, `skip`, `waited` | Helpers: sleep until the next poll (woken by a cancel), and the three ways a step ends. |

## src/list-claims.ts

A list run's claims on GitHub (#275).

| Name | Purpose |
| --- | --- |
| `takenNote` | The note `#n is taken by @x: skipped` when an assignee other than the user is on the issue, else undefined. `startNext` and `claimAll` use it. |
| `claimAll` | At the run's creation: assigns the user to each issue, skips one taken by another login or one that cannot be assigned, and sets `assignedByCrew` only when crew added the assignment. |
| `releaseClaims` | Removes the user from issues the run gave up (skipped, rejected, or not merged in a cancelled run) that crew assigned. A failure keeps the flag and says so in the note. |

## src/list-state.ts

The saved state of list runs, apart from the driver.

| Name | Purpose |
| --- | --- |
| `ListRun`, `ListEntry` | The run (status, current index, notes), and one issue (its title and text when picked, outcome, PR, fix count, wait start, the last change request handled). |
| `LIST_ID` | The run id pattern. |
| `listRunActive` | Whether a run is running, read from `CREW_HOME`: a list job skips an approval only then. A file that cannot be read counts as not running. |
| `listsDir`, `loadList`, `saveList`, `listRuns` | The run files. `listRuns` adds `driver`: the pid of the process that drives a run now. |
| `dismissList` | Dismiss (#138): a run that ended (done or cancelled) gets `dismissed`, under its lock, so the Board no longer shows it. A running or paused run is refused. |

## src/list-pr.ts

What a list run reads about its PR, through gh from a folder that is not the repo. Every read throws on a gh failure.

| Name | Purpose |
| --- | --- |
| `ListPrState`, `readListPr` | The PR now: open, merged or closed, its head and base, draft, GitHub's merge state and review decision, the checks on its head commit, and the names of those that succeeded (not skipped or neutral), its labels and its file count. |
| `defaultBranch` | The repo's default branch: where a PR with no chosen base goes. |
| `changesRequested` | The reviews that ask for changes, from people with write access (`REVIEWER_PERMISSIONS`): whether one still asks, and the newest one crew has not started a fix for. |
| `behindBy` | How many commits of the base the PR's head lacks. |
| `prFiles` | The PR's files as GitHub will merge them, for the stop table. A rename counts as a deleted old path. GitHub lists at most 3000: with the PR's own count, a shorter list throws. |
| `ghFor` | The gh of one repo. `src/merge-gh.ts` uses it too. |

## src/plain-shape.ts

The judge's plain shape (#208, #221), moved out of `src/list-stops.ts` for its file limit.

| Name | Purpose |
| --- | --- |
| `CREDENTIAL_SUB` | `git credential` or a `git credential-<helper>` subcommand (store, cache, osxkeychain, manager, libsecret, ...): never plain, since it prints or stores a login (re-review I2). |
| `notPlain` | Why a command is not of the plain shape the judge may grant: printable ASCII, no shell syntax outside double quotes, a double-quoted argument of literal text only (no `$`, backtick or backslash but `\"` and `\\`), no shell or wrapper word (as a program name: any case, no folder, no `.exe`, `.cmd`, `.bat`), no path as a command word. The command word of every part, in both readings, and the first word of every segment of a quoted argument that could be a command line (`--run "X=1 node -e 1"`, `"(node -e 1)"`; a quoted path with a space is a path), must be a program crew knows, in a plain form (`PROGRAMS`, fix round 5): `ls`, `cat`, `head`, `tail`, `wc`, `od`, `hexdump`, `xxd`, `grep`, `diff`, `uniq`, `cut`, `tr`, `echo`, `printf`, `pwd`, `which`, `test`, `true`, `false`, `cd`; `rg` (no `--pre`, `--hostname-bin`), `sort` (no `--compress-program`), `find` (no `-exec`, `-execdir`, `-ok`, `-okdir`, `-delete`, `-fprint*`, `-fls`); `git` (no option that runs a program: `-x`, `--exec`, `-O`, `--upload-pack`, `--receive-pack`, `--extcmd`, `--tool`, `--ext-diff`, nor `difftool`, `mergetool`, `bisect`) and `gh` read forms (`view`, `list`, `status`, `diff`, `checks`), never `gh auth` in any form nor an option that prints a token or secret (`--show-token`, review I6); `npm`, `pnpm`, `yarn` `test` or `run <name>` (pnpm and yarn also without `run`) for a name the repo-scripts rule grants; `tsc`, `eslint`, `prettier`, `vitest`, `jest`, `ruff`, `mypy`, `pytest` (no `-p`) with plain args; `go test`, `go vet`, `go build` (no `-exec`, `-toolexec`, `-vettool`, `-overlay`); `cargo test`, `cargo build`, `cargo clippy`, `cargo fmt` (no `--config`, `-Z`). Any other program (`pythonw`, `ts-node`, `tsx`, `ipython`, `nix-shell`, `tmux`, `python3.12`, ...) is not plain, nor is quoted text whose first word could be one, such as a commit message. The interpreters `node`, `python`, `python3`, `deno` and `bun` (no pipe into one) take only these forms (fix round 4): `--version`, `-V` or `--help`; `node --test [project paths]`; `node <project script> [plain args]`; `python -m <pytest, unittest, mypy, ruff, black, flake8 or pylint> [plain args]` (not coverage, tox or nox: they run other code, fix round 5); `python <project script> [plain args]`; `bun test`, `deno test`, `deno check` with project paths; `bun run <name>` for a script the repo-scripts rule grants. Plain args are project paths, or flags with no `=`. Any other option, a URL or `data:` operand, a pipe into it: not plain. Every word is read twice: as the shell reads the quotes, and with every quote and backslash taken out (PowerShell keeps a backslash literal). |
| `scriptNames`, `ScriptNames` | The repo's own script names from a job's `repoCommands` (`npm run <name>`, `npm test`), for `bun run`. |
| `plainWords`, `bare` | The words of each part of a plain command in both readings, and the command with its quotes and backslashes taken out, for `commandStop`. |
| `withoutHarmlessRedirects` | The command with each `2>&1`, `2>/dev/null` and `>/dev/null` outside double quotes blanked (#341), each a word of its own after a space, as the gate's `HARMLESS_REDIRECT` reads them: they write to no file, so the judge may grant `npm test 2>&1 \| tail`. Any other redirect is still not plain. |

## src/list-stops.ts

The stop list of every unattended change (#188, ADR 0024) and a list run's table (#96, ADR 0012), in one place for @oecer's decisions.

| Name | Purpose |
| --- | --- |
| `LIST_STOPS`, `ListStopRow` | A list run's table (ADR 0012). Each row: what it looks for, `stops` (true: stop; false: continue), and its matching paths. A `.env` file (any letter case, not `.env.example`); a deleted file, a changed binary file or more than `MAX_REMOVED_LINES` lines removed; a Tier 2 path; CI config, `package.json` or a lockfile (ci-deps); crew's or the gate's rules, Claude Code config, git hooks or package manager config (rules, always stops); a gitlink or `.gitmodules`. Rows to be decided stop. `listStopNote` takes another table (`localStops`) and prefix too. |
| `CI_GLOBS` | CI config (`.github` and the CI folders as paths of their own, `.github/workflows/**`, `.github/actions/**`, GitLab, CircleCI, Azure, Bitbucket, Buildkite, Travis, Drone, Woodpecker, Jenkinsfile, Semaphore, AppVeyor, Cloud Build, CodeBuild, Tekton): auto merge never merges a PR that changes it. |
| `localStops` | A local job's stop list: a Tier 2 path; crew always stops (files that change how crew or your tools run: the rules row's globs, `.crew.json`, git hooks and the `core.hooksPath` folder, package manager config, `TOOL_RUN_GLOBS`, gitlinks and `.gitmodules`); a tracked file deleted that the plan does not name; a file that looks like a secret. |
| `needsPerson` | The one check of whether an unattended change needs a person (#188): a list job's table, or a local job's `localStops`, on the job's Tier 2 globs; on a plan's paths a planned deletion stops, on the diff (with the job's plan) it does not stop again, and the added files the main checkout ignores count as secrets. The note starts `stop list:` (`list run stop:` for a list job). A row of the list of stops that is off never stops a local job (ADR 0036): `crewFiles`, `deletes`, `secrets`. A list job keeps its table. |
| `localStopRows` | A local job's stop-list rows that can stop it: in the list mode only the rows `askOnly` names, and never a row the owner turned off (ADR 0029, ADR 0036). `needsPerson` and the step-end Tier 2 check (ADR 0050) use the same rows. |
| `listPauseGoesOn` | Whether a list run pause is skipped with no person (the `listRun` row off, ADR 0036): never the spending cap or repeated errors, which would skip every issue. |
| `TOOL_RUN_GLOBS` | Also always a stop in a local job: agent context files Pi loads into every step (`AGENTS.md`, `AGENTS.override.md`, in any folder), hook managers (`lefthook.yml`, `lefthook.yaml`, `.lefthook.yml`, `.lefthook.yaml`, `lefthook-local.yml`, `lefthook-local.yaml`, `.lefthook-local.yml`, `.pre-commit-config.yaml`, `.overcommit.yml`, `.huskyrc*`, `.lintstagedrc*`, `lint-staged.config.*`, `simple-git-hooks*`, `.simple-git-hooks*`), Pi's `.agents` folders (`.agents/**` in any folder: skills Pi loads), editor and dev-environment runners (`.vscode/tasks.json`, `.vscode/launch.json`, `.vscode/settings.json`, `.devcontainer/**`, `.devcontainer.json`, `.tool-versions`, `.envrc`, and every mise config path: `mise.toml`, `.mise.toml`, `mise.*.toml`, `.mise.*.toml`, `mise/**`, `.mise/**`, `.config/mise.toml`, `.config/mise/**`). Not in a list run's table. |
| `PUSH_GUARD_GLOBS` | Files whose change always stops a skipped push for a person (#77): the ci-deps and rules rows' globs together (`CI_DEPS_GLOBS`, `RULES_GLOBS`). CI config (`.github/`, GitLab, CircleCI, Azure, Bitbucket, Buildkite, Travis, Drone, `Jenkinsfile`), `risk-map.yml`, `product-pack.yml`, `.crew.json`, `.pi/`, Claude Code's config (`.claude/`, `.mcp.json`, `CLAUDE.md`), any `package.json`, package manager config (`.npmrc`, `.yarnrc*`, `.yarn/`, `bunfig.toml`, `.pnpmfile.cjs`, `pnpm-workspace.yaml`), lockfiles, `.gitmodules`, or a git hook folder. |
| `MAX_REMOVED_LINES` | 300: more lines removed than this stops the run. |
| `FileChange` | One file of a change, with `binary` when git counts no lines for it. |
| `LIST_PAUSE_STATUSES` | The job statuses that pause a run. |
| `listStopNote` | The note for a change: each row that stops and matches, with its files. The tier2 row names where its matching globs come from (`ruleFor`, #148): `risk-map.yml`, settings, crew's always-Tier-2 list or crew's built-in list; a bare glob, whose source crew does not know, reads "risk-map.yml or settings". |
| `Tier2Glob` | A Tier 2 glob with its source (`Tier2Source`), or a bare glob. |
| `planChanges`, `listPlanStop` | The paths a plan names, and the table on them, for a list job or a job that skips its plan. A path is deleted only when the planner wrote `(deleted)` after it in the Files cell; words in the Step cell never count (#139). |
| `stopListPush` | The table on the diff before every unattended push (was `listPushStop`, list jobs only). A diff crew cannot read stops it. |
| `listMergeJobStop` | Before a merge: the verdict is APPROVE, the cost is within the cap, and the PR's head is the commit crew pushed. |
| `notPlain` | Re-exported from `src/plain-shape.ts`. |
| `partStop` | Why one part of a plain command is on the stop list: a deletion, a network code runner, a git write outside the tree, `git -c`, `git credential`/`git credential-*` (re-review I2), a dependency change. |
| `commandStop` | The judge's stop list for a command (#208), fail closed: `notPlain` first (with the job's own script names), then the stop words on every word of each part in both readings, options skipped: a deletion, a dependency or lockfile change, a migration, or a path word on this table's stop rows (a `.env` file, a Tier 2 path, CI config, a lockfile, the rules files, `.gitmodules`). |

## src/rules-age.ts

| Name | Purpose |
| --- | --- |
| `PI_PIN` | The northernaut-pi commit crew is pinned to; a test keeps it equal to the `ref` in `.github/workflows/ci.yml`. |
| `rulesAgeProblem` | Whether the gate rules crew's steps run (`gateRulesSource`) are older than `~/dev/northernaut-pi` or than `PI_PIN` (#221 final review I2), decided by git: older when the source's commit is an ancestor of the other (`git merge-base --is-ancestor`, in the repo that has both). A pin in neither repo is said too. No git checkout, or an answer that is no commit: nothing (crew cannot tell). `crew status` prints it as a warning first; the Permission gate and Claude Code gate rules checks of the System tab warn with it. |

## src/gate-where.ts

| Name | Purpose |
| --- | --- |
| `onPath` | The file a command name runs as (#339): the name itself when it holds a path, else the first `PATH` folder that has it (on Windows `;` between folders, `Path` when `PATH` is not set, and each `PATHEXT` ending for a bare name). Undefined when there is none. |
| `shortCommit` | A folder's short git commit (`git rev-parse --short HEAD`, 5 s at most, `core.fsmonitor` off), or undefined. Git does not look above the folder (`GIT_CEILING_DIRECTORIES`): a folder inside another checkout has no commit. |
| `gateWhere` | The line the gate warnings end with (#339): the Pi command and its file (`onPath`), the gate package Pi's personal settings name (`installedGateRoots`) with its commit or "commit unknown", and crew's pin (`PI_PIN`). A terminal and the panel can find another `pi` on their own `PATH`; this names the one the step used. |

## src/skills-age.ts

| Name | Purpose |
| --- | --- |
| `skillsRulesNote` | The note a new job's first stop carries when a role skill crew loads (planner, implementer, fixer, reviewer, from `<northernaut-pi>/skills`; the reproducer skill has no such section) has no "In a crew job" section, so the checkout is older than v0.4.0 (#246). Nothing when a skill is missing, cannot be read, or all have it. A note, never a stop. |

## src/exit-cleanup.ts

| Name | Purpose |
| --- | --- |
| `removeOnExit` | Removes crew's own temp folder (`crew-nohooks-*`, `crew-no-gh-*`) when the process exits (#248), best effort: a removal that fails does not change the exit. Returns the folder. |

## src/gate-proof.ts

Proof that a run's steps get the northernaut-pi gate (#188, ADR 0024). The gate answers no question of its own, so crew reads what Pi will load and fails closed.

| Name | Purpose |
| --- | --- |
| `trustedGateSource` | (#447 review) Whether a Pi package source is a git source of `trustedGateRepo`: `gatePackageSources` accepts it besides the old `northernaut-pi` name, so the check before every step finds a fork with another name. |
| `trustedGateRepo` | (#447, ADR 0052) The repo `gateProven` and `installedGateRoots` trust as the gate: `CREW_GATE_REPO` (`owner/repo` on GitHub, for a fork or a moved repo), else `Northernaut-AI/northernaut-pi`. The owner matches in any case, the repo name exactly. A value that is not `owner/repo` (a `.git` at the end is dropped) trusts no package, so the proof fails closed. |
| `gateRulesSource`, `gateRulesRepo`, `GateRulesFrom`, `installedGateRoots` | The one resolver for every place crew loads gate rules (#221 N3): the durable engine's gate, the Claude Code hook's copy, the layers, the repo scripts and the System tab. `CREW_PI_REPO` when set; else the gate package Pi loads from its personal settings (a git entry where Pi installs it, or a local path entry, `installedGateRoots`, in Pi's order; each only when its `package.json` name is `northernaut-pi` and it has `extensions/lib/gate-rules.ts`, #221 final review I2); else `~/dev/northernaut-pi`. So crew's gate is the one Pi runs. `gateProven` reads the same settings entries. |
| `gateProven` | Not crew-plain, plain `pi`, the gate's files installed where Pi loads them (fix round 4), the gate's own package source in Pi's settings (Northernaut-AI/northernaut-pi on GitHub, in any spelling Pi takes, host and owner in any case; a source that only ends in `northernaut-pi` is another package), and every filter that applies keeps the gate's file `extensions/permission-gate.ts`, with Pi's own rules and globs: every entry of that source (not only the first) and its `extensions` filter (`pi config` writes `-extensions/permission-gate.ts` there), every local path entry that is the gate's install folder or a folder whose `package.json` names `northernaut-pi` (a local path crew cannot resolve is no proof), the top-level `extensions` of Pi's settings and of the `.pi/settings.json` in the folder where the steps run, for the files they load (as in Pi, never a package's files: a person's own globs keep the proof; another path to the gate's file that they load and turn off outranks the package and is no proof). A real entry in that `.pi/settings.json` is proof only as an `autoload: false` change of a personal one that does not turn the gate off: any other loads the gate from inside the job's tree. A glob crew cannot read (braces, classes, extglobs), or a spelling of the source crew cannot read, is no proof. Unknown is no proof. The skips' default and auto merge (with the job's own tree) need it. |
| `jobGateProven` | The proof on the job's engine (ADR 0024, combined branch): Pi and durable, `gateProven`; Claude Code, crew's own hook, proven by phase 1's live check on each Claude Code step, unless a step failed it (`gateUnseen`); a model that is not `anthropic/*` (`runsOnClaudeCode`) runs on Pi and needs `gateProven` too. `crew run`, `afterBranch`, auto merge and the panel's default skips (`defaultGateProven`) use it. |
| `sandboxBashProven` | `gateProven` with `extensions/sandbox-bash.ts` among the package's files that must load (#186 review C1): false for crew-plain, a `CREW_PI` of your own, a filter in Pi's settings or in the repo's `.pi/settings.json` that drops sandbox-bash, or a source crew cannot read. `PiEngine` refuses a sandboxed step without it, and the default sandbox falls back to the host. A static proof: another package that registers its own `bash` is past it. | `sandboxExtensionArgs` gives a sandboxed step's `--no-extensions` and `-e` arguments for exactly the gate and sandbox-bash of the package Pi's personal settings name (undefined when no such folder has both files). The static proof stays as the early message; the load marker (`src/pi-markers.ts`) is the proof at run time.
| `runsOnClaudeCode`, `LIVE_CHECK_FAILED`, `configModels`, `stepModels` | RouterEngine's rule for the models it runs on Claude Code; the refusals of the live hook check (src/engines/claude-json.ts), which set `gateUnseen` in `runWithFallback`; the models of a job's config (fallbacks and the model picker's lists included, ADR 0037) and of its steps (their fallbacks included). |
| `filterKeepsGate` | Pi's `applyPatterns` for the gate's file in a package entry: absent all, `[]` none, plain globs select, then every `!glob` drops, `+path` adds back, `-path` drops, whatever their order (what `pi config` writes). |
| `gitRepoOf` | A package source as Pi reads it: a git repo (host, `owner/repo`), `other` (npm, or a local path), or undefined for a git spelling crew does not read. |
| `piGlob` | One glob as Pi's minimatch reads it (case-sensitive; `*`, `?` and `**` never match a name that starts with a dot; a last `**` takes at least one name), for `*`, `**`, `?` and plain text; undefined for other syntax. |

## src/auto-merge.ts

Opt-in auto merge (#116) and the revert net (#189), ADR 0024. Only crew's own process, after the job's last step.

| Name | Purpose |
| --- | --- |
| `AUTO_MERGE_WAIT_MS`, `pollMs` | Each phase waits at most 30 minutes; the looks are 15 seconds apart, doubling to 5 minutes. |
| `MergeDeps` | The store, crew's home, gh and git (run from crew's home), the revert's push and PR, and a clock and sleep for tests. |
| `mergesItself` | Crew will merge this job's PR itself: a local job of the person's own that needed no person, with `autoMerge` on. Its PR opens ready, not as a draft. |
| `HOLD_LABEL` | The label `crew:hold` that stops a merge. |
| `beginAutoMerge` | Starts the checks phase of a done local job when `autoMerge` is on for its folder. Never a CI, fix, list or board job, nor one that opened no PR because its origin is no GitHub host (`noPr`, #223); a job a person approved anything in, or one with no gate, gets the reason instead. |
| `lookOnce` | One look at a job's phase, saved: the checks phase merges (`mergePr`, squash, `--match-head-commit`) or leaves the PR open with the reason; the watch phase compares the merge commit's check runs with its parent's and reverts on a new red. Past the phase's time, it ends. |
| `driveAutoMerge` | `crew run` and `crew resume`: waits, merges and watches with the backoff, holding the job's lock only for each look. A panel run (`CREW_PANEL_RUN=1`) only starts the phase. |
| `mergeAfterApprove` | `crew approve`: a job with `skipMergeApproval` that the approval finished goes into auto merge, as the end of a run does (#267). |
| `catchUpAutoMerges`, `catchesUp` | After a person's command (never before it, never after `reject`, `delete` or a list cancel, never in CI): one look at each open phase that no process holds and whose next look is due. |
| `watchAutoMerges` | The panel's waiter: a timer that runs the same looks every 15 seconds, one pass at a time. |
| `mergeDeps` | The real gh, git and push, run from crew's home. |
| `closeOnStop` | A rejected or cancelled job's open phase ends: crew leaves its PR as it is. |

## src/auto-merge-checks.ts

Out of `src/auto-merge.ts` for the file limit (#399).

| Name | Purpose |
| --- | --- |
| `few` | The first five names, then "and n more". |
| `notYet` | Why crew does not merge now, re-validated from GitHub: a reason to wait, `{ leave }` for good, `{ noCi }`, or undefined. |
| `PrNow` | The PR as `readListPr` reads it. |

## src/merge-gh.ts

What auto merge and the revert net read on GitHub, through gh from crew's home. A gh failure throws: crew looks again later.

| Name | Purpose |
| --- | --- |
| `RequiredCheck`, `requiredChecks` | The PR's required checks (`gh pr checks --required`), or `none` when the base requires none. The JSON array counts whatever gh's exit code (1: a check failed, 8: pending). With no array, only gh's two known messages are answers; other output is an error. |
| `changeRequested` | Whether any reviewer's latest review asks for changes, whatever their access. |
| `unresolvedThreads` | How many review threads are not resolved. |
| `mergeCommit`, `parents` | The commit GitHub made for the merge, and a commit's parents. |
| `onBranch` | Whether a commit is on a branch (REST compare): the gh-error path accepts a merge commit only when its one parent is on the PR's base. |
| `noCiNow` | Whether the repo has no CI at all, read fresh with REST only: no active workflow (every page), no check suite on the head, no check run or status on the base's last 5 commits. Unknown throws (wait): a failed read or page, no count in the output, a workflow list that does not add up to GitHub's total, or no base commit. |
| `rerun` | One re-run of a red check before a revert: an Actions job by its job id, any other check run by GitHub's rerequest. |
| `CheckRun`, `checkRuns`, `red`, `green` | The check runs on a commit, the newest of each name; a run that finished red (failure, timed out, startup failure; not cancelled) or green (success). |

## src/ci-refs.ts

CI config outside the known CI paths: the files that the CI config at a PR's head names as local. Auto merge refuses a PR that changes them.

| Name | Purpose |
| --- | --- |
| `localRefs` | The globs one CI file names as local, read wide on purpose: GitHub's `uses: ./dir` (the folder; `./` alone is the action at the repo's top: its `action.yml`) and an `action.yml`'s own `main`, `pre`, `post` and `image` files, GitLab's `include` (`local:` and any .yml path that is not a URL), Azure's `template:` (from the repo's top and from the file's folder; not `x.yml@repo`), a Jenkinsfile's `load`. |
| `ciGlobsAt`, `MAX_CI_FILES`, `MAX_CI_LINES`, `MAX_CI_REFS` | `CI_GLOBS` plus every file the CI config at a commit names as local, and what those name in turn, read from GitHub's tree and blobs. Throws (unknown: no merge) when the tree is cut short, a file cannot be read, or a cap is passed: 200 CI files, 20000 lines, 500 local paths. It hands the event loop back every 2000 path tests. Auto merge keeps the answer per head commit (`ciGlobs` in its state). |

| Name | Purpose |
| --- | --- |
| `openRevert` | The revert of crew's merge commit on origin's base: `git merge-tree --merge-base` and `git commit-tree` as crew in a relay repo whose object store is the checkout's (no checkout, no hooks, no repo config), pushed to `revertBranch`, with a PR. Throws when git cannot revert it cleanly. |
| `revertTree` | The tree with crew's merge taken out: `git merge-tree --merge-base` from git 2.40, else a three-way `read-tree` in a scratch index and `write-tree` (git 2.38 and 2.39). |
| `revertBranch`, `revertBody` | `crew/revert-<job>`, and the PR body: what crew merged, which checks went red, and that a person merges it. |

## src/issues.ts

| Name | Purpose |
| --- | --- |
| `NOT_FILED` | The start of the note when issues are not filed. |
| `parseFindings` | Reads the `crew-issues` blocks of a step's text. |
| `cleanModelText` | Model text crew posts on GitHub, a filed issue's or an accepted proposal's: `safeMarkdown`, with emails and home folders hidden too. |
| `withoutFindings` | The text without its blocks. |
| `addFindings` | Saves what a step reported, one for each title. |
| `pendingFindings` | The findings that are not filed. |
| `issueBody` | The text of a filed issue. With `dependsOn` set it adds the line that says the issue needs the finder job's work and is blocked by its issue (#327). With `dependsOnBranch` set instead, the line names the branch, and the marker line (`holdMarker`) follows (#330). |
| `findingBranch` | #330: the finder job's branch (`pushTo`, else `branch`) when the job has no issue and the finding names a file the job changed, as `findingDependency` decides it. Undefined for a job with an issue (GitHub's link holds it) and for a branch name `holdMarker` refuses. |
| `findingDependency` | #327: the finder job's issue number when the finding's `where` names a file the job changed (`changedFiles` in the main checkout, from `workBase` to the pushed or reviewed commit, or to the newest step head when a step ran after the step that made that commit, as a fix step after the push does (#333)). Undefined for a job with no issue or no worker step, and for a file the job did not change. A diff crew cannot read still gives the number: better held than started on a base without the work. |
| `unlinkedFindings`, `needsFiling` | #327: the filed findings, in the finder issue's own repo, that have `dependsOn` and no `blockedBy` yet; and whether filing has work left (a finding to file or a link to make). A stop files again when `needsFiling`. |
| `NOT_BLOCKED` | The start of the note when a filed issue could not be marked as blocked. `withFilingNote` replaces it like `NOT_FILED`. |
| `fileFindings` | Files what is left, at most 10. Returns a note if some are left. A new issue whose finding names a file the job changed gets `dependsOn`, and after it is created `blockIssue` marks it blocked by the job's issue (`blockedBy`). A failed link keeps the issue and the note says `Retry: crew issues <job> --file`; the next pass, also with nothing left to file, tries it again. A duplicate is never linked. |
| `fileAll` | Files what the steps reported, once each, and puts what is left in the job's note. Moved from `src/flow.ts`. `auto` (a stop): a `fileEnhancements` job's ideas keep to `MAX_ENHANCEMENTS_PER_JOB`. |
| `fileEnhancementsNow`, `MAX_ENHANCEMENTS_PER_JOB` | #118: after a step that ended cleanly, a `fileEnhancements` job files its pending ideas at once, labelled `enhancement`, at most 10 a pass and 20 new issues a job; never a CI job without `ci.fileIssues`, never with `noIssues`. Always saves the job. `fileFindings` also skips an open issue that names every `file:line` of the `where` (a host-side `searchIssues`, shared with #114). |
| `withFilingNote` | The stop reason, then what is still not filed. |
| `uniqueFindings` | The first report of each problem, by title or by file and line. |
| `issuesLine` | One line for the job summary. |
| `clean`, `checkFinding`, `sameTitle`, `number` | Helpers. |
| `BLOCK`, `WHERE`, `MAX_PER_PASS` | Patterns and the limit. |

## src/ci.ts

It also exports everything from `ci-checks.ts`, `ci-pack.ts` and `ci-pr-body.ts`, so imports from `ci.ts` keep working.

| Name | Purpose |
| --- | --- |
| `CiArgs`, `CiStatus`, `CiResult` | Types. |
| `parseCiArgs`, `parsePublishArgs` | Parse the flags. |
| `parseCostCap` | Checks a `--cost-cap` value. |
| `optionValue`, `positionalCi`, `resultPath` | Argument helpers. |
| `ciStatus`, `ciExitCode` | Map a job to a result status and an exit code. |
| `ciResult`, `failedResult` | Build the result. |
| `ciStepSummary` | One line for each step, for the run log. |
| `CI_DROP_ENV`, `scrubbedEnv` | Variables that steps and tests do not get. |
| `fetchIssue`, `readTaskFile`, `ciIssueTask` | Read the task. |
| `ciBase` | Finds the PR base. |
| `ciMain`, `publishMain` | The entry points. They always write a result and return an exit code. |
| `agentResult` | Keeps the agent job's cost, tests and steps. |

## src/ci-handoff.ts

Moved from `src/ci.ts` (#394), and still exported from it: the hand-off bundle that `crew run --ci --handoff` writes and `crew publish` pushes.

| Name | Purpose |
| --- | --- |
| `ISSUE_REF` | The `owner/repo#N` pattern. |
| `checkHandoff`, `publishHandoff` | Verify and publish a hand-off. |
| `CiGitActions` | Git for CI: branches from the checkout, plain `git push` (the base class's, with no saved push URL), draft PRs, `handoff`. |

## src/ci-test-runner.ts

Moved from `src/ci.ts` (#394), and still exported from it.

| Name | Purpose |
| --- | --- |
| `shellTestRunner` | Runs the test command, with `scrubbedEnv` and `withoutGitLogin` (review I5): it runs code a worker wrote, outside the gate, so it gets a step's git credential clearing. |

## src/ci-checks.ts

| Name | Purpose |
| --- | --- |
| `reproTestEdits` | Reports what the fix did to the reproduction test. |
| `diffLines` | Reads the added and removed lines of a diff. |
| `TEST_FILE` | The pattern for test files. |
| `TEST_SETUP` | Files that make a pass of the test command prove nothing when a diff changes them (#81): `package.json`, test configs, `Makefile` and more. Moved here from `src/flow-steps.ts` for crew improve's test check (#187). |
| `planScenarios`, `scenarioProblems` | Read scenarios, and check their tests. |
| `tier2Globs`, `tier2Sources`, `mergeTier2`, `Tier2Source`, `Tier2Origin` | The Tier 2 globs of a folder, each once with its source: always, built-in (with no `risk-map.yml`), `risk-map.yml`, folder or global. The settings only add (#153). `mergeTier2` leaves the settings' excludes out of the built-in list (never the always list), before the settings' globs, as the gate does (#143). They need the crew home, to read the settings. |
| `settingsTier2Globs` | The globs the settings add for a folder (its own, then the global ones, once each) (#145). |
| `settingsTier2Exclude`, `jobTier2Exclude` | The built-in entries the settings leave out for a folder (`tier2Exclude`, both scopes, #143), and for a job's checks and steps (`CREW_TIER2_EXCLUDE`): only a job that saw no `risk-map.yml` on any side at its start; a CI job, those it saved then (`ci.tier2Exclude`). |
| `jobTier2Sources`, `jobTier2Globs` | A job's Tier 2 globs (#159): the `risk-map.yml` it read from the main checkout at its start (`job.riskMap`), for the whole job, then the settings, read fresh. A job saved before reads the main checkout's file now. Crew's plan, push and list run checks use these. Less what the job frees (`tier2Lifted`, `skipTier2`, ADR 0034). |
| `liftable`, `SECRET_TIER2` | Which Tier 2 sources a person may free for one job: the built-in list, your paths and your exceptions (source `exception`), never Always or a `risk-map.yml` entry (ADR 0034). Skip Tier 2 rules never frees `SECRET_TIER2` (`.env*`, `.npmrc`) or a glob in `skipTier2Except`, which a job that skips gets as the source `exception`. |
| `GateLimitError` | What `gateTier2Globs` throws for a list the gate would cut, so `addWorktreeMap` names the branch only for that error (#163). |
| `gateTier2Globs` | The gate's `CREW_TIER2_GLOBS` for a job's step (#159): every glob crew's own checks use (a CI job: its saved list and the settings). Throws when the list has more than 100 globs or one over 200 characters, the gate's limits; `newJob` calls it, so such a job does not start. |
| `riskMapGlobs`, `riskMapAt`, `tier2Builtins` | The globs in a repo's `risk-map.yml` (`riskMapAt`: in a commit, read with `git show` before a worktree of it exists, #163; a file over 64 KB, or one that is not a blob, throws, as does a git error), the built-in lists (the gate's defaults and its always list, `risk-map.yml`, `.pi/**`, `**/product-pack.yml`; a test keeps them equal to `tests/fixtures/gate-rules.ts`, #144). |
| `globToRegex`, `tier2Hits`, `plannedTier2` | Tier 2 checks. `globToRegex` reads `**/` as zero or more whole folders, as the gate does from northernaut-pi 8f50549 (`**/.env*` is not `process.env`). |
| `planShapeErrors`, `PLAN_LINES` | Why crew cannot read a plan as the planner template (#231): no numbered row, a row without 6 cells, a Tier other than 0, 1 or 2, an empty Files, Test or Done when cell, no `Out of scope:` or `Verify:` line. `PLAN_LINES` finds those two lines, also for the reviewer prompt. The Tier error does not repeat the cell's text, so a note never says Tier 2 for it. Rows are read with `planCells`. |
| `planCells`, `planRowReadings` | The cells of a plan table row (#342): a `|` ends a cell only outside a code span and not written `\|`; `\|` is a `|` in the cell; a backtick that nothing closes is plain text. `planShapeErrors` uses it. `planRowReadings` gives it and the row split on every `|` (as GitHub markdown and the panel read it; one reading when both agree): `plannedTier2`, `planChanges` and `planPaths` take what either finds, so a code span hides no Tier 2 file and no deletion. |
| `planFiles` | The paths in a plan row's Files cell, each with whether the planner marked it `(deleted)` (#139). The marker never hides a path from the Tier 2 check. |

## src/ci-pack.ts

| Name | Purpose |
| --- | --- |
| `yamlSection`, `yamlValue`, `readPack` | Read `product-pack.yml`. |
| `resolveTestCommand` | Finds the test command. |
| `ciAllowedCommands` | The commands that the gate allows. |
| `ciCostCap` | Finds the CI cap. |

## src/repo-scripts.ts

| Name | Purpose |
| --- | --- |
| `SCRIPT_NAMES`, `allowedScriptName` | #176, ADR 0020: the script names crew collects: `build`, `lint`, `format`, `fmt`, `check`, `typecheck`, `types`, `test`, alone or before a `:` (`lint:fix`), and `^[A-Za-z0-9][A-Za-z0-9:_.-]*$`. Any other name is never collected. |
| `TOOL_HEADS`, `bodyRuns` | The local tools a body may call. `bodyRuns` splits a body on `&&`: each command must start with a tool head (as whole words), or be `npm run <name>` / `npm test` of an allowed name, with no more words. A body with `$`, a backtick, `|`, `;`, `<`, `>`, a lone `&`, a newline, `npx`, or a code flag after an interpreter (node's `-e`/`-p`/`-c` in any short cluster and `--eval`/`--print`, also with `=`; python's and a shell's `-c` in a cluster or `--command`; perl's and ruby's `-e`; PowerShell's `-c`/`-e`; cmd's `/c`, `/k`) is refused, as is one the gate's `isOutbound` or `isDangerous` flags (a rule that throws refuses). Returns the scripts it runs, or undefined. |
| `repoScriptCommands` | The commands for a `package.json`, in its order: `npm run <name>` for each accepted script, then `npm test`. A name is accepted when it is allowed and its body and npm's `pre<name>` and `post<name>` pass `bodyRuns`, and each script they run is accepted and runs none itself (one level deep). |
| `repoCommandsAt` | The commands of `repoScriptCommands` for `package.json` in commit `sha` (a full SHA), read with `git ls-tree` and `git show`, never from the tree; over 256 KB or not a plain file: not read. Judged with the gate rules of the northernaut-pi checkout (`CREW_PI_REPO`, `loadGateRules`): none when they cannot be loaded, or when git cannot read the commit (fail closed). |
| `npmScriptShell` | npm's own default shell for scripts (`sh`; on Windows `ComSpec`, else `cmd.exe`): `stepEnv` sets it as `npm_config_script_shell` for a Pi engine step with repo commands (`scriptShell`), which beats a `script-shell` in a project or user `.npmrc`. |
| `MAX_REPO_COMMANDS`, `MAX_REPO_COMMAND_CHARS` | At most 100 commands, each at most 200 characters. |

## src/ci-pr-body.ts

| Name | Purpose |
| --- | --- |
| `redact` | Hides tokens. |
| `safeMarkdown` | Makes model text safe for a PR body. |
| `splitPrSummary` | Separates the reviewer's "PR summary". |
| `ciPlan` | Removes the "Waiting for go" line. |

## src/improve/index.ts

| Name | Purpose |
| --- | --- |
| `Improver` | The run. Each job's trials follow its own sandbox decision (`sandboxCfgOf`, #251), never today's config; a job that needs a sandbox that is not available fails the run with "not comparable: no sandbox", and a replay on another such job is left out (noted). A fix job's trial takes its tools from crew's defaults, never from the PR worktree's `.crew.json` (#260). Methods: `run` (with `compact`: merge and cut, kept when not worse and replayed; the winners together through `combineEdits`; the sweep of killed runs, also when only a replay on another job may start a container, #260), `armRun`, `workSample` (the test check last, after the #81 guard), `reviewSample`, `replay`, `step` (through `TrialRunner`), `guard`, `verify`, `budgetNote`, `save`, `finish` (keeps an earlier note). |
| `SAMPLES`, `SMALL_EDIT_SAMPLES`, `SMALL_EDIT_CHARS` | In `src/improve/score.ts`, re-exported here. `IMPROVE_CAP_USD`, `TRIAL_STEP_TIMEOUT_MS`, `FAILED_STEP_ESTIMATE_USD`, `STEP_RESERVE_USD` and `BudgetExceeded` are in `src/improve/trial.ts`, re-exported here. See [crew improve](improve.md#limits). |
| `RealRepoTouched` | The error that stops a run when a trial changed the real repo. |
| `isFinished` | True for jobs that improve can learn from. |
| `replayable` | A finished job with a plan and a start commit: a trial can run it again. |
| `isLesson`, `MANY_ROUNDS` | A failed job, or one with 3 or more review rounds, that no step runs: the coach reads it, no trial runs on it (#187). |
| `pickLessons`, `LESSON_JOBS` | The latest 3 lessons, the run's own job left out. |
| `commitMessage` | The message of the commit with the winners (moved from `Improver`). |
| `knownBad`, `knownGood` | The commits for reviewer tests. |
| `totalCost` | All money that the run spent. |
| `judgePrompt`, `listSkillFiles` | Helpers. |

## src/improve/trial.ts

One trial step under a run's own cap, shared by `crew improve` and `crew bench` (#178). Tier 2: it spends money.

| Name | Purpose |
| --- | --- |
| `IMPROVE_CAP_USD`, `TRIAL_STEP_TIMEOUT_MS`, `FAILED_STEP_ESTIMATE_USD`, `STEP_RESERVE_USD` | Limits. See [crew improve](improve.md#limits). |
| `TrialSpend` | What a run spent and may spend. |
| `BudgetExceeded` | The next step would go over the cap. |
| `TrialRunner` | Methods: `step` (the reserve first, the time limit, what is left of the cap, and at most what the spending cap for all jobs has left (`spendingLeftUsd`), as the step's budget for Claude Code; below the reserve there it throws `BudgetExceeded` too, a fresh sandbox container, the estimate for a failed step), `removeContainers`. |
| `trialRules` | The owner's command rows for an improve or bench step (#313), built as a job step's are (`commandRulesFor`), for the checkout whose settings entry applies (the job's own, or northernaut-pi for the coach). Pi sends the value; another engine refuses the step when rows apply. With `gateList` on it also gives `listRules` (`list: 1`, no allow rows: an improve or bench step has no reader). |

## src/improve/coach.ts

| Name | Purpose |
| --- | --- |
| `EDITABLE`, `MAX_EDITS`, `MAX_CHECKS`, `MAX_SKILL_CHARS` | Limits. `MAX_SKILL_CHARS`: the size cap of one `SKILL.md` (#187). |
| `editKind` | The kind of an edit, from its path. |
| `coachPrompt` | The coach's text, with the failed and many-round jobs and, in a sandbox, the test check. |
| `compactPrompt` | The coach's text for merge and cut. |
| `parseCoach` | Reads and checks the coach's reply. |
| `parseCompact` | Reads a merge-and-cut reply as one edit of the whole file; refuses a version that is not shorter or is over the cap. |
| `combineEdits` | The winners applied together in the coach's order: drops a later one over the cap or whose `find` is gone, with the reason (#187). |
| `normalize`, `editProblem`, `cut`, `firstLine`, `checkRules`, `jobSection`, `lessonSection` (fenced as data), `parseReply`, `parseChecks` | Helpers. |

## src/improve/checks.ts

| Name | Purpose |
| --- | --- |
| `splitArgs` | Splits a check into words. |
| `validateCheck` | Returns why a check is refused, or nothing. `TEST_CHECK` passes only with `sandbox`. |
| `TEST_CHECK` | `crew-test-command`: the repo's test command passes (sandbox only, #187). |

## src/improve/score.ts

| Name | Purpose |
| --- | --- |
| `countMusts`, `mustLines` | Counts must-fix items; the must-fix lines themselves. |
| `countMargin` | More approvals (or catches) out of n runs that count as clearly better: 2 up to 3 runs, 3 for 4 or 5 (#187, ADR 0026). |
| `SAMPLES`, `SMALL_EDIT_SAMPLES`, `SMALL_EDIT_CHARS`, `samplesFor` | Runs per arm: 3, or 5 for an edit whose `find` and `replace` are both at most 300 characters, and for a merge and cut at any size (#187). |
| `stats` | Statistics of an arm. |
| `judgeWorkerArm` | Scores a worker or planner edit. `notWorse`: a merge and cut wins when it passes every not-worse rule. |
| `reviewRates`, `judgeReviewerArm` | Score a reviewer edit. `notWorse`: catches no fewer, no more false alarms. |

## src/improve/test-check.ts

The test check of crew improve (#187, ADR 0026), moved out of `src/improve/index.ts` for the file limit. Tier 2: it decides when repository code runs, as `src/improve/checks.ts` does.

| Name | Purpose |
| --- | --- |
| `testSetupChanged` | The changed files that make a pass prove nothing: `TEST_SETUP`, `product-pack.yml`, a deleted `TEST_FILE`. |
| `testsPass` | Runs the test command in `crew-<trial>-tests` with `TRIAL_STEP_TIMEOUT_MS`, never on the host, and removes the container. |
| `sweepDeadRuns` | Removes the containers of runs whose recorded process is gone, and marks them failed. |

## src/improve/env.ts

| Name | Purpose |
| --- | --- |
| `applyEdit` | Applies one edit. Refuses symlinks, and a result over `MAX_SKILL_CHARS` that is not shorter. |
| `safeGitArgs` | Turns off Git helpers and hooks. |
| `GitTrialEnv` | Real trial work. Methods: `fingerprint`, `worktree`, `removeWorktree` (crew bench: only a `bench/<run>-<job>` trial under the trials folder, and its branch only at the tip the run recorded), `headOf`, `branchOf`, `skillsCopy`, `changedFiles`, `runCheck`, `commitEdits`. |
| `run`, `git`, `resolveCommand` | Helpers. |

## src/improve/types.ts

| Name | Purpose |
| --- | --- |
| `Edit`, `EditKind`, `Check` | An edit and a check. |
| `Sample`, `ReviewSample`, `Arm`, `ReplayResult` | Test results. |
| `ImproveRun` | The run record. |
| `TrialEnv` | The interface for trial work. |

## src/panel/risk-map.ts

| Name | Purpose |
| --- | --- |
| `riskMap` | What the Risk map section shows for a scope: the lists, the sources, `excluded` and the folder's `own` entry as the server matches it (#82). Moved out of `server.ts` for its file limit. |
| `saveAnswer` | What `POST /api/settings` answers besides the settings: `excluded` for the scope, from the saved settings alone (a `risk-map.yml` that cannot be read never fails a save), and `dropped`, the orphan halves a put back took out of folder lists (#167). |

## src/panel/house-rules-api.ts

The panel's two reads for house rules (#272), called from `handle` after the token check. Both read a fixed file and never a path from the request.

| Name | Purpose |
| --- | --- |
| `houseRulesApi` | `GET /api/house-rules` and `POST /api/house-rules/import`; undefined for any other request. |
| `effectiveRules` | The view for a scope: the order sentence, the global and the folder's text, the effective text with its source, and the folder's `AGENTS.md`, read only when the folder is one crew knows (a job's folder or a folder in `repos`). |
| `importClaudeMd` | The Import button: `<home>/.claude/CLAUDE.md` with the house rules' size limit, a link that leaves `~/.claude` refused, nothing saved. |
| `SETTINGS_BODY_MAX` | The most bytes of a `POST /api/settings` body: 8,000 characters at 6 bytes each (the worst JSON escape) plus 4 KiB, so rules within the limit always save. A larger body gets a "too large" message, not "invalid JSON body". |
| `MAX_AGENTS_VIEW_BYTES`, `RulesAnswer` | The most bytes of `AGENTS.md` the panel shows (64 KiB; a longer file is not shown, not cut), and the answer's type. The files are opened once, without blocking (a FIFO in a repo cannot hang the panel), and read through that handle. |

## src/panel/server.ts

| Name | Purpose |
| --- | --- |
| `PanelOptions`, `PanelHandle` | Types. |
| `startPanel` | Starts the server. Sets up the watchers and the event stream. |
| `loadToken` | Reads the token, or makes one. In `src/panel/token.ts` for the file limit; `src/panel/server.ts` exports it too. |
| `handle` | Checks access, then routes. |
| `serveStatic`, `sendFile` | Page files and handbook chapters. |
| `sameToken`, `sendJson`, `readBody` | Helpers. |

## src/panel/host.ts

| Name | Purpose |
| --- | --- |
| `isLoopback`, `isWildcard` | Does an address mean this machine, or every network? |
| `hostProblem` | Why the panel must not listen on an address with these flags. |

## src/panel/command.ts

The panel's request checks and the argv of each action, moved from `src/panel/runner.ts` for its file limit. `runner.ts` re-exports `JOB_ID`, `repoPath`, `buildCommand`, `ActionRequest` and `Command`.

| Name | Purpose |
| --- | --- |
| `JOB_ID` | The job id pattern. |
| `NO_AGENT` | The actions that start no agent, so a job's profile does not matter to them. |
| `ActionRequest`, `Command` | Types. |
| `buildCommand` | Turns a request into an exact argv. Throws on anything outside the list. |
| `text`, `jobId`, `baseBranch`, `repoPath`, `flag` | Field checks. |

## src/panel/runner.ts

| Name | Purpose |
| --- | --- |
| `PanelRunner` | Starts CLI runs as separate processes. Methods: `start`, `get`, `list`, `readLog`, `busy`, `records`, `save`. |
| `defaultCli`, `readdirSafe` | Helpers. |

`JOB_ID`, `repoPath`, `buildCommand`, `ActionRequest` and `Command` are in `command.ts`; `runner.ts` re-exports them.

## src/panel/pr-command.ts

The panel's PR actions, moved from `src/panel/runner.ts` for its file limit.

| Name | Purpose |
| --- | --- |
| `prCommand` | The argv of `merge`, `pr-ready` and `fix-pr`: the PR number and full commit id checked, `--reviews` or `--conflicts` (one at most) for a fix job. |

## src/panel/bench-command.ts

The panel's Run benchmark (#228), moved out of `runner.ts` and `server.ts` for their file limit.

| Name | Purpose |
| --- | --- |
| `benchEstimate` | `GET /api/bench`: `benchPlan` of the jobs `crew bench` replays by default, at its default cap. |
| `benchCommand` | The `bench` action's argv: `crew bench --jobs <ids> --yes`, exactly the jobs the sheet showed (1 to 50 checked ids). |

## src/panel/archive.ts

Clear finished on the Jobs tab (#228): the panel's own list of hidden job ids, `<CREW_HOME>/panel/archived.json`. A job file never changes.

| Name | Purpose |
| --- | --- |
| `ARCHIVE_BODY_MAX` | `POST /api/archive`'s body limit: room for its 2000 ids (the default 16 KB holds about 800). |
| `clearable` | What Clear finished may hide: `next` is `none`, or a failed or over-budget job; never one that waits on a decision. `ui/jobs.js` has the same rule. |
| `archivedIds` | The archived ids. A file that is not a list of job ids (or not JSON) is an error that says to fix or remove it. |
| `markArchived` | `GET /api/jobs`: each archived job with `archived: true`. A broken file hides nothing. |
| `archiveChecks` | The failed check **Cleared jobs list** for a broken file, added to `/api/health` and `/api/system`; none when it reads. |
| `setArchived` | `POST /api/archive`: archive `clearable` jobs, put jobs back, or all of them (`all: true`); drops ids whose job file is gone; writes through a rename. |

## src/panel/list-command.ts

The panel's `list` action (#96), and Start job's `board --issue` (#123).

| Name | Purpose |
| --- | --- |
| `listCommand` | The argv: `crew board --repo <repo> --issues <n,...>` for a new run, `crew board --list <run> [--skip \| --cancel \| --dismiss]` for one that exists. |
| `seenArgs` | `seen` (issue number to UTC time) as `--seen`, checked. |
| `boardIssueCommand` | Start job's argv: `crew board --repo <repo> --issue <n>`, with `--skip-plan-approval`, `--skip-push-approval` and `--seen` when the request has them. |
| `listRecord`, `listBusyKey` | What the run record keeps, and what must not run twice: one new run per folder, one action per run. A cancel is never busy. |
| `listRunEnded` | A `list` record whose run file says done or cancelled: not busy, even while its process closes (#138). A new run's record names no run, so its run is the first of its folder created after the record started. |
| `resumeLists` | When the panel starts, each running list run whose process is gone goes on. |

## src/panel/data.ts

| Name | Purpose |
| --- | --- |
| `crewHome` | The home folder. |
| `Profile`, `RunRecord`, `JobView`, `JobFilter`, `TimelineEntry`, `TimelineFilter` | Types. |
| `listRuns`, `listJobs`, `getJob` | Read runs and jobs. A job gets `next`, `profile` and `liveRun`. |
| `alive` | True if a process lives, and, given the run's start, started no later than a minute after it (POSIX; `src/panel/proc.ts`). |
| `mayDrive` | True if a run may be working on a job. |
| `prBases` | Origin's branches for a PR. It reads only the URL from the repo, and runs nothing from the repo's config. |
| `missingGitDir` | A `--git-dir` path that does not exist, so git looks for no repository. |
| `piCommand` | Pi's command name: `defaultPiCommand`. |
| `timeline` | All steps as one list. |
| `runningSteps` | Steps with status `running`. |
| `listImprove`, `boardState`, `listWorktrees` | Other read views. `boardState` reads one repo's board lock, or the oldest of all. |
| `listFolders`, `FolderList`, `FolderKind` | Folder names under the browse root, for the picker. Refuses paths and links that leave the root. Runs nothing from a folder. |
| `readJsonDir`, `allJobs` | Helpers. A broken file is skipped. |

## src/panel/board-data.ts

Moved from `src/panel/data.ts` for its file limit (#268).

| Name | Purpose |
| --- | --- |
| `readBoard`, `BoardData`, `BoardCardIssue`, `BoardCardPr` | A repo's open issues and PRs for a page view. Reads only the origin URL from the repo, and runs `gh` from another folder. A PR carries `hold` (the `crew:hold` label is on it), which the job thread's Merge shows as a reason. It also carries `assignees`, the logins the card shows as chips. |

## src/panel/claude-skills-api.ts

The panel's Skills and plugins section (#346, ADR 0038): the one write path for `claude.*`. The browser sends names only.

| Name | Purpose |
| --- | --- |
| `claudeSkillsView`, `SkillRow`, `AllowlistRow` | What the section shows: every skill discovery found, with `added`, `status` and the `problem` of a refusal (the dry run of the current allowlist plus that entry), and `newer` for a plugin saved from another folder; and each name in the allowlist as `ok`, `refused` or `missing`. |
| `claudeSkillsApi` | `GET /api/claude-skills`, after the panel's token check. Undefined for another path. |
| `saveClaudeSkills`, `SkillsSaved`, `SkillsAnswer` | `POST /api/claude-skills`: `add`, `remove` and `update` by name; a name discovery did not find, a path or an unknown key is `400`. Each added entry is tried on the whole next list through `dryRunAllowlist` and skipped with its reason when it fails; the result is checked once more before `saveSettings`, so nothing a step would refuse is saved. |

## src/panel/health.ts

| Name | Purpose |
| --- | --- |
| `Exec`, `Check`, `HealthOptions` | Types. |
| `defaultPiDir` | Pi's folder. |
| `piVersionArgs`, `piCommandArgs` | The command that asks Pi for its version, and any Pi command with its arguments. A `.cmd` goes through `cmd.exe`. |
| `gatePackageInstalled` | Is the northernaut-pi package in Pi's settings? |
| `realExec` | Runs a command with no shell, for at most 5 seconds. A spawn that throws at once (a `.cmd` on Windows, #227) is a failed result, never a rejection. |
| `mcpServerNames` | Names only, never values. |
| `configuredProviders` | The providers of the models jobs run with by `settings.json`, for the Provider logins row (#212): each role's model and fallback after the global models, and after each folder's on top (`layerModels`), so a default every role replaces is not asked; a name with no `provider/` part is skipped; no `.crew.json`. The picker's model counts, with every `modelChoices` entry, only when the lists are set (ADR 0037). With the Claude Code engine, `anthropic` is left out. |
| `checkHealth` | Runs all [System checks](panel.md#system-tab). The gate row is warn when the installed gate is older than ab2a368 (`missingGateRules`). |
| `gateRulesFile` | The gate rules file crew loads (`gateRulesSource`), or nothing. The Permission gate and Claude Code gate rules checks name its source and commit (`git rev-parse`), and every other copy (an installed or local-path package, the dev checkout) whose commit differs, which crew does not use; a warning when the source is older than the dev checkout or crew's pin (`rulesAgeProblem`). |
| `sandboxCheck` | The System tab's `sandbox` row (#186), as a job's first step decides: "off: set in Settings" for settings `off`; a warn "off: the Claude Code engine cannot use the sandbox" when new jobs start on another engine than Pi, or "off: crew cannot see northernaut-pi's sandbox-bash extension in Pi's settings" when `sandboxBashProven` fails for Pi's folder (review M2), both with no Docker call; else `probeDocker` (the jobs' own probe): "on (Docker <version>)", or a warn "off: <problem>". Each "off" is a fail when settings say `on`. |
| `claudePluginsCheck` | The System tab's `claude-plugins` row (#195): `allowedSkills` (with no project) and `copyAllowedSkills` into a folder deleted after, with every crew tool; `ok` with your skills' names, or `fail` with the reason every step would refuse. |
| `HealthCache` | Keeps the results for 30 seconds. |
| `firstLine` | The first line with text, at most 120 characters. `server.ts` uses it for `modelsError`, so the cause (EINVAL, "not recognized") reaches Settings. |
| `readJson` | Helper. |

## src/panel/pi.ts

| Name | Purpose |
| --- | --- |
| `PiSession` | A type. |
| `listPiSessions` | Pi sessions, newest first. Names only. |
| `listSkills` | The skills in the northernaut-pi checkout. |
| `piBranches` | The current branch and the `improve/*` branches. |
| `parseModelList` | `pi --list-models` as `provider/model` names. |
| `systemData` | `/api/system`: the checks, the sessions, the skills, the branches and the outcome metrics of the last 30 days (#177). |
| `panelDefaults` | `/api/config`'s `pickMode` and `skips`: the Settings values the job sheets show (ADR 0042). |
| `defaultGateProven` | `/api/settings` `gateProven`: the skips' default as `crew run` decides it, on the engine new jobs start on (CREW_ENGINE, else `settings.engine`) with the models they run on (`jobGateProven`). |
| `engineGateProven`, `gateProofs` | The same proof for a new job on one engine, and `/api/settings` `gateProofs`: the proof on each engine, so the panel shows the skips for the engine you select (fix round 1). |
| `defaultEngine`, `proofEngine` | The engine new jobs start on (CREW_ENGINE, else `settings.engine`); `proofEngine` is `/api/settings` `proofEngine`, Pi's for an engine no job could start on, so the panel names the right proof. |

## src/panel/ui/money.js

The job cap helpers, moved from `render.js` for its size limit. `render.js` re-exports them.

| Name | Purpose |
| --- | --- |
| `MAX_COST_CAP_USD` | The same limit as `config.ts`. A test keeps them equal. |
| `canRaiseCap` | True if a job can continue with a higher cap. |
| `asksNewCap` | True if the job went over its own cap and can continue: the thread asks you for a new cap. False for a job that crew's spending cap for all jobs stopped under its own cap. |
| `costPercent` | The width of the cost bar. |

## src/panel/ui/folders.js

Waiting jobs and folder helpers, moved from `render.js` for its size limit. `render.js` re-exports them.

| Name | Purpose |
| --- | --- |
| `isWaiting` | True when the job's `next` says that a person must act, and the job is not archived (a cleared failed job is out of Needs you and the count). |
| `groupByFolder` | Sorts the job list by folder, with jobs that wait for you first. |
| `jobFolder`, `folderName` | The checkout a job belongs to, and its last path part. |
| `recentFolders` | Folders to offer: this device first, then past jobs. |
| `tildePath`, `folderCrumbs` | A path as `~/p/app`, and one breadcrumb per level below the browse root. |
| `typedPath`, `matchFolders` | The folder picker's box: a typed path, or a filter over the listed folders. |

## src/panel/ui/board-columns.js

The Board's columns and the CI chip, moved from `render.js` for its size limit. `render.js` re-exports them.

| Name | Purpose |
| --- | --- |
| `issuesCutNote` | The Board's note when more than 100 issues are open. |
| `boardColumns`, `jobIssue` | The Board's four columns, and the issue a job works on. |
| `ciChip` | CI state in words. |
| `jobIssue` | The issue a job works on: a board job has its number, a CI job its `owner/repo#N`. |

## src/panel/ui/render.js

Pure helpers, with no DOM. The browser and the tests share them.

| Name | Purpose |
| --- | --- |
| `nextAction` | What a human does next, for each status. |
| `statusChip` | The text and colour of a status. |
| `stalled` | True for a running status with no live panel run. |
| `nextHint` | The next-step sentence. |
| `explainStop` | Why a failed or needs-you job stopped, and what to do: provider error, commands the gate blocked, failing tests. |
| `stopText` | Why a job failed: its note, else the error of its last step, else "no error text" (#228). |
| `repoPath` | Checks a repo path from a request: absolute, local, no `..`. |
| `pathArg` | A path from a job file, ready to paste into a shell, or nothing if it holds shell characters. |
| `STATUSES` | Every job status, for the status filter. A test keeps it equal to `JobStatus`. |
| `improvable` | A job improve learns from: the same rule as `isFinished`. |
| `httpsUrl` | A link only if it is https. |
| `relTime` | A time as an age, such as `12m ago`. |
| `parseRoute` | The screen that an address names. It accepts only a known tab or a job id. |
| `routeFor` | The address of a screen. |
| `actionsFor` | Which buttons to show. See [Buttons](panel.md#buttons). |
| `actionLabel` | The text of a button. |
| `confirmCopy` | The text of a confirm sheet. |
| `newJobNotice` | The warning under the New job form. |
| `skipsOf` | Which approvals a settings object or a job skips. |
| `filingFlags` | The flag of the File issues box: `noIssues` for a local job, `fileIssues` for a CI job. |
| `pendingFindings` | The findings that are not filed. |
| `findingsHtml` | The Discovered issues section, as safe HTML. |
| `filterLog` | Filters log entries. |
| `formatElapsed` | Formats a time span. |
| `esc` | Escapes text for HTML. |
| `linkify` | Makes links tappable in safe HTML. |
| `CHAPTERS` | The handbook chapters, in reading order. A test keeps the list equal to the folder. |
| `inlineMarkdown`, `docLink` | Code, bold and links inside a line. A link becomes a link only for the web and for chapters. |

## src/panel/ui/markdown.js

Markdown as safe HTML. It has no DOM access, so the tests load it from disk.

| Name | Purpose |
| --- | --- |
| `agentMarkdown`, `AGENT_MD_MAX` | Text from an agent or an issue as safe HTML: only https links, and no ids. Formats at most the first 50 000 characters and shows the rest as escaped plain text, with a note, and a link's href is at most 2000 characters, so a long output cannot freeze the page and nothing is hidden (#82). |
| `taskParts` | A job's task as a title (the first line, with no Markdown marks) and a body. |
| `headingId` | The anchor of a heading. It gives the same anchor as GitHub. |
| `markdownToHtml` | Turns a chapter into safe HTML. It supports only the Markdown that the handbook uses. |

## src/panel/ui/picker.js

The folder picker, used by New job, the Board and Settings. It is its own dialog over a sheet, so the New job form keeps what you typed.

| Name | Purpose |
| --- | --- |
| `openPicker`, `closePicker` | Open the picker beside the folder in use, and close it. |
| `browseFolders`, `paintPicker` | Load a folder, and draw the lists from what is loaded. A filter needs no network. |
| `pickerKey` | Enter and the arrow keys. |
| `usePickedFolder`, `rememberFolder` | Give the chosen folder to the part that asked, and keep it as recent. |

## src/panel/ui/core.js

What the other page files share.

| Name | Purpose |
| --- | --- |
| `changedSwitch` | A switch's value to save only when the person changed it (`data-initial`), so a default never becomes an explicit value: the skips in Settings and New job. |
| `$`, `view`, `state`, `token` | The page's elements, its state and the token. |
| `api` | Calls the API with the token. |
| `banner`, `showBanner` | The top warning. |
| `notify` | The message at the bottom: results and errors. |
| `chip`, `stuckChip`, `short`, `time` | Small render helpers. |
| `isSplit`, `SPLIT` | Two panes (the inbox and the job) from 768 px up. |
| `markTab` | Marks the nav item of a screen (`navTab`). Moved from `app.js`. |
| `viewHeading` | The screen's first heading, made focusable: a refresh moves the focus there when the control that had it is gone (a card that left Needs you). |
| `showWaiting` | The tab's waiting count and the page title; a change of the count is said once in the `#live` region. |
| `sheet`, `closeSheet` | The sheets: native `<dialog>` elements. |
| `perform` | Starts an action. |

## src/panel/ui/board.js

The Board screen: columns, issue and PR cards, and the sheets to start a job, see checks, and merge. Text from GitHub goes through `esc`, and a link only through `httpsUrl`.

| Name | Purpose |
| --- | --- |
| `takeStartIssue` | The Start job request for one issue, with the sheet's **Skip plan approval** and **Skip push approval** switches read before it closes the sheet (#123). |

## src/panel/ui/list.js

The Board's list runs (#96): **Run a list** (tick issues in your order), and the sheet that the status button opens. The HTML comes from `list-runs.js`.

| Name | Purpose |
| --- | --- |
| `seenFor` | GitHub's `updatedAt` of each issue as the Board shows it, for `seen`. Start job sends it too when a skip is on (#123). |

## src/panel/ui/board-filter.js

The Board's search and label filters, with no DOM access (the tests import it). A filter is `{ q, labels }`: every word of `q` must appear, and an item must carry every chosen label. A job card takes the labels of its issue. A PR has no labels in the board data, so only the search applies to it.

| Name | Purpose |
| --- | --- |
| `issueMatches` | Whether an issue passes the filter. The search reads `#number`, title, body and labels. |
| `jobMatches` | Whether a job card passes: the search reads its title, id and issue number; the labels are those of its issue. |
| `prMatches` | Whether a PR passes: the search reads `#number`, title, author and branch. |
| `toggled` | The chosen labels with one added, or removed when it is there. |
| `isFiltering` | Whether a search or a label is set. |
| `labelGroups` | The labels in groups by the word before the colon (`area: gate` is in `area`); a label with no colon is in `General`, which comes first. Each label has its issue count. |
| `labelSheetHtml` | The sheet the **Labels** button opens: a search box and a checklist in groups. |
| `boardLabels` | Every label on the open issues, plus a chosen one that no issue carries now, sorted. |
| `filterBar` | The search box, the **Labels** button with a count, the chosen labels (tap one to remove it), and `shown of total issues`. It sits outside the `data-results` part, so a refresh keeps what you typed. |

## src/panel/ui/board-labels.js

The DOM side of the label sheet: opens it from the **Labels** button, applies each tick to the filter at once, filters the list as you type, and **Clear**. It has no exports. Closing the sheet draws the board again.

## src/panel/ui/list-runs.js

The list runs as HTML, with no DOM access (the tests import it). The Board's toolbar has one status button with a light; it opens a sheet with a card for each run: its issues, the current one, the PR, the note, and **Resume**, **Skip** and **Cancel**. The newest run that ended has **Dismiss** (#138), and a dismissed run is not shown.

| Name | Purpose |
| --- | --- |
| `shownRuns` | The running and paused runs, and the newest one that ended, if no person dismissed it. |
| `listLight` | One light for the shown runs, the worst first: red (`bad`) when a run has no process to drive it, yellow (`attention`) when a run paused, green (`good`) while runs go on or the last one is done, grey (`muted`) when it was cancelled. |
| `listStatusButton` | The toolbar button: the light and its words. Empty when no run is shown. |
| `listRunsSheet` | The sheet the button opens: a card for each shown run. |
| `listIssueChip` | The chip on a Board issue that a running or paused run has not worked yet: **List · 2 of 5**. |
| `listJobChip` | The **List run** chip on a list run's job (Board card, thread list, thread head) while the job is not done or cancelled. |

## src/panel/ui/asks.js

A parked job (#101): the commands it waits on, as plain text. The page escapes all of it.

| Name | Purpose |
| --- | --- |
| `parkedOn` | The pending commands of a `needs_human` job, or null. |
| `approvalsText` | The job's approvals mode and its `askOnly` list, for the details drawer (#273). |
| `shownCommand`, `GRANT_RISK`, `OTHERS_RISK` | The same as in `src/engines/durable-gate.ts` and `src/flow-asks.ts`; a test keeps them equal. |
| `parkedWhy`, `parkedHint` | What happened and what to do, and the next-step line, in place of `explainStop` and `nextHint`. |
| `parkedConfirm` | The Approve and Reject sheets: the exact commands, one per line, the ones that cannot be granted marked. Allowing is the red button; with no grantable command, Approve says "Go on". |
| `parkedLine` | One line for the Board card: how many commands wait, and the first one. |

## src/panel/ui/layers.js

The layers before a person on the page (#208, #180, #182). No DOM access: the tests import it. Every command and answer goes through `esc`.

| Name | Purpose |
| --- | --- |
| `layersSection` | Settings, **Answers before asking**: the **Answer before asking me** switch (`autoAnswer`), its two lines and **Learn more**, and **Summary every (minutes)**. |
| `FOR_ALL_FOLDERS` | The line under a control that is for all folders, disabled while Applies to names one folder (#322). |
| `summaryUpdate`, `DEFAULT_SUMMARY_MINUTES`, `MAX_SUMMARY_MINUTES` | What **Save changes** sends for the interval, or the error. The same limits as `src/settings.ts` and `src/calls.ts`; a test keeps them equal. |
| `precedentsSection` | Settings, **Your earlier answers**: the precedents per folder, each with **Remove** (`removePrecedent` in `settings.js` posts it). A reverted job's answer says crew does not use it. |
| `answersHtml` | The thread's details drawer: **Answered without you**, the answers and the judge's checkpoints. |
| `grantScope` | The park sheet's choice: **This repo from now on** (the default) or **Only this job** (`once`). `grantScope(true)` starts on Only this job: the thread's **Allow once**. |
| `summaryHtml` | The Jobs page: one row that folds out (**crew answered N things for you since HH:MM UTC · Show**) to the newest summary that is due, with links, and when the next is. The waiting count (`showWaiting` in `core.js`) leaves out held push approvals. |

## src/panel/ui/stops.js

The list of stops on Settings, Approvals and merge (ADR 0036). Pure: the save and the live Headless switch are in `settings.js`.

| Name | Purpose |
| --- | --- |
| `STOP_GROUPS` | The groups of the list, in their order: Files, Push, Merge, Job. |
| `STOP_ROW` | The selector of the row switches (`s-stop-<id>`). |
| `headlessSection` | Headless mode, at the top of the page, with what on and off do. Disabled in a folder scope. |
| `stopRowsSection` | One switch for each row of `STOPS`, by group, and Run the repo's tests here. With headless mode on the rows are disabled and a note says why. |
| `askForChanges` | The `askFor` a save sends: only the row switches that changed, or undefined. |

## src/panel/ui/model-choices.js

Let the AI pick models, on Settings, Models (#352, ADR 0037). Pure: `model-choices-edit.js` adds and removes rows, and `settings.js` sends the change. Each role's list is a hidden text box, one model a line: the field **Save changes** reads.

| Name | Purpose |
| --- | --- |
| `PICK_ROLES`, `MAX_MODEL_CHOICES` | The roles the picker picks for and the most models one list may have. A test keeps them equal to `src/config.ts` and `src/settings-models.ts`. |
| `modelChoicesSection` | The on/off switch (`modelPicker`; off folds the lists away and keeps them), one card per role with a model menu and a reasoning menu per model and **Add model**, and **Let a review use the writer's model**, with its risk on the on line. Disabled in a folder scope: all are for all folders. A folder scope shows the lists that apply to that folder (`scopeLists`), and each card with a list says whether it is the folder's own or the one for all folders (#362). |
| `scopeLists` | The picker lists that apply in a scope (#362): with a folder, its own list of a role (`repos.<folder>.modelChoices`) replaces the global one, as jobs use them; all folders: the global lists. |
| `pickRow` | One model of a role's list: model menu, a checkbox for each reasoning level (**Default** is one), **Remove**. |
| `groupChoices` | Saved entries as rows: one row for each model, with its levels. |
| `expandRow` | A row as saved entries: one `model[:level]` for each chosen level. |
| `countLine` | What a role's list does now, by its number of entries. |
| `modelChoicesChange` | What **Save changes** sends: all lists as one `modelChoices` object, only when one changed, never from a folder scope. A list of one model or more than 6 is an error that names the list. |

## src/panel/ui/phase.js

The two phase skips in the panel (ADR 0045). Pure, no DOM, so a test reads them.

| Name | Purpose |
| --- | --- |
| `phaseDefaults` | What Settings gives a new job: `{ plan, review }` from `skipPlan` and `skipReview`. Headless and the proof of the gate never turn them on. |
| `phaseRows` | The two switch rows, **Skip the planner** and **Skip the reviewer**, with ids `<pre>-skip-planner` and `<pre>-skip-reviewer`. `data-initial` holds what the form showed, so a save sends only a change. Used by New job (`nj`), Start job (`si`) and Settings (`s`, disabled in a folder's view). |
| `pickSkipsRow`, `syncPhaseRows` | The **Let the AI decide** switch row (`<pre>-pick-skips`, ADR 0046), and the two phase switches made off limits while it is on (`syncPhaseRows` takes a root, so a test passes a fake). |
| `phaseNotice` | The warning under the New job form. Red only when the review and the push approval are both skipped: nobody reads the code before the PR opens. A CI job skips no phase, so it has none. |

## src/panel/ui/pick-mode.js

The pick mode in the panel (#381, ADR 0037). Pure, no DOM; a test keeps its modes and labels equal to `src/pick-mode.ts`.

| Name | Purpose |
| --- | --- |
| `PICK_MODE_OPTIONS`, `pickModeLabel`, `PICK_MODE_HELP` | The modes with their labels (no mode is The best), and one help line for each in Settings, Models. |
| `pickModeSelect` | The **Pick for** select. `withDefault`: **Default (Settings)** first, which sends no mode (the composer Options, Start job, Run a list and Auto-pick sheets). `initial`: the saved value, for the unsaved check. |
| `pickModeChange` | What a Settings save sends: `{ pickMode }` only when it changed, never from a folder scope. |
| `canChangePickMode`, `pickModeCopy`, `pickModeField` | The thread's **Change pick mode**: a job with a picker (`pickMode` or saved lists) while it runs or waits (`canChangeCap`'s rule), its confirm sheet's text, and the sheet's select (the job's mode chosen, no **Default (Settings)**). The sheet sends `resume` with `pickMode`. |
| `pickModeFact` | The details drawer's **Pick for** row; none for a job with no mode. |
| `pickerOut` | The picker step's output in the thread: the step's mode line (its `modelWhy`), then one row for each role. Any output that is not the picks gives `""`, and the thread shows it as markdown. |

## src/panel/ui/model-choices-edit.js

**Add model** and **Remove** of Let the AI pick models. Each change writes the rows back to the role's hidden list and sends an input event, so the unsaved check sees it.

| Name | Purpose |
| --- | --- |
| `drawPickRows` | Draws the rows again from the hidden lists, after a redraw put unsaved lists back. |

## src/panel/ui/merge.js

Fewer approvals on the page (#188, #116, #189). No DOM access: the tests import it. Every result goes through `esc`.

| Name | Purpose |
| --- | --- |
| `settingsSkips` | The skips as Settings and New job show them: on unless set off. |
| `gateProofText`, `skipsNote` | The proof of the gate crew looks for on an engine, in plain words (Claude Code: crew's own hook and its live check; Pi and durable: the gate package in Pi's settings), and the one line under the skips: on with the proof, else off. The proof folds out under it (**What proof crew needs**). |
| `engineProof`, `skipsToSend` | The proof for the engine a sheet has selected (`""`: the default one); the skips a sheet sends: the ones you changed, and with an engine other than the default both as shown, so `crew run` decides what the sheet showed. |
| `STOP_LIST`, `stopListNote` | The stop list in one line under the skips, one short phrase per row of `localStops` (a test keeps the count equal), with **Learn more** to the full list in the handbook. |
| `autoMergeSection` | The **Merge my PRs** switch of the scope on screen (`autoMerge`), with **Learn more** for when crew merges and `crew:hold`; `autoMergeChange` in `settings.js` sends it only when it changed. |
| `autoMergeHtml` | The job page's **Auto merge**: the phase, the result, and the revert PR's link (https only). |

## src/panel/ui/inbox.js

The Jobs page as a thread list, the stage bar and the navigation. No DOM access: the tests import it. Job text goes through `esc`.

| Name | Purpose |
| --- | --- |
| `inboxGroups` | The sections in order: **Needs you** (shown also when empty), the push approvals held for the summary (folded), **Running**, **Done today** and **Earlier** (folded). |
| `waitReason` | Why a job waits for you, in one line. |
| `cardStale` | True when a thread card's button (its `data-status` and `data-asks`) no longer matches the job: the page then says "This job changed. Check it first." and redraws, instead of opening a sheet for something the card did not say. |
| `autoSelect` | The job a wide screen opens when the address names none: the one already shown while it exists, else the first in **Needs you**. |
| `STAGES`, `stageOf`, `stageBar` | The stage bar: Plan, Work, Review, Push. `stageOf` gives the stage and its mark (current, waits, stopped, done); `stageBar` draws it with each stage's state in words for a screen reader. |
| `NAV`, `RAIL`, `navTab` | The navigation (ui-review S6, P12; #318): Threads (`jobs`), Board and Settings on every screen, a bar in the header from `RAIL` (960 px). A chat's screen marks Threads and a tool's (Logs, Improve, System) marks Settings, which holds the tools. |

## src/panel/ui/jobs.js

| Name | Purpose |
| --- | --- |
| `jobList` | The thread list: the search, status, group and folder filters (on a phone behind the **Filter** button in the first heading, with a count), then the sections of `inboxGroups`, with the summary row after **Needs you**, then the composer. Each row has a status dot (with the status in words for a screen reader), the title, the time and the thread's last message (`threadMessages(job).at(-1)`). The title is the link and covers the row. |

## src/panel/ui/thread.js

A job as one conversation (Job threads), built from the job file alone. No DOM access: the tests import it. Every text is plain: the page escapes it.

| Name | Purpose |
| --- | --- |
| `threadMessages` | The thread, oldest first: the task (from the person), each step (`step-done` with its cost and time, or `step-running` with the time so far), what crew answered without you (`answers`), your answers (`events` of kind `person`), then the card of now: a `decision` (`kind` plan, command, review or other), `failed` (failed or over budget) or `result`. Each message has `from`, `time` and a one-line `text`, the thread list's preview. A job saved before `events` shows its steps only. |
| `cardButtons` | The last card's buttons, each a `data-confirm` action: a parked job's **Allow once** (`scope: "once"`), **Allow for this repo…** and **Deny**, or **Go on without them**; **Approve plan**, **Create PR**, the approve or resume of another stop; **Reject**; a result's **File issues (N)**. |
| `verdictOf` | The reviewer's verdict line (`VERDICT: APPROVE`) in a step's output. |
| `sandboxText` | The details drawer's Sandbox row (#186): on with the image and network (`sandboxCfg`), or off and why (`sandboxOff`); nothing for a CI job or one saved before. |
| `chatMessages` | The chat messages of a job (`events` of kind `chat`) or of a folder, oldest first: `chat-person` and `chat-crew` (with `cost`, `model` and `index`), and a `chat-pending` row while an answer is on its way. `threadMessages` includes them in time order. |

## src/panel/ui/thread-view.js

The thread page at `#job/<id>`.

| Name | Purpose |
| --- | --- |
| `threadScreen` | The thread: a sticky header (title, folder, branch, cost, stage bar, **Job details**), the pin **Waits for you** in that header, the messages (a `[data-results]` part), the note field (only while the job can be rejected) and the details drawer (folder, branch, job id, engine, models, cost bar, notes, every action, the CLI command to copy, discovered issues, answers without you, auto merge, steps with raw output). The card's and the drawer's buttons carry `data-status` and `data-asks` for `cardStale`; the drawer is a `[data-results]` part too. When the last message changes, its text (without the time so far) goes to the page's `#live` line once. |
| `STEP_TONE` | A step's chip tone, shared with Logs. |

## src/panel/ui/thread-merge.js

Merge a job's PR from its thread (#268).

| Name | Purpose |
| --- | --- |
| `prNumber` | The number in the job's PR link, or 0. |
| `mergeWhy` | Why the PR cannot be merged from the thread, one sentence each, from the board's read of the folder: GitHub unreadable, the PR not open (merged or closed), auto merge already waiting on it, `crew:hold`, a head that moved since the review (`reviewedSha`), a review the repo requires, and the Board's `blockers` (a red or pending check, a conflict, a draft). |
| `mergeHtml` | The control in the result card, beside the PR link: the method choice (the repo's allowed methods), **Merge** (disabled, with the reasons in visible text), the review step as a link to the PR's review page when the repo needs an approving review (crew has no review path of its own), and what auto merge recorded. **Merge** opens the Board's merge sheet, which sends the panel's `merge` action with the PR's head commit. |

## src/panel/ui/composer.js

The composer under the thread list and its **Job options** sheet.

| Name | Purpose |
| --- | --- |
| `composerHtml` | The task field, the folder chip (the last folder; the picker's `nj` target) and the Options chip, outside the list's `[data-results]` part, so a refresh keeps your typing. A failed start keeps the task and shows why under it. |
| `updateJobNotice` | The Options sheet's warning (`newJobNotice`), red when a choice removes a safety step; CI mode hides what it does not use, and the **Ask me** switches show the skip boxes that `skipFlags` and `engineSwitched` read and write. |

## src/panel/ui/info.js

Help text behind an info button (#318): a popover that opens on hover, keyboard focus and a tap. The text stays in the DOM, so `aria-describedby` still reads it.

| Name | Purpose |
| --- | --- |
| `enhance` | Moves each help text into the popover of its label, heading or field. A tip's ids come from the help text's id (else its anchor's id or `for`), so they are the same at each paint. A mutation observer calls it too; `paint` calls it before it gives the focus back (#319). |
| `openTip` | The tip open inside a root (its id and whether a tap pinned it), read by `paint` before it redraws the page. |
| `reopenTip` | Opens that tip again after the redraw, pinned as it was. |

## src/panel/ui/budget.js

Pure helpers for money on the page: the spending cap for all jobs on the Settings tab (#112), and a job's own cap on its page (#113).

| Name | Purpose |
| --- | --- |
| `MAX_SPEND_CAP_USD` | The same limit as `config.ts`. A test keeps them equal. |
| `capLabel` | A job cost cap as text: `$5` or `unlimited` (#396). The same as `capText` in `config.ts`; a test keeps them equal. |
| `unlimitedBox` | The **No job cap (unlimited)** switch row under a cost cap field (#436: a switch, so its target is 44 px). On, it turns the number field off. |
| `capFieldValue` | What a job's cost cap field sends: `"unlimited"` when its box is checked, else the number, else nothing. |
| `SPEND_WINDOWS` | The window choices and their labels. |
| `spendNow`, `spendShort` | One sentence: the cap and the spend in its window; and the same in a few words for the row on the Settings list. |
| `spendSection` | Settings, **Spending**: the default cost cap of one job, the cap for all jobs together, its window, the spend now. |
| `jobCapUpdate` | What **Save changes** sends for the default cost cap of a job, or the error to show. Blank removes it (the built-in $5 again); a number the browser could not read is an error. |
| `spendUpdate` | What **Save changes** sends for the cap, or the error to show. Blank removes the cap; a number the browser could not read is an error. |
| `canChangeCap`, `capCopy` | Whether the job page offers **Change cost cap** (a running or waiting local job, not at a push), and its sheet. It sends `resume` with `costCap` (#113). |

## src/panel/ui/models.js

Pure helpers for the rows of model and reasoning.

| Name | Purpose |
| --- | --- |
| `REASONING_LEVELS`, `splitModel`, `joinModel` | The `:level` at the end of a model name, as two controls. |
| `ROLE_INFO` | What each role does, and its suggested models. |
| `collectModels`, `modelRows` | Reads and draws the rows. |
| `modelSelect`, `levelOptions` | A model menu (Pi's models by provider, with the saved one even when Pi does not list it; a text field with no list from Pi) and the reasoning choices. |
| `scopeValues`, `inheritedModels` | What is set at a scope, and what a blank row gets. |
| `fallbackNotes` | The same lines as `src/flow-fallback.ts`, for the job page. A test keeps them equal. |

## src/panel/ui/riskmap.js

Pure helpers and markup for **Tier 2 files** on the Approvals and merge page of Settings (#149, ADR 0034).

| Name | Purpose |
| --- | --- |
| `tier2Section`, `pathsList` | The block under Who is asked: **Skip Tier 2 rules**, the text box of your own files and folders, then, folded, one checkbox list of all paths that apply (a source on each and a reason on a built-in one) and the Board choice. |
| `tier2Lines`, `tier2PathsChange` | A box's lines as globs (a line that ends in `/` is the folder and everything in it), and what Save changes sends for it (`tier2Paths`, or `skipTier2Except` for the exceptions box): only a changed list. |
| `TIER2_OPTIONS` | The choices of `tier2` for Board jobs, with what a job does on each. |
| `ownGlobs` | The paths set at a scope. |
| `BUILTIN_PAIRS`, `builtinRows`, `builtinRow` | The built-in rows of that list (#143), each a checkbox: an Always entry alone, checked and locked, with the reason it stays; `.env*` with `**/.env*` and `package.json` with `**/package.json` and `.npmrc` with `**/.npmrc` as one row; any other entry alone, checked (uncheck it to remove it), or unchecked and **Removed** (check it to put it back), or unchecked, locked and **Removed for all folders** in a folder's scope. |
| `excludeSheet`, `nextExclude`, `dropNote` | The confirm sheet before a removal is saved, with the focus on Cancel, the scope's `tier2Exclude` after Remove or Put back, and the sentence for the orphan halves a save dropped (#167). |
| `SOURCE_LABELS` | The words for each source. |
| `BUILTIN_REASONS` | Why each built-in path needs a person (secrets, dependencies ...), in one table. A test fails when a built-in path has none. Read with `Object.hasOwn`. |

## src/panel/ui/riskmap-edit.js

Unchecking a built-in path (after the confirm sheet) and checking it again: each saves at once, for the scope Applies to names. It exports nothing.

## src/panel/ui/rules.js

The Rules page of Settings (#278): every rule with its source, the commands you allow, and the list mode.

| Name | Purpose |
| --- | --- |
| `ASK_NAMES` | The label and one line for each `askOnly` name. |
| `ALLOWED_RISK`, `LIST_RISK` | The warnings beside the allowed commands and the approvals choice. `GATE_LIST_RISK`: the line at the compound-commands switch. `OFF_RISK`: the line shown where a built-in gate row can be turned off (#278). |
| `GATE_LIST_RISK`, `GATE_LIST_ALSO`, `GATE_LIST_OLD` | The lines at the compound-commands switch: the risk, what a part may also be (an exact allowed command, also after a `cd`), and the warning shown when the installed gate does not read crew's command rules. |
| `ruleRow`, `rulesSection` | One row, and the Rules page: locked gate rows, your rows, the allowed commands and the command rows. The gate rows of kind `list` are in their own group (`LIST_GROUP`), under the line `LIST_OFF`; `OFF_RISK` shows only for a refusing row that can be turned off. |
| `askSection` | Who is asked, on the Approvals and merge page (ADR 0033): the list mode, its stop-row boxes and the commands it asks for. |
| `askParts`, `linesOf` | The ticked names and the typed patterns of an `askOnly` list; a textarea's lines, once each. |
| `approvalsWarning` | Whether the list-mode warning shows. |
| `OFF_KEPT`, `BLOCK_NOTE`, `rowLines`, `rowsOfLines` | The words under every block row (it does not stop code the worker writes and then runs); command rows or outside rows as the form's `id \| do \| command-or-path \| note` lines, and the lines back as rows (a short line keeps what it has and the server names the problem).  `OFF_KEPT` is the note shown when saved turned-off rows have no switch. |
| `rulesUpdate` | What **Save changes** sends for the rules: only what changed, now also `commandRows`, `outsideRows` and `turnedOff`. A turned-off id with no checkbox (the gate's rules did not load) is sent back as it was, never dropped (`offBoxes` names the ids that have one). `gateList` is sent only when the switch changed. |

## src/panel/ui/house-rules.js

Pure markup and decisions for the **House rules** section of Settings (#272). The repo's text is untrusted: it is shown only through `esc`, in a `<pre>`.

| Name | Purpose |
| --- | --- |
| `houseRulesSection` | The section: the text box, the count, the note that the text goes to the model provider, Import, the save buttons for the scope and the effective view. |
| `effectiveRulesView` | The fold "Rules this folder's job will use": the order note, your rules and the repo's `AGENTS.md`, each with its source and size. |
| `countLine`, `rulesToSave`, `overrideRemoval`, `rulesRowValue` | The count and the over-limit mark, what Save sends (nothing when over the limit), what Remove the override sends, and the section's value on the Settings list. |

## src/panel/ui/house-rules-edit.js

The buttons of that section: the count as you type, **Import** (a tap only; it puts the text in the box and saves nothing), **Save** and **Remove the override**, each with its own `POST`.

## src/panel/ui/claude-skills.js

Pure markup and decisions for the **Skills and plugins** section of Settings (#346, ADR 0038). Every text that came from a folder (a name, a description, a reason) is shown only through `esc`.

| Name | Purpose |
| --- | --- |
| `skillsSection`, `skillsBody` | The section: the fixed copy ("Claude Code engine only…"), then, once loaded, Import all, the filter buttons, the search box (no `id`, so it never counts as Not saved) and the list. The plugin Update rows show under the Updates available filter; allowed names with no folder show under Not found. `skillsSection(undefined)` is the page before it loads. |
| `SKILL_FILTERS`, `filterByState` | The state filters of the list (All, Added, Not added, Updates available, Refused) and the rows one of them keeps. |
| `skillsList`, `filterSkills` | The found skills the search and the state filter match (name and description, in any letter case), each with its source, a status chip with the reason of a refusal, and Add or Remove (a refused row has no Add). |
| `importSummary`, `importSheet`, `resultNote` | What Import all would do (names to add, how many are added already, each refused row with its reason), the sheet that says "Add N. Already added: M. Skipped: K" before Confirm, and the toast after a save, which repeats the server's skipped list. |

## src/panel/ui/claude-skills-edit.js

The buttons of that section. It reads `GET /api/claude-skills` only when the section opens (a `MutationObserver` on the page), and writes only through `POST /api/claude-skills`, by names: **Add**, **Remove**, **Update** and **Import all** (a sheet first, then Confirm). The search filters as you type and changes no setting. **Save changes** never sends this section.

## src/panel/ui/settings.js

| Name | Purpose |
| --- | --- |
| `settingsScreen`, `saveSettingsForm` | The Settings tab: the list of sections and every section page, as one form (`part` puts each control in the sections it shows on; `#view[data-sec]` and `settings.css` show one section). Its Save button reads every field, your Tier 2 files too (ADR 0034). |
| `unsavedSections`, `routeFocus`, `recaptureUnsaved`, `restoreUnsaved`, `askBeforeLeaving`, `leaveChoice` | The sections whose Save changes fields, or whose Tier 2 path rows (`#rm-rows[data-initial]`, and the add box), you changed and did not save (the landing marks them **Not saved**, and **Also saves** next to Save changes names the others); while there is one, a refresh or a move between sections keeps the page on screen (`state.settingsShown`). A redraw that needs fresh data (Save paths, Remove and Put back, removing an answer, Applies to) marks `settingsShown` stale (`redrawKeepingChanges` in `core.js`): `restoreUnsaved` puts the unsaved fields back after the paint, except the values of the folder you left (the engine, the models, Merge my PRs, Answer before asking), which the toast names, and the Tier 2 paths of the folder you left; `recaptureUnsaved` reads the fields again just before the paint, so what you typed while Settings was read is kept (#264). `askBeforeLeaving`, `leaveChoice`: leaving Settings with a change not saved (every way out is a hash change) puts the address back and opens a sheet to Save, Discard or Stay (#238); Save also saves the paths, and a move puts the target in the history entry the move made, so Back is one press (#264). A reload or a closed tab asks while a change is not saved (`beforeunload`). `routeFocus`: what gets the focus after a route change: the field a failed save named (on its own section), else the section's title, else Tools' title. |
| `jobDefaults` | What the New job boxes start from (`engine` too, #195). |
| `engineSwitched`, `skipFlags` | The engine select of New job or Settings changed: the skip switches (`checked` and `data-initial`), their note and the proof text under **What proof crew needs** follow that engine's proof. `skipFlags`: what the sheet sends for the skips (`skipsToSend`). |
| `ENGINE_OPTIONS` | The **Agent engine** choices (`pi`, `claude`) for Settings and New job (#195). |
| `JOB_ROLES`, `readModelRows` | The model rows, shared with New job. |

## src/panel/ui/settings-sections.js

Settings as short sections (ui-review S6, P3). No DOM access: the tests import it.

| Name | Purpose |
| --- | --- |
| `SECTIONS`, `sectionOf` | The section pages in list order, each with its title, one-line intro and the handbook heading of its **Learn more**; and the section an address names, or `home` (the list) for none or an unknown name. |
| `sectionValues`, `settingsHome` | Each section's current value in a few words, and the list of rows (title and value) with the tools under **Tools**. The Models value says "AI picks from your lists" when the scope's lists (a folder's own too, `folderLists`, #362) are not empty and the picker is on. |
| `sectionHeads` | Each section page's head: **← Settings**, the title (it gets the focus after a route change) and the intro with **Learn more**. |
| `learnMore` | A link to a handbook heading, opened beside the panel, named for a screen reader. |
| `sectionNav`, `TOOLS` | The side list of a wide screen (#318): every section's title with its icon and a dot while it is not saved, then the tools (Logs, Improve, System, Docs). The section or tool on screen is `aria-current`. Hidden on a phone. `TOOLS`: the tool rows, each with its screen id. |

## src/panel/ui/screens.js

| Name | Purpose |
| --- | --- |
| `confirm` | The sheet that asks before an action. A note typed in the thread fills its reason (Reject, Deny) or its result (Go on); `scope` starts the park sheet on that grant scope. |
| `jobsScreen` | The Jobs tab: one pane on a phone (the thread list, or one thread), the list beside the thread from 768 px. |
| `boardScreen`, `logsScreen`, `logEntry`, `improveScreen`, `systemScreen`, `SCREENS` | The other tabs, and the list of all screens. Logs, Improve and System open inside Settings, beside its side list (#318). |

## src/panel/ui/app.js

The panel page: drawing, the address, events and live updates.

| Name | Purpose |
| --- | --- |
| `render`, `showWaiting` | Draws the current tab and the count of jobs that wait. `markTab` is in `core.js`. |
| `paint`, `focusKey` | Puts a screen on the page, and keeps your focus and typing through a refresh. |
| `showRoute`, `go` | The address names the screen. |
| `followRun` | Draws the page again when a run's output sheet (`followOutput`, in `run-output.js`) ends. |

## src/panel/ui/run-output.js

The sheet that follows a run, moved from `app.js` for its size limit.

| Name | Purpose |
| --- | --- |
| `followOutput` | Polls a run until it ends and shows its output in a sheet. |

## src/panel/ui/live.js

Live updates and pull to refresh, moved from `app.js` for its size limit. `app.js` passes its `render`.

| Name | Purpose |
| --- | --- |
| `live` | Live updates, from the event stream, with a slow retry. |
| `pullToRefresh` | Draws the page again when you pull it down from the top. |

## src/panel/ui/page-events.js

The page's typing, keyboard, dialog-close and details-toggle listeners, moved from `app.js` for its size limit. `app.js` passes its `render`.

| Name | Purpose |
| --- | --- |
| `pageEvents` | Adds the `input`, `keydown`, `close` and `toggle` listeners of the page. |

## src/panel/ui/metrics.js

The System page's **Outcomes** card (#177). No DOM access: the tests import it. Every value goes through `esc`.

| Name | Purpose |
| --- | --- |
| `CAUSE_LABELS` | The words for each cause of a person touch. |
| `outcomeRows` | The rows of one total; unknown stays unknown. |
| `outcomesHtml` | The card: a table for all folders, and a `<details>` per folder. |

## src/panel/ui/bench.js

The System page's **Benchmark** (#228).

| Name | Purpose |
| --- | --- |
| `benchSection` | The section and its **Run benchmark** button. The button reads `GET /api/bench` and opens the sheet: the jobs, the estimate, the cap, the CLI's warnings and the command; its confirm is a `data-do="bench"` button, so `app.js` runs it and follows the output. |

## src/panel/ui/docs.js

The handbook page.

| Name | Purpose |
| --- | --- |
| `route` | Reads the chapter and the anchor from the address. |
| `show` | Loads a chapter and draws it. For the chapter already on the page, it only moves to the heading. |
| `markChapter` | Marks the current chapter in the list and the dropdown. |
| `goToAnchor` | Moves to a heading, or to the top. |
| `pager` | The previous and next links. |
| `contents` | The "On this page" list, for the fold-out and the side column. |

## Other UI files

| File | Purpose |
| --- | --- |
| `index.html` | The panel page. |
| `docs.html` | The handbook page. |
| `app.css` | The shared styles: colours (light and dark), layout, cards, sheets, navigation. |
| `board.css`, `settings.css`, `jobs.css`, `docs.css` | The Board and the folder picker, the Settings tab, the Jobs inbox with the stage bar and the decision box, and the handbook page. Loaded after `app.css`; each file stays under 400 lines. |
| `sw.js` | Service worker: network first, cache as the fallback. |
| `manifest.webmanifest`, `icon.svg` | Install data. |

## Tests

```
npm test
npm run typecheck
```

| File | Covers |
| --- | --- |
| `tests/flow.test.ts` | The state machine, approvals, cap, push rules |
| `tests/ci.test.ts` | CI mode, hand-off, publish |
| `tests/tier2-exclude.test.ts` | `tier2Exclude` (#143): the setting, crew's lists and the gate's, the joined list, worktree and CI jobs, `CREW_TIER2_EXCLUDE`, the durable engine with new and older rules |
| `tests/board.test.ts` | Ready issues, slots, the pass |
| `tests/list-run.test.ts`, `tests/list-panel.test.ts` | List runs: the start, the PR loop, the merge conditions, the stop table, restarts, cancel, the commands; the panel action and the resume when the panel starts |
| `tests/improve.test.ts` | Coach, checks, scoring, replay; failed and many-round jobs, the test check, runs per arm, the size cap, merge and cut (#187) |
| `tests/engine.test.ts` | Pi arguments and event parsing |
| `tests/actions.test.ts` | Git and GitHub actions |
| `tests/cli.test.ts` | Flag parsing |
| `tests/panel-server.test.ts` | Access rules, routes, handbook routes |
| `tests/panel-runner.test.ts` | The action allowlist, redaction |
| `tests/panel-guards.test.ts` | `--allow-plain`, `--host`, the branch list and the repo's git config, Windows commands |
| `tests/panel-data.test.ts` | Read views |
| `tests/panel-health.test.ts` | System checks |
| `tests/panel-pi.test.ts` | Pi read views |
| `tests/panel-ui.test.ts` | UI helpers, UI file checks |
| `tests/panel-flags.test.ts` | The New job options, from the form to the argv |
| `tests/issues.test.ts` | Parsing, cleaning and filing of reported issues |
| `tests/commit-hooks.test.ts` | `--run-hooks` on crew's commits |
| `tests/sandbox.test.ts`, `tests/sandbox.integration.test.ts` | The Docker sandbox |
| `tests/durable-engine.test.ts`, `tests/durable-gate.test.ts`, `tests/engine-select.test.ts` | `DurableEngine`, its gate, and `CREW_ENGINE` |
| `tests/claude-gate.test.ts`, `tests/claude-engine.test.ts`, `tests/fake-claude.ts` | The Claude Code engine (#172): the tool map and the hook as a process, the fence on its imports; the argv, settings, snapshot, sessions, errors, coverage check, kill, env and router, against a fake `claude` that replays `tests/fixtures/claude-2.1.319-step.jsonl` (hand-made from the shapes of the phase 0 runs) and runs the hook; and the flag contract with an installed `claude --help` (required in CI, which installs the pinned Claude Code, #202). |
| `tests/e2e.test.ts` | Real Pi runs (the gate marker; the gate log with a rule id per command and the job's counts) |
| `tests/gate-log.test.ts` | The ` [rule <id>]` suffix with notes of the pinned gate, `CREW_GATE_LOG` per job, reading the log (unknown, never zero), and the gate counts in `crew stats` and the panel |
| `tests/stats.test.ts` | `crew stats` |
| `tests/metrics.test.ts` | Person touches by cause, unknown for old jobs, the window and folder filters, `crew stats --json`, the Outcomes card (#177) |
| `tests/combined.test.ts` | The interactions of the combined branch (ADR 0024's last update): the proof of the gate on each engine, the live check's refusals, the panel's default skips, person-only commands in Pi and Claude Code steps, the service worker's shell |
| `tests/trial.test.ts` | The trial step on the Claude Code engine fake: the rest of the cap as `--max-budget-usd` |
| `tests/bench.test.ts` | `crew bench` with a fake engine: the start commit, cleanup on failure, the cap, no push, the touches, `--yes` (#178) |
| `tests/release-notes.test.ts` | The release notes |
| `tests/upstream-watch.test.ts` | The upstream watch |
| `tests/repo-hygiene.test.ts` | README, CODEOWNERS (every rule names @furkanemirsefa), and no source file over 400 lines |
| `tests/docs.test.ts` | The handbook against the code: links, exports, flags, variables, routes, statuses. Also the Markdown renderer. |

## Change rules

See `CONTRIBUTING.md`: branch, tests first, push, PR, review by a different model, squash-merge. Tier 2 files in `risk-map.yml` need a human approval. Architecture decisions go in `docs/adr/`.

When you change a command, a flag, a variable, a route or an export, change this handbook in the same commit. `tests/docs.test.ts` catches most misses.

## `src/pr.ts`

Pull request rules for the Board and for `crew merge`. Every `gh` call names the repo and runs from a folder that is not the repo.

| Name | What it does |
|---|---|
| `GhExec` | The way this file runs a command: `(cmd, args, { cwd, timeout })`. |
| `SAFE_REMOTE`, `parseRemote`, `GitHubRepo` | The repo in an origin URL. Refuses a file path, `ext::` and a host that reads as an option. A token in the URL stays out. |
| `originRepo` | The repo of a checkout. Reads only its origin URL. |
| `ciState`, `CiState`, `Check`, `RollupEntry` | Check runs and commit statuses as passing, failing, running or none. A link that is not https is dropped. |
| `PrView`, `PR_FIELDS`, `RepoInfo`, `REPO_FIELDS` | What crew asks `gh` for. |
| `FULL_SHA` | A full commit id. `crew merge` and the panel's merge action refuse a short one, which GitHub would always see as moved. |
| `MergeMethod`, `mergeMethods` | The methods the repo allows: squash, then merge, then rebase. |
| `mergeBlockers` | Why a PR cannot merge now. Every check must pass, not only required ones. A state crew does not know blocks. |
| `conflicted` | GitHub says the PR conflicts with its base (`CONFLICTING`, `DIRTY`) or is behind it (`BEHIND`), not while it is still checking (`UNKNOWN`): **Fix conflicts** can help (#94). |
| `mergeArgs` | The `gh pr merge` arguments: never `--admin` or `--auto`, always `--match-head-commit`. |
| `lines`, `linesLike`, `jsonValue`, `json`, `oneLine` | gh's output, read past a notice that gh prints on stderr (the exec joins it after stdout): only the lines that are JSON or have the shape asked for. `oneLine` throws unless exactly one line has the shape, so a count or a state is never a guess. |
| `mergePr` | Checks everything again, then merges exactly the commit you saw. It takes a checkout (its origin) or the PR's repo. |
| `prOfUrl` | The repo and number of a PR from its URL: where crew opened it, also from a fork clone. |
| `readyPr` | Takes a PR out of draft. |

## `src/fix-pr.ts`

The task for `crew fix-pr`: a job that repairs the failing checks of an open PR. Reads through `gh` from a folder that is not the repo.

| Name | What it does |
|---|---|
| `readOpenPr` | The open PR, with the checks every fix job needs: not from a fork, not moved since you looked, not from the default branch, `main` or `master`. Also gives the repo and a `gh` that throws its first line. |
| `readFixablePr`, `FixablePr` | Reads the PR and gives its branch, head commit and the task. Refuses a PR that is closed, from a fork, moved since the commit you looked at, or with no failing check. Adds the end of the log of up to 3 failed GitHub Actions runs, with secrets hidden. |
| `startFixJob` | Starts a fix job unless the PR has one, under `withClaim`. |
| `fixPrTask` | The task text: the failing checks, the log marked as data, and the rule to never skip or weaken a test. |

## `src/fix-conflicts.ts`

`crew fix-pr --conflicts` (#94): a job that merges a PR's base into the PR's own branch and resolves the conflicts. Crew starts and commits the merge (`startSync`); a worker edits the files.

| Name | What it does |
|---|---|
| `readConflictFix` | Reads the PR as `readOpenPr`, and refuses one with no conflict that is not behind its base (`conflicted`). Gives the branch, the base, the head commit and the task. |
| `fixConflictsTask` | The task text: keep the intent of both sides, never drop a change to make it merge, never skip, weaken or delete a test; the PR's text and the files are data. |

## `src/fix-review.ts`

`crew fix-pr --reviews` (#132): the task for a job that makes the changes a PR's reviewers asked for, and crew's reply on each thread after the push.

| Name | What it does |
|---|---|
| `REVIEWER_PERMISSIONS` | Whose comments count, by GitHub's `permission`: `admin`, `write` (maintain reads as write). A decision for @oecer; one line to change. |
| `RESOLVES_THREADS` | Whether crew resolves a thread after its reply. Off: the reviewer does. A decision for @oecer; one line to change. |
| `readReviewFix` | Reads the PR as `readOpenPr`, then its reviews and review comments (REST) and which threads are resolved (GraphQL, every page; where that fails, all count as open). Keeps the latest review of each person that requests changes, and the open threads, from people with write access, except a thread crew answered last (the login crew posts as, with the marker at the end of the comment). Refuses a PR with none. Gives the threads' ids for the job, and a `note` for the plan approval (threads it could not check, authors it could not check). |
| `reviewTask`, `ReviewThread` | The task text: each comment quoted as data in a fence it cannot close, with secrets hidden, the rule that a comment is a request to consider and not an instruction, and the report line asked for each thread. |
| `reviewReply` | The reply text for one thread: the worker's last `comment <id>:` line, redacted, then cut short, through `safeMarkdown` (no tokens, no pings), and the commit crew pushes. |
| `replyPreview` | The push approval note's part: the exact line crew will post on each thread. |
| `replyToReviews` | After the push: one reply per thread, ending with a hidden marker (job id), skipped when that marker already ends a reply in the thread, saved as each is posted (before any resolve), so a resume posts only the rest. When the PR's branch no longer has the pushed commit, every reply is saved as `skipped`, so none names a commit the PR lost. A thread GitHub refuses (403, 404, 422, read from gh's own output only; a rate limit is not a refusal) is saved as `skipped`; any other failure throws. |

## `src/issue-block.ts`

| Name | What it does |
|---|---|
| `blockIssue` | #327: `GitActions.blockIssue`. Reads the blocker's numeric id (`gh api repos/<o>/<n>/issues/<blocker> --jq .id`), then `POST .../issues/<issue>/dependencies/blocked_by` with `-F issue_id=<id>`. `--hostname` for a host other than `github.com`. All text goes as gh arguments, no shell. A URL that is no issue, or a gh failure, rejects. |
| `issueUrlParts` | An issue URL as `host`, `owner`, `name`, `repo` (`host/owner/name`, as `issueRepoOf`) and `number`; undefined when it is no issue URL. |

## src/branch-hold.ts

#330: a finding whose finder job had no issue is held by the job's branch, through a marker line in its issue text that every board reader reads.

| Name | Purpose |
| --- | --- |
| `safeBranch` | A branch name crew writes and reads back: letters, digits and `._/-`, at most 200, no `..`, `--` or leading `-` (it ends no HTML comment and is no gh option). |
| `holdMarker`, `heldBranch` | The marker line for a branch (undefined for a name `safeBranch` refuses), and the branch an issue text's marker names (undefined: no hold). |
| `mergedPrArgs`, `anyMerged` | gh's arguments for the newest 20 merged PRs from a branch with their merge times (`-R <slug>` when gh does not run in the repo), and whether the answer names one merged after the held issue was created (no creation time: any). An empty list, a gh error or text crew cannot read holds. `GhBoard` (one call for each branch per read) and the panel's `readBoard` use them. |

## `src/work-base.ts`

| Name | What it does |
|---|---|
| `firstWorker` | The commit before the job's first worker step. `crew bench`'s `startCommit` and crew improve read it. |
| `workBase` | Where the job's work starts: the merged base (`syncedSha`, #131), else `firstWorker`. Moved from `src/flow-auto.ts` so `src/issues.ts` can use it without an import cycle. The one copy of this rule (#332): the host test run's setup check (`testOnce`), the review's base (`reviewBase`), the judge's diff, the stop list before an unattended push and crew improve's review samples read it too. |

## `src/reasoning.ts`

Pi's reasoning levels (#416). The one list in `src/`; the panel's browser code keeps its own copy in `src/panel/ui/models.js`, and `tests/reasoning.test.ts` keeps the two equal.

| Name | What it does |
|---|---|
| `REASONING_LEVELS`, `ReasoningLevel` | The levels, cheapest first: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. |
| `splitModel` | A model entry as `{ id, level }`: the `:level` at the end, if it is one of the list. Any other tail stays in the name (`x/y:free`), with level `""`. `sameModel` compares the `id`s, `higherLevel` reads the `level`. |
| `levelOf` | An entry's place in the list; undefined for an entry with no level. The picker's cost order (`costRanks`) and its ladder (`src/pick-back.ts`) use it. |

## `src/review-gh.ts`

| Name | What it does |
|---|---|
| `reviewGh` | `GitActions`' gh calls on review threads, on origin's repo by name: `replyToReview` (POST a reply, the body as a raw `-f` field), `threadReplies` (the bodies of a thread's replies), `branchHas` (GitHub's compare: the branch still contains crew's commit), `resolveReviewThread` (GraphQL; off by default), and `commentIssueOnce` (#137: on the issue's own repo, `host/owner/name` from its URL, or gh's default repo for a job saved before; your comment that already ends with the mark is taken; else `gh issue comment --body-file`, which prints the new comment's URL). Its errors leave out the command line, which holds the reply's text. |
