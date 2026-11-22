# 0049. A byte cap for source files, not a line cap

Date: 2026-11-22
Status: Accepted
Deciders: the code owner

## Context
`tests/repo-hygiene.test.ts` failed any file in `src/` over 400 lines (`.ts`, and `.js` in `src/panel/ui/`). The goal is good: small files cost agents less context and give smaller diffs. But a line count is easy to game. Jobs packed code into long lines instead of splitting files (#406). On `main` at 8c139c1, 12 files sat at 394-400 lines, `src/` had 1376 lines over 160 characters, and `flow.ts` had a 369-character line. Jobs kept filing the same symptom (#385, #386, #394, #399). The repo has no formatter and no line-width rule.

## Decision
The test measures each source file in UTF-8 bytes with line ends normalized to LF (`sourceBytes`), so a Windows checkout with CRLF gives the same count. The cap is `MAX_SOURCE_BYTES = 30000`, just above the largest file today (`src/panel/ui/settings.js`, 28903 bytes). The same change splits the files at the old limit by responsibility, each to at most 24000 bytes. Ratchet: a change that splits the largest file lowers the cap in that change, to just above the new largest file.

## Options considered
- No limit: files grow with no bound, and agents append to the file that is open.
- Line cap plus a 160-character width rule: needs a reformat of about 1400 lines, and a width rule without a formatter is its own fight.
- Byte cap (chosen): it tracks real size, so packing lines saves nothing. It needs no reformat.

## Consequences
A file can no longer pass by packing lines. A file with many short lines can now be longer than 400 lines; that is fine, as its size is what costs context. Bytes count a non-ASCII character as more than one; source text is almost all ASCII. The cap only goes down: whoever splits the largest file lowers it, and the test is the guard.
