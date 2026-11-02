# 0002. A Docker sandbox per local job, bash only

Date: 2026-11-02
Status: Accepted
Deciders: Furkan

## Context
Telloop CI already runs crew inside fix-runner's Docker sandbox. Local `crew run`, `crew board` and
`crew improve` run every step on the host, so a test or script the worker runs can write anywhere
or use the network. The permission gate checks command text and tool paths; it cannot see what a
script does once it runs. Shell commands are where agents do the most damage.

## Decision
Opt-in per repo: `.crew.json` `"sandbox": { "image": "...", "network": "none" | "bridge" }`.
Crew starts one container per job before its first step, `crew-<job>`, with
`docker run -d --rm --network none --cap-drop ALL --security-opt no-new-privileges -v <checkout>:/work -w /work <image> sleep infinity`
(and `--user <uid:gid>` off Windows). `.git` is mounted read-only over `/work/.git`; for a git worktree
(crew board, improve trials) the shared git folder is mounted read-only at `/repo.git` with `GIT_DIR` and
`GIT_WORK_TREE` set. `safe.directory=*` is set through `GIT_CONFIG_*`, because the container user may not own
the folder. Agents cannot commit there, so crew commits each worker round on the host with repo hooks off
(`fix: worker round <N> (crew)`), the same way `--ci` does, and that commit counts as the round's progress. Every step gets `CREW_SANDBOX` and `CREW_SANDBOX_ROOT`, and
northernaut-pi's `sandbox-bash` runs Pi's `bash` tool there with `docker exec`. `CREW_SANDBOX_ROOT`
and the mount source are Pi's working folder, because `sandbox-bash` maps it without resolving links: on
Linux and macOS the real path (the kernel resolves a child's cwd), on Windows the path as given (a child's
cwd keeps junctions). The sandbox settings are copied
to the job at its first step and every later container uses that copy: the worker can edit
`.crew.json`, and must not turn the sandbox off or give a later container a network or image. Improve trials get a fresh container for every trial step.

Docker missing or stopped fails the job before any step; nothing falls back to the host. A container
left by a crash is reused if running and replaced if stopped; a name conflict on start removes it and
tries once more. The container is removed every time the job stops, also while it waits for a human, so
a background command a step started cannot change the checkout under review; the next step starts a new
one. It is also removed when `.crew.json` turns invalid mid-job. `--ci` jobs ignore the setting.

## Options considered
- Whole Pi in the container: strongest, but logins, skills and the gate live on the host, and
  Windows mounts make that fragile.
- Bash only (chosen): small; logins and the gate stay on the host; needs only `docker` on PATH,
  spawned with an argument list and no shell, also on Windows.
- A container per step: cleaner state, but a slow start for every step and no shared tool caches.
- Nothing, rely on the gate: it can be fooled by new or disguised commands.

## Consequences
Pi and `read`, `edit` and `write` still run on the host, limited to the project by the gate. `.git`
is read-only in the container, so a command cannot plant a hook or config (`core.hooksPath`,
`core.fsmonitor`) that the next host `git` command runs. Residual risk: hook scripts tracked in the
working tree (for example `.githooks/` or husky) stay writable and run on the host at the next commit
or push if git is set to use them; such edits show in the diff the human reviews before approving the
push. A command can also create a git repository below the checkout, outside the read-only mount;
crew stops the job instead of committing one, and runs its own git with `core.fsmonitor=false`, but
the user's `git status` or an IDE's git integration may still scan that repo and run its
`core.fsmonitor` on the host, so an unreviewed sandbox checkout should not be opened in an IDE with
git integration. In the worktree case the whole main repo's git folder is mounted read-only: its
`.git/config` may hold a remote URL with a token and every branch's objects are readable, which
matters when `network` is `bridge`. The host `edit` and `write` tools can still write `.git`: the gate limits them to the project, and
`.git` is inside it. Without northernaut-pi's `sandbox-bash` in Pi, bash runs on the host and crew cannot tell. Killing `docker exec` on a timeout does not stop the command inside the container; removing
the container at the end of the job does. Off Windows the container runs as your user id, so the
image must work without a named user (`HOME` is set to `/tmp`). Jobs need Docker running for their
whole life, including `crew resume`.
