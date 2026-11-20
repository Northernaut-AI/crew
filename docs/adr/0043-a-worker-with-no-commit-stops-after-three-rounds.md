# 0043. A worker with no commit stops after three rounds

Date: 2026-11-20
Status: Accepted
Deciders: the code owner

## Context
Headless mode (ADR 0036) turns every row of the list of stops off, including `retries`: "Crew answers again each time, until the cost cap." Two paths then ran a worker again with no limit. `workerAgain` (`src/flow-auto.ts`) asked the worker again for each round with no commit, because `tryAuto` no longer stopped a cause it had tried. And `goOnWhileOff` (`src/flow-go-on.ts`) went on from the `needs_human` stop that followed, up to `MAX_GO_ONS` (25) times.

Job j202611201131fgfe (issue #146, data from a carrier) is the case. The worker needed figures only a person had, and it would not invent them. It made no commit. Crew ran it 45 times at about $0.06 a round. The cost cap of $15 was far away. Every round started at the same head.

## Decision
`workerStuck(job, head)` is true when the last three worker rounds all started at `head`, the head the job is at now. Then:
- `workerAgain` returns false, so the round stops for a person.
- `goOnWhileOff` does not go on from a `needs_human` stop, in headless mode or with any row off.

Only a person's approve (or reject) moves the job. After an approve, one more worker round runs; if it again makes no commit, the job stops again at once.

## Alternatives rejected
- Lower `MAX_GO_ONS`: it also limits useful go-ons (a base-branch conflict, a review round), and 25 rounds is still 25 empty rounds.
- Keep the `retries` row as the only limit: with the row off, the cost cap is the only limit, and a cheap empty round never reaches it.
- Ask the worker to say "needs input" and stop on that word: it depends on the model's wording. A round with no commit is a fact crew can check.

## Why
A round that starts at the same head and adds no commit gave crew no new information three times. A fourth round will not differ. The `retries` row is about answering a stop again, not about repeating an empty round.

## Consequences
A headless job whose worker needs a person's input stops after 3 rounds, and the note says the worker made no commit. A job where the worker made a commit in between is not counted: its head moved. The limit is a constant (`MAX_NO_COMMIT_ROUNDS = 3`), not a setting. Rollback: remove the two checks; the older loop returns.
