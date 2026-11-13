# 0035. A yes allows what crew refused

Date: 2026-11-13
Status: Accepted
Deciders: oecer

## Context
Job `j202611131219hnpo` (#10 of load-planner, both approvals skipped) asked the owner again and again, and an approve changed nothing:

- In round 2 the worker ran `node scratch_check.mjs; rm scratch_check.mjs; git status --short`. The judge may not grant a deletion (`partStop`), and skip mode denied the command for the rest of the job (ADR 0034, point 4). Crew then committed the scratch file the worker could not delete.
- The reviewer made the file a [must] item. A Claude Code worker has no tool that deletes a file. Its prompt said crew denied `rm scratch_check.mjs` and "do not run it again, or variants". So rounds 3 to 7 made no commit, and the job stopped for a person each time.
- The stop note said only "worker made no new commits": the refused command was not named, because the worker did not try it in that round. An approve started the next round with the same deny. The owner could not tell what to approve, and the approve could not help.

This is the loop ADR 0034 named: a stop that asks for an approve that does nothing.

## Decision
A yes does what the note says.

1. At a stop that sends the worker again (`needs_human`, next step `working`), a job that skips both approvals allows the commands skip mode denied (`allowCrewDenied`): they become the grant of the next worker round only (`job.grants`), leave `deniedCommands`, and their deny answer is marked `failed` ("allowed by your approve"). The worker's prompt then says a person allowed these exact commands.
2. A command no grant could allow (`step.ungrantable`: outbound, environment reader, danger rows) stays denied. The note does not offer it.
3. The yes is no precedent for later jobs (`recordDecisions` is not called): the owner answered a stop, not the command's own question.
4. The stop note (`skipModeNote`) names every refused command that still stands, not only those of the last round, and says that approve allows them for one more worker round.

## Options considered
- Let the judge grant `rm` of a file the job itself added: a judge change that needs the job's diff and its untracked files, and it would not help a job where the deny already stands. Not now.
- Give the worker a delete tool: the Claude Code engine's tool list is fixed by ADR 0021, and deletion stays with a person by ADR 0024.
- Make skip mode ask a person for a deletion: the owner asked for no question in skip mode (ADR 0034).
- Lift the deny on every approve: a yes at a Tier 2 or push stop would allow commands the owner did not see. Chosen instead: only where the approve starts a worker round, with the commands in the note.
- Do nothing: the job loops, one worker round for each approve.

## Consequences
- The owner's yes allows one run of the exact commands the note names, with the owner's login and network (`GRANT_RISK`). The note shows up to three; the job's answers list all of them.
- If the worker still cannot finish after the grant, the job stops again with the same note and no command left to allow. That stop is true.
- A job file from before this change behaves the same: the data it reads (`answers`, `deniedCommands`) already exists.
