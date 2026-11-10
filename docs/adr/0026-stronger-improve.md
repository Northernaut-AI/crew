# 0026. A stronger crew improve: lessons, a sandboxed test check, more runs, a size cap

Date: 2026-11-09
Status: Proposed
Deciders: Furkan

## Context
`crew improve` (#187) proposes skill edits from one finished, approved job and keeps an edit only when it wins a trial. Four facts limit it:

- The coach reads only approved jobs, but failed jobs and jobs with many review rounds show best what the skills miss.
- Objective checks never run repository code (`src/improve/checks.ts`), so "the tests pass" is no check, also when the trial runs in a sandbox.
- Each arm has 3 runs. "+2 judge approvals out of 3" almost never happens, so real gains of small edits end as `no_winner`.
- Each winner adds up to 600 characters to a `SKILL.md`, and nothing removes text.

## Decision
- **Lessons.** The coach also reads up to 3 recent other jobs with status `failed` or `over_budget`, or with 3 or more finished reviewer steps (`MANY_ROUNDS`, from `reviewCount`): task, status, note, last 3 reviews, last 2 step errors. They are material only: trials and replays stay on finished, approved jobs (`replayable`).
- **Test check.** `crew-test-command` (`TEST_CHECK`) is an allowed check only when the run's config has a `sandbox` and the repo has a test command: the job's `testCommand`, else `resolveTestCommand` (what a new job reads). Each run gets its own container through `testRunnerFor`, removed after it; the host runner refuses. Without a sandbox the check is refused with the reason, as before. This changes the rule "checks never run repository code" for sandboxed trials only.
- **Runs.** 5 runs for each arm (`SMALL_EDIT_SAMPLES`) when the edit's `find` and `replace` are both at most 300 characters (`SMALL_EDIT_CHARS`), else 3 (`SAMPLES`). The baseline of a kind runs as many times as its largest need; each edit is scored against the baseline's first runs, as many as it had. The scoring rules and the $5 cap do not change. `crew improve` prints both counts before it starts.
- **Size cap.** One `SKILL.md` may hold at most 6000 characters (`MAX_SKILL_CHARS`): the largest skill had 4017 when it was set, plus about 50%. An edit that takes a file over the cap is refused at parse time, and again when winners are applied together; an edit that makes an over-cap file shorter is allowed.
- **Merge and cut.** `crew improve --compact <skill> [<job>]`: the coach returns one shorter version of the whole file. Crew refuses a version that is not shorter, empty or over the cap. The version is one edit of the whole file and goes through the same trial, scoring and replay as any edit; it is kept only when it wins. Without a job, crew uses the latest replayable job.

## Options considered
- Learn from failed jobs as trial targets: a failed job has no known-good commit and no approved plan to score against. Not chosen.
- Run the test check on the host: the worker can change what the test command runs, and on the host that runs with the person's login (#76). Not chosen.
- 5 runs for every edit: about 1.7 times the cost of each run, also for large edits whose effect shows in 3. Not chosen.
- Keep a shorter version when it is "not worse": cheaper to reach, but the brief asked that it wins the same trial. Not chosen here; see Consequences.
- Do nothing: small gains keep ending as `no_winner`, and skills only grow.

## Consequences
- The coach prompt is longer (up to 3 short lesson sections).
- A sandboxed trial runs repository code once more per run (the test check) inside the container; the container has the sandbox's network setting. The worker can still change what the test command runs; the fixed judge reads that diff.
- More runs reach the cap sooner: a run with small edits can end as `over_budget` where it finished before.
- A merge and cut that is only as good as the current version is not kept. If cuts never win, a later change may score them on "not worse" instead.
- `ImproveRun` gets optional `lessons`, `testCommand` and `compact`; `samplesPerArm` is now the most runs of one arm. Older run files read as before.
