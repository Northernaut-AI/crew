# 0042. Start job starts its switches from Settings, for an issue you wrote

Date: 2026-11-20
Status: Accepted
Deciders: the code owner

## Context
The Board's **Start job** sheet has two switches, **Skip plan approval** and **Skip push approval** (#123, ADR 0008). They always opened off, so a person who had turned both skips on in Settings had to turn them on again for each Board job. The code owner asked the sheet to follow Settings. The reason for the old rule is that other people write issues: with a skip on, no person reads the plan, and the issue text is the whole task. An issue text from someone else can steer the worker.

## Decision
The sheet starts each switch as Settings has it (`/api/config` `skips`, from `panelDefaults`), but only for an issue whose author is the logged-in `gh` user. For an issue by someone else, both switches start off, as before. The sheet shows the issue's text when a switch starts on, as it does when you turn one on. The switch is still a request on that one job: the sheet sends `--skip-plan-approval` and `--skip-push-approval` with `seen`, and the job saves `handPickedSkips`. The job rules do not change: `maySkip`, `boardJobOptions`, Auto-pick, Fix checks, Fix review and Fix conflicts still ignore the settings.

## Options considered
- Start every switch from Settings, whoever wrote the issue: matches the request word for word. A person who taps Start job fast could skip the plan for an issue that a stranger wrote.
- Start from Settings for the owner's own issues only (chosen): the same convenience for the issues a person files, and the default stays safe for the rest. Same line as ADR 0034 (an issue you wrote is your job).
- Read the settings in the job (`boardJobOptions`): a board job would skip with no click. Auto-pick and any script would then skip too. Rejected.
- Do nothing: the person keeps turning the switches on by hand.

## Consequences
A Board job for your own issue can start with both approvals skipped, with one tap, when Settings has both skips on. You can still turn each switch off in the sheet. The sheet reads Settings from the panel's cached config, which refreshes when you save Settings and when the page loads: a change made outside the panel shows after a reload. The server does not trust the sheet more than before: it still checks `seen` and the gate.
