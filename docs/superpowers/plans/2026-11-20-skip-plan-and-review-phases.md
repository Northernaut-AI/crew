# Skip plan and review phases: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two switches, `skipPlan` and `skipReview`, that skip the planner and reviewer steps, per job at start and as a global default in settings.

**Architecture:** Two booleans beside `skipPlanApproval` / `skipPushApproval`: settings default, CLI/panel/board flag, saved on the job at start, read through `maySkip`. Flow changes live in a new file; `flow.ts` is at the 400-line cap, so its edits must be net zero lines.

**Tech Stack:** TypeScript on Node type stripping, `node:test`, plain-JS panel UI.

**Spec:** `docs/superpowers/specs/2026-11-20-skip-plan-and-review-phases-design.md`

## Global Constraints
- Settings are read only from `<CREW_HOME>/settings.json`, never from a repo.
- Not for CI jobs (`job.ci`): the flags are refused or ignored there.
- A skipped review never writes a verdict: `job.verdict` stays `undefined`.
- No source file over 400 lines (`tests/repo-hygiene.test.ts`); no `any`, `@ts-*`.
- Every export is named in `docs/handbook/code-reference.md` (`tests/docs.test.ts`).
- One line under `## [Unreleased]` in `CHANGELOG.md`. Commits say why; no attribution lines; never `--no-verify`.
- Run `npm test` and `npm run typecheck` before each commit.

## Review Focus
- Worker with no plan still sees the task text (today the plan carries it): test the prompt.
- Skip review plus no skip push: stops at `awaiting_push_approval`, verdict undefined, note says "review skipped".
- Skipped-review job never auto-merges: `auto-merge.ts` and `list-stops.ts` refuse a non-APPROVE verdict. Test it.
- Tests failing on a skip-review job still send the job back to the worker (the tests block runs before the skip).
- A job on someone else's issue cannot skip a phase (`maySkip`). Test it.

## File map
- `src/types.ts`, `src/settings.ts`, `src/run-options.ts`, `src/flow-new-job.ts`: flags, resolution, saved on the job.
- `src/flow-steps.ts`: `skipsPlanStep`, `skipsReviewStep`, `prBody`.
- `src/prompts.ts`: `workerPrompt`, `reviewerPrompt` task fallback.
- `src/flow-skip-review.ts` (new): the review-less path to push.
- `src/flow.ts`: two hook lines.
- `src/cli.ts` / `src/cli-args.ts`, `src/board-cli.ts`, `src/panel/runner.ts`, `src/panel/ui/{composer,board,settings,render}.js`: switches and warning.
- Docs: ADR 0045, `docs/handbook/{configuration,how-it-works,panel-api,code-reference}.md`, `CHANGELOG.md`, `docs/decisions/claude/`.

### Task 1: Flags, settings, resolution
**Files:** modify `src/types.ts` (Job), `src/settings.ts` (CrewSettings, SettingsUpdate, BOOLEANS), `src/run-options.ts`, `src/flow-new-job.ts`, `src/flow-steps.ts`; test `tests/settings.test.ts`, `tests/flow.test.ts`.
**Interfaces:** Produces `Job.skipPlan?: boolean`, `Job.skipReview?: boolean`; `CrewSettings.skipPlan/skipReview`; `RunFlags.skipPlan/skipReview`; `resolveRunOptions(...)` returns `skipPlan?: true; skipReview?: true` (own flag, else settings value; never turned on by `headless`, `autoApprove` or `proven`); `StartOptions.skipPlan/skipReview`; `skipsPlanStep(job): boolean` and `skipsReviewStep(job): boolean` in `flow-steps.ts` = `!job.ci && maySkip(job) && !!job.skipX`. `skipsPlan(job)` also returns true when `skipsPlanStep(job)` (no plan, so nothing to approve).
- [ ] Failing tests: settings round-trip and reject non-boolean; `resolveRunOptions` own flag beats settings, settings alone turns it on, `headless` alone does not; `newJob` saves the flags only when `!opts.ci`; `skipsPlanStep` is false for a job on someone else's issue.
- [ ] Run them: FAIL. Implement as in Interfaces (mirror `skipPlanApproval` at each site). Run: PASS.
- [ ] Commit: `Add skipPlan and skipReview settings and flags`.

### Task 2: Skip the plan
**Files:** modify `src/flow.ts` (planning case), `src/prompts.ts` (`workerPrompt`), `src/flow-steps.ts` (`prBody`); test `tests/flow.test.ts`, `tests/prompts.test.ts`.
- [ ] Failing tests: a job with `skipPlan` ends planning with no `planner` step and no `awaiting_plan_approval`, status `working`; its worker prompt contains `job.task` and no "Approved plan:" heading; `prBody` has no empty Plan section and says "Plan skipped".
- [ ] Run: FAIL. In `flow.ts` planning case, before the planner step: `if (skipsPlanStep(job)) { job.status = "working"; this.store.save(job); break; }` (keep the test-before measure above it). `workerPrompt` and `reviewerPrompt`: when `plan` is empty print `Task (no plan was written): ${job.task}` instead of the plan block. Free the one line in `flow.ts` by joining two import lines or shortening the header comment, then update that comment's state diagram for the skips. Run: PASS, plus `repo-hygiene`.
- [ ] Commit: `Skip the planner step when skipPlan is set`.

### Task 3: Skip the review
**Files:** create `src/flow-skip-review.ts`; modify `src/flow.ts` (reviewing case), `src/flow-steps.ts` (`prBody`); test `tests/review-loop.test.ts`, `tests/auto-merge.test.ts`.
**Interfaces:** Produces `skippedReview(actions: Actions, job: Job, headSha: string, home: string, save: () => void): Promise<{ status: JobStatus; note: string; cause?: string } | undefined>`: sets `job.reviewedSha = headSha` (the pushed-commit guard), leaves `job.verdict` undefined, sets `job.note = "review skipped: the tests passed, no reviewer read the diff"`; then the same tail as the APPROVE path in `flow.ts` (uncommitted files stop, `syncBase`, `awaiting_push_approval` unless `skipsPush`, else `unattendedPushStop` then `pushing` with `autoPushed`). Returns a stop for flow to apply, or `undefined` when it already changed `job.status` and the loop should `break`.
- [ ] Failing tests: (a) skip review, push approval on: job stops `awaiting_push_approval`, no `reviewer` step, `verdict` undefined; (b) skip review and skip push: job pushes a draft PR, PR body says "Review skipped"; (c) failing tests send the job to `working`, no stop; (d) `auto-merge` refuses it with "verdict was none".
- [ ] Run: FAIL. Implement `skippedReview`; in `flow.ts` reviewing case, right after the tests block: `if (skipsReviewStep(job)) { const out = await skippedReview(this.actions, job, head.sha, home, () => this.store.save(job)); if (out) return this.stop(job, out.status, out.note, out.cause); break; }` (net zero: trim a comment line). `prBody`: keep `Verdict: n/a`; add "Review skipped: no reviewer read this diff." Run: PASS.
- [ ] Commit: `Skip the reviewer step when skipReview is set`.

### Task 4: CLI and board CLI
**Files:** modify `src/cli.ts` (`runArgs`, run handler, usage), `src/cli-args.ts` (`RUN_FLAGS`), `src/board-cli.ts`; test `tests/cli.test.ts`, `tests/board.test.ts`.
- [ ] Failing tests: `runArgs` parses `--skip-plan`, `--no-skip-plan`, `--skip-review`, `--no-skip-review`, refuses both of a pair; board `--issue n --skip-review` is accepted, without `--issue` refused.
- [ ] Implement (`cli.ts` is at 396 lines: put new parsing in `src/cli-args.ts`). The run handler prints `Plan is skipped: no planner step runs.` and `Review is skipped: no reviewer reads the diff.`; with `skipPushApproval` also on, it prints `WARNING: review and push approval are both skipped: nobody reads this code before the PR opens.`
- [ ] Commit: `Add --skip-plan and --skip-review`.

### Task 5: Panel
**Files:** modify `src/panel/runner.ts` (`FIELDS`, `SKIP_FLAGS`, refusals), `src/panel/ui/render.js` (`newJobNotice`), `composer.js`, `board.js`, `settings.js`; test `tests/panel-runner.test.ts`, `tests/panel-ui.test.ts`, `tests/panel-flags.test.ts`.
- [ ] First invoke the `ui-ux-pro-max:ui-ux-pro-max` skill (UI work). Follow the existing switch rows (`switchRow`, `nj-skip-plan`, `si-skip-plan`, `s-skip-plan`): add "Skip planning" and "Skip review" switches to the New job form, the board's Start job form and Settings (global). A job's switch beats the setting.
- [ ] Failing tests: runner maps `skipPlan`/`skipReview` to `--skip-plan`/`--skip-review`, refuses them with `ci`; `newJobNotice({ skipReview: true, skipPushApproval: true })` is `danger` with the "nobody reads this code" text, `skipReview` alone is a plain warning; a settings update accepts and saves both.
- [ ] Implement; `runner.ts` is at 396 lines: move new field names to a small module if it overflows. Run `npm run test:ui` if Playwright is available, else say it was skipped.
- [ ] Commit: `Panel switches for skipping the plan and review steps`.

### Task 6: Docs, ADR, changelog
**Files:** create `docs/adr/0045-skip-plan-and-review-phases.md` (copy `template.md`: the phase skips, why a skipped review writes no verdict, why auto merge refuses it, option A for skip review plus skip push); create `docs/decisions/claude/2026-11-20-skipped-review-writes-no-verdict.md`; modify `docs/handbook/{configuration,how-it-works,panel-api,code-reference}.md`, `CHANGELOG.md`.
- [ ] Write them; link the spec and plan from the ADR. Run `npm test` (docs test checks exports) and `npm run typecheck`.
- [ ] Exercise for real: start a job with `crew run "<small task>" --skip-plan --skip-review` in a scratch repo (use the fake engine in `tests/fake-crew.ts` if no Pi is available) and report what ran.
- [ ] Commit: `Document the plan and review phase skips (ADR 0045)`.
