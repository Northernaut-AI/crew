# Skip the plan and review phases: design

Date: 2026-11-20. Status: approved by the owner in conversation ("A, go ahead").

## Intent
Small jobs pay for a planner step and a reviewer step they do not need. The owner wants to skip each phase, per job at start and as a global default in settings.

## Goals
- Two switches, `skipPlan` and `skipReview`. Settings hold the global default. A job's own flag beats it (same rule as `skipPlanApproval`).
- Set at start: CLI `--skip-plan` / `--skip-review` (and `--no-` forms), panel New job form, board per-issue start, Settings page.
- Skip plan: `planning` goes straight to `working`. No planner step runs. The worker gets the task text only. No plan approval, because no plan exists.
- Skip review: after each worker round crew runs its tests when `runTests` is on, then the job goes to the push step. No reviewer step runs. No verdict is invented: the job note says "review skipped".
- Push approval stays its own switch. Skip review without skip push approval stops at `awaiting_push_approval`.

## Non-goals
- CI jobs (`job.ci`): they need plan scenarios and a review verdict. The switches do nothing there.
- Skipping the worker, the triager or the reproducer.

## Anti-goals
- A skipped review must never look like an APPROVE in the job record, the panel or the PR body.
- No Tier 2 or gate rule weakens. Skipping a phase removes a step, not a check.

## Owner decision (user)
Skip review plus skip push approval is allowed (option A). The panel and CLI show a red warning. The existing unattended-push diff guard (`unattendedPushStop`) still runs.

## Approaches
- Boolean per phase (chosen): two flags beside the two approval flags; the same plumbing.
- A list of skipped phases, `skip: ["plan","review"]`: more general, but a new shape beside four existing booleans. Rejected: YAGNI.
- A single shorthand like `autoApprove`: hides what is skipped. Rejected.

## Constraints
- Settings only from `<CREW_HOME>/settings.json`, never a repo (a worker can write `.crew.json`).
- Needs an ADR (approval rules change) and a CHANGELOG line. No source file over 400 lines (`flow.ts` is at 400: put new logic in a new file). `docs/handbook/code-reference.md` names every export.

## Left to the builder
- Exact names of helpers, where the panel checkboxes sit.
- How the worker prompt and the reviewer-less push path read when `lastOutput(job, "planner")` is empty (verify `workerPrompt` copes).
- Verify the gate enforces Tier 2 on worker steps with no plan.
