# 0036. Headless mode and one list of stops

Date: 2026-11-13
Status: Accepted
Deciders: oecer

## Context
The owner wants crew to run with no person, and to choose each place where it still asks. Crew had about 30 places where it waited for a person. Six had a switch (Skip plan approval, Skip push approval, Merge my PRs, Skip Tier 2 rules, Answer before asking, Check for duplicates first). The rest were fixed in the code: no permission gate, a changed push URL, a verdict crew rewrote, a job over its cap, the stop list rows, the merge checks (a person approved a step, issue and fix jobs, CI changes, no CI, a waiting revert), the once-per-cause limit of crew's own answers, and every `needs_human` stop (no verdict, the last review round, tests, the branch, the base branch, triage, refused commands). The permission gate also kept Tier 2 files that no setting could lift (`risk-map.yml` entries, `risk-map.yml`, `.pi/**`, `**/product-pack.yml`). `runTests` was in the file only.

## Decision
`src/stops.ts` lists every fixed stop as a row. `settings.json` gets `askFor` (rows turned off, `false`) and `headless` (every row off; new jobs skip the plan and the push; Merge my PRs, the answers and Skip Tier 2 on). A row that is absent asks, so an old file keeps every stop. Only `settings.json` and the panel set them, never `.crew.json`.

There are two kinds of row:
- **Guards.** A check that turns an unattended path into a person's path reads its row and does not fire when the row is off.
- **Waits.** A job that stops at `awaiting_plan_approval`, `awaiting_push_approval` or `needs_human` saves the row of its stop (`stopCause`). `Flow.advance` then does what `crew approve` does, as crew, while that row is off: no `personApproved`, no precedent, an answer in the job's log and the summary of calls. A plan or push wait with no row (an approval the person asked for, or a guard whose row is on) goes on only in headless mode.

The same wait again with no new step ends the job `failed`, so a wait that no step can change never loops. Each round that runs a step counts toward the job's cost cap, which stays as the last limit; `MAX_GO_ONS` (25) ends a job whose model reports no cost. A NEEDS HUMAN verdict that goes on passes the checks of an unattended APPROVE first (a clean tree, `unattendedPushStop`), so a guard row that is on still stops it. A person's approve or resume clears the stop's row and the go-on count. A CI job and a job that waits on the revert of its merge always wait.

The Tier 2 gate row off (or headless) gives a new job `tier2Off`: crew counts no file as Tier 2, and each step gets `CREW_TIER2_OFF=1`. The gate then keeps only `CREW_TIER2_GLOBS` (northernaut-pi ADR 0009). It is an advisory variable: an older gate ignores it and is stricter.

The panel shows Headless mode at the top of Approvals and merge, the existing plan, push, merge and Tier 2 switches, then every row by group, and Run the repo's tests on this machine.

## Options considered
- A Headless switch only: no way to keep one stop, such as secrets, and drop the rest.
- Move the six old switches into `askFor`: one key for all, but every caller, both run modes and old files would have to change; ADR 0033 just made those switches the one control.
- Rows for the fixed stops, the old switches kept, all on one page (chosen): one place to look, old files unchanged, and each new row reads where its check is.
- Do nothing: crew cannot run without a person.

## Consequences
The owner can run crew with no person, and each risk is a switch. With rows off, crew can push to a changed push URL, push and merge secret-looking files, changes to crew's and the gate's rules and CI files, merge other people's PRs, and let steps change `.pi/**` (the gate's own settings in that checkout). The gate still refuses crew's own state (the panel token, the settings, the job files), outbound commands from a step, credential reads and its dangerous patterns: these are refusals, not waits. A loop with no step ends `failed`; a loop with steps ends at the cost cap. ADR 0024's proof of the gate and ADR 0033's switches stay; their checks now also read their rows. The panel can now turn on `runTests`: a holder of the panel token can make new local jobs run the repo's tests on this machine, outside the gate, with the owner's login. The gate keeps every step away from the token, as it does for the skips that the panel already sets. A crew version from before this ADR refuses a settings file with `headless` or `askFor`.
