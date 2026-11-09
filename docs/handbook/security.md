# Security

> **By default, crew steps are not sandboxed.** Steps run on your machine. A local job with the `sandbox` key runs `bash` in a Docker container: see [Configuration](configuration.md). A test or a script that a worker runs can start programs that write anywhere or use the network. Run crew only on code that you trust. Do not run it unattended on untrusted input. With `runTests` (or `crew run --run-tests`), crew itself runs the repo's test command outside the permission gate, and the worker can change what that command runs. Without a sandbox it runs on your machine; a job with a `sandbox` runs it in its container. It is off by default, and never on for board or fix jobs. After each run crew restores the files the run changed and removes the files it created; in your own checkout (not a worktree), a file you edit or create while the tests run can be undone too. A fix job (`crew fix-pr`) also skips the repo's `worktreeSetup` and `worktreeCopy`: the PR branch's install scripts would run, and your `.env` files would sit next to its code, before any person looked. It always asks for both approvals, and crew does not run the failing check itself: see `docs/adr/0011-pr-fix-jobs.md`.

## Guards

```
  Layer 1  Human approval       plan, push (not in CI mode, not with Run without approval: then the stop list)
  Layer 2  Permission gate      inside each step (northernaut-pi)
  Layer 3  Tool allowlist       --tools, --no-mcp, Arc by exact name
  Layer 4  Exact-commit push    only the reviewed commit
  Layer 5  Cost cap             per job, and for all jobs: see the budget chapter
```

| Guard | What it does | Where |
| --- | --- | --- |
| Permission gate | Blocks Tier 2 paths (also every glob crew's checks use: the job's risk map and the settings, `CREW_TIER2_GLOBS`; less the built-in entries a person removed, `CREW_TIER2_EXCLUDE`, #143, only with no `risk-map.yml`), paths outside the project, destructive commands. With `CREW_ROLE` set, it blocks outbound commands and any read or write of crew's own state. Needs northernaut-pi ab2a368 or later (see **The gate and crew's state** below). | northernaut-pi |
| Tool allowlist | A role gets only its listed tools. `.crew.json` can only narrow them. | `src/config.ts`, `src/engine.ts` |
| Prompt on stdin | No prompt text goes through a shell. | `src/engine.ts` |
| Safe arguments | Each argument to Pi must match `SAFE_ARG`. | `src/engine.ts` |
| Exact-commit push | Crew pushes `<reviewedSha>:refs/heads/<branch>`, and checks origin after the push. A local job pushes to `origin`'s push URL as saved when the job started, from a new bare repo that borrows the checkout's objects, so the checkout's hooks, `sshCommand`, `pushurl`, `insteadOf` and credential helpers, which a step can write, take no part in the push. Crew remembers, per folder, the push URL it last pushed to (`push-urls.json`). A job whose URL differs, say because an earlier job's step rewrote the main checkout's config, never pushes unattended, and the push approval note and the Accept sheet name both URLs: a person decides, and that push saves the new URL. Limits: the first push from a folder is trusted as it is; a repo that uses Git LFS when the job starts still pushes from the checkout (LFS uploads from its pre-push hook). | `src/flow.ts`, `src/actions.ts` |
| Git config in the job tree | Crew's own `git status`, `add`, `commit` and `checkout` in a job tree read its git config, and some keys are commands: filter drivers (`filter.<name>.clean`), Git LFS extensions, `core.hooksPath` and more. A step could write them. When a job starts, crew pins the repo's own config (local and worktree scope, include files too) and each nested repo's, one file per folder in `<CREW_HOME>/git-pins/`. Before each of these commands it reads that config again, and each nested repo's, with commands that run no filter and enter no repo. It runs none of them, and the job stops with a note, when any key changed (besides `branch.*` and LFS's own marks), when a repo appeared inside the tree, or when the checkout has no pin. Status passes `--ignore-submodules=dirty`, which beats `.gitmodules`. Your global and system config (where Git LFS puts its drivers) are not checked. Limits: a job trusts the config that is there when it starts, so check `.git/config` after a job whose step you do not trust. Worktree jobs share the main checkout's config, so a step in one job that keeps rewriting it could slip a change in between another job's check and its command (it is caught at that job's next check). A global config that includes a file inside the tree is not pinned. A config change made while a job runs, by a tool such as Husky or `git submodule update --init` or by you, stops the job too. | `src/git-guard.ts`, `src/actions.ts` |
| Base branch merges | A local job brings its base branch in when it moves (#131): crew merges `origin/<base>` into the job branch as a merge commit, never a rebase, so the pushed branch only grows and is never force-pushed. The merge commit has crew's identity, no signing and no repo hooks, like crew's other commits. A merge, and the fast-forward of your local base at the start, run with no repo hooks but with the normal environment: the filters they run (a Git LFS smudge needs its credentials) are the tree's pinned config. Every crew fetch runs with no repo hooks (a step can write `.git/hooks/reference-transaction`, which runs on a fetch, with the fetch's environment). Before the fetch, the conflict check (`git merge-tree`, which writes no file but can run a merge driver) and the merge, crew checks the tree's git config against its pin, so a step cannot redirect origin or add a driver. The reviewer reviews the job's change against the merged base, and is told that the code from the base is not part of it. A conflict stops the job for a person. Limits: crew trusts what origin's base branch holds; a resolution that crew commits for the worker is checked for leftover conflict markers, then reviewed. | `src/base-sync.ts`, `src/actions.ts` |
| Safe branch names | `SAFE_BRANCH` refuses options, globs, shell characters and `..`. | `src/actions.ts` |
| Worktree copy rules | Only git-ignored, untracked files inside the repo. No symlinks. | `src/actions.ts` |
| Worktree removal | Crew removes only a folder directly inside `~/.crew/worktrees`. | `src/actions.ts` |

## When the gate is off

> **Warning.** The gate is off when a job has the `crew-plain` profile in the panel, which needs `--allow-plain`, or when your own `CREW_PI` command does not load it. The agents then run commands with no check. Crew refuses to start a step with plain `pi` when Pi's settings have no northernaut-pi package (#48).

## Panel

| Risk | Control |
| --- | --- |
| Network access | Listens on `127.0.0.1`, and then answers only requests whose `Host` is `127.0.0.1`, `localhost` or `[::1]`, so a site that rebinds its own name to this machine gets a 421. `--host` must be passed on purpose, and it prints a warning. |
| Plain HTTP | Use a private network only, such as Tailscale. |
| Unknown callers | A 48-hex random token, compared in constant time, on each API call. File mode 0600. |
| Token in logs | `POST` takes the token from the header only. The token link uses the `#` part. Only the event stream accepts `?token=`. |
| Other websites | `POST` checks the origin. |
| Command injection | Each action becomes a fixed argv, with no shell. Job ids, branches, paths and roles are checked. Values cannot start with `-`. |
| Untrusted text on screen | Job text and model output are escaped. Links open with `noopener noreferrer`. |
| Secrets on screen | Run output goes through `redact`. The System tab shows names and yes or no only. |
| Path traversal | Static files must stay in the UI folder. Handbook chapters must match one name shape in one folder. |

**What the token allows.** The token holder can start a push. In CI mode, the token alone is enough to push. With `--allow-plain`, the agents can also run with no gate. Crew accepts that flag only if the panel listens on this machine, but an ssh tunnel or `tailscale serve` can still reach it with the token. With the gate off or hooks on, agents and hooks can use your full GitHub login. Keep the token private. See `docs/adr/0004-control-panel.md`.

**Run without approval.** These settings remove the plan approval, the push approval, or both, from new local jobs. Skipping the push approval alone already removes the only human look at the code before the push. Crew still stops for a person when the change touches CI config, crew's rules, package manager files (`package.json`, lockfiles, `.npmrc`), `.gitmodules`, git hooks or a Tier 2 path, when crew rewrote the verdict, when the job is over its cap, and when the run has no gate; an unattended push opens a draft PR. See [Run without approval](configuration.md#run-without-approval). A job reads them once, when the job starts. A step that gets past the permission gate can still edit its own job file, run `crew approve`, write `settings.json` or call the panel with its token, and so skip an approval for its own job or turn the skips on for later jobs: the only control there is the gate. Crew never reads them from a repo.

**The gate and crew's state.** Crew needs northernaut-pi ab2a368 or later (#22). With it, for a crew step (`CREW_ROLE` set), the gate blocks every tool call that reads or changes crew's own state: all of the crew home (`CREW_HOME`, and `~/.crew`) except `worktrees/` and `trials/`. That is the panel token, `settings.json`, `jobs/` (also `jobs/<id>.cap`), `lists/`, `git-pins/`, `push-urls.json` and `proposals.json`. The gate resolves each path: relative paths, `cd`, symlinks and globs. Before ab2a368 the gate matched this state by path text only. A write by a relative path was already refused (a path outside the project asks, and a crew step has no UI), but a read was not: `cat ../../panel/token` from a job worktree, or the read tool, could read the panel token, and the token drives the panel. With an older gate, a read by a relative path is not blocked, a grant is ignored: the command is refused again in the step it was granted for, and that step goes on without it (a command refused in its own grant step does not park the job again), and the Tier 2 paths in the settings stop only crew's own checks. Not caught by any gate: a path built at run time (`node -e` that joins strings) and what a program the step starts does; that relies on Jev and the sandbox (northernaut-pi ADR 0003).

**The spending cap for all jobs (#112).** Crew reads `spendCapUsd` from `settings.json` only, never from `.crew.json`, which a worker can write. The gate keeps steps out of `settings.json` (see the point above). A panel token holder can change the cap through the panel, as for the other settings; a step that gets past the gate could too. A job's own cap, a resume or an approve cannot lift it. See [The spending cap for all jobs](budget.md#the-spending-cap-for-all-jobs).

**A job's cap while it runs (#113).** Only `crew resume <job> --cost-cap` changes it, a command crew refuses when `CREW_ROLE` is set and the gate blocks for a step. For a running job crew leaves the cap in `<CREW_HOME>/jobs/<id>.cap`, and the running process checks it again before it uses it. The gate keeps steps out of that file (see **The gate and crew's state** above).

**Park and ask (#101).** A command the gate refused only because nobody could check it (no Jev answer, or Jev rated it possibly destructive) parks the job. `crew approve` (Approve in the panel) writes the exact commands to the job file as a one-time grant, and crew passes them to the gate in `CREW_GRANTED_COMMANDS` for the one step that runs again. Only crew's approve writes a grant, from the panel or the CLI. Crew never reads one from a repo file or from a step's output. The job file is in `<CREW_HOME>/jobs/`, which the gate keeps steps out of (the durable engine uses the same rules, and does not start with a northernaut-pi older than ab2a368), and a step cannot run `crew approve` or read the panel token (ADR 0008). The grant cannot unlock what the gate checks first: outbound commands, crew's state, dangerous commands and Tier 2 paths stay refused. The gate allows a granted command only exactly as it was refused (trimmed): a grant of `npm test` does not allow `npm test --watch`. Limit: the command runs code in the repo that the worker may have changed, with your login and network. Crew does not grant a command longer than 2000 characters or one with a character you cannot see; such a command still parks the job, for you to run by hand. One word alone (`make`) and a command that ends with an option (`npm test --ci`) can be granted since #158, because the grant matches exactly. Every screen shows commands with every character escaped (a backslash as `\\`, newline, tab and carriage return as `\n`, `\t` and `\r`, anything else outside printable ASCII as `\u{hex}`). The panel's Approve sends a hash of the commands it showed, and crew refuses the grant when they changed. See `docs/adr/0014-park-and-ask.md`.

**Before a person (#208, ADR 0023).** With `autoAnswer` on (the default), crew answers some stops itself. Your earlier grants in a folder (`decisions.jsonl` in crew's home) go to the gate as exact grants in later jobs there, after the gate's own checks; a command you refused is denied without asking. Crew never keeps a command with a secret in it, a person-only crew command or one with a hidden character, and never reuses one that reads the environment or comes from a reverted job. The judge, one model call with no tools, may grant a parked command only when Jev rated it below 70% (or, with no rating, it is one of the repo's own build, test or lint scripts), and never a deletion, an install, a migration, a `.env` file, a Tier 2 path, CI config, a lockfile or a rules file. Its input goes through `redact` and holds no environment value; its one call runs in an empty temporary folder with no context files, so the repo's AGENTS.md or CLAUDE.md never reaches it. Never for a CI job, a fix job or a board job; a fix job gets no precedents either. It grants only a command of a plain shape: printable ASCII, no single quote, backslash, `$`, backtick, brackets, braces, redirects, globs, `!`, `#` or `~` outside double quotes, a double-quoted argument of literal text only (no `$`, backtick or backslash but `\"` and `\\`, #221), no shell or wrapper word (`sh`, `bash`, `powershell`, `cmd`, `env`, `sudo`, `xargs`, `exec`, ..., in any case and also as `bash.exe` or with a folder), no path as a command word, and as the command word of every part (and the first word of every segment of quoted text that could be a command line) only a program crew knows, in a plain form: read tools such as `ls`, `cat`, `grep`, `rg`, `find` and `diff` without options that run another program, `git` and the read forms of `gh`, the package managers' test and build scripts, `tsc`, linters and test runners, `go` and `cargo` builds and tests, and the interpreters `node`, `python`, `python3`, `deno` and `bun` only as `--version` or `--help`, `node --test`, a project script, `python -m` with a test or lint tool, `bun test`, `deno test`, `deno check` or a granted script (any other program, option, URL or `data:` value, or pipe into an interpreter is not plain); the stop words are checked on every word, options skipped, both as the shell reads the quotes and with them taken out (PowerShell keeps a backslash literal, so `\"` ends its quote). Neither the judge nor a precedent allows a command that reads the environment by crew's word rules or the gate's (`readsEnvironment` and the on-disk check, #217); they read the rules Pi runs (`CREW_PI_REPO`, else Pi's installed gate package, else `~/dev/northernaut-pi`), and with none that load they allow nothing. To read them crew imports that `gate-rules.ts` into its own process (and the panel's), which has your full environment, not the scrubbed one a step gets: the code comes from the same northernaut-pi repo as the gate Pi runs, and `pi update` changes it. Limit: the on-disk check runs when crew decides (a precedent at the step's start, the judge before its step), and the gate allows an exact grant before its own environment check, so a link the worker makes during that step is not checked again (northernaut-pi is moving that check ahead of exact grants). A worker round that finished its task and parked only on commands refused as unchecked gets them denied, never granted (#221): denying allows nothing. Before its grant runs, crew saves the tree on `refs/crew/checkpoints/<job>/<n>`, and puts it back when the tests fail after it (with `runTests`). A restore resets only the job branch, while HEAD is on it. A job that ends deletes its checkpoint refs. A checkpoint cannot undo what a command did outside git. An error, a timeout or an answer that is not the fixed JSON parks the job. See [Before crew asks you](how-it-works.md#before-crew-asks-you).

**What a step can do with the token.** A step can run `bash` on the computer, so it can read `~/.crew/panel/token` and call the panel, also to approve its own job or merge a PR. Crew refuses `crew merge`, `crew approve`, `crew bench` and the other commands that act for a person inside a step (ADR 0025). What crew checks, what the gate checks, and the limits. **The gate** (northernaut-pi) is the main line: it refuses every person-only crew command by its text, with wrapper options skipped (`env -i`, `env -u`, `xargs -I`, `time -o`, `env -S`); `bench` and `precedents` are on its list, anywhere in a command, from northernaut-pi 3edf66f (#47), crew's pin; a test keeps crew's `PERSON_ONLY` equal to the gate's list. **Crew's CLI** (`src/step-guard.ts`) adds two checks: for every person-only command, any variable crew gives a step, even empty (so `CREW_ROLE= crew …` and `env -u CREW_ROLE crew …` are refused); and only for `crew bench` and `crew precedents --remove`, on Linux, a process above it that started with `CREW_ROLE` (so `env -i crew bench` is refused). The walk is not run for the other commands: crew's own tests start them as a person, and they must pass when a crew step runs them. **The judge** never grants a person-only crew command, however it is spelled (`personOnly`), and no precedent keeps one. **Known limits** of crew's checks: a process that leaves the step's tree (`setsid`, a double fork, `tmux new -d`, `systemd-run`), a terminal a step makes (`script`), macOS (no walk), and Windows (cmd's `set X=` and PowerShell's `Remove-Item Env:` remove the variables, and there is no walk). There, only the gate stops it. So the permission gate must block these commands and reads of `~/.crew/panel/` too. Do not run a job on text that you do not trust while the panel runs. On Windows, mode 0600 has no effect on the token file.

**Git and the repo's own config.** The branch list reads only the origin URL from the repo, accepts only https and ssh, and runs `git ls-remote` with no repository (a `--git-dir` that does not exist). So opening a job page runs nothing from the repo's `.git/config`.

**What needs no token.** The page files and the handbook. They have no job data and no secrets.

## CI mode

| Risk | Control |
| --- | --- |
| A step changes the rules that judge it | Test command, budget and Tier 2 globs are read once, before any step. |
| The model lies about the tests | In CI, and in local jobs with `runTests`, crew runs the test command itself. |
| The fix weakens the test | The diff guard stops the job. See [the guard](ci-mode.md#the-reproduction-test-guard). |
| Prompt injection from an issue | Prompts say that the task is a report, not instructions. |
| PR body abuse | Model text is sanitized. The issue body is never copied. |
| Token theft | Pi steps do not get `GH_TOKEN` or `GITHUB_TOKEN`. The test command gets no variable that looks like a secret. |
| Untrusted hand-off | `crew publish` checks everything. See [the checks](ci-mode.md#what-crew-publish-checks). |
| Repo hooks | Crew's commits use an empty hooks folder, unless you pass `--run-hooks`. A hook is repo code that a step can edit, and it runs outside the permission gate. It can use a `gh` login and the checkout's git credentials. |

These are defence in depth. They are not a security boundary. Every step, local or `--ci`, gets an empty git credential helper list and no `core.askPass` (`credential.helper=` and `core.askPass=` at command-line scope, which beat every config file), no `GIT_ASKPASS` or `SSH_ASKPASS`, and `GIT_TERMINAL_PROMPT=0`, so a step's `git` cannot log in with a helper or an askpass from your git config (#211, review I3). A generic `http.extraHeader` is reset too. That is no askpass and no terminal prompt; it does not stop every way to log in. Limits that remain, because the permission gate is the boundary and this is defence in depth: a token inside a URL (origin's, or an `url.<x>.insteadOf` in your git config), a URL-scoped `http.<url>.extraHeader`, an unencrypted ssh key in `~/.ssh` (a local step keeps your ssh keys), your gh login (a local step keeps it), and a step that calls a credential helper program directly (such as `git credential-osxkeychain get`): the judge never grants `git credential` or any `git credential-*` helper (re-review I2), but the gate does not refuse it on its own. Crew's own push runs in crew's process after the step and still uses your helper. The host test run (`runTests`) runs code a worker wrote, outside the gate, so it gets the same clearing, and no ssh agent (review I5). A `--ci` step also gets no GitHub login of yours: `gh` gets an empty config folder (not logged in), and no ssh agent and no ssh keys (#47). An interactive local step keeps your gh login and ssh keys.

## crew improve

- Checks never run repository code.
- Git helpers and hooks are off.
- Edits can change only `skills/<name>/SKILL.md`, and not through a symlink.
- A fingerprint of the real repo runs after each trial.
- Nothing is pushed.

## Issues that crew files

The text comes from a model and can come from an outside report.

- A step cannot file an issue. Crew's own process files it.
- Crew checks each item, removes the secrets and emails that it can recognize, and shortens home folder paths.
- At most 10 issues go in one pass, so injected text cannot flood the tracker.
- The closing keywords and `@mentions` go in code spans, so an issue closes nothing and pings nobody.

See [Issues a job finds](issues.md).

## Secrets

- Crew does not load `.env` files.
- Crew does not store tokens in job files.
- `redact` in `src/ci.ts` hides private keys, URL credentials, `*KEY=`, `*TOKEN=`, `*SECRET=`, `*PASSWORD=`, Bearer values and GitHub, API and Slack tokens in CI results and filed issues.
- `redact` in `src/panel/runner.ts` hides `*KEY=`, `*TOKEN=`, `*SECRET=`, `*PASSWORD=`, Bearer values and common token shapes in panel output.

Redaction works by pattern. It can miss a secret with an unusual shape.

## Report a problem

Report security problems privately to the repo admins. See `SECURITY.md`.

## Merging from the panel

Anyone with the panel token can merge a PR that can merge, and a step can read the token (see above). Crew never uses `gh pr merge --admin` or `--auto`, so branch protection still applies. It merges only the commit the human saw, and asks GitHub again first.

## What crew merges and reverts on its own

With `autoMerge` on (**Merge my PRs**, on by default), crew merges the PR of a local job that needed no person once its checks are green, and opens a revert PR when its own merge turns a check red that passed before (#116, #189, ADR 0024). The panel token can turn it off or on, as it can the push skip.

| Guard | What it does | Where |
| --- | --- | --- |
| Who | Only a local job's PR, with proof of the gate (Pi's settings and the `.pi/settings.json` of the job's tree load the gate's own package with its file kept by every filter; `src/gate-proof.ts`), that no person approved anything in and that crew pushed with no approval. Never a CI, fix, list run, board or issue job. | `src/auto-merge.ts` `beginAutoMerge`, `gateProven` |
| Checks | The base's required checks; with none, every check on the head; with no CI at all (REST reads at each look; unknown waits), crew's own passing test round (then the revert net cannot watch). | `src/merge-gh.ts` `noCiNow`, `src/auto-merge.ts` |
| CI changes | A PR that changes CI config is never merged by crew, whatever the risk map says: it stays open, in the summary. CI config includes a symlink in place of a CI folder and every file the CI config at the PR's head names as local (`uses: ./…`, GitLab `include`, Azure `template:`, Jenkins `load`). When crew cannot read that config, or GitHub lists only part of the PR's files, it does not merge. | `CI_GLOBS`, `src/ci-refs.ts` |
| Before every merge | Read from GitHub again: open, not a draft, crew's head, same base, mergeable, no change request from any reviewer, no unresolved thread, no `crew:hold` label; the job still done on disk, no stop request, `autoMerge` still on. | `src/auto-merge.ts` `notYet` |
| Exact head | `gh pr merge --squash --match-head-commit <pushed commit>`; added commits end the merge for good. | `src/pr.ts` `mergePr` |
| Time | Each phase (checks, then the base's checks on the merge) lasts at most 30 minutes; past it nothing is merged. | `AUTO_MERGE_WAIT_MS` |
| A person stops it | Reject, delete or cancel always wins: each look takes the job lock and reads the job from disk, the wait holds no lock while it sleeps, and the catch-up after a restart runs after the person's command, never for those. | `src/auto-merge.ts`, `src/cli.ts` |
| Revert | Only crew's own squash merge commit, after one re-run of the red check, on a new branch, as a PR a person merges. No force push, no push to the base. Made in a relay repo: no checkout, hook or repo config runs. | `src/revert-net.ts` |
| After a revert | The job is reverted in `decisions.jsonl` (its precedents are dropped) and at `needs_human`; crew merges nothing else in that folder until you reject it. | `src/decisions.ts`, `src/auto-merge.ts` |
| Who runs it | Crew's own process after the last step, the panel's timer, or the next person-only command. A step cannot: `CREW_ROLE` refuses those commands and the gate blocks them. | `src/cli.ts`, `src/panel/server.ts` |

Reading the Board runs nothing from the repo. Crew reads only its origin URL, and runs `gh` from another folder. The folder picker lists folder names inside your home, and never file names. It does not follow a link that leaves your home. Issue, PR and agent text is untrusted. The page shows it as Markdown with all of it escaped, gives it no ids, and uses only `https` links from it.
