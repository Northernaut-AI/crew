# 0022. Jev for the Claude Code and durable engines, through a broker in crew's process

Date: 2026-11-08
Status: Proposed
Deciders: Furkan, oecer

## Context
The northernaut-pi gate asks Jev (`typesafe/jev-latest`) about a shell command that its rules leave unchecked, and lets the command run when Jev rates it below 0.3 (`extensions/permission-gate.ts`). The Claude Code engine (ADR 0021) and the durable engine (ADR 0003) apply the same rules without Jev. They refuse each such command as `Unchecked command (blocked: no UI to confirm)`, and the job parks (#101). The first real Claude Code job parked on `node --test`, `git diff <a>...<b>` and `npm test` (#205).

Limits:
- The Claude Code hook is a separate process that runs inside the step. The step's tools inherit its environment. So the hook must not hold Jev's key.
- On the owner's computer, Jev's key comes from a Pi login, not from `TYPESAFE_API_KEY`. Crew must not read Pi's auth files.
- Pi 1.4.0 has `pi auth print-api-key --provider typesafe`, which prints a provider's key, and `pi auth check --provider typesafe`, which prints only `ready` or `not_ready` without `--credentials`.
- Crew already has `@earendil-works/pi-ai`, with the TypeSafe provider and `classify`.

## Decision
Crew makes the Pi gate's last decision itself, in its own process: the same question, the same 4000-character cut, the same `JEV_THRESHOLD = 0.3`, and the same refusal texts (`Jev: possibly destructive (N%)`, `Unchecked command (Jev unavailable)`), which park and ask already reads. Only a command that every other rule left as unchecked goes to Jev. The rule order is the Pi gate's.

| Part | Where | What it does |
| --- | --- | --- |
| Key | `src/engines/jev.ts` | `TYPESAFE_API_KEY`, else `pi auth print-api-key --provider typesafe` (`CREW_PI`, else `pi`), at most once per job process, in memory only. A reason never holds Pi's output. |
| Classifier | `src/engines/jev.ts` | pi-ai's TypeSafe provider with that key only; a 5 s limit; an error, a malformed answer or no answer is "no answer". |
| Broker | `src/engines/jev-broker.ts` | One per Claude Code step, in crew's process: a Unix socket in the step's folder, or a Windows named pipe; never a TCP port. A random 32-byte token. One command per connection, 32 KiB at most, a command of 4000 characters at most. It answers `{ probability }` or `{ error }`. |
| Hook | `src/engines/claude-gate.ts` | Gets `CREW_JEV_CHANNEL` and `CREW_JEV_TOKEN`, never the key. Uses `node:net` only, 5 s limit. |
| Durable engine | `src/engines/durable.ts` | Calls the classifier in-process, in its `beforeTool` hook. |
| Gate log | `gate-log.jsonl` | `jev`: the rating to 2 decimals, or `"unavailable"`, for each command Jev was asked about (#190). |

```
Claude Code ──tool call──> hook (step) ──rules──> unchecked? ──no──> allow / refuse
                                                     │ yes
                                                     v
                         socket or pipe + token ──> broker (crew) ──key──> Jev
                                                     │
                            < 0.3: allow; >= 0.3 or no answer: refuse (grantable)
```

## Options considered
- Give the key to the Claude Code process, as Pi gets it: every tool the step runs could read it. Refused.
- A TCP port on localhost: other users and programs on the computer can reach it. Refused.
- Read Pi's `auth.json` for the key: crew must not read or copy the login's content. Refused.
- Do nothing: Claude Code and durable jobs keep parking on ordinary builds and tests.
- A broker in crew's process with a local channel and a token per step (chosen): the key stays in crew's process, and every failure is the refusal of today.

## Consequences
- Claude Code and durable jobs park less: they get the Pi gate's answer for an unchecked command.
- Fail closed: no key, no broker, a wrong token, a timeout, a malformed reply or a classify error gives the same grantable refusal as before. With no key at all the text stays `Unchecked command`, and the step's output ends with "Jev is not available to <engine> steps: <reason>"; with a key and no answer it is `Unchecked command (Jev unavailable)`.
- The hook's own crash still blocks (`onFailure: "block"`); the live hook check is unchanged.
- The token is in the step's environment, so a command the step runs can ask the broker too. It learns only Jev's rating of a command it chooses, never the key; each request costs one Jev call.
- The question is copied from northernaut-pi. A test compares it with `permission-gate.ts` when `CREW_PI_REPO` has a checkout. A change there needs a change here.
- The panel's System tab says where Claude Code steps get Jev (`TYPESAFE_API_KEY`, Pi's login, or not available).
- Not verified with the real Jev service: the tests use a fake classifier and a fake HTTP answer. A real run must confirm the request and the rating.
