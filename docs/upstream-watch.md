# Upstream watch

crew and northernaut-pi run on three Earendil packages: `@earendil-works/pi-coding-agent` (the `pi` CLI),
`@earendil-works/pi-durable` and `@earendil-works/pi-ai`. They release together, about every one to two
weeks. crew's Claude Code engine also runs on `@anthropic-ai/claude-code` (#202), which releases more often.
`.github/workflows/upstream-watch.yml` checks whether a newer release exists. It runs by hand only while GitHub Actions does not run for this repo (#378); before, it ran every morning.

## What it does

The watch has three jobs (#198), so the code of the newest upstream release never runs where a token can write:

| Job | Token | Runs |
| --- | --- | --- |
| `check` | `contents: read`, `issues: read` (the repo is private) | crew's script and `npm view`: steps 1 and 2 |
| `test` | `contents: read` only | the new Pi, pi-durable, pi-ai and Claude Code: steps 3 and 4 |
| `report` | `contents: read`, `issues: write` | crew's script only, on `test`'s step outcomes and northernaut-pi's test counts (one line of `# tests N;# pass N;...`), passed as job outputs and read through `env`: steps 5 and 6 |

`release.yml` is split the same way: `test` (`contents: read`) and `release` (`contents: write`, which installs nothing and runs no test). No `run:` script has a job's or step's output in its text, and `setup-node` caches nothing (`package-manager-cache: false`). No checkout keeps `GITHUB_TOKEN` in `.git/config` (`persist-credentials: false` on every `actions/checkout`, also in `ci.yml` and `release.yml`): no step of crew's workflows needs git auth (`gh` gets `GH_TOKEN` from the environment). `report` runs even when `test` failed, and then says the tests did not pass. Limit: code in `test` can still make its own results look better (print a passing summary); it cannot open, edit or close an issue.


1. **Check.** `node scripts/upstream-watch.mjs check` compares npm's latest with our pins: the CLI from
   `.github/workflows/ci.yml`, Claude Code from its install line there too (`claude-code@2.1.321`), the libraries
   from `package.json`. Nothing newer: the run ends here.
2. **Once per set of versions.** An issue titled `Upstream: <package> <version>, ...` already exists (open or
   closed): the run ends. So each release is reported once.
3. **Test.** crew's whole suite runs on the new versions, including the end-to-end tests on real Pi with
   the faux model (`CREW_E2E_REQUIRED=1`). Those tests are what turns a change in Pi's JSON events or
   extension API red. The real-gate tests use northernaut-pi at the commit `.github/workflows/ci.yml` pins
   (`node scripts/upstream-watch.mjs pin`), checked out with the read-only `NORTHERNAUT_PI_TOKEN` secret while northernaut-pi is private, and
   with the job's own token once it is public and the secret is gone, with `persist-credentials: false` (`CREW_PI_REPO`). The Claude Code flag contract test runs on the new Claude Code
   (or the pinned one when only Pi moved): it is installed into a scratch prefix with `--ignore-scripts`, and
   `CREW_CLAUDE` names the native binary of its platform package, so no install script runs and it runs
   `claude --help` only, with no login and no secret.
4. **Test the gate.** northernaut-pi's own tests (`node --test tests/*.test.ts` in that checkout) run on the
   new Pi (`NPI_E2E_PI`, `CREW_E2E_REQUIRED=1`). The issue says whether they pass, with the counts.
5. **Read the CHANGELOG.** Every entry after our version up to the new one is kept when it is a breaking
   change or a security fix, or names something we use (`--mode json`, `tool_call`, `createBashTool`,
   the faux provider, codemode, `beforeTool`, `Harness.open`, `getAuth`, ...; for Claude Code the flags crew passes,
   `PreToolUse`, hooks and the settings crew writes; the word lists are in `scripts/upstream-watch.mjs`). Claude
   Code's CHANGELOG (`anthropics/claude-code`, `## x.y.z` sections with no subheadings) has no breaking or security
   heading, so for it only the words count.
6. **Open one issue.**
   - The pin step or the northernaut-pi checkout failed (no token, no full-SHA pin in `ci.yml`): the issue stays open and
     names that as the cause; crew's test result is not read, since its real-gate tests had no gate.
   - crew's install or tests fail: the issue stays open. Our pins stay; nothing breaks until we choose to move.
   - northernaut-pi's tests fail, or did not run (no token, a failed checkout): the issue stays open.
   - Both pass and entries touch our code: the issue stays open, listing them, so we decide what to adopt.
   - Both pass and nothing touches our code: the issue is closed at once ("not planned").

## Adopting

The workflow never changes a pin. To adopt, on the PC: bump the pins listed at the bottom of the issue. The issue names only
the repos that pin a package that moved (#212): `pi-coding-agent` in crew, northernaut-pi and fix-runner, `pi-ai` in crew and
northernaut-pi, `pi-durable` in crew, Claude Code only in crew's `ci.yml` (after a real step on the PC as ADR 0021 asks). Then run each repo's tests with real Pi (`CREW_E2E_PI=pi.cmd`,
`NPI_E2E_PI=pi.cmd`, `CREW_E2E_REQUIRED=1`), push and open the PRs with `Closes #<issue>`.

## Limits

- northernaut-pi's tests run at the commit crew pins, not at its `main`; a new northernaut-pi change is
  tested when the pin moves (CONTRIBUTING).
- The relevance check is a word list, not a judgement. It errs on the side of showing an entry.
- The CHANGELOG is read from upstream's `main`, so entries already released are there; `[Unreleased]` ones
  are skipped.
