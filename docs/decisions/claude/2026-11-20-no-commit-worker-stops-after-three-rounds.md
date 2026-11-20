# A worker with no commit stops after three rounds

## Context
Job j202611201131fgfe ran 45 empty worker rounds in headless mode, because the `retries` row is off there and `goOnWhileOff` goes on from each `needs_human` stop.

## Decision
Add `workerStuck` (`src/flow-auto.ts`): three worker rounds in a row at the same head. `workerAgain` and `goOnWhileOff` both stop on it. The limit is a constant, not a setting.

## Alternatives rejected
Lower `MAX_GO_ONS`; rely on the cost cap; detect the worker's "needs input" wording.

## Why
A round with no commit at the same head is a fact crew can check. It does not depend on model wording or on a cap that a cheap round never reaches.

## Consequences
A headless job whose worker needs a person stops after 3 rounds. See `docs/adr/0043-a-worker-with-no-commit-stops-after-three-rounds.md`.
