# 0034. An answer does what it says

Date: 2026-11-13
Status: Accepted
Deciders: oecer

## Context
Job `j202611122244bxri` (#320) skipped both approvals and still asked the owner three times, and an approve did not move it on:

- The planner did not check the tier of `src/engines/claude-json.ts` and wrote "2" in its Tier cell. `plannedTier2` counts that cell as a Tier 2 hit, and no skip passes a Tier 2 plan stop. No Tier 2 glob matched the file, and the gate later let the worker change it.
- The reviewer's `npm ci --include=dev 2>&1 | tail -3` waited for the owner. The skip switches cover only the plan and the push. The judge was off because `fromOthersIssue` counts every issue job as other people's text, but the owner wrote #320.
- After the approve, the worker made its commit. The reviewer then made crew's own commit subject (`crew: ` + 60 characters of the task, cut mid-word) a [must] item. No step may run `git commit`, so six worker rounds did nothing, and each one stopped for an approve that changed nothing.

A Tier 2 stop also asks the owner to approve, but the approve cannot let the job go on: the note says "a crew step cannot change Tier 2 files", and the gate refuses the next worker round in the same way (#293 holds it). Job `j20261110205659ct` ran 27 worker rounds like this.

The panel has the Tier 2 files on a page of their own, with their own scope and their own save button, away from **Who is asked**.

## Decision
An answer does what it says.

1. **A yes at a Tier 2 stop lets the job go on.** On approve, crew frees the Tier 2 globs that match the files the stop named, for that job only (`job.tier2Lifted`). Crew's own checks leave them out (`jobTier2Sources`). The gate gets a freed built-in entry in `CREW_TIER2_EXCLUDE` (only in a folder with no `risk-map.yml`, where the gate reads it), and a freed path from the settings is not sent in `CREW_TIER2_GLOBS`. Crew can free only the built-in list and the owner's own paths. The gate's Always entries, Claude Code's config and a repo's `risk-map.yml` entries stay with a person: the stop note names them and says "make that change yourself, then approve". The #293 hold lets a freed path through.
2. **Skip Tier 2 rules** (`skipTier2`, settings only, for all folders, off by default) frees the same files at the start of the owner's own jobs (a New job, or an issue the owner wrote). It never frees secret files (`.env*`, `.npmrc`). Its exceptions (`skipTier2Except`, globs, for all folders) still ask: crew keeps them in its own checks and sends them to the gate as Tier 2 for a job that skips, and a person's yes at their stop frees them as any other freeable path.
3. **A Tier cell of 2 with no Tier 2 file behind it is the planner's guess.** It stops no job that skips the plan; with plan approval on, the note says so. `tier2: proposal` still ends such a plan as a proposal. The planner gets the job's real Tier 2 globs in its prompt.
4. **Skip mode asks no one about a command.** With both approvals skipped and no list mode, a command the gate could not check goes to the owner's earlier answers and the judge first. A command they do not allow is denied for the rest of the job, logged in the job's answers, and the job goes on. A worker round with no commit gets one more round (`workerAgain`), then stops with the refused commands named, not with a question.
5. **An issue the owner wrote is the owner's own job** (`issueByOwner`), as an issue crew opened for the owner's task is (#317). Crew reads the issue's GitHub author (`user.login`) at the start and compares it with the gh login. A failed read counts as someone else's.
6. **Crew's commit subject** is the first line of the task, cut at a word with "...". The reviewer is told that crew writes commit messages and that a commit message is never a [must] item.
7. **The panel puts Tier 2 files under Who is asked**, on the Approvals and merge page: the **Skip Tier 2 rules** switch, a box for its exceptions, a text box for files and folders (a line that ends in `/` is the folder and everything in it), and, folded, the paths that apply, the built-in list and the Board choice. The page's **Applies to** scopes the box, and **Save changes** saves it. The Tier 2 files page, its scope, its rows editor, **Save paths** and `POST /api/globs` are removed.

## Options considered
- Keep the stops, and say more clearly that a person makes the change: the owner asked for a yes that lets the job go on, and a stop that loops on an approve wastes rounds and money.
- A yes frees every Tier 2 file for the job: it would also free files the person did not see. The person's yes frees only the files that the stop named (chosen).
- Change northernaut-pi so that a yes also frees a `risk-map.yml` entry or an Always file: a change in two repos and a gate pin move, for files that should stay with a person. Not now.
- Skip mode also skips the judge and refuses every unchecked command: safer, but the owner then loses the help the judge gives.
- Skip mode refuses no command, and the judge's "no" goes to the owner: that is the behaviour the owner reported as broken.

## Consequences
- With both skips on, a command the judge does not clear is refused. A job can then do less, and its report says why. To get a command run, the owner adds it under **Allowed commands**, or turns one skip off.
- `skipTier2` lowers a guard on purpose. The panel shows its risk at the switch. Secrets, the gate's own files, Claude Code's config and `risk-map.yml` entries still need a person, and the push stop list still stops for secret files and crew or tool config.
- An issue body that a collaborator with write access edited before the start counts as the owner's text. Board jobs for other people's issues are unchanged.
- **Delete outside the project folder** under Who is asked was asked for as well. It is not built: the gate refuses a command that touches a path outside the project before it reads a grant (rule `outside`, or `danger:rm-rf`), so crew cannot ask the owner and then let the command run. It needs a gate change in northernaut-pi.
- `job.tier2Lifted` and `job.skipTier2` are new optional job fields; an older job file has neither and behaves as before. `settings.skipTier2` and `settings.skipTier2Except` are new optional keys; the exceptions count with the global `tier2Paths` against the settings' share of the gate's 100 globs; an older crew refuses a settings file with it (`unknown setting`).
