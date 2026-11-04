# Getting started

## Requirements

| Tool | Version | Used for | Check |
| --- | --- | --- | --- |
| Node.js | 24 (`.node-version`), minimum 22.19 | Runs crew. Node runs the `.ts` files directly. | `node --version` |
| Git | any recent | Branches, worktrees, pushes | `git --version` |
| Pi | 1.5 or later | Runs each step | `pi --version` |
| northernaut-pi | shared package | Pi with the permission gate, the skills and the prompts | `northernaut-pi --version` |
| GitHub CLI | any recent | Opens PRs, reads issues | `gh auth status` |
| `git spush` | a Git alias | Pushes through Sphinx | `git config --get alias.spush` |

Crew has two npm dependencies, for the experimental durable engine. The default engine does not use them, so you do not need `npm install` for normal use.

> This repository does not define the `git spush` alias and does not name the Sphinx tool. Issue #13 tracks this. Without the alias, the push step fails and the job goes to `failed`. Everything before the push works.

## Install

1. Clone the repository.
2. Run the setup script. It sets the Git hooks folder and runs the tests.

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

> **Warning.** Crew runs every step on `pi`. The permission gate comes from the northernaut-pi package in Pi's settings. **Without that package, the steps have no gate.** Issue #17 tracks this default.

If you start Pi through a command of your own, set `CREW_PI` to it:

```
export CREW_PI=/path/to/your-pi
```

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

4. Approve the push. Crew pushes through `git spush`. Sphinx prints a link: open it and answer the question. Then crew opens the PR.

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
