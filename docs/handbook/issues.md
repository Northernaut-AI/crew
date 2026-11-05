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
  search for the same title, open or closed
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
| You run `crew issues <job> --file` | Yes, at any status except a running one. |
| You tap **File issues (N)** in the panel | Same as above. |

A rejected or failed job can therefore still file what it found.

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

## Limits

- A zero-width space follows each `@` in model text, also in code such as `@types/node`, so that nobody gets a ping. Text copied from a PR or an issue can therefore break.
- At most 10 issues go in one pass, because this text is model output and can come from an outside report. Ask again to file the rest.
- Removal of secrets and emails works by pattern only. Crew also shortens home folder paths. A secret with an unusual shape can pass. Read the text first.
- Only an exact title counts as a duplicate, in any letter case. A reworded duplicate gets filed.
- A filing failure never fails a pushed job. The note says what failed, and asking again retries what is left.

## Commands

```
crew issues <job>            # list what the steps reported
crew issues <job> --file     # file what is left
crew run ... --no-issues     # local job: do not file on push
crew run ... --file-issues   # local job: file on push, also with the global setting off
crew run --ci ... --file-issues   # CI job: file on push
```

The job summary shows one line, for example:

```
issues: filed #31, #32; already exist #12; 1 not filed (crew issues <job> --file)
```

In the panel, the job page shows a **Discovered issues** section, and New job has a **File issues automatically** box. See [Control panel](panel.md#discovered-issues).
