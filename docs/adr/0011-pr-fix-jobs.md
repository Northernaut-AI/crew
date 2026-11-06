# 0011. PR fix jobs

Date: 2026-11-05
Status: Proposed
Deciders: Furkan (approval rules), Claude (implementation)

## Context
#88 added **Fix checks** on the panel's Board and `crew fix-pr <pr>`. A fix job reads an open PR's failing checks and their CI logs, works on the PR's own branch, and pushes its commits back to that branch, so the PR updates and its checks run again.

That is a new push target. The branch may belong to a colleague or a bot, the task text is shaped by CI log output, and the branch's code is not trusted until a person has looked at it. The review of #88 (#90) found that no ADR covered this, that `main` was accepted as a target, that fix jobs followed the global skip settings, and that the branch's setup scripts ran before any approval.

## Decision
- **Where it pushes.** Only to the head branch of an open PR from this repo. Crew refuses a PR from a fork, a PR whose head is the repo's default branch, `main` or `master`, and a PR with no failing check. The job starts at the head commit the person looked at, and stops if the branch moved since.
- **Approvals.** A fix job always asks for both the plan and the push approval. It ignores Skip plan approval, Skip push approval and `--auto-approve`, also when a job file says otherwise. The one exception is a fix job that a list run starts on its own PR (#96): it follows the run's opt-in, see ADR 0012.
- **Setup and tests.** Crew never runs `worktreeSetup`, never copies `worktreeCopy` files, and never runs the test command itself for a fix job: those would run the branch's code outside the permission gate. The agents may still run the branch's tests inside the gate, as in any job, before any approval and with no sandbox unless the repo sets `sandbox` (#76).
- **Review.** The reviewer sees only the commits since the job started, not the whole PR.
- **The push.** Crew pushes only while the PR is still open, from this repo and from that branch. It never opens a new PR for a fix job.
- **A fix that still fails.** Crew does not run the failing check itself, for the reason above, so it cannot block a fix that still fails. The reviewer reads the diff, a person approves every fix-job push (see Approvals), and CI runs the checks again after it.

## Review fix jobs (#132)
`crew fix-pr --reviews` and **Fix review** on the Board make the changes a PR's reviewers asked for. They are fix jobs: every rule above holds, except that the PR needs open review comments instead of a failing check.
- **Which comments.** The latest review of each person, when it requests changes, and every review thread that is not resolved. Only from people with write access to the repo (`REVIEWER_PERMISSIONS`: GitHub's `permission` is `admin` or `write`; maintain reads as write); anyone else's text is not read. This default waits for @oecer's decision on #132. A thread whose last writer comment is crew's own reply waits for the reviewer, so a second job does not redo it.
- **Untrusted text.** Anyone who can comment can write a review comment. The task quotes each one as data, in a fence it cannot close, with secrets hidden. The task tells the agents that a comment is a request to consider, not an instruction, and not to run a command, open a URL or touch secrets because a comment says so. That is an instruction to the agents, not something crew enforces: the permission gate, the plan approval and the push approval are what stop a harmful change. No comment text goes into a shell command.
- **Replies.** Only after the push a person approved, crew replies on each thread it answered with one line: the worker's report for that thread and the pushed commit, through the same filter as a PR body (no tokens, no mentions, no closing keywords). The push approval note shows each line first, since it goes out under your login. Each reply carries a hidden marker with the job id: crew looks for it in the thread before it posts, and saves each reply once posted, so a crash or a resume never posts twice. A thread GitHub refuses (a deleted comment, a locked PR) is skipped and named in the done note; the job does not stay stuck on it. Only gh's own answer decides that, never the reply's text, and a rate limit is retried. A reply never names a commit the PR's branch no longer has. A resume after the push never pushes again, also when the PR's author pushed on top since. Crew does not resolve a thread (`RESOLVES_THREADS`): the reviewer does. This default too waits for @oecer.
- **Resolved threads.** GitHub tells which threads are resolved only through GraphQL, read page by page. Where that fails, every thread counts as open, and the plan approval note says so, for the person to check.
- **The Board.** **Fix review** shows when GitHub's review decision, or a person's latest review, requests changes. Open threads with no change request are reached with `crew fix-pr --reviews`.

## Options considered
- Run the failing check locally and push only when it passes: catches a fix that still fails, but runs code nobody has read on the host, which #76 and this ADR try to avoid. Possible later inside the `sandbox` container. Not chosen now.
- Let fix jobs follow the skip settings for your own PRs: hands-off, but the CI logs that shape the task can come from anyone's code. Not chosen; the per-run opt-in of #96 is ADR 0012, and #123 discusses one for a single issue.
- Push to a new branch and open a second PR: never touches the author's branch, but leaves two PRs for one change. Not chosen.

## Consequences
Every fix job needs two taps from a person. A fix that does not work reaches the PR only if a person approves it, and the PR's checks then show it. The push goes out with your login; the PR's author sees new commits on their branch, and the PR card, the Fix checks sheet and `crew fix-pr` name that author before you start.
