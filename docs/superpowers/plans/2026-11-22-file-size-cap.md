# Source file size cap in bytes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the 400-line source file cap with a byte cap (#406) and split the files that sit at the limit (#385, #386, #394, #399).

**Architecture:** The splits are pure moves: a cohesive block (one responsibility) goes to a new module next to its file, and the old file imports it or re-exports it. No behavior changes. Then `tests/repo-hygiene.test.ts` measures each source file in UTF-8 bytes with line ends normalized to LF, against one cap constant. ADR 0049 records the rule.

**Tech Stack:** Node 24 type stripping, `node:test`, browser ES modules in `src/panel/ui/`.

**Spec:** the issue bodies of #406, #385, #386, #394, #399.

## Global Constraints

- No behavior change in the splits. Every existing test passes unchanged, except tests that read a moved block by file path.
- Each file that a task touches, and each new module, ends at or under 24000 bytes (LF line ends). This leaves room under the cap.
- The cap is `MAX_SOURCE_BYTES = 30000`, above the largest file no task touches (`src/panel/ui/settings.js`, 28903 bytes).
- Bytes are counted as `Buffer.byteLength(text.replaceAll("\r\n", "\n"), "utf8")`, so a Windows checkout with CRLF gives the same count.
- Same file filter as today: `src/**/*.ts` and `src/panel/ui/*.js`.
- `docs/handbook/code-reference.md` names every export and lists every source file (`tests/docs.test.ts`). A new module gets its line there.
- A new `src/panel/ui/*.js` module goes into the `SHELL` list of `src/panel/ui/sw.js`.
- No `any`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`. No new dependency.
- Commits: `git -c "user.name=Furkan KAYA" -c "user.email=143042365+furkanemirsefa@users.noreply.github.com" commit`; say why; no attribution lines; never `--no-verify`.
- Tasks 1-3 do not touch `CHANGELOG.md`, `AGENTS.md` or `tests/repo-hygiene.test.ts`. Task 4 does.

## Review Focus

- A Windows checkout (CRLF) must give the same byte count as Linux: Task 4 test feeds CRLF text to the counter.
- A moved export that a test or another module imports by its old path must still resolve: typecheck plus `npm test`.
- A panel module that is not in `sw.js` `SHELL` breaks the offline panel: Task 3 runs `npm run test:ui`.
- A non-ASCII character counts more than one byte: Task 4 test uses `é`.
- A circular import created by a split (new module imports back from the old file at load time) must not leave a value undefined: each task runs the full `npm test`.

---

### Task 1: Split the dispatcher and board files (#394)

**Files:**
- Modify: `src/flow.ts` (32172 bytes), `src/board.ts` (24390), `src/list-run.ts` (27318), `src/ci.ts` (22641; 400 lines)
- Create: new modules beside them, for example `src/flow-resume.ts` (Crew.resume/approve helpers), `src/board-start.ts` (the start options that `claimIssue` builds), one module each for a block of `list-run.ts` and `ci.ts`
- Modify: `docs/handbook/code-reference.md`

- [ ] Move the blocks the issue names. Keep the class `Crew` in `src/flow.ts`; move helper functions, not methods' public signatures.
- [ ] Run `npm run typecheck` and `npm test`. Expected: 0 fail.
- [ ] Check bytes: `for f in <touched and new files>; do tr -d '\r' < $f | wc -c; done`. Expected: each <= 24000.
- [ ] Commit: `refactor: split flow, board, list-run and ci by responsibility (#394)`.

### Task 2: Split bench, prompts, cli, settings and auto-merge (#385, #386, #399)

**Files:**
- Modify: `src/bench.ts` (24139), `src/prompts.ts` (29102), `src/cli.ts` (34205), `src/settings.ts` (28805), `src/auto-merge.ts` (26194)
- Create: `src/bench-replay.ts` (the replay step helper or picker block, `bench.ts:264-288`), `src/prompts-picker.ts` (`pickerPrompt`, `PickFacts`, `PICK_DUTIES`, `MAX_PICK_*`, re-exported from `src/prompts.ts`), `src/cli-status.ts` (the status text of `cli.ts`), one module each for a block of `settings.ts` and `auto-merge.ts`
- Modify: `docs/handbook/code-reference.md`

- [ ] Move the blocks. `src/cli.ts` keeps `const HELP` (the docs test reads it there).
- [ ] Run `npm run typecheck` and `npm test`. Expected: 0 fail.
- [ ] Check bytes as in Task 1. Expected: each <= 24000.
- [ ] Commit: `refactor: split bench, prompts, cli, settings and auto-merge (#385 #386 #399)`.

### Task 3: Split the panel files (#399)

**Files:**
- Modify: `src/panel/ui/render.js` (27906), `src/panel/ui/app.js` (19964; 400 lines), `src/panel/runner.ts` (25357)
- Create: for example `src/panel/ui/money.js` (the money helpers of `render.js`), one module for a block of `app.js`, one for a block of `runner.ts`
- Modify: `src/panel/ui/sw.js` (`SHELL`), `docs/handbook/code-reference.md`

- [ ] Move the blocks. `render.js` keeps `CHAPTERS` (the docs test imports it there) or re-exports it.
- [ ] Run `npm run typecheck`, `npm test` and `npm run test:ui` (Playwright from `NODE_PATH`). Expected: 0 fail, 0 problems.
- [ ] Check bytes as in Task 1. Expected: each <= 24000 (`app.js` may stay under 24000 with fewer lines).
- [ ] Commit: `refactor: split panel render, app and runner (#399)`.

### Task 4: Byte cap in place of the line cap (#406)

**Files:**
- Create: `docs/adr/0049-source-file-byte-cap.md` (from `docs/adr/template.md`; check `docs/adr/` on main for the next free number first)
- Modify: `tests/repo-hygiene.test.ts:62-68`, `AGENTS.md:32`, `docs/adr/0025-outcome-metrics-and-bench.md:10` (a note that ADR 0049 replaced the line limit), `CHANGELOG.md` (`## [Unreleased]`)

**Interfaces:**
- Produces: `sourceBytes(text: string): number` and `MAX_SOURCE_BYTES = 30000`, both local to `tests/repo-hygiene.test.ts`.

- [ ] **Step 1: Test** `sourceBytes counts LF bytes, so CRLF and LF give the same size (#406)`: `assert.equal(sourceBytes("a\r\nb\n"), 4)`; `assert.equal(sourceBytes("é\n"), 3)`.
- [ ] **Step 2: Test** `no source file over MAX_SOURCE_BYTES bytes (#406)`: same filter as the old test; `assert.deepEqual(big, [])` where `big` lists `[file, bytes]` over the cap. Delete the line test.
- [ ] **Step 3:** Run `npm test`. Expected: 0 fail. Temporarily append 31000 bytes to a scratch copy to see the test fail, then remove it.
- [ ] **Step 4:** ADR 0049: the cap, why bytes (line packing, 1376 lines over 160 characters), CRLF rule, the ratchet: a change that splits the largest file lowers the cap in the same change to just above the new largest file. Rejected: no limit; line cap plus width rule.
- [ ] **Step 5:** `AGENTS.md`: `- No source file over 30000 bytes, LF line ends (`tests/repo-hygiene.test.ts`, ADR 0049).` CHANGELOG line. Run `npm test`. Commit: `test: cap source files in bytes, not lines (#406)`.
