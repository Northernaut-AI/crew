# Skills and plugins section (#346) and the real picker run (#356) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner can find, search, add, remove and import their own Claude Code skills in the panel's Settings, and crew never saves an entry that would stop Claude Code steps (#346). Then one real Claude Code job with `modelChoices` proves the picker fix of #363 and closes #356.

**Architecture:** One read-only discovery module reads `~/.claude/plugins/installed_plugins.json` and the `skills/*/SKILL.md` folders. One dry-run function runs crew's existing checks (`checkClaudeSettings`, `allowedSkills`, `copyAllowedSkills`) on a whole allowlist; the save endpoint, the per-entry status and the `claude-plugins` health check all call it, so they cannot disagree. A new panel endpoint `/api/claude-skills` is the only write path for `claude.*`: the browser sends skill **names** only, and the server maps each name to a folder from its own discovery. `/api/settings` keeps refusing `claude`.

**Tech Stack:** TypeScript on Node type stripping, `node:test`, plain browser JS in `src/panel/ui/`. No new dependency.

**Spec:** GitHub issues #346 and #356 (with its comment of 2026-11-14), `docs/adr/0021-claude-code-engine.md` (Your own skills), `docs/adr/0037-model-picker.md`.

## Facts checked

- `installed_plugins.json` is `{ version: 2, plugins: { "<name>@<marketplace>": [{ scope, installPath, version, ... }] } }`. `installPath` is a versioned folder, for example `~/.claude/plugins/cache/claude-plugins-official/superpowers/7.0.2`. Old versions stay on disk (`7.0.0` beside `7.0.2`). So a saved `pluginDirs` path goes stale after an update, and it can still exist.
- A plugin's name comes from `<installPath>/.claude-plugin/plugin.json` (`pluginFolderName`, `src/engines/claude-skills.ts:149`).
- `claudePluginsCheck` (`src/panel/health.ts:198`) checks with **all** crew tools. A real step checks with its role's tools (`src/engines/claude.ts:290-292`). The tools common to every role that loads skills are `Read, Glob, Grep, Skill` (`ALLOWED_TOOLS`, `src/config.ts:74`). So today a skill with `allowed-tools: Bash` is green in System and refuses every planner, coach and triager step. The dry run in Task 2 closes this gap.
- `src/settings.ts` is at 400 lines and `src/panel/server.ts` at 393: change lines in place there. New logic goes in new files.
- The settings page counts any changed `input` with an `id` as "Not saved" (`changedFields`, `src/panel/ui/settings.js:108`). The search box must have no `id`.

## Assumptions and unknowns

- Unverified: a Pi step's gate refuses a write to `~/.claude/plugins/installed_plugins.json`. This plan does not depend on it: the owner still clicks Add after seeing the list, and the copy checks still run on each step.
- A `.crew.json` can narrow a role's tools. The dry run uses the default role tools (`ALLOWED_TOOLS`). A narrowed role can still refuse a skill. This stays a residual risk; the ADR names it.
- #356 needs a Claude Code login in crew's own folder (`<CREW_HOME>/claude`). Only the owner can do that. Task 6 waits for it.

## Global Constraints

- No source file over 400 lines (`tests/repo-hygiene.test.ts`).
- No `any`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`. Do not loosen `tsconfig.json`.
- ADR first, in the same PR: this changes the approval rules for `claude.*` (AGENTS.md). New ADR `docs/adr/0038-skills-from-the-panel.md`.
- Every change: one line under `## [Unreleased]` in `CHANGELOG.md`.
- `docs/handbook/code-reference.md` names every new export (`tests/docs.test.ts`).
- `claude.*` never comes from `.crew.json`, a job, an issue or a PR body. `/api/settings` keeps refusing `claude` (`updateSettings`, `src/settings.ts:288`).
- Discovery reads only `installed_plugins.json`, `.claude-plugin/plugin.json` and `skills/*/SKILL.md`. Never `~/.claude/settings.json`, `.credentials.json` or another file in `~/.claude`.
- Commits say why. A commit that changes a Tier 2 file says `Tier 2: <files>`. No attribution lines. Never `--no-verify`.
- Before work: `gh issue edit 346 --add-assignee @me` and `gh issue edit 356 --add-assignee @me`. Branch `feat/346-skills-section` from `main`. One PR for #346.
- Before the PR: `npm test`, `npm run typecheck` and `npm run test:ui` pass.

## Review Focus

1. Import all with one failing entry among many: only the passing entries are saved, and the result lists the skipped one with its reason. Test in Task 3.
2. Two entries that pass alone and fail together (two plugins with the same `plugin.json` name, or two copies with the same folder name): the server checks the whole next list before it saves, and skips the later entry. Test in Task 3.
3. A POST that names a skill discovery did not find, or sends a path: refused, nothing saved. Test in Task 3.
4. A plugin updated after the owner added it (the saved path is an old version folder that still exists): the section shows "Newer version installed" and Update moves the path, after a dry run of every skill of that plugin. Test in Tasks 1 and 3.
5. A skill with `allowed-tools: Bash`: shown as refused with the reason (not every role has Bash), and the System check turns red for a hand-saved one. Test in Task 2.

---

### Task 1: Discovery (read-only)

**Files:**
- Create: `src/engines/claude-discovery.ts`
- Test: `tests/claude-discovery.test.ts`

**Interfaces:**
- Consumes: `skillNames(dir)`, `describeSkill(file)`, `pluginFolderName(dir)` from `src/engines/claude-skills.ts`.
- Produces:
  ```ts
  export interface FoundSkill { name: string; source: string; description: string; pluginDir?: string; problem?: string }
  export function discoverClaudeSkills(userHome: string): FoundSkill[]
  ```
  `name` is `user:<skill>` or `<plugin>:<skill>`. `source` is `user` or the plugin name. `pluginDir` is the `installPath` (plugin skills only). `problem` is set when the plugin's name is unsafe or `plugin.json` cannot be read; such an entry is listed, never added.

- [ ] **Step 1: Write the failing tests** with a fixture home in a temp folder:
  - `user skills and plugin skills are found, with their descriptions`: `~/.claude/skills/commit-style/SKILL.md` and one plugin in `installed_plugins.json` (v2 shape above) with `skills/review/SKILL.md` give `["user:commit-style", "review-kit:review"]`, sources `user` and `review-kit`, `pluginDir` = its `installPath`.
  - `a plugin is found at the installPath that installed_plugins.json names, not an older version folder beside it`.
  - `no installed_plugins.json, no skills folder: an empty list, no throw`.
  - `a SKILL.md over 1 MB is listed with a problem and its text is not read`.
  - `discovery reads no other file in ~/.claude`: put `.credentials.json` and `settings.json` there with `chmod 000`; discovery still succeeds.
- [ ] **Step 2: Run** `node --test tests/claude-discovery.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `discoverClaudeSkills`. Read `installed_plugins.json` with `JSON.parse`; a missing file gives no plugins; a broken one gives one entry with `name: "plugins"` and a `problem`. Use each entry's `installPath`, de-duplicated. Check the SKILL.md size with `statSync` before `describeSkill`.
- [ ] **Step 4: Run** the test again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(claude): find your Claude Code skills and plugins, read-only (#346)`.

### Task 2: One dry run for the save, the status and the health check

**Files:**
- Create: `src/engines/claude-allowlist.ts`
- Modify: `src/panel/health.ts:198-212` (`claudePluginsCheck` calls `dryRunAllowlist`)
- Test: `tests/claude-allowlist.test.ts`, `tests/panel-health.test.ts`

**Interfaces:**
- Consumes: `checkClaudeSettings` (`src/run-options.ts`), `allowedSkills`, `copyAllowedSkills` (`src/engines/claude-skills.ts`), `claudeTools` (`src/engines/claude.ts`), `ALLOWED_TOOLS` (`src/config.ts`).
- Produces:
  ```ts
  export const SKILL_TOOLS: string[] // claudeTools() of every role with tools, intersected: today Read, Glob, Grep, Skill
  export function dryRunAllowlist(claude: ClaudeSettings, o: { home: string; userHome: string }): string[] // the skill names; throws the first problem
  ```
  It runs `checkClaudeSettings`, `allowedSkills` and `copyAllowedSkills(…, SKILL_TOOLS, [])` into a `mkdtemp` folder, and deletes that folder in `finally`.

- [ ] **Step 1: Write the failing tests**:
  - `SKILL_TOOLS is the tools every role with tools has`: `assert.deepEqual(SKILL_TOOLS.sort(), ["Glob", "Grep", "Read", "Skill"])`.
  - `a skill with allowed-tools: Bash is refused, and the message says not every role has Bash`.
  - `a good allowlist returns its names and leaves no temp folder`.
  - In `tests/panel-health.test.ts`: `claude-plugins is fail for a skill with allowed-tools: Bash` (today it is ok).
- [ ] **Step 2: Run** both test files. Expected: FAIL.
- [ ] **Step 3: Implement** `claude-allowlist.ts`. Replace the body of `claudePluginsCheck` with a call to `dryRunAllowlist`; keep its `Check` shape and hint. Change the hint to name the Settings section: "Fix it in Settings, Skills and plugins, or in settings.json."
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `fix(claude): check your skills with the tools every role has, as the steps do (#346)`.

### Task 3: The ADR and the panel endpoint

**Files:**
- Create: `docs/adr/0038-skills-from-the-panel.md`, `src/panel/claude-skills-api.ts`
- Modify: `src/panel/server.ts` (GET into the `houseRulesApi ?? chatApi` chain at `:200`; POST path into the list at `:205` and one branch after `/api/archive`), `src/settings.ts:95` (comment only: "Set in settings.json or by the panel's Skills and plugins section (ADR 0038); never from `.crew.json`.")
- Test: `tests/panel-claude-skills.test.ts`

**ADR 0038 answers (copy into Decision and Consequences):**
- Write path: only `POST /api/claude-skills`. It needs the panel token header and a same-origin request (the existing POST checks, `server.ts:190-195`), and a click by the owner. A step cannot reach it: the gate refuses a step that reads the panel token or `settings.json` (AGENTS.md). `/api/settings` still refuses `claude`.
- The browser sends names only. The server maps each name to a folder from `discoverClaudeSkills`. A name discovery did not find is refused.
- Discovery reads only the files named in Global Constraints.
- The whole next allowlist goes through `dryRunAllowlist` before a save. No second, weaker check in the UI.
- Import all: the page shows the full list and the counts first; the owner confirms.
- Stale plugin path: crew keeps the saved path (option chosen). Re-resolving by name at step start was refused: a Claude Code update would then change what a step loads with no owner action. The section shows "Newer version installed" with an Update button.
- Claude Code engine only. Pi loads northernaut-pi `skills/` and has no allowlist.
- Residual risk: a `.crew.json` that narrows a role's tools.

**Interfaces:**
- Consumes: `discoverClaudeSkills`, `dryRunAllowlist`, `readSettings`, `saveSettings`.
- Produces:
  ```ts
  export interface SkillRow extends FoundSkill { added: boolean; status: "ok" | "refused"; newer?: string }
  export function claudeSkillsView(home: string, userHome?: string): { found: SkillRow[]; allowlist: { name: string; status: "ok" | "refused" | "missing"; problem?: string }[] }
  export function saveClaudeSkills(home: string, body: unknown, userHome?: string): { status: number; body: { saved: string[]; skipped: { name: string; problem: string }[] } | { error: string } }
  ```
  POST body: `{ add?: string[], remove?: string[], update?: string[] }`. `update` takes plugin names. `status` of a found row: the dry run of the current allowlist plus that entry alone. `newer`: the `installPath` when a `pluginDirs` entry of the same plugin name differs from it.

**Save algorithm (decided here):** start from the current `claude`. Apply `remove` (drop the name; drop its plugin's `pluginDirs` path when no remaining skill names that plugin). Apply `update` (swap the path of that plugin). Then for each name in `add`, in order: add it (and its `pluginDir` when the plugin is not in `pluginDirs`), run `dryRunAllowlist` on the whole list so far, and on a throw take it back out and push `{ name, problem }` to `skipped`. Run `dryRunAllowlist` once more on the result; if `remove` or `update` made it fail, answer 400 and save nothing. Else `saveSettings`.

- [ ] **Step 1: Write the failing tests** (fixture home and crew home in temp folders):
  - `import all saves only the entries that pass and lists each skipped one with its reason` (one skill with `hooks:` in its front matter among three good ones): `saved.length === 3`, `skipped[0].problem` matches `/hooks/`, and `readSettings(home).claude.skills` has no failing name.
  - `two plugins with one plugin.json name: the second is skipped`.
  - `a name discovery did not find is refused, and nothing is saved` (`status 400`, file unchanged).
  - `a body with a path or an unknown key is refused` (`{ add: ["/etc"] }`, `{ pluginDirs: [...] }`).
  - `remove drops the plugin folder when no skill of it is left`.
  - `update moves a stale plugin path to the installPath after a dry run`.
  - `the server answers 401 without the token and 403 from another origin for POST /api/claude-skills`.
  - `POST /api/settings with claude is still refused`.
  - `after any save, claudePluginsCheck is ok`.
- [ ] **Step 2: Run** `node --test tests/panel-claude-skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the module and the three `server.ts` lines. Write the ADR.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(panel): add and import your Claude Code skills from the panel, checked before save (#346, ADR 0038)` with `Tier 2: <files>` in the body if the settings list marks any.

### Task 4: The Settings section

**Files:**
- Create: `src/panel/ui/claude-skills.js` (pure: render and filter, no DOM), `src/panel/ui/claude-skills-edit.js` (fetch, clicks, search)
- Modify: `src/panel/ui/settings-sections.js` (a `skills` entry in `SECTIONS` after `house-rules`, its icon, its `sectionValues` line), `src/panel/ui/settings.js` (`part("skills", …)` placeholder and the import of `/claude-skills-edit.js`), `src/panel/ui/settings.css`
- Test: `tests/panel-ui.test.ts`, `scripts/ui-check.mjs` (it already visits every `settings/<id>`)

**Interfaces:**
- Consumes: `GET` and `POST /api/claude-skills` from Task 3.
- Produces: `skillsSection(view)`, `filterSkills(rows, query)` (name and description, case-insensitive), `importSummary(rows)` returning `{ add: string[], already: number, refused: { name, problem }[] }`.

**Behavior decided here:**
- The section fetches `/api/claude-skills` only when it opens, not in the settings page's `Promise.all` (`settings.js:51`): no read of `~/.claude` on every page load.
- Rows: name, source, description, a status chip (`ok`, `refused` with its reason), and Add or Remove. A refused row has no Add.
- "Your allowlist" list on top, with Remove and the status of each name.
- Import all opens a sheet: "Add N. Already added: M. Skipped: K", then the skipped names with reasons, then Confirm. Confirm sends `add` with the N names. The toast repeats the server's `skipped` list.
- A plugin row with `newer` shows "Newer version installed" and an Update button.
- Fixed copy under the title: "Claude Code engine only. An allowed skill is offered to each step; the model decides when to use it. Crew does not force it."
- The search box has no `id` (it would count as "Not saved"); it uses `aria-label="Search skills"`.
- The section saves by its own buttons, as House rules does. The global Save changes does not touch it.

- [ ] **Step 1: Write the failing tests** in `tests/panel-ui.test.ts`: `filterSkills` matches on name and description in any case; `importSummary` skips refused and already-added rows; `SECTIONS` has `skills`; `sectionValues` gives "2 skills allowed" for two names and "None" for none.
- [ ] **Step 2: Run** `node --test tests/panel-ui.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the two modules, the section entry and the CSS. Invoke `ui-ux-pro-max:ui-ux-pro-max` before the markup (user rule).
- [ ] **Step 4: Run** `npm test`, then `npm run test:ui`. Expected: PASS; the new `settings/skills` screen has no console error and no horizontal scroll at phone width.
- [ ] **Step 5: Commit** `feat(panel): Skills and plugins section in Settings (#346)`.

### Task 5: Docs and PR

**Files:**
- Modify: `docs/handbook/panel-api.md:101` (the `engine` row: "`/api/settings` refuses `claude`; use `/api/claude-skills`") and a new `/api/claude-skills` section; `docs/handbook/configuration.md:67` (drop "Hand-edited only", name the section and ADR 0038); the handbook panel page for Settings sections (add `panel/skills-and-plugins`, the `doc` of the new section); `docs/adr/0021-claude-code-engine.md:36` (one line: "Updated by ADR 0038: the panel can also write it"); `docs/handbook/code-reference.md`; `CHANGELOG.md` (one line, and say that the System check is now stricter for `allowed-tools`).

- [ ] **Step 1: Run** `npm test` (the docs test checks every export). Expected: PASS.
- [ ] **Step 2: Exercise for real:** `crew panel`, open Settings, Skills and plugins. Search, Add one user skill, Remove it, Import all. Open System: `Claude Code skills` is ok.
- [ ] **Step 3: Commit** `docs: the Skills and plugins section and ADR 0038 (#346)`.
- [ ] **Step 4:** Invoke `superpowers:requesting-code-review`, then open the PR (confirm with the owner before the push).

### Task 6: #356, the real Claude Code run (needs the owner)

The code fix is in `main` (#363, `tests/claude-engine.test.ts:464`). Only the real run is open.

- [ ] **Step 1 (owner):** log Claude Code in for crew: `CLAUDE_CONFIG_DIR=<CREW_HOME>/claude claude`, then `/login`.
- [ ] **Step 2:** In the panel (after Task 4) add one skill whose `allowed-tools` names `Read`. This is the case #356 was about: before #363 it refused the picker step.
- [ ] **Step 3:** Set `modelChoices` for `worker` with two `anthropic/*` models (Settings, Models), and `engine: claude`.
- [ ] **Step 4:** Run a small job on a scratch repo: `crew run --engine claude "<one-line task>"`.
- [ ] **Step 5: Verify:** the job file has a `picker` step with `status: "done"`, `job.picks` has no `problem`, and the worker's `modelWhy` names the pick.
- [ ] **Step 6:** Comment the job id and those three facts on #356, then close it. If the pick has a `problem`, reopen the work with `superpowers:systematic-debugging` instead.
