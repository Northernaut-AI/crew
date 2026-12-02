# 0052. Board jobs only from people with write access; the trusted gate repo from CREW_GATE_REPO

Date: 2026-12-01
Status: Accepted
Deciders: Furkan

## Context
crew and northernaut-pi become public repos.

- #446: `crew board` started a job from any open issue (`repos/{owner}/{repo}/issues?state=open`). On a public repo anyone can open an issue, so a stranger's text could start a planner on the owner's machine, with the owner's models and money. A stranger's issue already asks for the plan (ADR 0034), but the planning itself runs and costs money.
- #447: the gate proof (`src/gate-proof.ts`, ADR 0024) trusted only `github.com/Northernaut-AI/northernaut-pi`. A fork, or a move of the repo, failed the proof.

## Decision
1. A board job starts only from an issue whose author has write access to the repo: GitHub's `author_association` is OWNER, MEMBER or COLLABORATOR. An issue from anyone else starts only when it has the `crew:ready` label (`MAINTAINER_LABEL`). On GitHub, only people with triage or write access set labels. An association crew did not read counts as no write access (fails closed).
   - A board pass leaves such an issue and lists it in its warnings.
   - Start job (`crew board --issue`) refuses it before it is assigned or moved. A list run refuses to start with it in the list (before `claimAll` assigns anything), and a run that meets one later skips it.
   - The panel's Board card says it waits for a maintainer and shows no Start job button; the list picker marks it.
2. The trusted gate repo is `CREW_GATE_REPO` (`owner/repo` on GitHub), else `Northernaut-AI/northernaut-pi` (`trustedGateRepo`). The owner matches in any case, the repo name exactly, as before. Only one repo is trusted at a time: with a fork named, the official repo is not. A value that is not `owner/repo` (a `.git` at the end is dropped) trusts no package. The package must still be named `northernaut-pi` in its `package.json`. The check before every Pi step (`gatePackageSources`, `missingGate`) and the panel's health row accept a git source of the trusted repo too.

## Options considered
- A crew setting in `settings.json` for the gate repo, with the code owner's approval: needs a Settings row and the owner check. The proof already takes its inputs from crew's own environment (`CREW_PI`, `CREW_PI_REPO`), which no job can change, so an environment variable keeps one kind of input.
- Trust both the official repo and the fork: two sources for one gate would make the proof weaker without a need.
- For #446, only a label, no author check: every issue of a maintainer would then need the label too.

## Consequences
- Issues from contributors without write access wait until a maintainer adds `crew:ready`.
- Existing jobs are not changed.
- A user of a fork sets `CREW_GATE_REPO=<owner>/<repo>` before starting crew.
- MEMBER is any member of the org, and COLLABORATOR includes read-only collaborators: in a large org, treat both as trusted authors or add a stricter check later.
- #449 (follow-up from the review): the author can edit an issue after a maintainer labels it. The label now counts only when it is newer than the last body edit and the last title change; else the issue waits until a maintainer adds it again. A label the author set themselves (an issue form's `labels:` or a workflow acting for them) does not count, and the title and body come from the same read as the label time. A job started through the label works from the text crew read, never the live issue and its comments.
- `crew run --ci --issue` reads any issue without this check: a person starts it on purpose for one issue.
