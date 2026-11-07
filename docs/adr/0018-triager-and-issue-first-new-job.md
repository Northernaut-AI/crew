# 0018. A triager role, and New job files its issue first

Date: 2026-11-07
Status: Proposed
Deciders: Furkan (approval rules), Claude (implementation)

## Context
A New job has no GitHub issue, and nothing checks that the work does not exist already. #79 showed the cost: a second job and a second PR for the same work. #114 asks crew to check the repo's issues and PRs first, then file the task as an issue, assign it, and only then start.

The check must read issue and PR text that anyone can write on a public repo. A crew step with `bash` can run any command that Jev rates safe, and with no Jev the gate refuses them, so a role cannot be both able to run `gh` and unable to write.

## Decision
A setting, `triageNewJobs` (settings.json only, off by default; `crew run --triage` / `--no-triage`), turns on a duplicate check for New job. Before any branch exists, crew (host code) resolves the repo the PR will go to (gh's default repo, as `gh pr create` resolves it; upstream in some fork clones) and reads its issues and PRs with gh and puts them in the prompt of a new `triager` role, as data. The triager has `read`, `grep`, `find` and `ls` only. It answers one closed JSON verdict, `{ "duplicateOf": "#123" | null, "reason": "..." }`, checked like an issue block; a number must be one crew listed. A duplicate cancels the job and names it. No duplicate: crew creates the issue in that repo (`issueRepo`) with the cleaned task text, assigns it to the gh user, and the job runs as a board job for that issue; its PR says `Closes owner/name#N`. A reject during the triager step creates nothing. Anything else, or a failed gh call, waits at `needs_human`, and approve files the issue and starts. Crew never closes or links. The step counts toward the job's cap and the spending cap, with the fallback model rules. The triager has no vendor rule: it writes and reviews no code, and crew checks its answer.

## Options considered
- The triager runs `gh issue list/view` itself with `bash`, and `CREW_ALLOWED_COMMANDS` holds the gh reads: it can read more, but its other commands go to Jev, so it could write files; a search with quotes is not a plain argument, so it parks without Jev. Not chosen.
- Crew reads with gh and the step only judges (chosen): the step can write nothing and run nothing, and the same host search serves the duplicate check of #118.
- Crew compares titles itself, with no model: cheap, but a reworded task is missed, and the issue asks for a judgement. Not chosen.
- The triager closes or links duplicates: other people's issues would change on a model's word. Not chosen.

## Consequences
With the setting on, every New job spends one cheap step before its plan, and needs a GitHub `origin` and a gh login. A triaged New job is a board job: the PR closes its issue and one job holds the issue, but the skip settings and `runTests` no longer apply to it. The issue crew opens is public, with the person's task text and gh login. The triager sees at most the newest 50 issues, 30 PRs and 40 search hits, with the start of each body: an older duplicate with other words can be missed, and then the person, who reads the plan, still can stop it. A prompt injection in an issue can at worst stop the job, as a doubt or as a wrong duplicate that it names.
