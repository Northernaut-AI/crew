# 0029. Owner rules: one Rules section for ask, allow and block

Date: 2026-11-10
Status: Proposed. Section 3, the approvals plan, push and merge in `askOnly`: superseded by 0033
Deciders: Furkan, oecer

## Context
Two requests ask for the same thing from two sides.

- #273: "ask me for nothing, except these". A job stopped at `needs_human` because Jev rated `dart format lib test` and `flutter test` at 35% and 36%, just over `JEV_THRESHOLD` (0.3). The owner had `skipPlanApproval`, `skipPushApproval` and `autoAnswer` on and was still asked. The skips are two fixed steps, the stop list (`src/list-stops.ts`, ADR 0024) is a fixed set of file rows, and a command in Jev's middle band parks the job whatever those switches say.
- #278: "I don't want anything hard coded". Settings shows only the Tier 2 paths. The gate's dangerous and outbound commands, its outside-path rule, and the allowed commands are not shown and cannot be set, except one list per job (`allowedFor`, #69) and the grants a person adds by approving a parked command (#180). A worker that needs `docker context ls` is refused again in every round of every job (about 40 refused probes in 12 rounds in job `j202611101906t4xx`).

Today the rules live in four places with four shapes: crew's Tier 2 lists (`src/tier2-lists.ts`), the stop-list rows (`src/list-stops.ts`), the gate's patterns (northernaut-pi `extensions/lib/gate-rules.ts`, copied for tests in `tests/fixtures/gate-rules.ts`), and the per-job and per-folder command lists. This changes the approval rules, so it needs an ADR before code (AGENTS.md).

The risk is plain. An owner rule that removes an ask is a route to run more with no person. Any path that lets a worker, issue text, a PR body or `.crew.json` write such a rule is an injection route. The permission gate must stay fail-closed.

## Decision

### 1. One model, three actions
A rule row has a source, a pattern as written, a reason, and an action:

| Action | Meaning | Who may set it |
| --- | --- | --- |
| `ask` | a person decides | crew's built-in rows, and the owner's `askOnly` entries |
| `allow` | runs with no person | the owner's `allowedCommands` |
| `block` | refused at once, never asked | phase B (below) |

Sources: `built-in` (crew's own lists), `gate` (northernaut-pi's rules, shown from a pinned copy), `yours` (the owner's). In phase A every `gate` row is shown **locked** with its reason: the gate enforces it whatever crew sends, and crew cannot lift it. Editing a gate row, or setting a row to `block`, is phase B.

### 2. One storage shape
Three keys, in `<CREW_HOME>/settings.json` only, global, with `repos.<folder>` as the override (matched by `folderKey`, as `autoAnswer`):

| Key | Type | Scope rule |
| --- | --- | --- |
| `allowedCommands` | list of an exact command, or a prefix with a trailing `*` | both scopes apply together |
| `approvals` | `"ask"` (default) or `"list"` | the folder's own value wins |
| `askOnly` | the names `tier2`, `crew-always`, `deleted`, `secrets`, `plan`, `push`, `merge`, and command patterns | the folder's own list replaces the global one |

None of them is read from `.crew.json`, an issue, a PR body, or any step or worker output. `src/owner-rules.ts` refuses the keys under every other source: `.crew.json` has no such key, `checkSettings` refuses an unknown one, and the gate keeps every step out of `settings.json` (crew's state, `crewStateHit`). A job carries its list mode as `askOnly`, set once by `newJob` from the New job form or the settings; no step can write `job.json`.

A bad file stops the command, as every settings error does (`readSettings`): falling back to a default could change who approves.

### 3. The list mode (#273)
`approvals: "list"` (settings, or `--approvals list` and the New job form, per job; never `.crew.json`). A person is asked only for the rows in `askOnly`:

- **Stop-list rows** `tier2`, `crew-always`, `deleted`, `secrets`: `needsPerson` uses the rows `askOnly` names and no others. A list run's own table is not touched.
- **Approvals** `plan`, `push`, `merge`: one not in `askOnly` behaves as its skip switch does today. `newJob` sets `skipPlanApproval`, `skipPushApproval` and `skipMergeApproval` from it, and every check that stands behind those switches stands unchanged: `maySkip` (a board, issue or fix job never skips), `pushNeedsPerson` (no gate, a moved push URL, a rewritten verdict, cost over the cap), `unattendedPushStop`, and ADR 0028's auto merge path with all its conditions (only the person's own local job; the Tier 2, CI, check, review and cost checks of `beginAutoMerge`). The list mode adds no second merge path. With `askOnly` listing `plan`, the plan is asked even when the settings skip it.
- **Commands.** The gate refuses a command it cannot check: no Jev answer, or Jev's rating at or above 0.3 ("the middle band"). Today that parks the job. In the list mode a refused command that matches an `askOnly` command pattern (an exact command, or a start with a trailing `*`, matched against the whole trimmed command) **parks as before**, and the park names the pattern (`PendingCommand.askOnly`, shown on the job page). Every other such command is **not run and not asked**: it is denied for the rest of the job, logged as an answer, and the worker is told in its next prompt, in words, that approvals is `list`, what a person is asked for, and that the owner adds the command under Allowed commands. This keeps the gate fail-closed: the refusal that stands today stands; only the park is removed. It does not need #190's checkpoint, because nothing runs that did not run before.
- The judge (#208) never answers in the list mode: what `askOnly` names reaches a person. A precedent (#180) and an owner allowed command that overlap an `askOnly` pattern are left out of the step's lists, so one list cannot allow what another asks for.

**Board, issue and fix jobs never take the list mode** (review I2). `newJob` reads it only for the person's own local job, the class auto merge already uses: a job driven by an issue, a PR body or someone else's branch gets no `askOnly`, so the settings set none of its skips and drop none of its stop rows (#123: a hand-picked start sets the skips, never the settings). `crew run --approvals list` on such a job is ignored the same way.

**The list mode replaces ADR 0028's "settings.json: no" for `skipMergeApproval`.** With `merge` not in `askOnly`, crew merges the person's own local jobs by ADR 0028's path with all its conditions; the panel says so.

**What the list mode never changes (hard refusals).** Outbound commands, dangerous commands, Tier 2 paths, paths outside the project, crew's own state, environment and credential readers, and person-only crew commands are refused by the gate before Jev, a grant or the allowed lists. They are not asks, never reach `refuseUnlisted`, and no `askOnly` or `allowedCommands` entry can lift them. The asks that crew marks as not grantable (`why`: an environment reader, a crew command for a person) or as possibly printing secrets reach `refuseUnlisted` but are kept: they park as before, whatever `askOnly` says, so a person still sees them. A test per class runs the same refusal with a list that names, and a list that omits, the command. A plan that touches Tier 2 and a worker round that the gate stopped from changing Tier 2 files still stop the job: a person is the only one who can change those files, and the stop saves rounds, it is not an approval.

**What the owner trades.** `askOnly` without `crew-always` lets a change to `.crew.json`, hooks, `AGENTS.md` or CI-runner config go on to a push with no person; without `secrets` or `tier2`, the same for those files. The panel says so when the owner turns the mode on. The default stays `ask`.

### 4. Allowed commands (#278)
`allowedCommands`, global and per folder, merged with the job's own list and #180 grants. The entry forms and the gate's two paths:

| Entry | Reaches the gate as | Where |
| --- | --- | --- |
| `docker context ls` (exact) | `CREW_GRANTED_COMMANDS`, matched exactly | every non-CI, non-fix job, as the person's grants and precedents are |
| `flutter test *` (trailing `*`) | `CREW_ALLOWED_COMMANDS`, as the prefix `flutter test`; the gate takes plain words after it | only when `sandboxWidens(job)`: the step runs in a sandbox with no network (#69). Never on the host, `testsLocally` included |

Settings entries follow the rule `allowedFor` and grants already follow, and **widen nothing beyond a grant**: an exact entry reaches the host where a grant does, never in a CI job (its own list) or a fix job (someone else's code). A prefix takes any plain words, which is more than a grant, so it reaches the gate only in a no-network sandbox, where nothing it reads can leave. On the host it is not offered at all, crew's own test run included (review I1): there `bash *`, `node *`, `xargs *` or `docker run --privileged *` would run any program or worker-written script with the owner's login, with no Jev and no person. Fail closed: when unsure where a step runs, only exact entries apply. The gate's order is unchanged: outbound, dangerous, read-only, Tier 2, outside paths, environment readers, then grants, then the allowed list.

**Prefix on a program that runs programs (refused at save time).** A prefix whose first word is `npx`, `bunx`, `pnpx`, `npm exec`, `node`, `deno`, `bun`, `tsx`, `python`, `perl`, `ruby`, `php`, `bash`, `sh` (and the other shells), `xargs`, `env`, `time`, `nohup`, `exec`, `nice`, `timeout`, `docker`, `podman`, `make`, an assignment `NAME=value`, or a relative or absolute path is refused, here and when the file is read: it is "run anything", not a command. The same word as an exact entry (`make`, `./build.sh`, `docker context ls`) is allowed, as a grant is.

**Refused at save time** (the panel's save, `src/owner-check.ts`, with an actionable message each), and again when the file is read (`checkSettings`, the shape classes): a variable (`$`), `$(` or a backtick, `-c` or `eval`, `sudo`, a pipe, `;`, `&`, a redirect, a bracket, a line break, a hidden character, a wildcard anywhere but the end, an entry over 160 characters, more than 40 entries; then the grant checks of #180, not new ones: `personOnly`, `keepable` (the grant rules and "looks like a secret"), `envReaderFor` and `beforeGrantsFor` (an environment or credential reader), and the gate's own `isOutbound` and `isDangerous`, loaded from the rules Pi runs (`gateRulesRepo`). Gate rules that do not load refuse every entry (fail closed). The judge's program allowlist (`notPlain`) is not used: an owner chooses their programs; the classes above are about syntax the gate cannot read, and the gate decides at run time whatever is saved.

The panel says next to the list: "Allowed commands run on this machine without asking." An allowed command runs files the worker can write, with the owner's login (#69).

### 5. The Rules view
Settings gets a **Rules** section. It lists the existing rows: crew's stop-list rows and Tier 2 lists (`built-in`), the gate's `DANGEROUS` and `OUTBOUND` patterns and its other rules (`gate`, locked), and the owner's rows (`yours`). The gate rows come from `src/gate-rows.ts`, a pinned copy with a one-line reason each, and `tests/ci.test.ts` fails when a pattern differs from `tests/fixtures/gate-rules.ts`, as it does for `DEFAULT_TIER2` (#144). Move the CI pin and refresh the fixture in the same step as northernaut-pi changes.

### 6. Phase B (designed here, not built)
- **`block` rows.** A row set to `block` is enforced by the gate before Jev or a person: a new env var in `stepEnv` (like `CREW_TIER2_EXCLUDE`) and a matching change in northernaut-pi, which also exports its lists so crew stops pinning them. The refusal note names the row ("blocked by your setting: <row>") and goes to the worker. A block row can only refuse more, so it cannot weaken anything; it ships with the gate side first.
- **Outside-path rows.** One row per trusted place, with `allow`, `ask` or `block`. `outsidePathsInCommand` is checked against the rows. An `allow` row lowers a hard refusal, so it needs its own save-time checks (no `/`, no home folder, no crew home) and the gate must read it from crew's env, never from the worker.
- **Compound commands.** Each part of `a && b; c` (`shellSegments`) is checked against the rules; the whole is allowed when every part is. Anything the gate cannot split or resolve (a path built from a variable, `$(...)`, a pipe into a shell) stays refused. `askOnly` patterns then match per part too: today a pattern matches the whole command, so a compound command that contains a listed command matches only when it starts with it; an unmatched one is refused, which is the safe direction.
- **Editable gate rows.** Turning off a built-in row is allowed with a risk sheet naming what stops being refused ("`rm -rf` will no longer ask"), except what the gate enforces whatever crew sends (secret and environment reads, crew's state, the gate's own Tier 2 rules; northernaut-pi ADR 0004), which stays locked.

The three keys of section 2 are the only storage phase B needs: `block` and outside-path entries become new rows of the same two lists.

## Options considered
- Two features with two storage shapes (an `askOnly` list and a separate allow list): rejected. The Rules view would show two things, and a command could be in both. One shape with three actions, and an explicit rule that `askOnly` wins over an allowed entry.
- The list mode runs an unlisted middle-band command after a checkpoint and rolls back (#273's proposal, #190 step 2): rejected for phase A. It runs a command the gate refused, which is a weaker gate. Refusing with a note removes the park and keeps the gate fail-closed; #190 can add the checkpointed run later as its own decision.
- Settings entries as `CREW_ALLOWED_COMMANDS` everywhere: rejected. It would run a prefix that takes plain words (`docker run --rm -v /:/x ...`) on a host step, wider than a grant. Exact entries as grants, prefixes only in a no-network sandbox.
- Read the new keys from `.crew.json` for convenience: rejected. A worker can write that file (ADR 0013, ADR 0024).
- A global default of `list`: rejected. The default stays `ask`.
- Do nothing: the owner is asked for formatters and test runs, and the allowed list cannot be set.

## Consequences
Easier: an owner can run a job that asks only for what they name, set the commands they trust once, and see every rule crew and the gate use, with its source.
Harder: the approval model has a second mode. `needsPerson`, `parkOn`, `judgeApplies`, `stepRequest` and `newJob` each read the job's `askOnly`; tests pin each (a rule broken once in a mutation run fails its test).
Risk that remains: a wide `list` with a short `askOnly` is a deliberate trade of safety for autonomy, and an exact allowed command still runs files the worker may have changed. The settings can only be written by the panel (its token is kept from steps by the gate, except on a `crew-plain` job, which has no gate: there a worker can read it) or by hand. The gate and crew's `src/` files that carry the rules are Tier 2: the code owner watches `src/owner-rules.ts`, `src/owner-job.ts`, `src/step-request.ts`, `src/list-mode.ts`, `src/list-stops.ts`, `src/flow-asks.ts`, `src/flow-new-job.ts`, `src/settings.ts`. Phase B changes northernaut-pi too.
