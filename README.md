# crew

**An agent team for your repo that asks before it acts.** crew runs a **planner -> worker -> reviewer** job on [Pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent), the coding agent. A person approves the plan and the push. A permission gate checks every tool call. Every step is saved to a logbook, so a job survives a crash or a restart and continues where it stopped.

> **Status: alpha.** crew is used every day by its maintainers, but the commands, the settings and the job file can still change between minor versions. Read [SECURITY.md](SECURITY.md) before you let it run unattended.

crew is not part of the upstream Pi project. It uses Pi as its engine, and it uses [northernaut-pi](https://github.com/Northernaut-AI/northernaut-pi) for the permission gate, the skills and the prompts.

## Why crew

| You want | crew gives you |
| --- | --- |
| An agent that does not push or merge behind your back | Stops for a person after the plan and before every push. Tier 2 files (CI, `package.json`, `.env*`, auth) always need a person. |
| Guard rails that a prompt cannot talk around | The northernaut-pi permission gate checks every command and file path. A step cannot read crew's own state or the panel token, and the gate refuses known credential reads. |
| A second opinion on every change | A reviewer on a different model reads the diff and reruns the tests, up to 3 rounds. |
| Jobs that survive a crash | Each step is saved. `crew resume` continues from the last step. |
| A view from your phone | `crew panel` is a local web panel: jobs, approvals, the GitHub board and the settings. |
| A cost limit | A cap per job ($5 by default) and an optional cap for all jobs. |

## Requirements

- Node.js 24 (`.node-version`; minimum 22.19; the suite also passes on Node 26.0.0 and 26.13.0 on Linux)
- Pi 1.5.2 (tested; `~1.5.0`): `npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.5.2`
- The northernaut-pi package installed in Pi, ab2a368 or later (its gate reads `CREW_GRANTED_COMMANDS` and `CREW_TIER2_GLOBS`); c07c3f6 or later for `tier2Exclude` (`CREW_TIER2_EXCLUDE`)
- `git` and the GitHub CLI `gh`, logged in (`gh auth login`)
- Model logins in Pi (`pi`, then `/login`): Anthropic for the planner and the worker, OpenAI for the default reviewer. You can change every model (see [Tweak per project](#tweak-per-project)).
- Optional: a Typesafe key for Jev, the classifier that the gate asks about commands it does not know; Docker for the sandbox; Arc in `~/.pi/agent/mcp.json` for UI work
- On Windows: Git Bash

## Quick start

    # 1. Pi and the permission gate
    npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.5.2
    pi install git:github.com/Northernaut-AI/northernaut-pi
    pi                                    # then /login for each model provider

    # 2. crew
    git clone https://github.com/Northernaut-AI/crew.git
    cd crew && sh scripts/setup.sh        # hooks, dev dependencies, tests
    alias crew='node "/path/to/crew/src/cli.ts"'   # put this in ~/.bashrc

    # 3. Your first job, in any git repo with a GitHub remote
    cd /path/to/your-repo
    crew run "Add a Quick start section to README.md"

The job plans and then waits for you:

    crew log <job> planner                              # read the plan
    crew approve <job>                                  # worker + reviewer (up to 3 rounds)
    crew log <job> reviewer                             # read the verdict
    crew approve <job> [--base <branch>]                # push + open PR (into main without --base)
    crew status | crew resume [<job>] | crew reject <job> "reason"

Or open the panel with `crew panel` and do the same in the browser.

**Handbook:** [docs/handbook/](docs/handbook/README.md) has every command, flag, setting and function, and the cost cap. Start with [Getting started](docs/handbook/getting-started.md). The panel shows the same chapters at `/docs`.

## Use

`crew stats [--json]` shows step time (p50, p95; nearest-rank) and cost per role over all jobs. Steps still running are counted but left out of the times.

Jobs live in `~/.crew/jobs/<job>.json`. Merge the PR on GitHub after CI (protected `main`), or from the panel's Board with **Accept** (`crew merge`).
## How it works

| Step | Model (default) | Tools |
| --- | --- | --- |
| planner | `anthropic/claude-opus-5-5` | read-only |
| worker | `anthropic/claude-sonnet-5-5` | read, bash, edit, write (branch `crew/<job>`, never pushes) |
| reviewer | `openai/gpt-6-sol` | read-only + bash to rerun tests |

- Planner, worker and reviewer can also call **Arc's 5 read-only MCP tools** (search, component docs, list, rule files, install-command text; names in `ARC_TOOLS`, `src/config.ts`). They are listed by exact name, so no other MCP server or tool reaches a crew step; a role without them (the coach, or one narrowed in `.crew.json`) runs with `--no-mcp`. Needs `arc` in `~/.pi/agent/mcp.json` and `pi mcp login arc`.
- Stops for a human: after the plan, before any push, on `NEEDS HUMAN` (Tier 2), after 3 reviews, if the worker changed nothing, if the tests still fail after 2 fix rounds, or over the cost cap ($5 per job).
- A step cut off by a crash continues in its own saved Pi session (`crew resume`).

## Learn from finished jobs: crew improve

    crew improve <job> [--base <commit>]    # --base only for jobs recorded before crew 0.2

A read-only coach proposes up to 3 small edits to the shared skills and up to 5 objective checks
(from the job's must-fix items). Each edit is tested where it acts, 3 runs per arm, against its own
baseline: worker-skill edits rerun the worker, planner edits rerun the planner, reviewer edits are
scored on catching the job's known-bad commit without flagging its known-good one. Every run is graded
by the checks first and then by one fixed judge (unchanged skills). An edit wins only if clearly better
and never clearly worse, and it must not make up to 2 other past jobs worse. Winners land on a local
branch in northernaut-pi (improve/<run>); nothing is pushed. Cost cap $5; trial steps stop after 10 min.
Checks never execute repository code (file tests, grep, read-only git, sh -n only). Trials stay in
~/.crew/trials for inspection; runs are saved in ~/.crew/improve.

## Sandbox (local jobs)

On by default for local jobs when Docker runs (#186). With Docker up, a `crew run`, `crew board` or fix job whose
repo has no `sandbox` in `.crew.json` runs its bash in the default sandbox: image `node:24-bookworm-slim`, no network.
A repo picks its own image and network in `.crew.json`:

    { "sandbox": { "image": "node:24-bookworm-slim", "network": "none" } }

- `image`: any image with `bash` and your project's tools (letters, digits and `. _ - / :`). `network`: `"none"`
  (default) or `"bridge"` (needed if commands must download packages).
- Your choice for this machine is `"sandbox"` in crew's own `settings.json` (`~/.crew/settings.json`), set by hand
  (the panel cannot change it): not set, the default above; `"off"`, no default sandbox (a repo's `.crew.json`
  `sandbox` still turns it on there); `"on"`, every local job needs the sandbox, as with a `.crew.json` `sandbox`.
- Docker missing or stopped, with nothing set: the job runs without the sandbox, as before, and its first stop says
  why ("Docker is not running, so this job runs without the sandbox. Start Docker Desktop, or set "sandbox": "off"
  in crew's settings.json to hide this note"; "not installed" says to install Docker). The same for a job on the
  Claude Code or durable engine, on the `crew-plain` profile, in a subfolder of a repo, when crew cannot see Pi's
  `sandbox-bash` (below), when the container cannot start at the job's first step (for example, the image cannot be
  pulled; crew prints a line while Docker pulls it), or when the container cannot write the job's folder (crew writes
  and removes one file in `/work` at the decision: rootless Docker or podman, or a Mac's file sharing, #60). Crew
  decides once, at the job's first step: a job never moves in or out of the sandbox after that, also when `.crew.json`
  gets or changes a `sandbox` later. The panel's System tab has a **Sandbox** row, and a job's details say whether
  it ran in the sandbox.
- **Upgrading:** with Docker up, your local jobs now run in a container. That changes what they do: crew commits
  each worker round (the worker cannot commit there), a checkout with submodules or vendored repos always stops
  for you, commands have no network (`npm install` fails in a step), and for `crew run` jobs the allowed list of
  `product-pack.yml` commands applies (#69). `crew board` and fix jobs also run in the container, but get the
  allowed list (and the repo's scripts) only when the repo's `.crew.json` sets the `sandbox` (a board job), or your
  settings say `"on"` (a fix job, whose `.crew.json` comes from the PR's author; its container always has the
  default image and no network): they act on other people's issue text and code. A `.crew.json` sandbox with no proof that Pi loads `sandbox-bash` (a `CREW_PI` of your own, for
  example) now refuses every step at once, before Docker starts anything; settings `"off"` does not change that:
  remove `sandbox` from `.crew.json`, or install `sandbox-bash`. Jobs that were running keep running as before. To
  keep the old way for the default sandbox, set `"sandbox": "off"` in crew's `settings.json`.
- **Allow for this repo** given in a job that ran in the sandbox is kept as given in the sandbox: a later job runs
  it with no Jev check only when that job runs in a sandbox with no network too; on the host, or with
  `network: "bridge"`, the command goes through the gate's checks, and the judge does not see it as an earlier
  answer. Answers kept before keep their meaning.
- **Windows:** install Docker Desktop with the WSL 2 backend (Settings, General, "Use the WSL 2 based engine"),
  start it, and check that `docker info` works in the terminal you start crew from. Your checkout can stay on the
  Windows drive.
- **macOS:** install Docker Desktop, start it, and check `docker info`. Keep your checkouts under a folder Docker
  Desktop shares (`/Users` is shared by default; Settings, Resources, File sharing). Use VirtioFS file sharing
  (Settings, General). The two sandbox integration tests pass on a Mac (checked on macOS 27.2.1, arm64, OrbStack (Docker Engine 29.8.2), #60; Docker Desktop with VirtioFS was not checked).
  Where the container cannot write the folder (another file sharing, rootless Docker, podman), the write probe at a job's first step sends the
  job to the host with a note; add what the note says to #60, or set `"sandbox": "off"` to hide it.
- Needs Docker (Docker Desktop on Windows) and northernaut-pi's `sandbox-bash` extension installed in Pi. Without
  that extension Pi ignores `CREW_SANDBOX` and bash runs on the host, with the allowed list. So crew reads what Pi
  will load (as for its proof of the gate) and needs `extensions/sandbox-bash.ts` there too: not `crew-plain`, not
  a `CREW_PI` of your own, and no filter in Pi's settings or in the checkout's `.pi/settings.json` that drops it.
  Without that, a step with a sandbox does not start (every step, explicit or default: a `.pi/settings.json` that a
  step writes stops the next one), and the default sandbox steps aside with a note. The allowed list follows only a
  step that runs in a started container with that proof. A step with a sandbox runs Pi with `--no-approve`: Pi
  loads none of the checkout's own `.pi` settings, extensions, skills, prompts or `mcp.json`, which a command in the
  container can write (crew needs none of them: the gate, `sandbox-bash`, Arc and the role skills come from your Pi
  folder and northernaut-pi). Pi itself still runs on your machine. Limit: the proof is static; another package in
  your Pi settings that registers its own `bash` after `sandbox-bash` is past it.
- `crew bench` replays each job with its own decision: in a container with the image and network it ran with, or on
  the host when it ran there. A job that ran in the sandbox and cannot replay in one now is "not comparable: no
  sandbox" and is left out of the totals. `crew improve` trials use a `.crew.json` sandbox (or settings `"on"`)
  only, not the default one.
- For `crew run`, `crew board` and `crew improve` trials, crew starts one container per job (`crew-<job>`, one per
  trial worktree for improve) before a step: the job's checkout (or worktree) mounted at `/work`, no network,
  all capabilities dropped, `no-new-privileges`, and on Linux or macOS your own user id. Each step gets
  `CREW_SANDBOX` (container) and `CREW_SANDBOX_ROOT` (the host folder; links resolved on Linux and macOS, the path as
  given on Windows), and `sandbox-bash` runs Pi's `bash` tool in the container with `docker exec`.
- `.git` is read-only in the container, so a command cannot plant a git hook or config (`core.hooksPath`,
  `core.fsmonitor`) that your next `git` command on the host would run. In a worktree (`crew board`, improve trials)
  the repo's shared git folder is mounted read-only at `/repo.git`. `git status`, `log` and `diff` still work there.
- A sandbox job must run in the repository's top folder (the one with `.git`). A job in a subfolder, such as a
  monorepo package with its own `.crew.json`, fails before any step: the container could otherwise create its own
  `.git` there for host git to run.
- So the worker does not commit in sandbox mode: crew commits what each worker round leaves, on the host, with repo
  hooks off (`fix: worker round <N> (crew)`), as `--ci` does. A round that changed nothing stops the job
  (`worker made no new commits`). A round that left a git repository inside the checkout (any `.git` below the top
  level, in any spelling Windows or macOS opens as `.git`, such as `.GIT`) is not committed and stops as
  `needs_human`: that repo's own config could run a command on the host. So a checkout with submodules or vendored
  repos (a nested `.git`) always stops for you in sandbox mode.
- The scan is best effort: it runs while the container is still alive, so a background command could race it. The
  real defence for crew is that all of its own git calls, and `gh`'s, run with `core.fsmonitor=false`; the warning
  below stands for your own git.
- With a `.crew.json` `sandbox` or settings `"on"`, Docker missing or stopped fails the job before any step
  (`sandbox is configured but Docker is not available`); it never runs unsandboxed. `crew resume` once Docker is up. The job keeps the sandbox settings it started with:
  a worker that edits `.crew.json` cannot turn the sandbox off or give a later container a network or image.
- A leftover container from a crash is reused if it is running and replaced if it is stopped.
- The container is removed every time the job stops, also while it waits for your approval (a background command a
  step started must not change the checkout you review), and a new one starts with the next step. Removing it also
  stops a command a timed-out step left running. Improve gives every trial step a fresh container, so the judge
  never runs where the worker ran.
- With `--user` (Linux and macOS), rootless Docker or podman can map your id to another one, so the mounted folder is
  not writable in the container: commands fail, nothing runs on the host.
- `crew run --ci` ignores `sandbox`: a CI runner is expected to run the whole job in its own sandbox.

What it does not cover (other guards: the permission gate on Tier 2 paths, paths outside the project, destructive
and outbound commands; MCP limited to Arc's read-only tools; worktrees and a real-repo fingerprint for improve
trials; improve checks never execute repository code):
- Pi, your logins and the `read`, `edit` and `write` tools run on the host. The gate limits them to the project, but
  `.git` is inside the project: the read-only mount does not stop these tools from writing it.
- Hook scripts tracked in the working tree (for example `.githooks/` or husky's `.husky/`) are writable. If your
  git config points at them, an edited hook runs on the host at your next commit or push. Such edits show in the
  diff you review before you approve the push.
- A command in the container can create a git repo below the checkout. Crew refuses to commit one, but until you
  remove it your own `git status` or an IDE's git integration may scan it and run its `core.fsmonitor` on the host.
  Do not open a sandbox checkout you have not reviewed in an IDE with git integration on.
- In a worktree the whole main repo's git folder is readable in the container: its `.git/config` may hold a remote
  URL with a token, and every branch's commits are there. That matters with `network: "bridge"`.
- Without `sandbox`, every step runs on your machine: a test or script the worker runs can write anywhere or use the
  network. Then only run crew on code you trust, and not unattended on untrusted input.

## Work a GitHub board: crew board

    crew board --repo ~/dev/<repo> --dry-run    # what would start now
    crew board --repo ~/dev/<repo> [--max 2]    # start it; run again whenever a job finishes or a PR merges

Each pass reads the repo's open issues and their GitHub "blocked by" links, and starts a normal crew job
(plan, your approval, work, review, your approval, PR) for every issue that is ready:
- **Ready:** every blocker is closed and no job has the issue yet. Order: label `priority:high` first,
  then milestone (lowest number first), then issue number.
- **Parallel or serial:** an issue not labelled `risk:tier2` may run beside other jobs, up to `--max`
  (1-4, default 2). A `risk:tier2` issue runs alone, and it waits at the front of the queue rather than
  let later issues jump ahead.
- **Own worktree per job** in `~/.crew/worktrees/`, from `origin/main`: your checkout is never touched.
  `.crew.json` `worktreeCopy` lists git-ignored files to copy in (e.g. `.env.test`) and `worktreeSetup` a
  command to run there (e.g. `["bun", "install", "--frozen-lockfile"]`). Its worktree is removed on a later
  pass once the job is done or cancelled.
- The PR says `Closes #<issue>`; the card moves to "In Progress" on start and to "Done" when the PR merges
  (GitHub's default project workflow).
- A slot is held until the job's PR is open or the job is cancelled. Cancelling frees the issue. If you
  close a PR without merging, run `crew reject <job>` so the issue can be picked again.
- `worktreeCopy` files must be git-ignored and untracked, so local edits can never reach a commit.
  Worktrees of done and cancelled jobs are removed on the next pass.

Limit: all worktrees share one local database. Parallel-safe jobs (when `--max` is above 1) are told from
the start not to reset the database or run the full DB suite; serial (Tier 2) issues, which include every
migration, never overlap. One board pass runs at a time in each repo (`~/.crew/board-pass-<folder>-<hash>.lock`); passes in other repos run beside it. A worktree whose setup fails
is removed and the job cancelled, which frees the issue.

## CI mode: crew run --ci

    crew run --ci --issue <owner/repo#N> [--repo <path>] [--result result.json]   # GH_TOKEN from the environment
    crew run --ci "<task>" [--repo <path>] [--result result.json]
    # either form also takes --cost-cap <usd or unlimited>; see "Operator settings"

Headless, for an ephemeral CI VM. Nobody approves anything; the job runs to an outcome:
- Reads, once and before any step: the test command (`product-pack.yml` `commands.test`, else package.json's
  `test` script through the lockfile's package manager), the cost cap (`budgets.per_ticket_usd`, at most $50,
  else `.crew.json`/default) and the Tier 2 globs (`risk-map.yml`; the gate's defaults without one).
- **planner** (plan accepted automatically) -> **reproducer** (reproducer skill: adds a failing test)
  -> crew runs the test command itself and requires it to **fail** -> worker/reviewer loop -> crew runs it again
  and requires it to **pass**. The model's word is never the pass/fail signal. The fix may not edit the reproduction
  test, and nothing may be left uncommitted.
- Agents do not commit in CI: headless, the permission gate blocks `git add`/`git commit` (they need Jev, which
  the sandbox cannot reach), and the prompts tell them not to try. Crew commits instead, after the reproducer
  (`test: reproduce the reported bug (crew)`) and after each worker round
  (`fix: make the reproduction test pass (crew round N)`): `git add -A` (`.gitignore` honoured), then
  `git commit` without a shell, as `Northernaut fix team <fix-team@users.noreply.github.com>`, with
  `core.hooksPath` set to an empty temp folder so no repo hook runs. No changes: `needs_human` ("the reproducer
  made no changes") or the worker's "made no new commits" stop. Every check above runs on crew's commits.
- At the end of every CI job crew prints one line per step to stderr (the run log, which outlives the artifacts):
  `crew ci step: <role> round <N> <status> $<cost> tools <calls>  blocked: <cmd> | ...`. The blocked commands are
  the shell commands the permission gate refused (one line each, at most 120 chars, at most 20 per step, tokens
  redacted). No model text, file contents, diffs or issue text.
- Tier 2 in the plan or in the change made (or a NEEDS HUMAN review): no code is pushed; outcome `proposal`.
- Otherwise `git push origin <sha>:crew/<job>` (the checkout's credentials) and
  `gh pr create --draft` against the branch that was checked out. The PR body has an `## Evidence pack` section
  reserved for later.
- Exit code: 0 draft PR opened, 2 `needs_human` or `proposal`, 3 `over_budget`, 1 failed. `--result` writes
  `{status, prUrl?, branch?, proposal?, reason?, costUsd, costCap?, tests: {before, after}, steps}` (tokens redacted).
  `costUsd` can pass `costCap` when the last review crosses it: the run still pushes and exits 0.
- Pi steps get `CREW_ALLOWED_COMMANDS`: a JSON array of the product's own commands (`product-pack.yml`
  `commands.*` that are not templates like `<npm ci>` or `... {ticket}`, plus the test command), read at the start.
  The permission gate (northernaut-pi) allows those, alone or with plain extra arguments, without a human or Jev.
- Pi steps do not get `GH_TOKEN`/`GITHUB_TOKEN`; the test command runs without variables that look like secrets.
  Neither is a security boundary: see "Sandbox (local jobs)" above.
- `--confirm-pr`: every check runs, then the job waits at `awaiting_push_approval`; `crew approve <job>` pushes with
  plain git push and opens the draft PR. Off in the CLI, so unattended runners keep working; on by default in the panel.
- `--run-hooks`: crew's commits run the repo's hooks. Off by default: a hook is repo code a step can edit, and it runs
  outside the permission gate. Variables that look like secrets are removed, but a hook can still use a `gh` login and
  the checkout's git credentials: the same exposure as the test command.
- `--file-issues`: after the push, crew files what the steps reported. Off by default: this is model text that can come
  from an outside report, and it goes to the repo with the operator's token. It files nothing on the `--handoff` path.

### Operator settings: when you run crew for someone else's repo

The repo's `.crew.json` and `product-pack.yml` are the customer's. When you pay for the run, set these instead:
- `CREW_MODELS` (environment): JSON `{"planner": "...", "reproducer": "...", "worker": "...", "reviewer": "..."}`,
  all four, each a model name of letters, digits and `. _ - / :`, nothing else. The repo's `.crew.json` `models` are
  then ignored. The repo may also not raise `maxReviewRounds` above the default (3); it may lower it.
  A malformed `CREW_MODELS` fails the job (result `failed`) before any step. Not set: models as before.
- `--cost-cap <usd or unlimited>`: a number above 0 and at most 50, or `unlimited` (#396). The job's cap is the lowest of it, `budgets.per_ticket_usd`
  and `.crew.json` `costCapUsd` (each only if set), so the repo can lower your budget but never raise it.
  Without the flag: as before. The cap is checked before each step, so the last step can go over it.
- What else the repo controls in CI: `tools` (can only narrow crew's fixed allowlist), `branchPrefix` (`--handoff`
  needs `crew/`, so another prefix fails the job at hand-off, after the steps ran), and the product's commands and
  test command, which run inside the CI job. `worktreeCopy` and `worktreeSetup` are only used by `crew board`.

### Hand-off: an agent job with no GitHub token

    # agent job: no token, network locked; the issue comes from a file an earlier step wrote
    crew run --ci --task-file issue.json --handoff out/ [--repo <path>] [--result result.json]
    # publish job: has the token, runs no repo or agent code
    crew publish --handoff out/ --repo <path> [--result result.json]

- `--task-file`: `gh issue view N --json number,title,body` plus `"repo": "owner/repo"`; same task wording as
  `--issue`, and the PR closes `owner/repo#N`.
- `--handoff <dir>`: where crew would push and open the PR, it writes `<dir>/fix.bundle` (`git bundle` of
  `crew/<job>`, base..branch, applies on the base commit) and `<dir>/handoff.json`
  `{jobId, branch, base, baseSha, headSha, title, body, closes}` (`body` is the full draft-PR body). No push, no
  `gh`, no network. Result status `ready` with `branch`, exit 0; every other outcome as above.
- `crew publish` treats the hand-off as untrusted (the agent job ran agent and repo code). It refuses unless the
  branch is `crew/<job>`, both commits are 40-hex, `base` and `baseSha` are this checkout's branch and HEAD,
  `git bundle verify` passes, the bundle holds only that branch at `headSha`, and `headSha` descends from `baseSha`.
  Then plain `git push origin <headSha>:refs/heads/<branch>` and `gh pr create --draft --base <base>`.
  `--result` is read and rewritten: `pr_opened` + `prUrl`, keeping `costUsd`, `costCap`, `tests` and `steps` from the agent
  job. Exit 0, or 1 with a `failed` result and a redacted reason.
- Hand-off needs the default `branchPrefix` (`crew/`). The base branch is saved on the job (`prBase`), so a resumed
  hand-off writes the same base (a job saved before crew kept `prBase` still cannot resume).
- Without `--handoff`, `--ci` pushes and opens the PR itself, as before.

## Issues a job finds

A step that finds a bug or idea outside its task does not fix it and does not run `gh issue create`: the permission
gate blocks that in crew steps. It writes a `crew-issues` block in its output, and crew's own process files it.

- **When:** for a local job, at each stop once a worker step ran, except when you reject it; a board or fix job files only after its push, or when you ask: `crew issues <job> --file`, or **File issues (N)** on the job page, at
  any status but a running one. So a rejected or failed job can still file what it found. `--no-issues` leaves only
  the request. A CI job files after the push only with `--file-issues`. A hand-off job has no token, so it files only
  on request; in the hosted hand-off flow nobody asks, so its findings are never filed.
- **What crew does:** it refuses an item with no file:line, impact or fix; removes secrets and emails it can recognize;
  looks for an issue, open or closed, with the same title; files in origin's repo with the label `bug` or `enhancement`. The job summary
  lists the numbers. At most 10 go in one pass, because this text is model output and can come from an outside report.
- **Limits:** the secret and email removal is patterns only, and only an exact title counts as a duplicate. A filing
  failure never fails a pushed job: the note says what failed, and asking again retries what is left. A zero-width
  space follows each `@` in model text, also in code such as `@types/node`, so text copied from a PR or issue can break.

## Control panel: crew panel

```
crew panel                      # http://127.0.0.1:4317, this machine only
crew panel --host 100.x.y.z     # reachable from your phone (a LAN address also needs --insecure-http)
```

A web page built for a phone (installable: "Add to Home Screen"). Tabs: **Jobs** (start, approve, reject,
resume, steps, cost, PR link), **Board** (dry run, start), **Logs** (all, or by job, agent, repo, text),
**Improve**, **Settings** (models and reasoning for each role, for all folders or one folder; **Run without approval**;
**File issues automatically**; **When a plan touches Tier 2**: Ask me, Proposal only or Skip on Auto-pick, the `tier2` setting; **Files that need a person**:
the Tier 2 paths, one row each, checked as you type), **System** (read-only: Pi, the northernaut-pi package and its gate version, MCP/Arc, gh, Claude Code with `CREW_ENGINE=claude`,
where Jev gets its key (`TYPESAFE_API_KEY`, or Pi's login by `pi auth check`; crew never reads Pi's `auth.json`), Pi's logins for the providers of your models (the same check, names only), worktrees, board lock, Pi sessions, skills, `improve/*` branches).

- **Phone setup:** run `crew panel --host <your Tailscale IP>`, open the printed link once on the phone
  (the token is in the `#` part of the link and is not sent to the server). It is kept on the phone.
  The token file is `~/.crew/panel/token` (mode 0600); `crew panel --new-token` makes a new one.
- **Safe by default:** it listens on `127.0.0.1`. The panel speaks plain http, so `--host` takes a Tailscale address
  with no other flag, and any other address needs `--insecure-http`. It refuses `0.0.0.0` and `::`. Every API call
  needs the token; changes (POST) also need the same origin.
- **New job:** the form has CI mode, a GitHub issue in place of the text, **Ask me before the PR**, **Run repo hooks**,
  **File issues automatically**, **Cost cap**, and **Skip permissions** with `--allow-plain`. Each one is the CLI flag of the same name. **File issues automatically** is on
  for a local job and off in CI mode, and it sends `--no-issues` or `--file-issues` to match. The form also has
  **Run without approval** and **Models for this job**. The Settings tab holds the defaults.
  With the gate off or hooks on, agents and hooks can use your full GitHub login. With `--host`, anyone on that
  network who has the panel token can start such a job.
- **crew vs crew-plain:** each job keeps the profile it started with. `crew` uses your `CREW_PI`, or `pi`,
  with the permission gate if Pi loads the northernaut-pi package. `crew-plain` uses `pi --no-extensions` (**no gate**,
  marked in red; also no MCP tools, and refused on a repo with a sandbox). It is off unless you pass `--allow-plain`, which needs a listen address on this machine (an ssh tunnel
  can still reach it, with the token), and never for the board or a GitHub issue. `CREW_ENGINE=durable` does not read
  `CREW_PI`, so `crew-plain` does not turn off its gate.
- **It runs the CLI:** every button starts `node src/cli.ts <command>` as its own process (no shell, fixed
  list of commands, checked job ids). Jobs keep running if the panel stops. Output is saved in
  `~/.crew/panel/runs/` with secrets hidden.
- **Accept and create PR:** a job waiting for push approval shows a list of the branches on origin (`main`
  first). Choose one and tap **Accept and create PR**. The push output stays
  available from the job page while the push runs. The same command is shown to copy, for use in a terminal.
  If the list cannot be read or is empty, the button stays and uses `main` (or the branch saved on the job). Crew
  checks that branch on origin first and stops without pushing if it is missing.
- **Over budget:** Resume asks for a higher cap (at most $50) and the job continues from where it stopped. The
  same is `crew resume <job> --cost-cap <usd>`. Editing `costCapUsd` in `.crew.json` changes only new jobs. CI jobs
  and jobs that went over budget before this option existed cannot be continued. A push is never stopped by the
  cap, because it costs no model money.
- **Stuck jobs:** a job in a running status with no live panel run and no crew process holding its lock shows
  **Stuck?** with Resume and Reject. A job a terminal runs shows as running, with Reject, which asks that process to
  stop the job first; crew refuses a second copy. A job that stopped before its first step (a dirty checkout, for example) offers only Reject,
  because a resume would plan on whatever branch is checked out.
- **PR into another branch:** a job branch always starts from `main`, so a PR into another branch can also
  show commits crew did not review, or conflicts. The panel warns you before it starts.
- **New job options:**
  - **Run in CI mode** starts `crew run --ci`: no plan approval, and a push approval only with **Ask me before the
    PR**, which is on by default. It switches branch in your own
    checkout (no uncommitted changes allowed), pushes with plain `git push` and opens a
    draft PR. It does not add `--handoff` or `--result`.
  - **Skip permissions (no gate)** starts the job on the `crew-plain` profile. The job keeps it, so it covers every
    step. The box shows only with `--allow-plain`.
  Under each box, the dialog says what happens when the box is off and when it is on. The dialog shows a red
  warning when CI mode, hooks or Skip permissions is on.
- **Who can push and merge:** anyone with the panel token can start a push and merge a PR that can merge. Keep the token private.
- **Not yet:** a lock per job (the panel refuses a second action on the same job it started, but a CLI
  run at the same moment is not detected) and live output of a running step (the panel shows a step when it ends).

## Tweak per project

Optional `.crew.json` in the project root, same keys as `src/config.ts` (`models`, `tools`,
`maxReviewRounds`, `costCapUsd`, `branchPrefix`, `worktreeCopy`, `worktreeSetup`). Guards: the planner stays read-only,
and role tools can only narrow crew's allowlist. In CI, `CREW_MODELS` and `--cost-cap` override it (see "Operator settings"). The project's `AGENTS.md`, `risk-map.yml` and
`product-pack.yml` are read by the agents at run time.

## Engine

`src/types.ts` defines `Engine` (`runStep`). `CREW_ENGINE` picks it: unset or `pi` runs
`PiEngine` (`pi --mode json --session-id ...`), the default. `CREW_ENGINE=claude` runs the steps whose
model is `anthropic/*` on Claude Code (`claude -p`) and every other model on Pi (see below).
`CREW_ENGINE=durable` runs the experimental `DurableEngine` on Pi Durable 1.5.2. The Pi Durable packages are pinned and loaded only
when you choose it, so a checkout without `npm install` still runs. See
`docs/adr/0001-pi-as-engine.md` and `docs/adr/0003-durable-engine.md`.

### Claude Code for Anthropic steps

```sh
CLAUDE_CONFIG_DIR=~/.crew/claude claude   # once, then /login: crew's own config folder, not ~/.claude
CREW_ENGINE=claude crew run "add a health check" --repo ~/dev/app
```

Local jobs only, on the `crew` profile: crew refuses it with `--ci`, `crew-plain`, a `sandbox` and
`crew improve`. Each Claude Code step gets only its role's tools, no MCP, none of your settings, and
crew's permission gate as a hook that blocks the call when it fails, run from a copy crew takes at the
step's start; crew kills a step at the first tool that ran without the hook's answer. The gate asks Jev through a broker in crew's
process, so the key never enters the step (ADR 0022); with no Jev key, steps park more. See
[Claude Code engine](docs/handbook/configuration.md#claude-code-engine) and
`docs/adr/0021-claude-code-engine.md`. Measure a real step's cost before you use it for real jobs:
Claude Code's own setup is large.

### Trying DurableEngine

```sh
npm ci                                # installs the two pinned packages
export ANTHROPIC_API_KEY=... OPENAI_API_KEY=...
CREW_ENGINE=durable crew run "add a health check" --repo ~/dev/app
CREW_ENGINE=durable crew approve <job>
```

A job saves the engine it started on (`engine` in the job file, #194), so `crew approve` and `crew resume` run it there, whatever
`CREW_ENGINE` says then; a job saved before that follows `CREW_ENGINE`. `CREW_PI_REPO` points at your northernaut-pi
checkout (default `~/dev/northernaut-pi`, ab2a368 or later): the engine loads the permission gate rules from
`extensions/lib/gate-rules.ts` and lists the skills in `skills/`.

How it works: each job has one SQLite file, `~/.crew/durable/<job>.sqlite` (Pi Durable has no
cross-process locking, so parallel `crew board` jobs never share one), and each step has its own
conversation in it. Every tool call is saved before it runs. `crew resume` continues a step that was
cut off; a tool call it cut off is not run again: the model is told it was interrupted. The permission
gate runs before every tool call, with the same rules and order as northernaut-pi's, and the system
prompt holds the repo's `AGENTS.md` and the skills list. Cost comes from Pi Durable's usage totals.

Limits:
- Local jobs only: `--ci` refuses it.
- Jev in crew's process (ADR 0022): a command the gate would ask Jev about runs when Jev rates it safe, and
  is blocked with no Jev key or no answer. Crew still commits each worker round itself (`fix: worker round <N> (crew)`, no repo hooks), as in CI
  and the sandbox; the worker is told not to commit.
- Tools: `read`, `write`, `edit` and `bash` only. No `grep`, `find`, `ls` and no Arc MCP tools.
- No Docker sandbox: a step with `.crew.json` `sandbox` fails (`DurableEngine does not support the sandbox yet`).
- API keys from the environment only (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, ...); no Pi logins,
  no Pi settings, extensions or router.

## Upstream watch

Every morning `.github/workflows/upstream-watch.yml` checks npm for a newer `pi-coding-agent`, `pi-durable` or `pi-ai` than we pin, runs crew's tests on it, and opens one issue saying whether it breaks us and which CHANGELOG entries touch our code. It never changes a pin. See `docs/upstream-watch.md`.

## Releasing

1. Set the new version in `package.json` and change the `## [Unreleased]` heading in `CHANGELOG.md` to `## [x.y.z] - YYYY-MM-DD`.
2. Merge that to `main`.
3. Tag the merge commit `vx.y.z` and push the tag (`git push origin vx.y.z`).

The Release workflow (`.github/workflows/release.yml`) fails unless the tag equals `v` plus the `package.json` version. It then runs `npm test` with Pi 1.5.2 installed (same as CI) and creates a GitHub release from the CHANGELOG section. A missing, empty or undated section stops the release.

To roll back, reinstall the previous tag: `git checkout vX.Y.Z`. A tool that checks crew out by ref can point at that tag.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it has the tests to run, the tiers that decide who approves a change, and the sign-off we ask for. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Do not open a public issue for a vulnerability. Report it privately as [SECURITY.md](SECURITY.md) explains. SECURITY.md also describes what the gate, the approvals and the sandbox do and do not protect.

## Licence

Copyright 2026 Northernaut-AI and the crew contributors. Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE).
