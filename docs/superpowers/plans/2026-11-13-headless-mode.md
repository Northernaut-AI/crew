# Headless mode and one list of stops: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Every place where crew waits for a person is a row in one list on Settings, Approvals and merge. Each row is on (ask me) or off (crew goes on). A Headless switch turns every row off.

**Architecture:** Two mechanisms. (1) Guards: a check that turns an unattended path into a person path reads its row (`asks(settings, id)`) and does not fire when the row is off. (2) Waits: when a job stops at `awaiting_plan_approval`, `awaiting_push_approval` or `needs_human`, `Flow.advance` finds the stop's row (`stopCause`). When that row is off, crew does what `crew approve` does, as crew (no `personApproved`, no precedent), and runs the loop again. A no-progress guard ends a loop that would never run a step. The gate (northernaut-pi) takes `CREW_TIER2_OFF=1`: crew steps then have no Tier 2 globs but crew's own adds.

**Tech stack:** TypeScript on Node type stripping, `node:test`. No new dependency.

**Spec:** the user's request in this session: "zero hard-coded manual interaction enforcement", "one single list where user can activate disable", "headless mode". Off means option A: crew does what approve does; the cost cap stays as the last limit.

## Global constraints
- No source file over 400 lines. `src/flow.ts` (400), `src/settings.ts` (399), `src/list-run.ts` (400), `src/auto-merge.ts` (395) must stay at or under 400.
- No `any`, `@ts-ignore`. `docs/handbook/code-reference.md` names every export. A line under `## [Unreleased]` in `CHANGELOG.md`.
- Defaults keep today's behaviour: every new row is on (ask) when absent. Only `headless: true` or a row set to `false` removes a stop.
- Settings come only from `<CREW_HOME>/settings.json` (and the panel), never `.crew.json`.
- Commits say why. No attribution lines (user's CLAUDE.md overrides the harness).
- ADR first: crew `docs/adr/0036-headless-and-one-list-of-stops.md`, northernaut-pi `docs/adr/0009-crew-tier2-off.md`.

## The rows (`src/stops.ts`, `STOPS`)
Existing switches, shown in the same list: `plan` (skipPlanApproval), `push` (skipPushApproval), `merge` (autoMerge), `tier2` (skipTier2), `autoAnswer`, `runTests` (now also settable from the panel).

New rows, key `askFor.<id>`, absent = true (ask):

| id | Group | Off does |
|---|---|---|
| tier2Gate | Files | job gets `tier2Off`: crew lifts every Tier 2 glob (also secrets, Always, risk-map.yml entries, exceptions) and sends `CREW_TIER2_OFF=1` |
| crewFiles, deletes, secrets | Files | that stop-list row (`localStops`) never stops |
| noGate | Push | skips and the merge work with no permission gate |
| pushUrl | Push | push to a changed push URL |
| verdictRewritten | Push | push and merge a verdict crew counted as APPROVE |
| overCap | Push | push and merge a job over its cost cap |
| reviewerNeedsHuman | Push | NEEDS HUMAN verdict: crew pushes |
| mergeAfterPerson | Merge | merge also after a person approved a step or the push |
| mergeOthers | Merge | merge issue jobs by others and fix jobs |
| mergeCi | Merge | merge a PR that changes CI |
| mergeNoCi | Merge | merge with no CI and no passing test run |
| revertHold | Merge | a waiting revert does not hold other merges |
| retries | Job | `tryAuto` has no once-per-cause limit |
| refusedCommands | Job | a park goes on as approve: the refused commands are granted once |
| reviewRounds | Job | no verdict, or REQUEST CHANGES after the last round: one more round |
| tests | Job | tests still fail after the fix rounds: one more round |
| branch | Job | branch left, moved, uncommitted files, nested repo: go on as approve |
| baseConflict | Job | base conflict or too many base merges: go on as approve |
| triage | Job | triage failed: file the issue and start |
| planCheck | Job | a plan stop crew could not pass (shape, Tier 2 guess, stop list) while plan approval is skipped |
| other | Job | any other wait |

`headless: true`: every row off, the job skips the plan and the push, Merge my PRs on, Skip Tier 2 on, answers on.

## Tasks

### Task 1: northernaut-pi `CREW_TIER2_OFF`
Files: `extensions/lib/gate-rules.ts` (`Tier2Extra` gets `off?: boolean`; `crewTier2Extra` sets it from `env.CREW_TIER2_OFF === "1"`; `tier2Globs` returns only `add` when `off`), `extensions/permission-gate.ts` (marker `vars.CREW_TIER2_OFF: { set }`, header doc), test in `tests/gate-rules.test.ts`, ADR 0009, CHANGELOG, README env table.
- [ ] Test: with `off`, `isTier2Path(cwd, "risk-map.yml", {add:[],exclude:[],off:true})` is undefined; `.github/x.yml` is undefined; a crew `add` glob still hits; no role: unchanged.
- [ ] Implement, `npm test`, `npm run typecheck`, branch `crew-tier2-off`, commit, PR to main.

### Task 2: crew rows and settings
Files: create `src/stops.ts` (`STOPS`, `type StopId`, `asks(settings, id): boolean`, `checkAskFor(v, where)`); modify `src/settings.ts` (keys `headless`, `askFor`; `runTests` panel-settable; stay under 400 lines); tests `tests/stops.test.ts`.
- [ ] Test: `asks({}, "pushUrl") === true`; `asks({askFor:{pushUrl:false}}, "pushUrl") === false`; `asks({headless:true}, "pushUrl") === false`; `checkSettings({askFor:{nope:false}})` throws `askFor: no row named nope`; `updateSettings({}, {headless:true, askFor:{mergeCi:false}, runTests:true})` keeps all three.

### Task 3: guards read their rows
Files: `src/flow-stops.ts` (`pushNeedsPerson`, `localPlanStop` gate check), `src/list-stops.ts` (`localStops` rows filtered), `src/auto-merge.ts` (personNeeded, notOwn, mergeLook, checksReason, revertWaiting), `src/flow-auto.ts` (`tryAuto`), `src/ci-checks.ts` (`liftedFor`: `job.tier2Off` lifts all), `src/flow-new-job.ts` (headless: skips, skipTier2, tier2Off), `src/step-request.ts` + `src/engine.ts` + `src/engine-types.ts` + `src/step-guard.ts` + `src/pi-markers.ts` + `src/engines/claude-gate.ts` + `src/engines/durable-gate.ts` (`CREW_TIER2_OFF`).
- [ ] Tests per row: the guard fires with the row on, not with it off.

### Task 4: waits go on
Files: create `src/flow-go-on.ts` (`stopCause(job): StopId | undefined`, the go-on step shared by `approve` and crew); modify `src/flow.ts` (`stop(..., cause?)` saves `job.stopCause`; `advance` loops while the row is off; tags at the stop sites, same lines); `src/types.ts` (`stopCause?`, `goneOn?`, `tier2Off?`).
- [ ] Tests: a job at `needs_human` with cause `reviewRounds` and the row off goes on to `working` with no `personApproved`; the same stop again with no new step ends `failed`; the row on: it waits.

### Task 5: panel, one list
Files: `src/panel/ui/settings.js`, `src/panel/ui/merge.js` (or a new `src/panel/ui/stops.js`): a Headless switch at the top, then one list of every row with a switch each.
- [ ] Panel test that the list renders every `STOPS` id; manual check in a browser.

### Task 6: docs and release
ADR 0036, CHANGELOG, handbook (configuration page, code-reference), `npm test`, `npm run typecheck`, PR.

## Review focus
- A loop that never runs a step (push held, stop with no step): the no-progress guard must end it as `failed`.
- An old settings file with no `askFor`: every stop as before.
- A job started before the change (no `stopCause`): `stopCause` derives a row from the status.
- A CI job (no settings in CI): never goes on by itself.
- An old gate that ignores `CREW_TIER2_OFF`: the step still runs, stricter.
