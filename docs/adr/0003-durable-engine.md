# 0003. Opt-in Pi Durable engine

Date: 2026-11-02
Status: Proposed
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
- Arc MCP tools: the durable engine has no MCP layer.
- `--ci`: it refuses the engine (`CREW_ENGINE=durable is not allowed with --ci`), so headless
  jobs always run on Pi.
- Jev: the permission gate that asks Jev is not available, so the gate fails closed (it denies)
  instead of asking.
- Pi subscription logins: authentication is by API key in the environment only.

Furkan watches this decision. Revisit it when the coding agent on Pi Durable is published.
