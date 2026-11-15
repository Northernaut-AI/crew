# 0037. A model picker: one cheap AI call per job picks the role models

Date: 2026-11-14
Status: Accepted
Deciders: Omer

## Context
Each role runs on one fixed model and reasoning level, from crew's settings, `.crew.json` or `--model`. One choice must serve every job: a one-line docs fix and a risky refactor get the same worker. ADR 0027 measured `:high` for the planner and the reviewer over all jobs and found no gain. A choice per job, from the task, was not measured. The owner wants an opt-in mode where an AI picks the model and the level for each job, and it must be cheap.

## Decision
A new `picker` role. With `modelChoices` in crew's `settings.json` (lists of 2 to 6 models, 2 to 10 since the update of 2026-11-15, for `planner`, `worker` and `reviewer`), the job's first planner, worker or reviewer step first runs one picker step. The step has no tools and runs on `models.picker` (default `anthropic/claude-haiku-5-5:low`). It reads the task (at most 4000 characters, as data) and the lists, and answers one `crew-picks` block. Crew keeps a pick only when it equals a list entry exactly and saves the picks on the job (`job.picks`). `jobConfig` lays them over the role models, so every later step, round, resume and the judge use them, with no second call.

- Off unless `settings.json` has `modelChoices`. Never from `.crew.json`, which a worker can write. Never in a CI job.
- No call when no list is left: none set, the job's `--model` names every listed role, or the job has picks. In a `claude` job, list entries that run on Claude Code with `:off` or `:minimal` are left out (Claude Code refuses those levels).
- `--model` beats a pick. A pick beats the settings, `.crew.json` and a Claude Code job's start models.
- A picked role's fallback is the role's own model. When the two are the same model, the role keeps its old fallback.
- A failed or unusable answer never stops the job: the roles keep their models, and each step's `modelWhy` says why.
- The gate proof (`configModels`) covers every list entry, so a pick never runs on a model the proof did not see.

### `allowSameModelReview`
#181 moves a review off the model that wrote the code. A pick can choose the same model for the worker and the reviewer, and an owner may want that. `allowSameModelReview: true` in crew's `settings.json` (never `.crew.json`, default off) turns that move off. The step's `modelWhy` and the PR body say so.

Risk: the review is the only check before crew pushes with no person (`skipPushApproval`) and merges (`autoMerge`). #181 found that a review on the writer's model tends to agree with it. With this on, a weak change can reach the base with no independent check.

## Options considered
- A picker call before every step: picks with the most facts (the plan, the round), but one call for each step. Too costly.
- The planner picks in the plan table: no extra call, a person sees it at plan approval, but the planner cannot pick its own model, and only plan rows get a pick.
- Fixed rules (Tier, file count, round): free, but not an AI choice, and the rules would be guesses.
- One picker call per job (chosen): the cheapest AI choice that covers the planner too.
- Do nothing: one fixed model for every job.

## Consequences
- Each job with the mode on pays for one small step, counted in its cost and its cap.
- The picker's choice is only as good as its model and the lists. A bad pick makes a weak worker or a costly one. The owner watches `modelWhy` and cost per job.
- `crew bench` cannot measure the picker yet (it can since #354: `crew bench --picker`); per-folder lists and the panel's Settings tab come later. (The Settings tab came with #352; per-folder lists with #353: `repos.<folder>.modelChoices`, settings only, each replacing its role's global list.)
- The name is "picker": `RouterEngine` already names the split between Claude Code and Pi.

## Update (2026-11-14, #356: no Skill tool for a step with no tools)
A step whose role has no crew tools (the picker, and the judge of ADR 0023) runs on Claude Code with `--tools ""` (Claude Code's "no tools") and loads no skills: not crew's role skills, not your allowlisted ones. Why: Claude Code steps always got the Skill tool, so a picker step loaded every role skill, and one whose `allowed-tools` named more than `Skill` made crew refuse the step. Every pick failed and jobs ran on the role models.

## Update (2026-11-15: a list may have up to 10 entries)
`MAX_MODEL_CHOICES` goes from 6 to 10 (`src/settings-models.ts`, `src/panel/ui/model-choices.js`). The minimum stays 2. One entry is one model at one reasoning level, so 6 entries held only two models at three levels each. The owner wants to list more models, and more levels of each, per role.

- Cost: the picker step reads every entry of every role's list, so its prompt grows with the lists. At 10 entries for 3 roles that is at most 30 lines, still small next to the task (first 4000 characters). The picker still runs once per job, on `models.picker`.
- The gate proof (`configModels`) covers every list entry, so it grows with the lists. It is a check per entry, not a model call.
- Risk: a long list gives a cheap picker model more near-equal choices, and its picks may get worse. The owner watches `modelWhy` and cost per job, and `crew bench --picker` (#354) measures it against fixed models by ADR 0027's rule.
- Existing `settings.json` files stay valid: every list that was allowed is still allowed. An older crew refuses a list of more than 6.
