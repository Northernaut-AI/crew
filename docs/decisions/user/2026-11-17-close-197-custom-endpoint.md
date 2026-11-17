# #197: no custom Anthropic-compatible endpoint for now

## Context

Issue #197 (Claude Code engine, phase 4) planned one custom Anthropic-compatible endpoint, "only if a real need appears". The handoff comment of 2026-11-12 asked whether a real need exists: a model or provider that the Pi engine cannot serve.

## Decision

No real need exists today. #197 is closed as not planned. Reopen it when such a need appears.

## Alternatives rejected

- Build it now: no user needs it, and every endpoint receives the repo's code.

## Why

The Pi engine already serves other vendors. The issue itself said to build it only on demand.

## Consequences

- The plan in #197 (one `claude.endpoint` with required prices, per-repo consent) stays as a record in the closed issue.
