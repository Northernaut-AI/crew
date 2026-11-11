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

## Update (2026-11-10, #186: on by default when Docker runs)
The sandbox is no longer opt-in. A local job whose `.crew.json` has no `sandbox` runs in the default sandbox
(`node:24-bookworm-slim`, `network: none`) when `docker info` answers within 5 seconds (asked once per crew
process). Why: in a container with no network many commands are safe without a Jev check, so jobs park less, and a
wrong command's blast radius is the container.

- The person's choice is `sandbox` in crew's `settings.json`, never `.crew.json` (a worker can write that): not set,
  the default; `"off"`, no default (a repo's `.crew.json` `sandbox` still turns it on, so `.crew.json` can turn the
  sandbox on, never off); `"on"`, as a `.crew.json` `sandbox` with the default image. The panel cannot set it:
  `"off"` lowers a guard, and a step can read the panel token. Only `settingsConfigFor` (the CLI and the panel's
  commands) passes it into the config (`sandboxDefault`); a config read without settings keeps the opt-in.
- An explicit sandbox (`.crew.json`, or settings `"on"`) still fails the job when Docker is missing, as above. The
  default never fails a job: with Docker missing or stopped, an engine that cannot use the sandbox (Claude Code,
  durable), the `crew-plain` profile, or a container that cannot start (an image that cannot be pulled, a job in a
  subfolder of a repo), the job runs on the host as before, with the reason in `sandboxOff` and in its first stop's
  note. Settings `"off"` sets `sandboxOff` with no note.
- Crew decides once, at the job's first step (a triager step does not count: it has no bash), and keeps the
  decision on the job (`sandboxCfg` or `sandboxOff`). A job never moves into or out of the container later, and a
  job saved before #186 (it has steps) never gets the default.
- `crew improve` trials replay each job with its own decision, as `crew bench` does (#251): in its container when the job ran in one (`sandboxCfgOf`), on the host when it did not, never today's config. A job that needs a sandbox this machine cannot give (`whyNoSandbox`) is "not comparable: no sandbox": a run on such a job fails with that note, and a replay on another such job is left out. A fix job's trial never takes image or network from the PR worktree's `.crew.json`: the settings sandbox when the job's `sandboxFrom` is `settings`, else `DEFAULT_SANDBOX` (the rule of `prepareSandbox`). CI jobs ignore all of it.
- The panel's System tab has a Sandbox row, and a job's details say whether it ran in the sandbox.

Changes after review (fix round 1), all fail closed:

- **Proof that bash runs in the container.** Only northernaut-pi's `sandbox-bash` moves Pi's `bash` into the
  container, and before this round crew never checked that it loads, while the allowed list followed `sandboxCfg`.
  Now `sandboxBashProven` (`src/gate-proof.ts`) is the gate proof with `extensions/sandbox-bash.ts` among the files
  that must load (Pi's settings, the checkout's `.pi/settings.json`, plain `pi`, not crew-plain). `PiEngine` refuses
  every step that has a sandbox without it, explicit or default, so a `.pi/settings.json` written by a test run stops
  the next step instead of sending bash to the host. The default sandbox falls back to the host with a note when it
  cannot be proven. The allowed list and the repo's scripts follow `inSandbox`: a container started for this step
  and the proof, never `sandboxCfg` alone. Limit: a static proof; another package that registers its own `bash` is
  past it, until northernaut-pi gives a marker crew can check.
- **The default widens the list for `crew run` jobs only.** A board job (an issue author's text) or a fix job (a PR
  author's code) runs in the default sandbox, which only adds protection, but gets the allowed list and the repo's
  scripts only when its repo's `.crew.json` chose the sandbox, as before #186 (a fix job: only settings `"on"`, fix
  round 2). The job records who chose its sandbox
  (`sandboxFrom`: `default`, `settings`, absent for `.crew.json` and every older job).
- **Decided once, enforced.** A job decided off, or past its first step on the host, never adopts a `sandbox` that
  appears in `.crew.json` later; `sandboxOff` is never removed.
- **A write probe.** At the decision, crew writes and removes one file in `/work` through the container. If that
  fails (rootless Docker or podman, a Mac's file sharing, #60), the container goes and the job runs on the host
  with a note, as ruling 2 asks of a default that cannot be met.
- **Grants.** "Allow for this repo" given in a job that ran in the sandbox is kept `sandboxed` and replayed with no
  Jev only in a later step that runs in the sandbox; on the host it goes through the gate's checks. Older answers
  keep their meaning.
- **Bench.** `crew bench` replays a job with its own decision (its saved `sandboxCfg`, else the host). One that ran
  in the sandbox and cannot replay in one now is "not comparable: no sandbox" and left out of the totals. Each replay
  step's allowed list, repo script grants and sandbox grants come from the job flow's own rules (`allowedFor`,
  `inSandboxNoNetwork`) on the replay's own state (#245): a host replay, or a sandbox with a network, gets no allowed list.

Changes after review (fix round 2), all fail closed:

- **No project files in Pi on the host.** A sandboxed step runs Pi on the host in the folder the container writes.
  In a folder Pi trusts, Pi would load the checkout's `.pi/extensions` (code in Pi's process, which can register its
  own `bash`), `.pi/mcp.json` (a command Pi starts), project skills, prompts and settings, and the static proof does
  not read them (nor can it see a background process change them after the check). `PiEngine` now passes
  `--no-approve` on every step with a sandbox (Pi 1.4.0 and 1.5.0: no project resources for the run). Crew needs none
  of them there: the gate and `sandbox-bash` come from the packages in the person's Pi settings, Arc from the
  person's Pi `mcp.json`, the role skills from `--skill`. The proof already needs the gate in the person's settings,
  so what Pi loads is what the proof checked. Host steps are unchanged.
- **Grants need no network.** A grant given in the sandbox replays with no Jev only where the list widens too, in a
  sandbox with `network: "none"` (`inSandboxNoNetwork`), also in `crew bench`; the judge's prompt lists it only for
  such a step.
- **The proof before the container.** `prepareSandbox` checks `sandboxBashProven` before it asks Docker, so an
  explicit sandbox with no proof is refused at once, not after an image pull.
- **Fix jobs.** A fix job reads `.crew.json` from the PR's head, which the PR's author wrote; a `sandbox` there runs
  the job in a container but widens nothing. Only the person's settings `"on"` widen a fix job.

Fix round 3: a fix job's container never takes its image or network from the PR head either. It gets the person's
settings sandbox (`sandboxFrom: "settings"`), else `DEFAULT_SANDBOX` (the default image, `network: "none"`). Before,
the PR's author could name an image (its ENTRYPOINT runs at `docker run`, its programs run every gated command) and
`network: "bridge"`, with the worktree and the shared git folder mounted, before any approval. A repo that needs
another image gets the default one for fix jobs.

Consequences: with Docker running and `sandbox-bash` proven, a person who upgrades gets the sandbox's behaviour on
every local job on the Pi engine (crew commits each worker round; a nested `.git` stops the job; no network for
commands; for `crew run` jobs the allowed list applies, #69). Error texts name where the sandbox was set (the
repo's `.crew.json`, settings `"on"`, or the default). On macOS the container's writes to `/work` work with the
container run as the host's `uid:gid` (checked on macOS 27.2.1, arm64, OrbStack (Docker Engine 29.8.2), not on Docker Desktop: both tests in
`tests/sandbox.integration.test.ts` pass, #60); `hostUser` is unchanged. The write probe keeps a setup where they
do not (another file sharing, rootless Docker, podman) working on the host, with a note.

Update (northernaut-pi ADR 0008, phase 1, crew side): the static proof above stays as the cheap early message, and a sandboxed step now also
starts Pi with `--no-extensions` and an explicit `-e` for the gate and `sandbox-bash` of the installed package, and needs northernaut-pi's
`northernaut.sandbox-bash` marker (exactly one, `active: true`, before the first tool call) in the JSON stream, else crew stops the step and
the job fails with the reason (`src/pi-markers.ts`). That closes the limit named in fix round 1 for what loads in Pi's process: another
package's `bash` is named in the marker (`bash-not-sandbox`) and the gate refuses the call. The marker is evidence, not a boundary.
