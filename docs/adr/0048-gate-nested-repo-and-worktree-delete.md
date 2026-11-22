# 0048. Nested repositories and deletes in the job's worktree on crew's gate

Date: 2026-11-22
Status: Accepted
Deciders: the code owner

## Context
Two gate rules left jobs stuck with no person able to help (#335, #389), and a harmless read was refused as Tier 2 (#338). The rules live in northernaut-pi (ADR 0010 there, GATE_RULES_SCHEMA 6). The Pi engine gets them through the Pi gate's `commandVerdict`. crew's own engines (Claude Code and durable) do not call `commandVerdict`: `decide` in `src/engines/durable-gate.ts` calls the rule functions one by one. So crew must call the two new functions itself.

## Decision
crew moves the pin (CI's two checkouts, `PI_PIN`, `tests/fixtures/gate-rules.ts`) to the northernaut-pi commit with ADR 0010. `decide` calls `nestedRepoCommand` after the outbound check: a hit is refused with rule `nested-repo` (`git clone`, `git init`, `git worktree add`, `git submodule add`). It calls `worktreeDelete(cwd, command, crewHome, extraTier2, fsr, tool === "bash")` when `isDangerous` matches: true allows the command with rule `worktree-delete` (a plain `rm` inside `<CREW_HOME>/worktrees/<job>`, bash only, no `.` or `..` segment, no `.git`, credential file or Tier 2 path at or below it); false keeps the `danger` refusal. Rules without these functions behave as before. #338 needs no crew code: `isReadOnly` itself changed. The panel's Rules view shows `worktree-delete` as an allowing row.

## Options considered
- Call `commandVerdict` from crew's engines: it reads Pi's state (the sandbox tool, Pi's shell settings, Jev) that crew's engines do not have.
- Copy the two checks into crew: two copies drift; the gate rules are the one source.
- Call the two exported functions from `decide` (chosen): one rule, both engines, and older rules keep the old verdicts.

## Consequences
A step can delete untracked files in its own worktree; crew's checkpoint restores them. crew's own engines refuse to start a step with owner rows (`commandRules`), so ADR 0010's "not over an ask row, not with unreadable rules" cannot arise there. `FOLDER_DELETERS` still keeps `danger:rm-rf` on for every other `rm`.
