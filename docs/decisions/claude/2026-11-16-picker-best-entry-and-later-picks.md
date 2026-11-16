# The model picker picks the best entry, and picks again after the plan and after each round that came back

## Context

The owner asked why the picker's prompt said "Pick the cheapest model and the lowest reasoning level that is enough". The owner wants the best candidate for each job. The owner also asked if the facts the picker gets are enough, if one pick at the start is enough, and what happens when a review sends the work back more than 3 times. The owner asked Claude to decide these.

Facts found in the code:

- The picker got the task (first 4000 characters), one line per role, and the list entries. Nothing else: no plan, no review, no tried models.
- It ran once, before the first step. A worker that failed review 3 times stayed on the same model.
- After `maxReviewRounds` (3) reviews that ask for changes, the job stops `needs_human`. An approve, or the `reviewRounds` stop row off, runs one more round, again on the same model.

## Decision

1. The prompt asks for the entry that will do the work best. Cost is never a reason to pick a weaker entry; it only breaks a tie.
2. A later pick for the worker and the reviewer before the first worker step, with the plan.
3. A later pick for the worker and the reviewer before each worker round that came back, with what came back and the worker entries tried. The picker moves the worker up unless it was a small slip.
4. Later picks read only the first pick's lists (`picks.lists`).
5. The dispatcher's config has no picks; each step lays the current picks on, so a picked role falls back to its own model.
6. Default picker model: `anthropic/claude-opus-5-5:medium`.

## Alternatives rejected

- Keep one pick at the start: it judges a task it has not seen planned, and it never reacts to a failed round.
- A fixed escalation rule (next entry in the list): the lists have no order of strength.
- A pick before every step: the planner and the reviewer gain little; more calls.
- A track record per model from past jobs: few picks so far, and each model got different tasks. Filed as a follow-up.
- Keep `anthropic/claude-haiku-5-5:low` or `anthropic/claude-sonnet-5-5:low` as the picker's default: every role step depends on the picks, and a pick costs a few cents.

## Why

The owner wants the best candidate. A wrong pick costs extra worker rounds, which cost much more than a picker step. The plan and the review are the best facts crew has about how hard the work is.

## Consequences

- A job runs 2 picker steps, plus one per round that came back.
- `crew bench --picker` still measures only the first pick.
- Jobs saved before this change keep one pick.
