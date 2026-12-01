<p align="center">
  <img src="docs/assets/banner.jpg" alt="crew: an agent team for your repo that asks before it acts" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="Licence: Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-2f6f5e"></a>
  <img alt="Status: alpha" src="https://img.shields.io/badge/status-alpha-e8b04a">
  <img alt="Node.js 22.19 or later" src="https://img.shields.io/badge/node-%E2%89%A522.19-14161a">
  <img alt="Pi 1.5" src="https://img.shields.io/badge/pi-1.5-7fb7a4">
</p>

<p align="center">
  <a href="#quick-start"><b>Quick start</b></a> ·
  <a href="#how-it-works"><b>How it works</b></a> ·
  <a href="docs/handbook/README.md"><b>Handbook</b></a> ·
  <a href="docs/reference.md"><b>Reference</b></a> ·
  <a href="CONTRIBUTING.md"><b>Contributing</b></a>
</p>

crew runs a **planner, a worker and a reviewer** on your repo with [Pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent), the coding agent. You approve the plan. You approve the push. A permission gate checks every command and every file the agents touch. Each step is saved, so a job survives a crash and continues where it stopped.

<p align="center">
  <img src="docs/assets/demo.gif" alt="The crew panel: a plan waits for approval, a command waits for a person, a review is ready, and the board shows the jobs" width="100%">
</p>

> [!NOTE]
> **Status: alpha.** The maintainers use crew every day. Commands, settings and the job file can still change between minor versions. Read [SECURITY.md](SECURITY.md) before you let crew run unattended. crew is not part of the upstream Pi project.

## Why crew

| You get | How |
| --- | --- |
| 🛑 **It stops for you** | After the plan and before every push. Tier 2 files (CI, `package.json`, `.env*`, migrations) need a person by default, and a Tier 2 change stops the job right after the worker's round, before the review. You choose where else crew asks. |
| 🛡️ **A gate a prompt cannot talk around** | The [northernaut-pi](https://github.com/Northernaut-AI/northernaut-pi) permission gate checks every tool call. Steps cannot read crew's own state or the panel token. |
| 🔍 **A second opinion on every change** | A reviewer on a different model reads the diff and runs the tests again, for up to 3 rounds. |
| 💾 **Jobs survive a crash** | Every step goes to a logbook. `crew resume` continues from the last step. |
| 📱 **Approve from your phone** | `crew panel` is a local web panel for jobs, approvals, the GitHub board and the settings. |
| 💰 **A cost cap** | $5 per job by default, and an optional cap for all jobs together. |

## How it works

```mermaid
flowchart LR
    T(["crew run 'task'"]) --> P
    subgraph gate["🛡️ Every tool call of every step goes through the permission gate"]
        direction LR
        P["📝 Planner<br/>writes a plan"] --> A1{"✋ You<br/>approve"}
        A1 --> W["🔧 Worker<br/>changes code,<br/>runs tests"]
        W --> R["🔍 Reviewer<br/>another model,<br/>tests again"]
        R -- "changes needed<br/>(up to 3 rounds)" --> W
        R --> A2{"✋ You<br/>approve"}
    end
    A2 --> PR(["🚀 Branch pushed,<br/>PR opened"])
```

Each job works on its own `crew/<job>` branch. When your checkout is on another branch or has changes, the job uses its own git worktree, and your files stay as they are. When a step wants to run a command that the gate does not know, crew asks Jev, a small classifier. If Jev cannot rate it, the job waits for you. Read [How crew works](docs/handbook/how-it-works.md) for the details.

## Quick start

**You need:** Node.js 24 (22.19 at least), Pi 1.5.2, `git`, the GitHub CLI `gh` (logged in), and Git Bash on Windows. Pi needs a login for each model provider. The default models are below; you can change every one in [`.crew.json`](docs/reference.md#tweak-per-project).

| Role | Default model |
| --- | --- |
| Planner | `anthropic/claude-opus-5-5` |
| Worker | `anthropic/claude-sonnet-5-5` |
| Reviewer | `openai/gpt-6-sol` (a different provider, for a second opinion) |

```sh
# 1. Pi and the permission gate
npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.5.2
pi install git:github.com/Northernaut-AI/northernaut-pi
pi                                     # then /login for each model provider

# 2. crew
git clone https://github.com/Northernaut-AI/crew.git
cd crew && sh scripts/setup.sh         # hooks, dev dependencies, tests
alias crew='node "/path/to/crew/src/cli.ts"'   # add this line to ~/.bashrc

# 3. Your first job, in any git repo with a GitHub remote
cd /path/to/your-repo
crew run "Add a Quick start section to README.md"
```

The job plans, then waits for you:

```sh
crew log <job> planner            # read the plan
crew approve <job>                # start the worker and the reviewer
crew log <job> reviewer           # read the verdict
crew approve <job>                # push the branch and open the PR
```

Or run `crew panel` and do the same in your browser. Optional extras: a Typesafe key for Jev, Docker for the sandbox, and Arc in `~/.pi/agent/mcp.json` for UI work. [Getting started](docs/handbook/getting-started.md) walks through every step.

## The panel

<table>
  <tr>
    <td width="50%"><b>Approve the plan</b><br/>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/panel-plan-dark.png">
        <img src="docs/assets/panel-plan-light.png" alt="A plan waits for approval in the job thread">
      </picture>
    </td>
    <td width="50%"><b>Answer the gate</b><br/>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/panel-ask-dark.png">
        <img src="docs/assets/panel-ask-light.png" alt="crew asks before it runs a command the gate does not know">
      </picture>
    </td>
  </tr>
</table>
<table>
  <tr>
    <td width="68%" valign="top"><b>Work a GitHub board</b><br/>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/panel-board-dark.png">
        <img src="docs/assets/panel-board-light.png" alt="Issues, jobs in progress and pull requests on the board">
      </picture>
    </td>
    <td width="32%" valign="top"><b>From your phone</b><br/>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/panel-phone-dark.png">
        <img src="docs/assets/panel-phone-light.png" alt="The same question on a phone">
      </picture>
    </td>
  </tr>
</table>

The panel listens on `127.0.0.1` and needs a token. For your phone, run `crew panel --host <your Tailscale IP>` and open the printed link once. See [Control panel](docs/handbook/panel.md).

## What else crew can do

| Feature | Command | Read more |
| --- | --- | --- |
| Pick issues from a GitHub board and run them one by one | `crew board` | [GitHub board](docs/handbook/board.md) |
| Run a whole job in CI with no person, and stop at the PR | `crew run --ci` | [CI mode](docs/handbook/ci-mode.md) |
| Run the agents' commands in a Docker container, with no network by default | `sandbox` in `.crew.json` | [Sandbox](docs/reference.md#sandbox-local-jobs) |
| Run the Anthropic steps on Claude Code (local jobs) | `CREW_ENGINE=claude` | [Engine](docs/reference.md#engine) |
| Learn from finished jobs and suggest better rules | `crew improve` | [crew improve](docs/handbook/improve.md) |
| File the bugs a job finds outside its task | automatic | [Issues a job finds](docs/handbook/issues.md) |
| See time and cost per role | `crew stats` | [Budget and cost cap](docs/handbook/budget.md) |

## Roadmap

| Planned | What it gives you | Design |
| --- | --- | --- |
| A browser for the reviewer | The reviewer opens your dev server in a headless browser and checks a UI change before it approves. The browser runs inside the job's no-network sandbox, so a page cannot send your data anywhere. Reviewer only at first, on the Pi engine. | [ADR 0051](docs/adr/0051-reviewer-browser-in-the-sandbox.md) |

## Documentation

- [Handbook](docs/handbook/README.md): a guided tour, every command, setting and panel screen, in plain words.
- [Reference](docs/reference.md): the full details of the sandbox, the board, CI mode, the panel and the engines.
- [Troubleshooting](docs/handbook/troubleshooting.md): what to do when a job stops.
- [Decisions](docs/adr/): why crew works the way it does (ADRs).
- [Changelog](CHANGELOG.md).

## Contributing

Contributions are welcome: bug reports, docs, tests and code. Start with [CONTRIBUTING.md](CONTRIBUTING.md). It has the tests to run, the tiers that decide who approves a change, and the sign-off we ask for. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Do not open a public issue for a vulnerability. Report it privately as [SECURITY.md](SECURITY.md) explains. SECURITY.md also tells you what the gate, the approvals and the sandbox protect, and what they do not.

## Licence

Copyright 2026 Northernaut-AI and the crew contributors. Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE).
