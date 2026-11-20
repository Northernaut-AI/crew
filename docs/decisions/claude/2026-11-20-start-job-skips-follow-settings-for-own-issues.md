# Start job skips follow Settings for your own issues only

## Context
The user asked that the Board's Start job switches (skip plan approval, skip push approval) follow Settings. The old rule opened them off because other people write issues.

## Decision
Start the switches from Settings only when the issue author is the logged-in user. Other issues start off. Full record: docs/adr/0042-start-job-follows-settings-for-own-issues.md.

## Alternatives rejected
Follow Settings for every issue. Read Settings in the job itself.

## Why
An issue by someone else is untrusted input to an agent with no human plan review. The user's own issues are not.

## Consequences
The user may want the owner-only limit lifted. That is a one-line change in `startIssueSheet` and needs the user to say so.
