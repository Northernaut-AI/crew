# Issues a job finds

A step can find a bug or an idea outside its task. The step does not fix it. The permission gate blocks `gh issue create` in crew steps, so the step reports it in its output, and crew's own process files it.

All four roles get this instruction: planner, reproducer, worker and reviewer. It replaces the house rule that says to run `gh issue create`. With the gate off (the `crew-plain` profile), steps get the same instruction, but nothing blocks the command. A step can still run it, with no checks and no search for duplicates.

## Flow

```
  step output has a crew-issues block
        |
        v
  crew checks each item and cleans its text
        |                     |
        | good                | bad: listed under "could not use"
        v
  saved on the job (job.findings), one for each title
        |
        v
  when the push is done, or when you ask:
        |
        v
  search for the same title, open or closed,
  then, for an idea filed automatically (#118), for an open issue that names the same file:line
        |                     |
        | none                | found: marked "already exists"
        v
  gh issue create --label bug|enhancement
```

Crew removes the block from the text that later steps, the verdict check and PR bodies read.

## The block

A step adds a fenced block with the language `crew-issues`. It holds one JSON array:

```json
[{
  "kind": "bug",
  "title": "Short title",
  "where": "src/file.ts:12",
  "impact": "How to repro, what breaks",
  "fix": "Suggested fix"
}]
```

| Field | Rule |
| --- | --- |
| `kind` | `bug` or `enhancement`. It is also the GitHub label. |
| `title` | One line, from 5 to 120 characters. |
| `where` | `file:line`, or `file:line-line`. Comma-separated for several. |
| `impact` | Required. |
| `fix` | Required. |

Crew refuses an item that breaks a rule. A block with bad JSON, or with no array, is also refused. A block with no closing fence, from a step that stopped early, reads to the end of the text. The job keeps the reason in `findingProblems`.

## When crew files

| When | Filed? |
| --- | --- |
| When a normal job stops, once a worker step ran | Yes, unless the job has `--no-issues`, or the global **File issues automatically** setting is off and the job has no `--file-issues`. |
| After a push, board job | Yes, unless the global setting is off. |
| After a push, CI job | Only with `--file-issues`. This is model text that can come from an outside report, and it goes to the repo with the operator's token. |
| CI hand-off job | Only on request. It has no token. In the hosted hand-off flow nobody asks, so its findings are never filed. |
| After each step that ends cleanly, New job with **File ideas right away** (`fileEnhancements`, #118) | Its ideas (`enhancement`) only, at once, even before the plan is approved. Bugs keep the rows above. At most 10 in one pass and 20 new issues in one job (`MAX_ENHANCEMENTS_PER_JOB`); the stop's filing keeps to the 20 too, and `crew issues <job> --file` files the rest. Not with `--no-issues` or **File issues automatically** off. Never a CI job without `--file-issues`; board and fix jobs keep the rows above. |
| You run `crew issues <job> --file` | Yes, at any status except a running one. |
| You tap **File issues (N)** in the panel | Same as above. |

A rejected or failed job can therefore still file what it found. A rejected job also keeps every idea that was already filed: the job saves each issue's URL, so no later pass files it again.

Crew files from the main checkout, because a job's worktree may be gone by then. The issue goes to the GitHub repository of `origin`. Crew stops if `origin` is not on GitHub.

## The filed issue

The issue has the title from the block, the label from `kind`, and this text:

```
## Where

- `src/file.ts:12`

## Repro / impact

How to repro, what breaks

## Suggested fix

Suggested fix

Found by crew job `<job>`. It is outside that job's task, so the job did not fix it.
```

When the issue is held (next section), it ends with one more line: "It needs the work of crew job `<job>` (branch `<branch>`), which is not merged yet. GitHub marks it blocked by #N, so a crew job for it waits until #N is closed."

## A finding waits for the work it names (#327)

A finding can name a file that the finder job changed. The job's PR is not merged yet, so a crew job for the new issue would start on a base without that work. Crew prevents this with GitHub's own "blocked by" link.

| Condition | Result |
| --- | --- |
| The finder job worked from an issue (#N), and the finding's `where` names a file changed between the job's work base and its head | The new issue is marked **blocked by #N**. |
| The job has no issue (a New job that was not triaged, a fix-PR job, a CI job with no issue), and the finding names a file the job changed (#330) | GitHub has no issue to link to. The new issue's text names the job's branch (a fix-PR job: the PR's own branch) and ends with a marker line, `<!-- crew: held until a PR from branch <branch> is merged -->`. Crew holds the issue until a PR from that branch is merged. |
| No worker step ran | No hold. |
| The finding names no file that the job changed | No hold. |
| The issue already exists (a duplicate) | No hold. Crew does not change other people's issues. |
| The new issue is in another repo than #N (a fork's origin) | The text line only, no link. |

The job's PR says `Closes #N`, so #N closes when the PR merges, and the hold ends by itself. While it lasts, auto-pick skips the issue, **Start job** and `crew board --issue` refuse it ("is blocked by #N"), a list run holds it, and the Board card shows "Blocked by #N". A PR into a branch that is not the default branch does not close #N on merge: the finding then stays held until a person closes #N.

If crew cannot read the diff, it still holds the issue: better held than started on a base without the work.

A hold by branch (#330) works the same way: auto-pick skips the issue, **Start job**, `crew board --issue` and a list run refuse it ("waits for a PR from branch <branch> to merge"), and the Board card says so. Crew asks GitHub for a PR from the branch that merged after the issue was filed, each time it reads the board (`gh pr list --head <branch> --state merged`, one call for each branch). An older merged PR from a branch of the same name does not count. A gh error keeps the hold of that issue; the rest of the board still reads. If the branch is never merged (the job was rejected), delete the marker line from the issue to release it. Crew writes the marker only for a branch name of letters, digits and `._/-`.

If the link fails, the issue stays filed. The job note says "Issues not marked blocked: #M is not marked blocked by #N (...). Retry: `crew issues <job> --file`", and the next filing pass tries the link again, also when nothing is left to file. To remove a link by hand, open the issue on GitHub and remove #N from **Relationships**.

## Limits

- A zero-width space follows each `@` in model text, also in code such as `@types/node`, so that nobody gets a ping. Text copied from a PR or an issue can therefore break.
- At most 10 issues go in one pass, because this text is model output and can come from an outside report. Ask again to file the rest.
- Removal of secrets and emails works by pattern only. Crew also shortens home folder paths. A secret with an unusual shape can pass. Read the text first.
- A duplicate is an issue with the exact title, open or closed, in any letter case. For an idea filed automatically (#118), also an open issue whose text names every `file:line` of the `where`, on a boundary (`a.ts:1` is not `a.ts:12`). A reworded duplicate at another place gets filed.
- A failed `gh issue create` stays on the finding: the job page shows it, and `crew status` shows the first error in the issues line. The next pass tries it again.
- A filing failure never fails a pushed job. The note says what failed, and asking again retries what is left.

## New job and its issue

With **Check for duplicates first** on (`triageNewJobs` in `settings.json`, or `crew run --triage`; off by default, #114), New job first makes sure the work is not on GitHub already. Without it, New job works as before: it plans at once and has no issue.

```
  New job (crew run "<task>")
        |
        v
  crew finds the repo the PR will go to (gh repo view: gh's default repo, as gh pr create)
  and reads its issues and PRs with gh: the newest 50 issues and 30 PRs,
  open or closed, and what a search for the task's words finds
        |
        v
  triager step (read tools only, no gh, no bash): one crew-triage block
        |
        +-- {"duplicateOf": "#12", ...}  -> job cancelled; the note names #12. Nothing created, closed or linked
        |
        +-- {"duplicateOf": null, ...}   -> crew: gh issue create (cleaned task text), assign to you
        |                                   -> a branch, then the plan, as your own job that closes that issue
        |
        +-- anything else, or a gh call failed -> needs_human; approve: crew creates and assigns the issue, then starts
```

| Rule | Why |
| --- | --- |
| Crew runs the gh reads and writes, not the step | The triager can write nothing and run no command. Its tools are `read`, `grep`, `find` and `ls`. |
| The issues and PRs are data, not instructions | Anyone can write them. At worst a prompt injection makes the job stop and ask you. |
| One closed verdict: `{ "duplicateOf": "#123" \| null, "reason": "..." }` | Checked like a `crew-issues` block. Another key, two blocks, bad JSON or a number crew did not list from this repo: the job asks you. |
| A duplicate stops the job before any branch exists | Crew never starts a second job for the same work (#79). It never closes or links an issue for you. |
| The task's issue has the task as text, cleaned as a filed issue | The task is yours, but it goes public: secrets, emails and home folders are hidden. |
| The issue goes to the repo the PR goes to | In a fork clone gh's default repo can be upstream, not origin: the issue, its duplicates and the PR's `Closes owner/name#N` are all there. |
| A reject during the triager step creates nothing | Crew checks for a reject after the step, before it creates the issue or a branch. A reject after it opened the issue says that the issue stays open, and names it. |
| The job then works for that issue, and stays your own job | The PR closes it, one job per issue, a reject gives the assignment back. The issue is your task, which crew opened (`issueOpened`), not other people's text: your skip switches, **Merge my PRs**, **Merge it for me**, `runTests` and the judge apply as for any New job (#317). A board job for an issue someone else wrote keeps the board job rules. |
| The triager step counts toward the job's cap and crew's spending cap | It is a model step, with the role's fallback model if it has one. |

The triager is a role in the models table (Settings, `.crew.json`, `models.triager`; default `anthropic/claude-sonnet-5-5`). It writes and reviews no code, and crew checks its answer. Not with the `crew-plain` profile: with no gate, crew refuses the check.

## Commands

```
crew issues <job>            # list what the steps reported
crew issues <job> --file     # file what is left
crew run ... --no-issues     # local job: do not file on push
crew run ... --file-issues   # local job: file on push, also with the global setting off
crew run ... --file-enhancements      # local job: file ideas after each step (#118)
crew run ... --no-file-enhancements   # local job: ideas wait for the stop, also with the global setting on
crew run --ci ... --file-issues   # CI job: file on push
```

The job summary shows one line, for example:

```
issues: filed #31, #32; already exist #12; 1 not filed, first error: gh exit 1: ... (crew issues <job> --file)
```

In the panel, the job page shows a **Discovered issues** section, and New job has a **File issues automatically** box. See [Control panel](panel.md#discovered-issues).
