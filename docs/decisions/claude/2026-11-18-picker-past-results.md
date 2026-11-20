# The model picker reads each entry's past results in this folder

## Context

The model picker (ADR 0037) picked from the task, the plan and what came back. It had no facts about how each list entry did in this folder before. Issue #374 asked for that track record.

## Decision

- `pastResults` in `src/model-picks.ts` writes one line for each list entry. It is pure. `pickModels` reads the job files through a reader that `roleStep` gives (`() => d.store.list()`).
- Which jobs count: `status` is `done`, the folder is the same through `jobRepo` (a worktree job counts for its main checkout), the id is not the job's own, and `createdAt` is before the job's. Of these, the newest 20 (`PAST_PICK_JOBS`), over all done jobs, not per entry.
- When a job counts for a role and an entry: it has a done step of that role whose `model` is exactly the entry, level included. `from` is the lowest round of those steps.
- Approved by the first review: for the reviewer, its own step at round `from`; for the worker, the last done reviewer step at round `from`. The planner has no such number (#412). It counts only when `reviewVerdict(withoutFindings(output))` is `APPROVE`, the rule the flow uses. No such step counts as not approved.
- Review rounds: the distinct rounds of done reviewer steps from `from` on. Cost: the sum of that role's steps on the entry. The line gives the means per job.
- The prompt prints the lines under the lists, fenced as data, with a note that a small count is weak evidence.
- A read error never stops the pick: the line says "past results unknown" and why. `readPastResults` holds this rule, so a job's pick and `crew bench --picker` handle a broken job file the same way.
- `crew bench --picker` passes the original job, so only jobs from before it count.

## Alternatives rejected

- Weight or rank the entries in code: the counts are small and the tasks differ. The picker weighs them with the task.
- Count over all folders: another repo's tests and reviews say little about this one.
- Count a person's approve after NEEDS HUMAN as an approve: the question is whether the entry's work passed the review on its own.
- Count the step's planned model (`fallbackFrom.model`) for a fallback step: that model did not do the work.

## Consequences

- Every pick prompt is a few lines longer: one line per list entry, at most 30 lines.
- `Store.list()` runs once per pick. It reads every job file in crew's home.
- To measure the effect, the person runs `crew bench --picker` on a folder before and after this change, and compares the first-round approvals and the cost.
