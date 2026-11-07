# 0017. Fix conflicts: crew merges the base into a PR branch

Date: 2026-11-07
Status: Proposed
Deciders: Furkan (approval rules), Claude (implementation)

## Context
A Board PR with merge conflicts, or with a branch behind its base, cannot merge, and crew had no action for it (#94). ADR 0011 says a PR fix job follows its PR's base and never syncs. A conflict fix must bring the base in once.

We checked the real permission gate (northernaut-pi ab2a368) with a merge waiting in the tree (`MERGE_HEAD`). The gate has no rule for merges: `git add <file>` and `git commit` are ordinary commands, so Jev decides. With no Jev answer, the gate refuses both (a step has no UI to ask): `git add a.txt` can be granted by a person, and `git commit --no-edit` cannot, as it ends with an option. With Jev, the answer can change from one run to the next. `git add` of a Tier 2 file is always refused.

## Decision
`crew fix-pr --conflicts` (the panel's **Fix conflicts**) is a fix job under every rule of ADR 0011. At its start, crew fetches the PR's base and merges it into the PR's branch in the job's worktree: a merge commit when it merges cleanly, else the conflicts stay in the files. Worker round 1 resolves the files; crew commits the merge after that round, with both parents, as for a base sync conflict (#131). A round that leaves a conflict marker, ends with no merge, or leaves a conflicted file exactly as one side had it, stops for a person: keeping one side can be right, but it can also drop a change. The reviewer reads the diff from the merged base and the resolution itself (`git show --remerge-diff`, checked git 2.38 or later), and only the merge and its resolutions are in its scope, not the PR author's code. The push is a fast-forward, after a person approves it. The command is a mode of `crew fix-pr`, so the gate's block of `crew fix-pr` in a step covers it.

## Options considered
- The worker runs `git merge`, `git add` and `git commit`: works only when Jev says yes, so the job would park or loop on a refused commit; a merge commit that lost its second parent would be hard to catch. Not chosen.
- Crew starts the merge and commits it; the worker only edits files (chosen): the smallest safe option, since the base sync code (#131) already does exactly this, and the start state is the same every time, so it can be tested.
- Rebase the PR branch on its base: needs a force push, which crew never does. Not chosen.
- `gh pr update-branch` for a PR that is only behind: no agent and no cost, but a second path. A follow-up; the same job takes a branch that is only behind.
- A new `crew fix-conflicts` command: the issue's plan. Not chosen: the gate's list of person-only crew commands has `fix-pr` but not a new name, so a step could start one until northernaut-pi changes.

## Consequences
A conflict fix asks a person twice, as every fix job does. Crew does not run the tests on the host for it (ADR 0011): the worker runs them inside the gate, and the reviewer reads the resolution. The push adds a merge commit to someone else's branch with your login; the sheet names the PR's author. A conflict in a Tier 2 file needs a person to resolve it. A PR that GitHub still checks (`UNKNOWN`) shows no button until it knows.

## Update (2026-11-06, #164)
A resolve round that stops for a person (a marker left, no merge, one side kept) left the reviewer with no merge commit when the person resolved it by hand: its prompt named a placeholder, not a commit for `git show --remerge-diff`. Now every `crew approve` of a conflict fix finds the merge commit again after crew commits the person's edits, as the round does (`git rev-list --merges --ancestry-path <base>..HEAD`, the first one), and saves it before the review. When the branch has no merge commit of the base (the person aborted the merge, did not commit it, or rebased or squashed it away into a linear branch), the job stays at `needs_human` with a note that says so. Crew looks before it takes a parked step's grant, so that stop keeps the grant for the next approve: a branch without the merge is not a conflict fix, so it is never reviewed as one.
