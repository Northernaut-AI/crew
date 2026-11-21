# The picker decides the plan and review skips: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With a new switch `pickSkips` on, the model picker's first answer also says whether the job skips the plan and whether it skips the review.

**Architecture:** One new module `src/pick-phases.ts` holds the pure rules (what to ask, how to read the answer, how crew applies it). `pickModels` (`src/flow-pick.ts`) asks and applies at the job's first pick. The flow runs that first pick before it reads `skipsPlanStep`. The switch travels like `pickMode` (setting, flags, job, list run, panel) and the decision lands in the existing `job.skipPlan` and `job.skipReview`, so `maySkip` and ADR 0045 apply unchanged.

**Tech Stack:** TypeScript on Node type stripping, `node:test`, no new dependency. Panel UI is plain browser JS in `src/panel/ui/`.

**Spec:** `docs/superpowers/specs/2026-11-21-picker-decides-phase-skips-design.md` (owner's choice: `docs/decisions/user/2026-11-21-picker-decides-skips-at-first-pick.md`).

## Global Constraints

- **Execution order: 1, 2, 4, 3, 5, 6, 7, 8.** Task 3 needs `StartOptions.pickSkips` from Task 4.
- No source file over 400 lines (`tests/repo-hygiene.test.ts`). **At the limit now:** `src/settings.ts` 400, `src/flow.ts` 400, `src/board.ts` 400, `src/list-run.ts` 399, `src/cli.ts` 399, `src/panel/runner.ts` 397, `src/prompts.ts` 392, `src/types.ts` 389. A change there is net 0 lines (or net +1 for `list-run.ts` and `cli.ts`); put new logic in `src/pick-phases.ts`, `src/panel/run-args.ts` or `src/panel/ui/phase.js`.
- No `any`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`. Do not loosen `tsconfig.json`.
- `pickSkips` is global only: never in `.crew.json`, never in `repos.<folder>`. A job saves it at its start; no later Settings change reaches a job that started.
- The picker only adds skips. It never turns one off. Its review skip is dropped when `skipsPush(job)` is true.
- A CI job and a `crew-plain` job never get `pickSkips`.
- Commits say why; no attribution lines; never `--no-verify`. A commit that changes a Tier 2 file says `Tier 2: <files>` in its body (`package.json`, `.github/**`: this plan changes none).
- Every change gets a line under `## [Unreleased]` in `CHANGELOG.md`. `docs/handbook/code-reference.md` names every new export (`tests/docs.test.ts`).
- Commands: `node --import ./tests/setup.ts --test tests/<file>.test.ts` for one file; `npm test`; `npm run typecheck`; `npm run test:ui`.

## Review Focus

1. A list or board job on someone else's issue (`maySkip` false) with `pickSkips` on: nothing is asked, nothing is skipped, and with no model lists no picker step runs. Pinned in Task 2.
2. The picker answers a phase crew did not ask (the plan is already skipped by a flag): the answer is ignored and `problem` says so. Pinned in Task 1.
3. `skip` is not a boolean (`"yes"`, `1`): no change, `problem` says so. Pinned in Task 1.
4. The job stops after the pick and resumes: no second picker step, and the saved `skipPlan` still holds. Pinned in Task 3.
5. The picker step throws or answers with no block: the planner runs, no phase is skipped, the job goes on. Pinned in Task 2.
6. `crew-plain` and CI never save `pickSkips`; `--pick-skips` with `--ci` and with `--no-skip-plan` or `--no-skip-review` is refused. Pinned in Task 4.

---

### Task 1: ADR 0046 and the pure rules

**Files:**
- Create: `docs/adr/0046-picker-decides-phase-skips.md` (copy `docs/adr/template.md`; Context, Decision, Options considered, Consequences, as in ADR 0045; the Decision lists the five calls of the spec's "Calls I made"; link the spec and the decision record)
- Create: `src/pick-phases.ts`
- Modify: `src/phase-skips.ts` (add `pickSkips?: boolean` to `PhaseSkips`, so `CrewSettings` and `SettingsUpdate` get it with no line change in `src/settings.ts`)
- Modify: `src/flow-steps.ts` (export the existing `maySkip`; net 0 lines)
- Test: `tests/pick-phases.test.ts`

**Interfaces:**
- Produces, in `src/pick-phases.ts`:
  - `type Phase = "plan" | "review"`; `type PickedPhases = Partial<Record<Phase, { skip: boolean; why: string }>>`
  - `phasesToAsk(job: Pick<Job, "pickSkips" | "ci" | "plain" | "skipPlan" | "skipReview" | "pushTo" | "issue" | "issueByOwner" | "handPickedSkips" | "listRun">): Phase[]`: `[]` unless `job.pickSkips`, not CI, not `plain` and `maySkip(job)`; then `"plan"` when `!job.skipPlan`, `"review"` when `!job.skipReview`.
  - `parsePhases(raw: unknown, ask: Phase[]): { phases?: PickedPhases; problems: string[] }`: `raw` is the `phases` value of the `crew-picks` object. A phase not in `ask` is a problem and ignored; a phase in `ask` with a non-boolean `skip` or an empty `why` is a problem and left out; `why` goes through the same one-line clean as a model's `why` (`oneLine` in `src/model-picks.ts`: export it if it is not).
  - `applyPhases(job: Job, phases: PickedPhases | undefined): string | undefined`: sets `job.skipPlan = true` for a plan skip, and `job.skipReview = true` for a review skip; never sets either to false or deletes it. A review skip when `skipsPush(job)` is dropped and the returned note says so ("the picker's review skip was dropped: the push approval is skipped too"). Returns `undefined` when nothing was dropped.
  - `phasePromptLines(ask: Phase[]): string[]` and `phaseExample(ask: Phase[]): PickedPhases`: the prompt text and the example JSON (Task 2 uses them).
  - `pickSkipsArg(args: string[]): boolean | undefined`: `--pick-skips` true, `--no-pick-skips` false, both is an error `choose one of --pick-skips and --no-pick-skips`.

- [ ] **Step 1: Write the failing tests** in `tests/pick-phases.test.ts` (use `newJob` from `src/flow-new-job.ts` with `DEFAULTS` and `tempDir` as `tests/skip-phases.test.ts` does):

```ts
test("phasesToAsk: the phases still open, and none for a job that may not skip", () => {
	assert.deepEqual(phasesToAsk({ ...base, pickSkips: true }), ["plan", "review"]);
	assert.deepEqual(phasesToAsk({ ...base, pickSkips: true, skipPlan: true }), ["review"]);
	assert.deepEqual(phasesToAsk({ ...base, pickSkips: true, ci: {} }), []);
	assert.deepEqual(phasesToAsk({ ...base, pickSkips: true, plain: true }), []);
	assert.deepEqual(phasesToAsk({ ...base, pickSkips: true, issue: 7 }), [], "someone else's issue");
	assert.deepEqual(phasesToAsk(base), [], "switch off");
});
test("parsePhases: a phase not asked, a non-boolean skip and a missing why are problems", () => {
	const r = parsePhases({ plan: { skip: "yes", why: "x" }, review: { skip: true, why: "" }, extra: {} }, ["plan", "review"]);
	assert.equal(r.phases, undefined);
	assert.equal(r.problems.length, 3);
});
test("applyPhases only adds a skip, and drops a review skip when the push approval is skipped", () => {
	const job = newJob("t", repo, DEFAULTS, { skipPushApproval: true }, home);
	assert.match(applyPhases(job, { plan: { skip: true, why: "a" }, review: { skip: true, why: "b" } }) ?? "", /push approval is skipped too/);
	assert.deepEqual([job.skipPlan, job.skipReview], [true, undefined]);
	const kept = newJob("t", repo, DEFAULTS, { skipPlan: true }, home);
	applyPhases(kept, { plan: { skip: false, why: "c" } });
	assert.equal(kept.skipPlan, true, "a skip is never turned off");
});
test("pickSkipsArg", () => { /* [] -> undefined; --pick-skips -> true; --no-pick-skips -> false; both -> throws */ });
```

- [ ] **Step 2: Run** `node --import ./tests/setup.ts --test tests/pick-phases.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** the module and the two small edits above. `applyPhases` reads `skipsPush` from `src/flow-steps.ts`. Rename nothing.
- [ ] **Step 4: Run** the test file again. Expected: PASS. Then `npm run typecheck`. Expected: no output.
- [ ] **Step 5: Commit** the ADR, the module, the test. Message: `Picker decides the plan and review skips: the rules and ADR 0046`, body says why (one place decides, crew keeps the safety rules).

---

### Task 2: The picker asks and crew applies

**Files:**
- Modify: `src/types.ts` (`Job.pickSkips?: boolean` with a one-line doc; `picks.phases?: PickedPhases`; `import type { PickedPhases } from "./pick-phases.ts"`; net about +4 lines)
- Modify: `src/model-picks.ts` (`parsePicks` takes `ask: Phase[] = []` as a 4th parameter and returns `phases` and the phase problems; the `phases` key is never "was not asked" when `ask` has phases; `pickedWhy` for the picker role with no `pickMode` and `job.pickSkips` says "The picker decides the plan and review skips.")
- Modify: `src/prompts.ts` (`PickFacts.phases?: Phase[]`; `pickerPrompt` adds `phasePromptLines(...)` after the role lines and `phaseExample(...)` as the `phases` key of the example JSON; with no role, it leaves out the `pickRule` sentence and the "Copy each model exactly" sentence; net at most +4 lines, the rest lives in `src/pick-phases.ts`)
- Modify: `src/flow-pick.ts` (`pickModels`: on the first pick only (`!job.picks && !ranWork(job)`), `ask = phasesToAsk(job)`; return `false` only when no role and no phase is asked; pass `ask` to `pickerPrompt` and `parsePicks`; after the answer call `applyPhases(job, answer.phases)` and add its note to `problem`; save `phases` on `job.picks`; set `lists` only when `choices` is not empty, so a phases-only pick adds no `lists`, and "Change pick mode" does not show for it)
- Test: `tests/pick-skips.test.ts` (new; the harness of `tests/model-picker.test.ts`: `tinyCrew`, `ScriptEngine`, `PLAN6`)

**Interfaces:**
- Consumes: `phasesToAsk`, `applyPhases`, `parsePhases`, `phasePromptLines`, `phaseExample` (Task 1).
- Produces: `pickModels` keeps its signature. The tests of this task build the job by hand: `{ ...newJob(...), pickSkips: true }`, because `StartOptions.pickSkips` comes in Task 4. The `crew.start(..., { pickSkips: true })` tests belong to Task 3, which therefore runs after Task 4.

- [ ] **Step 1: Write the failing tests** in `tests/pick-skips.test.ts`, against `pickModels` with a hand-built job and a scripted `runStep`:
  - phases only, no model lists: one picker step; the answer `{ "phases": { "plan": { "skip": true, "why": "a typo" }, "review": { "skip": true, "why": "a typo" } } }` gives `job.skipPlan === true`, `job.skipReview === true`, `job.picks.asked` equal to `[]`, `job.picks.lists === undefined`.
  - lists and phases together: one step answers both; `job.picks.models` and `job.picks.phases` are both set.
  - the prompt: contains `plan:` and `review:` lines and a `"phases"` example; with no role it has no "Pick one of" and no `pickRule` sentence.
  - a job that may not skip (someone else's issue), no lists: `pickModels` returns `false`, no step ran.
  - the picker throws, or answers with no block: `skipPlan` and `skipReview` stay unset and `job.picks.problem` says why.
  - `skipPushApproval` on: the review skip is dropped, `job.picks.problem` contains "push approval is skipped too".
  - a second call on the same job runs nothing (`job.picks` exists).
- [ ] **Step 2: Run** `node --import ./tests/setup.ts --test tests/pick-skips.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the edits listed under Files. Keep `src/prompts.ts` and `src/types.ts` within the budget of the Global Constraints.
- [ ] **Step 4: Run** `tests/pick-skips.test.ts`, `tests/model-picker.test.ts`, `tests/model-picks.test.ts`, `tests/prompts.test.ts`, then `npm run typecheck`. Expected: all PASS (the older picker tests must not change).
- [ ] **Step 5: Commit**: `The picker answers the plan and review skips at its first pick`.

---

### Task 3: The first pick runs before the plan is skipped (do after Task 4)

**Files:**
- Modify: `src/flow-role-step.ts` (extract the `if (!existing && PICK_ROLES.includes(role)) {...}` block of `roleStep` into `export async function pickFirst(d: RoleStepDeps, job: Job, role: Role, cfg: CrewConfig, existing?: Step): Promise<void>`; `roleStep` calls it; behavior unchanged)
- Modify: `src/flow.ts` (line 248, net 0 lines: `if (job.pickSkips) await pickFirst(<the deps `step` builds>, job, "planner", cfg);` on the same line before `if (skipsPlanStep(job)) {...}`; `Flow.step` at line 373 builds the deps with `engineOf`: reuse that, for example by making the deps a private method `deps(job)` that `step` also calls. If this adds lines, move an unrelated block out of `flow.ts` into `src/flow-role-step.ts`.)
- Test: `tests/pick-skips.test.ts` (flow cases)

**Interfaces:**
- Consumes: `pickModels` behavior of Task 2; `StartOptions.pickSkips` of Task 4.
- Produces: after `pickFirst`, `job.skipPlan` and `job.skipReview` are final for the job.

- [ ] **Step 1: Write the failing tests** with `tinyCrew({ picker: [reply], planner: [PLAN6], worker: ["did it"], reviewer: ["Verdict: APPROVE"] })` and `crew.start("Fix a typo", "/repo", { pickSkips: true })`:
  - plan skip answered: engine calls are `["picker", "worker", ...]`, no `"planner"`; the job does not stop at `awaiting_plan_approval`.
  - review skip answered with the plan kept: calls are `["picker", "planner", ...]` with no `"reviewer"` once approved; `job.verdict` stays unset (ADR 0045).
  - both kept: `["picker", "planner", ...]` and a reviewer step runs; no phase skipped.
  - resume: stop the job after the pick (`askToStop`, as `tests/model-picker.test.ts` does), resume it, and count `"picker"` calls: exactly one; `job.skipPlan` still true.
  - `pickSkips` off: no change to today's calls (`["planner"]` with no lists).
- [ ] **Step 2: Run** `node --import ./tests/setup.ts --test tests/pick-skips.test.ts`. Expected: FAIL (the planner runs).
- [ ] **Step 3: Implement** the two edits. Check `wc -l src/flow.ts src/flow-role-step.ts` (at most 400 each).
- [ ] **Step 4: Run** `tests/pick-skips.test.ts`, `tests/flow.test.ts`, `tests/model-picker.test.ts`, `tests/skip-phases.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit**: `Run the first pick before the plan can be skipped`.

---

### Task 4: The switch: setting, flags, job (do before Task 3)

**Files:**
- Modify: `src/settings.ts` (add `"pickSkips"` to `BOOLEANS` and to the `["runTests", "skipPlan", "skipReview"]` list at the owner-update line; net 0 lines; check that a `repos.<folder>` entry with `pickSkips` is refused like `pickMode`)
- Modify: `src/run-options.ts` (`RunFlags` and the result of `resolveRunOptions` get `pickSkips?: true`: `flags.pickSkips ?? settings.pickSkips`, never with `strict` (crew-plain); refuse `flags.pickSkips` with `flags.skipPlan === false || flags.skipReview === false`, and the same with `pickSkips` from the settings: message `--no-skip-plan and --no-skip-review pin a phase, so they cannot go with Pick skips: use --no-pick-skips`)
- Modify: `src/cli.ts` (`RUN_FLAGS` gets `--pick-skips` and `--no-pick-skips`; `runArgs` reads `pickSkipsArg(args)` and returns `pickSkips`; the usage line names the flag; `crew run --ci` refuses it as it refuses `--pick-mode`; net +1 line)
- Modify: `src/flow-new-job.ts` (`StartOptions.pickSkips?: boolean`; `...(opts.pickSkips && !opts.ci && process.env.CREW_PI_NO_EXTENSIONS !== "1" ? { pickSkips: true } : {})` in the job; the `plain` field is the same test as the one that sets `plain: true`)
- Test: `tests/settings.test.ts`, `tests/cli.test.ts`, `tests/skip-phases.test.ts` (add cases to each file)

**Interfaces:**
- Consumes: `pickSkipsArg` (Task 1).
- Produces: `crew run "task" --pick-skips` starts a job with `job.pickSkips === true`; `settings.json` `{ "pickSkips": true }` does the same for a new local job; `--no-pick-skips` beats the setting.

- [ ] **Step 1: Write the failing tests:** `runArgs(["task", "--pick-skips"]).pickSkips === true`; `--pick-skips --no-pick-skips` throws; `--pick-skips --no-skip-plan` throws; `newJob(..., { pickSkips: true }, home).pickSkips === true`; the same with `ci: {}` gives `undefined`; a settings file `{ "pickSkips": true }` round-trips through `readSettings` and `writeSettings`; `{ "repos": { "<folder>": { "pickSkips": true } } }` is refused.
- [ ] **Step 2: Run** the three test files. Expected: FAIL.
- [ ] **Step 3: Implement** the edits. Run `wc -l` on every file touched.
- [ ] **Step 4: Run** `tests/settings.test.ts tests/cli.test.ts tests/skip-phases.test.ts` and `tests/pick-skips.test.ts` (Task 2). Expected: PASS. `npm run typecheck`.
- [ ] **Step 5: Commit**: `Add the Pick skips switch: setting, flags and the job's copy`.

---

### Task 5: Board and list runs carry the switch

**Files:**
- Modify: `src/board-cli.ts` (`--pick-skips` and `--no-pick-skips` beside `pickModeArg`; the same refusals as Task 4; return `pickSkips` in the options object)
- Modify: `src/board.ts` (`BoardJobOptions.pickSkips?: boolean`, passed to `crew.start` where `pickMode` is; net 0 lines: move a block out if needed)
- Modify: `src/list-state.ts` (`ListRun.pickSkips?: boolean`), `src/list-run.ts` (save it on the run file at creation; pass `pickSkips` with `pickMode` at the `startListIssue` call; net at most +1 line)
- Test: `tests/board.test.ts`, `tests/list-run.test.ts`

**Interfaces:**
- Consumes: `StartOptions.pickSkips` (Task 4).
- Produces: `crew board --issue N --pick-skips`, `--issues ... --pick-skips` and `--auto --pick-skips` start jobs with `pickSkips`; a list run keeps it after a resume of the run.

- [ ] **Step 1: Write the failing tests:** `board.test.ts`: a board job started with `{ pickSkips: true }` has `job.pickSkips` (a job on someone else's issue still saves it, but `phasesToAsk` returns `[]` for it); `list-run.test.ts`: `ListRun.pickSkips` is saved at creation and the run's later jobs get it after `resumeListRun`.
- [ ] **Step 2: Run** both files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both files plus `tests/list-panel.test.ts`. Expected: PASS. `npm run typecheck`.
- [ ] **Step 5: Commit**: `Board and list runs carry Pick skips`.

---

### Task 6: The panel server

**Files:**
- Modify: `src/panel/run-args.ts` (`export function pickSkipsArgs(v: unknown, ci = false): string[]`: `[]` when `v` is undefined, a boolean check, throws `pickSkips is for local jobs: ...` with `ci`, returns `["--pick-skips"]` or `["--no-pick-skips"]`)
- Modify: `src/panel/runner.ts` (`FIELDS` and `ActionRequest.pickSkips?: boolean`; allowed for `run`, `board` and `list` only, like `pickMode`; `run` and `board` pass `...pickSkipsArgs(r.pickSkips, ci)`; net at most +3 lines, the rest is in `run-args.ts`; refuse `pickSkips` with `profile === "crew-plain"`)
- Modify: `src/panel/list-command.ts` (`listCommand` and `boardIssueCommand` add `...pickSkipsArgs(r.pickSkips)`; a `listRun` request goes alone, so add `pickSkips` to its "goes alone" check only if `pickMode` is there)
- Modify: `src/panel/pi.ts` (`panelDefaults` returns `pickSkips: boolean`, from the settings)
- Test: `tests/panel-runner.test.ts`, `tests/panel-phase-skips.test.ts`, `tests/panel-pi.test.ts`

**Interfaces:**
- Consumes: Task 4 and 5 flags.
- Produces: `POST /api/run` with `{ action: "run", pickSkips: true }` builds `["run", ..., "--pick-skips"]`; `/api/config` has `pickSkips`.

- [ ] **Step 1: Write the failing tests:** the argument lists above; `pickSkips: true` with `ci: true` throws; with `profile: "crew-plain"` throws; with `action: "approve"` throws `pickSkips is only allowed for run, board and list`; `panelDefaults(home).pickSkips` follows the settings.
- [ ] **Step 2: Run** the three files. Expected: FAIL.
- [ ] **Step 3: Implement.** `wc -l src/panel/runner.ts` (at most 400).
- [ ] **Step 4: Run** the three files and `tests/panel-flags.test.ts`. Expected: PASS. `npm run typecheck`.
- [ ] **Step 5: Commit**: `The panel's server side passes Pick skips`.

---

### Task 7: The panel UI

**Files:**
- Modify: `src/panel/ui/phase.js` (new pure helpers: `pickSkipsRow(pre, on, { disabled })`: one switch row `<pre>-pick-skips`, label "Let the AI decide", help "The model picker decides, for each job, if the planner and reviewer steps are skipped.", warning text when on "The picker may skip the planner or the reviewer for a small job. A review is never skipped when the push approval is skipped."; `pickSkipsDefault = (settings) => !!settings.pickSkips`)
- Modify: `src/panel/ui/composer.js` (New job, Options: the row; when it is on, the two `phaseRows` switches are disabled and unchecked, and `phaseNotice` shows the row's warning instead; the request sends `pickSkips: true` only when on and never with `ci`, and sends no `skipPlan` or `skipReview` then), `src/panel/ui/board.js` (Start job sheet: same; the Auto-pick sheet `b-`: the row), `src/panel/ui/list.js` (Run a list sheet: the row), `src/panel/ui/settings.js` and `src/panel/ui/model-choices.js` (Settings, Models: the row under "Pick for"; saved as `pickSkips` with `changedSwitch`; disabled in a folder scope; add `pick-skips` to the `perFolder` exclusion regex)
- Modify: `src/panel/ui/pick-mode.js` (`pickerOut`: a `phases` entry renders as two lines, "Plan: skipped (why)" / "Review: kept (why)", not as a role row; a missing `model` no longer prints an empty `<code>`)
- Modify: `src/panel/ui/sw.js` (bump the cache version, as the commit of ADR 0045 did)
- Test: `tests/panel-ui.test.ts`, `tests/panel-pick-mode.test.ts`, `tests/panel-phase-skips.test.ts`

**Interfaces:**
- Consumes: `/api/config` `pickSkips` (Task 6); the request field `pickSkips`.
- Produces: the rows above, with ids `nj-pick-skips`, `si-pick-skips`, `b-pick-skips`, `list-pick-skips`, `s-pick-skips`.

- [ ] **Step 1: Write the failing tests:** `pickSkipsRow("nj", true)` has `role="switch"`, `checked`, and the warning text; `pickerOut` of a block with `phases` gives the two lines and no empty `<code>`; the composer's request body helper (extract it if the composer has none) sends `pickSkips: true` and no `skipPlan` when the row is on; sends nothing for a CI job.
- [ ] **Step 2: Run** the three files. Expected: FAIL.
- [ ] **Step 3: Implement** the UI. Invoke `ui-ux-pro-max:ui-ux-pro-max` first (the user's rule for UI work); keep the existing switch markup and classes.
- [ ] **Step 4: Run** the three files, then `npm run test:ui` (needs Playwright through `NODE_PATH`; if it skips, say so in the report) and open the panel with the New job Options sheet to see the row.
- [ ] **Step 5: Commit**: `Panel: the Let the AI decide switch for the plan and review skips`.

---

### Task 8: Docs, changelog, full check

**Files:**
- Modify: `CHANGELOG.md` (one line under `## [Unreleased]`), `docs/handbook/cli.md` (the two flags), `docs/handbook/configuration.md` (the setting), `docs/handbook/code-reference.md` (every new export of `src/pick-phases.ts`, `pickFirst`, `pickSkipsArgs`, the UI helpers), `docs/handbook/how-it-works.md` (the first pick decides the phases), `docs/handbook/panel.md`, `docs/handbook/panel-api.md` (`pickSkips` field and `/api/config`), `docs/adr/0037-model-picker.md` (one line at the end: "Update 2026-11-21: ADR 0046 lets the first pick decide the plan and review skips.")
- Test: `tests/docs.test.ts`, `tests/repo-hygiene.test.ts`

- [ ] **Step 1: Write the docs.** Plain prose, ASD-STE100 style like the neighbors.
- [ ] **Step 2: Run** `npm run typecheck` and `npm test`. Expected: all PASS, 0 fail. If a file is over 400 lines, `tests/repo-hygiene.test.ts` names it: move code out, never raise the limit.
- [ ] **Step 3: Exercise the flow for real** (the user's rule 14): with a throwaway repo, run `crew run "Fix a typo in README" --repo <tmp> --pick-skips` using `CREW_E2E_PI=<path to pi>` if Pi is installed (`tests/e2e.test.ts` shows the pattern); read the job file: `picks.phases` and the step list (no `planner` step when the plan was skipped). If Pi is missing, say so in the report and rely on the `tinyCrew` flow tests of Task 3.
- [ ] **Step 4: Review the diff** (`git diff main...`): no debug code, no TODO, no secret; `git diff --stat` matches the files named here.
- [ ] **Step 5: Commit** the docs: `Document Pick skips (ADR 0046)`. Open the PR to `main` only when the user says so.
