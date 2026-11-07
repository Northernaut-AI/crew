# 0019. Allow any model vendor for worker and reviewer

Date: 2026-11-07
Status: Proposed
Deciders: Furkan, oecer

## Context
Crew refused to save or run models when the worker and the reviewer (or their fallbacks) shared a vendor, and `CREW_MODELS` refused the same model for both. People with access to one provider or model family could not pick their models in the panel's Crew models settings, New job, `--model` or `.crew.json` (#170).

## Decision
Remove the vendor rule from `validateConfig`, `updateSettings`, `withJobModels` and `runWithFallback`, and remove the different-model check from `operatorModels` (`CREW_MODELS`). Any valid model name (`SAFE_ARG`, not starting with `-`) is accepted for any role across Settings, New job / `--model`, `.crew.json` and `CREW_MODELS`, including the same vendor or the exact same model for worker and reviewer. A role's fallback still must differ from its own main model (`sameModel`), because falling back to the model that just failed cannot help. The panel's Crew models help drops the different-vendor rule.

## Options considered
- Require different models within one vendor: lets Opus review Sonnet, but blocks accounts with one model. Not chosen (#170).
- Relax only Settings and `--model`, keeping `.crew.json` strict: leaves `.crew.json` out of step with the panel. Not chosen (#170).
- Allow any valid model everywhere (chosen): one rule across Settings, New job, `.crew.json` and `CREW_MODELS`.
- Do nothing: single-vendor setups remain blocked.

## Consequences
A worker and its reviewer can share a vendor or be the same model, so a review can share the writer's blind spots. Human plan and push approvals, the permission gate, Tier 2 stops and CI test checks remain the guards. `DEFAULTS.models` keeps `anthropic/claude-sonnet-5-5` for the worker and `openai/gpt-6-sol` for the reviewer when nothing overrides them.
