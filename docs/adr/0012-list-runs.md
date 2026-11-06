# 0012. List runs: crew plans, pushes and merges a hand-picked list

Date: 2026-11-06
Status: Proposed
Deciders: Furkan (approval rules), oecer (the stop table), Claude (implementation)

## Context
#96 asks for a run of issues that a person chooses, in their order, one after another, with no other input from the person. ADR 0008 rejected unattended board jobs, because other people write issues, and ADR 0011 made every fix job ask for both approvals. #90 asks for an ADR if that changes. The update to #96 of 2026-11-05 decides more: crew also merges its own PR when no person is needed, and the next issue starts only when the previous PR is resolved.

## Decision
- **What a list run is.** A list of issues a person picks by hand, fixed when the run starts (`crew board --issues 12,15,18`, or **Run a list** on the Board). An issue opened later cannot join it. At the start, crew refuses the list, with each reason, if an issue is closed, already has a job, or is blocked by an issue that is not earlier in the list.
- **One at a time.** Each job starts from the latest base (#131). The next issue starts only when the previous PR is merged, or closed with no merge (then it counts as rejected, not to be fixed). While the PR is open, crew starts a Fix checks job for failing checks and a review fix job (#132) for a new change request by a person with write access, at most 2 of these per PR (`MAX_LIST_FIXES`). It waits for checks, a review or branch protection, and looks again every 2 minutes (`LIST_POLL_MS`), at most 24 hours per PR (`LIST_MAX_WAIT_MS`).
- **Approvals.** In a list run, crew approves each plan and pushes each PR with no person, for the list's own jobs and for the fix jobs the run starts on its own PRs (`job.listRun`). This comes from the run only: the global skip settings stay as they are and are not read, and every other board or fix job still asks for both approvals. The permission gate must be on: crew refuses a list run under `crew-plain`, and a list job with no gate stops at its plan, as any skipped plan does (#77). The #77 checks still apply to every unattended push.
- **Crew merges its own PR** (squash, `gh pr merge --squash --match-head-commit <head>`) when all are true: the reviewer's verdict is APPROVE and the head is the commit crew reviewed and pushed; the cost is within the cap; every check on the head commit passed (none pending, none failing, at least one); the PR has no conflict, is not a draft and is not behind its base; no person with write access still asks for changes; no stop applies. Crew never overrides branch protection: when it needs a person's approval, crew waits for that person, and the Board says so. A list run's PR opens ready for review, not as a draft, because crew merges it itself.
- **The stop table** is in one place, `LIST_STOPS` in `src/list-stops.ts`, so @oecer's decisions on #96 are a small edit: each row has `stops: true` or `false`. Crew checks it on the paths the plan names, on the diff before each push and on the PR's files before each merge. The first proposal, with every row "to be decided" set to stop (the safe side): a `.env*` file changed or added, except `.env.example`; a file deleted, or more than 300 lines removed (`MAX_REMOVED_LINES`); a Tier 2 path in `risk-map.yml`; a CI workflow, any `package.json` change or a lockfile; a gitlink or `.gitmodules`. Every job stop pauses the run too (`LIST_PAUSE_STATUSES`): a plan or push that waits for a person, `needs_human`, `failed` (a git config change or a new nested repo, src/git-guard.ts), `over_budget`, a proposal, a rejected job. A stop pauses the run with a note that names the reason and the files; a person decides: approve the job or act on the PR and **Resume**, **Skip** the issue, or **Cancel** the run.
- **State and restarts.** One JSON file per run in `<CREW_HOME>/lists/`. One process drives a run, holding the run's lock (src/job-lock.ts). A run follows its own jobs by `listRun`, and resumes a job a crashed process left, so it never starts a second job for an issue; `withClaim` refuses one anyway. The panel starts a run again when it starts. The board pass lock is held only while a job starts.

## Options considered
- Open the PR and stop; a person merges (the first text of #96): safe, but every issue waits for a person, and the next issue starts without the previous change. Replaced by the 2026-11-05 decision.
- Start the next issue as soon as the PR opens: faster, but each job starts without the previous change, and PRs that touch the same code conflict. Not chosen: the next issue waits for the merge.
- Use the global skip settings for list jobs: no new opt-in, but #90 says board jobs must ask, and a setting would reach issues no person chose. Not chosen: the run is the opt-in, and only for its own hand-picked list.
- Keep list PRs as drafts (#77) and mark them ready just before the merge: a person on GitHub would see a draft they cannot approve when branch protection needs them. Not chosen.
- Read `package.json` to stop only on a dependency section: more precise, but more code to trust. Not now: the row stops on any `package.json` change, and `PUSH_GUARD_GLOBS` (#77) stops it at the push too. If @oecer lets some of these rows continue, `PUSH_GUARD_GLOBS` needs the same change.

## Consequences
**Crew puts code in `main` that no person has read.** The reviewer's verdict is model text, the checks are the repo's CI, and the stop table catches only the paths it names. A wrong change that passes all of these merges with your login and can start a deploy. That is why this is allowed only for a list a person chose by hand, fixed at the start, with the permission gate on, and why every stop leans to stopping.

A list run lasts hours. It holds no board lock while it waits, so **Start job** and Auto-pick still work beside it; an issue of the list that gets a job elsewhere is skipped. A `risk:tier2` issue in the list waits until no other job holds a slot.

A review fix job in a list run posts its replies on the review threads with no person approving the push first; the replies follow the rules of ADR 0011.

#123 asks for the same opt-in for one hand-picked issue. It is not built here; a one-issue list run covers part of it, and the wording of the two opt-ins should be decided together.
