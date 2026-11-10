# crew handbook

Crew runs agent work in any Git repository. Each job goes through **planner -> worker -> reviewer**, and a human approves the plan and the push. Crew saves every step to a logbook, so a job continues after a crash or a restart.

The control panel is a web page for your phone. It starts the same CLI commands and shows the same job files.

Read this handbook here, in `docs/handbook/`, or in the panel at `/docs`.

## What to read

| You want to | Read |
| --- | --- |
| Install crew and run your first job | [Getting started](getting-started.md) |
| Understand the flow, the roles and every job status | [How crew works](how-it-works.md) |
| Look up a command or a flag | [CLI reference](cli.md) |
| Change models, tools, limits or variables | [Configuration](configuration.md) |
| Understand the cost cap, or continue a job that is over budget | [Budget and cost cap](budget.md) |
| Start jobs from GitHub issues | [GitHub board](board.md) |
| Run crew with no human, on a CI machine | [CI mode](ci-mode.md) |
| Improve the shared skills from a finished job | [crew improve](improve.md) |
| See how often crew needed you, or measure a change on past jobs | [crew stats](cli.md#crew-stats), [crew bench](cli.md#crew-bench) |
| Understand the GitHub issues that a job files | [Issues a job finds](issues.md) |
| Use the web panel | [Control panel](panel.md) |
| Call the panel from a script | [Panel HTTP API](panel-api.md) |
| Know what the guards stop, and what they do not stop | [Security](security.md) |
| Fix an error message | [Troubleshooting](troubleshooting.md) |
| Find a function in the source code | [Code reference](code-reference.md) |
| Look up a word | [Glossary](glossary.md) |

## The system on one page

```
  you (terminal)            you (phone)
       |                        |
       |                   crew panel  (web server, reads job files)
       |                        |
       |     starts the CLI as a separate process for each action
       v                        v
  +--------------------------------------+
  |  crew CLI  ->  Crew flow (flow.ts)   |
  +--------------------------------------+
       |              |              |
       v              v              v
    Store         PiEngine       GitActions
  ~/.crew/jobs   one pi process   git, gh,
  (the logbook)  for each step    git push
```

## The job flow on one page

```
  crew run "<task>"
       |
       v
    planner ------------> STOP: a human reads the plan
                                 |  crew approve
                                 v
                 +---------> worker
                 |              |
       REQUEST   |              v
       CHANGES   +---------- reviewer  (up to 3 reviews)
                                |  APPROVE
                                v
                          STOP: a human checks the review
                                 |  crew approve
                                 v
                          push, open the PR
                                 |
                                 v
                                done
```

With [Auto merge](configuration.md#auto-merge) on (the default), crew merges a PR that needed no person once its checks are green, and opens a revert PR when its merge turns the base red. Otherwise a person merges the PR on GitHub.

## The rules that never change

- Crew pushes only after a human approves, except in [CI mode](ci-mode.md), which opens a draft PR only (`--confirm-pr` adds the approval back), and a local job with proof of the permission gate, which skips its approvals by default and stops for a person on [the stop list](configuration.md#the-stop-list) (#188): a Tier 2 file, a deletion the plan does not name, a secret.
- Crew pushes only the exact commit that the reviewer looked at.
- A job stops when its cost goes over its [cost cap](budget.md). A push is never stopped by the cap.
- Crew steps run on your machine. With Docker running, a local job on the Pi engine runs its `bash` tool in a container (#186) when crew can see Pi load northernaut-pi's `sandbox-bash`, the job is in a repository's top folder and the container can write it; Pi and its file tools never do. Run crew only on code that you trust. See [Security](security.md).
