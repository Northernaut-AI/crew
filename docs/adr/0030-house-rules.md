# 0030. House rules: the user's own rules in every step

Date: 2026-11-10
Status: Proposed
Deciders: Furkan, oecer

## Context
Crew reads no user-level rule file (#272). A user who keeps global rules gets them in a crew job only by accident, and editing every repo's `AGENTS.md` is not always allowed (a change to `AGENTS.md` is a mandatory approval stop, `src/list-stops.ts`).

The rules are prompt text that goes to the model provider and into every step. This ADR changes what the engines send to the model, and which file the panel may read for the user, so it comes first (house rule: ADR before code).

How each engine takes extra rules today:

| Engine | Repo `AGENTS.md` | Channel for house rules |
| --- | --- | --- |
| Pi (default) | Pi loads it itself. | Pi 1.5.2 has `--append-system-prompt <text or file>` (checked with `pi --help`, 1.5.2). |
| Pi Durable | Crew reads `<cwd>/AGENTS.md` into the `agents_md` prompt section. | A new section next to it. |
| Claude Code | One line in `system.md`. | New lines in `system.md`. |
| Judge (#208) | None, on purpose. | None, on purpose. |

## Decision

### 1. The setting
`houseRules` (a string) in `<CREW_HOME>/settings.json`, and `repos[<folder>].houseRules` for one folder. The folder value replaces the global one for that folder only; an empty folder value means "no user rules" there. The key match is `folderKey`. At most 8,000 characters, or the save is refused. Never read from `.crew.json`: a worker can write it, so `loadConfig` drops the key, as it drops `sandboxDefault`. CI jobs have no settings and get no rules.

The rules reach a step as `StepRequest.houseRules`, set by `stepRequest` from the config that `settingsConfigFor` built. The judge's request is built elsewhere and never has it, and every engine also ignores it when `noContext` is set.

### 2. The Pi (default) engine: the system prompt
Crew writes the block to a file in its own new temp folder and passes `--append-system-prompt <file>` for the step. The file is removed when the step ends.

Why a system prompt, not the task prompt:
- It is the same place where Pi puts `AGENTS.md`, so the order sentence stays true: the rules come after the repo's rules.
- A resumed step (`--session-id`) and a follow-up (the plan-shape answer) keep the rules without each prompt builder repeating them. Each role has its own prompt builder in `src/prompts.ts`.
- Arguments are checked against `SAFE_ARG`, which refuses spaces and newlines. A file path passes `SAFE_PATH`; the text never reaches a shell, cmd.exe or the command line.

The planner has no prompt of its own for this: it gets the block through the same channel as every other role. `plannerPrompt` no longer says "otherwise use the global house rules" (which meant Pi's own global rules, not crew's) and says that the user's house rules, when set, are in the step's instructions.

### 3. Order
One sentence in the block: "If two rules conflict, follow the one that comes first in this order: crew's gate and Tier 2 rules, then the repo's AGENTS.md, then the user's house rules." The rules are prompt text only. They cannot widen the gate, the allowlist, the Tier 2 list or the approval rules, which are code. Crew does not look for contradictions.

### 4. The panel
- A section "House rules" in Settings: editor, character count and limit, a note that the text goes to the model provider and must hold no secret, "Save for all folders" or "Save for this folder only" (by the Applies to menu), and "Remove the override".
- "Import from `~/.claude/CLAUDE.md`": the server reads only `<home>/.claude/CLAUDE.md`, never a path from the request, only on this call, with the same size limit, and refuses a link that leaves `~/.claude`. It returns the text to the editor and saves nothing. The user reviews and trims it first. Crew never reads the file on its own.
- "Rules this folder's job will use": a collapsible view with the order note, the user's rules (global or the folder's, labelled) and the folder's `AGENTS.md`. The server reads only `<known folder>/AGENTS.md`, for a folder crew knows (a job's folder or a folder with settings), never a path from the request; it applies a size limit and refuses a link that leaves the folder. The browser shows it as escaped text in `<pre>`.
- Every panel call needs the token, as the other actions.

## Options considered
- House rules in the task prompt of each role (rejected): every role's prompt builder to change, and a resumed session would drop them.
- Set `PI_CODING_AGENT_DIR` to a folder with a generated `AGENTS.md` (rejected): it would also change where Pi finds its extensions and settings, the gate included.
- Read `~/.claude/CLAUDE.md` on its own (rejected by the issue): global files hold personal details and output style that a job should not get.
- Flag known clash words (`--no-verify`, `git push`) in the editor (left out of the first version): a heuristic that needs its own label and tests.
- Do nothing: users edit every `AGENTS.md`, or go without.

## Consequences
Easier: one place for a user's standing rules, the same in all three engines, visible in the panel.
Harder: 8,000 characters cost tokens in every step. The text goes to the model provider; the panel says so. A rule can still clash with the repo's `AGENTS.md`: the order sentence is advice to a model, not a check.
Risk that remains: a model that ignores the order. The gate and Tier 2 stay code, so a rule cannot change them. The code owner watches `src/engine.ts`, `src/engines/**`, `src/settings.ts`, `src/config.ts` and `src/flow-steps.ts` (Tier 2).
