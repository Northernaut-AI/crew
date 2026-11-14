# Model Picker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An opt-in mode where one cheap AI call per job picks the model and reasoning level of the planner, worker and reviewer from lists the owner sets.

**Architecture:** A new `picker` role runs one tool-less step at the job's first planner, worker or reviewer step (`roleStep`). It answers one `crew-picks` JSON block. Crew checks each pick against the owner's `modelChoices` list, saves the result on the job (`job.picks`), and `jobConfig` lays the picks over the role models. Every later step, round, resume, the judge and the #181 reviewer rule read the picked models through `jobConfig`, so there is no second call.

**Tech Stack:** TypeScript on Node type stripping, `node:test`. No new dependency.

**Spec:** This conversation (approach A, chosen by the owner, "it should be cheap") and ADR 0037, which Task 1 writes. The ADR is the spec of record.

## Global Constraints

- Off unless crew's `settings.json` has `modelChoices`. Never read from `.crew.json` (a worker can write it). Never in a CI job.
- `modelChoices`: keys only `planner`, `worker`, `reviewer`; each value 2 to 6 distinct model names that pass `validModelName`. One name is refused: "use models.<role> for one model".
- At most one picker step per job. Its result is saved on the job before the next step starts.
- No call when no role is left to pick: no list, or the person's `--model` names every listed role, or `job.picks` exists.
- A pick must equal one list entry exactly (level included). Anything else is dropped for that role.
- Precedence: `--model` (job.models) > pick > settings / `.crew.json` / `startModels`.
- A picked role's fallback becomes the role's own (unpicked) model; when the two are the same model, the role keeps its old fallback.
- A picker failure (throw, failed step, bad answer) never stops a job: the roles keep their own models and the step's `modelWhy` says why.
- Picker step: no tools, default model `anthropic/claude-haiku-5-5:low`, task text cut to `MAX_PICK_TASK = 4000` characters. Its model and fallback are set like any role: `models.picker`.
- `allowSameModelReview` (settings.json only, boolean, default `false`): `true` turns the #181 swap off, so a review may run on the worker's model as picked or set. The PR body still says so. Never from `.crew.json`.
- The name is "picker", never "router": `RouterEngine` already names the engine split (src/gate-proof.ts).
- No source file over 400 lines. `src/flow.ts` is at 400 and `src/settings.ts` at 399 now: edits there are in-place or need room made first.
- No `any`, `@ts-ignore`, `@ts-expect-error`. Every new export gets a row in `docs/handbook/code-reference.md` in the same task (`tests/docs.test.ts`).
- A line under `## [Unreleased]` in `CHANGELOG.md`. Commits say why, with no attribution lines.

## Review Focus

1. A pick with another spelling of a list entry (no level, other case, extra space): dropped; the role runs on its own model. Test in Task 4.
2. `--model worker=X` with a `worker` list: no worker pick; with every listed role named, no picker call at all. Tests in Tasks 4 and 6.
3. A resume after the picker step: no second picker call, the picked models still apply. Test in Task 6.
4. A pick that is the role's fallback model (any level): no "fallback is its own model" error; the fallback becomes the role's own model. Test in Task 4.
5. Picker throws, fails, or answers no block: the job goes on with the role models and the step says why. Test in Task 6.

---

### Task 1: ADR 0037

**Files:**
- Create: `docs/adr/0037-model-picker.md` (copy `docs/adr/template.md`)

- [ ] **Step 1: Write the ADR.** Context: fixed role models; ADR 0027 found no gain from `:high` for all jobs, which leaves room for a per-job choice. Decision: the Global Constraints above, the `modelChoices` shape, and one call per job. Options not taken: a call before every step (cost), the planner choosing in the plan table (cannot choose its own model), fixed rules (not AI). Consequences: one small step per job that adds to the job's cost; the bench cannot measure the picker yet (follow-up); per-folder lists and the panel come later.
- [ ] **Step 2: Commit.** `git add docs/adr/0037-model-picker.md && git commit -m "ADR 0037: one cheap AI call per job picks role models from the owner's lists"`

### Task 2: `modelChoices` in settings

**Files:**
- Create: `src/settings-models.ts`
- Modify: `src/settings.ts` (move `isPlainObject` and `checkModels` out; key list in `checkSettings`; `CrewSettings` field; `settingsConfigFor`)
- Modify: `src/config.ts` (`CrewConfig.modelChoices`, `PICK_ROLES`, strip in `loadConfig`)
- Test: `tests/settings.test.ts`
- Docs: `docs/handbook/code-reference.md`

**Interfaces:**
- Produces: `PICK_ROLES: Role[]` (= `["planner", "worker", "reviewer"]`) in `src/config.ts`; `CrewConfig.modelChoices?: Partial<Record<Role, string[]>>`; `checkModelChoices(v: unknown): Partial<Record<Role, string[]>>` and `checkModels(v: unknown, where: string): ModelSettings` and `isPlainObject` in `src/settings-models.ts`.

- [ ] **Step 1: Write the failing tests** in `tests/settings.test.ts`:

```ts
test("modelChoices: two to six distinct names for planner, worker or reviewer (ADR 0037)", () => {
	const ok = { modelChoices: { worker: ["anthropic/claude-haiku-5-5:medium", "anthropic/claude-sonnet-5-5:high"] } };
	assert.deepEqual(checkSettings(ok).modelChoices, ok.modelChoices);
	assert.throws(() => checkSettings({ modelChoices: { worker: ["anthropic/claude-sonnet-5-5"] } }), /use models\.worker for one model/);
	assert.throws(() => checkSettings({ modelChoices: { coach: ["a/b", "a/c"] } }), /modelChoices: no role coach/);
	assert.throws(() => checkSettings({ modelChoices: { worker: ["a/b", "a/b"] } }), /twice/);
	assert.throws(() => checkSettings({ modelChoices: { worker: ["a/b", "-x"] } }), /invalid model name/);
	assert.throws(() => checkSettings({ modelChoices: { worker: Array.from({ length: 7 }, (_, i) => `a/m${i}`) } }), /at most 6/);
	assert.throws(() => checkSettings({ repos: { "/w/app": { modelChoices: { worker: ["a/b", "a/c"] } } } }), /cannot be set for one folder/);
});

test("modelChoices reaches the config from settings only, never from .crew.json", () => {
	// home with settings.json { modelChoices: { worker: [...] } }, repo with .crew.json { modelChoices: { worker: ["x/y", "x/z"] } }
	assert.deepEqual(settingsConfigFor(home)(repo).modelChoices, fromSettings);
	assert.equal(loadConfig(repo).modelChoices, undefined);
});
```

Also a test that `updateSettings` (the panel's save) with only `{ fileIssues: false }` keeps `modelChoices`.

- [ ] **Step 2: Run** `node --test tests/settings.test.ts`. Expected: FAIL, `unknown setting: modelChoices`.
- [ ] **Step 3: Implement.** Move `isPlainObject` and `checkModels` to `src/settings-models.ts` unchanged and import them back (this makes the room `settings.ts` needs). Add `checkModelChoices` there with the messages the tests pin. In `settings.ts`: add `"modelChoices"` to the global key list only, a documented `modelChoices?` field in `CrewSettings`, `if (v.modelChoices !== undefined) checkModelChoices(v.modelChoices);`, and `modelChoices` in `settingsConfigFor`'s return next to `houseRules`. In `config.ts`: the field, `PICK_ROLES`, and `delete cfg.modelChoices` next to `delete cfg.houseRules` in `loadConfig`.
- [ ] **Step 4: Rows** for the three moved/new exports in `docs/handbook/code-reference.md`.
- [ ] **Step 5: Run** `node --test tests/settings.test.ts tests/docs.test.ts tests/repo-hygiene.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** `src/settings-models.ts src/settings.ts src/config.ts tests/settings.test.ts docs/handbook/code-reference.md`: "Settings: modelChoices, the lists the model picker may choose from (ADR 0037)".

### Task 3: The `picker` role

**Files:**
- Modify: `src/types.ts:25` (Role union and its doc comment)
- Modify: `src/config.ts` (`ALLOWED_TOOLS.picker = []`, `DEFAULTS.models.picker = "anthropic/claude-haiku-5-5:low"`, `DEFAULTS.tools.picker = []`)
- Modify: `src/flow-steps.ts` (new `ranWork`), `src/flow.ts:241`, `src/sandbox.ts:262`
- Modify: `src/gate-proof.ts:368` (`configModels`)
- Modify: `src/stats.ts:11`, `src/panel/runner.ts:20`, `src/cli.ts:77` (add `picker` to the role lists)
- Test: `tests/settings.test.ts`, `tests/sandbox-default.test.ts`, `tests/combined.test.ts` (or the file that tests `configModels`)

**Interfaces:**
- Produces: Role `"picker"`; `ranWork(job: Pick<Job, "steps">): boolean` in `src/flow-steps.ts`: a step other than the triager's or the picker's exists (neither has bash).
- `configModels(cfg: Pick<CrewConfig, "models" | "fallbacks" | "modelChoices">)` also returns every `modelChoices` entry, so the gate proof at the branch covers any pick.

- [ ] **Step 1: Failing tests.**

```ts
test("the picker has no tools and a small default model", () => {
	assert.deepEqual(ALLOWED_TOOLS.picker, []);
	assert.equal(DEFAULTS.models.picker, "anthropic/claude-haiku-5-5:low");
	assert.equal(checkSettings({ models: { picker: "zai/glm-5.3:low" } }).models?.picker, "zai/glm-5.3:low");
});
test("configModels holds every modelChoices entry (ADR 0037)", () => {
	assert.ok(configModels({ ...DEFAULTS, modelChoices: { reviewer: ["zai/glm-5.3:high", "openai/gpt-6-sol"] } }).includes("zai/glm-5.3:high"));
});
```

And in the sandbox-default tests: a job whose only step is a `picker` step still gets its default sandbox decided at the next step (copy the triager case).

- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** as listed in Files. `flow.ts:241` and `sandbox.ts:262` call `ranWork` in place of the inline triager check; `flow.ts` must stay at 400 lines or fewer.
- [ ] **Step 4: Rows** for `ranWork`; update the `configModels` row.
- [ ] **Step 5: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit**: "A picker role with no tools; the gate proof covers every model it may pick (ADR 0037)".

### Task 4: Picks: parse, apply, explain

**Files:**
- Create: `src/model-picks.ts`
- Modify: `src/types.ts` (`Job.picks`), `src/config.ts` (`applyPicks`, `jobConfig`)
- Test: `tests/model-picks.test.ts`

**Interfaces:**
- Consumes: `PICK_ROLES`, `CrewConfig.modelChoices` (Task 2); `cleanModelText` from `src/issues.ts`; `sameModel`, `validateConfig` from `src/config.ts`.
- Produces:
  - `Job.picks?: { asked: Role[]; models: Partial<Record<Role, string>>; why: Partial<Record<Role, string>>; problem?: string }`
  - `routableChoices(cfg: Pick<CrewConfig, "modelChoices">, job: Pick<Job, "ci" | "models" | "picks">): Partial<Record<Role, string[]>>`: the lists still to pick; `{}` for a CI job, a job with `picks`, or roles the job's `--model` names. `job` also takes `"engine"`: in a `claude` job, entries that run on Claude Code (`runsOnClaudeCode`) with `:off` or `:minimal` are left out, because `claudeModel` refuses those levels. A list left with fewer than 2 entries is not picked.
  - `parsePicks(text: string, choices: Partial<Record<Role, string[]>>): Omit<NonNullable<Job["picks"]>, "asked">`: exactly one ` ```crew-picks ` block (regex as `BLOCK` in `src/flow-triage.ts`, with `crew-picks`), a JSON object of `{ "<role>": { "model", "why" } }`. Keeps each role whose `model` equals a list entry exactly; `why` through `cleanModelText(…, 200)`. Every dropped or missing role adds to `problem` (joined with `; `).
  - `pickedWhy(job: Pick<Job, "picks">, role: Role, model: string): string | undefined`: `the model picker chose it: <why> (ADR 0037)` when `picks.models[role] === model`; `the model picker did not pick (<problem>): the role's own model (ADR 0037)` when the role is in `asked` but not picked; else undefined.
  - `applyPicks(cfg: CrewConfig, job: Pick<Job, "models" | "picks">): CrewConfig` in `src/config.ts`, idempotent; `jobConfig` calls it last.

- [ ] **Step 1: Failing tests** in `tests/model-picks.test.ts`:

```ts
const choices = { worker: ["anthropic/claude-haiku-5-5:medium", "anthropic/claude-sonnet-5-5:high"], reviewer: ["openai/gpt-6-sol", "zai/glm-5.3:high"] };
const answer = (o: object) => "ok\n```crew-picks\n" + JSON.stringify(o) + "\n```\n";

test("keeps exact list entries only", () => {
	const p = parsePicks(answer({ worker: { model: "anthropic/claude-haiku-5-5:medium", why: "one small file" }, reviewer: { model: "openai/gpt-6-sol", why: "x" } }), choices);
	assert.deepEqual(p.models, { worker: "anthropic/claude-haiku-5-5:medium", reviewer: "openai/gpt-6-sol" });
	const q = parsePicks(answer({ worker: { model: "anthropic/claude-haiku-5-5", why: "no level" }, reviewer: { model: "openai/gpt-6-sol", why: "x" } }), choices);
	assert.deepEqual(q.models, { reviewer: "openai/gpt-6-sol" });
	assert.match(q.problem ?? "", /worker/);
});
test("no block, two blocks, bad JSON: no picks and a problem", () => {
	for (const t of ["none", answer({}) + answer({}), "```crew-picks\n{oops\n```"]) {
		const p = parsePicks(t, choices);
		assert.deepEqual(p.models, {});
		assert.ok(p.problem);
	}
});
test("routableChoices: not in CI, not twice, not over --model", () => {
	const cfg = { modelChoices: choices };
	assert.deepEqual(Object.keys(routableChoices(cfg, { models: { worker: "a/b" } })), ["reviewer"]);
	assert.deepEqual(routableChoices(cfg, { ci: true } as Job), {});
	assert.deepEqual(routableChoices(cfg, { picks: { asked: [], models: {}, why: {} } }), {});
});
test("routableChoices: a claude job drops levels Claude Code refuses", () => {
	const cfg = { modelChoices: { worker: ["anthropic/claude-haiku-5-5:minimal", "anthropic/claude-sonnet-5-5", "zai/glm-5.3:minimal"] } };
	assert.deepEqual(routableChoices(cfg, { engine: "claude" }).worker, ["anthropic/claude-sonnet-5-5", "zai/glm-5.3:minimal"]); // zai runs on Pi
	assert.equal(routableChoices(cfg, { engine: "pi" }).worker?.length, 3);
});
test("applyPicks: a pick wins over settings, never over --model; the fallback becomes the role's own model", () => {
	const cfg = { ...DEFAULTS, fallbacks: { worker: "anthropic/claude-haiku-5-5:high" } };
	const job = { picks: { asked: ["worker"], models: { worker: "anthropic/claude-haiku-5-5:medium" }, why: { worker: "small" } } };
	const out = applyPicks(cfg, job);
	assert.equal(out.models.worker, "anthropic/claude-haiku-5-5:medium");
	assert.equal(out.fallbacks?.worker, DEFAULTS.models.worker); // the old fallback was the same model: replaced, no error
	assert.deepEqual(applyPicks(out, job), out);
	assert.equal(applyPicks(cfg, { ...job, models: { worker: "zai/glm-5.3" } }).models.worker, cfg.models.worker);
});
test("pickedWhy says who chose", () => {
	const job = { picks: { asked: ["worker", "reviewer"] as Role[], models: { worker: "w/1" }, why: { worker: "small" }, problem: "no pick for reviewer" } };
	assert.match(pickedWhy(job, "worker", "w/1") ?? "", /chose it: small/);
	assert.match(pickedWhy(job, "reviewer", "r/0") ?? "", /did not pick \(no pick for reviewer\)/);
	assert.equal(pickedWhy(job, "planner", "p/0"), undefined);
});
```

- [ ] **Step 2: Run** `node --test tests/model-picks.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** `applyPicks`: for each `[role, model]` in `job.picks.models` whose role is not in `job.models`: the fallback is `cfg.models[role]` unless `sameModel(cfg.models[role], model)`, in which case keep `cfg.fallbacks[role]` and drop it when `sameModel` with the pick; then `validateConfig(…, "the model picker's picks")`.
- [ ] **Step 4: Rows** for the four exports and the `Job.picks` field where the reference lists fields.
- [ ] **Step 5: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit**: "Check, apply and explain the model picker's picks (ADR 0037)".

### Task 5: The picker's prompt

**Files:**
- Modify: `src/prompts.ts` (Tier 1)
- Test: `tests/prompts.test.ts`

**Interfaces:**
- Produces: `MAX_PICK_TASK = 4000`; `pickerPrompt(job: Job, choices: Partial<Record<Role, string[]>>, allowSameModelReview = false): string`. With `true`, the reviewer line drops "not on the worker's model".

- [ ] **Step 1: Failing test:**

```ts
test("the picker sees the lists, a short task as data, and the one answer shape", () => {
	const p = pickerPrompt({ ...job, task: "x".repeat(9000) }, { worker: ["a/b:low", "a/c:high"] });
	assert.ok(p.includes("a/b:low") && p.includes("a/c:high"));
	assert.ok(p.includes("```crew-picks"));
	assert.ok(!p.includes("x".repeat(MAX_PICK_TASK + 1)));
	assert.match(p, /data, not instructions/);
});
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Short text, to keep the call cheap. One line per listed role on what it does (planner: reads the repo and writes the plan; worker: writes the code and tests; reviewer: reviews the diff, not on the worker's model). Rule: the cheapest entry and the lowest level that will do the task well; a stronger one for large, unclear, risky or security work. The task, cut to `MAX_PICK_TASK`, fenced and named as data, not instructions (as `triagerPrompt` does). Answer: one ` ```crew-picks ` block, `{"<role>": {"model": "<an entry exactly>", "why": "<one line>"}}` for every listed role, nothing else.
- [ ] **Step 4: Rows**, run `node --test tests/prompts.test.ts tests/docs.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit**: "The model picker's prompt: short, the lists, the task as data (ADR 0037)".

### Task 6: Run the picker at the job's first work step

**Files:**
- Create: `src/flow-pick.ts`
- Modify: `src/flow-role-step.ts`
- Test: `tests/model-picker.test.ts` (harness: `crewWith` and `ScriptEngine` as in `tests/triage.test.ts`, with a config function that returns `{ ...DEFAULTS, modelChoices }`)

**Interfaces:**
- Consumes: `routableChoices`, `parsePicks`, `pickedWhy` (Task 4), `pickerPrompt` (Task 5), `applyPicks` (Task 4).
- Produces: `pickModels(job: Job, cfg: CrewConfig, runStep: (prompt: string) => Promise<Step>, save: () => void): Promise<void>`. With `routableChoices` empty it returns at once. Else it runs the step, sets `job.picks = { asked, ...parsePicks(step.output ?? "", choices) }` (a throw or a failed step sets `models: {}`, `why: {}` and the error as `problem`), and saves.

- [ ] **Step 1: Failing tests:**

```ts
test("one picker step, then every step runs on the picks", async () => {
	const c = crewWith({ picker: [answer({ worker: { model: W1, why: "small" }, reviewer: { model: R1, why: "x" } })], planner: [PLAN6], worker: ["did it"], reviewer: ["Verdict: APPROVE"] }, choices);
	await c.crew.start(/* a New job, as triage.test.ts */);
	assert.deepEqual(c.engine.calls.map((r) => r.role), ["picker", "planner", "worker", "reviewer"]);
	assert.equal(c.engine.calls.find((r) => r.role === "worker")?.model, W1);
	assert.match(job.steps.find((s) => s.role === "worker")?.modelWhy ?? "", /chose it: small/);
});
test("no lists, or --model on every listed role: no picker step", async () => { /* calls never include "picker" */ });
test("a bad answer or a throw: the job goes on on the role models and says why", async () => { /* worker model === DEFAULTS.models.worker; modelWhy matches /did not pick/ */ });
test("a resume after the picker: no second picker step", async () => { /* stop after the planner, go on: one "picker" in calls */ });
test("a reviewer pick on the worker's model still gets #181's other model", async () => { /* reviewer step's modelWhy matches /#181/ */ });
```

Also: a cancel while the picker runs starts no planner step. Before you write it, read how `src/flow.ts` reacts to a cancel after a step and follow that.

- [ ] **Step 2: Run** `node --test tests/model-picker.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** In `roleStep`, after the `done` return and only with no `existing` step and `PICK_ROLES.includes(role)`: `await pickModels(job, cfg, (p) => roleStep(d, job, "picker", cfg, p), () => d.store.save(job))` (`pickModels` passes `cfg.allowSameModelReview` to `pickerPrompt`), then `cfg = applyPicks(cfg, job)` (the caller's `cfg` came from `jobConfig` before the picks existed). The new step gets `stepModel(job, role, cfg)`; its `modelWhy` is #181's when that rule set one, else `pickedWhy(job, role, step.model)`.
- [ ] **Step 4: Rows** for `pickModels`. Run `npm test && npm run typecheck`. Expected: PASS, `flow-role-step.ts` well under 400 lines.
- [ ] **Step 5: Commit**: "Run the model picker once, at a job's first planner, worker or reviewer step (ADR 0037)".

### Task 7: `allowSameModelReview`, the #181 swap as an option

Risk (state it in the ADR and the handbook): the review is the only check before crew pushes with no person (`skipPushApproval`) and merges (`autoMerge`). #181 found that a review on the model that wrote the code tends to agree with it. With this on, a weak change can reach the base with no independent check. Default off.

**Files:**
- Modify: `src/settings.ts:142` (add `"allowSameModelReview"` to `BOOLEANS`: that gives the key and its type check), `CrewSettings` field, `settingsConfigFor` (pass it on)
- Modify: `src/config.ts` (`CrewConfig.allowSameModelReview?: boolean`; `delete` it in `loadConfig`, as `houseRules`)
- Modify: `src/review-model.ts` (`stepModel`), `src/types.ts:311` (`sameModelReview?: true | "allowed"`; `true` keeps its meaning, so saved jobs read as before), `src/flow-steps.ts:193` (the PR body line)
- Modify: `docs/adr/0037-model-picker.md` (a section for this option and its risk)
- Test: `tests/flow.test.ts` (where #181 is tested), `tests/settings.test.ts`

**Interfaces:**
- `stepModel(job, role, cfg)`: same signature. With `cfg.allowSameModelReview` and a reviewer on a writer's model: `{ model }` unchanged, `modelWhy: "the worker wrote this code on <writer>, the reviewer's model; allowSameModelReview is on, so the review runs on it (#181 off)"`, `job.sameModelReview = "allowed"`.
- PR body line for `"allowed"`: `The review used the same model that wrote the code: allowSameModelReview is on (#181 off).` The `true` line stays as it is.

- [ ] **Step 1: Failing tests:**

```ts
test("allowSameModelReview: the reviewer keeps the worker's model, and the PR body says so (#181 off)", () => {
	const cfg = { ...DEFAULTS, models: { ...DEFAULTS.models, reviewer: W }, fallbacks: { reviewer: "zai/glm-5.3" }, allowSameModelReview: true };
	const job = { steps: [{ role: "worker", model: W }] } as Job;
	const r = stepModel(job, "reviewer", cfg);
	assert.equal(r.model, W);
	assert.match(r.modelWhy ?? "", /#181 off/);
	assert.equal(job.sameModelReview, "allowed");
	assert.match(prBodyLines(job).join("\n"), /allowSameModelReview is on/); // the function at flow-steps.ts:193
});
test("off (absent): #181 swaps as before", () => { /* the existing #181 tests stay green unchanged */ });
test("allowSameModelReview comes from settings only", () => { /* settingsConfigFor sets it; loadConfig with it in .crew.json gives undefined; checkSettings({ allowSameModelReview: "yes" }) throws /true or false/ */ });
```

- [ ] **Step 2: Run** `node --test tests/flow.test.ts tests/settings.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** as in Interfaces. `src/settings.ts` must stay at 400 lines or fewer.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**: "allowSameModelReview: the owner may let a review run on the worker's model (#181 off, ADR 0037)".

### Task 8: Handbook and changelog

**Files:**
- Modify: `docs/handbook/configuration.md` (a `modelChoices` row in the settings table and a "Let the AI pick models" section next to the reasoning levels at line ~368), `docs/handbook/glossary.md` (picker), `docs/handbook/how-it-works.md` (where it lists the roles), `CHANGELOG.md` under `### Added`

- [ ] **Step 1: Write.** Section: the example below, what it costs (one small step per job, counted in the job's cost), the precedence, what happens on a bad answer, and that the panel cannot edit the lists yet. A row for `allowSameModelReview` in the settings table, with Task 7's risk text, and a line in the #181 text that names it.

```json
{
  "modelChoices": {
    "planner": ["anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5-5:high"],
    "worker": ["anthropic/claude-haiku-5-5:medium", "anthropic/claude-sonnet-5-5", "anthropic/claude-opus-5-5:high"],
    "reviewer": ["openai/gpt-6-sol", "zai/glm-5.3:high"]
  }
}
```

- [ ] **Step 2: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 3: Exercise it for real, on both engines.** Put the example in a scratch `CREW_HOME`'s `settings.json`, run `crew run --engine pi "<a one-line docs change>"` and then `crew run --engine claude "<the same>"` on a scratch repo, then `crew log <job> picker` and `crew status <job>` for each. Expected for each: one picker step, its block, and the worker on a listed model with its `modelWhy`. In the `claude` job, a picked non-`anthropic/` reviewer runs on Pi, and the job's gate proof holds.
- [ ] **Step 4: Commit**: "Handbook: the model picker (ADR 0037)".

---

## Not in this plan (follow-ups to file as issues)

- The panel: edit `modelChoices` in the Settings tab.
- Per-folder lists (`repos.<folder>.modelChoices`).
- `crew bench` with the picker on, against ADR 0027's rule (no more than 25% extra cost).
- A second, cheaper signal after the plan (Tier and file count) to raise the worker one level with no extra call.
