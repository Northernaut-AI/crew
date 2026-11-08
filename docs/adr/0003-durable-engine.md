# 0003. Opt-in Pi Durable engine

Date: 2026-11-02
Status: Accepted (experimental)
Deciders: Furkan

## Context
ADR 0001 kept the engine behind the `Engine` interface so Pi Durable could replace Pi later.
Pi Durable 1.5.0 is on npm, but the coding agent built on it is not published and its API
changes without notice. Crew has no runtime dependencies, and Telloop's fix-runner runs crew
with `node src/cli.ts` from a plain checkout, with no `npm install`.

## Decision
Add `DurableEngine` as an experimental engine, off by default. `CREW_ENGINE=durable` turns it
on; unset or `pi` keeps `PiEngine`. Two packages are pinned to exact versions in
`package.json` and `package-lock.json`: `@earendil-works/pi-durable@1.5.0` and
`@earendil-works/pi-ai@1.5.0`. Only `src/engines/durable.ts` may import them, and only
`src/engines/select.ts` loads that file, with a dynamic `import()` when `durable` is chosen.
A test fails if any other file under `src/` names these packages, and another test starts
the CLI from a copy with no `node_modules`.

## Options considered
- Make Pi Durable the default: gains per tool call durability, but breaks the plain checkout
  and puts an unstable API under every job.
- Opt-in behind a dynamic import (chosen): the default path is unchanged and needs no install.
- Do nothing: no way to try Pi Durable; ADR 0001 stays a promise.

## Consequences
Upgrade path: change the two versions together, run `npm install --save-exact`, run the tests,
and read the changelog of both packages first. Never use a range. The fence tests keep the
default path free of the packages.

Not supported with `CREW_ENGINE=durable`:
- Arc MCP tools: the durable engine has no MCP layer; `mcp__*` names are dropped from a step's tools.
  So are `grep`, `find` and `ls`: Pi Durable 1.5.0 ships only `read`, `write`, `edit` and `bash`.
- `--ci`: it refuses the engine (`CREW_ENGINE=durable is not allowed with --ci`), so headless
  jobs always run on Pi.
- Jev: the gate rules run in a `beforeTool` hook, and what the Pi gate would ask Jev about is
  blocked (`Unchecked command (blocked: no UI to confirm): ...`). That includes `git add` and
  `git commit`, so crew commits each worker round itself (as for CI and sandbox jobs).
  Update 2026-11-08 (#205, ADR 0022): the hook now asks Jev in crew's process, as the Pi gate
  does; with no Jev key, or no answer, it is blocked as before.
- Pi subscription logins: authentication is by API key in the environment only. Pi's settings,
  extensions and router are not loaded either.
- The Docker sandbox: a step with one is refused, so `bash` never runs on the host by mistake.

Pi Durable keeps one SQLite file per job (`$CREW_HOME/durable/<job>.sqlite`), because it has no
cross-process locking and `crew board` runs jobs in parallel.

Furkan watches this decision. Revisit it when the coding agent on Pi Durable is published.
