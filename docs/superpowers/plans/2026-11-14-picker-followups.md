# Model picker follow-ups (#356, #353, #354) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the three follow-ups of the model picker (ADR 0037): no Skill tool for tool-less Claude Code steps (#356), per-folder `modelChoices` (#353), and a `crew bench --picker` arm (#354).

**Architecture:** Three independent PRs, in this order. #356 is one root-cause change in the Claude Code engine (`claudeTools` and `runStep`), so the picker and the judge both get it. #353 lays a folder's lists over the global ones in `settingsConfigFor`, the one place every caller (flow, gate proof, CLI, panel) reads the config from. #354 adds one optional picker step before the bench replay's planner, with the same pure helpers the flow uses (`routableChoices`, `pickerPrompt`, `parsePicks`, `applyPicks`, `stepModel`).

**Tech Stack:** TypeScript on Node type stripping, `node:test`. No new dependency.

**Spec:** GitHub issues #356, #353, #354 and `docs/adr/0037-model-picker.md`.

## Global Constraints

- No source file over 400 lines (`tests/repo-hygiene.test.ts`). `src/settings.ts` is at 395, `src/engines/claude.ts` at 392, `src/bench.ts` at 371: change lines in place, add as few as you can.
- No `any`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`. Do not loosen `tsconfig.json`.
- Every change: one line under `## [Unreleased]` in `CHANGELOG.md`.
- `docs/handbook/code-reference.md` must name every export (`tests/docs.test.ts`).
- ADR rule: #356 changes the engine. Add a dated "Update" section to `docs/adr/0037-model-picker.md` in the same PR (precedent: `docs/adr/0002-local-sandbox.md`).
- `modelChoices` never comes from `.crew.json` (`src/config.ts:235` stays).
- Commits say why. No attribution lines. Never `--no-verify`.
- Before work on each issue: `gh issue edit <n> --add-assignee @me`. One branch and one PR per issue.
- Checks before each PR: `npm test` and `npm run typecheck` pass.

## Review Focus

1. A tool-less step on Claude Code with a user allowlisted skill (`claude.skills`) whose source folder is bad: today `allowedSkills` refuses the step. After Task 1 a picker or judge step loads no skills, so it must not read that folder at all. Test in Task 1.
2. A folder list with a role the global lists do not have, and the reverse: the merge is per role, not whole-object. Test in Task 2.
3. Gate proof with folder lists: `configModels` must see the folder's entries, or a pick runs on a model the proof never saw. Test in Task 2.
4. `crew bench --picker` when a cap or a changed checkout hits during the picker step: `BudgetExceeded` and `RealRepoTouched` must still end the run (do not reuse `pickModels`: its catch-all would swallow them). Test in Task 3.
5. Bench picker arm where the worker and the reviewer pick the same model: the review must move off it as the flow does (#181, `stepModel`), unless `allowSameModelReview`. Test in Task 3.

---

### Task 1: #356 — tool-less Claude Code steps get no Skill tool

**Root cause:** `claudeTools([])` returns `["Skill"]` (`src/engines/claude.ts:80-84`). Then `runStep` copies every role skill and checks each one's `allowed-tools` against `["Skill"]` (`checkSkillFile`, `src/engines/claude-skills.ts:120`). A role skill that names `Read` refuses the step. Callers with `tools: []`: the picker (`ALLOWED_TOOLS.picker`, `src/config.ts:84`) and the judge (`src/flow-judge.ts:154`). One fix in the engine covers both.

**Facts checked:** local `claude --help` says for `--tools`: `Use "" to disable all tools`. `SAFE_ARG` (`src/config.ts:133`) does not match `""`, so `claudeArgs` must allow the empty value for `--tools` only.

**Files:**
- Modify: `src/engines/claude.ts:80-84` (`claudeTools`), `:107-121` (`claudeArgs` arg check), `:217-221` (`runStep`: `names`, `extra`), `:295-299` (`system.md` lines)
- Test: `tests/claude-engine.test.ts` (near `:1063` and `:464`)
- Docs: `docs/adr/0037-model-picker.md` (Update section), `docs/handbook/` page that lists the Claude Code tools (grep `Skill` in `docs/handbook/`), `CHANGELOG.md`

**Interfaces:**
- Produces: `claudeTools(tools: readonly string[]): string[]` returns `[]` for `[]`; otherwise unchanged (`...mapped, "Skill"`).

- [ ] **Step 1: Write the failing tests** in `tests/claude-engine.test.ts`

```ts
test("a step with no crew tools gets no Claude Code tool, not even Skill (#356)", () => {
	assert.deepEqual(claudeTools([]), []);
	const args = claudeArgs({ session: "s", resume: false, model: "anthropic/claude-haiku-5-5:low", tools: [], dir: "/tmp/x", budgetUsd: 1 });
	assert.equal(args[args.indexOf("--tools") + 1], "");
});

test("a tool-less step loads no skills: a role skill whose allowed-tools names Read does not refuse it (#356)", async () => {
	// skills(dir, "allowed-tools: Read\n") as in the :464 test; req({ role: "picker", tools: [], skillsDir })
	// assert: runStep resolves; the step's plugin skills folder had no skill; system.md has no "Skill tool" line and says "Your tools: none."
	// also with claude: { skills: ["user:missing"] }: resolves (allowedSkills is not read for a tool-less step)
});
```

Keep the `:1063` assertions for non-empty lists unchanged.

- [ ] **Step 2: Run them, expect FAIL**

Run: `node --test tests/claude-engine.test.ts`
Expected: FAIL: `claudeTools([])` gives `["Skill"]`; the second test rejects with `names \`allowed-tools\` in its front matter beyond this step's tools (Read)`.

- [ ] **Step 3: Implement**
  - `claudeTools`: return `[]` when `tools` is empty.
  - `claudeArgs`: the safety check accepts `""` only when the previous arg is `--tools`.
  - `runStep`: when `req.tools.length === 0`, `names = []` and `extra = []` (do not call `skillNames` or `allowedSkills`). Keep `checkSkills(source, [], req.cwd)`.
  - `prepare` / `system.md`: "Your tools: none." when the list is empty; leave out the "load it with the Skill tool" line when `skills` is empty.

- [ ] **Step 4: Run, expect PASS**

Run: `node --test tests/claude-engine.test.ts && npm run typecheck`
Expected: PASS. With `claude` on PATH the flag-contract test also passes.

- [ ] **Step 5: Real run (issue asks for it)**

With a Claude Code login: set `modelChoices` in `~/.crew/settings.json` (two `anthropic/...` models for `worker`), `crew run --engine claude "<small task>"` on a scratch repo. Expected: the job's `picks` has no `problem`, and the picker step's `modelWhy` names the pick. No login: say so in the PR and leave the issue's real-run box open. Do not claim it ran.

- [ ] **Step 6: Docs and commit**

ADR 0037 Update section (date, #356): tool-less steps (picker, judge) run on Claude Code with `--tools ""`, no skills. CHANGELOG line. Then:

```bash
git add src/engines/claude.ts tests/claude-engine.test.ts docs/adr/0037-model-picker.md CHANGELOG.md docs/handbook
git commit -m "Claude Code: no Skill tool for a step with no crew tools (#356)" -m "A role skill whose allowed-tools named more than Skill refused every picker and judge step, so jobs ran without picks."
```

---

### Task 2: #353 — `repos.<folder>.modelChoices`

**Decision:** A folder's lists replace the global list **per role**: `{ ...global, ...folder }`. Settings-only. The panel keeps saving the global lists (#352 behavior stays). `.crew.json` never sets them. A folder cannot turn the picker off (not asked; add when a person needs it).

**Files:**
- Modify: `src/settings-models.ts:23-35` (`checkModelChoices` gets a message prefix)
- Modify: `src/settings.ts:90-103` (`RepoSettings.modelChoices`, one line with its doc), `:209` (allowed repo keys), one new check line after `:212`, `:393` (`settingsConfigFor` merge)
- Modify: `src/panel/health.ts:96-102` (`configuredProviders`: folder lists count)
- Test: `tests/settings.test.ts:411-445`, the `configuredProviders` test file (grep `configuredProviders` in `tests/`)
- Docs: `docs/handbook/configuration.md` (the `repos` keys and `modelChoices`), ADR 0037 (Consequences: "per-folder lists come later" → done), `docs/handbook/code-reference.md` only if a signature line there names `checkModelChoices`'s parameters, `CHANGELOG.md`

**Interfaces:**
- Produces: `checkModelChoices(v: unknown, prefix?: string): Partial<Record<Role, string[]>>`. `prefix` default `""`, put before every message (`"repos: /w/app: "`).
- Produces: `RepoSettings.modelChoices?: Partial<Record<Role, string[]>>`.
- `settingsConfigFor(home)(repo, base).modelChoices` = per-role merge of global and `repoEntry(s, base)?.modelChoices`, absent when empty.

- [ ] **Step 1: Write the failing tests** in `tests/settings.test.ts`
  - Replace the `/cannot be set for one folder/` assertion (`:422`) with: `checkSettings({ repos: { [app]: { modelChoices: { worker: ["a/b", "a/c"] } } } })` keeps the list; `{ worker: ["a/b"] }` there throws `/repos: .*app: modelChoices: worker needs two models/`.
  - `test("a folder's lists replace the global list per role (#353)")`: global `{ worker: W, reviewer: R }`, folder `{ worker: W2, planner: P }` → `settingsConfigFor(home)(app).modelChoices` deepEqual `{ worker: W2, reviewer: R, planner: P }`; another folder gets `{ worker: W, reviewer: R }`; folder lists only, no global → that folder has them, another has `undefined`.
  - Same test: `.crew.json` in `app` with `modelChoices` changes nothing.
  - Same test: `configModels(settingsConfigFor(home)(app))` includes every entry of `W2` and `P` (Review Focus 3).
  - Health test: `configuredProviders({ repos: { [app]: { modelChoices: { worker: ["zai/glm-5.3", "openai/gpt-6-sol"] } } } }, false)` includes `"zai"` and `"openai"`.

- [ ] **Step 2: Run, expect FAIL**

Run: `node --test tests/settings.test.ts`
Expected: FAIL with `repos: modelChoices cannot be set for one folder`.

- [ ] **Step 3: Implement**
  - `checkModelChoices`: prefix param.
  - `checkSettings`: add `"modelChoices"` to the repo key list; `if (entry.modelChoices !== undefined) checkModelChoices(entry.modelChoices, \`repos: ${repo}: \`)`.
  - `settingsConfigFor`: build `{ ...s.modelChoices, ...repoEntry(s, base)?.modelChoices }`; spread it as `modelChoices` only when it has a key. Stay at or under 400 lines.
  - `configuredProviders`: `picks` is true when the global lists or any folder's lists exist; add every folder's list entries to `models`.

- [ ] **Step 4: Run, expect PASS**

Run: `npm test && npm run typecheck`
Expected: PASS, including `tests/repo-hygiene.test.ts` (line limit) and `tests/docs.test.ts`.

- [ ] **Step 5: Real check**

Put a folder list in a scratch `settings.json` (`CREW_HOME=<tmp>`), start the panel and open Settings for that folder: the page loads, and the Health page's Provider logins row names the folder list's providers. Then `crew run` in that folder: the picker prompt lists the folder's models.

- [ ] **Step 6: Docs and commit**

```bash
git commit -m "Settings: model picker lists per folder (#353)" -m "A folder with another stack needs other picks. A folder's list replaces the global one for that role; settings.json only, never .crew.json."
```

---

### Task 3: #354 — `crew bench --picker`

**Decision:** One arm per run. `crew bench --picker` replays with the picker on; a plain `crew bench` is the fixed-models arm (as today). Compare two runs on the same `--jobs`: ADR 0027's rule (a change wins only with no more than 25% extra cost) is applied on the two totals lines. Two arms in one run would double the spend and change the `BenchRun` shape; add it when two separate runs prove too noisy. The panel's Run benchmark (#228) stays fixed-models.

**Also fixed here:** the bench never applied #181 (`stepModel`) to the reviewer. The picker arm makes worker == reviewer likely, so the replay now picks the reviewer's model with `stepModel`, as the flow does. On the fixed arm this changes results only where the settings give the worker and the reviewer one model.

**Files:**
- Modify: `src/bench.ts` (`BenchRun`, `BenchJob`, `BenchSide`, `BenchTotals`, `benchTotals`, `replayJob`, `Bench.run`, `Bench.replay`, `formatBench`). Must stay under 400 lines.
- Modify: `src/stats-cli.ts:42-75` (`benchMain`: parse `--picker`, refuse it without lists, pass it on)
- Modify: `src/cli.ts:83` (usage line) — Tier 1 file
- Test: `tests/bench.test.ts`
- Docs: `docs/handbook/cli.md` (`crew bench`), the handbook page that documents the bench (grep `crew bench`), ADR 0037 Consequences ("`crew bench` cannot measure the picker yet" → `--picker`), `CHANGELOG.md`

**Interfaces:**
- Consumes: `routableChoices(cfg, job)` and `parsePicks(text, choices)` from `src/model-picks.ts`; `pickerPrompt(job, choices, allowSameModelReview)` from `src/prompts.ts`; `applyPicks(cfg, job)` from `src/config.ts`; `stepModel(job, role, cfg)` from `src/review-model.ts`. With Task 2 merged, `configFor(repo, repo).modelChoices` already holds folder lists.
- Produces:
  - `Bench.run(jobs: Job[], cap: number, o?: { picker?: boolean }): Promise<BenchRun>`
  - `BenchRun.picker?: true`
  - `BenchJob.picks?: Job["picks"]` (the saved answer, `problem` included)
  - `BenchSide.pickerCost?: number` (bench side only; also inside `cost`)
  - `BenchTotals.pickerCost: number`
  - `benchMain` accepts `--picker`.

- [ ] **Step 1: Write the failing tests** in `tests/bench.test.ts` (use `setUp` with a `picker` reply queue; `cfg` = `DEFAULTS` plus `modelChoices: { worker: [A, B] }`)
  - `test("--picker: one picker step before the planner; its picks run the worker; its cost is in the job's cost and in pickerCost (#354)")`: picker reply is a `crew-picks` block picking `B` for `worker`. Assert `engine.calls[0].role === "picker"`, `engine.calls[0].tools` deepEqual `[]`, the worker call's `model === B`, `run.picker === true`, `run.jobs[0].picks.models.worker === B`, `run.jobs[0].bench.pickerCost === 0.2`, `run.totals.bench.pickerCost === 0.2`.
  - `test("--picker: an unusable answer keeps the role models and records why; the job still replays")`: reply `"no block"` → worker model is `DEFAULTS.models.worker`, `picks.problem === "no crew-picks block"`, status `ok`.
  - `test("--picker: no list for the job: no picker step, fixed models")`: cfg without `modelChoices` → no call with role `picker`, `picks` undefined.
  - `test("without --picker no picker step runs, even with lists")`.
  - `test("a picked worker model for the reviewer: the review moves off it (#181); allowSameModelReview keeps it")` (Review Focus 5): lists `{ worker: [A, B], reviewer: [B, C] }`, picks B for both → reviewer call's model is not B; with `allowSameModelReview: true` it is B.
  - `test("the cap during the picker step still ends the run over budget")` (Review Focus 4): cap below `STEP_RESERVE_USD` + the picker's reply cost → `run.status === "over_budget"`. Same pattern for a picker reply that writes into the person's checkout → the run stops (as the `:247` test).
  - `benchMain`: `--picker` with no `modelChoices` in settings (global or any folder) throws `/--picker needs modelChoices in settings.json/` before any spend; the unknown-argument message lists `--picker`.

- [ ] **Step 2: Run, expect FAIL**

Run: `node --test tests/bench.test.ts`
Expected: FAIL: no `picker` call; `unknown argument --picker`.

- [ ] **Step 3: Implement**
  - `replayJob`: also carry `engine: j.engine` (so `routableChoices` leaves out the levels Claude Code refuses).
  - `replay`, before the planner: if `o.picker`, `choices = routableChoices(cfg, t)`; with any role, run `step("picker", pickerPrompt(t, choices, cfg.allowSameModelReview))` with `model: cfg.models.picker`, `tools: cfg.tools.picker`. A thrown `BudgetExceeded` or `RealRepoTouched` goes up as today; any other error becomes `t.picks = { asked, models: {}, why: {}, problem: "the picker step failed: <message, 200 chars>" }`. Else `t.picks = { asked, ...parsePicks(res.text, choices) }`. Save `r.picks` and `r.bench.pickerCost`.
  - Role models after that: `const picked = applyPicks(cfg, t)`; planner and worker use `picked.models[role]`; the reviewer uses `stepModel({ steps: <one worker Step with the worker's model> }, "reviewer", picked).model`. Widen `step`'s `role` to include `"picker"`.
  - `r.models` records the models the replay used, after picks.
  - `benchTotals`: sum `pickerCost` (0 when absent). `formatBench`: the run line says `picker on` when `run.picker`; a job line `    picks:  worker <model> (<why>)` or `    picks:  none (<problem>)`; the bench totals line adds `, picker $x.xx` when above 0.
  - `benchMain`: accept `--picker`; refuse it when the settings have no `modelChoices` globally or in any `repos` entry (benchMain gets that fact through `deps`, as it gets `bench`); pass `{ picker: true }` to `run`. The printed plan says `with the model picker`.

- [ ] **Step 4: Run, expect PASS**

Run: `npm test && npm run typecheck`
Expected: PASS, line limit included.

- [ ] **Step 5: Real check**

With lists set and at least one finished local job: `crew bench --last 1 --picker` (no `--yes`) prints the plan with the picker and spends nothing. With `--yes` and a small `--cost-cap`, the output has a `picks:` line, and the saved `<CREW_HOME>/bench/<id>.json` has `picker: true` and `pickerCost`. No spend allowed or no jobs: say so in the PR.

- [ ] **Step 6: Docs and commit**

Handbook: how to compare the picker with fixed models (`crew bench --jobs a,b,c`, then `crew bench --jobs a,b,c --picker`, compare totals by ADR 0027's 25% rule).

```bash
git commit -m "crew bench --picker: measure the model picker against fixed models (#354)" -m "ADR 0027's rule could not be applied to the picker: the bench always ran cfg.models. The replay now applies #181 to the reviewer too, as a job does."
```

---

## Assumptions and unknowns

| Item | State |
| --- | --- |
| `--tools ""` disables all Claude Code tools | Verified in local `claude --help`. CI's pinned 2.1.322 is checked by the flag-contract test. |
| A real Claude Code job with `modelChoices` (#356) | Unknown: needs a Claude Code login. Task 1 Step 5 says what to report without one. |
| Bench test reply cost is 0.2 per step (`BenchEngine`) | Read in `tests/bench.test.ts:59`. |
| `src/bench.ts` is Tier 2 (ADR 0025) | Applies by crew's settings, not the repo. The PR body says `Tier 2: src/bench.ts` if the owner's list has it. |

## Rollback

Each task is one PR. Revert that PR. No data migration: the new keys are optional. An old crew refuses `repos.<folder>.modelChoices` with a clear message (`cannot be set for one folder`), so roll back Task 2 only after that key is out of `settings.json`.
