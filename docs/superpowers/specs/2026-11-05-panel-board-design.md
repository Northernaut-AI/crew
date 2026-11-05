# Panel: folder picker, clearer Jobs, Jira-style Board

Date: 2026-11-05. Status: approved by the owner.

Items marked **(call)** are the author's decisions, not the owner's. The owner can overrule them.

## Why

The owner wants crew to be very convenient, and in the long term fully automated. Today the panel makes them type absolute paths, does not show clearly which folder a job works in, and its Board does not show a repo's issues or PRs. To merge, they must leave for GitHub.

This work is stage 1 of 2. A person still starts each job and accepts each PR. Stage 2, automatic merge, gets its own design later. Stage 1 must build what stage 2 needs, so nothing gets thrown away.

## Goals

1. Choose a repo by browsing folders, in New job and on Board, on desktop and on phone.
2. See at once which folder each job works in, in a view the user chooses.
3. See a chosen repo's open issues and PRs on a Jira-style board, live from GitHub.
4. Start a job for one issue with one tap. The issue gets assigned to the logged-in user.
5. See a PR's CI in the panel, and merge it from the panel when it is ready.

## Non-goals

- Automatic merge or automatic job start (stage 2).
- Drag and drop between columns.
- Creating, editing, closing or commenting on issues from the panel. Writing PR reviews.
- GitHub Project cards as a data source. Existing "In Progress" and "Todo" moves stay as they are.

## Anti-goals: a failure even if it works

- A merge that overrides branch protection. Never use `gh pr merge --admin`.
- A page view that runs code from the repo. See "Read path" below.
- A merge of a commit the user did not see. See "Accept" below.
- A folder browser that shows file names or contents.

## 1. Folder picker

The owner chose a folder picker. Browsers cannot return a real path, and the panel also runs on a phone, so the panel lists folders itself.

A sheet with two parts, opened from "Choose folder":

- **Recent:** repos from past jobs (`/api/config` `repos`), plus folders picked before.
- **Browse:** starts at the home folder. Up button, and a row per folder. A folder tag says GitHub, git without GitHub, or not a repo. Repos get a **Use** button. Other folders open on tap.

The typed path field stays, for paths outside home and for speed.

New endpoint `GET /api/folders?path=<abs>`. It needs the panel token, as all `/api/*` routes do.

- Folder names only. No files. Dot folders are hidden **(call)**.
- Resolve the real path. Refuse anything outside home, including through a symlink.
- At most 500 entries, with a "more" notice **(call)**.
- Tagging must not run commands from the folder. Same rule as `prBases` in `src/panel/data.ts`.

New job shows the chosen folder's name in bold and its full path. It no longer prefills silently from an old job: it uses the last folder chosen on this device, shown clearly **(call)**. The same picker replaces the Board's repo field. The Board's choice is remembered (localStorage, wrapped in try/catch).

Risk stated: anyone with the panel token, including on a phone with `--host`, can see folder names in home. The token can already start jobs in any absolute path, so this adds little.

## 2. Jobs: two views, user switches

The owner wants both, with a switch, and the choice remembered per device (localStorage) **(call: per device)**.

| View | Layout |
|---|---|
| **By status** (default, today's view) | Waiting, Running, Finished. Each card has a bold folder tag and path. Pills filter by folder. |
| **By folder** | One section per folder. Needs-you jobs sort first inside it. |

Both show the folder as `j.baseRepo ?? j.repo`. This fixes a current bug: `jobCard` in `src/panel/ui/screens.js:116` uses `short(j.repo)`, so a Board job shows `worktrees/crew-...`. Do the same in the job page (worktree path as secondary text) and the log entries, where `timeline` in `src/panel/data.ts` returns `j.repo`. The server already filters by folder: `/api/jobs?repo=`.

## 3. Board

The owner chose Jira-style columns (mockup A). A folder switcher at the top, with the full path beside it, and a refresh button. Phone: swipe between columns (CSS scroll snap).

| Column | Holds | Action |
|---|---|---|
| To do | Open issues with no job, or only cancelled jobs | **Start job**. Blocked issues show the blocker and the button is off. |
| In progress | Jobs for this folder not `done` or `cancelled`, including `failed`, `needs_human`, `over_budget` | Status, cost, **Open job** |
| Pull requests | All open PRs on the repo, by anyone | **Accept** |

- A `done` job leaves In progress. Its PR card shows a "crew" chip and links to the job, matched by `headRefName === job.branch`.
- Jobs with no issue also appear in In progress **(call)**. An issue whose job is `done` shows only as its PR **(call)**.
- Issue card: number, title, labels, assignee. Tap: sheet with body as plain escaped text and a GitHub link **(call)**.
- PR card: number, title, author, fork chip, draft chip, CI, review state, conflicts.
- The existing auto-pick "Start", "Dry run" and "Jobs at once" stay as a secondary section **(call)**.
- Worktrees list moves into that secondary section **(call)**.
- A folder without a GitHub origin, or `gh` not logged in: a clear message saying what to do, not an error.

### Read path (security)

`prBases` records a real constraint: opening a page must not run commands from a repo's config (`core.sshCommand`, `core.fsmonitor`). `GhBoard.issues` in `src/board.ts` runs `gh` with `cwd` set to the repo and uses `{owner}/{repo}`, so `gh` runs git there. That is acceptable for a pass the user started, but not for a page view.

So the Board read path:

1. Reads only `remote.origin.url`, as `prBases` does, and checks it against `SAFE_REMOTE`.
2. Parses host, owner and name, and calls `gh ... -R owner/name` from a neutral folder (not the repo).

`GET /api/board?repo=<abs>` adds `issues`, `prs` and `repoInfo` to today's `lock`, `worktrees` and `jobs`. GitHub failures return a readable message, passed through `redact`, as the branches route does.

Issue and PR text is untrusted. Render through `esc`. Check URLs are `https://` before using them as links.

Cost: `GhBoard.issues` makes one call per issue for blockers. A 30 second server cache per repo, which the refresh button skips **(call)**. Poll every 30 seconds only while Board is on screen **(call)**. Job cards update from the existing event stream. The builder may use GraphQL to fetch blockers in one call. At most 100 cards per column, with a link to GitHub for the rest **(call)**.

### PR fields (verified with gh 2.101.0)

`gh pr list -R owner/name --json number,title,author,isDraft,mergeable,mergeStateStatus,reviewDecision,headRefName,url,statusCheckRollup`

`gh repo view owner/name --json mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed,viewerPermission`

These calls ran successfully, but this repo had no open PR, so `statusCheckRollup` values are not yet seen. Builder: add `headRefOid`, `isCrossRepository` and `baseRefName`, and check them against a real PR.

## 4. Start job for one issue

New CLI form, since ADR 0004 says the panel only starts the CLI: `crew board --repo <path> --issue <n>`. The runner gets a matching request, with `issue` number kept separate from the `run` action's `owner/repo#N` field.

- Starts in its own worktree, like a board pass. Normal job: stops at plan approval and at push approval.
- Refuses when the issue is closed, already has a non-cancelled job, or has an open blocker.
- `crew-plain` is refused, as `buildCommand` does for `board` today.
- Confirm sheet. If the issue is not `parallel-safe`, or jobs are active, the sheet warns but allows it, because the user asked for this issue on purpose **(call)**.

**Constraint for the builder.** `board.lock` is global and is held through `crew.start`, which includes planning (minutes). The runner's busy key `"board"` is also global. Both would make a second Start job fail until the first plan ends. Required behaviour: different issues start without waiting. The same issue never gets two jobs, whether the two starts come from panel, CLI or a pass.

### Assign

When a job starts on an issue, assign the logged-in `gh` user (`gh issue edit N --add-assignee @me`).

- Applies to every issue job: this form, board passes, and `crew run --ci --issue`. Not hand-off mode, which has no token by design (`--handoff`, `--task-file`).
- Failure is a warning, never a stop, like `setStatus` in `boardPass`.
- When the job gets cancelled, remove the assignee only if crew added it. So check first whether the user was already assigned, and save that on the job. New optional `Job` field, for example `assignedByCrew?: boolean`. Old job files stay valid: absent means false.
- An issue assigned to someone else can still start, and shows that person on the card **(call)**.

## 5. PR CI and Accept

**Accept merges the PR** (owner confirmed stage 1 is a tap by a person).

Card shows CI as passing, failing, running or none. Tap: list of checks by name, each with a link to its log.

Button on only when all are true:

- Not a draft. Draft shows **Mark ready** (`gh pr ready`), because crew's CI PRs are draft.
- `mergeable` is `MERGEABLE` and `mergeStateStatus` does not block (`CLEAN` or equivalent).
- Every check passed, not only required ones. This is stricter than GitHub.
- `viewerPermission` allows a merge.

Otherwise the button is off, with the reason ("2 checks failing", "conflicts", "draft").

A PR with no checks at all: button on, with a warning in the sheet that nothing checked this code **(call)**. A fork PR: the sheet says so **(call)**.

Confirm sheet: head to base branch, author, merge method. Offers only methods the repo allows. Default is squash, if allowed, then merge, then rebase **(call)**.

New CLI, reached through a new runner action `merge`: `crew merge --repo <path> --pr <n> --sha <headSha> [--method squash|merge|rebase]`.

- The CLI checks the conditions again. The panel's view may be stale.
- `gh pr merge <n> -R owner/name --<method> --match-head-commit <sha> --delete-branch`. If the branch moved after the user looked, the merge fails. Never `--admin`, never `--auto`.
- `crew-plain` is refused **(call)**. No agent runs, so there is no need for that profile.
- Builder must verify `--delete-branch` behaves from a folder outside the repo.

### Security changes to write down

- `SECURITY.md:3` says crew never merges without `crew approve`. Reword: a merge needs a person's tap or `crew merge`.
- New power: anyone with the panel token can merge. The README's "Who can push" note in the panel section must say this.
- A merge does not go through Sphinx, because it is not a git push. The docs must say so.
- `README.md:31`, `docs/handbook/how-it-works.md:92` ("Merge it on GitHub") and `docs/handbook/board.md` change. `tests/docs.test.ts` may check the handbook against commands.
- New ADR `docs/adr/0006-*.md`: panel merges, and why the read path avoids the repo.

## Order of work

Each phase can ship alone, and reverting it does not affect the earlier ones.

1. Folder endpoint, picker, Jobs views, worktree-path fix.
2. Board read path and columns, read-only.
3. Single-issue start and assign.
4. CI detail, Mark ready, `crew merge`, Accept.
5. Docs, ADR and `SECURITY.md`. Each phase updates its own handbook chapter; this phase closes the rest.

Main files: `src/panel/server.ts`, `src/panel/data.ts`, `src/panel/runner.ts`, `src/panel/ui/screens.js`, `src/panel/ui/render.js`, `src/panel/ui/app.js`, `src/panel/ui/app.css`, `src/board.ts`, `src/flow.ts`, `src/cli.ts`, `src/types.ts`.

## Verification

Tests that fail if the logic breaks, in the existing `tests/panel-*.test.ts`, `tests/board.test.ts`, `tests/flow.test.ts` and `tests/cli.test.ts`:

- Folder endpoint: refuses paths outside home, symlink escape, `..`. Lists no files.
- Board read path runs nothing with the repo as `cwd`.
- Column mapping for every `JobStatus`.
- Merge gate: every "off" reason. `--admin` never appears. `--match-head-commit` always does.
- Runner: new fields whitelisted and validated, `crew-plain` refused.
- Same issue started twice gets one job. Two different issues do not block each other.
- Assign and unassign: not removed when the user was already assigned. Assign failure does not stop the job.

Real flow: run the panel in a browser against a real repo, at desktop and phone width. Merge only a throwaway PR the owner has agreed to. Accepting a real PR, and pushing, need the owner's approval.

## Left to the builder

Code layout (for example a new `src/panel/github.ts`), GraphQL or REST for blockers, how the claim lock works, how to tag folders cheaply, CSS details within the existing tokens, and how the "Choose folder" sheet reuses `sheet()`.
