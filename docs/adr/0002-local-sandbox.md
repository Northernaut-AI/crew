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
(and `--user <uid:gid>` off Windows). Every step gets `CREW_SANDBOX` and `CREW_SANDBOX_ROOT`, and
northernaut-pi's `sandbox-bash` runs Pi's `bash` tool there with `docker exec`. `CREW_SANDBOX_ROOT`
and the mount source are the checkout's real path (links resolved), because Pi's working folder is
the resolved one and `sandbox-bash` maps it without resolving links. The sandbox settings are copied
to the job at its first step and every later container uses that copy: the worker can edit
`.crew.json`, and must not turn the sandbox off or give a later container a network or image. Improve trials get one container per trial worktree.

Docker missing or stopped fails the job before any step; nothing falls back to the host. A container
left by a crash is reused if running and replaced if stopped. The container stays while the job
waits for a human and is removed when the job ends. `--ci` jobs ignore the setting.

## Options considered
- Whole Pi in the container: strongest, but logins, skills and the gate live on the host, and
  Windows mounts make that fragile.
- Bash only (chosen): small; logins and the gate stay on the host; needs only `docker` on PATH,
  spawned with an argument list and no shell, also on Windows.
- A container per step: cleaner state, but a slow start for every step and no shared tool caches.
- Nothing, rely on the gate: it can be fooled by new or disguised commands.

## Consequences
Pi and `read`, `edit` and `write` still run on the host, limited to the project by the gate. The
checkout is writable from the container, `.git` included, so a command can plant a hook or config
that the next host `git` command runs; task C3 mounts `.git` read-only and has crew commit on the
host. Killing `docker exec` on a timeout does not stop the command inside the container; removing
the container at the end of the job does. Off Windows the container runs as your user id, so the
image must work without a named user (`HOME` is set to `/tmp`). Jobs need Docker running for their
whole life, including `crew resume`.
