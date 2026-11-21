# The picker decides the plan and review skips (design)

Date: 2026-11-21
Status: Proposed (waits for the owner's approval)
Related: ADR 0037 (model picker), ADR 0045 (skip plan and review phases), `docs/decisions/user/2026-11-21-picker-decides-skips-at-first-pick.md`

## Intent and why
ADR 0045 added `skipPlan` and `skipReview`. The person sets them by hand, or sets them for every job in Settings. A small job should skip both phases and a risky job should keep both, but the person does not want to decide this for each job. The model picker already reads the task and chooses models. The owner wants one more switch: when it is on, the picker also decides whether the job skips the plan and whether it skips the review.

## Goals
- A switch `pickSkips` (setting, default off; `--pick-skips` on `crew run` and `crew board`; a toggle in the panel's job options and in Settings, Models). A job saves it at its start, as it saves `pickMode`.
- With the switch on, the picker's one answer also says, for plan and for review: skip or keep, with a reason.
- The decision uses the job fields `skipPlan` and `skipReview` of ADR 0045. The existing `maySkip` rule (never CI, never someone else's issue, never a fix-PR job, never `crew-plain`) still limits it, with no new rule.

## Non-goals and anti-goals
- No change to what a skipped phase does (ADR 0045 stays as written).
- No change of the decision after the job starts (`crew resume --pick-skips`, a thread action). Later, if wanted.
- The picker must never cause an unread change to reach a PR on its own. A skipped review with a skipped push approval stays the owner's own choice.

## Constraints
- The picker sees only the task text at the first pick. There is no plan, so no file count and no Tier 2 information.
- Today the picker runs only when a model list has two entries or more (`routableChoices`).
- Today the flow's `planning` status drops the planner step before any picker runs (`src/flow.ts`, `skipsPlanStep`).

## Approaches
- **A. Decide plan and review together at the first pick, from the task text (chosen by the owner, 2026-11-21).** One decision, little code. Cost: the picker cannot see the plan's size or Tier 2 files, so it may skip a review on a risky change. The guards below limit this.
- B. Decide the plan at the first pick and the review at the later pick after the plan. The picker sees the plan size and Tier 2. More code, and with a skipped plan there is no later pick. Rejected by the owner.
- C. Let crew decide by a rule on the task text (a length or keyword rule), with no model. Rejected: the picker already reads the task and weighs the risk with the pick mode.

## The design
1. **Settings and flags.** `pickSkips` is a global boolean setting (BOOLEANS in `src/settings.ts`, never `.crew.json`). `--pick-skips` and `--no-pick-skips` follow the `choice` pattern of `--skip-plan`. A job's flag beats the setting. Panel: Settings, Models next to "Pick for", and the composer's Options, Start job, Run a list and Auto-pick sheets, where `pickMode` already is. A list run saves it on the run file, as it saves `pickMode`.
2. **The job.** `Job.pickSkips` is saved at the start only when the job may skip at all (not CI, not `crew-plain`). Every pick reads the job's value, never Settings.
3. **The picker's answer.** The `crew-picks` block gets an optional `phases` entry: `{ "plan": { "skip": true, "why": "..." }, "review": { "skip": false, "why": "..." } }`. `parsePicks` checks it the way it checks a model: a wrong shape adds to `problem` and changes nothing. The prompt (`pickerPrompt`) says when to skip: a small, clear, low-risk task may skip; a task that is vague, large, or near money, auth, data, the gate or Tier 2 keeps the phase.
4. **Applying the answer (crew's rules, not the picker's).**
   - The picker can only add a skip. A phase already skipped (flag or setting) stays skipped; the picker is not asked about it.
   - The picker's review skip is dropped when the job also skips the push approval. The note says so. (The unsafe pair needs the owner's own choice.)
   - The phase fields go on the job (`skipPlan`, `skipReview`) and the answer goes on `job.picks.phases`, with its reason, saved before the next step like the model picks, so a resume never asks again.
   - `maySkip` still decides at run time (`skipsPlanStep`, `skipsReviewStep`).
5. **The picker runs for phases alone.** With the switch on, the first pick runs even when no model list has two entries. The prompt then asks for the phases only. A picker step that fails or answers badly never stops the job: no phase is skipped, and the step's note says why.
6. **Order of the flow.** The first pick must run before the `planning` status drops the planner step. When `pickSkips` is on and the job has no picks yet, the picker runs first, then `skipsPlanStep` is read.
7. **Shown to the person.** The picker step's line and the panel's job card say what the picker decided and why ("Plan skipped by the picker: ..."). A skipped review keeps the ADR 0045 wording ("Review skipped").
8. **Contradiction.** `--pick-skips` together with `--no-skip-plan` or `--no-skip-review` is refused: the person cannot pin a phase and hand it to the picker.

## Records and tests
- ADR 0046 (new), in the same PR: it changes the picker and the skip rules. Decision record of the owner's choice A: `docs/decisions/user/2026-11-21-picker-decides-skips-at-first-pick.md`.
- Tests: `parsePicks` with phases (good, bad shape); crew drops a review skip when the push approval is skipped; the picker cannot turn a skip off; a CI job and a `crew-plain` job never get the switch; the planner step does not run after a picker plan skip; the picker runs with no model lists; a failed picker skips nothing; flag and settings plumbing; `docs/handbook/code-reference.md` names every new export.
- `CHANGELOG.md`: one line under `## [Unreleased]`.

## Left to the builder
- The exact JSON key names inside `phases`, the prompt wording, and the panel layout of the toggle.
- Which of the `pickMode` plumbing sites (`run-args`, `board-cli`, `list-run`, `panel/runner`) need the same line.
- The source file limit: no file over 400 lines (`tests/repo-hygiene.test.ts`). New code may need a new file such as `src/pick-phases.ts`.

## Calls I made (the owner can reject any)
- The picker only adds skips; it never removes one.
- The picker's review skip is dropped when the push approval is skipped.
- The switch makes the picker run even with no model list.
- Contradictory flags are refused.
- No change after the job starts.
