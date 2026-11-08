# 0022. Jev for the Claude Code and durable engines, through a broker in crew's process

Date: 2026-11-08
Status: Proposed
Deciders: Furkan, oecer

## Context
The northernaut-pi gate asks Jev (`typesafe/jev-latest`) about a shell command that its rules leave unchecked, and lets the command run when Jev rates it below 0.3 (`extensions/permission-gate.ts`). The Claude Code engine (ADR 0021) and the durable engine (ADR 0003) apply the same rules without Jev. They refuse each such command as `Unchecked command (blocked: no UI to confirm)`, and the job parks (#101). The first real Claude Code job parked on `node --test`, `git diff <a>...<b>` and `npm test` (#205).

Limits:
- The Claude Code hook is a separate process that runs inside the step. The step's tools inherit its environment. So the hook must not hold Jev's key.
- On the owner's computer, Jev's key comes from a Pi login, not from `TYPESAFE_API_KEY`. Crew must not read Pi's auth files.
- Pi 1.4.0 and Pi 1.5.0 both have `pi auth print-api-key --provider typesafe`, which prints a provider's key, and `pi auth check --provider typesafe`, which prints only `ready` or `not_ready` without `--credentials` (checked with `pi auth --help` on both, 2026-11-08).
- Crew already has `@earendil-works/pi-ai`, with the TypeSafe provider and `classify`.

## Decision
Crew makes the Pi gate's last decision itself, in its own process: the same question, the same 4000-character cut, the same `JEV_THRESHOLD = 0.3`, and the same refusal texts (`Jev: possibly destructive (N%)`, `Unchecked command (Jev unavailable)`), which park and ask already reads. Only a command that every other rule left as unchecked goes to Jev. The rule order is the Pi gate's.

| Part | Where | What it does |
| --- | --- | --- |
| Key | `src/engines/jev.ts` | `TYPESAFE_API_KEY`, else `pi auth print-api-key --provider typesafe` (`CREW_PI`, else `pi`), in memory only: a key found is kept for the job process, a failure is asked again at most once a minute. A reason never holds Pi's output. |
| Classifier | `src/engines/jev.ts` | pi-ai's TypeSafe provider with that key only; a 5 s limit; an error, a malformed answer or no answer is "no answer". |
| Broker | `src/engines/jev-broker.ts` | One per Claude Code step, in crew's process: a Unix socket in the step's folder, or a Windows named pipe; never a TCP port. A random 32-byte token. One command per connection, 32 KiB at most, a command of 4000 characters at most. At most 16 connections, each with 5 s to send its request; 4 Jev calls at a time (the rest wait their turn, and each then gets Jev's whole 5 s); 200 requests a step. It answers `{ probability, mac }` or `{ error, mac }`: `mac` is HMAC-SHA256 under the token of the request's nonce, the command and the answer. |
| Hook | `src/engines/claude-gate.ts` | Gets `CREW_JEV_CHANNEL` and `CREW_JEV_TOKEN`, never the key. Uses `node:net` and `node:crypto` only. Waits 12 s: a turn in the queue and Jev's 5 s, inside Claude Code's 30 s hook limit. Sends a random nonce; a reply with a missing or wrong MAC is "Jev unavailable". |
| Durable engine | `src/engines/durable.ts` | Calls the classifier in-process, in its `beforeTool` hook. Its commands run with a Pi step's environment with no secret, never crew's process environment (#206). |
| Step environment | `src/engines/secrets.ts` (`withoutSecrets`) | The root cause: no secret in a step's environment, in both engines. Any name with `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `CREDENTIAL` or `PRIVATE`, and a URL with a password, is left out; Claude Code keeps only `ANTHROPIC_API_KEY`, its own login. |
| Environment readers | `src/engines/env-readers.ts` (`readsEnv`) | A second net. A command that reads the environment (`env`, `printenv`, `compgen`, `set`, `export`, `declare` or `typeset` as a word anywhere (a name after `export` or `declare`, an option after `set`, is fine), `ps` with an `e` option, a shell or interpreter fed on stdin, `jq` with `env`, PowerShell's `env:`, a `/proc/` path naming `env`, `process.env`, `os.environ`, `getenv`, `ENV`, and more) is never sent to Jev: Jev's question is about damage, so it would rate printing a secret as safe. It stays refused and grantable. |
| Gate log | `gate-log.jsonl` | `jev`: the rating to 3 decimals, never rounded across 0.3, or `"unavailable"`, for each command Jev was asked about (#190). |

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
- **Limit (only a sandbox or a separate OS user closes it, #186, #195 to #197).** Crew's own process still has the keys in its environment, and a step runs as the same OS user. So a script the step writes and runs can read the parent's environment (`/proc/$PPID/environ` on Linux; on macOS and Windows through the OS's process tools), and the broker token from its own environment. A list of command words cannot close that: a script or a built name (`'e'+'nv'`) passes it. The Pi engine has the same limit today (northernaut-pi #41). The broker's MAC protects against another process that does not have the token, not against code inside the step.
- The token is in the step's environment, so a command the step runs can ask the broker too. It learns only Jev's rating of a command it chooses, never the key; each request costs one Jev call, at most 200 a step, and the step's output says when the broker got more requests than the gate asked.
- Where Jev comes from can still look different in two places: the #69 warning and the panel's Jev key row ask `pi auth check --provider typesafe --json` (#207: they no longer read `auth.json`), the engines `pi auth print-api-key`; the two answers can differ only if Pi's own commands do.
- The question is copied from northernaut-pi. A test compares it with `permission-gate.ts` when `CREW_PI_REPO` has a checkout. A change there needs a change here.
- The panel's System tab says where Claude Code steps get Jev (`TYPESAFE_API_KEY`, Pi's login, or not available).
- Not verified with the real Jev service: the tests use a fake classifier and a fake HTTP answer. A real run must confirm the request and the rating.
