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

## Update (2026-11-16: the best entry, and later picks)
The owner wants the best entry for each job, not the cheapest one that is enough. One pick from the task alone, before the plan, is also too little to judge the work, and it never reacted to a round that came back.

- The rule: pick the entry that will do the work best, right the first time. Cost is never a reason to pick a weaker entry. It only breaks a tie: of two entries that will do the work equally well, the one at the lower level.
- Later picks, from the first pick's lists only (saved as `picks.lists`, so the gate proof still covers every pick): before the first worker step, the worker and the reviewer again, with the plan as data (first 6000 characters). Then before each worker round that came back (the tests failed, or the review step of the round before asked for changes), the worker and the reviewer again, with what came back and the worker entries tried. The picker moves the worker up unless it was a small slip, and keeps the review's entry unless the worker moves onto its model. That covers the round after `maxReviewRounds`, when a person approves it or `reviewRounds` is off (ADR 0036). A round with no worker list gets no later pick.
- Each later picker step has `pick` (`plan` or `review`) and a session of its own (`<job>-picker-r<round>-<pick>`): the first pick's step can be in the same round.
- The dispatcher's config has no picks. `roleStep` lays the job's current picks on at each step, so a picked role always falls back to its own model, never to an earlier pick, also after a stop.
- `models.picker` defaults to `anthropic/claude-opus-5-5:medium`: its picks decide every role step, and its answers are short.
- Cost: one picker step per job becomes 2 + one per round that came back. With the default model, each step is a few cents, next to a worker round that costs much more. The owner watches cost per job.
- Not changed: `crew bench --picker` asks only the first pick (`src/bench.ts` is at the file limit). A job from before this update has no `picks.lists` and gets no later pick.

Options considered: a fixed rule (move to the next entry in the list after a round that came back): free, but the lists have no strength order. A pick before every step: the reviewer and the planner gain little from it. A track record per model from past jobs: strong facts, but picks so far are few and biased by the tasks they got; later.

## Update (2026-11-18, #374: each entry's past results)
The track record is now in, as data for the picker, not as a rule in code. Every pick, the first and the later ones, gets one line for each list entry (`pastResults`, `src/model-picks.ts`): of the last 20 done jobs of the job's folder (its main checkout) created before the job, those that ran a done step of that role on exactly that entry. The line gives the job count, the approvals of the first review from that round (the flow's rule: a REQUEST CHANGES with no `[must]` item approves; a person's approve does not count), the mean review rounds, and the role's mean cost on the entry. An entry with none says "no past jobs". A fallback step counts for the model it ran on, never for the picked entry.

- The prompt shows the lines under the lists, fenced as data, and says that a small count is weak evidence and that each entry got different tasks: the picker weighs them with the task, never instead of it. The best-entry rule does not change.
- crew reads the job files through `Store.list()`. When that throws (a broken job file), the line says the past results are unknown and why. The pick goes on: a pick never stops the job.
- `crew bench --picker` gets the same lines, from the jobs created before the replayed job only, so its own result never leaks into its pick. A job file it cannot read gives the same "past results unknown" line as in a job, and the picker still runs (`readPastResults`). Bench still asks only the first pick.

Options considered: weighting or ranking entries in code: the counts are small and mixed over tasks, so the picker judges them with the task. Counting per entry over all folders: one repo's tests and reviews say little about another's. Counting every job, not done ones only: a failed or cancelled job often failed for reasons a model did not cause.

## Update (2026-11-19, #381: a pick mode)
The owner wants to choose how the picker weighs cost: for some jobs the cheapest entry that is enough, for others the best entry. One rule for every job does not fit both.

- Three modes (`src/pick-mode.ts`): `cost` (cost effective: the cheapest entry that can do the task; a stronger one only when the task clearly needs it), `moderate` (the cheapest entry that will very likely do the task right the first time; lean stronger for Tier 2 files, many files or a round that came back) and `best` (the rule of the update of 2026-11-16, word for word). `best` is the default: a job or a `settings.json` with no `pickMode` picks as before.
- Where it is set: `pickMode` in crew's `settings.json` (Settings, Models, "Pick for"; global only, never `.crew.json` and never `repos.<folder>`), and for each job: `crew run --pick-mode`, `crew board --issue|--issues|--auto --pick-mode`, and the panel's composer Options, Start job, Run a list and Auto-pick sheets. A job's own mode beats the Settings mode.
- A job gets `pickMode` when it starts, only when the picker will pick for it. Every pick of the job (the first pick, the later picks, and the picks after a resume) reads the job's mode. A later Settings change does not reach a job that started. A list run saves its mode on the run file, so its later jobs keep it, also after a resume of the run. A `--pick-mode` for a job that the picker has nothing to pick for is ignored, and the job's first stop note says so.
- Change a job's mode: `crew resume <job> --pick-mode <mode>`, or the thread's Change pick mode action. With a live run, crew writes `<jobs>/<id>.pick` and the running process takes it before its next pick: the same handover as the cost cap (#113, #371). A refused value in that file is dropped with a message and never fails the job. A CI job, a finished job and a job with no picker cannot change the mode. `crew run --ci` refuses `--pick-mode`: the picker never runs in a CI job.
- Risk: `cost` can pick an entry that is too weak. A plan that misses a part, or code that comes back from the review, costs an extra round, and that can cost more than the stronger entry. For that reason `best` stays the default. The owner watches `modelWhy` (the picker step's line names the mode) and the cost per job.
- Rollback: an older crew refuses a `settings.json` with `pickMode` ("unknown setting"): remove the key first. An older crew ignores `Job.pickMode`, `ListRun.pickMode` and `.pick` files.

Options considered: a mode per folder (`repos.<folder>.pickMode`): more to explain for little gain; later. A cheaper `models.picker` for each mode: the picker's own cost is small next to the steps it picks for. A cost weight as a number: harder to explain than three named modes. A mode read from Settings at each pick: a job would change its rule halfway when the owner edits Settings.
