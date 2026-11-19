# 0041. A job cost cap can be "unlimited"

Date: 2026-11-19
Status: Accepted
Deciders: the code owner

## Context
Every job has a cost cap (`Job.costCap`), a number above 0 and at most $50 (`MAX_COST_CAP_USD`). Some jobs need more than $50, and a person wants them to run until they are done. Issue #396 asks for a job cap of "unlimited". A job with no cap at all can loop and spend without bound. The Claude Code engine also needs a finite budget for each step: `claudeArgs` (`src/engines/claude.ts:108`) treats a budget that is not finite as "over budget". With no job cap and no spending cap for all jobs (`spendCapUsd`), `remainingUsd` would be `Infinity`, and every step would stop. A worker can also write `.crew.json` (`src/config.ts` `loadConfig`), so a job can set its own `costCapUsd`.

## Decision
"No cap" is the exact word `"unlimited"` (`UNLIMITED` in `src/config.ts`), in every place a cap is stored or sent: `--cost-cap unlimited`, `.crew.json` `costCapUsd`, settings `jobCostCapUsd`, `Job.costCap`, the panel request `costCap`, the `<id>.cap` hand-over file and the CI result `costCap`. Only that exact word is accepted: `Unlimited` and ` unlimited` are refused. A number cap keeps its limit of $50; the error message adds `, or "unlimited"`. An unlimited job cap needs crew's spending cap for all jobs (`spendCapUsd`). crew refuses an unlimited cap without one at every place a cap is set: a new job (`newJob`), a resume or cap change (`checkCostCap`), and a settings save (`checkSpend`). `budgetStop` stops an unlimited job when the spending cap was removed later. In CI, a job is unlimited only with the operator's `--cost-cap unlimited`; a product-pack budget and a number `costCapUsd` in `.crew.json` still lower it. An `"unlimited"` that comes only from `.crew.json` or the settings is refused in CI. The built-in default stays $5. `crew bench` and `crew improve` keep number caps: their caps are on the run, not on a job.

## Options considered
- `null` for no cap: rejected. `null` already means "remove it" in `updateSettings` (`src/settings.ts`).
- `Infinity`: rejected. JSON turns it into `null`, so it does not survive a save.
- Raise `MAX_COST_CAP_USD`: rejected. A typo of a few zeros would then pass, and a person cannot say "no cap".
- The word `"unlimited"`, bounded by the spending cap (chosen): explicit, readable in a job file, and a loop stays bounded by `spendCapUsd`.
- Do nothing: a job that needs more than $50 stops as over budget again and again.

## Consequences
A person can run a long job to its end with no job cap, but only under a spending cap for all jobs. Every place that compares or formats a cap uses `overCap`, `capLeftUsd` and `capText` (`src/config.ts`), and the panel uses `capLabel` (`src/panel/ui/budget.js`), so no screen shows `$unlimited`, `Infinity` or `NaN`. A CI runner whose `CREW_HOME` has no `spendCapUsd` refuses `--cost-cap unlimited` until the operator sets one. Risk: a worker can write `costCapUsd: "unlimited"` in `.crew.json`; the spending-cap rule bounds this, and CI refuses it. Rollback: before a downgrade to a crew without this ADR, set a number cap on each unlimited job (`crew resume <job> --cost-cap <usd> --cap-only`). An older crew compares `"unlimited"` as a number, reads it as never over the cap, and has no bound but the spending cap.
