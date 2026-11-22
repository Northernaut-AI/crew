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
- Not changed: `crew bench --picker` asks only the first pick (`src/bench.ts` is at the file limit). A job from before this update has no `picks.lists` and gets no later pick. (It asks the later picks since #373: see the update below.)

Options considered: a fixed rule (move to the next entry in the list after a round that came back): free, but the lists have no strength order. A pick before every step: the reviewer and the planner gain little from it. A track record per model from past jobs: strong facts, but picks so far are few and biased by the tasks they got; later.

## Update (2026-11-18, #374: each entry's past results)
The track record is now in, as data for the picker, not as a rule in code. Every pick, the first and the later ones, gets one line for each list entry (`pastResults`, `src/model-picks.ts`): of the last 20 done jobs of the job's folder (its main checkout) created before the job, those that ran a done step of that role on exactly that entry. The line gives the job count, the approvals of the first review from that round, for the worker and the reviewer only (a planner line gives the job count and the mean cost, see #412) (the flow's rule: a REQUEST CHANGES with no `[must]` item approves; a person's approve does not count), the mean review rounds, and the role's mean cost on the entry. An entry with none says "no past jobs". A fallback step counts for the model it ran on, never for the picked entry.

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

## Update (2026-11-20, #410: each entry's cost rank)
The `cost` and `moderate` modes ask the picker for the cheapest entry, but the prompt gave only names. The picker had to guess the cost from the model name. Now each entry in the prompt shows its relative cost, as data.

- `costRanks` (`src/model-picks.ts`): for each role's list, the median cost of the done steps of that role on exactly that entry. It counts every folder and every job status: only the step must be `done`, and the cost of a done step in a failed job is real. The entries sort by median, the cheapest first. Equal medians share a rank. With an even count, the median is the mean of the two middle values.
- An entry with no step is placed against the same model (`sameModel`) at another level that has steps: just above the dearest lower level ("it costs more than X, the same model at a lower level"), else just below the cheapest higher level. With no such entry, or with no level on the entry, the line says "cost unknown". crew does not guess a cost from a model name or a price. "of N" counts the ranked entries of the role's list.
- `costLines` writes the lines, `readPickFacts` gives the picker `past` and `entries` from one read of the job files. The prompt shows the `entries` lines in place of the plain entries, and says the answer copies each model without the note in parentheses; `parsePicks` still accepts only an exact entry. The `cost` and `moderate` rules get one sentence: each entry shows its cost rank (1 is the cheapest), and "cost unknown" is not "cheap". The `best` rule does not change. A job's own steps never count, so a `crew bench --picker` replay does not see its own result. The rank does not look at the date, so a replay of an old job can see the cost of later jobs: a rank that stays the same is worth more here than a point in time. A read error gives the "past results unknown" line and "cost unknown" on every entry, and the pick goes on. So does a job file that parses but has the wrong shape (no `steps`): `costRanks` reads the jobs of every folder, where `pastResults` reads only the folder's, so `readPickFacts` catches the error and gives "cost unknown" on every entry.
- Not done: step 4 of the issue, a price per token from Pi or Claude Code. crew has no price field today, and none was verified. If the owner wants it, it is a new issue.
- Risk: a step with `cost` 0 counts in the median. If an engine reports 0 for a step it did not measure, the entry looks cheaper than it is. The picker sees "median $0.00 per step", which is the sign. A step on a cheap model in an easy task also looks cheap for a hard task: the picker weighs the rank with the task, as it does the past results.
- Rollback: revert the commit. It changes no data or setting. A prompt without `entries` is the old prompt.

Options considered: a numeric cost weight in code: it makes crew choose, and the picker is the one that sees the task. The mean in place of the median: one costly outlier moves the mean of a few steps too far. A price list kept in crew: it goes out of date with each model.

## Update (2026-11-20, #411: no past jobs is no evidence)
In 7 moderate jobs the planner got the default `opus:high` 6 times and the worker got the default `sonnet:high` 5 times. An entry with no history never looked "very likely" to the picker. So it never got a first job, and it never got history.

- The `cost` and `moderate` rules (`src/pick-mode.ts`) now end with one sentence: "No past jobs is no evidence: it is not a reason to skip an entry. Judge it from the task." Each rule is still three lines.
- The `best` rule and the shared past-results header in `src/prompts.ts` do not change.
- Not done: preferring a cheaper entry with no history for a small task (the "later" item of the issue).
- Risk: a weak entry can get a first job and cost an extra round. The sentence may also not move a cheap picker model enough. Watch `modelWhy` and `crew bench --picker`. This was not verified.
- Rollback: revert the commit. It changes no data or setting.

Options considered: a rule in code that forces a first job for an entry with no history. It was refused: crew would choose, and the picker is the one that sees the task.

## Update (2026-11-20, #412: the planner's past results)
The planner's line said "approved by their first review" and gave review rounds. For a planner step, `from` is round 1, so both numbers measured the worker's first review and the reviewer. They said nothing about the plan.

- A planner line now gives the job count and the mean cost per job only: `- planner <entry>: 2 jobs, $0.30 per job`. "no past jobs" stays for an entry with no step. A fallback step still counts for the model it ran on.
- The worker and reviewer lines do not change.
- Not done: a count of plan returns (a person's reject of the plan, crew's plan form retry). It needs its own issue.
- Risk: the picker has only the cost for the planner. In `moderate` mode it may lean to the cheapest planner. #410, #411 and the "weak evidence" note in the prompt cover this. Watch `modelWhy`.
- Rollback: revert the commit. It changes no data or setting.

## Update (2026-11-20, #413: a number for many files)
The `moderate` rule said "lean stronger for a task that changes many files". "Many" has no number, so the picker could not use it, and before the plan exists it can only guess.

- The rule (`src/pick-mode.ts`) now says "a plan that changes 6 files or more", and "Before the plan exists, judge the size from the task." The number 6 is a constant in the rule text, not a setting. It is still three lines. `cost` and `best` do not change.
- A pick after the plan gets one sentence from crew, outside the data fence: "The plan changes N files (Tier 2: M)." ("1 file" for one). `planSize` (`src/tier2-lift.ts`) counts the distinct paths of the plan's numbered rows; a `(deleted)` path counts. A plan with no readable row gives no sentence.
- The Tier 2 count ignores `tier2Lifted`. A later pick runs after a person's approve, which has freed the approved globs; without this the count would say `Tier 2: 0` for a plan that did touch Tier 2. `skipTier2` and `tier2Off` still apply.
- `pickModels` takes the crew `home` to read the Tier 2 globs. A settings file that crew cannot read fails the picker step as before: `problem` says why and the job goes on.
- Risk: 6 is a guess. Watch `modelWhy` in moderate jobs.
- Rollback: revert the commit. It changes no data or setting.

## Update (2026-11-20, #414: a round that came back picks the smallest move)
After a round that came back, the prompt always said "Pick a stronger worker entry than those, unless what came back is a small slip". It did not change with the pick mode. A stronger model is often the wrong move. In job `j202611182218hrgd` the worker went `opus:high`, `opus:xhigh`, `opus:max` because of a stray folder in the worktree. That is an environment cause. In job `j202611190923ym2t` round 2 on `opus:max` cost $19.45, and the gap was coverage of the plan, not capability.

- **The rule** (`backRule`, `src/pick-back.ts`). The picker uses the first row that matches the cause. 1: environment (gate blocks or refusals, a missing tool, a broken or flaky test setup, stray files, no commit for a gate reason): the same entry. 2: a small slip (1 or 2 local `[must]` items, first time back): the same entry. 3: a reasoning gap: the same model, one level up. 4: a capability gap, the same problem after a level up, or an entry at its top level: the next model up, at the lowest level that will likely do it. 5: the same problem came back twice on the same entry: never the same entry. One move per round: one level up or one model up, never both.
- **The mode sets the bias.** `cost` prefers rows 1 to 3 and goes to row 4 only when row 5 applies or the entry is at its top level. `moderate` reads the table as written. `best` may go to the strongest entry in row 4; rows 1 and 2 still keep the same entry. No mode is `best`. The `moderate` rule no longer says "lean stronger for a round that came back": that sentence now contradicts the table.
- **The facts crew computes** (`factsFor`, `src/flow-pick.ts`): the kind (the tests, with the command and exit code, or the review, with its `[must]` count); how many rounds in a row the last worker entry ran; the review text of the round before, next to the current one, so the picker can see whether it is the same problem; the last worker step's gate lines (`envLines`: blocks, refusals and asks with the rule id, and no new commit); and the ladder of each tried entry (`ladderLines`). The command lines are the worker's text and are fenced as data.
- **The ladder.** The level up is the same model at the lowest listed level above. The model up is another model at its lowest level on the list. The lists have no strength order, so crew orders the models by `costRanks` (#410) when the tried entry has a rank: the nearest model that costs more. With no rank it takes the first other model in list order. So "next model up" means the next model that costs more, because crew has no other order. `LEVELS` and `levelOf` moved from `src/model-picks.ts` to `src/pick-back.ts`.
- **The answer names its move.** The worker's entry in `crew-picks` may have `move`: `same`, `level`, `model` or `env` (`checkMove`). After a round that came back, `parsePicks` checks it against the entry the last worker step ran on. A mismatch, or a value outside the four, adds to `picks.problem` and the pick stays. A right move is saved as `picks.move`. A first pick or a pick after the plan ignores `move`.
- **Repeat and the round before.** `job.steps` does not say why an earlier round came back, and crew keeps the test output of the last run only. So "repeat" is the number of rounds in a row on the same entry. The previous feedback is the review of the round before; when that round came back from the tests, the prompt says it has no text. The picker decides whether it is the same problem.
- Not done: counting the moves in the panel and in `crew stats`; a record of old test output for each round; a price per token. `crew bench --picker` asks the first pick only and does not change.
- Risk: the picker model may ignore the table. `picks.problem` and `picks.move` show it. In `cost` mode row 4 can still escalate when "the same problem twice" is judged wrongly. The cost order of the ladder can name a model that the owner does not see as "up". Watch `modelWhy` and the moves.
- Rollback: revert the commit. `picks.move` is optional and an older crew ignores it. The prompt change needs no data migration.

Options considered: crew decides the move in code from the facts. It was refused: the picker sees the task, and crew cannot tell a reasoning gap from a capability gap. A repeat count stored on the job: it needs a new field and a migration, and the picker already gets both feedback texts.
## Update (2026-11-22, #423: a worker's approvals against its reviewers)
A worker line counted how many of its jobs its first review approved. That review ran on the reviewer model of that round. So a worker that ran under lenient reviewers looked better than the same worker under strict ones, and the picker could choose a worker for the wrong reason. #412 removed the same bias from the planner line.

- `reviewerRates` gives each reviewer model's approve rate as the first review of a worker, over the same recent done jobs of the folder: for each worker model in a job, the review that ends its first round, each review step once.
- A worker line now adds the sum of those rates over its own first reviews: `- worker <entry>: 2 jobs, 1 approved by their first review (0.5 expected from those reviewers), ...`. More approvals than expected is better than its reviewers' usual. A worker with no first review gets no such note. The reviewer and planner lines do not change.
- The prompt says what "expected from those reviewers" means, in the sentence that brings in the past results.
- Not done: counting only the `[must]` items that the worker caused. Crew cannot tell which items those are.
- Risk: the rate includes the worker's own jobs. When one worker is the only one a reviewer ran, its expected count equals its count and tells the picker nothing. The "weak evidence" note in the prompt covers a small count.
- Rollback: revert the commit. It changes no data or setting.

## Update (2026-11-21, ADR 0046: the plan and review skips)
With `pickSkips` on, the first pick also decides whether the job skips the planner step and the reviewer step (ADR 0045). See ADR 0046. The picker then runs even when no model list has two entries.

## Update (2026-11-22, #373: crew bench asks the later picks)
`crew bench --picker` asked only the first pick, so it measured a picker that jobs no longer have (the later picks of 2026-11-16).

- The bench now asks the picker as a job does (`pickModels`): the first pick before the planner, then a later pick before the first worker step with the plan, and before each worker round that came back, with what came back and crew's facts (`laterPick`, `factsFor`).
- The replay keeps its own step records (`job.steps`), as a job does, so `laterPick` and `factsFor` read the plan, the rounds and the review. It also keeps the job's `testsBefore`, so a failed test run counts as a round that came back when the tests passed before the change, as in the job (the worker then gets the failure too). Each later pick has its own session (`-plan`, `-review`), as the job flow names it.
- The job flow and the bench build the saved picks with one function (`nextPicks`, `src/flow-pick.ts`). `pickerCost` adds every pick. The printed lines show each pick: `picks:`, `picks after the plan:` and `picks after round <n> came back:` (`pickLog`).
- Not changed: a bench run never asks the plan and review skips (ADR 0046): a replay runs every phase.
- Risk: a bench run with the picker on costs more, since it asks more picks. The estimate still counts the jobs' own cost only.
- Rollback: revert the commit. A run file saved before has no `pickLog`; `formatBench` then prints the merged picks as before.
