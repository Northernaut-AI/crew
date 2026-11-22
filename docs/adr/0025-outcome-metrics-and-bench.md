# 0025. Outcome metrics and a benchmark of past jobs: what counts as a person touch

Date: 2026-11-08
Status: Proposed
Deciders: Furkan, oecer

## Context
The owner wants crew to call a person only when it is really necessary (ADR 0023). Nothing measures whether that works: `crew stats` shows status, step time and cost (#177). A change to a skill, a prompt, a model or the engine (#172) has no fair measure before it ships either (#178).

Most facts are in crew's home already: each job file (`steps`, `round`, `verdict`, `answers`, `checkpoints`, `prUrl`, `pushedSha`, `autoPushed`), `decisions.jsonl` (a job's `outcome`, `reverted`). One fact is not: a job file holds only its current status, so the stops a person answered in the past are gone once the job goes on. Limits: no network for metrics, no new dependency, every source file at most 400 lines (ADR 0049 replaced that limit with a byte cap), and nothing a step can write.

## Decision
**A person touch** is one answer of a person to a job that waited for one: `crew approve`, `crew reject` and `crew resume` of a stopped job (CLI or panel). Its cause is the stop it answered:

| Cause | The stop |
| --- | --- |
| `plan` | the plan approval (`awaiting_plan_approval`) |
| `push` | the push approval (`awaiting_push_approval`), not a Tier 2 one |
| `park` | `needs_human` on refused commands (`pendingCommands`) |
| `tier2` | a Tier 2 stop: a proposal, or a push approval for NEEDS HUMAN or a Tier 2 note |
| `tests` | the tests still fail after the fix rounds |
| `verdict` | no verdict |
| `rounds` | still REQUEST CHANGES after `maxReviewRounds` |
| `conflict` | the base branch: a conflict, or it kept moving |
| `commit` | the worker made no commit |
| `branch` | a step left the job branch |
| `cap` | `over_budget` |
| `failed` | `failed` (a resume) |
| `triage` | a New job's triage asks |
| `other` | any other `needs_human` |

A crash resume of a running job, a list run's own resume, crew's automatic answers, precedents and the judge are not person touches. A list run's Cancel is a reject, so it counts.

- **One new fact, `job.events` (`src/job-events.ts`).** Each stop for a person (`kind: "stop"`, from `Crew.stop`) and each person answer (`kind: "person"`, with `act`: approve, reject or resume) is one entry with its `time` and `cause`. A new job starts with `events: []`. A job saved before has no `events`: its touches, park and rounds stop are **unknown**, never zero, and each total says how many jobs it knows. The job file is crew's state, which the gate keeps steps out of (as `decisions.jsonl`). At most 200 entries a job (the oldest go first).
- **The metrics (`src/metrics.ts`).** Pure derivation from the job files and `decisions.jsonl`, per job and over a window (default 30 days, by `createdAt`), for all folders and per folder (the main checkout): person touches by cause and in total, the jobs with zero touches, worker rounds, the jobs that stopped on `rounds`, the park rate (known jobs with a `park` stop), automatic answers that worked or failed (`answers[].result`), judge grants that worked (a checkpoint `checked` and not `restored`) or failed (`restored`), PRs pushed, merged by crew and reverted, and cost per merged PR. Crew does not ask GitHub: a PR a person merged is not known, so `merged` counts only crew's own merges. Hooks for #116 and #189 read `job.autoMerge.merged.sha` and `job.autoMerge.revert` when a job has them, and a `reverted` outcome in `decisions.jsonl`.
- **`crew stats [--days N] [--folder X] [--json]`** prints the metrics under the step table; `--json` adds them under `outcomes`. The panel's System page has an **Outcomes** card for the last 30 days: a table per folder in a `<details>`, every text escaped.
- **`crew bench` (`src/bench.ts`).** Replays past finished jobs (`--jobs a,b` or the last `--last N`, default 5, finished local jobs with a plan and a start commit) with the current skills, prompts, models and engine. Each job gets a scratch worktree at its start commit (crew improve's `GitTrialEnv`), and runs the planner, the worker and the reviewer as a job would, up to `maxReviewRounds`, with the job's saved allowed list and repo commands and the person's precedents for its repo. Crew runs the job's tests as the job flow would (`testsLocally`, `testRunnerFor`, `runTestsTidy`): only for a job that ran them (`runTests`), in the sandbox container when the job ran in one, else on the host, outside the gate, with a WARNING before `--yes`. Since #186 (review I5) each job replays with its own sandbox decision (its saved `sandboxCfg`, else the host), and one that ran in the sandbox but cannot replay in one now is "not comparable: no sandbox": not replayed and left out of the totals. Per job: tests passed, rounds, the person touches it would have needed (by the causes above; every park counts, as the judge is not asked), cost; and the totals beside the job's own. Crew bench itself never pushes, never opens a PR, never writes the job file or `decisions.jsonl` (a test command on the host runs with the person's login, so it could), checks that the person's checkout is as it was after every step (as improve does), and deletes its worktrees and branches, also when a step fails. It prints the estimate (the jobs' own cost) and the cap before it starts, and spends only with `--yes`. The cap is crew improve's: `$5` by default (`--cost-cap` up to `MAX_COST_CAP_USD`), `STEP_RESERVE_USD` before each step, `FAILED_STEP_ESTIMATE_USD` for a failed one, and it does not start while crew's spending cap is reached. The result goes to `<CREW_HOME>/bench/<id>.json`, so two runs can be compared.
- `crew bench` is a person-only command (`PERSON_ONLY`). What crew checks, what the gate checks, and the limits. **The gate** (northernaut-pi) is the main line: it refuses every person-only crew command by its text, with wrapper options skipped (`env -i`, `env -u`, `xargs -I`, `time -o`, `env -S`); `bench` and `precedents` join its list in northernaut-pi, and crew's pin moves to that commit in the combined PR (until then the pinned gate at bfd6f12 does not list them). **Crew's CLI** (`src/step-guard.ts`) adds two checks: for every person-only command, any variable crew gives a step, even empty (so `CREW_ROLE= crew …` and `env -u CREW_ROLE crew …` are refused); and only for `crew bench` and `crew precedents --remove`, on Linux, a process above it that started with `CREW_ROLE` (so `env -i crew bench` is refused). The walk is not run for the other commands: crew's own tests start them as a person, and they must pass when a crew step runs them. **The judge** never grants a person-only crew command, however it is spelled (`personOnly`), and no precedent keeps one. **Known limits** of crew's checks: a process that leaves the step's tree (`setsid`, a double fork, `tmux new -d`, `systemd-run`), a terminal a step makes (`script`), macOS (no walk), and Windows (cmd's `set X=` and PowerShell's `Remove-Item Env:` remove the variables, and there is no walk). There, only the gate stops it.

## Options considered
- Do nothing: no number shows whether a change reduces person touches.
- Count touches from what the job file holds today (flags such as `skipPlanApproval`, the current note): wrong for every job that stopped twice, and a guess for causes. Not chosen.
- A separate `touches.jsonl` in crew's home: survives `crew delete`, but a second file to keep in step with the job. Not chosen: the job file holds its own history, and a deleted job leaves the metrics.
- Ask GitHub whether each PR merged (#177's idea): network, a token and time for a local report. Not chosen; crew's own merges (#116) are known without it.
- A bench that runs the real dispatcher in a second crew home: exact, but it would record decisions, calls and the spending window, and needs every action faked. Not chosen: a bounded loop of the same prompts.
- Events on the job, pure metrics, and a bench on improve's trial runner (chosen).

## Consequences
- The owner can see touches per job by cause, and compare a bench run with the jobs' own result before a change ships.
- Old jobs show as unknown until they age out of the window.
- A bench run spends money: capped, confirmed, and counted toward no job. It replays neither the judge nor crew's automatic first answers (ADR 0023), so its touches and stops are an upper bound. Its totals compare touches only over the jobs whose own touches are known, and rounds as worker rounds on both sides. A fix job (`fix-pr`, conflicts, review comments) is not replayed: its replay would lack the PR, the merge or the threads.
- `src/bench.ts` and `src/improve/trial.ts` (the shared trial step) join Tier 2: they spend money. `src/step-guard.ts` joins Tier 2: it decides who may run the person-only commands. `src/metrics.ts` and `src/job-events.ts` decide no permission and stay out.
- A bench run's spend (and an improve run's) is in no job file, so the spending cap for all jobs does not count it: `crew bench` and `crew improve` only refuse to start while that cap is reached. Each trial step gets what is left of the run's cap as its budget; Claude Code holds a step to it, Pi does not, so on Pi one step can go past the cap.
- The panel has no bench button or bench page (out of scope). The Outcomes card shows the last 30 days only; `crew stats --days` shows another window.

## Update (2026-11-08, review round 1)
- The person-only check reads every sign of a step it can (`src/step-guard.ts`): any step variable, even empty, and on Linux a step process above it; `crew bench --yes` needs a terminal. The judge never grants a person-only crew command, however spelled. See the bench bullet above for what is not enforced.
- Bench and improve check that the trial worktree is still on its own branch before crew commits the worker's tree, and bench refuses to commit a git repository a sandboxed worker made, as the job flow and improve do.
- Bench runs a job's tests as the job ran them (`testsWhere`): in the sandbox container when it ran in one, else on the host with a WARNING; a job that ran in a sandbox is never replayed on the host ("not comparable: no sandbox", #186 review I5).
- Trial steps get what is left of the cap as `budgetUsd`, so bench works on the Claude Code engine.
- Person touches need a waiting status and take the last stop's cause (a park keeps its cause through a deny); a resume counts only when the job runs again; trimming drops the oldest stops, never a touch. Bench totals compare the same jobs, rounds are worker rounds on both sides, and fix jobs are not replayed. `--json` prints only JSON on stdout. Bench checks Docker and the engine's sandbox before the first step, cleans up after a killed run, and fails only the job whose folder is gone. `--folder` compares real paths.
- Not changed here: `fileIssues` reads and writes the job file without the job lock (an approve's `events` can be lost while `crew issues --file` runs). The branch with #116 wraps it in `withJobLock`; doing it here too would conflict.

## Update (2026-11-08, review round 2)
- The bench cleanup never removes a branch only because of its name. Each trial is recorded in its run file before its worktree exists, with the tip the run last saw; the sweep before a run reads only the files of runs whose process is gone, and a branch goes only at its recorded tip (`bench/<run>-<job>`, `git branch -D` only then). A person's own `bench/...` branch, and a recorded branch with a commit nobody recorded, stay.
- The process-tree walk runs only for `crew bench` and `crew precedents --remove`, and `crew bench --yes` no longer needs a terminal (it refused a person on Windows Git Bash, over ssh and in a scheduled task). The gate is the main line; see the bench bullet above for what each part checks and the known limits.
- Every base-branch hold records its stop, so the answer after it takes its own cause (`conflict`).
- A trial step's budget is at most what crew's spending cap for all jobs has left (`spendingLeftUsd`); below the reserve there the run stops over budget. A trial step still makes no reservation of its own (#200): reservations belong to a job and a step, and a trial has neither.
- `personOnly` reads a crew command only at a command position (after `;`, `&&`, `||`, `|`, `&`, assignments and wrappers, into `sh -c` and `env -S`), so a commit message that names one is not one.
- The panel's System page warns when a step variable is in the panel's own environment: crew would refuse every action for a person.
- Not changed: the process walk fails open when `/proc` cannot be read (hidepid, another user's process); the gate covers it once crew's pin moves. A test that crew's `PERSON_ONLY` is in the pinned gate's list waits for that pin (the gate at bfd6f12 lists neither `bench` nor `precedents`).

## Update (2026-11-08, the combined branch with #116, #188, #189 and #195)
- The metrics read `job.autoMerge` as the job type now has it: merged by crew (`merged` is kept at the merge, also with no CI), left open by auto merge (the merge phase ended with no merge), left open because the PR changes CI, and reverted. `crew stats` and the Outcomes card show all four.
- A new cause, `revert`: the revert net (#189) calls the person outside `Crew.stop`, and now records that stop; the person's reject of the job is a `revert` touch. An automatic merge is never a touch.
- `crew bench` replays each job on the engine it saved (#195; a job saved before #194 on today's), and saves the engine per job. A job that skipped an approval counts a touch where the stop list (#188, ADR 0024) still calls a person, on the plan (`listPlanStop`) and on the trial's diff (`stopListPush`), with the cause `Crew.stop` would record. Bench has no push, PR or merge action.

## Update (2026-11-08, northernaut-pi pin 3edf66f)
Crew's pin moved from bfd6f12 to 3edf66f (northernaut-pi #47). The gate's person-only list now holds `bench` and `precedents`, anywhere in a command, and a test keeps it equal to crew's `PERSON_ONLY`; another checks that the Claude Code hook refuses both. The gate's `isReadOnly` takes its resolver: crew's durable and Claude Code gates pass the call's resolver, so a word that leads to an environment file through a symlink, or a recursive read from `/` or `/proc`, is never read-only. Rules without that check (`takesResolver` probes it) get no read-only shortcut at all, so an older checkout fails closed.
