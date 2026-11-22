# How crew works

## Parts

| Part | File | What it does |
| --- | --- | --- |
| CLI | `src/cli.ts` | Reads your command and calls the flow. |
| Flow | `src/flow.ts` | The dispatcher. Moves a job from status to status. |
| Store | `src/store.ts` | The logbook. One JSON file for each job, written atomically. |
| Engine | `src/engine.ts`, `src/engines/` | Runs one step as one `pi` process, reads its cost and its text. `CREW_ENGINE=claude` runs `anthropic/*` steps as one `claude -p` process instead (`src/engines/claude.ts`, #172). |
| Actions | `src/actions.ts` | Git and GitHub work: branches, worktrees, push, PR. |
| Prompts | `src/prompts.ts` | The text that each role gets. Reads the verdict from a review. |
| Config | `src/config.ts` | Defaults, `.crew.json` and its rules. |
| CI | `src/ci.ts` | Headless mode: tests, Tier 2, hand-off, publish. |
| Board | `src/board.ts` | Finds ready GitHub issues and starts jobs. |
| Issues | `src/issues.ts` | Files the bugs and ideas that steps report. |
| Improve | `src/improve/` | Tests skill edits from a finished job. |
| Panel | `src/panel/` | Web server and web page. |

See the [Code reference](code-reference.md) for every function.

## What a review can block

A reviewer gets the plan, the task, the test result, and the last review. Crew applies these rules to every job:

| Rule | Effect |
| --- | --- |
| Only a `[must]` item blocks. | With no `[must]` item, crew counts a REQUEST CHANGES review as APPROVE (NEEDS HUMAN still stops the job). A note on the job says so. |
| A `[must]` item is one of four things. | A defect this diff causes, a test this diff breaks, a required plan step not done, or a security problem in this diff. |
| After the first review, less can block. | An open `[must]` item of the last review, or a problem that the new changes caused. A new point on code the last review read goes to an issue, unless it is a security problem. |
| All other points go to `crew-issues`. | Crew files them as issues. See [Issues a job finds](issues.md). |

Crew enforces the first rule itself. The others are text for the model, and the northernaut-pi reviewer skill holds them (its steps 9 to 11 and its "In a crew job" section, #183). Crew's prompt adds only its own parts: a required step skipped for a good reason does not block, an optional step may be skipped, how to write the `crew-issues` block, and that a problem the task is about is never a `[nit]` (the skill's step 10 says only that code the diff does not touch is). These rules need northernaut-pi v0.4.0 or later: an older skill set has no "In a crew job" sections, and a new job's first stop carries a note when a role skill lacks that section (#246; not a stop), and `crew status` warns when the rules are older than crew's pin. The planner, implementer and fixer skills likewise take the branch and the commit rule from the prompt, so the prompt states them and nothing more. The reviewer also gets the approved plan's `Out of scope:` and `Verify:` lines, fenced as data (#184).

**The plan's shape (#231).** A local job's plan must have the planner template's table, `| # | Step | Files | Test | Tier | Done when |`: at least one numbered row, 6 cells in each, a Tier of 0, 1 or 2, and the Files, Test and Done when cells filled in, then the `Out of scope:` and `Verify:` lines. Crew reads the Files and Tier cells by position for its plan-time Tier 2 check and its stop list. A plan of another shape gets one automatic first answer (below); a second one waits for you at `awaiting_plan_approval`, also when the plan approval is skipped: approve goes on with the plan as it is, reject cancels the job. What the first plan stops for still stops the job, also when the answer is cut off and you resume the job: crew saves the fix message and the first plan's stop on the planner step before it sends the message. A job already over its cap stops `over_budget` before the answer; a resume under a higher cap still gets it. Two choices differ from the issue: a Tier of 0 is accepted, as the planner skill's template has 0, 1 and 2 (a docs-only step is Tier 0), and a CI job's plan is not checked here, because a CI planner may write a Tier 2 proposal in prose, which ends as a proposal. For the shape, a `|` inside a code span (backticks), or written `\|`, stays in its cell (#342). GitHub markdown and the panel still split such a row on every `|`, so the plan checks (the Tier 2 check, the Tier 2 stop and the stop list) read each row both ways and take what either finds: the plan can only make a job more cautious.

## Local jobs: commits and tests

The permission gate can block `git commit` and test commands in a step, so crew does this work for a local job:

- Crew commits what each worker round leaves, as the fixed crew identity, with repo hooks off. A worker that committed leaves nothing to commit.
- Crew reads the test command once at the start (`product-pack.yml` `commands.test`, else the `test` script in `package.json`).
- Crew runs the test command before the planner step, and the planner is told the result (#184), and that a failure from before the change is not part of the task. If it fails there, the suite cannot block the job, and the reviewer is told. In a worktree with no `worktreeSetup`, the note that the tests could not run there comes at the first stop after it, the plan's.
- Crew runs it again on each new commit, before the review. A failure goes back to the worker, with the end of the output, at most 2 times. Then the job stops at `needs_human`.
- A job with a `sandbox` runs these tests in its container (`docker exec`, `CI=1`), never on the host: there they would run the worker's code with your login.

`maxReviewRounds` counts finished reviews. Test fixes and approvals do not use it up. After the limit, each `crew approve` buys one worker step and one review.

## When the base branch moves

Other PRs merge while a job runs. A local job keeps up with its base branch (`--base`, else origin's default branch), so the tests, the review and the PR see the code as it is now (#131).

- At the start, crew fetches the base from origin. Crew never switches, fast-forwards or resets your checkout to start a job (#115). In your own checkout (`crew run`), the job starts there only when HEAD is on the base and has every commit of `origin/<base>` (equal, or ahead: your own commits are then in the job). Otherwise (another branch checked out, a detached HEAD, a base that is behind or has diverged from origin) the job runs in its own worktree from the fetched `origin/<base>`, and your checkout, its branch and its uncommitted files stay as they are. A failed fetch starts the job from your local base (in a worktree when HEAD is not on it). Each of these says so in the job's first note (see below). The worktree gets the same setup as a board job's (`worktreeSetup`, `worktreeCopy`); when `.crew.json` sets none, the note says the worktree has no dependencies and no copied git-ignored files. With `runTests`, tests that fail there before the change still gate the job (a failure before the change does not turn them off, as it does in your checkout), and the next note says so. The job saves the commit its branch starts from as `syncedSha`. Git 2.38 or later is checked here.
- Sync points: before each worker round after the first, when a review approves (before push approval), and just before the push (approved or unattended). At each, crew fetches `origin/<base>` again.
- The base did not move, or the branch has it already: nothing happens.
- It moved, with no conflict (checked with `git merge-tree`, which writes no file): crew merges it into the job branch as a merge commit, as crew, with no repo hooks. Never a rebase, so never a force push. The merged code is then tested: with `runTests`, crew runs the test command itself; without it, a worker round runs the tests and fixes what the merge broke. Then the reviewer reviews it, against the merged base (`git diff <syncedSha>...<branch>`), and is told the base's code is not part of the change. Before a worker round, that round itself tests the merge. At push approval or the push, the job goes back through the tests or a worker round and a review, and waits for push approval again.
- It moved, with a conflict: crew merges nothing. The job stops at `needs_human`. The note lists the conflicting files, the commits on the base that touched them, and what to do. `crew approve` (Approve in the panel): crew starts the merge, a worker round resolves the conflicts and runs the tests, crew commits the merge, and the reviewer checks it. Or merge `origin/<base>` into the branch yourself, resolve, commit and approve: crew sees the merge is done and goes on to the review. A merge commit that still has conflict markers, or a round that did not finish the merge, stops for a person.
- A busy base: each merge costs a round and a review, so after crew merged the base 2 times in one job (`MAX_SYNC_MERGES`), the next move stops the job at `needs_human` instead. Each `crew approve` from there buys one more merge, with its tests and review. Merging it yourself and approving goes straight to the review.
- Uncommitted changes in the tree when crew would merge stop the job at `needs_human` with the files: commit or remove them, then approve.
- Approving a `needs_human` job while a merge in the tree still has unresolved conflicts (`git ls-files -u`) commits nothing: the job stays where it is, with a note to finish or abort that merge first. A merge you made that still has conflict markers is refused the same way.
- `crew reject` during the round that resolves a conflict aborts the merge crew started for it (`git merge --abort`, no hooks), so the checkout is not left in the middle of it. A merge you started yourself, resolved or not, is left alone, and the note says the checkout is still mid-merge. A resume of that round before its worker step was saved finds crew's merge waiting and goes on.
- A merge you made by hand is checked for conflict markers in every file it changed, not only the files crew saw conflict.
- `crew approve --base <branch>` at push approval also changes what the job syncs with: at the push, crew merges `origin/<branch>` into the job branch if the branch does not have it yet (a conflict stops the job), and the merged code is tested and reviewed before push approval again.
- PR fix jobs and CI jobs do not sync: a fix job goes onto its PR's branch, whose base is that PR's (ADR 0011), and a CI job starts from a fresh checkout and runs for a short time.
- A job saved before this has no `syncedSha`: at its first sync point crew uses `git merge-base HEAD origin/<base>`.

## Roles

Each step has one role. A role has a model and a fixed list of tools.

| Role | Default model | Tools | When it runs |
| --- | --- | --- | --- |
| `planner` | `anthropic/claude-opus-5-5` | read, grep, find, ls, Arc | First step of every job |
| `reproducer` | `anthropic/claude-sonnet-5-5` | read, grep, find, ls, bash, edit, write | CI jobs only |
| `worker` | `anthropic/claude-sonnet-5-5` | read, grep, find, ls, bash, edit, write, Arc | Each round |
| `reviewer` | `openai/gpt-6-sol` | read, grep, find, ls, bash, Arc | Each round, after the worker |
| `coach` | `anthropic/claude-opus-5-5` | read, grep, find, ls | `crew improve` only |
| `triager` | `anthropic/claude-sonnet-5-5` | read, grep, find, ls | New job with the duplicate check on, before any branch (#114) |
| `picker` | `anthropic/claude-opus-5-5:medium` | none | With `modelChoices` set: before the job's first planner, worker or reviewer step, then for the worker and the reviewer after the plan and after each round that comes back ([Let the AI pick models](configuration.md#let-the-ai-pick-models), ADR 0037) |

"Arc" is the five read-only tools of the Arc UI library (MCP). A role with no Arc tools runs with `--no-mcp`. Crew refuses every other MCP tool.

A project can change the models and can only narrow the tools. See [Configuration](configuration.md#crewjson).

## Normal job flow

```
                  crew run
                     |
                     v
                 [planning]  planner step
                     |
                     v
          [awaiting_plan_approval]  ---- crew reject ---> [cancelled]
                     |  crew approve
                     v
       +------>  [working]  worker step
       |             |
       |   no new commits, or left the branch ---> [needs_human]
       |             |
       |             v
       |        [reviewing]  crew runs the tests, then the reviewer step
       |             |
       |   no verdict -----------------------------> [needs_human]
       |             |
       |   tests fail, and they passed before the job: round + 1, at most 2 times, then [needs_human]
       |             |
       |   REQUEST CHANGES, reviews left: round + 1
       +-------------+
                     |
                     |  APPROVE, and the base branch moved: merged, round + 1, back to the tests or [working]
                     |                                       (a conflict: [needs_human])
                     |
                     |  REQUEST CHANGES, no reviews left --> [needs_human]
                     |
                     |  APPROVE, or NEEDS HUMAN
                     v
          [awaiting_push_approval]  ---- crew reject ---> [cancelled]
                     |  crew approve [--base <branch>]
                     v
                 [pushing]  push once, open the PR once
                     |
                     v
                  [done]

  [needs_human], parked on refused commands -- crew approve --> round + 1, the same step again with them allowed once
  [needs_human] -- crew approve --> round + 1, then:
                                    the code changed since the last review: [reviewing]
                                    no new code: [working], with the last review  (never straight to a push)
  Before a worker round after the first, and at the push: the base branch moved --> merged (or a conflict: [needs_human])
  Before each step: cost over cap --> [over_budget]
  Any error --> [failed], and crew saves where to continue
```

The flow for CI jobs is different. See [CI mode](ci-mode.md#flow). A CI job reaches `awaiting_push_approval` only with `--confirm-pr`.

## Job statuses

| Status | Meaning | What you do | Can it continue? |
| --- | --- | --- | --- |
| `planning` | The planner is running, or was cut off. | Wait, or `crew resume`. | Yes |
| `awaiting_plan_approval` | The plan is ready. | Read it, then `crew approve` or `crew reject`. | Yes |
| `reproducing` | CI only. The reproducer adds a failing test. | Nothing. | Yes |
| `working` | The worker is running, or was cut off. | Wait, or `crew resume`. | Yes |
| `reviewing` | The reviewer is running, or was cut off. | Wait, or `crew resume`. | Yes |
| `awaiting_push_approval` | The review is complete. | Read it, then `crew approve` or `crew reject`. | Yes |
| `pushing` | Crew is pushing. | Wait, or `crew resume`. | Yes |
| `done` | The PR is open. | Merge it on GitHub, or with **Accept** on the panel's Board. | No |
| `needs_human` | Crew cannot continue alone. The note says why. | Fix it by hand on the job branch, then `crew approve`: crew commits your changes. In your own checkout (not a worktree) it commits tracked changes and what you staged, never an untracked file: `git add` a new file first. Or `crew reject`. | Yes |
| `proposal` | Tier 2 work: crew wrote a proposal and pushed no code (CI, or `tier2: proposal`). | A person makes the change. A board job: `crew approve` posts the proposal on its issue and ends the job (#137). | No |
| `ready` | CI hand-off only. The fix is in the hand-off folder. | Run `crew publish`. | No |
| `over_budget` | The cost is over the cap. | `crew resume <job> --cost-cap <usd>`, or `crew reject`. See [Budget](budget.md). | Yes, with a higher cap |
| `failed` | An error stopped the job. The note says why. | Fix the cause, then `crew resume`. | Yes |
| `cancelled` | A human rejected the job, or its setup failed. | Nothing. | No |

## When crew stops for a human

- After the plan.
- Before any push.
- When the reviewer's verdict is `NEEDS HUMAN`. The job goes to `awaiting_push_approval` with a note.
- When the reviewer gives no verdict.
- When the verdict is still `REQUEST CHANGES` after the last round.
- When the worker made no new commit in a round.
- When a step leaves the job branch.
- When the branch moved after the review.
- When the base branch moved and conflicts with the job branch. See [When the base branch moves](#when-the-base-branch-moves).
- When the cost is over the cap.
- When the permission gate refused a command it could not check. See [Commands the gate could not check](#commands-the-gate-could-not-check).

Before crew stops for the no verdict, no commit, left branch, failing test and base-branch conflict stops, and before it parks, it tries the layers in [Before crew asks you](#before-crew-asks-you).

## Commands the gate could not check

A crew step has no screen, so nobody can answer the permission gate during a run. When Jev gives no answer, or rates a command 30% or more destructive, the gate refuses the command. Crew then parks the job and asks you (#101, ADR 0014).

```
  worker or reviewer step ends
        |
        |  the gate refused a command only because nobody could check it
        v
  [needs_human]  (parked: the note lists the exact commands)
        |
        +-- crew approve --> round + 1: the same role again, with exactly these commands allowed, for that one step
        |
        +-- crew reject  --> denied: [needs_human] again; later steps are told not to run them
                               crew approve --> goes on without them (as from any needs_human)
                               crew reject  --> [cancelled]
```

- Crew parks when the worker or reviewer step ends, before the next paid step. The job does not spend more rounds on work that cannot run.
- Only these refusals park a job: `Unchecked command (Jev unavailable)`, `Jev: possibly destructive (N%)`, and `Unchecked command` from the durable and Claude Code engines. A dangerous command, a Tier 2 path, an outbound command or crew's own state stays refused, also after approve. A Tier 2 file change stops the round as before (#99).
- Crew keeps each command as the gate compares it: in full, trimmed, up to 2000 characters, and at most 10 for each step. A multi-line command (a heredoc, a `git commit -m` with a newline) keeps its newlines, so its grant matches.
- These commands cannot be granted: one longer than 2000 characters; one with a character you cannot see (a control character other than newline, tab and carriage return, a bidi or zero-width character, a line or paragraph separator, a space other than a plain one). One word alone (`make`) and a command whose last word is an option (`npm test --ci`, `git add -A`) can be granted since #158: the gate allows a grant only exactly as typed (below), so no more words can follow it. A job saved before #158 may still list such a command as not grantable.
- They still park the job, so it does not spend more rounds: the note lists them under "Refused, cannot be granted", each with its reason. Run each yourself, then approve to go on without it (`ranByPerson`: later steps are told so, and it never parks the job again). Approve grants the other ones, if any, and runs the same role again with them. With nothing to grant, approve goes on as from any `needs_human` and runs no extra step: a worker round that committed goes to the review, and a review goes on with its verdict, but only while the head is the commit it reviewed: a commit you made during the park, or a `--result` text, gets a new review first. `crew approve --result "..."` (the text box on the panel's **Go on** sheet) tells the next worker or reviewer what you did or found, as data.
- Wherever crew shows a command (the note, `crew status`, the panel, the prompts), every character shows: a backslash as `\\`, a newline, tab and carriage return as `\n`, `\t` and `\r`, and anything else outside printable ASCII as `\u{hex}` (an accented or other letter, a combining mark, an invisible letter such as U+3164). One command per line, in a fence that the command cannot close.
- Crew passes a grant to the gate in `CREW_GRANTED_COMMANDS`, apart from the product's commands in `CREW_ALLOWED_COMMANDS`. The gate allows a granted command only exactly as it was refused (trimmed): a grant of `npm test` does not allow `npm test --watch`. Before this change crew passed a grant in `CREW_ALLOWED_COMMANDS`, which also allows more plain words. With an older gate, a grant is ignored: the command is refused again in the step it was granted for, and that step goes on without it (a command refused in its own grant step does not park the job again). A granted command runs code in this repo that the worker may have changed, with your login and network. A board or fix job also works from other people's text or code: the screens say so.
- The grant is for one step. It ends when that step finishes; the step keeps it in `granted`. A step that fails or is stopped keeps the grant for its resume, which is the same step.
- `crew status <job>` lists every pending command in full and the `asks` hash. A grantable command is never cut. `crew approve --asks <hash>` (the panel sends it for every `needs_human` approve, `none` when it showed no commands) approves only when the job still waits on the commands the page showed. Approve first commits what you changed by hand while the job waited, then runs the same role again.
- An environment reader the gate refuses before any grant (northernaut-pi 59840fb: `printenv`, a bare `env` or `export -p`, a reader's file that is a link to an environment file or a link crew cannot resolve, a recursive read from `/` or `/proc`) is never grantable: the note and the panel say why and offer reject, or doing that part by hand, then approve to go on without it (`environment reader`). A wider reader, such as `env CI=1 npm test`, `bash -c env` or `node -p process.env`, can still be granted, but the note and the panel mark it "may print secrets" (it reads the environment, so approve lets it print what the step's environment holds); the judge never grants it.
- A command that was refused again in its own grant step, or that you denied, does not park the job again. It stays refused.
- CI jobs never park. They have their own allowed list and no person.
- A list run pauses on a parked job like on any `needs_human`. The run never grants a command: you approve or reject the job.
- `crew reject` of a parked job denies the commands, and your reason goes to later worker and reviewer prompts as data. When it saw the job parked but the job no longer waits on those commands (with `--asks`, which the panel sends, also when they changed), it refuses and changes nothing. A list run's Cancel still cancels the job.
- At each step start, crew works out whether every command the gate cannot check will park the job: with Pi, when Jev has no key and no allowed list applies to the job (a `network: none` sandbox gets its list at its first step); with the durable engine and with `CREW_ENGINE=claude`, always, since their gate never asks Jev. The warning is kept in `gateWarning`: `crew status` and the job page show it. A Jev key added since clears it at the next step. It is a warning, not a stop.

## Before crew asks you

A person is asked only when crew cannot move the job itself (#208, ADR 0023). Before it parks or stops for you, crew tries these layers in order. `autoAnswer: false` in `settings.json` (global, or one folder under `repos`) turns all of them off; then crew stops as described above.

| Layer | What decides | What it can do |
| --- | --- | --- |
| 0. The gate's rules | Outbound, dangerous, Tier 2, paths outside the project, crew's state, environment readers | Refuse. Nothing below changes these. |
| 1. Your earlier answers | `decisions.jsonl` in crew's home: what you allowed or refused in the same repo before | Allow your earlier grants as exact grants; refuse your earlier refusals without asking. |
| 2. The judge | A second model, one call, no tools | Allow the refused commands for one more step, after a checkpoint. |
| 2. Automatic first answers | Fixed rules, once per cause | One more step of a fixed kind, below. |
| 3. You | | Everything else: the stop list, a cap, an answer that failed, the judge says "ask". |

**Who the layers are for.** A CI job and a fix job (`crew fix-pr`, someone else's PR) get no precedents and no judge. A board or issue job gets your precedents (your own grants for your own repo) but no judge, which would read a stranger's text. The automatic first answers that grant no command apply to every job with a permission gate.

**Your earlier answers (#180).** When you approve a parked job, crew keeps the commands as your answer for the folder (the panel's **This repo from now on**, the default; **Only this job** or `crew approve --once` keeps none). When you reject a parked job, crew keeps the commands as refused. At each worker or reviewer step start crew reads the folder's answers again: the allowed commands go to the gate in `CREW_GRANTED_COMMANDS`, so the gate's own checks still come first, and when a step asks only for commands you refused, they are denied without a park, with "rejected before by you" in the job's answers. When the job parks for other commands anyway, the ones you refused are asked again, marked in the note, so an approve can replace that answer. A repo is keyed by git's top level and its real path (a subfolder or a symlink is the same repo). `crew precedents` lists them with an id, and `crew precedents --remove <id>` removes one; `crew approve` says what it kept and prints that command. Crew never keeps a command with a secret in it, a person-only crew command (`crew approve`, `crew merge`), or one with a character you cannot see, and it never passes on a command that reads the environment. An answer from a job that was later marked reverted is not used. The panel's Settings lists the answers per folder with **Remove**.

**The judge (#208).** A parked step whose commands are all grantable gets one call to a second model before you: the reviewer's model when it differs from the worker's, else the reviewer's fallback, else the worker's model at a higher reasoning level. Its one call runs in an empty temporary folder, with no AGENTS.md, CLAUDE.md or other context file. It reads the task (at most 4000 characters), the plan, a diff summary (`git diff --stat` and at most 4000 characters), the commands with Jev's ratings and at most 20 of your earlier answers, and answers only `{ "decision": "grant" | "ask", "reason": "..." }`.

```
  parked step (all commands grantable, none refused before by you)
        |
        |  may the judge grant each one?  a plain shape (no single quotes, $, backticks, redirects, globs, shells or wrappers;
        |  a double-quoted argument of literal text is plain, #221, an interpreter only running a project script file: no inline code, stdin or pipe, also behind a run wrapper);
        |  Jev below 70%, or no rating and a repo script;
        |  no deletion, install, migration, environment reader, .env, Tier 2, CI or rules file
        +-- no --> park (you decide)
        v
  one model call (no tools, 2 minutes, its cost on the parked step)
        |
        +-- ask, an error, a timeout, an answer that is not the JSON --> park
        v
  grant: checkpoint refs/crew/checkpoints/<job>/<n>, the tests run there (when crew runs them)
        |
        v
  round + 1: the same role again, with exactly these commands allowed
        |
        +-- the tests now fail where they passed at the checkpoint --> tree put back (only while HEAD is the job branch), park with both facts
```

The judge makes at most 3 model calls in a job, never for a CI, fix or board job or a job with no permission gate, never grants a command you rejected before or one that reads the environment (crew's word rules and the gate's own, `readsEnvironment` and the on-disk check, #217; your earlier answers skip the same commands; crew reads the gate rules from `CREW_PI_REPO`, else the gate package Pi installed, else `~/dev/northernaut-pi`, and with none that load neither allows anything), and only when the job and crew's spending cap still have money. Its grant is recorded in `decisions.jsonl` by `judge`, and it is never one of your answers.

**Automatic first answers (#179).** Each cause gets one answer before you, until you next approve the job. Each one is a step that counts toward the caps, and the job page lists it.

| Cause | Automatic first answer | When it fails again |
| --- | --- | --- |
| A test fails after the worker's fix rounds | One more worker round with the test output | `still fails after 2 fix rounds` |
| The base branch conflicts, or keeps moving | What your approve does: the resolve round, or one more merge. Not when a conflicted file is Tier 2, CI config, a lockfile or a rules file. | The conflict note |
| The reviewer gave no verdict | The reviewer again, in a new round (a fresh session) | `reviewer gave no verdict` |
| The worker made no commit | The worker again. When the worker's report ends with `Task: done` and the job branch already has the job's work (a diff since where the worker started) that no review read at this commit, the review is next instead (#221): no other worker round. Not in a test-fix round: the tests still fail, so the worker gets the one retry. For a fix job, the job's work is what its own workers changed, not the PR author's commits. | `worker made no new commits` |
| A step left the job branch | Crew checks the job branch out again, only when the branch the step went to existed at the step's start with the same tip, or a detached HEAD has no commit beyond the job branch (git refuses when the checkout would overwrite changes) | `worker left branch`, `the reviewer left branch` |
| A local job's plan does not have the planner template's shape (#231) | The planner's session goes on with the exact errors, once (saved on the step first, so a resume goes on with it); not over the job's cap | `crew cannot read the plan as the planner template`: the job waits at `awaiting_plan_approval` |

**Deny and continue (#221).** A worker round that parks only on checks the gate refused as unchecked, after the task is done, does not call you. Crew denies those commands for the job, as your reject does (later steps are told not to run them; nothing is kept in `decisions.jsonl`), and the review is next. All of these must hold, else the job parks as before:

- every refusal of the round was a command refused only as unchecked, kept whole: no Tier 2, outbound, dangerous or crew-state refusal, no refused file change or other tool call, no Jev rating, no command with a hidden character or too long to grant, no environment reader (crew's and the gate's) and no crew command for a person;
- the worker's report does not end with `Task: not done`, and the round has a commit (or the report ends with `Task: done` and the branch has the job's work);
- the stop list needs no person on the job's diff;
- the job is one the judge may run for (not CI, a fix job or a board job) and `autoAnswer` is on.

Once per job per command. The job's answers, `crew status` and the job page show `denied without you: <command>` with the undo: `crew approve <job> --asks <id>`, also while the job runs (the running process takes it before its next step). After an undo, later steps may run the command again, and its next refusal parks for you. The metrics count it as an automatic answer, never as a touch; your undo of a job that waits for you is a touch of its own cause, `undo`, and the approve after it still counts for the stop it answers.

**A reviewer on the model that wrote the code (#181).** When the reviewer's model is the model of a worker step in this job, the review runs on the reviewer's fallback, else the planner's model or fallback, else the worker's fallback, and the step says why (`modelWhy`). With no other model, it runs on the same model at a higher reasoning level, and the PR body has one line that says so.

## How crew reads the verdict

The reviewer's report must have one line that starts with `Verdict:`. Crew removes any `crew-issues` block first, then uses the first such line, in any letter case. Punctuation before the word is allowed, so `**Verdict:**` works. Crew looks for the words in this order: `REQUEST CHANGES`, `NEEDS HUMAN`, `APPROVE`. No match means no verdict, and the job goes to `needs_human`.

## Durability

Crew saves the job file before and after each step. If the process dies, the job file shows where to continue.

```
  crew resume <job>
        |
        v
  find the step with this role and this round
        |
        +-- status done:    skip it, use its saved output
        +-- status running: continue the same Pi session, with the resume prompt
        +-- no step:        start it
```

- Each step has its own Pi session, named `<job>-<role>-r<round>`.
- Durability is for each step, not for each tool call. Pi does not run again a tool call that was running at the crash.
- An error sets the job to `failed` and saves `resumeFrom`. Resume returns to that status.
- The step stays `running` in the job file after an error. The panel Logs tab therefore can show such a step under "Running now".
- `crew resume` with no job id continues every job in `planning`, `reproducing`, `working`, `reviewing`, `pushing` or `failed`, one after the other.

## Time limits

| What | Limit |
| --- | --- |
| One step | 45 minutes |
| One `crew improve` trial step | 10 minutes |
| One CI test command | 30 minutes |
| One panel health command | 5 seconds |

A timeout stops the whole process tree of the step. Then the step counts as an error and the job goes to `failed`.

## Branches

- The job branch is `<branchPrefix><job>`. The default is `crew/<job>`.
- `crew run` fetches `--base`, else origin's default branch (what `git ls-remote --symref origin HEAD` says, else `origin/HEAD`, else `main`), from origin. When HEAD is on that branch and has origin's latest commits, it needs a clean checkout and creates the branch there. Otherwise it changes nothing in your checkout: the job runs in a new worktree from `origin/<base>` (from your local base when the fetch failed), as a board job does, and the job's first note says why, for example `your checkout is on feature, not main: the job starts from origin/main (1a2b3c4) in its own worktree; your checkout is untouched` (#115). `crew delete` removes that worktree with the job. See [When the base branch moves](#when-the-base-branch-moves).
- If the branch setup fails, crew sets the job to `cancelled`, prints the error and exits 1.
- `crew board` uses a new worktree from origin's default branch for each job. See [GitHub board](board.md#worktrees).

## Push and PR

A human `crew approve` from `awaiting_push_approval` starts a push, or an approving review of a job that skips the push and hits nothing on [the stop list](configuration.md#the-stop-list) (a draft PR). With [Auto merge](configuration.md#auto-merge) on (the default), crew then waits for the PR's checks, reads the PR again, merges it, and watches the base for 30 minutes (the revert net): the terminal's process, or the panel's timer for a run the panel started.

```
  check: job branch is checked out
  check: HEAD equals the reviewed commit  --no--> [needs_human]
        |
        v
  origin already has this commit? -- yes --> skip the push
        | no
        v
  git push origin <sha>:refs/heads/<branch>
        |
        v
  check: origin now has the reviewed commit
        |
        v
  open PR for this branch exists? -- yes --> use it
        | no
        v
  gh pr create [--base <prBase>]   (no prBase: the repo's default branch)
```

- A resume skips what already happened.
- Worktree jobs push from the main checkout.
- An origin that is no GitHub host (a host that is not `github.com` and not one gh is logged in to (`gh auth status`): GitLab, Bitbucket, a self-hosted server, a folder or `file://`; read from the push URL saved at the start, or origin's URL for a Git LFS repo, before any PR call): crew pushes the branch as above, opens no PR, does no auto merge and files no issue, and the job ends `done` with the note ``pushed `crew/<job>` to origin; no PR: origin is not a GitHub host`` (#223). The metrics count it as pushed. A refused or failed push fails the job as it does on GitHub. An ssh origin is judged by its real host, as `ssh -G` resolves an alias such as `github-work` (`insteadOf` applied first). When gh cannot list its hosts, or ssh cannot resolve the host, crew does not know, and gh decides, as before. Crew asks gh for host names only, never a token, and reuses the list for a minute.
- The PR title is `crew: ` plus the first 60 characters of the task.
- The PR body has the job id, `Closes #<issue>` for board jobs, the rounds, the verdict, the cost and the plan. If the job skips an approval, it also says which approval no person gave.
- If the branch already has an open PR into the chosen base, crew uses it. An open PR into another branch stops the push with a note naming both branches: change its base on GitHub, or approve with that `--base` (#40).
- With [Run without approval](configuration.md#run-without-approval) on, a local job does not wait at `awaiting_plan_approval`, and a review with verdict APPROVE goes straight to the push. Every other stop stays.
- When a local job stops, it files the issues that the steps reported, once a worker step ran, unless it has `--no-issues`. A CI job files them only after its push, and only with `--file-issues`. A failure here never undoes `done`. See [Issues a job finds](issues.md).

## Inside one step

```
  Crew.step()
    |
    v
  PiEngine.runStep()
    pi --mode json --session-id <id> --model <model> --tools <list> [--no-mcp] --print
    stdin:  the prompt (no prompt text goes through a shell)
    env:    CREW_ROLE=<role>, CREW_ALLOWED_COMMANDS (the repo's own commands),
            CREW_GRANTED_COMMANDS (a person's one-time grant, exact only),
            CREW_TIER2_GLOBS (the job's Tier 2 globs: risk map and settings)
    |
    v
  PiJsonCollector reads the event stream, line by line
    keeps: last assistant message, total cost, tool calls, blocked commands
    |
    v
  step is good only if: exit code 0, final message has text, stopReason is "stop"
```

`CREW_ROLE` tells the permission gate to block outbound commands in the step. Only crew itself pushes.

With `CREW_ENGINE=claude`, an `anthropic/*` step runs on Claude Code instead (#172, ADR 0021):

```
  RouterEngine.runStep()  ->  ClaudeEngine.runStep()      (any other model: PiEngine, as above)
    writes <CREW_HOME>/claude-steps/<session>/: gate/ (the hook, its imports and northernaut-pi's
      gate-rules.ts, copied now), settings.json (the hook, onFailure "block"), mcp.json (no servers),
      crew-roles-plugin/ (the skills), system.md, an empty gate-log.jsonl
    claude -p --verbose --output-format stream-json --model <name> [--effort <level>]
      --restricted --permission-mode dontAsk --permission-prompts none --tools <list>,Skill ...
      --max-budget-usd <what the caps leave> --session-id <uuid> | --resume <uuid>
    env:    the same CREW_* as above, CLAUDE_CONFIG_DIR=<CREW_HOME>/claude, none of crew's CLAUDE_*
    |
    v   each tool call: the hook runs crew's gate, logs one line, answers allow (exit 0) or deny (exit 2),
    |   marked with the call's id; --include-hook-events shows the answer in the stream
    |
    v
  ClaudeJsonCollector reads the stream: tool_use ids, hook answers, the result event
    a tool_result with no hook answer before it: crew kills the step at once
    every tool_use needs a gate log line, or the step fails; refusals come from the log
```

## The job file

Each job is one file: `~/.crew/jobs/<job>.json`. The panel and `crew log` read it.

| Field | Meaning |
| --- | --- |
| `id` | Job id: `j`, then 12 digits of UTC date and time, then 4 random characters. |
| `task` | The task text. |
| `repo` | The folder the steps run in. For board jobs, the worktree. |
| `branch` | The job branch. |
| `status` | One of the [job statuses](#job-statuses). |
| `round` | The current review round, from 1. |
| `steps` | All steps, see below. |
| `costTotal` | Money spent, in USD. |
| `costCap` | The cap of this job, in USD. |
| `createdAt`, `updatedAt` | ISO times. |
| `verdict` | The last verdict. |
| `note` | Why the job stopped. Each stop replaces it. The first stop also starts with `startNote`, when set. |
| `startNote` | Where the job's base came from when your checkout could not start it (#115): another branch checked out, a base behind origin, or a failed fetch. Joined to the first stop's note, then removed. |
| `prUrl` | The PR. |
| `prBase` | The branch that the PR goes into: `--base` at the start, or `crew approve --base`. Not set means the repo's default branch. A CI job saves the branch it started from here. |
| `noPr` | Crew pushed this job and opened no PR: its origin is no GitHub host (#223). Set once, at the push. |
| `pushUrlWas` | The push URL crew last pushed to from this folder, when this job's differs. An unattended push stops. |
| `resumeFrom` | The status to return to, after `failed` or `over_budget`. |
| `reviewedSha` | The commit that the last review looked at. Only this commit can be pushed. |
| `pushedSha` | The commit that crew pushed. |
| `issue` | The GitHub issue number, for board jobs. |
| `proposed` | The job ended as `proposal`. Kept after an accept or a reject, so Auto-pick leaves its issue (#137). |
| `proposalUrl` | A person accepted the proposal: the comment crew posted on the issue. The job is `done` and gives its issue back. |
| `issueRepo` | Board jobs: `host/owner/name` of the repo the issue came from, read from its URL. An accepted proposal is posted there (upstream in a fork clone). A job saved before it uses gh's default repo, as the board does. |
| `baseRepo` | The main checkout, for worktree jobs. |
| `engine` | The engine the job started on (`CREW_ENGINE`: `pi`, `durable` or `claude`, #194). Approve and resume run the job on it, whatever `CREW_ENGINE` says then. A job saved before has none and follows `CREW_ENGINE`. |
| `ci` | CI state, see [CI mode](ci-mode.md#the-ci-part-of-the-job-file). |
| `findings` | The bugs and ideas that steps reported, see [Issues a job finds](issues.md). |
| `findingProblems` | Issue blocks that crew could not use, and why. |
| `noIssues` | `--no-issues`, or the global setting off: the push files nothing. |
| `skipPlanApproval` | `--skip-plan-approval`, or the global setting at the start (on by default with the gate, #188): no person approves the plan. |
| `skipPushApproval` | `--skip-push-approval`, or the global setting at the start (on by default with the gate): no person approves an approving review. |
| `skipPlan` | `--skip-plan`, or the global setting at the start (ADR 0045): no planner step runs; the worker gets the task text. Never for a CI job. |
| `skipReview` | `--skip-review`, or the global setting at the start (ADR 0045): no reviewer step runs. After crew's tests the job goes on to the push with no verdict (`verdict` stays unset, so auto merge refuses the job). |
| `pickSkips` | `--pick-skips`, or the global setting at the start (ADR 0046), never for a CI or `crew-plain` job. The first pick, which runs before the flow reads `skipsPlanStep`, also decides `skipPlan` and `skipReview` (`src/pick-phases.ts`). The answer is in `picks.phases`; a review skip crew dropped (the push approval is skipped too) is in `picks.problem`. |
| `personApproved` | A person approved something in this job: crew never merges its PR on its own (#116). |
| `autoMerge` | Auto merge and the revert net (#116, #189): `phase` (`checks`, `watch`, `end`), `since`, `polls`, `next` (no look before it), `noCi`, `reruns`, `pr`, `base`, `merged` (`sha`, `parent`, the checks `green` on the parent), `revert` (`url` or `error`, the `failing` checks) and `result`, which `crew status` and the job page show. |
| `autoApprove` | Only on a job saved before the two skips: it skipped both. |
| `models` | `--model`: this job's models. |
| `syncedSha` | Local jobs, not fix jobs: at the start, the commit the branch starts from (HEAD after the setup: `origin/<base>`, or your local base when it is ahead); then the newest commit of `origin/<base>` that the job branch has. See [When the base branch moves](#when-the-base-branch-moves). |
| `syncMerge` | The last time the base moved past `syncedSha`: `base`, `sha`, the worker `round` that tests or resolves the merge, `files` when it conflicted, and `held` when it stopped at `MAX_SYNC_MERGES`. |
| `syncMerges` | How many times crew merged the base branch into this job. |
| `pendingCommands` | A parked job: the commands it waits on, each with the gate's reason and the `role` and `round` that asked. See [Commands the gate could not check](#commands-the-gate-could-not-check). |
| `grants` | What `crew approve` allowed: the `commands`, for the step of that `role` and `round` only. Cleared when a step finishes, and when the job is cancelled or done. |
| `deniedCommands`, `denyReasons` | The commands a person denied, and what they said. Later steps are told not to run them. |
| `ranByPerson` | Commands no grant could allow, which a person approved going on without. Later steps are told so. |
| `personResult` | `crew approve --result`: what the person did or found, for the next worker or reviewer prompt. Cleared when that step finishes. |
| `gateWarning` | The #69 warning, set at the first step: every command the gate cannot check will park this job. |
| `answers` | What crew answered without you (#208, #179): `kind` (`precedent`, `judge`, `auto`), the `cause` of an automatic answer, the `round`, the `text`, and `result` (`worked` or `failed`). |
| `autoTried` | The causes crew answered once since you last approved the job. |
| `precedents` | Your earlier answers in this folder as of the last worker or reviewer step: `granted` and `rejected`. |
| `checkpoints` | The judge's checkpoints: `ref`, `sha`, the `head` it goes back to, the step (`role`, `round`) and its commands (`asks`), the test result there, and `restored`. |
| `sameModelReview` | A review ran on the model that wrote the code, as no other was set (#181). |

Each item in `steps`:

| Field | Meaning |
| --- | --- |
| `role`, `round` | Which step this is. |
| `sessionId` | The Pi session. |
| `model` | The model. Crew saves it when the step starts. |
| `status` | `running` or `done`. The type also allows `failed`, but the flow does not set it. |
| `startedAt`, `endedAt` | ISO times. |
| `output` | The final text of the step. |
| `cost` | The cost that Pi reported. |
| `error` | The type allows it, but the flow does not set it. |
| `headBefore`, `headAfter` | The branch head before and after the step. `headAfter` is for workers only. |
| `toolCalls` | The number of tool calls. |
| `blocked` | Shell commands that the permission gate refused. One line each, at most 120 characters, at most 20 for each step run. |
| `asks` | The refused commands a person may grant, as the gate compares them: `command`, `reason` and Jev's rating (`jev`: a number, or `unavailable`). At most 10. |
| `ungrantable` | Refused Jev asks that no grant can allow, with `why`. At most 10. |
| `crewStateBlocked` | What the gate refused for touching crew's own state: the command, else the tool's name. |
| `granted` | The one-time grant this step ran with. |
| `precedents` | Your earlier grants in this folder that the gate allowed this step (#180). |
| `judge` | The judge's call on what this step asked: `model`, `modelWhy`, `commands`, `decision`, `reason`, `cost` (also in `cost`). |
| `modelWhy` | Why the step ran on another model than its role's (#181), or who chose it (the model picker, ADR 0037). A picker step's names the job's pick mode, for example `mode: cost effective (ADR 0037)` (#381). |

## Tier 2

Tier 2 means risky paths, listed in `risk-map.yml` under `tier2:`. In a normal job, the permission gate and the reviewer use this list. In CI, crew itself also checks it and pushes no Tier 2 change. See [risk-map.yml](configuration.md#risk-mapyml).

## Why the engine is separate

The flow needs only one thing from an engine: `runStep`. A future agent on Pi Durable can replace `PiEngine` with no change to the flow or the CLI. See `docs/adr/0001-pi-as-engine.md`.
