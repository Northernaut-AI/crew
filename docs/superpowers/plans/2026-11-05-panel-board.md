# Panel board Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Folder picker, two Jobs views, and a Jira-style Board with single-issue start, assign, CI and merge.

**Architecture:** The panel keeps reading through `src/panel/data.ts` and acting only through the CLI (ADR 0004). New `src/pr.ts` holds the pure PR rules and `gh` argv, used by the panel and by `crew merge`. Board reads run from a neutral folder with `gh -R`; nothing runs inside the repo on a page view.

**Tech Stack:** Node 22 TypeScript with `node --test`, plain browser JS, no new dependency.

**Spec:** `docs/superpowers/specs/2026-11-05-panel-board-design.md`

## Global Constraints

- Never `--admin` or `--auto` on `gh pr merge`. Always `--match-head-commit`.
- No new dependency. Tier 2 files (`src/flow.ts`, `src/actions.ts`) say `Tier 2: <files>` in the commit body.
- No Claude attribution in commits. Local commits on `feature/panel-board`. No push: pushing needs the owner.
- Every export, command, flag, route and action is in the handbook (`tests/docs.test.ts` checks it).

## Review Focus

1. Issue or PR title with HTML in it: shows as text, on every card and sheet.
2. Check URL that is not `https://`: shows the name with no link.
3. Panel started from inside a repo: Board `gh` calls still do not run with that repo as `cwd`.
4. Symlink in home that points outside home: not listed, not openable.
5. Merge when GitHub still says `UNKNOWN`: button off with a reason, and the CLI refuses too.

---

### Task 1: Folder endpoint

**Files:** Modify `src/panel/data.ts`, `src/panel/server.ts`; Test `tests/panel-data.test.ts`, `tests/panel-server.test.ts`

**Interfaces:** Produces `listFolders(path: string | undefined, root: string): { path; parent?: string; entries: { name; path; kind: "github" | "git" | "none" }[]; more: boolean }`, `GET /api/folders?path=`, `PanelOptions.browseRoot`.

- [ ] Failing tests: lists folders only, hides dot folders, tags from `.git/config` text, refuses outside root, `..`, a symlink escape (not listed and refused), caps at 500.
- [ ] Implement. Tag by reading text; run no command. 400 on refusal.
- [ ] Run `node --test tests/panel-data.test.ts tests/panel-server.test.ts`: PASS. Commit.

### Task 2: Picker and Jobs views

**Files:** Modify `src/panel/ui/render.js`, `screens.js`, `app.js`, `core.js`, `index.html`, `app.css`, `src/panel/data.ts` (`timeline`); Test `tests/panel-ui.test.ts`, `tests/panel-data.test.ts`

**Interfaces:** Produces in `render.js`: `jobFolder(job): string`, `folderName(path): string`, `groupByFolder(jobs): { title; path; jobs }[]`, `recentFolders(device: string[], past: string[]): string[]`. `core.js`: `pref(key)`, `setPref(key, value)` with try/catch.

- [ ] Failing tests: `jobFolder` prefers `baseRepo`; `groupByFolder` puts waiting jobs first in a folder; `recentFolders` dedupes with device first; `timeline` reports `baseRepo`.
- [ ] Implement: second modal dialog in `#picker-root` so the New job form is not lost; "Choose folder" in New job and Board; job card folder chip and path; view switch and folder pills; no prefill from old jobs.
- [ ] Run `npm test`: PASS. Commit.

### Task 3: PR rules and Board read path

**Files:** Create `src/pr.ts`, `tests/pr.test.ts`; Modify `src/panel/data.ts`, `src/panel/health.ts`, `src/panel/server.ts`, `src/panel/ui/render.js`, `screens.js`, `app.js`, `app.css`; Test `tests/panel-server.test.ts`, `tests/panel-ui.test.ts`

**Interfaces:** Produces in `src/pr.ts`: `parseRemote(url): { host; owner; name; slug } | undefined`, `ciState(rollup): { state: "passing" | "failing" | "running" | "none"; checks: { name; state; url? }[] }`, `mergeBlockers(pr, info): string[]`, `mergeMethods(info): MergeMethod[]`, `mergeArgs(n, slug, method, sha): string[]`. In `data.ts`: `readBoard(repo, exec, cwd)`. In `render.js`: `boardColumns(jobs, issues, prs): { todo; progress; prs }`, `jobIssue(job)`. `Exec` gains optional `{ cwd, timeout }`.

- [ ] Failing tests: every `JobStatus` lands in the right column; cancelled frees the issue; CI job (`ci.issue`) counts; each merge "off" reason; `UNKNOWN` blocks; `http:` check URL dropped; `mergeArgs` has no `--admin`/`--auto`, has `--match-head-commit`; `readBoard` runs nothing with the repo as `cwd`; non-GitHub origin gives a readable message.
- [ ] Implement `/api/board?repo=&fresh=1` with 30 second cache, cleared on `runs` change. Columns UI, secondary auto-pick section, HTML through `esc`.
- [ ] Run `npm test`: PASS. Commit.

### Task 4: Single-issue start and assign

**Files:** Modify `src/board.ts`, `src/flow.ts`, `src/actions.ts`, `src/types.ts`, `src/ci.ts`, `src/cli.ts`, `src/panel/runner.ts`, `src/panel/data.ts`, `src/panel/ui/*`; Test `tests/board.test.ts`, `tests/flow.test.ts`, `tests/cli.test.ts`, `tests/panel-runner.test.ts`

**Interfaces:** Produces `startIssue(crew, store, github, repo, n): Promise<{ job; warnings }>`, `GhBoard.assign(repo, n, slug?): Promise<boolean>`, `Job.assignedByCrew?: boolean`, `Actions.releaseIssue?(job): Promise<void>`, runner field `issueNumber`, busy key `board:<repo>#<n>`.

The claim: a short `board-claim.lock` (wait up to 30 seconds, take over one older than 2 minutes) covers check, assign and the first synchronous part of `crew.start`, which saves the job before its first `await`. A pass uses the same claim per issue.

- [ ] Failing tests: same issue twice gives one job; two issues do not wait for planning; closed and blocked refused; assign failure is a warning; user already assigned means not removed on reject; `crew-plain` refused.
- [ ] Implement. Assign also for `crew run --ci --issue`, not hand-off. Start job button and sheet with warnings.
- [ ] Run `npm test`: PASS. Commit with `Tier 2: src/flow.ts, src/actions.ts`.

### Task 5: Accept and Mark ready

**Files:** Modify `src/pr.ts`, `src/cli.ts`, `src/panel/runner.ts`, `src/panel/ui/*`; Test `tests/pr.test.ts`, `tests/panel-runner.test.ts`, `tests/cli.test.ts`

**Interfaces:** Produces `mergePr(repo, n, sha, method | undefined, exec, cwd): Promise<string>`, `readyPr(repo, n, exec, cwd)`, CLI `crew merge --repo --pr --sha [--method]`, `crew pr-ready --repo --pr`, runner actions `merge`, `pr-ready`.

- [ ] Failing tests: `mergePr` re-checks and refuses on a stale state or moved sha; runner validates `pr`, `sha`, `method`, refuses `crew-plain`.
- [ ] Implement, with PR detail sheet (checks and links), confirm sheet and method choice.
- [ ] Run `npm test`: PASS. Commit.

### Task 6: Docs and real run

**Files:** Create `docs/adr/0006-panel-merges.md`; Modify `SECURITY.md`, `README.md`, `docs/handbook/{panel,panel-api,board,cli,how-it-works,code-reference,security}.md`, `CHANGELOG.md`

- [ ] Write docs. Run `npm test`: PASS.
- [ ] Run the panel in a browser against this repo at desktop and phone width. Read-only actions only: no job, no merge.
- [ ] Commit.
