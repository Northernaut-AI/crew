# 0007. Remove Sphinx

Date: 2026-11-05
Status: Accepted
Deciders: oecer (co-owner; the other owner is told in the PR)

## Context
Sphinx is a check that stops a push and asks the person a question about the change. The repo asked for it in `.sphinxconfig`, and crew pushed with `git spush`.

Facts about how it worked here:
- GitHub did not need it. The `protect-main` ruleset requires only the `test` check.
- A skip still pushed. It only put a failed `sphinx/understanding` status on the commit.
- Merges, `crew run --ci` pushes and the Board's **Accept** never went through it.
- The repo did not define the `git spush` alias, so `crew approve` failed on a machine without it, and the System tab showed `fail`.
- It cost model tokens on every push, also when the person skipped the questions.

## Decision
Remove Sphinx. Crew pushes with plain `git push`. `.sphinxconfig` and `.sphinxignore` are deleted. The `git spush` health check, and every word in the panel about a Sphinx link, are removed.

## Options considered
- Keep it and skip it each time: costs tokens, shows a red status, and gives no understanding.
- Keep it only for `main` and `release/*`: fewer stops, but the cost and the missing alias stay.
- Remove it (chosen).

## Consequences
The guards that remain on a push are: a human runs `crew approve` (not in CI mode), crew pushes only the reviewed commit, and branch protection and the `test` check stand on `main`. The visible record of whether a person understood a change is gone.

To bring Sphinx back: restore the two files and change `push` in `src/actions.ts` to `git spush`. This ADR changes the Sphinx parts of ADR 0004 and ADR 0006. They stay as history.
