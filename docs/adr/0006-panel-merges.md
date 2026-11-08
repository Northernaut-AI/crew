# 0006. The panel reads a repo's issues and PRs, and can merge a PR

Date: 2026-11-05
Status: Accepted
Deciders: oecer

## Context
The owner wants crew to be convenient, and in the long term fully automated. To see a repo's issues and PRs, or to merge, they left the panel for GitHub. Until now, crew never merged anything: "The PR is merged on GitHub after CI".

Two risks limit a change. A repo's own git config can run commands, so opening a page must not run git or gh inside the repo. A merge can put agent output on `main`, and issue text that shapes an agent's work can come from anyone on a public repo.

## Decision
The Board reads open issues and PRs through `gh`, from a folder that is not the repo, naming the repo it read from the origin URL. `crew merge` merges a PR when a human asks. It checks with GitHub again, merges only the commit the human saw (`--match-head-commit`), requires every check to pass, not only required ones, and never uses `--admin` or `--auto`. The panel's **Accept** starts that command through the runner, as for every other action (ADR 0004). This is stage 1: a human taps each start and each merge.

## Options considered
- Link to GitHub only: no new power, but the user still leaves the panel, which is the complaint.
- A GitHub review approval on Accept: a human merges anyway, so it saves nothing.
- Merge with a human tap (chosen): keeps a human decision, and builds what automatic merge needs later.
- Automatic merge now: rejected for this stage. With no human in the loop, a crafted issue could lead to code on `main` with only tests and an agent reviewer in the way. It needs its own design: a per-repo switch, trusted issue authors, and a hard stop on Tier 2.

## Consequences
Anyone with the panel token can now merge, including on a phone with `--host`. Branch protection still applies, because crew does not override it. A merge does not go through Sphinx, because it is not a push. A PR with no checks can merge, with a warning. Keep the token private.

**An agent step is a route to a merge too (#78).** A step runs `bash` as you, so it can run `crew merge`, or read the panel token and call the panel. Crew refuses `crew merge`, `crew pr-ready`, `crew approve` and the other commands that act for a person when `CREW_ROLE` is set, which every step has. A step can unset that variable, so the permission gate is the real control: it blocks these commands, and reads of `~/.crew/panel/`, for crew roles (northernaut-pi). Do not run jobs on issue text you do not trust while the panel runs.

## Update (2026-11-08)
ADR 0024 supersedes "Automatic merge now: rejected for this stage" for local jobs with `autoMerge` on: crew merges a PR that needed no person, only behind the base's required checks, and opens a revert PR when its merge turns the base red.
