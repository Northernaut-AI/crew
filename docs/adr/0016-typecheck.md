# 0016. A typecheck with TypeScript as a dev dependency

Date: 2026-11-06
Status: Proposed
Deciders: Furkan

## Context
Node 24 runs crew's `.ts` files by stripping the types. It never checks them. CONTRIBUTING and the plans said a typecheck must pass, but there was no `tsconfig.json` and no script (#147). A wrong type, a missing import of a type or a fake that no longer matches its interface was found only when a run failed, or never. No package crew installs has `tsc`. `@types/node` was in the tree only through protobufjs, at version 26, which describes Node 26, not the Node 24 that crew runs on: it gave 54 false errors on valid `assert.equal(a, b, note)` calls.

## Decision
Add two dev dependencies, pinned to exact versions: `typescript` 7.0.2 (the latest stable release, from 2026-07-08) and `@types/node` 24.19.2 (the latest for Node 24, from 2026-10-09). `npm run typecheck` runs `tsc --noEmit` with `tsconfig.json`, whose options are the ones of Node's type stripping (`erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions`, `nodenext`) and `strict`. It checks `src/` and `tests/`. CI runs it after `npm ci`. There is no lint script and no linter.

## Options considered
- No typecheck: no new package, but type errors stay hidden. This is the state of #147.
- `typescript` only, with the `@types/node` that protobufjs brings: one package less, but the types are for another Node version, and they go away when protobufjs drops them.
- `typescript` and `@types/node` for Node 24 (chosen): both are official packages (Microsoft, DefinitelyTyped), used only on the developer's machine and in CI, never at run time. `--ignore-scripts` installs them with no install script.
- Check the panel's browser files too (`checkJs`): it found 305 errors in `src/panel/ui/*.js` and `scripts/*.mjs`. Not now; the tests that import them get the types TypeScript infers (`allowJs`).

## Consequences
A type error in `src/` or `tests/` fails CI. TypeScript 7 is the native compiler: npm installs one binary package for the platform (`@typescript/typescript-<os>-<cpu>`), which the lock file lists for every platform. `tests/fixtures/gate-rules.ts` is a verbatim copy of northernaut-pi's file. It has one type error, at `at = skipStars(next)`: northernaut-pi types `skipStars(at: Uint8Array)`, and TypeScript 5.7 and later want `Uint8Array<ArrayBuffer>`. It is not yet fixed upstream, so that one line has a `@ts-expect-error` with the reason, the only line that is not verbatim. When northernaut-pi fixes it, the directive becomes unused and the typecheck fails, so the copy is taken again. `tests/e2e/faux.ts` is a Pi extension with Pi's types and is not checked. Moving `@types/node` to a new Node major is a change to this ADR's pins, made with the `.node-version` change.

Known limit: `package.json` says `engines` `>=22.19`, but `@types/node` follows `.node-version` (24). The typecheck can accept an API that only Node 24 has, and such code fails on Node 22. `"lib": ["esnext"]` keeps the browser's DOM types out of Node code.

## Update (2026-11-07, #143)
northernaut-pi c07c3f6 (#23) types `skipStars` so TypeScript 5.7 and later accept it. CI now pins that commit, and `tests/fixtures/gate-rules.ts` is taken from it: the `@ts-expect-error` is gone, and the copy is verbatim apart from its header. `tests/fixtures/gate-rules-ab2a368.ts` keeps the ab2a368 rules, with that one marked line, so a test checks that the durable engine fails safe with a gate from before `CREW_TIER2_EXCLUDE`; it is never refreshed.
