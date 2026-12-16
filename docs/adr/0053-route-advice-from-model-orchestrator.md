# 0053. Optional route advice from model-orchestrator for the model picker

Date: 2026-12-15
Status: Accepted
Deciders: Furkan Kaya (owner)

## Context
The model picker (ADR 0037) chooses each role's model from `modelChoices`, with crew's own facts: past results in the folder and cost ranks. It does not know when a provider's subscription quota is used up, so it can pick a model whose provider then stops the step. [kogolar/model-orchestrator](https://github.com/kogolar/model-orchestrator) is a standard-library Python tool. Its `route` command reads live quota from the provider CLIs (the Codex app server, the Antigravity CLI) and orders models per task type. It can also run Claude and Codex workers itself, but those would run outside crew's permission gate.

## Decision
crew asks model-orchestrator for advice only, and only when `CREW_MODEL_ORCHESTRATOR` names its `orchestrator_job.py`. For each role in a pick, crew runs `route --task-type <type>` (planner `architecture_refactor`, worker `coding`, reviewer `review`), with `--allow-provider` for each provider in the role's list. The review's `--author-provider` is the worker's provider: the worker suggestion's (from a provider that is not exhausted) when the same pick gives one, else the worker's current model's. A reviewer with no known author is not asked, because model-orchestrator refuses a review without one. It runs `python3` (`python` on Windows) with fixed arguments, without a shell, with a 30-second timeout. From the answer crew takes two things. First, quota is per provider: an entry whose provider reports `exhausted` quota in any answer of the pick leaves every list of this pick, but a list's last entry always stays. Second, the first route candidate that is one of crew's own entries becomes a suggestion line for the picker, given as data. Crew matches a candidate to an entry by its bare model id: the provider prefix and the `:level` suffix are dropped, and `anthropic`, `openai`, `openai-codex`, `google` and `google-gemini-cli` map to `claude`, `codex` and `gemini`. The step still runs in crew's engine, behind the gate, on an entry of crew's own list. `route` exits 1 when it selects nothing but still prints its JSON, so crew reads stdout on that exit too. Any failure (no script, a timeout, an exit with no JSON, unreadable JSON) leaves the pick as it is today, and the pick's facts say why.

## Options considered
- Run steps through model-orchestrator's workers: they would bypass the northernaut-pi gate, crew's main promise. Refused.
- Copy its quota reads into crew: duplicates provider-specific code that changes with each CLI. Refused.
- Advice only (chosen): crew keeps its engines, gate and list; the advice can only remove an exhausted provider's entries and add a suggestion.
- Do nothing: the picker keeps picking models whose quota is used up.

## Consequences
- With the variable unset, nothing changes.
- A pick takes up to 60 seconds longer: the planner and worker calls run together, then the reviewer's, each with a 30-second timeout.
- A dropped entry stays out of the job's saved lists (`job.picks.lists`), so later picks in that job do not offer it again.
- The suggestion is data in the picker's prompt: the picker still decides by the pick mode.
- model-orchestrator's `available: false` (its CLI is not installed) is ignored: crew runs models through Pi or Claude Code, not through those CLIs.
