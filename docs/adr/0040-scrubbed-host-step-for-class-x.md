# 0040. A scrubbed host step for class X

Date: 2026-11-17
Status: Accepted
Deciders: crew maintainers (owner decision on #273, 2026-11-17)

## Context
northernaut-pi 90e935a (ADR 0008 phase 3c) adds class X to the gate's allow list: the repo's scripts and test runners (`npm test`, `flutter test`, `cargo test`, ...). The gate lists class X only with `list: 1` and `run: 1`. On a host step (no sandbox) it also needs a scrubbed environment: no variable whose name matches `SECRET_ENV` (except `CREW_JEV_TOKEN`), no login access other than `NO_GIT_LOGIN` and `NO_GITHUB_LOGIN`, and every `NO_GIT_LOGIN` value set. Else the rule is `env-not-scrubbed` and the command goes to Jev.

Crew sends `run: 1` only where it already runs worker code with no person (`runsWorkerCode`: a sandbox with no network, or `testsLocally`). Crew starts every Pi step with its own environment minus login access. So a host step with `run: 1` keeps secrets like `ANTHROPIC_API_KEY` or `TYPESAFE_API_KEY`, and class X never applies there. That is #273's case: `flutter test` on crew's own test run, parked by Jev.

ADR 0008 decision 4.5 says crew spawns Pi scrubbed for such a step, and checks first that Pi still reaches its model and Jev. Crew never opens Pi's `auth.json` (#207).

## Decision
For a Pi step that sends the `gateList` value with `run: 1` and has no sandbox, crew builds the step's environment from `withoutGitLogin(scrubbedEnv(process.env))` in place of `process.env`. Before that, crew asks Pi twice, with the same scrubbed environment: `pi auth check --model <the step's model> --json --no-refresh` and `pi auth check --provider typesafe --json --no-refresh`. Both must say `ready` (Pi then reads its keys from its own login, not from the environment). If either is not ready, crew starts the step as before, writes one warning that names the check, and class X stays off; the job's details say so (`NO_CLASS_X`). The checks never use `--credentials`, so no key is printed.

## Options considered
- Crew reads `auth.json` to see which providers have a key: refused by #207, crew never opens that file.
- Scrub with no check: a key held only in the environment would make Pi fail with an auth error, and the step would fail.
- A new setting "Pi reads its keys from its login": one more switch, and the owner could set it wrongly. The check gives the same answer with no setting.
- Do nothing: class X never applies on the host, and #273's case still parks.
- Scrub after a ready check (chosen): no new setting, no file read, and a missing key only means class X stays off.

## Consequences
- With `gateList` on and crew's own test run, `flutter test`, `npm test` and the other class X commands run on the host with no Jev call, when Pi's login holds the model key and the Jev key.
- Such a step has no variable that looks like a secret. A worker command that needs one fails, as crew's own test run does today (`shellTestRunner`).
- Two `pi auth check` runs before each such step (at most 5 s each). No cache: a login made since is found at the next step.
- Host class X code can read what the owner can read, including crew's state. Scrubbing does not change that (ADR 0008 decision 4.5). That is why it stays behind `testsLocally`.
- The Claude Code and DurableEngine engines never send the `gateList` value, so this applies to Pi steps only.
