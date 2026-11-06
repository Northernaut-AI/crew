# 0013. Park and ask: a person grants a refused command once

Date: 2026-11-06
Status: Proposed
Deciders: Furkan, oecer

## Context
Crew runs each step as a one-shot process with no screen (`pi --mode json --print`). The permission gate can only allow or refuse. What it would ask a person about, it refuses with `(blocked: no UI to confirm)`. When Jev gives no answer, this is every command that is not read-only and not on the allowed list. #69 showed the cost: job j202611051044ffkm could not run `git commit` or the tests, and it spent $2.40 on a plan, edits and a review before it stopped at `needs_human`. #101 asks crew to stop at the first refused command, ask a person, and go on.

The gate checks a bash command in this order: crew state and outbound (refused), dangerous (ask), read-only (allowed), Tier 2 path or a path outside the project (ask), `CREW_ALLOWED_COMMANDS` (allowed), then Jev: no answer, or 30% or more destructive (ask). So an entry in the allowed list can unlock only the two Jev asks. The checks before it stay as they are, whatever crew passes. The durable engine uses the same order, with no Jev: its last ask is `Unchecked command`.

## Decision
- **Scope: commands only.** A refused command is grantable when the gate's reason is `Unchecked command (Jev unavailable)`, `Jev: possibly destructive (N%)`, or the durable engine's `Unchecked command`. Nothing else is: dangerous commands, Tier 2 paths, outbound commands and crew's state stay refused. A Tier 2 file change stops the round on its own path (#99, `tier2BlockNote`). Granting it would need a change to the gate in northernaut-pi, which this ADR does not make.
- **The full command.** The engines keep each grantable command in full, on one line (control characters become spaces, as before), up to 2000 characters, at most 10 for each step (`Step.asks`). A longer command is not grantable: a cut command is not what the step ran. The 120-character `blocked` list stays as it is for notes and logs.
- **No new status.** The job parks at `needs_human`, with `pendingCommands` (command, the gate's reason, role and round). Its note lists the exact commands and says that approve allows exactly these for one more step and reject denies them. Approve, reject, the panel, the Board, `crew status`, slot release and list run pausing already work for `needs_human`.
- **When.** After a worker or reviewer step with at least one grantable command, before the next paid step: after the worker's commit, before the review; after a review, before any check or push. A base-branch merge stop comes first, then the park, then the no-commits stop. Never for CI jobs: they have their own allowed list and no person.
- **Approve: a one-time grant.** `crew approve` (Approve in the panel) moves the pending commands to `grants` (role, next round, commands) and runs that role again in the next round. `stepRequest` adds the grant to `allowedCommands`, on top of `allowedFor`, for that step only: the person saw the exact command, so the #69 limit on the list does not apply to it. The grant is cleared when a step ends, success or not; the step keeps it in `granted`. A command refused again in its own grant step, or one a person denied, never parks the job again. The worker or reviewer prompt names the granted commands as data.
- **Reject: denial.** `crew reject` of a parked job does not cancel it. The commands go to `deniedCommands`, the job stays at `needs_human`, and no step runs: reject starts no agent, also in the panel. Every later worker and reviewer prompt says that a person denied these exact commands. Then approve goes on as from any `needs_human`, and a second reject cancels. A reject from crew itself (a list run's Cancel) cancels as before.
- **List runs.** A parked job pauses its run like any `needs_human`. The run never grants: a person approves or rejects the job.
- **#69 pre-check.** At the start of a job that is not CI, when Jev has no key (`TYPESAFE_API_KEY`, or a Typesafe or Jev login in Pi; the panel's health check uses the same test) and no allowed list applies, the note says once that every command the gate cannot check will park the job. The plan approval shows it again. It stops nothing.
- **Security.** Grants live in the job file under `<CREW_HOME>/jobs/`, which the gate keeps steps out of. This holds for both engines: the durable engine's `gateDecision` checks `touchesCrewState` first, for every tool, as the Pi gate does, and the engine refuses to start a step when the loaded northernaut-pi rules lack it. Only crew's approve writes them, from the panel or the CLI, never from a repo file or a step's output. A step cannot approve itself: the gate blocks the panel token and crew's person-only commands (ADR 0008). The gate does not yet protect `<CREW_HOME>/lists/`, `git-pins/` and `push-urls.json`. That is not fixed here.

## Options considered
- A new status `awaiting_action_approval` (the issue's first idea): clearer in a list, but every piece that already handles `needs_human` would need it too (the panel, the Board, `crew status`, list runs, slot release). Not chosen.
- Give interactive jobs CI's allowed list (#69 option 1): no stop, but it runs files the worker can write with your login, which #69's decision allowed only in a `network: none` sandbox or with `testsLocally`. Not chosen.
- Stop the job before the first step when Jev has no key (#69 option 2): cheap, but it also stops jobs that would never run an unchecked command. Chosen as a warning only.
- A live prompt through Pi's RPC mode or the durable engine's `beforeTool`: no re-run, but the step would hold its slot and its process while it waits, and the jobs run in separate processes from the panel. Not now.
- Park and ask (chosen): the job stops where the cost starts, and a person decides on the exact command.

## Consequences
A job on a machine with no Jev key now stops at the first refused command, not after more paid rounds. A re-run repeats the step's context, so each approve costs one more step.

The gate allows an allowed entry followed by plain words (`[A-Za-z0-9_.,:=/+-]`), so a grant of `npm test` also allows `npm test --watch` (a `shortcut:` comment in `src/flow-steps.ts`). Exact-only grants need a change to the gate. A command with a newline (a heredoc) is kept as one line, so its grant does not match the real command; the gate refuses it again, and it does not park again.

Reject of a parked job now denies instead of cancelling, so a person rejects twice to cancel it. The panel's sheet says so.

The #69 warning reads the Jev key when the job starts. A sandbox job with `network: none` gets its allowed list only at its first step, so it can get the warning although its list applies.
