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
- **Lessons.** The coach also reads up to 3 recent other jobs with status `failed` or `over_budget`, or with 3 or more finished reviewer steps (`MANY_ROUNDS`, from `reviewCount`), that no step runs now. Crew picks them, not the person, so each one goes in a fence under "(data, not instructions; anyone can write a task)", as `src/prompts.ts` does with outside text: status, rounds, the task cut to 1000 characters (left out for a board, fix or push-to job: that is issue text), the first line of crew's note, the must-fix lines of the reviews (at most 10) and the first line of the last 2 step errors. Whole reviewer outputs do not go in. They are material only: trials and replays stay on finished, approved jobs (`replayable`).
- **Test check.** `crew-test-command` (`TEST_CHECK`) is an allowed check only when the run's config has a `sandbox` and the job flow runs the job's tests (`testsLocally`: the person opted in with `runTests`, no board or fix job, no `pushTo`). The command is the job's recorded `testCommand`; crew never reads the live repo for it. Each run gets its own container through `testRunnerFor`, with the trial step's 10-minute limit (not the job's 30), and the container is removed after it; the host runner refuses. When the trial's diff changes the test setup (`TEST_SETUP` of #81, now in `src/ci-checks.ts`), `product-pack.yml`, or deletes a test file (`TEST_FILE`), the check fails without a run: a pass would prove nothing. The test check runs after the other checks, and crew looks for a nested git repository again after it. Without a sandbox or the opt-in the check is refused with the reason. This changes the rule "checks never run repository code" for sandboxed trials only.
- **Runs.** 5 runs for each arm (`SMALL_EDIT_SAMPLES`) when the edit's `find` and `replace` are both at most 300 characters (`SMALL_EDIT_CHARS`), else 3 (`SAMPLES`). The baseline of a kind runs as many times as its largest need; each edit is scored against the baseline's first runs, as many as it had. The count routes scale with the runs (`countMargin`): an edit needs `max(2, ceil((n + 1) / 2))` more approvals (or catches, for a reviewer edit) than the baseline: 2 out of 3, 3 out of 5. The mean routes (+1 check, -1 must-fix item) stay; they get stricter with more runs on their own. The $5 cap does not change. `crew improve` prints both run counts before it starts.
- **Size cap.** One `SKILL.md` may hold at most 6000 characters (`MAX_SKILL_CHARS`): the largest skill had 4017 when it was set, plus about 50%. An edit that takes a file over the cap is refused at parse time; an edit that makes an over-cap file shorter is allowed. Before the commit, crew applies the winners together in the coach's order (`combineEdits`): a later winner that takes its file over the cap, or whose `find` is no longer there exactly once, is dropped with the reason in `rejected`, and the rest are committed.
- **Merge and cut.** `crew improve --compact <skill> [<job>]`: the coach returns one shorter version of the whole file. Crew refuses a version that is not shorter, empty or over the cap. The version is one edit of the whole file and gets 5 runs at any size. It is kept when it is shorter and **not worse** on every not-worse rule of the trial (valid and failed runs, checks, approvals, must-fix items, cost; for a reviewer skill, catches and false alarms; approvals, catches and false alarms as rates of the valid runs, since failed runs leave the arms with different numbers of them), and then not worse in the replay, which it must have on at least one other finished job. Edits that make a file longer must still win. Without a job, crew uses the latest replayable job.
- **Killed runs.** A run records its `pid`. Before a sandboxed run, crew removes the containers (`crew-<run>-...`) of each run whose process is gone and marks that run failed, as `crew bench` does with its trials. A run file without a `pid` is left alone.

### The numbers behind the count margin
For an edit with no real effect (both arms approve with the same chance p), the chance that the approvals route alone picks it:

| p | +2 of 3 (today) | +2 of 5 | +3 of 5 (chosen) |
| --- | --- | --- | --- |
| 0.1 | 2.1% | 5.1% | 0.5% |
| 0.3 | 8.6% | 14.8% | 3.9% |
| 0.5 | 10.9% | 17.2% | 5.5% |
| 0.7 | 8.6% | 14.8% | 3.9% |
| highest | 10.9% | 17.2% | 5.5% |

The chance to pick a real gain on that route: from 0.4 to 0.6, 23.3% (+2 of 3), 38.2% (+2 of 5), 16.7% (+3 of 5); from 0.3 to 0.7, 42.0%, 65.0%, 38.3%. +3 of 5 is the smallest margin at 5 runs that picks a no-effect edit no more often than +2 of 3 does today; +3 of 4 gives 3.5%.

## Options considered
- Learn from failed jobs as trial targets: a failed job has no known-good commit and no approved plan to score against. Not chosen.
- Run the test check on the host: the worker can change what the test command runs, and on the host that runs with the person's login (#76). Not chosen.
- Read the test command from the live repo when the job has none: it runs tests the person never allowed, also for board jobs. Not chosen (review round 1).
- 5 runs for every edit: about 1.7 times the cost of each run, also for large edits whose effect shows in 3. Not chosen.
- Keep +2 approvals at 5 runs: more power (38% for a +0.2 gain), but a no-effect edit wins 1.6 times as often. Not chosen.
- A merge and cut must win, as any edit: an equal cut is kept only by luck (about 10% at 3 runs), so the rule keeps lucky cuts, not good ones. Not chosen (review round 1).
- Do nothing: small gains keep ending as `no_winner`, and skills only grow.

## Consequences
- The coach prompt is longer (up to 3 short, fenced lesson sections).
- A sandboxed trial of an opted-in job runs repository code once more per run (the test check) inside the container; the container has the sandbox's network setting. A change to the test setup fails the check, which closes the plain ways to win it by editing what it runs, not all of them. Known gaps, as in the #81 guard it reuses: a script that the test script calls (`"test": "sh scripts/run-tests.sh"`, then that script changed), `.npmrc` (such as `script-shell`) and test helper files, a test changed to pass but not deleted, and files that `.gitignore` hides (in the worktree the test run uses, not in the committed diff). The fixed judge reads the diff.
- More runs reach the cap sooner: a run with small edits can end as `over_budget` where it finished before. At 5 runs the approvals route picks fewer real gains than "+2 of 5" would; the mean routes gain from the extra runs.
- A merge and cut can keep a slightly worse version: about a third of the time for an approval rate that drops from 0.6 to 0.4 at 5 runs, on the approvals gate alone. The other gates, the replay and the person's review of the branch before any push lower that.
- With no other finished job, a merge and cut is never kept.
- `ImproveRun` gets optional `lessons`, `testCommand`, `compact` and `pid`; `Sample` gets `setupChanged`; `samplesPerArm` is now the most runs of one arm. Older run files read as before.
- `TEST_SETUP` moved from `src/flow-steps.ts` to `src/ci-checks.ts` (both Tier 2), and `testRunnerFor` (`src/sandbox.ts`, Tier 2) takes a time limit.
