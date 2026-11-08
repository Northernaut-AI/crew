# Upstream watch

crew and northernaut-pi run on three Earendil packages: `@earendil-works/pi-coding-agent` (the `pi` CLI),
`@earendil-works/pi-durable` and `@earendil-works/pi-ai`. They release together, about every one to two
weeks. `.github/workflows/upstream-watch.yml` checks every morning whether a newer release exists.

## What it does

1. **Check.** `node scripts/upstream-watch.mjs check` compares npm's latest with our pins: the CLI from
   `.github/workflows/ci.yml`, the libraries from `package.json`. Nothing newer: the run ends here.
2. **Once per set of versions.** An issue titled `Upstream: <package> <version>, ...` already exists (open or
   closed): the run ends. So each release is reported once.
3. **Test.** crew's whole suite runs on the new versions, including the end-to-end tests on real Pi with
   the faux model (`CREW_E2E_REQUIRED=1`). Those tests are what turns a change in Pi's JSON events or
   extension API red. The real-gate tests use northernaut-pi at the commit `.github/workflows/ci.yml` pins
   (`node scripts/upstream-watch.mjs pin`), checked out with the read-only `NORTHERNAUT_PI_TOKEN` secret and
   `persist-credentials: false` (`CREW_PI_REPO`).
4. **Test the gate.** northernaut-pi's own tests (`node --test tests/*.test.ts` in that checkout) run on the
   new Pi (`NPI_E2E_PI`, `CREW_E2E_REQUIRED=1`). The issue says whether they pass, with the counts.
5. **Read the CHANGELOG.** Every entry after our version up to the new one is kept when it is a breaking
   change or a security fix, or names something we use (`--mode json`, `tool_call`, `createBashTool`,
   the faux provider, codemode, `beforeTool`, `Harness.open`, `getAuth`, ...; the word lists are in
   `scripts/upstream-watch.mjs`).
6. **Open one issue.**
   - The pin step or the northernaut-pi checkout failed (no token, no full-SHA pin in `ci.yml`): the issue stays open and
     names that as the cause; crew's test result is not read, since its real-gate tests had no gate.
   - crew's install or tests fail: the issue stays open. Our pins stay; nothing breaks until we choose to move.
   - northernaut-pi's tests fail, or did not run (no token, a failed checkout): the issue stays open.
   - Both pass and entries touch our code: the issue stays open, listing them, so we decide what to adopt.
   - Both pass and nothing touches our code: the issue is closed at once ("not planned").

## Adopting

The workflow never changes a pin. To adopt, on the PC: bump the pins listed at the bottom of the issue
(crew, northernaut-pi, fix-runner), run each repo's tests with real Pi (`CREW_E2E_PI=pi.cmd`,
`NPI_E2E_PI=pi.cmd`, `CREW_E2E_REQUIRED=1`), push and open the PRs with `Closes #<issue>`.

## Limits

- northernaut-pi's tests run at the commit crew pins, not at its `main`; a new northernaut-pi change is
  tested when the pin moves (CONTRIBUTING).
- The relevance check is a word list, not a judgement. It errs on the side of showing an entry.
- The CHANGELOG is read from upstream's `main`, so entries already released are there; `[Unreleased]` ones
  are skipped.
