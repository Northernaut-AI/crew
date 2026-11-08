# 0024. Fewer approvals, an exact stop list, opt-in auto merge and a revert net

Date: 2026-11-08
Status: Proposed
Deciders: Furkan, oecer

## Context
The owner wants crew to approve plans, push and merge its own PRs, and to call a person only when one is really needed, for example for a `.env` change or a deletion (#188, #116, #189). Before this change:

- `skipPlanApproval` and `skipPushApproval` were off by default (ADR 0008). An unattended push stopped only on file names (`PUSH_GUARD_GLOBS` and Tier 2, #77). A list run (ADR 0012) had a fuller stop table, `LIST_STOPS`, that read the real diff (deletions, removed lines, binary files, gitlinks).
- Crew never merged a PR outside a list run. ADR 0006 rejected automatic merge "for this stage" and named what it needs: a per-repo switch, trusted issue authors and a hard stop on Tier 2.
- Nothing watched the base branch after a merge.

The limits: the permission gate stays as it is (ADR 0023); every GitHub call goes through `gh` from a neutral folder (ADR 0006); there is no new token; a crew step must never cause a merge or a revert; nothing that removes an approval may come from `.crew.json`, which a worker can write.

## Decision
**1. One stop list for every unattended change (#188).** `needsPerson(job, files, home, stage)` in `src/list-stops.ts` decides, from the rows of `LIST_STOPS`. A list run, the push check of every local job and the plan check of a job that skips its plan all use it. The rows:

| Row | Stops on |
| --- | --- |
| `env` | a `.env*` file, not `.env.example` |
| `secrets` | a file that looks like a secret: keys and certificates (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `*.ppk`, `id_rsa` and its kin), `credentials*`, `secrets*`, `.netrc`, `.pgpass`, `.htpasswd`, `*.tfvars`, `*.tfstate`, a service account JSON |
| `deleted` | a deleted file the plan does not name as `(deleted)`, a changed binary file, more than `MAX_REMOVED_LINES` (300) lines removed |
| `tier2` | a Tier 2 path of the job |
| `ci-deps` | CI config, package manifests and lockfiles of npm, yarn, pnpm, bun, Cargo, Go, pip, Poetry, uv, Pipenv, Bundler, Composer, Maven, Gradle, Pub, Mix, Deno |
| `migrations` | a file under a `migrations` or `migrate` folder, `alembic/versions`, `prisma/migrations` |
| `rules` | crew's and the gate's rules, Claude Code config, git hooks, package manager config |
| `git` | a gitlink or `.gitmodules` |
| `size` | more than `maxChangedLines` (settings.json, default 2000) lines added and removed together |

A plan names its deletions, so at the plan check a planned deletion stops (a person reads the plan), and at the push it does not stop again. The push check reads the diff (`git diff --numstat --raw`); a diff crew cannot read stops. The note names each row and its files and ends with "a person decides", so the stop is a call at once (#182).

`skipPlanApproval` and `skipPushApproval` are now on by default for a local job with a permission gate. With no gate they stay off. A board job, a fix job and a CI job keep their behaviour: a board job skips only with its own Start job switches or a list run, a fix job never, a CI job never reads them. A job that skips still stops for: no gate, a changed push URL, a review that crew rewrote to APPROVE, the cost cap, NEEDS HUMAN, a Tier 2 plan, and every row above.

**2. Opt-in auto merge (#116).** `autoMerge` in `settings.json` (global, and a folder's own value under `repos`, which wins; default off; never `.crew.json`; the panel can set it). With it on, after crew pushed a PR that needed no person, crew waits for the PR's checks and merges it with `gh pr merge --squash --match-head-commit <sha>` (never `--admin`, never `--auto`). "Needed no person": a local job (not a CI job, a fix job, a list run's job, or a board job; a New job whose issue crew opened for the person's own task counts as local), with a permission gate, whose push went out with no approval, and in which no person approved anything (`job.personApproved`). Crew merges only when all of these hold:

- the PR is open, its head is the commit crew pushed, and it goes into the base crew opened it into;
- the base has required checks (branch protection or a ruleset: `gh pr checks --required`), and every required check passed; with none, crew does not merge and says why;
- no check on the head failed or still runs;
- no review asks for changes (GitHub's review decision and the latest review of each person with write access) and no review thread is unresolved;
- GitHub says it can merge (`mergeBlockers`: no conflict, not behind, not blocked, not a draft), the login may merge, and the repo allows squash;
- no revert of crew's in this folder waits for a person (rule 3).

Crew looks with a backoff (15 seconds, doubling to 5 minutes) for at most 30 minutes (`AUTO_MERGE_WAIT_MS`). When a condition fails, or the time runs out, crew leaves the PR open. Each result (merged, or left open and why) is on the job (`job.autoMerge`) and is a call in the summary (#182).

**3. The revert net (#189).** After crew merged, it reads the merge commit and its parent on the base, and the check runs that passed on the parent. It then watches the check runs on the merge commit with the same backoff for at most 30 minutes. When a check that passed on the parent fails on the merge commit, crew reverts: in a new worktree from `origin/<base>` it runs `git revert --no-edit <merge commit>` as crew (no repo hooks) on a new branch `crew/revert-<job>`, pushes that branch, and opens a PR that names the failing checks. It then marks the job `reverted` in `decisions.jsonl` (`markReverted`: its precedents are not used again, and no later outcome replaces it), and sets the job to `needs_human` with a note that names both PRs: a call at once. Approve on that job is refused; Reject dismisses it. While such a job waits, crew merges nothing else in that folder. Crew never force-pushes, reverts only the commit it merged, and never merges the revert. A base that was already red on those checks, a check that is red on someone else's later commit, or a merge commit with no checks is no reason to revert.

**Where it runs.** In crew's own process after the job's last step: the `crew run`, `crew resume` or panel run that pushed the PR goes on to wait, merge and watch, under the job's lock. If that process ends (a restart), the next person-only crew command (`run`, `approve`, `reject`, `resume`, `board`, `panel`, and the others in `PERSON_ONLY`) looks once at each job that still waits and acts on what it sees. After the 30 minutes it looks one last time. A step never can: `CREW_ROLE` refuses those commands, and the gate blocks them.

## Options considered
- Do nothing: a person approves every plan, push and merge.
- Two lists (the #77 names and the list run table): each job type would stop on different files. Not chosen: one table.
- Merge with every check green and no required checks: a repo with no branch protection has nothing that a person configured to say what must pass. Not chosen: no required checks, no merge.
- GitHub's auto-merge (`--auto`): GitHub would merge later on its own, after crew stopped looking. Not chosen.
- A long-running watcher service: crew has none, and the panel may not run. Not chosen: the job's own process, then the next person-only command.
- Revert by force-push or a direct push to the base: never. A revert PR is reviewed and merged by a person.
- An exact stop list, skips on by default, opt-in merge behind required checks, a revert PR (chosen).

## Consequences
- Most local jobs open their PR with no person. A person is called for the stop list, the cap, the gate, NEEDS HUMAN, and every failure. A wrong plan or change that the reviewer approves and that hits no row reaches a PR, and with `autoMerge` the base, with the person's login. The required checks and the revert net are the nets; the revert net only sees what CI checks.
- `crew run` and a panel run of a job with `autoMerge` can run up to an hour after the push (30 minutes of checks, 30 of watching).
- `gh pr checks --required` and the review thread query use GitHub's GraphQL API; a gh error there means no merge.
- A merge commit whose checks still run after 30 minutes is not watched further.
- This supersedes "Automatic merge now: rejected for this stage" in ADR 0006 and "It never merges" in ADR 0008, for local jobs with `autoMerge` on. ADR 0012's list runs keep their own merge.
- `src/auto-merge.ts`, `src/merge-gh.ts` and `src/revert-net.ts` join Tier 2.
