# CI mode

`crew run --ci` runs a job on a CI machine with no human. Nobody approves anything, unless you add `--confirm-pr`. The job runs to one outcome, and a fix always ends as a **draft** PR.

```
crew run --ci --issue <owner/repo#N> [--repo <path>] [--result result.json]
crew run --ci "<task>"               [--repo <path>] [--result result.json]
```

For all flags, see [`crew run --ci`](cli.md#crew-run---ci).

## Flow

```
  read once, before any step:
    test command, cost cap, Tier 2 globs, allowed commands
        |
        v
    planner  (plan accepted automatically)
        |  plan touches Tier 2 ----------------> [proposal]
        |  plan has no scenarios --------------> [needs_human]
        v
    reproducer  adds failing tests; crew commits them
        |
        v
    crew runs the test command: it must FAIL
        |  it passes --------------------------> [needs_human]
        v
  +-> worker  crew commits its work
  |     |  no new commit ----------------------> [needs_human]
  |     v
  |   reviewer
  |     |  NEEDS HUMAN ------------------------> [proposal]
  |     |  no verdict, or no rounds left ------> [needs_human]
  +-----+  REQUEST CHANGES, rounds left
        |  APPROVE
        v
    crew's checks on the reviewed commit:
      no Tier 2 file changed ------------------> else [proposal]
      nothing uncommitted ---------------------> else [needs_human]
      reproduction test not weakened ----------> else [needs_human]
      every scenario has its test -------------> else [needs_human]
      crew runs the test command: it must PASS -> else [needs_human]
        |
        v
    --confirm-pr?  yes --> [awaiting_push_approval], wait for crew approve
        |
        v
    --handoff?  yes --> write bundle ----------> [ready]
        | no
        v
    git push + gh pr create --draft -----------> [done]
```

The model's word is never the pass or fail signal. Crew runs the test command itself.

## Wait before the push: --confirm-pr

With `--confirm-pr`, every step and check runs, and then the job waits at `awaiting_push_approval`. `crew approve <job>` pushes with plain `git push` and opens the draft PR.

This is off in the CLI, so unattended runners keep working. It is on by default in the panel.

An approval or a resume in a later process keeps the CI rules: no tokens for Pi, plain push, draft PR, and the job's own base branch.

## What crew reads at the start

Crew reads these once, before any agent runs, so a step cannot change the rules that judge it.

| Item | Source |
| --- | --- |
| Test command | See [How crew finds the test command](configuration.md#how-crew-finds-the-test-command) |
| Cost cap | See [Budget](budget.md#where-the-cap-comes-from) |
| Tier 2 globs | [`risk-map.yml`](configuration.md#risk-mapyml), and the `tier2Paths` in the [settings](configuration.md#tier-2-paths-in-the-settings) of the machine that runs the job |
| Allowed commands | `product-pack.yml` `commands.*` with no template, plus the test command |

With no test command, the job goes to `needs_human`.

## Scenarios

The planner adds a table of test scenarios, which a person repeats in staging:

```
| S1 | <the reported case> | <what a person clicks or types> | <exact values> | <what they should see> |
```

- Rows use `S1`, `S2`, and so on. Plain numbers are plan steps.
- At most 8 are asked for. Crew reads at most 12.
- A scenario covers only behaviour that this fix changes or protects.
- The reproducer writes one test for each scenario, with `scenario-<n>` in its name. In Python or Go: `test_scenario_2` or `TestScenario2`.
- The reported case must fail before the fix. The other scenarios may already pass.

## Who commits

The permission gate blocks `git add` and `git commit` for agents in CI. The prompts tell agents not to try. Crew commits for them.

| After | Message |
| --- | --- |
| reproducer | `test: reproduce the reported bug (crew)` |
| each worker round | `fix: make the reproduction test pass (crew round N)` |

The commit uses `git add -A` (`.gitignore` is honoured), the identity `Northernaut fix team <fix-team@users.noreply.github.com>`, no shell, and an empty `core.hooksPath`, so no repo hook runs.

`--run-hooks` lets the repo's hooks run on these commits. It is off by default, because a hook is repo code that a step can edit, and it runs outside the permission gate. Crew removes variables that look like secrets. A hook can still use a `gh` login and the checkout's git credentials: the same exposure as the test command.

## The reproduction test guard

Crew reads `git diff -U0` from the reproducer's commit to the fix, for the reproducer's files. Crew accepts added lines. These stop the job:

- A removed or changed line.
- An added `.skip`, `.only`, `.todo`, `.skipIf`, `.failing`, `.fails`, `xit`, `xtest`, `xdescribe`, `fit` or `fdescribe`.
- A binary change.

## Outcomes

| Job status | Result status | Exit code | Meaning |
| --- | --- | --- | --- |
| `done` with a PR | `pr_opened` | 0 | Draft PR opened. |
| `ready` | `ready` | 0 | Hand-off written. |
| `needs_human` | `needs_human` | 2 | A human must act. |
| `proposal` | `proposal` | 2 | Tier 2: a written proposal, no code pushed. |
| `over_budget` | `over_budget` | 3 | Over the cap. |
| any other | `failed` | 1 | An error stopped the job. |

An awaiting status counts as `needs_human`, so a job that waits at `--confirm-pr` exits 2.

## Result file

`--result <file>` writes this JSON. Crew redacts tokens. Crew writes the file even if the arguments are wrong. `costUsd` can pass `costCap` when the last review crosses it: the run still pushes and exits 0, so a runner that bills or alerts must compare the two. `costCap` is `"unlimited"` for a job with no cap (#396): check for the word before you compare.

```json
{
  "status": "pr_opened",
  "prUrl": "https://github.com/owner/repo/pull/12",
  "branch": "crew/j202611021906ab12",
  "proposal": "only for status proposal",
  "reason": "only if the job has a note",
  "costUsd": 1.2345,
  "costCap": 5,
  "tests": {
    "before": { "command": "npm test", "exitCode": 1 },
    "after": { "command": "npm test", "exitCode": 0 }
  },
  "steps": [{ "role": "planner", "round": 1, "status": "done", "costUsd": 0.4 }]
}
```

## The run log

Crew prints one line for each step to stderr. The run log outlives the artifacts, so it has no model text, file contents, diffs or issue text.

```
crew ci step: worker round 1 done $0.812 tools 14  blocked: curl https://example.com | rm -rf build
```

The blocked commands are shell commands that the permission gate refused. Each is one line of at most 120 characters, with tokens redacted, and at most 20 for each step run.

Then crew prints one summary line to stdout:

```
crew ci: pr_opened https://github.com/owner/repo/pull/12  $1.23
```

## The draft PR

The PR goes to the branch that was checked out. In a detached checkout, it goes to the remote's default branch. It is pushed with plain `git push`.

| Section | Source |
| --- | --- |
| `Closes owner/repo#N` | The issue, if any. The issue body is never copied. |
| Summary | The reviewer's plain-words "PR summary", sanitized. |
| Test in staging | A checkbox for each scenario, with steps, data and expected result. |
| Evidence | What crew measured itself: exit codes, commits, Tier 2, models, files, cost. |
| Before you merge | A checklist for the human reviewer. |
| Plan, Review | Collapsed, sanitized. |

Sanitizing removes HTML comments and `<details>` tags, puts closing keywords and `@mentions` in code spans, redacts tokens and limits the length.

## What a step gets

| Item | Pi steps | The test command and `--run-hooks` hooks |
| --- | --- | --- |
| `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN` | removed | removed |
| Variables with `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `CREDENTIAL`, `API_KEY` or `PRIVATE_KEY` in the name | kept (Pi needs its logins) | removed |
| `CREW_ALLOWED_COMMANDS` | set | not set by crew |
| `CREW_GRANTED_COMMANDS` | never in CI (a local job's one-time grant only) | not set by crew |
| `CREW_TIER2_GLOBS` | set when the settings have Tier 2 paths for the folder | not set by crew |
| `CREW_TIER2_EXCLUDE` | set when the settings leave built-in entries out and the repo had no `risk-map.yml` at the job's start (#143) | not set by crew |

> This is defence in depth, not a security boundary. A `--ci` step also gets no GitHub login of yours: `gh` gets an empty config folder (not logged in), and git an empty credential helper list, no prompts, no ssh agent and no ssh keys (#47). An interactive local job keeps your logins. See [Security](security.md).

## Operator settings

The repo's `.crew.json` and `product-pack.yml` belong to the customer. When you pay for the run, set these.

### CREW_MODELS

```
CREW_MODELS='{"planner":"...","reproducer":"...","worker":"...","reviewer":"..."}'
```

- All four roles are required, and no other key is allowed.
- Names use letters, digits and `. _ - / :` only.
- The repo's `.crew.json` `models` are then ignored.
- The repo can lower `maxReviewRounds` but cannot raise it above 3.
- A bad value fails the job with result `failed`, before any step.

### --cost-cap

A number above 0, at most 50, or the exact word `unlimited` (#396). See [Budget](budget.md#where-the-cap-comes-from).

`--cost-cap unlimited` is the only way to an unlimited CI job. A product-pack budget or a number `costCapUsd` in `.crew.json` still lowers it. `CREW_HOME` must have `spendCapUsd` in its `settings.json`, or the job does not start. A `costCapUsd: "unlimited"` in `.crew.json` or the settings, with no `--cost-cap` and no pack budget, is an error: "a CI job is unlimited only with --cost-cap unlimited".

### allowSameModelReview

`allowSameModelReview` in crew's `settings.json` applies to `--ci` jobs too: one setting, one meaning (#357). When it is on, a CI review may run on the model that wrote the code (#181 off), and the draft PR body says so. The model picker stays out of CI (ADR 0037); this switch does not. The repo's `.crew.json` cannot turn it on. Leave it off if you want a CI review on another model than the writer's. See [Configuration](configuration.md).

### What the repo still controls

- `tools`: it can only narrow crew's list.
- `branchPrefix`: `--handoff` needs `crew/`. Another prefix fails the job at hand-off, after the steps ran.
- The product's commands and the test command, which run inside the CI job.

`worktreeCopy` and `worktreeSetup` are for `crew board` only.

## Hand-off

Use a hand-off when the agent job must have no GitHub token.

```
  agent job (no token, network locked)          publish job (has the token)
  ------------------------------------          ---------------------------
  gh issue view runs in an earlier step         runs no repo or agent code
          |
          v
  crew run --ci --task-file issue.json --handoff out/
          |
          |  writes out/fix.bundle, out/handoff.json
          +-------------------------------> crew publish --handoff out/ --repo <path>
                                                    |
                                                    v
                                            plain git push of headSha
                                            gh pr create --draft
```

### --task-file

The output of `gh issue view N --json number,title,body`, plus `"repo": "owner/repo"`.

### handoff.json

| Field | Meaning |
| --- | --- |
| `jobId` | The job. |
| `branch` | `crew/<job>`. |
| `base`, `baseSha` | The branch and commit that the job started from. |
| `headSha` | The reviewed commit. |
| `title`, `body` | The draft PR. |
| `closes` | `owner/repo#N`, if any. |

### What crew publish checks

`crew publish` treats the hand-off as untrusted, because the agent job ran agent code and repo code. It refuses unless all of these are true:

- The branch is `crew/<job>`.
- Both commits are 40 hex characters, and they differ.
- `base` and `baseSha` are this checkout's branch and HEAD.
- `git bundle verify` passes.
- The bundle holds only that branch, at `headSha`.
- `headSha` descends from `baseSha`.

Then it runs plain `git push origin <headSha>:refs/heads/<branch>` and `gh pr create --draft --base <base>`.

### Limits

- Hand-off needs the default `branchPrefix`.
- Crew saves the base branch as `prBase`. A resumed older job, from before crew saved it, fails and does not guess.
- A hand-off job has no token, so it files [issues](issues.md) only on request.

## From the panel

The **Run in CI mode** box under **More options** of the composer's **Job options** starts `crew run --ci`. It can use a GitHub issue in place of the task, and it has boxes for `--confirm-pr`, `--run-hooks`, `--file-issues` and `--cost-cap`. It adds no `--handoff` or `--result`. It runs in your own checkout, which must be clean. See [Composer](panel.md#composer).

## The CI part of the job file

| Field | Meaning |
| --- | --- |
| `issue` | `owner/repo#N`. |
| `testCommand` | The test command, read once. |
| `tier2Globs` | The Tier 2 globs, read once. |
| `allowedCommands` | The commands that the gate allows. |
| `baseSha` | The commit the job branched from. |
| `reproSha` | The reproducer's last commit. |
| `tests.before`, `tests.after` | The exit codes that crew measured. |
| `changed` | The files that the reviewed change touched. |
| `scenarios` | The plan's scenarios. |
| `proposal` | The written proposal. |
| `handoff` | The `--handoff` folder. |
| `confirmPr` | `--confirm-pr`. |
| `runHooks` | `--run-hooks`. |
| `fileIssues` | `--file-issues`. |
