# 0010. Tier 2 work when no person is watching

Date: 2026-11-05
Status: Accepted
Deciders: Furkan (approval rules), Claude (implementation)

## Context
A crew step can never change a Tier 2 file (`risk-map.yml`, or crew's defaults when a repo has none). The permission gate asks a person about each Tier 2 change, and a crew step has no one to ask, so the change is refused. Plan approval can be skipped (ADR 0008), so before this decision a job whose plan touched Tier 2 went straight to the worker, who was refused in every round. The reviewer then asked for the same change each round, and the job ended `needs_human` after spending all its review rounds (#99, seen on job `j2026110517130e2m`).

#100 asked how a person who runs jobs with no human step can still get Tier 2 issues done. It proposed three modes: `draft-pr`, `proposal` and `skip`.

## Decision
A plan that touches Tier 2 is never passed by a skip. A new setting, `tier2`, chooses what happens instead:
- `ask` (the default): the job stops at plan approval, with a note naming the Tier 2 part.
- `proposal`: the job ends as `proposal`. The plan is the proposal, and no code is written.
- `skip`: as `ask`, and board passes do not pick `risk:tier2` issues.

A worker round that the gate stops from changing a Tier 2 file stops at once, whatever the mode, with the paths in the note. The panel may set `tier2`, because each value only makes jobs stop earlier.

## Options considered
- **`draft-pr`: the gate allows Tier 2 edits in the job's worktree, and crew opens a draft PR labelled `risk:tier2` that a person reviews before merging.** Not built. It moves the boundary from crew's gate to the target repo's branch protection and CODEOWNERS, and it lets an agent change auth or payment code with no one watching. It needs a person to decide that risk, and it needs a gate change in northernaut-pi. It is left for a later ADR, if wanted.
- **`proposal` and `skip` (chosen, with `ask` as the default).** They are safe: each one only stops a job earlier. They end the wasted rounds.
- **Do nothing.** Jobs keep spending their review rounds on work that cannot land.

## Consequences
- With plan approval skipped, a Tier 2 plan now waits for a person.
- A board job that ends as `proposal` keeps its issue, so no second job starts for it, but it holds no slot.
- Update (#137): a person can accept a board job's proposal. `crew approve` (**Accept proposal**) posts it as a comment on the issue with the person's gh login (model text, made safe as a PR body is), marks the job `done` and gives the issue back (`proposalUrl`). A board pass does not pick an issue whose newest job ended as a proposal, accepted or rejected (`proposed`, and `<CREW_HOME>/proposals.json`, which outlives a deleted job), so a rejected proposal no longer loops; a person starts it by hand, and that start clears the record. `crew approve` shows the comment; `crew approve --post` posts it, in the repo the issue came from (upstream in a fork clone). The gate does not protect `proposals.json` yet, as `lists/` and `git-pins/` (ADR 0012): a step could remove or add entries or break the file. That costs plans or picks, not safety; a start by hand only warns on a broken file. Update (2026-11-06): northernaut-pi ab2a368 (#22) protects `proposals.json`, `lists/`, `git-pins/` and `push-urls.json` too, as all of the crew home except `worktrees/` and `trials/`. A proposal with no issue is copied by hand. "Continue anyway" (run the worker on a Tier 2 plan) is still not built: it needs the gate change described under `draft-pr`.
- The worker's Tier 2 refusals are counted from the gate's reason text (`Tier 2 ... (blocked: no UI to confirm): <path>`). If northernaut-pi changes that text, crew stops seeing them. `tests/engine.test.ts` pins the format.
