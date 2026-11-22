# Getting started

## Requirements

| Tool | Version | Used for | Check |
| --- | --- | --- | --- |
| Node.js | 24 (`.node-version`), minimum 22.19 (the suite also passes on 26.0.0 and 26.13.0 on Linux) | Runs crew. Node runs the `.ts` files directly. | `node --version` |
| Git | 2.38 or later (`git merge-tree --write-tree`) | Branches, worktrees, pushes, merging the base branch in | `git --version` |
| Pi | 1.5 or later | Runs each step | `pi --version` |
| northernaut-pi | Pi package | The permission gate, the skills and the prompts | `pi list` |
| GitHub CLI | any recent | Opens PRs, reads issues | `gh auth status` |

Crew has two npm dependencies, for the experimental durable engine. The default engine does not use them, so crew runs without them. Some tests need them and the dev dependencies, so the setup script installs them.

## Install

1. Clone the repository.
2. Run the setup script. It sets the Git hooks folder, installs the dev dependencies (`npm ci --include=dev --ignore-scripts`) and runs the tests.

```
sh scripts/setup.sh
```

3. Add an alias to your shell profile. Change the path to your clone.

```
alias crew='node /path/to/crew/src/cli.ts'
```

4. Log in to your model providers. Run `pi`, then type `/login`.
5. Log in to GitHub.

```
gh auth login
```

## Set the permission gate

> **Warning.** Crew runs every step on `pi`. The permission gate comes from the northernaut-pi package in Pi's settings. **Without that package, crew refuses to start a step with plain `pi`**, and says how to install it (#48). A `CREW_PI` command of your own is not checked: make sure it loads the gate.

If you start Pi through a command of your own, set `CREW_PI` to it:

```
export CREW_PI=/path/to/your-pi
```

The command must pass `auth <subcommand>` through to Pi with `auth` as the **first** argument: crew runs `$CREW_PI auth print-api-key --provider typesafe` (and `auth check`) to find your Typesafe login for Jev. A wrapper that puts options in front breaks that, so let it special-case `auth` **at the top, before any `set --` that changes `$1`**:

```sh
case "$1" in auth) exec /absolute/path/to/pi "$@";; esac
```

On Windows, in a `.cmd` wrapper:

```bat
@if /i "%~1"=="auth" (call "C:\path\to\pi.cmd" %* & exit /b)
```

Call Pi by its absolute path: a wrapper that is itself named `pi` and comes first on `PATH` would call itself again and loop.

If the command fails on `auth`, crew asks plain `pi` once more (the login is in Pi's auth store either way), and the permission-gate warning says so when both fail (#253).

The panel keeps this variable for the `crew` profile. See [Profiles](panel.md#profiles).

## Run your first job

The repository must have a `main` branch and no uncommitted changes. Crew creates the job branch from `main`.

```
cd /path/to/your/repo
crew run "Add a Quick start section to README.md"
```

Crew plans and then stops. The output shows the job id, for example `j202611021906ab12`.

1. Read the plan.

```
crew log <job> planner
```

2. Approve the plan. The worker and the reviewer run now, for up to 3 rounds. This command waits until they stop.

```
crew approve <job>
```

3. Read the verdict.

```
crew log <job> reviewer
```

4. Approve the push. Crew pushes the reviewed commit and opens the PR.

```
crew approve <job>
```

5. Merge the PR on GitHub, after CI passes.

To stop a job at any point, reject it:

```
crew reject <job> "reason"
```

To see all jobs:

```
crew status
```

## Run the panel

```
crew panel
```

Open the printed link once. It contains your access token. See [Control panel](panel.md).

## Next steps

- Change the models or the limits for a project: [Configuration](configuration.md).
- Learn what each status means: [How crew works](how-it-works.md#job-statuses).
- Start jobs from GitHub issues: [GitHub board](board.md).
