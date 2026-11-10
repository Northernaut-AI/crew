# 0020. A repo's own build, lint and test scripts as exact grants

Date: 2026-11-08
Status: Proposed
Deciders: Furkan, oecer

## Context
A crew step that runs a command the gate cannot check asks Jev; with no Jev, or a Jev false alarm, the job parks and calls a person. northernaut-pi's eval (`evals/results-jev-commands.json`) shows the false alarms are mostly builds and formatters. A repo's `product-pack.yml` `commands.*` already lets such commands through (`CREW_ALLOWED_COMMANDS`), but most repos have no pack (#176). The allowed list takes plain extra words after a command, so `npm run lint --script-shell=./x.sh` would run a program the worker wrote. A first design refused bodies by a list of bad tools and also read Makefiles; review found too many ways around it (makefile precedence, `.DEFAULT_GOAL`, `MAKEFLAGS`, `SHELL`, `-f`, variables).

## Decision
At a job's setup, crew reads `package.json` from the job's start commit (`git show <sha>:package.json`), never the working tree, and saves `npm run <name>` (and `npm test`) on the job once, by an allowlist only:
- names `build`, `lint`, `format`, `fmt`, `check`, `typecheck`, `types`, `test`, alone or before a `:`;
- bodies whose every command, split on `&&`, starts with a known local tool head (eslint, prettier, tsc, vitest, jest, mocha, ava, `node --test`, biome, stylelint, `vite build`, `next lint`, `next build`, svelte-check, vue-tsc, ruff, black, pytest, mypy, `go test`, `go vet`, `go build`, `cargo test`, `cargo build`, `cargo clippy`, `cargo fmt`), or is `npm run <name>` / `npm test` of another such script that runs none itself;
- no `$`, backtick, `|`, `;`, `<`, `>`, lone `&`, newline, `npx`, or `-e`/`-c` after an interpreter; npm's `pre`/`post` scripts of the name pass too; the gate's `isOutbound` and `isDangerous` on top; no gate rules, no commands.

The gate gets them in `CREW_GRANTED_COMMANDS`, which it matches exactly, and the step's `npm_config_script_shell` is the platform's shell, which beats a `script-shell` in a project `.npmrc`. Only where a job has an allowed list at all (CI, a `network: none` sandbox its step really runs in, for a board job only one its `.crew.json` chose, #186; `runTests`, #69), never for a fix job (its start commit is the PR author's). `repoScriptCommands: false` in `settings.json`, or the panel's switch, turns it off.

## Options considered
- A list of refused tools, Makefile targets too (the first design): broad, but every new shell or make feature is a way around it. Not chosen.
- Lower the Jev threshold: fewer parks for everything, not only builds. A separate discussion.
- An allowlist of names and tool heads, granted exactly (chosen): small, easy to read, and what it lets through is plain.
- Do nothing: builds and formatters keep parking jobs.

## Consequences
Fewer parks for builds, linters and tests in repos with no `product-pack.yml`. A repo whose scripts use another tool, a shell feature or `npx` gets nothing from it and parks as before. The limit: the filter is not a boundary. A worker can still edit the files these tools read (tests, configs, plugins, a project `.npmrc`'s other keys), and the start commit's author chose the scripts; that is the same trust as `npm test` under #69, and it applies only where #69 already gives a job an allowed list. Changes to `src/repo-scripts.ts` are Tier 2.
