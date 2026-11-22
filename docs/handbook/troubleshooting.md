# Troubleshooting

First steps for each problem:

```
crew status <job>
crew log <job>
```

The `note` line says why the job stopped. The `next` line says what to do.

## Starting a job

| Message | Cause | Fix |
| --- | --- | --- |
| `Working tree in ... has uncommitted changes; commit or stash them first` | The checkout is on the base, up to date, and dirty. The job is now `cancelled`. | Commit or stash, then start a new job. Off the base or behind origin, the job runs in a worktree and a dirty checkout does not matter (#115). |
| `your checkout is on <branch>, not <base>: the job starts from origin/<base> (...) in its own worktree; your checkout is untouched` | Not an error (#115). The job runs in a new worktree; your checkout, its branch and its files stay as they are. `your local <base> does not have origin/<base>'s latest commits: ...` is the same for a base behind or diverged from origin. | Nothing. To have the job in your checkout, switch to the base and bring it up to date first. `crew delete <job>` removes the worktree. |
| `could not fetch <base> from origin: the job starts from your local <base> (...)` | Not an error (#115): origin could not be reached, so the job starts from your local base, which may be old. | If the base must be the latest, reject the job, fix the network or the remote, and start again. |
| `branch setup failed: could not fetch <base> from origin, and there is no local <base> to start from` | The fetch failed and the base has no local branch. | Fix the remote, or start with `--base` set to a branch you have. |
| `branch setup failed: ...` | Git could not create the branch. A common cause: the repo has no `main` branch. | Fix the cause, then start a new job. |
| `branch setup never finished (on ...); refusing to plan here` | An older job stopped before its first step. | Start a new job. |
| `worktree setup failed: ...` | `worktreeCopy` or `worktreeSetup` failed. | Fix `.crew.json`. A later board pass tries again. |
| `worktree setup never finished; refusing to run in your checkout` | A crash during setup. | Run `crew board` again. |
| `.crew.json: <role> may not have ...` | A tool outside the allowed list. | Remove the tool. |
| `Unsafe CREW_PI path: ...` | `CREW_PI` has a character from `" % ! ^ & \| < >`. | Change the path. |

## During a step

| Message | Cause | Fix |
| --- | --- | --- |
| `pi exited <code>: ...` | Pi stopped with an error. A 402 means that the provider account has no balance. | Fix the login or the balance, then `crew resume <job>`. |
| `<role> step timed out after 45 min` | The step ran too long. | Find what hung, then `crew resume <job>`. |
| `pi run did not finish cleanly (stopReason ...)` | The model stopped early. | `crew resume <job>`. |
| `pi produced no assistant message` | Pi gave no answer. | Run `pi` by hand to check it, then resume. |
| A test that needs git credentials, or sets up its own credential helper, askpass or `http.extraHeader`, fails only when crew or a step runs it (`Authentication failed`, `could not read Username`, `terminal prompts disabled`) | Crew clears git logins for every step and for its own test run (#211): `GIT_CONFIG_PARAMETERS='credential.helper=' 'core.askPass=' 'http.extraHeader='` at command-line scope, which beats the test's `GIT_CONFIG_GLOBAL` and repo config, and no `GIT_ASKPASS`, `SSH_ASKPASS` or `SSH_AUTH_SOCK`. | Make the test set its own config: in the env it gives its child git, drop `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_*`/`GIT_CONFIG_VALUE_*` and the askpass variables, then set its own `GIT_CONFIG_GLOBAL` or `-c` options (crew's `tests/credential-helper.test.ts` does this in `ownGitConfig`). A test that needs your real login cannot pass under crew: run it yourself. |
| `pi's final message was larger than 5 MB; refusing it` | The output is too big. | Resume, or reject. |
| `Refusing MCP tools not on the Arc allowlist: ...` | `.crew.json` names another MCP tool. | Remove it. |

## Review

| Note | Cause | Fix |
| --- | --- | --- |
| `Docker is not running, so this job runs without the sandbox` (or `Docker is not installed`) | Docker Desktop is not started, or not installed (#186). The job runs on your machine, as before. | Start (or install) Docker Desktop for the next job (this job keeps its choice). To stop the note, set `"sandbox": "off"` in crew's `settings.json`. |
| `crew cannot see northernaut-pi's sandbox-bash extension in Pi's settings, so this job runs without the sandbox` | Pi would not load `extensions/sandbox-bash.ts`: an `extensions` filter in Pi's `settings.json` or in the checkout's `.pi/settings.json` drops it, `CREW_PI` names a command of your own, or the package is missing. Without it bash would run on your machine, so the default sandbox steps aside. | Install northernaut-pi in Pi with `sandbox-bash` on (no filter that drops it). |
| `This step runs in the sandbox, but crew cannot see that Pi loads northernaut-pi's sandbox-bash extension ...` (a failed job) | The same, for a job that runs in the sandbox (a `.crew.json` `sandbox`, settings `"on"`, or a default decided earlier): Pi's settings changed, or a step wrote a `.pi/settings.json` that turns `sandbox-bash` off (#186 review C1). Crew refuses the step: bash would run on your machine with the allowed list. | Fix Pi's settings, or remove the checkout's `.pi/settings.json` change, then `crew resume <job>`. |
| `crew refuses this step: Pi sent no sandbox marker before the first assistant message ...`, `... sent 2 sandbox markers ...`, `... the sandbox marker says bash is not the container's: <reason>` (a failed job) | A sandboxed step starts Pi with only northernaut-pi's permission gate and sandbox-bash, and Pi's start-of-session marker must say, once and before the first tool, that `bash` is the container's (ADR 0008, #250). Missing: an older northernaut-pi. Two: another extension sent one. `no-bash-tool` for a step that has `bash`: the marker and the tool list disagree; for a step whose `tools` has no `bash` it is the only marker crew accepts. `bash-not-sandbox`, `powershell-extension`: another extension registers that tool. Crew stopped Pi before it went on. | Update northernaut-pi; fix the cause the reason names; then `crew resume <job>`. |
| `crew: the installed gate does not report CREW_TIER2_EXCLUDE ... Checked: Pi \`pi\` (<file>), gate <folder> (commit <c>); crew's pin is northernaut-pi <pin>.` (a warning on stderr, once; the step runs) | The step sends the built-in Tier 2 entries your settings leave out, and the installed gate sent no marker that says it read them (a northernaut-pi older than c189c06). Such a gate only asks more, never less. The end of the line names the `pi` this step ran (the first on this shell's `PATH`, or `CREW_PI`) and the gate package Pi's settings name (#339). A terminal can find another `pi` than the panel. | Update that gate package (`pi update`) to crew's pin or later, or put the newer `pi` first on `PATH`. |
| `crew: gateList is on, but the gate judges a compound command as a whole in this step (<reason>); the step ran: it only asks more.` (a warning on stderr and in the job's details) | `gateList` is on, and the gate's marker does not say that part-by-part judgement is active. The reason is the marker's: a `PATH` entry that is empty, relative or inside the project (a bare name could run a worker's file), `CDPATH`, `BASH_ENV`, `SHELLOPTS`, `BASHOPTS` or an exported shell function is set, or the installed gate is older than northernaut-pi 8db78da. | Start crew with a `PATH` of absolute folders outside the project and without those variables, or update northernaut-pi. |
| `gateList: the gate judged each command of this step per part: read-only (the installed gate has no allow list: update northernaut-pi)` (the job's details) | `gateList` is on and the gate acts on it, but the installed gate is older than northernaut-pi e9a7596: its marker names no allow-list classes. A part is then allowed only when it is read-only, a `cd` or one of your exact allowed commands. | Update northernaut-pi. With `listed R/T programs` in the line, nothing is wrong: it says what a part may be. |
| `...; the repo's scripts and test runners (class X) are not listed in this step: ...` (the job's details) | Crew sent `run: 1` (a sandbox with no network, or crew's own test run), but the gate did not list class X. On this machine the gate needs a step environment with no secret by name and no git login; crew starts the step that way only when Pi has the model and Jev without your environment's keys (ADR 0040, see the next row). In a sandbox it needs sandbox-bash as the active `bash`. Pi's settings with a `shellCommandPrefix`, or a `shellPath` other than bash, also turn class X off. The commands go to Jev, as before. To run one test command with no Jev call, add it as an exact allowed command. |
| `crew: the repo's scripts and test runners (class X) stay with Jev in this step: Pi has no login for <model> that works without your environment's keys ...` | `gateList` is on and crew's own test run is on, so crew would start the step with a scrubbed environment (ADR 0040). But `pi auth check` for the step's model, or for Typesafe (Jev), is not ready without variables such as `ANTHROPIC_API_KEY` or `TYPESAFE_API_KEY`. Log in to that provider in Pi (`pi`, then `/login`). Until then the step runs with your environment, and class X commands go to Jev. |
| `gateList applies to Pi steps: this step ran on another engine ...` (the job's details) | The step ran on the Claude Code engine or DurableEngine. Their gate is crew's own decision, which judges a compound command as a whole. | None needed. For part-by-part judgement use the default engine. |
| `crew refuses this step: the installed gate does not report CREW_COMMAND_RULES (crew sent N rows; ...). Update northernaut-pi. N of them are your allowed commands, sent as rows because gateList is on ...` (a failed job) | `gateList` is on, so crew sent your exact allowed commands as allow rows, and the installed gate (older than northernaut-pi c189c06, or not loaded) did not say that it read them. Crew stops a step whose rows are not confirmed. | Update the northernaut-pi package in Pi, or turn `gateList` off in Settings, Rules, then `crew resume <job>`. |
| `crew refuses this step: a line over 5 MB arrived before crew could check the markers` (a failed job) | A sandboxed step's Pi sent a huge line before the first assistant message, so crew could not check the markers first. | `crew resume <job>`. |
| `the sandbox container cannot write the job's folder (...)` | The container started, but a file written in `/work` failed at the job's first step: rootless Docker or podman maps your user to another id, or a Mac's file sharing (#60). The job runs on your machine. | Check the file sharing (VirtioFS, the folder shared) or the user mapping; add the note to #60 on a Mac; or set `"sandbox": "off"`. |
| `the sandbox could not start (...)` | Docker answered, but the container did not start at the job's first step: the image could not be pulled (no network, a proxy), or the job is in a subfolder of a repo. The job runs on your machine. | Fix the cause (`docker pull node:24-bookworm-slim`), or set `"sandbox": "off"`, or give the repo its own `sandbox` image in `.crew.json`. |
| `worker made no new commits in round <n>` | The worker changed nothing. | `crew approve <job>` runs the worker again. Or fix by hand and approve, or reject. |
| `worker left branch ...` | The worker changed the branch. | Return to the job branch, then `crew approve <job>`. |
| `reviewer gave no verdict` | No `Verdict:` line. | `crew log <job> reviewer`, then `crew approve <job>` to review again. |
| `still REQUEST CHANGES after <n> rounds` | The reviews ran out. | `crew approve <job>` sends the last review to the worker. Or fix by hand and approve, so the reviewer reads your change. Or reject. |
| `` `<test command>` still fails after 2 fix rounds `` | The worker did not fix the tests. | `crew approve <job>` gives the worker another go. Or fix by hand and approve. Or reject. |
| `uncommitted changes after the review: ...` | A step left files in the tree, for example test output. | Commit or remove them, then `crew approve <job>`. A local job without a sandbox commits what is left, and the reviewer reads it. |
| `the reviewer asked for changes but listed no [must] item` | Not an error. Crew counted the review as APPROVE. | Read the review, then accept or reject. |
| `reviewer: needs human (Tier 2)` | The reviewer found Tier 2 work. | Read the review. You can still accept the push. |

## Push

| Message | Cause | Fix |
| --- | --- | --- |
| `branch moved since the review (...)` | HEAD is not the reviewed commit. | `crew approve <job>` to review again. |
| `Base branch ... not found on origin` | `--base` names a missing branch. | Choose another branch. The job still waits. |
| `... is this job's own branch; the PR needs another branch to go into` | `--base` is the job branch. | Choose another branch. |
| `--base only applies when approving the push` | The job is not at push approval. | Remove `--base`. |
| ``pushed `crew/<job>` to origin; no PR: origin is not a GitHub host`` | Not an error (#223): origin is a host that is not `github.com` and not one gh is logged in to (`gh auth status`): GitLab, Bitbucket, a self-hosted server, a local path (with spaces or without) or `file://`, so crew pushed the branch and opened no PR. For a GitHub Enterprise host, log gh in to it (`gh auth login --hostname <host>`): crew sees it within a minute, with no restart. The job is `done`. | Merge the branch yourself. |
| `git push ... -> <code>: ...` | Git refused the push. | Read the message after the code (a repo hook or the credentials, for example), fix the cause, then `crew resume <job>`. |
| `remote ... is ..., expected the reviewed ...` | Origin has another commit. | Check the branch on origin. |
| The job stays in `pushing` | The push is slow, or nothing runs it. | Open the run output. If the job shows **Stuck?**, tap Resume. |

## Budget

| Message | Fix |
| --- | --- |
| `cost $... > cap $...` | `crew resume <job> --cost-cap <usd>`, or reject. See [Budget](budget.md). |
| `--cost-cap must be above the $... already spent and at most $50, or "unlimited"` | Choose a value in that range, or `unlimited`. Only the exact lower-case word counts. |
| `an unlimited job cost cap needs crew's spending cap for all jobs: set spendCapUsd ...` | Set **Cap for all jobs together** in Settings (`spendCapUsd`), or give the job a number cap. A running job with no cap stops with this note when someone removes the spending cap. See [Budget](budget.md#no-job-cap-unlimited-396). |
| `jobCostCapUsd unlimited needs spendCapUsd` | A settings save would leave the unlimited default with no spending cap. Set a spending cap first, or a number default. |
| `a CI job is unlimited only with --cost-cap unlimited` | `.crew.json` or the settings say `unlimited`. Pass `--cost-cap unlimited` (or a number) to `crew run --ci`. |
| `--cost-cap only applies to an over-budget job` | Remove the flag. |
| `... is a CI job: whoever runs it sets its budget when it starts` | Start a new CI run with a higher `--cost-cap`. |
| `... went over budget before crew saved where to continue; ...` | Reject the job, and start a new one. |

## Approve and resume

| Message | Fix |
| --- | --- |
| `Job ... is <status>; nothing to approve` | Check the status. Use `crew resume` for `failed`. |
| `No job ...` | Check the id with `crew status`. |
| `crew <command> is for a person, and this runs inside a crew <role> step (<VARIABLE> is set)` | Crew refuses `approve`, `merge`, `run`, `bench` and the other person-only commands where it sees a variable that it sets only for a step: `CREW_ROLE`, `CREW_ALLOWED_COMMANDS`, `CREW_GRANTED_COMMANDS`, `CREW_TIER2_GLOBS`, `CREW_TIER2_EXCLUDE`, `CREW_SANDBOX`, `CREW_SANDBOX_ROOT`, `CREW_JEV_CHANNEL`, `CREW_JEV_TOKEN`, `CREW_GATE_LOG` or `CREW_COMMAND_RULES`. If your own shell has one (for example an exported `CREW_GATE_LOG` or `CREW_COMMAND_RULES` from a test), you are taken for a step. Remove it (`unset CREW_GATE_LOG`; PowerShell: `Remove-Item Env:CREW_GATE_LOG`) and run the command again. A value of yours never reaches a step either: crew drops these variables from every step and sets its own. |
| `Job ... is being run by another crew process (pid ...)` | Another crew process holds the job's lock and touches it every 5 s (without a pid: its lock file is being written). Wait for it, or `crew reject <job>` to stop it. A lock nobody touched for 30 s (a crash) is taken over at once; one that never got written, after 2 s. Known limit: on a network share whose clock is more than 2 s off, that 2 s rule can take over a lock still being written. |
| `nothing to resume` | No job is unfinished. To continue an over-budget job, name it. |

## Board

| Message | Fix |
| --- | --- |
| `another crew board pass is running in this repo (or crashed): if none is, delete ...` | If no pass runs in that repo, delete the file the message names (`~/.crew/board-pass-<folder>-<hash>.lock`). |
| `--max must be 1-4` | Use a value from 1 to 4. |
| `board status not set to ...` | A warning only. Check the project's `Status` field and `gh` access. |
| `could not remove worktree ...` | A warning. Check with `git worktree list`. |

## CI

| Note or message | Fix |
| --- | --- |
| `no test command: ...` | Set `commands.test` in `product-pack.yml`, or a `test` script. |
| `could not reproduce: the reproducer made no changes` | Read the reproducer's log. |
| `could not reproduce: ... passes with the reproduction test` | The test does not show the bug. |
| `the plan lists no test scenarios (\| S1 \| ... \| rows)` | The planner left out the table. |
| `plan touches Tier 2: ...`, `change touches Tier 2: ...` | Expected. A person makes the change. |
| `the fix changed the reproduction test: ...` | See [the guard](ci-mode.md#the-reproduction-test-guard). |
| `scenario tests: ...` | A scenario has no test, or a test is skipped. |
| `... still fails after the fix (exit <n>)` | Read the log of the test run on stderr. |
| `CREW_MODELS needs a valid model name for each of ...` | All four roles, no other key. |
| `refusing hand-off: ...`, `refusing: ...` | `crew publish` found a mismatch. Check that its checkout is at the base commit. |
| `--confirm-pr needs --ci`, `--run-hooks needs --ci` | Add `--ci`, or remove the flag. |
| `--auto-approve is for local jobs` | Remove the flag. A CI job asks for a person only with `--confirm-pr`. |
| `--auto-approve needs the permission gate` | Run with the gate on, or remove the flag. |
| `--model needs <role>=<model>` | Write it as `worker=anthropic/claude-sonnet-5-5:high`. The roles are `planner`, `reproducer`, `worker` and `reviewer`. |
| `<...>/settings.json: ...` | Fix the file, or delete it to go back to the defaults. |
| `--no-issues is for local jobs` | Remove the flag. A CI job files issues only with `--file-issues`. |
| `every check passed; approve to push and open the draft PR` | The job waits at `--confirm-pr`. Run `crew approve <job>`. |
| `git ... commit -q -m ... -> 1: <hook output>` | A repo hook failed on crew's commit (`--run-hooks`), and the job is `failed`. The step's changes stay in the working tree. Fix the cause, then `crew resume <job>`: crew commits again. |

## Issues

| Message | Fix |
| --- | --- |
| `Job ... is <status>; file its issues when it stops` | Wait until the job stops. Crew refuses while another process may save the job. |
| `Issues not filed: <n> issue(s)...` | Fix the cause in the message, then `crew issues <job> --file`. The job stays pushed. |
| `an issues block is not valid JSON` | The step wrote bad JSON. Crew could not use this block. |
| `<title>: where must be file:line` | The step gave no `file:line`. Crew could not use this item. |
| `no issues reported` | The steps found nothing outside the task. |

## Panel

| Message or problem | Fix |
| --- | --- |
| `Token missing or wrong. Open the link printed by crew panel.` | Open the printed link, or paste the token from `~/.crew/panel/token`. |
| `Cannot reach the panel.` | Check that `crew panel` runs and that the phone is on the same private network. |
| `busy: another action is running for ...` | Wait for that run. See Logs, Panel runs. |
| `cross-origin request refused` | Call from the panel's own address. |
| `repo must be an absolute path without ..` | Type the full path. |
| A job shows **Stuck?** | See [Stuck jobs](panel.md#stuck-jobs). |
| A New job option does nothing, or `costCap is only allowed for resume` | The panel runs older server code. Restart `crew panel`. See [After you update crew](panel.md#after-you-update-crew). |
| Settings shows only `spawn EINVAL` and **Try again** (Windows) | Crew before #227 started `pi.cmd` with no shell, which Node refuses. Update crew and restart `crew panel`: Settings then loads, and the model fields take a typed name if Pi lists no models. |
| A red line on Jobs: **N setup checks failed** | Open **System** (the line's button): the failed checks come first, each with its fix. |
| System or the Jobs line: **Cleared jobs list** failed, `archived.json is not a list of job ids: fix or remove it` | `<CREW_HOME>/panel/archived.json` was edited by hand or cut short. Until then no job is hidden. Remove it, or tap **Put all back** (Show archived): only Clear finished uses it. |
| `npm run test:ui` says Playwright is not installed | The browser check skips without it. Install it outside the repo: `npm install --prefix <dir>` the `playwright` package at version 1.63.0 (the one CI uses), `<dir>/node_modules/.bin/playwright install chromium`, then set `NODE_PATH=<dir>/node_modules` (on Windows too). |
| "Running now" shows a step of a failed job | The step stays `running` in the job file after an error. Ignore it, or resume the job. |

## Tests

```
npm test
npm run typecheck
```

All tests and the typecheck must pass before you push. They do not call a model.

`npm run test:ui` loads every panel screen in Chromium (Playwright) against a scratch crew home with fake jobs, at phone and PC size, light and dark, and fails on a console error, an error on screen, sideways scroll, or text cut off in a control, a card or a sheet (#228). It does not see text that an inner box cuts off on purpose (a clamped title). It never shows the panel token, and it reads none of your logins or settings: crew, Pi, gh and Claude Code get scratch folders, and your `CREW_*` variables are dropped. CI runs it as its own job; on your machine it skips when Playwright is not installed.

The Docker sandbox tests (`tests/sandbox.integration.test.ts`) pass on Linux and on macOS (checked on macOS 27.2.1, arm64, OrbStack (Docker Engine 29.8.2), not on Docker Desktop). Since #186 a local job uses the sandbox whenever Docker runs. Where the container cannot write the job's folder ("Permission denied" under `/work`; rootless Docker, podman, or a file sharing that shows your folder with another owner), the write probe at the job's first step sends the job to your machine with a note (review I3); add that note to #60, or set `"sandbox": "off"` in crew's `settings.json` to hide it. The #60 failure was a test bug (the temp folder was mounted through the `/var` link) and the worktree case, where crew now resolves the shared git folder as it resolves the job folder. A failure shows the container's user and its mounts: add that to #60.
