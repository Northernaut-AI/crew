# 0023. Layers before a person: precedents, a judge, automatic first answers

Date: 2026-11-08
Status: Proposed
Deciders: Furkan, oecer

## Context
The owner wants a person called only when something is truly wrong and the job cannot move (#208). Before this change:

- A command the gate could not check (no Jev, Jev unsure, Jev unavailable) parked the job at once (ADR 0014, #101), and the next job in the same repo asked again (#180).
- No commit, no verdict, a failing test after its fix rounds, a left branch and a base conflict each stopped the job, although one fixed next step usually works (#179).
- A reviewer on the model that wrote the code could review it (ADR 0019), and tends to agree with itself (#181).
- Each stop was a separate call on the person (#182).

Crew already has what it needs to decide more: the person's past answers, Jev's rating of each command (#205, the gate log's `jev`), and how past jobs ended. Limits: the gate's own rules (outbound, dangerous, Tier 2, paths outside the project, crew's state, environment readers) must stay as they are; a grant must stay exact (`CREW_GRANTED_COMMANDS`, ADR 0014 update); nothing may read or keep a secret; and crew has no channel to a person beyond the panel and the CLI.

## Decision
Crew tries layers in order before it parks or stops for a person. `autoAnswer` in `settings.json` (global, a folder's own value first; default on; never `.crew.json`) turns all of them off.

| Layer | What decides | Can it allow? |
| --- | --- | --- |
| 0. Rules | The gate's fixed rules | No: they refuse as before. |
| 1. Precedents | `<CREW_HOME>/decisions.jsonl`: the person's grants and rejects in this repo | Yes: the person's grants, as exact grants. |
| 2. Judge | One model call with no tools | Yes, for one step, with a checkpoint. |
| 2. Automatic first answers | Fixed rules, once per cause | One more step of a fixed kind. |
| 3. Person | | Everything else. |

```
  step ends --> gate refused commands it could not check
                  |
                  +-- refused before by you (precedent) --> denied, no park
                  |
                  +-- judge may grant all? (Jev < 0.7, or a repo script; not the stop list)
                  |       no --> park
                  |       yes --> one call: grant --> checkpoint --> same role, round + 1, exact grant
                  |                          ask / error / timeout / malformed --> park
                  v
  other stops --> automatic first answer once per cause --> fails again --> person
```

- **Precedents (`src/decisions.ts`).** One JSON line each, only appended: `repo` (the main checkout, compared by `folderKey`), `command` (exact, trimmed), `decision`, `by` (`person`, `judge`, `precedent`), `job`, `time`; a job's `outcome` and a person's removal are lines of their own. A person's approve of a parked job records the commands as granted (not with `--once`, the panel's **Only this job**); a person's reject of a parked job records them as rejected. At each worker or reviewer step start crew reads the repo's precedents again: the granted ones go to the gate in `CREW_GRANTED_COMMANDS` (at most 50, 32 000 characters), the rejected ones are denied without a park ("rejected before by you"). Never kept: a command over 2000 characters or with a hidden character, a person-only crew command, anything `redact` would change. Never reused: a command that reads the environment, or one from a job marked `reverted`. Only a person's answer is a precedent. `settings.json` stays the place for settings; `decisions.jsonl` is data.
- **The judge (`src/flow-judge.ts`).** Only for a park whose commands are all grantable, with a permission gate, in a local job. Model: the reviewer's when it differs from the worker's, else the reviewer's fallback, else the worker's at a higher reasoning level; the step records which. Input: task, plan, `git diff --stat` and at most 4000 characters of diff, the commands with Jev's ratings, at most 20 precedents, all through `redact`. Answer: exactly `{ "decision": "grant" | "ask", "reason": "<one sentence>" }`. Crew lets it grant only a command Jev rated below 0.7, or with no rating one of the repo's own commands (`repoCommands`, `allowedCommands`); never a command on the stop list (`commandStop` in `src/list-stops.ts`: deletions, dependency and lockfile changes, migrations, and path words on the list run's stop rows: `.env`, Tier 2, CI config, lockfiles, the rules files, `.gitmodules`) or one that reads the environment. At most 3 calls a job, a 2-minute limit, and only when the job's cap and crew's spending cap allow; its cost goes to the parked step, so both caps count it. A grant is recorded by `judge`.
- **The checkpoint (`src/git-checkpoint.ts`).** Before the step runs with a judge's grant, crew saves the tree (tracked changes and untracked files, not ignored ones) as a commit on `refs/crew/checkpoints/<job>/<n>`, through a copy of the index, so the branch, the index and the stash stay as they are; with `runTests` it runs the tests there. After the step, if the tests fail where they passed at the checkpoint, crew resets the branch to the checkpoint's parent, puts every file back (in a job worktree it also removes untracked files the step added), and parks on the same commands with both facts in the note. The job page lists each checkpoint with its commands.
- **Automatic first answers (`src/flow-auto.ts`, #179).** Once per cause until the person next approves: a failing test after the fix rounds gets one more worker round with the output; a base conflict, or a base that keeps moving, gets what the person's approve does (the resolve round of #94, or one more merge), unless a conflicted file is on the stop list; no verdict gets the reviewer again in a new round (a fresh session); no commit gets the worker again; a left branch is checked out again. Each counts toward the caps and is shown on the job.
- **#181 (`src/review-model.ts`).** A reviewer whose model is a worker step's model in this job runs on the reviewer's fallback, else the planner's model or fallback, else the worker's fallback, and the step records why. With none it runs at a higher reasoning level, and the PR body has one line that says so. No warning for a person.
- **#182 (`src/calls.ts`).** Crew has no notification channel beyond the panel and the CLI. Calls that can wait (a push approval of an APPROVE with no Tier 2 or protected-file note, a finished job, filed issues, a judge's grant, an automatic answer that worked) go to `<CREW_HOME>/calls.jsonl`. The panel's Jobs page shows the newest summary that is due (fixed windows of `summaryMinutes`, default 60), its waiting count leaves out a push approval until its summary, and `crew status` prints the same summary. Every other stop is a call at once. `summaryMinutes: 0` keeps today's behaviour.

## Options considered
- Do nothing: every unchecked command and every stop keeps waiting for a person, and the same command is asked again in every job.
- Lasting grants in `settings.json` (#180's first idea): settings and data in one file the panel rewrites whole, and no record of rejects, judge grants or outcomes. Not chosen: `decisions.jsonl` is append-only data.
- A judge that is an agent with tools: it could read more, but it could also act, and its cost and time are harder to bound. Not chosen: one call, no tools.
- Let the judge grant any Jev rating: a command Jev rates as likely destructive would run unattended. Not chosen: 0.7 is a high cut, and the checkpoint is the second net.
- Raise the gate's Jev threshold (#190): needs northernaut-pi, and data first. Still open; the precedents and the gate log's `jev` give that data.
- Precedents, a bounded judge with a checkpoint, fixed first answers, and a summary (chosen).

## Consequences
- Fewer parks and stops: a repeated command, a safe command Jev was unsure about, and the usual fixed next steps no longer wait for a person.
- More unattended grants. ADR 0014's condition for them (exact grants in the gate) holds; each grant still runs code in the repo that the worker may have changed, with the person's login and network. A checkpoint puts the git tree back; it cannot undo what a command did outside git (a database, a cache, another folder the gate did not see). The same no-sandbox limit as every grant (#195 to #197).
- The judge spends money: at most 3 calls a job, counted in both caps.
- A precedent is per repo, not per role or per branch, and a person's Remove is the way to take one back. Crew has no CLI for Remove or for marking a job reverted yet: the panel removes, and `markReverted` is there for #189's revert net.
- A `done` job's outcome is `merged` (it pushed its PR); crew does not watch whether the PR merged.
- The panel's waiting count can lag a push approval by up to `summaryMinutes`.
- Tests that cover the person's path turn `autoAnswer` off in their crew homes; `tests/layers.test.ts` covers the layers.
- `src/decisions.ts`, `src/flow-auto.ts`, `src/flow-judge.ts`, `src/review-model.ts`, `src/calls.ts`, `src/git-checkpoint.ts` and `src/run-options.ts` (moved out of `src/settings.ts`) join Tier 2.

## Update (2026-11-08, review round 1)
- **Who the layers are for.** A CI job and a fix job (someone else's PR) get no precedents and no judge, and a fix job's grant is never recorded. A board or issue job gets the person's precedents, but no judge: it would read a stranger's text. The automatic first answers that grant no command apply to every job with a gate.
- **The judge reads no repo file.** Its one call runs in a new empty temporary folder (deleted after), with Pi's `--no-context-files` (Pi 1.4.0 and 1.5.0) and with no AGENTS.md section or instruction in the durable and Claude Code engines (`StepRequest.noContext`). The task is cut to 4000 characters, precedents from reverted jobs are left out, a command the person rejected before is never its to grant, `MAX_JUDGE_CALLS` counts model calls (`job.judgeCalls`), and a grant keeps the test-fix count.
- **A restore touches only the job branch.** `restoreCheckpoint` refuses unless HEAD is `refs/heads/<job branch>`; the reviewer path checks the branch after the step, before any check or restore. Staged changes end unstaged. A job that ends (done or cancelled) deletes its checkpoint refs.
- **A left branch is put back only when the step moved nothing.** Crew records every local branch's tip at each worker or reviewer step start (`job.branchTips`); the branch the step went to must have the same tip, and a detached HEAD must hold no commit beyond the job branch's tip.
- **More of the stop list.** Lockfile changers, network code runners and git writes outside the tree (and `git -c`) are never the judge's to grant.
- **Lasting grants are visible and undoable from the CLI.** `crew approve` prints what it kept and `crew precedents --remove <id>`; `crew precedents [--repo] [--remove]` lists and removes (a person's command). A park for other commands asks again about a command the person rejected before, marked, so an approve replaces that answer. Precedents are keyed by git's top level and real path, the 50 kept are the newest, and the panel saves `autoAnswer` for the folder **Applies to** names.
- `Crew.step` moved to `src/flow-role-step.ts` (Tier 2) for the file limit.

## Update (2026-11-08, review round 2)
- **The stop list fails closed.** A denylist of patterns is passed by shell syntax (`sh -c 'rm -rf build'`, backticks, `/usr/bin/npx`, `\\rm`, options before a subcommand). The judge may grant only a command of a plain shape (`notPlain`): printable ASCII only; no quote, backslash, `$`, backtick, `(`, `)`, `{`, `}`, `<`, `>`, `*`, `?`, `[`, `!`, `#` or `~`; no `sh`, `bash`, `zsh`, `dash`, `ksh`, `pwsh`, `cmd`, `eval`, `exec`, `xargs`, `env`, `sudo`, `nohup`, `time`, `timeout` or `nice` as any word; and no path as the command word of a part (split on `&&`, `||`, `;`, `|`, `&`). The stop words are then checked on every word of each part, options skipped, so an option before a subcommand (`npm -D i x`, `yarn --cwd x add y`, `git -C x -c ...`) and the aliases (`npm i`, `npm x`, `bun x`, `cargo b`) hit, as do `git branch -d/-D/-f/-m/-M/-c/-C`, `git checkout -B` and `git switch -C`. Anything else parks.
- Turning the layers off clears a resumed step's precedents. A job that ends as `failed`, `proposal` or `ready` also deletes its checkpoint refs (a failed job resumed later has no checkpoint to restore).
- After the merge with #213: on an engine that holds a step to its budget (Claude Code), the judge's call reserves its budget against crew's spending cap while it runs and releases it once its cost is saved, as a step does. The service worker cache is `crew-panel-v23`.
- A checkpoint keeps each file's bytes and a restore writes them back as they were: both run with `core.autocrlf=false` (Git for Windows turns it on), and the save hashes stat-clean files again (`git add --renormalize`). A repo's own .gitattributes still apply.

## Update (2026-11-08, #221 and #217: a finished job never parks over a read-only check)
A real Claude Code job on Windows (j202611081954g293, "Add one line at the end of README.md") called the person three times after round 1 committed the work: each time over a read-only check the gate could not read (`cd "<project>" && git status --short && tail -c 20 README.md | od -c | tail -3`), which the judge refused for its `"`, and round 2 made no commit on a task already done, which got "ask the worker again". The owner's rulings:

- **Deny and continue (layer 2, `denyAndGo` in `src/flow-auto.ts`).** A worker round that parks, when every refused command was refused only as unchecked (every refusal is one of the asks by its whole command: `Refusals` counts the others in `otherRefusals`, so two commands whose 120-character `blocked` lines are the same cannot hide one; no Tier 2, outbound, dangerous or crew-state refusal; no Jev rating; no command too long or with a hidden character; no environment reader by crew's or the gate's readers; no crew command for a person), the worker's report does not say `Task: not done`, the round has a commit (or the report says `Task: done` and the branch has the job's work), and the stop list needs no person on the job's diff. Crew then denies the commands for this job, as a person's reject does (`deniedCommands`; later steps are told not to run them; no precedent), and the review is next. Once per job per command. Same "who gets the layers" table as the judge: never a CI, fix or board job; never with `autoAnswer` off. The answer is `auto` with cause `deny`, `denied without you: <command>` in the job's answers and the summary, on `crew status` and the job page; the metrics count it as an automatic answer, never as a touch. Denying allows nothing, so it needs no checkpoint and no model call; it runs before the judge.
- **The undo.** `crew approve <job> --asks <id>` with a deny's id (`denyId`, 12 hex characters) takes the command out of `deniedCommands` and marks the answer failed, and approves nothing. While another process runs the job, crew writes `<jobs>/<id>.undeny` (as `.cap`) and the runner takes it at the top of its loop, before the next step. A command denied without you once is never denied without you again: its next refusal parks for the person.
- **The no-commit answer.** A worker round with no new commit whose report says `Task: done`, when the job branch has the job's work since where the worker started (`changedFiles` from the merged base) and no review read that commit, goes to the review (cause `done`), not another worker round. Without `Task: done`, or with nothing on the branch, the one retry stays.
- **`Task: done`.** The worker's prompt asks for a last line `Task: done` or `Task: not done` (`workerSaysDone` reads only the report's last non-empty line, without its crew-issues block; markdown around it is fine; fix round 1). Prose is not read: a report without the line counts as no word.
- **The judge's plain shape.** A double-quoted argument of literal text (no `$`, no backtick, no backslash but `\"` and `\\`) is plain. The words in it are still read: the stop words, the wrapper and path rules and the stop-list paths run on the shell's reading and on the command with every quote and backslash taken out, because PowerShell keeps a backslash literal and `\"` ends its quote. Everything else in the rule stays. Fix round 1: a quoted argument is never plain when a command word (after assignments) is an interpreter (`node`, `deno`, `bun`, `python*`, `ruby`, `perl`, `php`, `lua`, `osascript`, `Rscript`, `awk`, `sed` and the like), since its text is code; and the shell and wrapper words (now also `powershell` and `fish`) are matched as program names: any case, with no folder and no `.exe`, `.cmd` or `.bat`.
- **#217.** The judge and the precedents also ask the gate's `readsEnvironment` and its step 6 on disk (`readsEnvironFiles`, in the job's folder) before they grant or replay a command (`envReaderFor` in `src/decisions.ts`, the rules of `CREW_PI_REPO`). Fix round 1: with no rules that load, every command counts as a reader, so the judge grants nothing, no precedent is replayed and deny and continue parks (fails closed); rules that load but lack step 6 do the same. Fix round 2: crew reads the rules Pi runs: `CREW_PI_REPO` when set, else the gate package Pi installed from its settings (`gateRulesRepo`, the resolver of `gateProven`), else `~/dev/northernaut-pi`, so a normal install needs no `CREW_PI_REPO`. A time-of-check gap stays: crew checks a precedent at the step's start and the judge's grant before its step, and the gate allows an exact grant (its step 5) before its environment check (step 6), so a link the worker makes during the step, behind an exact grant, is not checked again. northernaut-pi is moving the environment check ahead of the exact grants; crew's `gateDecision` should follow the same order then.

Not in this change: northernaut-pi's read-only list (`od`, `hexdump`, `xxd`, literal `echo`/`printf`, pipes of read-only commands, #221's third cause) is the gate's, in its own repo.

### Fix round 1 (review of #221)
- Deny and continue reads `otherRefusals` from `Refusals`, which counts every refusal that is no whole ask: another reason, no command (a file change the gate could not check, a WebFetch refused as outbound), an ungrantable ask, or one past `MAX_ASKS`. The cut `blocked` lines are display only.
- A quoted argument is never plain when a command word is an interpreter or a shell, matched as a program name. Fix round 2: an interpreter is plain with a quoted literal unless one of its options takes inline code (`-e`, `--eval`, `-p`, `--print`, `-c`, `-r`, `--require`, `--import`, `--loader`; also `-E` and `-n` for ruby and perl, `-R`, `-B`, `-E`, `-F` for php, `-l` for lua, `-eval` for erl; a short cluster by each letter), or crew cannot read its options (`awk`, `sed`, `tclsh` and the others not in `INLINE_MORE`). Shells, PowerShell and cmd stay never plain. The stop list's path words include the shell reading's whole words, so a quoted path with a space is one path.
- `workerSaysDone` reads only the report's last non-empty line; the no-commit review path skips a test-fix round, and a fix job's work starts at its first worker.
- The summary holds a deny once; `crew status` keeps every open deny; `.undeny` is one append per id, taken by moving it aside, removed by `crew delete`; an undo of a waiting job is a person touch.
- Not changed: crew's own `gateDecision` keeps the gate's step order (exact grants before the environment check) until northernaut-pi moves it.

## Update (2026-11-08, northernaut-pi pin 59840fb)
Crew's pin moved from 3edf66f to 59840fb (northernaut-pi #50, its side of #221), with `tests/fixtures/gate-rules.ts` refreshed. The gate now reads common verification commands as read-only (`od`, `hexdump`, `xxd`, `tail -c`, double-quoted literals, `>/dev/null`), so the issue's checks run with no stop. Crew follows it on the durable and Claude Code engines (`gateDecision`):
- The path scanners take `bash` (`takesBash`, a probe that fails closed): for the bash tool `2>/dev/null` and `>/dev/null` name no path; for PowerShell they do.
- A reader's file operands that are credential files (`.env`, `.npmrc`, ...) or links out of the project or to Tier 2 (`readerLinkHits`, with `readsFileOperands`) join the Tier 2 refusal.
- The environment check of step 5 comes before the exact grants (`refusedBeforeGrants`): a link to an environment file, a reader's link crew cannot clear, a recursive read from `/` or `/proc`, or `printsEnvironment`. This closes the time-of-check gap of fix round 1 for these readers. A wider reader (`env CI=1 npm test`) still goes after the grants.
- Such a refusal is no ask a person can grant: after the step, crew marks it `environment reader` (`markEnvReaders`), and the park note and the panel offer reject, or doing it by hand, with the reason, never "Approve allows exactly this command".
- `readsEnvironFiles` (Jev, the judge, the precedents) also asks `printsEnvironment` and a reader's `readerLinkHits`; rules without them fail closed.

