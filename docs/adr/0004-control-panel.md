# 0004. A local web control panel that runs the crew CLI

Date: 2026-11-02
Status: Proposed
Deciders: Furkan, oecer

## Context
The CLI is the only way to start, approve or watch jobs. The owner wants to do this from a phone,
in both profiles: crew (the owner's `CREW_PI`, else `pi`, with the gate if Pi loads the northernaut-pi package) and crew-plain (`pi --no-extensions`, no permission gate under the default engine).

## Decision
Add `crew panel`: a small web server (`node:http`, no new dependencies) plus a plain HTML/CSS/JS
mobile-first PWA in `src/panel/ui/`.
- **Read side:** reads `~/.crew/jobs`, `improve`, `worktrees`, the board locks. It never writes to them.
- **Write side:** every action runs `node src/cli.ts <cmd>` as a detached child process: no shell,
  an allowlist of commands, job ids matching `^j\d{12}[a-z0-9]{4}$`. Output goes to
  `~/.crew/panel/runs/<run>.log`. `flow.ts` logic is not copied, so the panel cannot do anything the CLI cannot.
- **Live updates:** Server-Sent Events from `fs.watch` on the jobs, improve and runs folders.
- **Auth:** binds to `127.0.0.1`; a random token in `~/.crew/panel/token` (mode 0600) is required on
  every request; POST also needs the same origin. `--host` must be passed on purpose (Tailscale/LAN).
- **Profiles:** crew-plain is the same CLI with `CREW_PI=pi` and `CREW_PI_NO_EXTENSIONS=1`; the UI labels it "no gate". It is off unless the panel
  starts with `--allow-plain`, which needs a listen address on this machine (an ssh tunnel can still reach it, with the token), never for the board, a GitHub issue or a repo with a sandbox. A job keeps
  the profile it started with, so the token alone cannot turn off the gate.
- **Push approval:** the panel starts `crew approve <job> --base <branch>` from an "Accept and create PR"
  button, with the branch chosen from origin's branches. It never answers Sphinx: when output goes through
  pipes, Sphinx prints a browser link, the run log shows it as a tappable link, and the human answers there.
  The exact command stays on screen as a fallback.

## Options considered
- Import `Crew` into the server: shorter, but two writers in one process model and the panel would
  die with its jobs. Rejected.
- A framework (Express, React): more code, new supply-chain surface. Rejected.

## Consequences
Jobs survive a panel restart. A panel and a CLI could still approve the same job together until a
per-job lock exists in `flow.ts`/`store.ts` (Tier 2, separate change); the runner refuses a second
action on a job it already runs. Live step output needs an engine change (Tier 2, separate change).

Starting a push no longer needs a terminal on the machine: the protection is now the panel token plus the
Sphinx question, and a token holder can reach both. Job branches start from `main`, so a PR into another
branch can show commits the review did not cover; the confirm sheet says so. The Sphinx link path comes from
a comment in `actions.ts` and was tested only with a stand-in for `git spush`, not with Sphinx itself.

The panel can also start `crew run --ci` (New job, "Run in CI mode"). That run has no plan or push approval,
pushes with plain `git push` (not `git spush`, so Sphinx does not ask) and opens a draft PR. With "Skip permissions"
(the `crew-plain` profile, with `--allow-plain`) the agents run with no gate too. So the panel token alone is enough to
push; the dialog shows a red warning.
