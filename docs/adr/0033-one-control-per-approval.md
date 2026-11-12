# 0033. One control for each approval

Date: 2026-11-12
Status: Accepted
Deciders: oecer

## Context
Settings had two controls for the plan, push and merge approvals (#322). The Approvals and merge page has Skip plan approval, Skip push approval and Merge my PRs. The Rules page had the `askOnly` names `plan`, `push` and `merge` for the list mode (ADR 0029, section 3). In the list mode `newJob` read only `askOnly`, so:

- the two skip switches, and the Ask me switches of New job, did nothing;
- `merge` not ticked set `skipMergeApproval`, which merges a PR also when Merge my PRs is off;
- `merge` ticked did not stop a merge while Merge my PRs was on.

The owner turned on Skip plan approval and then read "Ask me for: plan, the plan, before any work" on another page. Neither page said which one wins.

## Decision
The two skip switches and Merge my PRs are the only controls for the plan, push and merge approvals, in both modes. `askOnly` no longer takes the names `plan`, `push` and `merge`. In the list mode, `newJob` sets the skips as in the default mode, and `skipMergeApproval` comes only from the job's own start (New job's Merge it for me, `--skip-merge-approval`), as ADR 0028 said before ADR 0029. The list mode keeps the stop-list rows (`tier2`, `crew-always`, `deleted`, `secrets`) and the command patterns.

An old settings file is read so that crew never asks less than before: an `askOnly` (global or a folder's) that names `plan` or `push` makes that skip off for all folders; one that names `merge` makes Merge my PRs off for its scope. The names are dropped, and the next save writes the file without them.

On the panel, Who is asked, its stop-row boxes and its command patterns move to the Approvals and merge page, under the skip switches. Allow the repo's own scripts moves to Rules, next to Allowed commands. A control that is for all folders is disabled while Applies to names one folder, as the engine already was.

### A triaged job is your own (#317)
With Check for duplicates first on, crew opens an issue for your New job task and runs the job for it. Every check that asked "did other people write this?" read `job.issue !== undefined`, so such a job lost both skips, Merge my PRs, `runTests` and the judge, and `crew run` refused Merge it for me with the check on. One test, `fromOthersIssue`, now answers it: an issue job, unless crew opened the issue for your own task (`issueOpened`). The triager's answer is a closed JSON verdict and never reaches the planner, so the job works from your text only. A board job for an issue someone else wrote is unchanged. This is the widening ADR 0028, section 3, left for later: crew sets `issueOpened` itself in its own job file, which no step can write and no start option sets, so it tells the person's issue from a stranger's with certainty. The merge skip and Merge my PRs then keep all their other conditions.

## Options considered
- Keep both, and say on each page which one wins: two controls for one decision stay, and the merge path that ignores Merge my PRs stays.
- The list mode names win, and the skip switches hide in the list mode: the New job switches and the switches' gate proof (ADR 0024) would have to follow the mode on every page.
- One control, the switches (chosen): one place to look, the same rules in both modes, and no merge path that a settings file opens.
- Refuse an old file that names `plan`, `push` or `merge`: every crew command stops until the owner edits the file by hand.

## Consequences
A list mode owner who relied on `merge` not ticked now gets the Merge my PRs path: crew merges only a job that no person approved a step of. To merge after approving a step, they tick Merge it for me on that job. The migration can only add asks. A folder's `plan` or `push` turns the skip off for all folders, because the skips have no per-folder value. ADR 0029, section 3, "Approvals" and "The list mode replaces ADR 0028's settings.json: no", is replaced by this ADR.
