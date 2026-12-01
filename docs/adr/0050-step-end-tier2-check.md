# 0050. Stop for a Tier 2 change right after the worker round

Date: 2026-11-30
Status: Accepted
Deciders: Furkan (#273, option A)

## Context
The permission gate refuses a file tool's change of a Tier 2 path. A command can still change one: an install rewrites `package.json`, a script writes CI config. For a job whose push no person approves, crew found such a change only at the push, after the tests and a full review. In the 30-day baseline (#273, 2026-11-17), Tier 2 stops were 41 of 76 person touches. A stop at the push throws away the review of a change the person may reject.

## Decision
After each worker round of a local job whose push no person approves, crew asks the push check's question at once (`stepEndTier2Note`, `src/tier2-step-end.ts`): on the same diff (from `workBase`, so a merge of the base is not counted) and with the same stop-list rows (`localStopRows`). When the only thing the push would stop for is Tier 2 files that a person's yes can free, the job stops at `needs_human` before the review, with the usual Tier 2 note ("the worker changed Tier 2 file ..."). The paths go to `step.tier2Changed`. A person's approve frees their globs for the job (ADR 0034), and the job goes on to the review, because the code changed; the push then does not stop for them again. `liftTier2` reads `tier2Changed` only while the job waits on this stop: the note has its words and the round is still the job's last step. A later stop frees nothing, also when a model's words in a park note repeat the stop's words.

The check does not stop, and leaves everything to the push check as before, when: the push waits for a person anyway, the job is a CI job or a list run, a list mode job does not ask for Tier 2 (ADR 0029), the round's refused commands wait for a person, the round resolves a base conflict (its diff holds the base's own changes until the round ends), the run has no permission gate and the `noGate` row asks at the push anyway, the round made no commit, crew cannot read the diff, or the push would also stop for something a yes cannot free (a `risk-map.yml` or Always glob, a secret, a rules file, a deletion). In those cases a person is asked once, at the push, with everything.

## Options considered
- Option A (chosen): build the check now. It moves an existing stop earlier and saves a review; the rules do not change.
- Option B: wait for data from jobs with `gateList` on. The baseline already shows Tier 2 stops as the main cause of touches.
- Do nothing: the stop comes one review later, after the tests and the review ran on a change a person may reject.

## Consequences
- The number of Tier 2 stops stays the same; a stop for freeable Tier 2 files comes one step earlier and costs no review.
- Everything else the push stops for is unchanged, and still comes in one stop.
- A round that stops early on another check (a stray copy, a nested repo, a left branch) does not reach this check; the push still checks its files.
- With the stop rows off (headless), crew goes on as an approve does, as for every `needs_human` stop.
