# 0013. Tier 2 paths in the settings

Date: 2026-11-06
Status: Accepted
Deciders: Furkan (approval rules), crew worker (implementation)

## Context
Tier 2 paths come from the repo's `risk-map.yml`, or from crew's built-in list when a repo has none (ADR 0010). A person who runs crew on a repo that they do not own, or on a repo with no `risk-map.yml`, could not add a path without changing the repo.

Crew's own checks (plan, push, list run, CI) and the permission gate read Tier 2 from two places. Crew reads it in `src/ci-checks.ts`. The gate, in northernaut-pi, reads the repo's `risk-map.yml` and nothing else. The settings file lives outside every checkout (ADR 0008), so it is the one place where a person's rule is safe from a worker.

## Decision
`settings.json` gets `tier2Paths` for all folders and `repos.<folder>.tier2Paths` for one folder. Every crew check reads one merged list, `tier2Globs(repo, home)`. Each glob appears once, with its source. The order is: `risk-map.yml`, `.pi/**` and `**/product-pack.yml` (always, as in the gate; `**/product-pack.yml` added by #144), the repo's `risk-map.yml`, the folder's setting, the global setting. The built-in list applies only when there is no repo file and both settings lists are empty. The panel's Settings tab has a Risk map section that shows the list with the source of each glob.

A glob that could never match (absolute, negated, with a `..` segment, empty, with a control character, over 200 characters) is refused, as is a list over 100 globs.

## Options considered
- **Settings add to the repo's list (chosen).** A person can raise the guard on any repo. The panel shows where each glob comes from.
- **A `tier2Exclude` list, to remove built-in paths.** Not built. The gate does not read crew's settings. A path that crew lets through, and that the gate refuses, would make the worker fail in every round, which is the failure that ADR 0010 ended. It needs a gate change in northernaut-pi first.
- **Write the paths into the repo's `risk-map.yml`.** A worker can edit that file, and the gate protects it, so crew cannot change it either. It is not a choice for a person without write access.
- **Do nothing.** A repo with no `risk-map.yml` keeps the built-in list, and a person cannot add to it.

## Consequences
- **The gate does not enforce these paths.** A glob in the settings stops crew's own checks: plan approval, the push check, the list run and CI. It does not stop a worker step from editing the file. The handbook says so.
- **A list can lower a guard.** With no `risk-map.yml`, a non-empty list replaces the built-in list, so a path that was left out stops nothing. The panel warns when you save. `crew run` with no permission gate (`CREW_PI_NO_EXTENSIONS=1`) refuses to start when it would use such a list, as it refuses the skipped approvals. The check runs when the job starts: a settings change during a job is not checked again.
- **A panel token reaches `POST /api/settings`**, so a step that gets the token could change the list. ADR 0008 already accepts this for the skips, and the gate blocks reads of `<CREW_HOME>/panel/`.
- **A broken `settings.json` stops the job** with an error that names the file. Crew does not fall back to the built-in list.
- **`tests/fixtures/gate-rules.ts` holds its own copy of the built-in list.** Since #144, `tests/ci.test.ts` fails when crew's built-in and always lists differ from that copy. The copy itself is a snapshot of northernaut-pi: a person updates it when the gate's lists change.
- Related: ADR 0008 (settings and skips), ADR 0010 (Tier 2 without a person), ADR 0012 (list runs, which read this list before each plan, push and merge).

## Update (2026-11-06, #145, #153)
- **The gate reads these paths.** northernaut-pi ab2a368 (#22) reads `CREW_TIER2_GLOBS`, a JSON list, for crew roles. Crew passes the folder's list, then the global list, once each, for every model step (`settingsTier2Globs`, `stepRequest`). The gate adds them to its own list and never removes one. So the first consequence above ("The gate does not enforce these paths") no longer holds with that gate. With an older gate it still holds.
- **The settings only add, also with no `risk-map.yml` (#153).** Before, a non-empty list replaced the built-in list in a repo with no `risk-map.yml`. The gate kept its built-in list, so crew's checks passed paths that the gate refused, and the worker failed in every round. Now crew's list is the built-in list plus the settings, the same list as the gate's. Why: the gate only adds globs, so a list that removes built-in paths in crew could never match the gate. This removes the way to lower the built-in list, on purpose. The panel's warning and the refusal of `crew run` with no gate (`resolveRunOptions`) are gone, because no list lowers a guard now. `replacesTier2Defaults` and `tier2Lowered` are removed.
- **One limit for both lists together.** The gate uses only the first 100 entries of `CREW_TIER2_GLOBS`. So `checkSettings` refuses a folder whose list and the global list hold more than 100 different globs together. Each glob is still at most 200 characters, as the gate needs.
- **`tier2Exclude` stays out (#143).** The gate never removes a glob, so an exclude list in crew would still be refused by the gate in every round. It needs a decision by the owners and a gate change first.

## Update (2026-11-07, #143): `tier2Exclude`
- **Decision of the owners:** a person may remove a built-in Tier 2 path for crew steps, from the settings and with a panel control. The gate change came first: northernaut-pi c07c3f6 (#23, its ADR 0004) reads `CREW_TIER2_EXCLUDE`, which removes exact `DEFAULT_TIER2` entries for crew roles, never its own rules, and only with no `risk-map.yml`. So the reason in "`tier2Exclude` stays out" above no longer holds.
- **The setting:** `tier2Exclude` in `settings.json`, global and per folder under `repos`, as `tier2Paths`; both lists add up. Never in `.crew.json`. `checkSettings` takes only exact entries of crew's built-in list (`src/tier2-lists.ts`), never `risk-map.yml`, `.pi/**` or `**/product-pack.yml`: anything else is refused with an error, since the gate would ignore it and crew would then check less than the gate. A test keeps crew's built-in and never-removable lists equal to the gate's.
- **The same list in crew and the gate:** `mergeTier2` leaves the excludes out of the built-in list before the settings' globs, as the gate does, so a glob in `tier2Paths` puts an entry back. That list is what crew sends in `CREW_TIER2_GLOBS` (#159, #163), so the excludes are applied before it is joined: an excluded entry in it would protect the file again at the gate.
- **Only for a job with no map at its start.** A job gets the excludes (in its checks and as `CREW_TIER2_EXCLUDE`) only when it saw no `risk-map.yml` on any side at its start (`job.riskMap` `{}`; `jobTier2Exclude`). The gate picks its branch by whether the file exists at each call, so a step that deleted a map would otherwise switch the gate onto the excludes. A worktree side with no map, next to a side with one, keeps the whole built-in list. A CI job saves the excludes with its list at its start (`ci.tier2Exclude`). A job saved before #159 gets none. Improve trials get none (no job map; fails safe). The excludes themselves are read fresh at each step, as the globs.
- **The durable engine** passes `{ add, exclude }` (the gate's `Tier2Extra`) to the gate's own functions, only when the loaded rules take that shape (`takesTier2Exclude`): older rules read the object as no added globs at all, so they get the plain list and the excludes do nothing. The Pi gate ignores the variable when older. Either way an older gate fails safe: it refuses those files, and a job that changes them fails. The panel's health check does not test for c07c3f6: the Files that need a person section names the version.
- **The panel:** Remove on each removable built-in row, a confirm sheet before a removal is saved (focus on Cancel), Put back with no sheet (it raises the guard). The pairs `.env*` / `**/.env*` and `package.json` / `**/package.json` are one row each: `**/` also matches no folder, so one entry alone frees nothing at the root, and one row cannot save half a removal.
- **Consequence:** a job can change an excluded file with no person approving, in folders with no `risk-map.yml`. That is the accepted risk. The push stops for package files and CI config (`PUSH_GUARD_GLOBS`, the list run's stops) are separate and stay.
