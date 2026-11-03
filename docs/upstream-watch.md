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
   extension API red.
4. **Read the CHANGELOG.** Every entry after our version up to the new one is kept when it is a breaking
   change or a security fix, or names something we use (`--mode json`, `tool_call`, `createBashTool`,
   the faux provider, codemode, `beforeTool`, `Harness.open`, `getAuth`, ...; the word lists are in
   `scripts/upstream-watch.mjs`).
5. **Open one issue.**
   - Install or tests fail: the issue stays open. Our pins stay; nothing breaks until we choose to move.
   - Tests pass and entries touch our code: the issue stays open, listing them, so we decide what to adopt.
   - Tests pass and nothing touches our code: the issue is closed at once ("not planned").

## Adopting

The workflow never changes a pin. To adopt, on the PC: bump the pins listed at the bottom of the issue
(crew, northernaut-pi, fix-runner), run each repo's tests with real Pi (`CREW_E2E_PI=pi.cmd`,
`NPI_E2E_PI=pi.cmd`, `CREW_E2E_REQUIRED=1`), push through Sphinx and open the PRs with `Closes #<issue>`.

## Limits

- northernaut-pi's tests do not run here: it is private and this workflow has no token to read it. Run them
  on the PC before adopting.
- The relevance check is a word list, not a judgement. It errs on the side of showing an entry.
- The CHANGELOG is read from upstream's `main`, so entries already released are there; `[Unreleased]` ones
  are skipped.
