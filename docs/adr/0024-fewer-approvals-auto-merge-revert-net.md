# 0024. Fewer approvals, an exact stop list, auto merge and a revert net

Date: 2026-11-08
Status: Proposed
Deciders: Furkan, oecer

## Context
The owner wants crew to approve plans, push and merge its own PRs, and to call a person only when one is really needed, for example for a `.env` change or a deletion (#188, #116, #189). Before this change:

- `skipPlanApproval` and `skipPushApproval` were off by default (ADR 0008). An unattended push stopped only on file names (`PUSH_GUARD_GLOBS` and Tier 2, #77). A list run (ADR 0012) had its own stop table, `LIST_STOPS`.
- Crew never merged a PR outside a list run. ADR 0006 rejected automatic merge "for this stage".
- Nothing watched the base branch after a merge.

The limits: the permission gate stays as it is (ADR 0023; Jev's threshold stays 0.7); every GitHub call goes through `gh` from a neutral folder (ADR 0006); there is no new token; a crew step must never cause a merge or a revert; nothing that removes an approval may come from `.crew.json`, which a worker can write.

## Decision

### Defaults

| Setting | Default |
| --- | --- |
| `skipPlanApproval`, `skipPushApproval` | On for a local job when crew has proof of the gate for this run (`gateProven`); off otherwise (unknown is off) |
| `autoMerge` | On, global and per folder; it needs the same proof of the gate |
| Jev threshold (northernaut-pi) | 0.7, unchanged |

**Proof of the gate** (`gateProven` in `src/gate-proof.ts`): the gate only hooks tool calls and answers no question of its own, so there is no handshake without a model run. Crew reads what Pi will load and fails closed: not crew-plain; plain `pi` (a command of your own in `CREW_PI` is one crew cannot look into); the gate's own package source in Pi's settings (Northernaut-AI/northernaut-pi on GitHub, in any spelling Pi takes, host and owner in any case; a source that only ends in `northernaut-pi` is another package), and every filter that applies keeps the gate's file `extensions/permission-gate.ts`, with Pi's own rules and globs: every entry of that source (not only the first) and its `extensions` filter (`pi config` writes `-extensions/permission-gate.ts` there), every local path entry that is the gate's install folder or a folder whose `package.json` names `northernaut-pi` (a local path crew cannot resolve is no proof), the top-level `extensions` of Pi's settings and of the `.pi/settings.json` in the folder where the steps run, for the files they load (as in Pi, never a package's files: a person's own globs keep the proof; another path to the gate's file that they load and turn off outranks the package and is no proof). A real entry in that `.pi/settings.json` is proof only as an `autoload: false` change of a personal one that does not turn the gate off: any other loads the gate from inside the job's tree. A glob crew cannot read (braces, classes, extglobs), or a spelling of the source crew cannot read, is no proof (review round 3). Unknown is no proof. The panel's Save and New job send a skip only when the person changed it, so a default never becomes an explicit value that outlives the proof. The panel gets the same answer from `/api/settings` for its defaults. A board job never takes the default skips, a fix job never skips, a CI job never reads them.

### 1. The stop list (#188)
`needsPerson(job, files, home, plan?)` in `src/list-stops.ts` decides for a local job, from `localStops`. A change needs a person only when it has:

| Row | Stops on |
| --- | --- |
| `tier2` | a Tier 2 path as the gate sees it: the repo's `risk-map.yml` list, or crew's built-in list (`.env*`, `.github/**`, `package.json`, `.npmrc`, `migrations/**`, auth, payments, ...) with crew's always-Tier-2 entries, and the settings' paths |
| `crew-always` | crew always stops for files that change how crew or your tools run, with or without a risk map, and no setting or `.crew.json` key removes them: crew's and the gate's rules (`risk-map.yml`, `.crew.json`, `.pi/**`, `product-pack.yml`), Claude Code config (`.claude/**`, `.mcp.json`, `CLAUDE.md`), git hooks (`.githooks/**`, `.husky/**`, the folder `core.hooksPath` names), package manager config that runs code or points elsewhere (`.npmrc`, `.yarnrc*`, `.yarn/**`, `.pnpmfile.cjs`, `bunfig.toml`, `pnpm-workspace.yaml`), agent context files Pi loads into every step (`AGENTS.md`, `AGENTS.override.md`, in any folder), hook managers (`lefthook.yml`, `lefthook.yaml`, `.lefthook.yml`, `.lefthook.yaml`, `lefthook-local.yml`, `lefthook-local.yaml`, `.lefthook-local.yml`, `.pre-commit-config.yaml`, `.overcommit.yml`, `.huskyrc*`, `.lintstagedrc*`, `lint-staged.config.*`, `simple-git-hooks*`, `.simple-git-hooks*`), Pi's `.agents` folders (`.agents/**` in any folder: skills Pi loads), editor and dev-environment runners (`.vscode/tasks.json`, `.vscode/launch.json`, `.vscode/settings.json`, `.devcontainer/**`, `.devcontainer.json`, `.tool-versions`, `.envrc`, and every mise config path: `mise.toml`, `.mise.toml`, `mise.*.toml`, `.mise.*.toml`, `mise/**`, `.mise/**`, `.config/mise.toml`, `.config/mise/**`) (review round 3), `.gitmodules` and nested git repositories |
| `deleted` | a tracked file deleted that the plan does not name as `(deleted)`; a deletion the plan names stops at the plan |
| `secrets` | a file that looks like a secret: `.env*` in any letter case (not `.env.example`), keys, certificates (`pem`, `key`, `crt`, `cer`, `der`), keystores (`p12`, `pfx`, `jks`, `keystore`), vault and credential files (`kdbx`, `gpg`, `asc`, `age`, `credentials*`, `secrets*`, `.netrc`, ...), Terraform state, and any added file the main checkout's ignore rules ignore (a force-added local config) |

Nothing else: a lockfile, CI config, a migration or a big change off the Tier 2 list does not call a person (but see auto merge and CI below). A repo adds paths through its `risk-map.yml`. Crew checks the list on the paths a skipped plan names, and on the real diff before every unattended push; a diff crew cannot read stops. The note starts `stop list:` and ends with "a person decides", so the stop is a call at once (#182). A list run keeps its own table as it was (ADR 0012), with the `.env` match now case-insensitive. A job that skips still stops for: no gate, a changed push URL, a review crew rewrote to APPROVE, the cost cap, NEEDS HUMAN, and a Tier 2 plan.

### 2. Auto merge (#116)
For a local job's PR that needed no person: the gate was proven, no person approved anything in the job (`job.personApproved`), and the push went out with no approval. Never for a board or issue job, a fix job, a list run's job (it merges its own) or a CI job. Such a PR opens ready for review, not as a draft.

**What crew waits for**, at most 30 minutes (`AUTO_MERGE_WAIT_MS`), with a backoff from 15 seconds doubling to 5 minutes:
- the base has required checks (branch protection or a ruleset, `gh pr checks --required`): every one passed;
- no required checks: every check reported on the head finished green (at least one succeeded);
- no CI at all, decided fresh at each look with REST only and never saved: no active workflow, no check suite on the PR head, and no check run or status on the base's last 5 commits. Then crew's own test round must have passed on that commit (`runTests`); the job and the summary say "no CI: the revert net cannot watch it". With no such round, the PR stays open. If any of these reads fails, the answer is unknown: crew waits and never merges on its own test round.

**Never a PR that changes CI config** (`CI_GLOBS`: `.github/workflows/**`, `.github/actions/**`, GitLab, CircleCI, Azure, Bitbucket, Buildkite, Travis, Drone, Jenkinsfile and the like), whatever the risk map says: its own checks cannot be trusted, because the change can weaken them. It also counts as CI: `.github`, `.github/workflows` or `.github/actions` as a path of its own (a symlink in place of the folder), and every file the CI config at the PR's head names as local: a GitHub `uses: ./…` action or workflow (and what that action names in turn), a GitLab `include` file, an Azure `template:`, a file a Jenkinsfile `load`s. Crew reads that config from GitHub at the head commit; when it cannot (a failed read, a tree GitHub cuts short, more than 200 CI files, 20000 lines or 500 local paths; read once per head commit), or when GitHub lists fewer files than the PR has (GitHub lists at most 3000), crew does not merge. (review round 3) Such a PR is still pushed with no person; it stays open and goes into the summary with that reason, and nobody is called.

**Re-validated from GitHub right before every merge** (the wait and a catch-up): the PR is open and not a draft; its head is the commit crew pushed; its base is the one crew opened it into; it can merge; no reviewer's latest review asks for changes (whatever their access); no review thread is open; it has no `crew:hold` label (a person adds it to stop a merge); the job is still done on disk, has no stop request, and `autoMerge` is still on. A closed or merged PR, or added commits, end the phase for good. Anything else is recorded on the job and looked at again until the deadline. Red or pending at the deadline: the PR stays open and the summary says why, with no person call. Past the deadline nothing is merged, also on a catch-up days later.

The merge is `gh pr merge --squash --match-head-commit <sha>` (never `--admin` or `--auto`). After any gh error crew reads the PR: if GitHub merged it, the merge counts. Every read and the merge name the PR's repo from its URL, so a fork clone works.

### 3. The revert net (#189)
After crew's merge, it waits until the checks on the merge commit's parent are done, keeps those that passed, and watches the check runs on the merge commit for at most 30 minutes. A check that passed before and is red now gets one re-run (an Actions job by its job id, else GitHub's rerequest). Red on the re-run, or red on a second read when GitHub refused it, means a revert: crew makes the revert commit with git plumbing in a relay repo whose object store is the checkout's (`git merge-tree --merge-base` from git 2.40; a three-way `read-tree` on 2.38 and 2.39), so no checkout, hook or repo config runs; pushes it to a new branch `crew/revert-<job>`; opens a PR that names the failing checks; marks the job reverted in `decisions.jsonl` (sticky: a later reject does not free its precedents); and sets the job to `needs_human`, a call at once. Approve is refused; reject clears it. Until then crew merges nothing else in that folder. It never force-pushes, never pushes to the base, never reverts a commit it did not merge, and never merges a revert. A check already red before, or a later commit by someone else, is no reason. When the watch reaches its 30 minutes (checks or a re-run still running), its reason goes into the summary.

### Who runs it
Only crew's own process, after the job's last step, never a step (`CREW_ROLE` refuses person-only commands and the gate blocks them):
- a `crew run` or `crew resume` in a terminal waits itself; each look takes the job's lock only for itself, on the job as it is on disk, and the wait sleeps without the lock, so `crew reject` and the panel's Reject stop it;
- a run the panel starts (`CREW_PANEL_RUN=1`) ends at done, and the panel's timer (`watchAutoMerges`, every 15 seconds) does the looks, so the wait never blocks a new job in the folder;
- one waiter per job: each look moves the phase's `next` time, and nobody looks before it;
- after a restart, the next person-only command looks once, after the command itself, never for `reject`, `delete` or a list cancel. `reject` and cancel close the phase.

## Options considered
- Do nothing: a person approves every plan, push and merge.
- A long stop list (lockfiles, manifests, CI, migrations, a size limit): many person calls for changes a repo's `risk-map.yml` can name itself. Not chosen, by the owner: Tier 2, deletions and secrets.
- Merge only behind required checks: a repo with none would never auto merge. Not chosen: every check, or crew's own test round.
- GitHub's auto-merge (`--auto`): GitHub would merge later on its own, after crew stopped looking. Not chosen.
- A long-running watcher service: crew has none. Not chosen: the job's own process, the panel's timer, then the next person-only command.
- Revert by force-push or a direct push to the base: never. A revert PR is reviewed and merged by a person.

## Consequences
- Most local jobs open and merge their PR with no person. A person is called for the stop list, the cap, the gate, NEEDS HUMAN, a revert and every failure. A wrong change that the reviewer approves, that touches no Tier 2 path, deletion or secret, and that passes CI reaches the base with the person's login. The checks and the revert net are the nets; the revert net sees only what CI checks, and nothing with no CI.
- A terminal `crew run` can run up to an hour after the push.
- `gh pr checks --required`, `gh pr view` and the review thread query use GitHub's GraphQL API; a gh error means no merge at that look.
- In a fork clone the revert needs the merge commit in origin; when it is not there, crew says so and the person reverts.
- This supersedes "Automatic merge now: rejected for this stage" in ADR 0006 and "It never merges" in ADR 0008.
- `src/auto-merge.ts`, `src/merge-gh.ts`, `src/revert-net.ts` and `src/gate-proof.ts` join Tier 2.

## Update (2026-11-08, review round 1)
The owner's rulings and the review changed the first proposal: the stop list is Tier 2, deletions and secrets only (no size limit, `maxChangedLines` is gone, no lockfile, manifest, CI or migration rows); `autoMerge` is on by default; the skips and auto merge need proof of the gate; a PR with no required checks merges on all checks green, and one with no CI on crew's own test round; the PR is re-validated before every merge, with `crew:hold`; a reject, delete or cancel always wins (the catch-up runs after the command, the wait holds no lock while it sleeps); a merge gh reports as failed is read from GitHub; the panel waits for merges itself; a red check gets one re-run before a revert; the revert works on git 2.38.

## Update (2026-11-08, review round 2)
Crew's always-stop rows are back for local jobs (one row, "files that change how crew or your tools run"), with or without a risk map. Auto merge never merges a PR that changes CI config. "No CI" is decided fresh at each look from the repo with REST only, never from a timer, and unknown means wait. The gate proof closes three holes (a filtered package entry, `pi config`, a repo `.pi/settings.json`); there is still no run-time handshake. After a gh merge error crew accepts only a full commit id with one parent on the base. A stop request ends the merge phase, saved. The revert net's deadline goes into the summary.

## Update (2026-11-08, review round 3)
The gate proof takes only the gate's own source (no decoy that ends in `northernaut-pi`), reads every entry of it, and checks every filter that applies (each entry's `extensions`, the top-level `extensions` globs of Pi's settings and of the job tree's `.pi/settings.json`) with Pi's own rules and a glob reader that matches Pi's minimatch; a repo entry may only be an `autoload: false` change. Auto merge reads the job's tree for it. The always-stop row adds `AGENTS.md`, hook managers and editor and dev-environment runners. The CI refusal adds the CI folders as paths of their own (a symlink) and every file the CI config at the PR's head names as local; a read that fails, a file list that GitHub cuts short, or a no-CI read that is empty, unparseable or one page of more, means no merge. An absolute `core.hooksPath` into the repo stops like a relative one. gh is read as it answers on gh 2.102: the required checks' JSON array counts whatever the exit code, and a gh notice joined to the output breaks no read.

Known limits: a symlink to the gate's file in your own extensions folder, excluded there under another name, is not seen; the proof does not check which ref of the gate's repo is installed; a CI file that a workflow runs as a script (`run: ./ci.sh`) is not CI by this rule unless the CI config names it as local in one of the four ways crew reads.

## Update (2026-11-08, review round 4)
The gate proof follows Pi 1.4.0's resolver more closely, and was compared with it case by case: a local path entry that is the gate's install folder (or a folder whose `package.json` names `northernaut-pi`) is an entry of the gate and must keep it; top-level `extensions` count only for the files Pi loads from them, never a package's, so a person's own globs keep the proof; the gate's files must be installed; and the default skips are proven again in the job's own tree once it exists. Strict on purpose, where Pi would still load the gate: any entry of the gate that drops it (also one after the entry that adds it), a folder that only names the package, and a local path crew cannot resolve. The CI reference read keeps its answer per head commit, is capped (200 files, 20000 lines, 500 local paths: over is unknown) and runs in slices; `uses: ./` names the root `action.yml` and its files. The always-stop row adds `.agents/**`, every mise config path and `.vscode/settings.json`.

## Update (2026-11-08, the combined branch with #177, #178 and #195)
This branch was merged with the outcome metrics and `crew bench` (#177, #178, ADR 0025) and with the Claude Code engine, phase 2 (#195, ADR 0021, PR #220). Four decisions:

- **What "proven" means on each engine.** The proof of this ADR reads Pi's settings, because Pi's gate is a package. A Claude Code job has no Pi gate: crew's own PreToolUse hook is its gate, from a snapshot, blocking on failure (ADR 0021). That hook cannot be proven from configuration either, but phase 1 checks it live on every Claude Code step: crew stops the step at the first tool result whose call the hook did not answer, and refuses the step when a call has no line in the gate log, when the gate allowed another input, or when the stream shows a plugin, skill or hook that is not crew's (#220's second round). So a Claude Code job is proven when that live check passed, and not otherwise: `jobGateProven` (src/gate-proof.ts) gives a `claude` job the proof unless one of its steps failed the check (`gateUnseen` on the job, set where every step attempt passes, src/flow-fallback.ts, and kept through a resume, since a tool may have run unchecked). Under the `claude` engine a model that is not `anthropic/*` runs on Pi (RouterEngine), so a job that runs or ran such a model also needs the Pi proof. Pi and durable jobs keep `gateProven`. The rule is used in four places: `crew run`'s default skips (the models of the job's config), `afterBranch` (the job's tree), `personNeeded` before an auto merge (the models the job's steps ran on, fallbacks included), and the panel's default skips (`defaultGateProven`: the engine new jobs start on).
  - Options considered: keep the Pi proof for every engine (fails safe, but a Claude Code user without the Pi gate package never gets the default skips or auto merge, although crew's own hook gated every step); call a Claude Code job proven by configuration alone (the hook's files and settings: it cannot see a Claude Code that ignores the settings, which only the live check catches); prove it by the live check (chosen).
  - Limit: a step that made no tool call passes the live check with nothing to show; it also ran no tool. The judge's model (ADR 0023) is one of the config's models at creation, but at merge time only the models of the job's steps are read.
- **Metrics.** The metrics read `job.autoMerge`: merged (crew now keeps `merged` at the merge, so a no-CI merge counts), left open, left open because the PR changes CI, and reverted. An automatic merge records no event, so it is never a person touch. The revert net's call to the person did not go through `Crew.stop` and recorded no stop: it now records one with the cause `revert`, which the person's reject takes.
- **Bench.** `crew bench` replays each job on its saved engine, counts a touch where the stop list calls a person for a job that skipped an approval, and has no push, PR or merge action.
- **Person-only commands.** `crew bench`, `crew precedents`, `crew merge`, and every command that runs or catches up an auto merge are in `PERSON_ONLY`; `refusedInStep` refuses them under any step variable, also in a Claude Code step, which gets the same variables. The gate's own list in northernaut-pi (pinned at bfd6f12) still lacks `bench` and `precedents`; a later step moves the pin.

## Update (2026-11-08, combined branch, fix round 1)
- **The panel shows what the CLI decides.** `GET /api/settings` gives the proof on each engine (`gateProofs`). New job and Settings re-render the skip switches, their note and the Merge my PRs proof from the engine selected; with an engine other than the default one they send both skips as shown, so `crew run` (which reads that engine's proof in the job's folder) decides what the panel showed.
- **A failed live check takes the default skips too.** Where `gateUnseen` is set, the skips that only the proof turned on (`skipsByProof`) are dropped, with a note, so every later plan and push of the job waits for a person, also after `crew resume`.
- **Fail closed on a cut-off step.** A Claude Code step that ends after its session started but before its result (a timeout, a kill, Claude Code exiting with no result, or crew itself dying, seen by `attempt-open` in the step's folder) never got its coverage and input checks: it counts as a failed live check.
- **On every engine.** `gateUnseen` ends the proof first on any engine, and a job saved before #194 is a Claude Code job under `CREW_ENGINE=claude`.
- **The models a claude job started with.** A `claude` job saves its models at the start (`startModels`), and its steps run on those: a worker's edit of `.crew.json` cannot route a later step to Pi.
- **Metrics.** "Left open by auto merge" counts only what crew left open, never what a person approved, stopped, merged or closed.
- **Scope.** `engine` is global: a folder's settings scope cannot change it.
