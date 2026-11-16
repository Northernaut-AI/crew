# Glossary

| Word | Meaning |
| --- | --- |
| **Arc** | A UI component library. Crew roles can call its five read-only MCP tools. |
| **Arm** | In `crew improve`: one group of test runs, for one edit or for a baseline. |
| **Baseline** | In `crew improve`: an arm with no edit, for comparison. |
| **Bench** | `crew bench`: finished jobs run again in scratch worktrees with today's skills, prompts, models and engine, to compare. See [crew bench](cli.md#crew-bench). |
| **Board** | The GitHub issues of a repo, and `crew board`, which starts jobs from them. |
| **Coach** | The read-only role that proposes skill edits in `crew improve`. |
| **Cost cap** | The USD limit of a job. See [Budget](budget.md). |
| **crew-plain** | The panel profile that uses plain `pi`, with no permission gate. It needs `crew panel --allow-plain`. |
| **Draft PR** | A PR that cannot merge until a person marks it ready. CI mode opens only these. |
| **Engine** | The code that runs a step. Today it is `PiEngine`. |
| **Finding** | A bug or idea that a step reported outside its task. See [Issues a job finds](issues.md). |
| **Hand-off** | A CI fix written to a folder, so that a separate job with a token can push it. |
| **Jev** | The classifier that the permission gate asks. It uses `TYPESAFE_API_KEY`. |
| **Job** | One task from start to end. One JSON file. |
| **Judge** | In `crew improve`: the reviewer model, with fixed skills, that grades each run. |
| **Known-bad commit** | The result of the first worker round that the reviewer rejected. |
| **Known-good commit** | The commit that the final review approved. |
| **Logbook** | The job files in `~/.crew/jobs`. |
| **Model picker** | The `picker` role (ADR 0037): with `modelChoices` in `settings.json`, a tool-less step picks the best entry of your lists for the planner, the worker and the reviewer at the job's start, and again for the worker and the reviewer after the plan and after each round that comes back. |
| **Must-fix item** | A `[must]` item in a review. |
| **northernaut-pi** | Pi with the shared permission gate, skills and prompts. |
| **Operator** | The person or system that runs and pays for a CI job. |
| **Panel** | The web control panel: `crew panel`. |
| **Panel run** | One action that the panel started. It has a record and a log file. |
| **Parked job** | A `needs_human` job that waits on commands the permission gate could not check. Approve allows them once; reject denies them. See [Commands the gate could not check](how-it-works.md#commands-the-gate-could-not-check). |
| **Parallel-safe** | An old issue label. It has no effect now: only `risk:tier2` makes a job run alone. |
| **Person touch** | One answer of a person to a job that waited for one: an approve, a reject, or the resume of a failed or over-budget job. `crew stats` counts them by cause (ADR 0025). |
| **Permission gate** | The check inside northernaut-pi that can block tool calls. |
| **Pi** | The coding agent that runs each step. |
| **Planner** | The read-only role that writes the plan. |
| **Product pack** | `product-pack.yml`: the repo's commands and budgets. |
| **Profile** | `crew` or `crew-plain` in the panel. It sets `CREW_PI`, and a job keeps it. |
| **Proposal** | A CI outcome for Tier 2 work: a written plan, no code pushed. |
| **Replay** | In `crew improve`: testing a winner on other finished jobs. |
| **Reproducer** | The CI role that adds failing tests. |
| **Reviewer** | The role that reads the change and gives a verdict. |
| **Round** | One worker run and one review. |
| **Scenario** | A CI test case that a person repeats in staging. |
| **Session** | A saved Pi conversation. Each step has one. |
| **Slot** | The right of a board job to run. See [Slots](board.md#slots). |
| **Step** | One run of one role, as one Pi process. |
| **Stuck** | The panel's word for a running status with no live panel run. |
| **Tier 0, 1, 2** | Risk levels in `risk-map.yml`. Tier 2 needs a human. |
| **Token** | The panel's access key, in `~/.crew/panel/token`. |
| **Trial** | One `crew improve` run in its own worktree. |
| **Verdict** | `APPROVE`, `REQUEST CHANGES` or `NEEDS HUMAN`. |
| **Worker** | The role that changes the code. |
| **Worktree** | A second Git checkout of the same repo. Each board job has one. |
